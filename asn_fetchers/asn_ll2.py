"""
ASN 2.0 - Launch Library 2 (The Space Devs) 全球火箭发射日程抓取器
获取即将发射的全球火箭任务、倒计时窗口、发射场经纬度与高清任务配图。
主接口触发 429 限流时自动回退到官方开发镜像 lldev.thespacedevs.com。
"""
import logging
from typing import Any, Dict, List

import httpx

import asn_config as config
import asn_db as db

logger = logging.getLogger(__name__)

_LL2_URLS = [
    "https://ll.thespacedevs.com/2.2.0/launch/upcoming/?limit=30&mode=detailed",
    "https://lldev.thespacedevs.com/2.2.0/launch/upcoming/?limit=30&mode=detailed",
]


def _safe_float(val: Any):
    try:
        return float(val) if val is not None and val != "" else None
    except (ValueError, TypeError):
        return None


async def fetch_launches() -> List[Dict[str, Any]]:
    sources = [s for s in db.list_sources(enabled_only=True) if s["source_type"] == "ll2"]
    src_id = sources[0]["id"] if sources else ""

    last_err = ""
    raw_results = []
    async with httpx.AsyncClient(**config.get_httpx_kwargs(timeout=25.0)) as client:
        for url in _LL2_URLS:
            try:
                resp = await client.get(url)
                if resp.status_code == 429:
                    last_err = "429 rate limited, switching mirror"
                    continue
                resp.raise_for_status()
                data = resp.json()
                raw_results = data.get("results", [])
                if raw_results:
                    break
            except Exception as e:
                last_err = str(e)
                logger.warning(f"LL2 fetch failed on {url}: {e}")

    if not raw_results:
        if src_id:
            db.record_source_health(src_id, "error", 0, last_err or "empty results")
        return []

    launches: List[Dict[str, Any]] = []
    for item in raw_results:
        status = item.get("status") or {}
        lsp = item.get("launch_service_provider") or {}
        rocket_cfg = (item.get("rocket") or {}).get("configuration") or {}
        mission = item.get("mission") or {}
        orbit = (mission.get("orbit") or {}).get("name") or ""
        pad = item.get("pad") or {}
        loc = pad.get("location") or {}
        vids = item.get("vidURLs") or []
        webcast = vids[0].get("url", "") if vids and isinstance(vids[0], dict) else ""

        launches.append({
            "id": str(item.get("id", "")),
            "name": item.get("name", ""),
            "status_name": status.get("name", ""),
            "status_abbrev": status.get("abbrev", ""),
            "net": item.get("net", ""),
            "window_start": item.get("window_start", ""),
            "window_end": item.get("window_end", ""),
            "provider": lsp.get("name", ""),
            "rocket_name": rocket_cfg.get("full_name") or rocket_cfg.get("name") or "",
            "mission_name": mission.get("name", ""),
            "mission_desc": mission.get("description", ""),
            "orbit": orbit,
            "pad_name": pad.get("name", ""),
            "location_name": loc.get("name", ""),
            "country_code": loc.get("country_code", "") or lsp.get("country_code", ""),
            "lat": _safe_float(pad.get("latitude")),
            "lon": _safe_float(pad.get("longitude")),
            "image_url": item.get("image") or rocket_cfg.get("image_url") or "",
            "webcast_url": webcast,
        })

    db.save_launches(launches)
    if src_id:
        db.record_source_health(src_id, "ok", len(launches), "")
    logger.info(f"Launch Library 2: {len(launches)} upcoming launches saved")
    return launches
