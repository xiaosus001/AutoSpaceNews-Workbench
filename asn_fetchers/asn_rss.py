"""
ASN 2.0 - RSS/Atom 数据源抓取器
从 SQLite 动态读取启用的 RSS 源，并发抓取、提取文章配图并记录源健康状态。
"""
import asyncio
import logging
import re
from datetime import datetime
from typing import Any, Dict, List, Optional

import feedparser
import httpx

import asn_config as config
import asn_db as db
from asn_fetchers.asn_media import extract_rss_images, validate_public_url

logger = logging.getLogger(__name__)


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
    content = re.sub(r"\s+", " ", content).strip()
    if len(content) > config.CONTENT_PREVIEW:
        content = content[:config.CONTENT_PREVIEW]
    return content


async def _fetch_single_feed(client: httpx.AsyncClient, source: Dict[str, Any]) -> List[Dict[str, Any]]:
    articles: List[Dict[str, Any]] = []
    src_id = source.get("id", "")
    try:
        resp = await client.get(source["url"])
        resp.raise_for_status()
        feed = feedparser.parse(resp.text)

        for entry in feed.entries[:30]:
            title = (entry.get("title") or "").strip()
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

    async with httpx.AsyncClient(**config.get_httpx_kwargs(timeout=25.0)) as client:
        tasks = [_fetch_single_feed(client, src) for src in sources]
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
