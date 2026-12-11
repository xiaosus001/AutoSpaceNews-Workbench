"""
ASN 2.0 - 新浪科技航天数据源（多频道修复增强版）
覆盖新浪科技科学/前沿/数码频道，扩展商业航天与国内发射关键词并提取新闻配图。
"""
import asyncio
import logging
from datetime import datetime
from typing import Dict, List

import httpx

import asn_config as config
import asn_db as db

logger = logging.getLogger(__name__)

_SINA_API_URL = "https://feed.mix.sina.com.cn/api/roll/get"
_SINA_LIDS = ["2509", "2515", "2516"]

_SPACE_KEYWORDS = [
    "航天", "火箭", "卫星", "空间站", "载人", "探月", "探火", "深空",
    "SpaceX", "星舰", "Starship", "星链", "Starlink", "猎鹰", "Falcon",
    "NASA", "ESA", "太空", "轨道", "发射场", "长征", "天宫", "嫦娥",
    "天问", "神舟", "天舟", "月球", "火星", "商业航天", "蓝箭", "朱雀",
    "星际荣耀", "力箭", "天兵", "星河动力", "快舟", "捷龙", "千帆星座",
    "低轨卫星", "可回收火箭", "文昌", "酒泉", "太原发射", "西昌发射",
    "蓝色起源", "Blue Origin", "Rocket Lab", "宇航员", "航天员",
]


def _is_space_related(text: str) -> bool:
    low = (text or "").lower()
    return any(kw.lower() in low for kw in _SPACE_KEYWORDS)


def _extract_sina_images(item: Dict) -> List[str]:
    imgs: List[str] = []
    img_obj = item.get("img")
    if isinstance(img_obj, dict) and img_obj.get("u"):
        u = str(img_obj["u"])
        if u.startswith("//"):
            u = "https:" + u
        if u.startswith("http"):
            imgs.append(u)
    for im in item.get("images") or []:
        if isinstance(im, dict) and im.get("u"):
            u = str(im["u"])
            if u.startswith("//"):
                u = "https:" + u
            if u.startswith("http") and u not in imgs:
                imgs.append(u)
    return imgs[:6]


async def fetch() -> List[Dict]:
    sources = [s for s in db.list_sources(enabled_only=True) if s["source_type"] == "sina"]
    if not sources:
        return []
    src_id = sources[0]["id"]

    articles: List[Dict] = []
    seen = set()
    try:
        async with httpx.AsyncClient(**config.get_httpx_kwargs(timeout=15.0)) as client:
            async def _pull(lid: str):
                resp = await client.get(
                    _SINA_API_URL,
                    params={"pageid": "153", "lid": lid, "num": "50", "page": "1"},
                )
                resp.raise_for_status()
                return resp.json().get("result", {}).get("data", [])

            batches = await asyncio.gather(*[_pull(lid) for lid in _SINA_LIDS], return_exceptions=True)
            for batch in batches:
                if isinstance(batch, Exception):
                    continue
                for item in batch:
                    title = (item.get("title") or "").strip()
                    intro = (item.get("intro") or item.get("summary") or "").strip()
                    if not title or not _is_space_related(title + " " + intro):
                        continue
                    url = item.get("url") or item.get("link") or ""
                    if url and url in seen:
                        continue
                    if url:
                        seen.add(url)

                    ctime = item.get("ctime") or item.get("mtime") or ""
                    try:
                        published_at = datetime.fromtimestamp(int(ctime)).strftime("%Y-%m-%d %H:%M:%S")
                    except Exception:
                        published_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

                    imgs = _extract_sina_images(item)
                    articles.append({
                        "title": title,
                        "content": intro[:config.CONTENT_PREVIEW],
                        "url": url,
                        "source": item.get("media_name") or "新浪科技",
                        "channel_id": "space",
                        "published_at": published_at,
                        "lang": "zh",
                        "cover_image": imgs[0] if imgs else "",
                        "images": imgs,
                    })
        db.record_source_health(src_id, "ok", len(articles), "")
    except Exception as e:
        logger.error(f"新浪科技: {e}")
        db.record_source_health(src_id, "error", 0, str(e))

    logger.info(f"新浪科技: {len(articles)} space articles")
    return articles
