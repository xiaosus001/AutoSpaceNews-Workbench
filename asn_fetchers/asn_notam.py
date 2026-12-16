"""
ASN 2.5 - 航天航警（FAA TFR + 中国 9 大 FIR Autorouter + NGA 海警）与空间站实时态势引擎
1. FAA 官方 SPACE OPERATIONS & 航天相关 HAZARDS TFR（XML 精确多边形）
2. 中国 9 大飞行情报区（ZBPE/ZGZU/ZJSA/ZPKM/ZLHW/ZSHA/ZHWH/ZWUQ/ZYSH）Autorouter 免费账号直连
3. NGA 海事安全广播分海区容错拉取
4. 支持单条与批量多段原始 NOTAM/海警文本解析，并自动匹配最近发射场与估计方位角（°）
5. 基于 CelesTrak 公开 GP 星历实时推算 ISS（国际空间站）与 CSS（中国天宫空间站）星下点坐标
"""
import hashlib
import json
import logging
import math
import re
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

import httpx

import asn_config as config
import asn_db as db

logger = logging.getLogger(__name__)

_NGA_MSI_URL = "https://msi.nga.mil/api/publications/broadcast-warn"
_FAA_TFR_LIST_URL = "https://tfr.faa.gov/tfrapi/exportTfrList"
_FAA_TFR_XML_URL = "https://tfr.faa.gov/download/detail_{nid}.xml"
_AUTOROUTER_TOKEN_URL = "https://api.autorouter.aero/v1.0/oauth2/token"
_AUTOROUTER_NOTAM_URL = "https://api.autorouter.aero/v1.0/notam"
_CELESTRAK_STATIONS_URL = "https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=json"

_CHINA_FIRS = ["ZGZU", "ZJSA", "ZPKM", "ZLHW", "ZBPE", "ZSHA", "ZHWH", "ZWUQ", "ZYSH"]
_US_SPACE_FIRS = ["KZHU", "KZHO", "KZJX", "KZMA", "KZLA", "KZDC"]
_LAUNCH_SITE_TFR_HINTS = (
    "BROWNSVILLE", "BOCA CHICA", "STARBASE", "CAPE CANAVERAL",
    "KENNEDY", "WALLOPS", "VANDENBERG", "KODIAK", "MCGREGOR", "VAN HORN",
)

_SPACE_HAZARD_KEYWORDS = (
    "ROCKET", "SPACE", "LAUNCH", "AEROSPACE", "DEBRIS", "SPLASHDOWN",
    "BOOSTER", "RE-ENTRY", "REENTRY", "PAYLOAD", "SATELLITE", "FAIRING",
    "HAZARDOUS OPERATIONS", "FALLING", "UNMANNED", "MISSILE", "STAGE",
    "TEMPORARY DANGER AREA", "TEMPORARY RESTRICTED AREA",
    "航天", "火箭", "落区", "残骸", "发射", "卫星", "禁航", "临时危险区",
)

LAUNCH_SITES: List[Dict[str, Any]] = [
    {"id": "wenchang", "name": "文昌航天发射场 / 海南商发", "country": "中国", "lat": 19.6145, "lon": 110.9510},
    {"id": "jiuquan", "name": "酒泉卫星发射中心", "country": "中国", "lat": 40.9606, "lon": 100.2983},
    {"id": "xichang", "name": "西昌卫星发射中心", "country": "中国", "lat": 28.2460, "lon": 102.0266},
    {"id": "taiyuan", "name": "太原卫星发射中心", "country": "中国", "lat": 38.8491, "lon": 111.6080},
    {"id": "haiyang", "name": "东方航天港（海阳海上发射）", "country": "中国", "lat": 36.6900, "lon": 121.2500},
    {"id": "ksc", "name": "肯尼迪航天中心 / 卡纳维拉尔角", "country": "美国", "lat": 28.5729, "lon": -80.6490},
    {"id": "starbase", "name": "SpaceX Starbase (博卡奇卡)", "country": "美国", "lat": 25.9972, "lon": -97.1560},
    {"id": "vandenberg", "name": "范登堡太空军基地", "country": "美国", "lat": 34.7420, "lon": -120.5724},
    {"id": "wallops", "name": "瓦洛普斯飞行设施", "country": "美国", "lat": 37.8402, "lon": -75.4881},
    {"id": "kourou", "name": "圭亚那航天中心 (库鲁)", "country": "欧洲", "lat": 5.2390, "lon": -52.7680},
    {"id": "tanegashima", "name": "种子岛宇宙中心", "country": "日本", "lat": 30.4009, "lon": 130.9777},
    {"id": "sriharikota", "name": "萨蒂什·达万航天中心", "country": "印度", "lat": 13.7199, "lon": 80.2304},
    {"id": "baikonur", "name": "拜科努尔航天发射场", "country": "俄罗斯", "lat": 45.9650, "lon": 63.3050},
    {"id": "vostochny", "name": "东方航天发射场", "country": "俄罗斯", "lat": 51.8844, "lon": 128.3340},
    {"id": "mahia", "name": "Rocket Lab LC-1 (玛希亚)", "country": "新西兰", "lat": -39.2615, "lon": 177.8649},
]


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def _bearing_deg(lat1: float, lon1: float, lat2: float, lon2: float) -> int:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return int((math.degrees(math.atan2(y, x)) + 360) % 360)


def find_nearest_launch_site(lat: float, lon: float) -> str:
    best_site = None
    best_dist = 1e9
    for s in LAUNCH_SITES:
        d = _haversine_km(lat, lon, s["lat"], s["lon"])
        if d < best_dist:
            best_dist = d
            best_site = s
    if best_site and best_dist < 4500:
        az = _bearing_deg(best_site["lat"], best_site["lon"], lat, lon)
        return f"{best_site['name']} ({int(best_dist)}km · 方位{az}°)"
    return ""


def _dms_to_deg(deg: float, minutes: float = 0.0, seconds: float = 0.0, hemi: str = "N") -> float:
    val = abs(deg) + minutes / 60.0 + seconds / 3600.0
    if hemi.upper() in ("S", "W"):
        val = -val
    return round(val, 5)


def _valid_latlon(lat: float, lon: float) -> bool:
    return -90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0


def _circle_polygon(lat: float, lon: float, radius_km: float, steps: int = 24) -> List[List[float]]:
    pts = []
    d_lat = radius_km / 111.32
    d_lon = radius_km / (111.32 * max(0.15, math.cos(math.radians(lat))))
    for i in range(steps):
        ang = 2 * math.pi * i / steps
        pts.append([round(lat + d_lat * math.sin(ang), 5), round(lon + d_lon * math.cos(ang), 5)])
    return pts


def _extract_coords_from_segment(seg: str) -> List[List[float]]:
    coords: List[List[float]] = []

    p_nga = re.compile(
        r"(\d{1,2})-(\d{1,2}(?:\.\d+)?)(?:-(\d{1,2}(?:\.\d+)?))?\s*([NS])[\s,;/]+"
        r"(\d{1,3})-(\d{1,2}(?:\.\d+)?)(?:-(\d{1,2}(?:\.\d+)?))?\s*([EW])",
        re.IGNORECASE,
    )
    for m in p_nga.finditer(seg):
        lat = _dms_to_deg(float(m.group(1)), float(m.group(2)), float(m.group(3) or 0), m.group(4))
        lon = _dms_to_deg(float(m.group(5)), float(m.group(6)), float(m.group(7) or 0), m.group(8))
        if _valid_latlon(lat, lon):
            coords.append([lat, lon])
    if coords:
        return coords

    p_icao_prefix = re.compile(
        r"([NS])\s*(\d{2})(\d{2})(\d{2}(?:\.\d+)?)?[\s,/\-]*"
        r"([EW])\s*(\d{3})(\d{2})(\d{2}(?:\.\d+)?)?",
        re.IGNORECASE,
    )
    for m in p_icao_prefix.finditer(seg):
        lat = _dms_to_deg(float(m.group(2)), float(m.group(3)), float(m.group(4) or 0), m.group(1))
        lon = _dms_to_deg(float(m.group(6)), float(m.group(7)), float(m.group(8) or 0), m.group(5))
        if _valid_latlon(lat, lon):
            coords.append([lat, lon])
    if coords:
        return coords

    p_icao_suffix = re.compile(
        r"(\d{2})(\d{2})(\d{2})?\s*([NS])[\s,/\-]*"
        r"(\d{3})(\d{2})(\d{2})?\s*([EW])",
        re.IGNORECASE,
    )
    for m in p_icao_suffix.finditer(seg):
        lat = _dms_to_deg(float(m.group(1)), float(m.group(2)), float(m.group(3) or 0), m.group(4))
        lon = _dms_to_deg(float(m.group(5)), float(m.group(6)), float(m.group(7) or 0), m.group(8))
        if _valid_latlon(lat, lon):
            coords.append([lat, lon])
    if coords:
        return coords

    p_sym = re.compile(
        r"(\d{1,2})°\s*(\d{1,2}(?:\.\d+)?)['′]?\s*(?:(\d{1,2}(?:\.\d+)?)[\"″]?)?\s*([NS])[\s,;]+"
        r"(\d{1,3})°\s*(\d{1,2}(?:\.\d+)?)['′]?\s*(?:(\d{1,2}(?:\.\d+)?)[\"″]?)?\s*([EW])",
        re.IGNORECASE,
    )
    for m in p_sym.finditer(seg):
        lat = _dms_to_deg(float(m.group(1)), float(m.group(2)), float(m.group(3) or 0), m.group(4))
        lon = _dms_to_deg(float(m.group(5)), float(m.group(6)), float(m.group(7) or 0), m.group(8))
        if _valid_latlon(lat, lon):
            coords.append([lat, lon])
    if coords:
        return coords

    p_dec = re.compile(
        r"([NS])?\s*(-?\d{1,2}\.\d{2,6})\s*([NS])?[\s,;]+([EW])?\s*(-?\d{1,3}\.\d{2,6})\s*([EW])?",
        re.IGNORECASE,
    )
    for m in p_dec.finditer(seg):
        lat = float(m.group(2))
        lon = float(m.group(5))
        h1 = (m.group(1) or m.group(3) or "").upper()
        h2 = (m.group(4) or m.group(6) or "").upper()
        if h1 == "S":
            lat = -abs(lat)
        if h2 == "W":
            lon = -abs(lon)
        if _valid_latlon(lat, lon):
            coords.append([round(lat, 5), round(lon, 5)])

    return coords


def parse_notam_text(raw_text: str, title: str = "", code: str = "", region: str = "") -> Dict[str, Any]:
    text = (raw_text or "").strip()
    segments = re.split(r"(?:\bAREA\s+[A-Z0-9]+\b|\bZONE\s+[A-Z0-9]+\b|\b[A-Z]\.\s+BOUNDED|\b\d\.\s+BOUNDED)", text, flags=re.IGNORECASE)
    if len(segments) <= 1:
        segments = [text]

    polygons: List[List[List[float]]] = []
    for seg in segments:
        pts = _extract_coords_from_segment(seg)
        if len(pts) >= 3:
            if pts[0] == pts[-1] and len(pts) > 3:
                pts = pts[:-1]
            polygons.append(pts)
        elif len(pts) == 1:
            rad_m = re.search(r"(?:RADIUS|WITHIN)\s*(?:OF\s*)?(\d+(?:\.\d+)?)\s*(NM|KM|MILE)", seg, re.IGNORECASE)
            radius_km = 25.0
            if rad_m:
                val = float(rad_m.group(1))
                unit = rad_m.group(2).upper()
                radius_km = val * 1.852 if unit == "NM" else (val * 1.609 if unit == "MILE" else val)
            polygons.append(_circle_polygon(pts[0][0], pts[0][1], max(5.0, min(300.0, radius_km))))

    if not polygons:
        all_pts = _extract_coords_from_segment(text)
        if len(all_pts) >= 3:
            if all_pts[0] == all_pts[-1] and len(all_pts) > 3:
                all_pts = all_pts[:-1]
            polygons.append(all_pts)
        elif len(all_pts) == 1:
            polygons.append(_circle_polygon(all_pts[0][0], all_pts[0][1], 25.0))

    all_flat = [p for poly in polygons for p in poly]
    center_lat = round(sum(p[0] for p in all_flat) / len(all_flat), 4) if all_flat else None
    center_lon = round(sum(p[1] for p in all_flat) / len(all_flat), 4) if all_flat else None

    if not code:
        m_code = re.search(r"\b([A-Z]\d{4}/\d{2}|HYDROPAC\s+\d+/\d+|HYDROLANT\s+\d+/\d+|NAVAREA\s+[IVX]+\s+\d+/\d+)\b", text, re.IGNORECASE)
        if m_code:
            code = m_code.group(1).upper()

    valid_from, valid_to = "", ""
    m_bc = re.search(r"B\)\s*(\d{10})\s*C\)\s*(\d{10})", text)
    if m_bc:
        valid_from = f"20{m_bc.group(1)[:2]}-{m_bc.group(1)[2:4]}-{m_bc.group(1)[4:6]} {m_bc.group(1)[6:8]}:{m_bc.group(1)[8:10]} UTC"
        valid_to = f"20{m_bc.group(2)[:2]}-{m_bc.group(2)[2:4]}-{m_bc.group(2)[4:6]} {m_bc.group(2)[6:8]}:{m_bc.group(2)[8:10]} UTC"
    else:
        m_z = re.search(r"(\d{6}Z)\s*(?:TO|-)\s*(\d{6}Z)", text, re.IGNORECASE)
        if m_z:
            valid_from, valid_to = m_z.group(1).upper(), m_z.group(2).upper()

    low = text.lower()
    hazard_type = "rocket"
    if "splashdown" in low or "溅落" in low:
        hazard_type = "splashdown"
    elif "debris" in low or "残骸" in low or "falling" in low:
        hazard_type = "debris"
    elif "airspace" in low or "danger area" in low or "禁飞" in low:
        hazard_type = "airspace"

    nearest_site = find_nearest_launch_site(center_lat, center_lon) if center_lat is not None and center_lon is not None else ""

    if not title:
        first_line = next((ln.strip() for ln in text.splitlines() if ln.strip()), "航天航警落区")
        title = (f"{code} · " if code and code not in first_line else "") + first_line[:68]

    return {
        "code": code,
        "title": title,
        "raw_text": text,
        "region": region or "航警解析",
        "hazard_type": hazard_type,
        "valid_from": valid_from,
        "valid_to": valid_to,
        "polygons": polygons,
        "center_lat": center_lat,
        "center_lon": center_lon,
        "nearest_site": nearest_site,
    }


def parse_multi_notams(raw_text: str, title: str = "", region: str = "手动解析") -> List[Dict[str, Any]]:
    """支持一次粘贴多条航警（按空行或 NOTAM 编号头自动拆分）"""
    chunks = re.split(r"\n\s*\n+(?=(?:[A-Z]\d{4}/\d{2}|HYDROPAC|HYDROLANT|NAVAREA|Q\)|A\)))", (raw_text or "").strip())
    if len(chunks) <= 1:
        p = parse_notam_text(raw_text, title=title, region=region)
        return [p] if p["polygons"] else []

    out = []
    for idx, ch in enumerate(chunks, 1):
        sub_title = f"{title} #{idx}" if title else ""
        p = parse_notam_text(ch, title=sub_title, region=region)
        if p["polygons"]:
            out.append(p)
    if not out:
        p = parse_notam_text(raw_text, title=title, region=region)
        if p["polygons"]:
            out.append(p)
    return out


def _is_aerospace_warning(text: str) -> bool:
    up = (text or "").upper()
    return any(kw in up for kw in _SPACE_HAZARD_KEYWORDS)


def _parse_faa_xml_notam(xml_text: str, meta: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    blocks = re.findall(r"<AbdMergedArea[^>]*>(.*?)</AbdMergedArea>", xml_text, flags=re.DOTALL | re.IGNORECASE)
    if not blocks:
        blocks = [xml_text]

    polygons: List[List[List[float]]] = []
    for blk in blocks:
        lats = re.findall(r"<geoLat[^>]*>\s*([^<\s]+)\s*</geoLat>", blk, flags=re.IGNORECASE)
        lons = re.findall(r"<geoLong[^>]*>\s*([^<\s]+)\s*</geoLong>", blk, flags=re.IGNORECASE)
        pts: List[List[float]] = []
        for la_s, lo_s in zip(lats, lons):
            try:
                la = float(la_s[:-1]) * (-1 if la_s[-1].upper() == "S" else 1) if la_s[-1].isalpha() else float(la_s)
                lo = float(lo_s[:-1]) * (-1 if lo_s[-1].upper() == "W" else 1) if lo_s[-1].isalpha() else float(lo_s)
                if _valid_latlon(la, lo):
                    pts.append([round(la, 5), round(lo, 5)])
            except Exception:
                continue
        if len(pts) >= 3:
            if pts[0] == pts[-1] and len(pts) > 3:
                pts = pts[:-1]
            polygons.append(pts)

    if not polygons:
        c_lat = re.search(r"<geoLat[^>]*>\s*([^<\s]+)\s*</geoLat>", xml_text, flags=re.IGNORECASE)
        c_lon = re.search(r"<geoLong[^>]*>\s*([^<\s]+)\s*</geoLong>", xml_text, flags=re.IGNORECASE)
        rad = re.search(r"<valRadiusArc[^>]*>\s*([\d.]+)\s*</valRadiusArc>", xml_text, flags=re.IGNORECASE)
        if c_lat and c_lon:
            try:
                la_s, lo_s = c_lat.group(1), c_lon.group(1)
                la = float(la_s[:-1]) * (-1 if la_s[-1].upper() == "S" else 1) if la_s[-1].isalpha() else float(la_s)
                lo = float(lo_s[:-1]) * (-1 if lo_s[-1].upper() == "W" else 1) if lo_s[-1].isalpha() else float(lo_s)
                r_km = (float(rad.group(1)) * 1.852) if rad else 25.0
                if _valid_latlon(la, lo):
                    polygons.append(_circle_polygon(la, lo, max(5.0, min(300.0, r_km))))
            except Exception:
                pass

    if not polygons:
        return None

    all_flat = [p for poly in polygons for p in poly]
    center_lat = round(sum(p[0] for p in all_flat) / len(all_flat), 4)
    center_lon = round(sum(p[1] for p in all_flat) / len(all_flat), 4)

    eff_m = re.search(r"<dateEffective[^>]*>\s*([^<]+)\s*</dateEffective>", xml_text, flags=re.IGNORECASE)
    exp_m = re.search(r"<dateExpire[^>]*>\s*([^<]+)\s*</dateExpire>", xml_text, flags=re.IGNORECASE)
    txt_m = re.search(r"<txtDescrTraditional[^>]*>(.*?)</txtDescrTraditional>", xml_text, flags=re.DOTALL | re.IGNORECASE)
    raw_txt = re.sub(r"\s+", " ", (txt_m.group(1) if txt_m else meta.get("description", ""))).strip()

    code = f"FDC {meta.get('notam_id', '')}".strip()
    tfr_type = str(meta.get("type") or "SPACE OPERATIONS").upper()
    tag = "航天发射禁飞区" if "SPACE" in tfr_type else "航天/危险空域"
    desc = str(meta.get("description") or "").strip()

    return {
        "id": "faa_" + hashlib.md5(code.encode("utf-8")).hexdigest()[:12],
        "source_type": "faa_notam",
        "code": code,
        "title": f"[{tag}] {desc or code} ({code})",
        "raw_text": raw_txt or desc,
        "region": f"FAA {meta.get('facility', '')} {meta.get('state', '')}".strip(),
        "hazard_type": "rocket" if "SPACE" in tfr_type else "airspace",
        "valid_from": eff_m.group(1).strip() if eff_m else str(meta.get("creation_date", "")),
        "valid_to": exp_m.group(1).strip() if exp_m else "",
        "polygons": polygons,
        "center_lat": center_lat,
        "center_lon": center_lon,
        "nearest_site": find_nearest_launch_site(center_lat, center_lon),
        "created_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }


async def _fetch_faa_space_tfrs(client: httpx.AsyncClient) -> Tuple[List[Dict[str, Any]], bool]:
    results: List[Dict[str, Any]] = []
    ok = False
    try:
        resp = await client.get(_FAA_TFR_LIST_URL)
        resp.raise_for_status()
        items = resp.json()
        ok = True
        targets = []
        for it in items:
            t_up = str(it.get("type", "")).upper()
            desc_up = str(it.get("description", "")).upper()
            if (
                "SPACE" in t_up
                or _is_aerospace_warning(desc_up)
                or (t_up in ("HAZARDS", "SPECIAL") and any(h in desc_up for h in _LAUNCH_SITE_TFR_HINTS))
            ):
                targets.append(it)
        for it in targets[:30]:
            nid = str(it.get("notam_id", "")).replace("/", "_")
            if not nid:
                continue
            try:
                xr = await client.get(_FAA_TFR_XML_URL.format(nid=nid))
                xr.raise_for_status()
                parsed = _parse_faa_xml_notam(xr.text, it)
                if parsed:
                    results.append(parsed)
            except Exception as e:
                logger.debug(f"FAA TFR detail {nid} skipped: {e}")
        logger.info(f"FAA Space/Launch-site TFRs fetched: {len(results)}")
    except Exception as e:
        logger.warning(f"FAA TFR fetch failed: {e}")
    return results, ok


async def _fetch_china_fir_autorouter(client: httpx.AsyncClient) -> Tuple[List[Dict[str, Any]], bool]:
    """若用户配置了免费的 Autorouter.aero 账号，自动拉取中国 9 大 FIR + 美国星舰/卡角/范登堡核心 FIR 的实时及未来航天 NOTAM"""
    cred = config.get_autorouter_credentials()
    if not cred.get("email") or not cred.get("password"):
        return [], False
    results: List[Dict[str, Any]] = []
    ok = False
    try:
        tok_resp = await client.post(
            _AUTOROUTER_TOKEN_URL,
            data={
                "grant_type": "client_credentials",
                "client_id": cred["email"],
                "client_secret": cred["password"],
            },
        )
        tok_resp.raise_for_status()
        access_token = tok_resp.json().get("access_token")
        if not access_token:
            return [], False

        ok = True
        headers = {"Authorization": f"Bearer {access_token}"}
        all_firs = [(fir, "china_fir", "中国航警", f"中国 FIR {fir}") for fir in _CHINA_FIRS] + [
            (fir, "faa_notam", "美国航警", f"美国 FIR {fir}") for fir in _US_SPACE_FIRS
        ]
        for fir, src_type, tag_prefix, reg_label in all_firs:
            try:
                r = await client.get(
                    _AUTOROUTER_NOTAM_URL,
                    params={"itemas": json.dumps([fir]), "offset": 0, "limit": 100},
                    headers=headers,
                )
                if r.status_code != 200:
                    continue
                for row in r.json().get("rows", []):
                    iteme = str(row.get("iteme") or "")
                    if not _is_aerospace_warning(iteme):
                        continue
                    code = f"{row.get('series', '')}{row.get('number', '')}/{str(row.get('year', ''))[-2:]}".strip()
                    parsed = parse_notam_text(iteme, code=code, region=reg_label)
                    if not parsed["polygons"]:
                        continue
                    site_hint = parsed["nearest_site"].split(" (")[0] if parsed["nearest_site"] else fir
                    id_prefix = "cn_" if src_type == "china_fir" else "ar_us_"
                    parsed["id"] = id_prefix + hashlib.md5(f"{fir}:{code}".encode("utf-8")).hexdigest()[:12]
                    parsed["source_type"] = src_type
                    parsed["title"] = f"[{tag_prefix}] {site_hint} · {code}"
                    if row.get("startvalidity"):
                        parsed["valid_from"] = datetime.fromtimestamp(int(row["startvalidity"]), tz=timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
                    if row.get("endvalidity"):
                        parsed["valid_to"] = datetime.fromtimestamp(int(row["endvalidity"]), tz=timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
                    parsed["created_at"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
                    results.append(parsed)
            except Exception as e:
                logger.debug(f"Autorouter FIR {fir} skipped: {e}")
        logger.info(f"Autorouter CN+US aerospace NOTAMs fetched: {len(results)}")
    except Exception as e:
        logger.warning(f"Autorouter FIR fetch failed: {e}")
    return results, ok


async def fetch_auto_notams() -> List[Dict[str, Any]]:
    parsed_list: List[Dict[str, Any]] = []
    succeeded_sources: List[str] = []
    async with httpx.AsyncClient(**config.get_httpx_kwargs(timeout=20.0)) as client:
        # 1. FAA Space Operations & Launch-Site Hazards TFRs
        faa_items, faa_ok = await _fetch_faa_space_tfrs(client)
        parsed_list.extend(faa_items)
        if faa_ok:
            succeeded_sources.append("faa_notam")

        # 2. China 9-FIR + US Space FIRs via Autorouter (if configured)
        ar_items, ar_ok = await _fetch_china_fir_autorouter(client)
        parsed_list.extend(ar_items)
        if ar_ok:
            succeeded_sources.append("china_fir")

        # 3. NGA MSI Global Maritime Broadcast Warnings
        try:
            resp = await client.get(_NGA_MSI_URL, params={"output": "json", "status": "A"})
            resp.raise_for_status()
            data = resp.json()
            succeeded_sources.append("nga_msi")
            warnings = data.get("broadcast-warn") or data.get("results") or []
            for w in warnings:
                txt = str(w.get("text") or "")
                if not _is_aerospace_warning(txt):
                    continue
                nav_area = str(w.get("navArea") or "NGA")
                code = f"NAVAREA {nav_area} {w.get('msgNumber', '')}/{w.get('msgYear', '')}".strip()
                parsed = parse_notam_text(txt, code=code, region=f"NGA {nav_area}")
                if not parsed["polygons"]:
                    continue
                tag = "航天器溅落区" if "SPLASHDOWN" in txt.upper() else ("火箭残骸落区" if "DEBRIS" in txt.upper() else "火箭发射禁航区")
                site_hint = parsed["nearest_site"].split(" (")[0] if parsed["nearest_site"] else f"NAVAREA {nav_area}"
                parsed["title"] = f"[{tag}] {site_hint} · {code}"
                parsed["id"] = "nga_" + hashlib.md5(f"{code}:{txt[:80]}".encode("utf-8")).hexdigest()[:12]
                parsed["source_type"] = "nga_msi"
                parsed["valid_from"] = str(w.get("issueDate") or parsed["valid_from"])
                parsed["valid_to"] = str(w.get("cancelDate") or parsed["valid_to"])
                parsed["created_at"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
                parsed_list.append(parsed)
        except Exception as e:
            logger.warning(f"NGA MSI fetch skipped: {e}")

    db.save_auto_notams(parsed_list, succeeded_sources=succeeded_sources)
    logger.info(f"Total auto aerospace NOTAM/NOTMAR saved: {len(parsed_list)} (sources ok: {succeeded_sources})")
    return parsed_list


# ============================================================
# 空间站实时星下点推算（ISS 国际空间站 + CSS 中国天宫空间站）
# ============================================================
_stations_cache: Dict[str, Any] = {"ts": 0.0, "data": []}


def _gmst_rad(unix_ts: float) -> float:
    jd = unix_ts / 86400.0 + 2440587.5
    d = jd - 2451545.0
    gmst_deg = (280.46061837 + 360.98564736629 * d) % 360.0
    return math.radians(gmst_deg)


def _propagate_gp_subpoint(gp: Dict[str, Any], target_ts: float) -> Tuple[float, float, float]:
    """基于 CelesTrak OMM/GP 轨道根数推算近圆轨道空间站当前星下点（经纬度与轨高 km）"""
    epoch_str = str(gp.get("EPOCH") or "")
    dt_epoch = datetime.fromisoformat(epoch_str.replace("Z", "+00:00"))
    if dt_epoch.tzinfo is None:
        dt_epoch = dt_epoch.replace(tzinfo=timezone.utc)
    dt_sec = target_ts - dt_epoch.timestamp()

    n_rev_day = float(gp.get("MEAN_MOTION", 15.5))
    inc = math.radians(float(gp.get("INCLINATION", 51.6)))
    raan0 = math.radians(float(gp.get("RA_OF_ASC_NODE", 0.0)))
    argp = math.radians(float(gp.get("ARG_OF_PERICENTER", 0.0)))
    m0 = math.radians(float(gp.get("MEAN_ANOMALY", 0.0)))

    # Semi-major axis & J2 nodal precession
    n_rad_s = n_rev_day * 2.0 * math.pi / 86400.0
    mu = 398600.4418
    a_km = (mu / (n_rad_s ** 2)) ** (1.0 / 3.0)
    alt_km = round(max(300.0, a_km - 6371.0), 1)
    re = 6378.137
    j2 = 1.08262668e-3
    raan_dot = -1.5 * n_rad_s * j2 * ((re / a_km) ** 2) * math.cos(inc)

    raan = raan0 + raan_dot * dt_sec
    u = argp + m0 + n_rad_s * dt_sec

    x_orb = math.cos(u)
    y_orb = math.sin(u)
    x_eci = math.cos(raan) * x_orb - math.sin(raan) * math.cos(inc) * y_orb
    y_eci = math.sin(raan) * x_orb + math.cos(raan) * math.cos(inc) * y_orb
    z_eci = math.sin(inc) * y_orb

    lat = math.degrees(math.asin(max(-1.0, min(1.0, z_eci))))
    lon = (math.degrees(math.atan2(y_eci, x_eci) - _gmst_rad(target_ts)) + 540.0) % 360.0 - 180.0
    return round(lat, 3), round(lon, 3), alt_km


async def fetch_live_stations() -> List[Dict[str, Any]]:
    now_ts = time.time()
    if _stations_cache["data"] and now_ts - _stations_cache["ts"] < 300:
        # Re-propagate cached GP elements for fresh instant position!
        gps = _stations_cache["data"]
    else:
        gps = []
        try:
            async with httpx.AsyncClient(**config.get_httpx_kwargs(timeout=12.0)) as client:
                r = await client.get(_CELESTRAK_STATIONS_URL)
                r.raise_for_status()
                all_sats = r.json()
                for sat in all_sats:
                    cid = int(sat.get("NORAD_CAT_ID", 0))
                    if cid in (25544, 48274):  # 25544=ISS, 48274=CSS(天和核心舱)
                        gps.append(sat)
                if gps:
                    _stations_cache["data"] = gps
                    _stations_cache["ts"] = now_ts
        except Exception as e:
            logger.warning(f"CelesTrak stations fetch skipped: {e}")

    out = []
    for gp in gps:
        cid = int(gp.get("NORAD_CAT_ID", 0))
        lat, lon, alt = _propagate_gp_subpoint(gp, now_ts)
        track = []
        for step in range(-6, 16):
            tl, tlo, _ = _propagate_gp_subpoint(gp, now_ts + step * 180)
            track.append([tl, tlo])
        out.append({
            "norad_id": cid,
            "name": "中国天宫空间站 (CSS)" if cid == 48274 else "国际空间站 (ISS)",
            "lat": lat,
            "lon": lon,
            "alt_km": alt,
            "track": track,
        })

    if not out:
        try:
            async with httpx.AsyncClient(**config.get_httpx_kwargs(timeout=8.0)) as client:
                r = await client.get("https://api.wheretheiss.at/v1/satellites/25544")
                if r.status_code == 200:
                    d = r.json()
                    out.append({
                        "norad_id": 25544,
                        "name": "国际空间站 (ISS)",
                        "lat": round(float(d["latitude"]), 3),
                        "lon": round(float(d["longitude"]), 3),
                        "alt_km": round(float(d.get("altitude", 420.0)), 1),
                        "track": [],
                    })
        except Exception:
            pass
    return out
