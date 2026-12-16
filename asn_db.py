"""
AutoSpaceNews (ASN) 2.0 - SQLite 存储与迁移层
管理 stories / channels / sources / launches / notams / drafts / app_settings，
并在首次初始化时自动迁移旧版 data/news.json 与 data/settings.json。
"""
import html
import json
import logging
import os
import re
import sqlite3
import uuid
from collections import Counter
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

import asn_config as config

logger = logging.getLogger(__name__)

_ORG_ALIASES: Dict[str, str] = {
    "火箭实验室": "Rocket Lab",
    "rocket lab": "Rocket Lab",
    "太空军": "美国太空军",
    "ussf": "美国太空军",
    "us space force": "美国太空军",
    "u.s. space force": "美国太空军",
    "太空探索技术公司": "SpaceX",
    "spacex": "SpaceX",
    "blue origin": "蓝色起源",
    "蓝源": "蓝色起源",
    "联合发射联盟": "ULA",
    "united launch alliance": "ULA",
    "ula": "ULA",
    "美国国家航空航天局": "NASA",
    "美国宇航局": "NASA",
    "nasa": "NASA",
    "欧洲航天局": "ESA",
    "欧空局": "ESA",
    "esa": "ESA",
    "中国航天科技集团": "航天科技(CASC)",
    "航天科技": "航天科技(CASC)",
    "casc": "航天科技(CASC)",
    "中国航天科工集团": "航天科工(CASIC)",
    "航天科工": "航天科工(CASIC)",
    "casic": "航天科工(CASIC)",
    "载人航天": "中国载人航天",
    "cmsa": "中国载人航天",
    "landspace": "蓝箭航天",
    "galactic energy": "星河动力",
    "cas space": "中科宇航",
    "space pioneer": "天兵科技",
    "jaxa": "JAXA",
    "日本宇宙航空研究开发机构": "JAXA",
    "isro": "ISRO",
    "印度空间研究组织": "ISRO",
    "roscosmos": "Roscosmos",
    "俄航天": "Roscosmos",
    "俄罗斯航天局": "Roscosmos",
    "boeing": "波音",
}


def clean_html_text(text: Optional[str]) -> str:
    if not text:
        return ""
    s = str(text)
    s = html.unescape(html.unescape(s))
    s = s.replace("\xa0", " ").replace("\u200b", "")
    s = re.sub(r"[ \t\r\f\v]+", " ", s)
    return s.strip()


def normalize_tags(tags: Optional[Dict[str, Any]]) -> Dict[str, List[str]]:
    if not isinstance(tags, dict):
        return {"countries": [], "organizations": [], "domains": []}
    out: Dict[str, List[str]] = {}
    for key in ("countries", "organizations", "domains"):
        seen = set()
        vals: List[str] = []
        for raw in (tags.get(key) or []):
            v = clean_html_text(raw)
            if not v:
                continue
            if key == "organizations":
                v = _ORG_ALIASES.get(v.lower(), _ORG_ALIASES.get(v, v))
            if v not in seen:
                seen.add(v)
                vals.append(v)
        out[key] = vals
    return out


def _parse_notam_dt(raw: str) -> Optional[datetime]:
    s = (raw or "").strip()
    if not s:
        return None
    cleaned = s.replace("Z", "+00:00").replace("UTC", "").strip()
    for fmt in (
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%dT%H:%M",
        "%Y/%m/%d %H:%M",
        "%Y-%m-%d",
        "%m/%d/%Y",
    ):
        try:
            return datetime.strptime(cleaned[:19], fmt).replace(tzinfo=timezone.utc)
        except ValueError:
            pass
    try:
        dt = datetime.fromisoformat(cleaned)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except Exception:
        return None


def _is_notam_expired(valid_to: str) -> bool:
    dt = _parse_notam_dt(valid_to)
    if dt is None:
        return False
    return dt < datetime.now(timezone.utc)


def _classify_notam_time(valid_from: str, valid_to: str) -> tuple:
    now_utc = datetime.now(timezone.utc)
    dt_from = _parse_notam_dt(valid_from)
    dt_to = _parse_notam_dt(valid_to)
    short_date = dt_from.strftime("%m/%d") if dt_from else (dt_to.strftime("%m/%d") if dt_to else "")
    if dt_to is not None and dt_to < now_utc:
        return "expired", True, short_date
    if dt_from is not None and dt_from > now_utc:
        return "upcoming", False, short_date
    return "active", False, short_date


def _short_site_name(nearest_site: str, region: str, title: str) -> str:
    raw = (nearest_site or "").split(" (")[0].strip()
    aliases = (
        ("文昌", "文昌"),
        ("酒泉", "酒泉"),
        ("西昌", "西昌"),
        ("太原", "太原"),
        ("海阳", "海阳"),
        ("肯尼迪", "卡角"),
        ("卡纳维拉尔", "卡角"),
        ("Starbase", "Starbase"),
        ("博卡奇卡", "Starbase"),
        ("范登堡", "范登堡"),
        ("瓦洛普斯", "瓦洛普斯"),
        ("库鲁", "库鲁"),
        ("种子岛", "种子岛"),
        ("达万", "印度发射场"),
        ("拜科努尔", "拜科努尔"),
        ("东方航天发射场", "东方港"),
        ("玛希亚", "玛希亚"),
    )
    for k, short in aliases:
        if k.lower() in raw.lower() or k.lower() in (title or "").lower():
            return short
    if raw:
        return raw[:8]
    return (region or "航警")[:10]


def _ensure_dirs():
    os.makedirs(config.DATA_DIR, exist_ok=True)
    os.makedirs(config.MEDIA_CACHE_DIR, exist_ok=True)
    os.makedirs(config.UPLOAD_DIR, exist_ok=True)


@contextmanager
def get_conn():
    _ensure_dirs()
    conn = sqlite3.connect(config.DB_PATH, timeout=30.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _loads(raw: Optional[str], default: Any):
    if not raw:
        return default
    try:
        return json.loads(raw)
    except Exception:
        return default


def init_db():
    _ensure_dirs()
    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS channels (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT DEFAULT '',
                ai_filter_mode TEXT DEFAULT 'space',
                custom_prompt TEXT DEFAULT '',
                enabled INTEGER DEFAULT 1,
                sort_order INTEGER DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS sources (
                id TEXT PRIMARY KEY,
                channel_id TEXT NOT NULL DEFAULT 'space',
                name TEXT NOT NULL,
                source_type TEXT NOT NULL DEFAULT 'rss',
                url TEXT NOT NULL,
                category TEXT DEFAULT '综合',
                lang TEXT DEFAULT 'en',
                enabled INTEGER DEFAULT 1,
                last_fetch_at TEXT DEFAULT '',
                last_status TEXT DEFAULT 'idle',
                last_count INTEGER DEFAULT 0,
                last_error TEXT DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS stories (
                story_id TEXT PRIMARY KEY,
                channel_id TEXT NOT NULL DEFAULT 'space',
                title TEXT NOT NULL,
                title_zh TEXT DEFAULT '',
                summary TEXT DEFAULT '',
                content_raw TEXT DEFAULT '',
                cover_image TEXT DEFAULT '',
                images_json TEXT DEFAULT '[]',
                tags_json TEXT DEFAULT '{}',
                sources_json TEXT DEFAULT '[]',
                source_count INTEGER DEFAULT 1,
                published_at TEXT DEFAULT '',
                created_at TEXT DEFAULT '',
                is_bookmarked INTEGER DEFAULT 0,
                is_published INTEGER DEFAULT 0,
                published_records_json TEXT DEFAULT '[]',
                short_text TEXT DEFAULT '',
                long_text TEXT DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_stories_pub ON stories(published_at DESC);
            CREATE INDEX IF NOT EXISTS idx_stories_channel ON stories(channel_id);

            CREATE TABLE IF NOT EXISTS launches (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                status_name TEXT DEFAULT '',
                status_abbrev TEXT DEFAULT '',
                net TEXT DEFAULT '',
                window_start TEXT DEFAULT '',
                window_end TEXT DEFAULT '',
                provider TEXT DEFAULT '',
                rocket_name TEXT DEFAULT '',
                mission_name TEXT DEFAULT '',
                mission_desc TEXT DEFAULT '',
                orbit TEXT DEFAULT '',
                pad_name TEXT DEFAULT '',
                location_name TEXT DEFAULT '',
                country_code TEXT DEFAULT '',
                lat REAL,
                lon REAL,
                image_url TEXT DEFAULT '',
                webcast_url TEXT DEFAULT '',
                updated_at TEXT DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_launches_net ON launches(net ASC);

            CREATE TABLE IF NOT EXISTS notams (
                id TEXT PRIMARY KEY,
                source_type TEXT NOT NULL DEFAULT 'nga_msi',
                code TEXT DEFAULT '',
                title TEXT NOT NULL,
                raw_text TEXT DEFAULT '',
                region TEXT DEFAULT '',
                hazard_type TEXT DEFAULT 'rocket',
                valid_from TEXT DEFAULT '',
                valid_to TEXT DEFAULT '',
                polygons_json TEXT DEFAULT '[]',
                center_lat REAL,
                center_lon REAL,
                nearest_site TEXT DEFAULT '',
                created_at TEXT DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_notams_created ON notams(created_at DESC);

            CREATE TABLE IF NOT EXISTS drafts (
                id TEXT PRIMARY KEY,
                platform TEXT NOT NULL DEFAULT 'bilibili_dynamic',
                title TEXT DEFAULT '',
                content TEXT DEFAULT '',
                images_json TEXT DEFAULT '[]',
                story_ids_json TEXT DEFAULT '[]',
                status TEXT NOT NULL DEFAULT 'draft',
                dynamic_id TEXT DEFAULT '',
                publish_url TEXT DEFAULT '',
                error_msg TEXT DEFAULT '',
                created_at TEXT DEFAULT '',
                updated_at TEXT DEFAULT '',
                published_at TEXT DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_drafts_updated ON drafts(updated_at DESC);

            CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value_json TEXT DEFAULT '{}'
            );
            """
        )

        # Seed default channels if missing
        for ch in config.DEFAULT_CHANNELS:
            conn.execute(
                """
                INSERT OR IGNORE INTO channels (id, name, description, ai_filter_mode, custom_prompt, enabled, sort_order)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    ch["id"],
                    ch["name"],
                    ch["description"],
                    ch["ai_filter_mode"],
                    ch["custom_prompt"],
                    ch["enabled"],
                    ch["sort_order"],
                ),
            )

        # Clean deprecated dead sources & seed all verified default sources
        for dead_id in getattr(config, "DEPRECATED_SOURCE_IDS", []):
            conn.execute("DELETE FROM sources WHERE id = ?", (dead_id,))
        for src in config.DEFAULT_SOURCES:
            conn.execute(
                """
                INSERT OR IGNORE INTO sources (id, channel_id, name, source_type, url, category, lang, enabled)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    src["id"],
                    src["channel_id"],
                    src["name"],
                    src["source_type"],
                    src["url"],
                    src["category"],
                    src["lang"],
                    src["enabled"],
                ),
            )

        # Migrate legacy news.json if stories table is empty
        count = conn.execute("SELECT COUNT(*) FROM stories").fetchone()[0]
        if count == 0 and os.path.exists(config.NEWS_FILE):
            try:
                with open(config.NEWS_FILE, "r", encoding="utf-8") as f:
                    legacy = json.load(f)
                if isinstance(legacy, list) and legacy:
                    migrated = 0
                    for item in legacy:
                        sid = item.get("story_id") or f"legacy_{uuid.uuid4().hex[:10]}"
                        sources = item.get("sources") or []
                        images = item.get("images") or []
                        cover = item.get("cover_image") or (images[0] if images else "")
                        conn.execute(
                            """
                            INSERT OR IGNORE INTO stories (
                                story_id, channel_id, title, title_zh, summary, content_raw,
                                cover_image, images_json, tags_json, sources_json, source_count,
                                published_at, created_at, is_bookmarked, is_published, published_records_json
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                sid,
                                item.get("channel_id", "space"),
                                item.get("title", ""),
                                item.get("title_zh", ""),
                                item.get("summary", ""),
                                item.get("content_raw", ""),
                                cover,
                                json.dumps(images, ensure_ascii=False),
                                json.dumps(item.get("tags") or {}, ensure_ascii=False),
                                json.dumps(sources, ensure_ascii=False),
                                max(1, len(sources)),
                                item.get("published_at", ""),
                                item.get("created_at") or datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                                int(bool(item.get("is_bookmarked", False))),
                                int(bool(item.get("is_published", False))),
                                json.dumps(item.get("published_records") or [], ensure_ascii=False),
                            ),
                        )
                        migrated += 1
                    logger.info(f"Migrated {migrated} legacy stories from news.json into SQLite")
            except Exception as e:
                logger.error(f"Failed to migrate legacy news.json: {e}")

        # Ensure short_text / long_text columns exist on existing databases
        existing_cols = {r["name"] for r in conn.execute("PRAGMA table_info(stories)").fetchall()}
        if "short_text" not in existing_cols:
            conn.execute("ALTER TABLE stories ADD COLUMN short_text TEXT DEFAULT ''")
        if "long_text" not in existing_cols:
            conn.execute("ALTER TABLE stories ADD COLUMN long_text TEXT DEFAULT ''")

        # Hygiene sweep: decode stray HTML entities (&nbsp; etc.) & normalize agency tags
        rows = conn.execute("SELECT story_id, title, title_zh, summary, tags_json FROM stories").fetchall()
        cleaned_cnt = 0
        for r in rows:
            t1 = clean_html_text(r["title"])
            t2 = clean_html_text(r["title_zh"])
            sm = clean_html_text(r["summary"])
            raw_tags = _loads(r["tags_json"], {})
            norm_tags = normalize_tags(raw_tags)
            norm_tags_json = json.dumps(norm_tags, ensure_ascii=False)
            if t1 != r["title"] or t2 != r["title_zh"] or sm != r["summary"] or norm_tags_json != r["tags_json"]:
                conn.execute(
                    "UPDATE stories SET title=?, title_zh=?, summary=?, tags_json=? WHERE story_id=?",
                    (t1, t2, sm, norm_tags_json, r["story_id"]),
                )
                cleaned_cnt += 1
        if cleaned_cnt:
            logger.info(f"Sanitized HTML entities & normalized agency tags in {cleaned_cnt} stories")


def _row_to_story(row: sqlite3.Row) -> Dict[str, Any]:
    sources = _loads(row["sources_json"], [])
    images = _loads(row["images_json"], [])
    tags = _loads(row["tags_json"], {})
    if not isinstance(tags, dict):
        tags = {}
    tags.setdefault("countries", [])
    tags.setdefault("organizations", [])
    tags.setdefault("domains", [])
    return {
        "story_id": row["story_id"],
        "channel_id": row["channel_id"],
        "title": row["title"],
        "title_zh": row["title_zh"],
        "summary": row["summary"],
        "content_raw": row["content_raw"],
        "cover_image": row["cover_image"] or (images[0] if images else ""),
        "images": images,
        "tags": tags,
        "sources": sources,
        "source_count": row["source_count"] or max(1, len(sources)),
        "published_at": row["published_at"],
        "created_at": row["created_at"],
        "is_bookmarked": bool(row["is_bookmarked"]),
        "is_published": bool(row["is_published"]),
        "published_records": _loads(row["published_records_json"], []),
        "short_text": row["short_text"] or "",
        "long_text": row["long_text"] or "",
    }


def load_all_stories(channel_id: Optional[str] = None) -> List[Dict[str, Any]]:
    with get_conn() as conn:
        if channel_id:
            rows = conn.execute(
                "SELECT * FROM stories WHERE channel_id = ? ORDER BY published_at DESC",
                (channel_id,),
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM stories ORDER BY published_at DESC").fetchall()
        return [_row_to_story(r) for r in rows]


def get_story_by_id(story_id: str) -> Optional[Dict[str, Any]]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM stories WHERE story_id = ?", (story_id,)).fetchone()
        return _row_to_story(row) if row else None


def save_all_stories(stories: List[Dict[str, Any]]):
    """Replace or upsert full story list (preserving bookmarks & publish state)."""
    with get_conn() as conn:
        existing_meta = {}
        for row in conn.execute("SELECT story_id, is_bookmarked, is_published, published_records_json FROM stories").fetchall():
            existing_meta[row["story_id"]] = (
                row["is_bookmarked"],
                row["is_published"],
                row["published_records_json"],
            )

        incoming_ids = set()
        for s in stories:
            sid = s.get("story_id") or f"story_{uuid.uuid4().hex[:10]}"
            incoming_ids.add(sid)
            sources = s.get("sources") or []
            images = []
            for img in (s.get("images") or []):
                if img and img not in images:
                    images.append(img)
            cover = s.get("cover_image") or (images[0] if images else "")
            if cover and cover not in images:
                images.insert(0, cover)

            prev = existing_meta.get(sid)
            is_bookmarked = int(bool(s.get("is_bookmarked", False))) or (prev[0] if prev else 0)
            is_published = int(bool(s.get("is_published", False))) or (prev[1] if prev else 0)
            pub_records = s.get("published_records")
            if pub_records is None and prev:
                pub_records_json = prev[2]
            else:
                pub_records_json = json.dumps(pub_records or [], ensure_ascii=False)

            conn.execute(
                """
                INSERT INTO stories (
                    story_id, channel_id, title, title_zh, summary, content_raw,
                    cover_image, images_json, tags_json, sources_json, source_count,
                    published_at, created_at, is_bookmarked, is_published, published_records_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(story_id) DO UPDATE SET
                    channel_id=excluded.channel_id,
                    title=excluded.title,
                    title_zh=excluded.title_zh,
                    summary=excluded.summary,
                    content_raw=CASE WHEN excluded.content_raw != '' THEN excluded.content_raw ELSE stories.content_raw END,
                    cover_image=CASE WHEN excluded.cover_image != '' THEN excluded.cover_image ELSE stories.cover_image END,
                    images_json=excluded.images_json,
                    tags_json=excluded.tags_json,
                    sources_json=excluded.sources_json,
                    source_count=excluded.source_count,
                    published_at=excluded.published_at,
                    is_bookmarked=excluded.is_bookmarked,
                    is_published=excluded.is_published,
                    published_records_json=excluded.published_records_json
                """,
                (
                    sid,
                    s.get("channel_id", "space"),
                    clean_html_text(s.get("title", "")),
                    clean_html_text(s.get("title_zh", "")),
                    clean_html_text(s.get("summary", "")),
                    clean_html_text(s.get("content_raw", "")),
                    cover,
                    json.dumps(images, ensure_ascii=False),
                    json.dumps(normalize_tags(s.get("tags") or {}), ensure_ascii=False),
                    json.dumps(sources, ensure_ascii=False),
                    max(1, len(sources)),
                    s.get("published_at", ""),
                    s.get("created_at") or datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                    is_bookmarked,
                    is_published,
                    pub_records_json,
                ),
            )

        # Delete removed stories (unless bookmarked or published)
        existing_ids = set(existing_meta.keys())
        to_delete = existing_ids - incoming_ids
        for sid in to_delete:
            prev = existing_meta[sid]
            if not prev[0] and not prev[1]:
                conn.execute("DELETE FROM stories WHERE story_id = ?", (sid,))


def update_story_images(story_id: str, images: List[str]):
    clean = []
    for u in images:
        if u and u not in clean:
            clean.append(u)
    cover = clean[0] if clean else ""
    with get_conn() as conn:
        conn.execute(
            "UPDATE stories SET cover_image = ?, images_json = ? WHERE story_id = ?",
            (cover, json.dumps(clean, ensure_ascii=False), story_id),
        )


def update_story_digest(story_id: str, short_text: str, long_text: str):
    with get_conn() as conn:
        conn.execute(
            "UPDATE stories SET short_text = ?, long_text = ? WHERE story_id = ?",
            ((short_text or "").strip(), (long_text or "").strip(), story_id),
        )


def toggle_bookmark(story_id: str, bookmarked: Optional[bool] = None) -> bool:
    with get_conn() as conn:
        row = conn.execute("SELECT is_bookmarked FROM stories WHERE story_id = ?", (story_id,)).fetchone()
        if not row:
            return False
        new_val = (not bool(row["is_bookmarked"])) if bookmarked is None else bool(bookmarked)
        conn.execute("UPDATE stories SET is_bookmarked = ? WHERE story_id = ?", (int(new_val), story_id))
        return new_val


def mark_stories_published(story_ids: List[str], record: Dict[str, Any]):
    if not story_ids:
        return
    with get_conn() as conn:
        for sid in story_ids:
            row = conn.execute("SELECT published_records_json FROM stories WHERE story_id = ?", (sid,)).fetchone()
            if not row:
                continue
            recs = _loads(row["published_records_json"], [])
            recs.insert(0, record)
            conn.execute(
                "UPDATE stories SET is_published = 1, published_records_json = ? WHERE story_id = ?",
                (json.dumps(recs[:20], ensure_ascii=False), sid),
            )


def query_stories(
    page: int = 1,
    page_size: int = 30,
    channel: str = "",
    search: str = "",
    country: str = "",
    org: str = "",
    domain: str = "",
    source: str = "",
    time_range: str = "all",
    has_image: bool = False,
    only_multi_source: bool = False,
    publish_state: str = "all",
    bookmarked_only: bool = False,
    sort: str = "latest",
) -> Dict[str, Any]:
    stories = load_all_stories(channel_id=channel if channel and channel != "all" else None)

    cutoff = ""
    if time_range == "24h":
        cutoff = (datetime.now() - timedelta(hours=24)).strftime("%Y-%m-%d %H:%M:%S")
    elif time_range == "3d":
        cutoff = (datetime.now() - timedelta(days=3)).strftime("%Y-%m-%d %H:%M:%S")
    elif time_range == "7d":
        cutoff = (datetime.now() - timedelta(days=7)).strftime("%Y-%m-%d %H:%M:%S")

    q = (search or "").strip().lower()
    country_q = (country or "").strip().lower()
    org_q = (org or "").strip().lower()
    domain_q = (domain or "").strip().lower()
    source_q = (source or "").strip().lower()

    filtered = []
    for s in stories:
        if cutoff and s.get("published_at", "") < cutoff:
            continue
        if has_image and not s.get("cover_image") and not s.get("images"):
            continue
        if only_multi_source and int(s.get("source_count", 1)) < 2:
            continue
        if bookmarked_only and not s.get("is_bookmarked"):
            continue
        if publish_state == "published" and not s.get("is_published"):
            continue
        if publish_state == "unpublished" and s.get("is_published"):
            continue

        tags = s.get("tags") or {}
        c_list = [str(x).lower() for x in tags.get("countries", [])]
        o_list = [str(x).lower() for x in tags.get("organizations", [])]
        d_list = [str(x).lower() for x in tags.get("domains", [])]
        src_names = [str(x.get("source", "")).lower() for x in s.get("sources", [])]

        if country_q and country_q not in c_list:
            continue
        if org_q and org_q not in o_list:
            continue
        if domain_q and domain_q not in d_list:
            continue
        if source_q and source_q not in src_names:
            continue

        if q:
            haystack = " ".join([
                s.get("title", ""),
                s.get("title_zh", ""),
                s.get("summary", ""),
                " ".join(tags.get("countries", [])),
                " ".join(tags.get("organizations", [])),
                " ".join(tags.get("domains", [])),
                " ".join(x.get("source", "") for x in s.get("sources", [])),
            ]).lower()
            if q not in haystack:
                continue

        filtered.append(s)

    if sort == "sources" or sort == "hot":
        filtered.sort(key=lambda s: (int(s.get("source_count", 1)), s.get("published_at", "")), reverse=True)
    else:
        filtered.sort(key=lambda s: s.get("published_at", ""), reverse=True)

    total = len(filtered)
    total_pages = max(1, (total + page_size - 1) // page_size)
    page = max(1, min(page, total_pages))
    start = (page - 1) * page_size
    items = filtered[start:start + page_size]

    return {
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size,
        "total_pages": total_pages,
    }


def get_facets(channel: str = "") -> Dict[str, Any]:
    stories = load_all_stories(channel_id=channel if channel and channel != "all" else None)
    countries = Counter()
    orgs = Counter()
    domains = Counter()
    sources = Counter()
    with_images = 0
    published_cnt = 0
    bookmarked_cnt = 0
    multi_src_cnt = 0

    for s in stories:
        if s.get("cover_image") or s.get("images"):
            with_images += 1
        if s.get("is_published"):
            published_cnt += 1
        if s.get("is_bookmarked"):
            bookmarked_cnt += 1
        if int(s.get("source_count", 1)) >= 2:
            multi_src_cnt += 1
        tags = s.get("tags") or {}
        for x in tags.get("countries", []):
            if x:
                countries[x] += 1
        for x in tags.get("organizations", []):
            if x:
                orgs[x] += 1
        for x in tags.get("domains", []):
            if x:
                domains[x] += 1
        seen_src = set()
        for src in s.get("sources", []):
            name = src.get("source", "")
            if name and name not in seen_src:
                sources[name] += 1
                seen_src.add(name)

    return {
        "total": len(stories),
        "with_images": with_images,
        "published": published_cnt,
        "bookmarked": bookmarked_cnt,
        "multi_source": multi_src_cnt,
        "countries": [{"name": k, "count": v} for k, v in countries.most_common(15)],
        "organizations": [{"name": k, "count": v} for k, v in orgs.most_common(20)],
        "domains": [{"name": k, "count": v} for k, v in domains.most_common(20)],
        "sources": [{"name": k, "count": v} for k, v in sources.most_common(30)],
    }


# ============================================================
# 频道与消息源管理
# ============================================================
def list_channels() -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM channels ORDER BY sort_order ASC, id ASC").fetchall()
        counts = {
            r["channel_id"]: r["cnt"]
            for r in conn.execute("SELECT channel_id, COUNT(*) AS cnt FROM stories GROUP BY channel_id").fetchall()
        }
        src_counts = {
            r["channel_id"]: r["cnt"]
            for r in conn.execute("SELECT channel_id, COUNT(*) AS cnt FROM sources WHERE enabled = 1 GROUP BY channel_id").fetchall()
        }
        result = []
        for r in rows:
            d = dict(r)
            d["enabled"] = bool(d["enabled"])
            d["story_count"] = counts.get(d["id"], 0)
            d["active_sources"] = src_counts.get(d["id"], 0)
            result.append(d)
        return result


def upsert_channel(data: Dict[str, Any]) -> Dict[str, Any]:
    cid = (data.get("id") or "").strip() or f"ch_{uuid.uuid4().hex[:8]}"
    name = (data.get("name") or cid).strip()
    desc = (data.get("description") or "").strip()
    mode = data.get("ai_filter_mode") or "general"
    prompt = (data.get("custom_prompt") or "").strip()
    enabled = 1 if data.get("enabled", True) else 0
    sort_order = int(data.get("sort_order", 10))
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO channels (id, name, description, ai_filter_mode, custom_prompt, enabled, sort_order)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                name=excluded.name,
                description=excluded.description,
                ai_filter_mode=excluded.ai_filter_mode,
                custom_prompt=excluded.custom_prompt,
                enabled=excluded.enabled,
                sort_order=excluded.sort_order
            """,
            (cid, name, desc, mode, prompt, enabled, sort_order),
        )
    return {"id": cid, "name": name, "description": desc, "ai_filter_mode": mode, "custom_prompt": prompt, "enabled": bool(enabled)}


def delete_channel(channel_id: str) -> bool:
    if channel_id == "space":
        return False
    with get_conn() as conn:
        conn.execute("DELETE FROM sources WHERE channel_id = ?", (channel_id,))
        conn.execute("DELETE FROM channels WHERE id = ?", (channel_id,))
    return True


def list_sources(channel_id: Optional[str] = None, enabled_only: bool = False) -> List[Dict[str, Any]]:
    with get_conn() as conn:
        sql = "SELECT * FROM sources WHERE 1=1"
        params: List[Any] = []
        if channel_id:
            sql += " AND channel_id = ?"
            params.append(channel_id)
        if enabled_only:
            sql += " AND enabled = 1"
        sql += " ORDER BY channel_id ASC, source_type DESC, name ASC"
        rows = conn.execute(sql, params).fetchall()
        res = []
        for r in rows:
            d = dict(r)
            d["enabled"] = bool(d["enabled"])
            res.append(d)
        return res


def upsert_source(data: Dict[str, Any]) -> Dict[str, Any]:
    sid = (data.get("id") or "").strip() or f"src_{uuid.uuid4().hex[:8]}"
    channel_id = (data.get("channel_id") or "space").strip()
    name = (data.get("name") or "未命名源").strip()
    source_type = (data.get("source_type") or "rss").strip()
    url = (data.get("url") or "").strip()
    category = (data.get("category") or "自定义").strip()
    lang = (data.get("lang") or "zh").strip()
    enabled = 1 if data.get("enabled", True) else 0
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO sources (id, channel_id, name, source_type, url, category, lang, enabled)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                channel_id=excluded.channel_id,
                name=excluded.name,
                source_type=excluded.source_type,
                url=excluded.url,
                category=excluded.category,
                lang=excluded.lang,
                enabled=excluded.enabled
            """,
            (sid, channel_id, name, source_type, url, category, lang, enabled),
        )
    return {
        "id": sid,
        "channel_id": channel_id,
        "name": name,
        "source_type": source_type,
        "url": url,
        "category": category,
        "lang": lang,
        "enabled": bool(enabled),
    }


def delete_source(source_id: str):
    with get_conn() as conn:
        conn.execute("DELETE FROM sources WHERE id = ?", (source_id,))


def record_source_health(source_id: str, status: str, count: int = 0, error: str = ""):
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    with get_conn() as conn:
        conn.execute(
            """
            UPDATE sources
            SET last_fetch_at = ?, last_status = ?, last_count = ?, last_error = ?
            WHERE id = ?
            """,
            (now, status, count, (error or "")[:300], source_id),
        )


# ============================================================
# 发射日程 (Launch Library 2)
# ============================================================
def save_launches(items: List[Dict[str, Any]]):
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    with get_conn() as conn:
        conn.execute("DELETE FROM launches")
        for it in items:
            conn.execute(
                """
                INSERT OR REPLACE INTO launches (
                    id, name, status_name, status_abbrev, net, window_start, window_end,
                    provider, rocket_name, mission_name, mission_desc, orbit, pad_name,
                    location_name, country_code, lat, lon, image_url, webcast_url, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    it["id"],
                    it.get("name", ""),
                    it.get("status_name", ""),
                    it.get("status_abbrev", ""),
                    it.get("net", ""),
                    it.get("window_start", ""),
                    it.get("window_end", ""),
                    it.get("provider", ""),
                    it.get("rocket_name", ""),
                    it.get("mission_name", ""),
                    it.get("mission_desc", ""),
                    it.get("orbit", ""),
                    it.get("pad_name", ""),
                    it.get("location_name", ""),
                    it.get("country_code", ""),
                    it.get("lat"),
                    it.get("lon"),
                    it.get("image_url", ""),
                    it.get("webcast_url", ""),
                    now,
                ),
            )


def list_launches(limit: int = 40) -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM launches ORDER BY net ASC LIMIT ?", (limit,)).fetchall()
        return [dict(r) for r in rows]


# ============================================================
# 航警与落区 (NOTAM / NOTMAR)
# ============================================================
def save_auto_notams(items: List[Dict[str, Any]], succeeded_sources: Optional[List[str]] = None):
    """Replace auto-fetched NOTAM/NOTMAR records ONLY for sources that succeeded, preserving manual & healthy cached future NOTAMs."""
    with get_conn() as conn:
        if succeeded_sources is None:
            conn.execute("DELETE FROM notams WHERE source_type != 'manual'")
        else:
            for st in set(succeeded_sources):
                if st and st != "manual":
                    conn.execute("DELETE FROM notams WHERE source_type = ?", (st,))
        for it in items:
            conn.execute(
                """
                INSERT OR REPLACE INTO notams (
                    id, source_type, code, title, raw_text, region, hazard_type,
                    valid_from, valid_to, polygons_json, center_lat, center_lon,
                    nearest_site, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    it["id"],
                    it.get("source_type", "nga_msi"),
                    it.get("code", ""),
                    it.get("title", ""),
                    it.get("raw_text", ""),
                    it.get("region", ""),
                    it.get("hazard_type", "rocket"),
                    it.get("valid_from", ""),
                    it.get("valid_to", ""),
                    json.dumps(it.get("polygons") or [], ensure_ascii=False),
                    it.get("center_lat"),
                    it.get("center_lon"),
                    it.get("nearest_site", ""),
                    it.get("created_at") or datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                ),
            )


def add_manual_notam(item: Dict[str, Any]) -> Dict[str, Any]:
    nid = item.get("id") or f"manual_{uuid.uuid4().hex[:10]}"
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    item["id"] = nid
    item["source_type"] = "manual"
    item["created_at"] = now
    with get_conn() as conn:
        conn.execute(
            """
            INSERT OR REPLACE INTO notams (
                id, source_type, code, title, raw_text, region, hazard_type,
                valid_from, valid_to, polygons_json, center_lat, center_lon,
                nearest_site, created_at
            ) VALUES (?, 'manual', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                nid,
                item.get("code", ""),
                item.get("title", "自定义航警"),
                item.get("raw_text", ""),
                item.get("region", "手动解析"),
                item.get("hazard_type", "rocket"),
                item.get("valid_from", ""),
                item.get("valid_to", ""),
                json.dumps(item.get("polygons") or [], ensure_ascii=False),
                item.get("center_lat"),
                item.get("center_lon"),
                item.get("nearest_site", ""),
                now,
            ),
        )
    return item


def delete_notam(notam_id: str):
    with get_conn() as conn:
        conn.execute("DELETE FROM notams WHERE id = ?", (notam_id,))


def list_notams() -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM notams ORDER BY source_type = 'manual' DESC, created_at DESC").fetchall()
        res = []
        status_rank = {"active": 0, "upcoming": 1, "expired": 2}
        for r in rows:
            d = dict(r)
            d["polygons"] = _loads(d.pop("polygons_json", "[]"), [])
            t_status, is_exp, short_date = _classify_notam_time(d.get("valid_from", ""), d.get("valid_to", ""))
            d["time_status"] = t_status
            d["is_expired"] = is_exp
            d["short_date"] = short_date
            site_short = _short_site_name(d.get("nearest_site", ""), d.get("region", ""), d.get("title", ""))
            prefix = "生效中" if t_status == "active" else ("未来" if t_status == "upcoming" else "已过期")
            d["short_label"] = f"{prefix}{(' ' + short_date) if short_date else ''} · {site_short}"
            res.append(d)
        res.sort(
            key=lambda x: (
                status_rank.get(x.get("time_status", "active"), 1),
                0 if x.get("source_type") == "manual" else 1,
                x.get("valid_from") or "9999",
            )
        )
        return res


# ============================================================
# 创作草稿与发布历史
# ============================================================
def save_draft(data: Dict[str, Any]) -> Dict[str, Any]:
    did = (data.get("id") or "").strip() or f"draft_{uuid.uuid4().hex[:10]}"
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    with get_conn() as conn:
        existing = conn.execute("SELECT created_at FROM drafts WHERE id = ?", (did,)).fetchone()
        created_at = existing["created_at"] if existing else now
        conn.execute(
            """
            INSERT INTO drafts (
                id, platform, title, content, images_json, story_ids_json,
                status, dynamic_id, publish_url, error_msg, created_at, updated_at, published_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                platform=excluded.platform,
                title=excluded.title,
                content=excluded.content,
                images_json=excluded.images_json,
                story_ids_json=excluded.story_ids_json,
                status=excluded.status,
                dynamic_id=excluded.dynamic_id,
                publish_url=excluded.publish_url,
                error_msg=excluded.error_msg,
                updated_at=excluded.updated_at,
                published_at=excluded.published_at
            """,
            (
                did,
                data.get("platform", "bilibili_dynamic"),
                data.get("title", ""),
                data.get("content", ""),
                json.dumps(data.get("images") or [], ensure_ascii=False),
                json.dumps(data.get("story_ids") or [], ensure_ascii=False),
                data.get("status", "draft"),
                data.get("dynamic_id", ""),
                data.get("publish_url", ""),
                data.get("error_msg", ""),
                created_at,
                now,
                data.get("published_at", ""),
            ),
        )
    return get_draft(did)


def get_draft(draft_id: str) -> Optional[Dict[str, Any]]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM drafts WHERE id = ?", (draft_id,)).fetchone()
        if not row:
            return None
        d = dict(row)
        d["images"] = _loads(d.pop("images_json", "[]"), [])
        d["story_ids"] = _loads(d.pop("story_ids_json", "[]"), [])
        return d


def list_drafts(status: Optional[str] = None) -> List[Dict[str, Any]]:
    with get_conn() as conn:
        if status and status != "all":
            rows = conn.execute("SELECT * FROM drafts WHERE status = ? ORDER BY updated_at DESC", (status,)).fetchall()
        else:
            rows = conn.execute("SELECT * FROM drafts ORDER BY updated_at DESC").fetchall()
        res = []
        for r in rows:
            d = dict(r)
            d["images"] = _loads(d.pop("images_json", "[]"), [])
            d["story_ids"] = _loads(d.pop("story_ids_json", "[]"), [])
            res.append(d)
        return res


def delete_draft(draft_id: str):
    with get_conn() as conn:
        conn.execute("DELETE FROM drafts WHERE id = ?", (draft_id,))


def clear_all_user_data():
    """Used by logout endpoint to wipe stories, drafts, and reset state."""
    with get_conn() as conn:
        conn.execute("DELETE FROM stories")
        conn.execute("DELETE FROM drafts")
        conn.execute("DELETE FROM launches")
        conn.execute("DELETE FROM notams")
