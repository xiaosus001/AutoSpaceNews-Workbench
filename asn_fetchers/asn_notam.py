"""
ASN 2.0 - 航天航警（NOTAM / NGA 海警落区）抓取与坐标解析模块
参考开源方案 PyNotam 与 rtphokie/map_space_notams_notmars：
1. 自动抓取 NGA Maritime Safety Information (MSI) 全球海事安全广播（免费开放 JSON API）中的航天发射/残骸落区/溅落禁航区
2. 通用航警报文解析器：支持中国民航 NOTAM（N281500E1082000 / N2815E10820）、NGA 度分格式（28-15.5N 108-20.3E）、十进制度及圆形禁区
3. 自动匹配全球主要航天发射场并计算方位与距离
"""
import hashlib
import logging
import math
import re
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

import httpx

import asn_config as config
import asn_db as db

logger = logging.getLogger(__name__)

_NGA_MSI_URL = "https://msi.nga.mil/api/publications/broadcast-warn"
_FAA_TFR_LIST_URL = "https://tfr.faa.gov/tfrapi/exportTfrList"
_FAA_TFR_XML_URL = "https://tfr.faa.gov/download/detail_{nid}.xml"

_SPACE_HAZARD_KEYWORDS = (
    "ROCKET", "SPACE", "LAUNCH", "AEROSPACE", "DEBRIS", "SPLASHDOWN",
    "BOOSTER", "RE-ENTRY", "REENTRY", "PAYLOAD", "SATELLITE", "FAIRING",
    "HAZARDOUS OPERATIONS", "FALLING", "UNMANNED", "MISSILE", "STAGE",
    "航天", "火箭", "落区", "残骸", "发射", "卫星", "禁航", "临时危险区",
)

# 全球主要航天发射场坐标（供地图标注与落区自动关联）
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


def find_nearest_launch_site(lat: float, lon: float) -> str:
    best_name = ""
    best_dist = 1e9
    for s in LAUNCH_SITES:
        d = _haversine_km(lat, lon, s["lat"], s["lon"])
        if d < best_dist:
            best_dist = d
            best_name = f"{s['name']} ({int(d)} km)"
    return best_name if best_dist < 4500 else ""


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

    # Pattern 1: NGA MSI dashed format e.g. 28-15.5N 108-20.3E or 28-15-30N 108-20-15E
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

    # Pattern 2: ICAO/China compact format N281500E1082000 or N2815E10820 or N281530.5E1082015.2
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

    # Pattern 3: Suffix compact format 281500N1082000E or 2815N 10820E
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

    # Pattern 4: Degrees/minutes symbols e.g. 28°15'30"N 108°20'15"E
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

    # Pattern 5: Decimal degrees e.g. 28.25, 108.33 or N28.25 E108.33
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
    """
    解析原始航警/NOTAM/NOTMAR 报文，支持单区或多落区（AREA A / AREA B / 1. / 2.）及圆形禁区。
    """
    text = (raw_text or "").strip()
    # Split into sub-areas if markers like AREA A / AREA 1 / A. / B. exist
    segments = re.split(r"(?:\bAREA\s+[A-Z0-9]+\b|\bZONE\s+[A-Z0-9]+\b|\b[A-Z]\.\s+BOUNDED|\b\d\.\s+BOUNDED)", text, flags=re.IGNORECASE)
    if len(segments) <= 1:
        segments = [text]

    polygons: List[List[List[float]]] = []
    for seg in segments:
        pts = _extract_coords_from_segment(seg)
        if len(pts) >= 3:
            # Remove closing duplicate point if identical to first
            if pts[0] == pts[-1] and len(pts) > 3:
                pts = pts[:-1]
            polygons.append(pts)
        elif len(pts) == 1:
            # Check for radius (NM or KM)
            rad_m = re.search(r"(?:RADIUS|WITHIN)\s*(?:OF\s*)?(\d+(?:\.\d+)?)\s*(NM|KM|MILE)", seg, re.IGNORECASE)
            radius_km = 25.0
            if rad_m:
                val = float(rad_m.group(1))
                unit = rad_m.group(2).upper()
                radius_km = val * 1.852 if unit == "NM" else (val * 1.609 if unit == "MILE" else val)
            polygons.append(_circle_polygon(pts[0][0], pts[0][1], max(5.0, min(300.0, radius_km))))

    # Fallback: parse entire text as one polygon if splitting lost vertices
    if not polygons:
        all_pts = _extract_coords_from_segment(text)
        if len(all_pts) >= 3:
            if all_pts[0] == all_pts[-1] and len(all_pts) > 3:
                all_pts = all_pts[:-1]
            polygons.append(all_pts)
        elif len(all_pts) == 1:
            polygons.append(_circle_polygon(all_pts[0][0], all_pts[0][1], 25.0))

    # Compute overall centroid
    all_flat = [p for poly in polygons for p in poly]
    center_lat = round(sum(p[0] for p in all_flat) / len(all_flat), 4) if all_flat else None
    center_lon = round(sum(p[1] for p in all_flat) / len(all_flat), 4) if all_flat else None

    # Extract NOTAM code & time windows if present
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


def _is_aerospace_warning(text: str) -> bool:
    up = (text or "").upper()
    return any(kw in up for kw in _SPACE_HAZARD_KEYWORDS)


def _parse_faa_xml_notam(xml_text: str, meta: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """解析 FAA XNOTAM-Update XML 中的精确多边形坐标与时间窗"""
    # Extract all <Avx> geoLat / geoLong pairs per <AbdMergedArea> or entire doc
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

    # Check circular TFR fallback if no polygon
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


async def _fetch_faa_space_tfrs(client: httpx.AsyncClient) -> List[Dict[str, Any]]:
    results: List[Dict[str, Any]] = []
    try:
        resp = await client.get(_FAA_TFR_LIST_URL)
        resp.raise_for_status()
        items = resp.json()
        targets = [
            it for it in items
            if "SPACE" in str(it.get("type", "")).upper()
            or _is_aerospace_warning(str(it.get("description", "")))
        ]
        for it in targets[:15]:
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
        logger.info(f"FAA Space TFRs fetched: {len(results)}")
    except Exception as e:
        logger.warning(f"FAA TFR fetch failed: {e}")
    return results


async def fetch_auto_notams() -> List[Dict[str, Any]]:
    """
    自动并行抓取：
    1. FAA 官方 SPACE OPERATIONS 航天禁飞区（XNOTAM XML 精确多边形）
    2. NGA Maritime Safety Information (MSI) 全球航天发射/落区/溅落海警通告
    """
    parsed_list: List[Dict[str, Any]] = []
    async with httpx.AsyncClient(**config.get_httpx_kwargs(timeout=25.0)) as client:
        # 1. FAA Space Operations TFRs
        faa_items = await _fetch_faa_space_tfrs(client)
        parsed_list.extend(faa_items)

        # 2. NGA MSI Global Maritime Broadcast Warnings
        try:
            resp = await client.get(_NGA_MSI_URL, params={"output": "json", "status": "A"})
            resp.raise_for_status()
            data = resp.json()
            warnings = data.get("broadcast-warn") or data.get("results") or []

            for w in warnings:
                txt = str(w.get("text") or "")
                if not _is_aerospace_warning(txt):
                    continue
                nav_area = str(w.get("navArea") or "NGA")
                msg_num = str(w.get("msgNumber") or "")
                msg_year = str(w.get("msgYear") or "")
                code = f"NAVAREA {nav_area} {msg_num}/{msg_year}".strip()
                subregion = str(w.get("subregion") or nav_area)
                parsed = parse_notam_text(txt, code=code, region=f"NGA {nav_area} ({subregion})")
                if not parsed["polygons"]:
                    continue
                if "SPLASHDOWN" in txt.upper():
                    tag = "航天器溅落区"
                elif "DEBRIS" in txt.upper() or "FALLING" in txt.upper():
                    tag = "火箭残骸落区"
                elif "ROCKET" in txt.upper() or "LAUNCH" in txt.upper() or "SPACE" in txt.upper():
                    tag = "火箭发射禁航区"
                else:
                    tag = "航天/危险作业区"

                site_hint = parsed["nearest_site"].split(" (")[0] if parsed["nearest_site"] else f"NAVAREA {nav_area}"
                parsed["title"] = f"[{tag}] {site_hint} · {code}"
                parsed["id"] = "nga_" + hashlib.md5(f"{code}:{txt[:80]}".encode("utf-8")).hexdigest()[:12]
                parsed["source_type"] = "nga_msi"
                parsed["valid_from"] = str(w.get("issueDate") or parsed["valid_from"])
                parsed["valid_to"] = str(w.get("cancelDate") or parsed["valid_to"])
                parsed["created_at"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
                parsed_list.append(parsed)
            logger.info(f"NGA MSI aerospace NOTMARs fetched: {len(parsed_list) - len(faa_items)}")
        except Exception as e:
            logger.warning(f"NGA MSI fetch skipped (will retry next cycle): {e}")

    db.save_auto_notams(parsed_list)
    logger.info(f"Total auto aerospace NOTAM/NOTMAR saved: {len(parsed_list)}")
    return parsed_list
