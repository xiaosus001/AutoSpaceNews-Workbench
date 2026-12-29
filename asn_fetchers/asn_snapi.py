"""
ASN 2.0 - Spaceflight News API v4 抓取器
同时拉取 Articles / Blogs / Reports 三个端点，完整保留高清 image_url 配图。
"""
import asyncio
import logging
from datetime import datetime, timedelta, timezone
from typing import Dict, List

import httpx

import asn_config as config
import asn_db as db

logger = logging.getLogger(__name__)

_ENDPOINTS = [
    ("https://api.spaceflightnewsapi.net/v4/articles/", 100),
    ("https://api.spaceflightnewsapi.net/v4/blogs/", 30),
    ("https://api.spaceflightnewsapi.net/v4/reports/", 20),
]


async def _fetch_endpoint(client: httpx.AsyncClient, url: str, limit: int, since: str) -> List[Dict]:
    items = []
    params = {
        "limit": limit,
        "published_at__gt": since,
        "ordering": "-published_at",
    }
    resp = await client.get(url, params=params)
    resp.raise_for_status()
    data = resp.json()
    for item in data.get("results", []):
        link = (item.get("url") or "").strip()
        title = (item.get("title") or "").strip()
        if not title or not link:
            continue

        published_at = item.get("published_at", "")
        if published_at:
            try:
                dt = datetime.fromisoformat(published_at.replace("Z", "+00:00"))
                published_at = dt.strftime("%Y-%m-%d %H:%M:%S")
            except Exception:
                published_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        else:
            published_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

        summary = (item.get("summary") or "").strip()
        if len(summary) > config.CONTENT_PREVIEW:
            summary = summary[:config.CONTENT_PREVIEW]

        img_url = (item.get("image_url") or "").strip()
        images = [img_url] if img_url.startswith(("http://", "https://")) else []

        items.append({
            "title": title,
            "content": summary,
            "url": link,
            "source": item.get("news_site", "SpaceflightNewsAPI"),
            "channel_id": "space",
            "published_at": published_at,
            "lang": "en",
            "cover_image": images[0] if images else "",
            "images": images,
        })
    return items


async def fetch() -> List[Dict]:
    # Check if enabled in DB
    sources = [s for s in db.list_sources(enabled_only=True) if s["source_type"] == "snapi"]
    if not sources:
        return []
    src_id = sources[0]["id"]

    since = (datetime.now(timezone.utc) - timedelta(days=10)).strftime("%Y-%m-%dT%H:%M:%S")
    articles: List[Dict] = []
    seen_urls = set()

    try:
        async with httpx.AsyncClient(**config.get_httpx_kwargs(timeout=30.0)) as client:
            results = await asyncio.gather(
                *[_fetch_endpoint(client, ep, lim, since) for ep, lim in _ENDPOINTS],
                return_exceptions=True,
            )
            for res in results:
                if isinstance(res, Exception):
                    logger.warning(f"SNAPI sub-endpoint warning: {res}")
                    continue
                for a in res:
                    if a["url"] not in seen_urls:
                        seen_urls.add(a["url"])
                        articles.append(a)
        db.record_source_health(src_id, "ok", len(articles), "")
    except Exception as e:
        logger.error(f"SpaceflightNewsAPI: {e}")
        db.record_source_health(src_id, "error", 0, str(e))

    logger.info(f"SpaceflightNewsAPI v4: {len(articles)} articles/blogs/reports")
    return articles
