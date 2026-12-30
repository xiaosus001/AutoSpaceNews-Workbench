"""
ASN 2.0 - RSS/Atom 数据源抓取器
从 SQLite 动态读取启用的 RSS 源，并发抓取、提取文章配图并记录源健康状态。
"""
import asyncio
import base64
import html
import json
import logging
import re
from datetime import datetime
from typing import Any, Dict, List, Optional
from urllib.parse import quote, urlparse

import feedparser
import httpx

import asn_config as config
import asn_db as db
from asn_fetchers.asn_media import extract_rss_images, validate_public_url

logger = logging.getLogger(__name__)

_RATE_SENSITIVE_HOSTS = ("nasa.gov", "news.google.com", "rsshub.app")
_GNEWS_URL_CACHE: Dict[str, str] = {}


def _is_google_news_article_url(url: str) -> bool:
    return bool(url and "news.google.com/" in url and "/articles/" in url)


def _decode_gnews_offline(token: str) -> Optional[str]:
    """尝试纯本地 Base64 解码旧版 Google News 包装链接（0 网络请求）。"""
    try:
        padded = token + "=" * (-len(token) % 4)
        raw = base64.urlsafe_b64decode(padded)
        m_http = re.search(rb"https?://[^\x00-\x20\x7f-\xff\"'<>]+", raw)
        if m_http:
            decoded = m_http.group(0).decode("utf-8", errors="ignore").strip()
            if decoded.startswith(("http://", "https://")) and "news.google.com" not in decoded:
                return decoded
    except Exception:
        pass
    return None


async def resolve_google_news_url(client: httpx.AsyncClient, url: str) -> str:
    """将 Google News RSS 包装链接还原为原始媒体文章 URL；失败时原样返回。"""
    if not _is_google_news_article_url(url):
        return url
    m = re.search(r"/articles/([^?/#]+)", url)
    if not m:
        return url
    token = m.group(1)
    if token in _GNEWS_URL_CACHE:
        return _GNEWS_URL_CACHE[token]

    offline = _decode_gnews_offline(token)
    if offline:
        _GNEWS_URL_CACHE[token] = offline
        return offline

    try:
        page_resp = await client.get(f"https://news.google.com/articles/{token}")
        sg_m = re.search(r'data-n-a-sg="([^"]+)"', page_resp.text)
        ts_m = re.search(r'data-n-a-ts="([^"]+)"', page_resp.text)
        if not sg_m or not ts_m:
            return url
        sg, ts = sg_m.group(1), ts_m.group(1)
        inner = json.dumps([
            "garturlreq",
            [["X", "X", ["X", "X"], None, None, 1, 1, "US:en", None, 1, None, None, None, None, None, 0, 1],
             "X", "X", 1, [1, 1, 1], 1, 1, None, 0, 0, None, 0],
            token,
            int(ts),
            sg,
        ])
        f_req = json.dumps([[["Fbv4je", inner, None, "generic"]]])
        r2 = await client.post(
            "https://news.google.com/_/DotsSplashUi/data/batchexecute",
            headers={"Content-Type": "application/x-www-form-urlencoded;charset=UTF-8"},
            content="f.req=" + quote(f_req),
        )
        m_res = re.search(r'\["garturlres","(https?://[^"]+)"', r2.text.replace('\\"', '"'))
        if m_res:
            resolved = m_res.group(1).replace("\\u003d", "=").replace("\\u0026", "&").strip()
            if resolved.startswith(("http://", "https://")) and "news.google.com" not in resolved:
                _GNEWS_URL_CACHE[token] = resolved
                return resolved
    except Exception as e:
        logger.debug(f"Google News URL resolve skipped ({token[:16]}...): {e}")
    return url


async def resolve_google_news_articles(
    articles: List[Dict[str, Any]],
    concurrency: int = 4,
    max_resolve: int = 80,
) -> int:
    """并发批量还原新增文章列表中的 Google News 包装链接为原始媒体 URL。"""
    targets = [a for a in articles if _is_google_news_article_url(a.get("url", ""))][:max_resolve]
    if not targets:
        return 0

    sem = asyncio.Semaphore(max(1, min(6, concurrency)))
    resolved_cnt = 0

    async with httpx.AsyncClient(**config.get_httpx_kwargs(timeout=12.0)) as client:
        async def _one(art: Dict[str, Any]) -> None:
            nonlocal resolved_cnt
            orig = art.get("url", "")
            async with sem:
                real = await resolve_google_news_url(client, orig)
                await asyncio.sleep(0.15)
            if real and real != orig:
                art["url"] = real
                resolved_cnt += 1

        await asyncio.gather(*[_one(a) for a in targets], return_exceptions=True)

    if resolved_cnt:
        logger.info(f"Google News URL resolver: decoded {resolved_cnt}/{len(targets)} original media links")
    return resolved_cnt


def _parse_entry_time(entry) -> str:
    for attr in ("published_parsed", "updated_parsed"):
        if hasattr(entry, attr) and getattr(entry, attr):
            try:
                dt = datetime(*getattr(entry, attr)[:6])
                return dt.strftime("%Y-%m-%d %H:%M:%S")
            except Exception:
                pass
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _extract_content(entry) -> str:
    content = ""
    if hasattr(entry, "summary") and entry.summary:
        content = entry.summary
    elif hasattr(entry, "description") and entry.description:
        content = entry.description
    content = re.sub(r"<[^>]+>", " ", str(content))
    content = html.unescape(html.unescape(content)).replace("\xa0", " ")
    content = re.sub(r"\s+", " ", content).strip()
    if len(content) > config.CONTENT_PREVIEW:
        content = content[:config.CONTENT_PREVIEW]
    return content


def _host_key(url: str) -> str:
    host = (urlparse(url).hostname or "").lower()
    for sensitive in _RATE_SENSITIVE_HOSTS:
        if host == sensitive or host.endswith("." + sensitive):
            return sensitive
    return host or "default"


async def _fetch_single_feed(
    client: httpx.AsyncClient,
    source: Dict[str, Any],
    host_sem: asyncio.Semaphore,
    is_sensitive: bool,
) -> List[Dict[str, Any]]:
    articles: List[Dict[str, Any]] = []
    src_id = source.get("id", "")
    try:
        async with host_sem:
            resp = None
            last_err: Optional[Exception] = None
            for attempt in range(3):
                try:
                    resp = await client.get(
                        source["url"],
                        headers={"Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml, */*;q=0.8"},
                    )
                    if resp.status_code in (429, 503) and attempt < 2:
                        retry_after = resp.headers.get("Retry-After", "")
                        delay = min(5.0, float(retry_after)) if retry_after.isdigit() else (1.5 * (2 ** attempt))
                        await asyncio.sleep(delay)
                        continue
                    resp.raise_for_status()
                    break
                except Exception as exc:
                    last_err = exc
                    if attempt < 2 and ("429" in str(exc) or "503" in str(exc)):
                        await asyncio.sleep(1.5 * (2 ** attempt))
                        continue
                    raise
            if is_sensitive:
                await asyncio.sleep(0.8)

        if resp is None:
            raise last_err or RuntimeError("empty response")

        feed = feedparser.parse(resp.text)
        # Sort entries newest-first before slicing so relevance-sorted feeds (e.g. Google News) never drop today's breaking news
        sorted_entries = sorted(
            feed.entries or [],
            key=lambda e: _parse_entry_time(e),
            reverse=True,
        )

        for entry in sorted_entries[:40]:
            title = html.unescape(html.unescape((entry.get("title") or "").strip())).replace("\xa0", " ").strip()
            if not title:
                continue
            link = (entry.get("link") or "").strip()
            imgs = extract_rss_images(entry, base_url=link or source["url"])
            articles.append({
                "title": title,
                "content": _extract_content(entry),
                "url": link,
                "source": source["name"],
                "category": source.get("category", "综合"),
                "channel_id": source.get("channel_id", "space"),
                "published_at": _parse_entry_time(entry),
                "lang": source.get("lang", "en"),
                "cover_image": imgs[0] if imgs else "",
                "images": imgs,
            })
        if src_id:
            db.record_source_health(src_id, "ok", len(articles), "")
    except Exception as e:
        logger.error(f"RSS [{source.get('name')}]: {e}")
        if src_id:
            db.record_source_health(src_id, "error", 0, str(e))

    return articles


async def fetch(channel_id: Optional[str] = None) -> List[Dict[str, Any]]:
    active_channels = {c["id"] for c in db.list_channels() if c["enabled"]}
    if channel_id:
        active_channels = {channel_id}
    sources = [
        s for s in db.list_sources(enabled_only=True)
        if s["source_type"] == "rss" and s["channel_id"] in active_channels
    ]
    if not sources:
        return []

    host_sems: Dict[str, asyncio.Semaphore] = {}
    for src in sources:
        hk = _host_key(src["url"])
        if hk not in host_sems:
            host_sems[hk] = asyncio.Semaphore(1 if hk in _RATE_SENSITIVE_HOSTS else 2)

    async with httpx.AsyncClient(**config.get_httpx_kwargs(timeout=25.0)) as client:
        tasks = [
            _fetch_single_feed(
                client,
                src,
                host_sems[_host_key(src["url"])],
                _host_key(src["url"]) in _RATE_SENSITIVE_HOSTS,
            )
            for src in sources
        ]
        results = await asyncio.gather(*tasks)

    articles: List[Dict[str, Any]] = []
    for r in results:
        articles.extend(r)

    logger.info(f"RSS ({len(sources)} feeds): {len(articles)} articles total")
    return articles


async def test_feed(url: str) -> Dict[str, Any]:
    """测试单个 RSS/Atom 链接是否可访问并返回样例条数与首条标题/图片（带 SSRF 校验）"""
    try:
        safe_url = validate_public_url(url)
        async with httpx.AsyncClient(**config.get_httpx_kwargs(timeout=15.0)) as client:
            resp = await client.get(safe_url)
            resp.raise_for_status()
        feed = feedparser.parse(resp.text)
        entries = feed.entries or []
        if not entries:
            return {"ok": False, "message": "能访问但未解析到 RSS/Atom 条目", "count": 0}
        sample = entries[0]
        imgs = extract_rss_images(sample, base_url=sample.get("link", url))
        return {
            "ok": True,
            "message": f"连通正常，解析到 {len(entries)} 条内容",
            "feed_title": feed.feed.get("title", ""),
            "count": len(entries),
            "sample_title": sample.get("title", ""),
            "sample_image": imgs[0] if imgs else "",
        }
    except Exception as e:
        return {"ok": False, "message": f"请求失败: {e}", "count": 0}
