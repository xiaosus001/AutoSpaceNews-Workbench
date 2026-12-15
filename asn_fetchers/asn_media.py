"""
ASN 2.0 - 多级图片提取、防盗链代理与本地缓存引擎
1. 从 RSS entry 提取 media:content / enclosure / 正文 <img>
2. 异步抓取原文 HTML 提取 og:image / twitter:image / 正文高清配图
3. 代理并本地缓存远程图片（解决前端裂图 + 为 B站图床上传提供本地文件）
4. 处理本地上传与航警地图截图保存
"""
import asyncio
import base64
import hashlib
import io
import ipaddress
import logging
import os
import re
import socket
import uuid
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urljoin, urlparse

import httpx
from bs4 import BeautifulSoup
from PIL import Image

import asn_config as config

logger = logging.getLogger(__name__)

_BAD_IMG_PATTERNS = (
    "pixel", "tracker", "1x1", "spacer", "blank.", "gravatar", "avatar",
    "emoji", "smilies", "icon", "favicon", "logo-small", "sprite", "doubleclick",
    "ads.", "adserver", "analytics", "facebook.com/tr", "twitter.com/i/",
    "data:image", ".svg", "badge", "button",
)


def is_valid_image_url(url: str) -> bool:
    if not url:
        return False
    u = url.strip()
    if not u.startswith(("http://", "https://")):
        return False
    low = u.lower()
    if any(p in low for p in _BAD_IMG_PATTERNS):
        return False
    return True


def _pick_best_srcset(srcset: str) -> str:
    if not srcset:
        return ""
    best_url = ""
    best_w = -1
    for part in srcset.split(","):
        tokens = part.strip().split()
        if not tokens:
            continue
        u = tokens[0]
        w = 0
        if len(tokens) > 1 and tokens[1].endswith("w"):
            try:
                w = int(tokens[1][:-1])
            except ValueError:
                w = 0
        if w >= best_w:
            best_w = w
            best_url = u
    return best_url


def extract_rss_images(entry: Any, base_url: str = "") -> List[str]:
    imgs: List[str] = []

    def add(u: str):
        if not u:
            return
        full = urljoin(base_url, u.strip()) if base_url else u.strip()
        if is_valid_image_url(full) and full not in imgs:
            imgs.append(full)

    # 1. media:content & media:thumbnail
    for key in ("media_content", "media_thumbnail"):
        items = getattr(entry, key, None) or entry.get(key, [])
        if isinstance(items, list):
            for it in items:
                if isinstance(it, dict):
                    mtype = str(it.get("type", "")).lower()
                    medium = str(it.get("medium", "")).lower()
                    if not mtype or "image" in mtype or medium == "image":
                        add(it.get("url", ""))

    # 2. enclosures & links
    for enc in entry.get("enclosures", []) or []:
        if isinstance(enc, dict):
            etype = str(enc.get("type", "")).lower()
            if not etype or etype.startswith("image/"):
                add(enc.get("href", "") or enc.get("url", ""))

    for lnk in entry.get("links", []) or []:
        if isinstance(lnk, dict) and str(lnk.get("type", "")).lower().startswith("image/"):
            add(lnk.get("href", ""))

    # 3. HTML in content / summary / description
    html_blobs = []
    for c in entry.get("content", []) or []:
        if isinstance(c, dict) and c.get("value"):
            html_blobs.append(c["value"])
    if entry.get("summary"):
        html_blobs.append(entry["summary"])
    if entry.get("description"):
        html_blobs.append(entry["description"])

    for html in html_blobs:
        if "<img" not in str(html).lower():
            continue
        for m in re.finditer(r'<img[^>]+src=["\']([^"\']+)["\']', str(html), re.IGNORECASE):
            add(m.group(1))

    return imgs[:8]


async def extract_page_images(url: str, max_images: int = 8) -> List[str]:
    if not url or not url.startswith(("http://", "https://")):
        return []
    imgs: List[str] = []

    def add(u: str):
        if not u:
            return
        full = urljoin(url, u.strip())
        if is_valid_image_url(full) and full not in imgs:
            imgs.append(full)

    try:
        async with httpx.AsyncClient(**config.get_httpx_kwargs(timeout=15.0)) as client:
            resp = await client.get(url)
            resp.raise_for_status()
            ctype = resp.headers.get("content-type", "").lower()
            if "html" not in ctype and "xml" not in ctype:
                return []
            soup = BeautifulSoup(resp.text[:350000], "html.parser")

            # Meta tags first (highest signal hero image)
            for attr, val in (
                ("property", "og:image"),
                ("property", "og:image:secure_url"),
                ("name", "twitter:image"),
                ("name", "twitter:image:src"),
            ):
                for meta in soup.find_all("meta", attrs={attr: val}):
                    add(meta.get("content", ""))

            # Article body images
            container = soup.find("article") or soup.find("main") or soup.body
            if container:
                for img in container.find_all("img"):
                    # Filter small thumbnails if explicit dimensions exist
                    w_attr = img.get("width")
                    h_attr = img.get("height")
                    try:
                        if w_attr and int(str(w_attr).replace("px", "")) < 180:
                            continue
                        if h_attr and int(str(h_attr).replace("px", "")) < 120:
                            continue
                    except ValueError:
                        pass

                    cand = (
                        _pick_best_srcset(img.get("srcset", "") or img.get("data-srcset", ""))
                        or img.get("data-original", "")
                        or img.get("data-lazy-src", "")
                        or img.get("data-src", "")
                        or img.get("src", "")
                    )
                    add(cand)
                    if len(imgs) >= max_images:
                        break
    except Exception as e:
        logger.debug(f"Page image extract skipped for {url}: {e}")

    return imgs[:max_images]


async def enrich_articles_images(articles: List[Dict], max_fetch: int = 20, concurrency: int = 6) -> List[Dict]:
    """为缺少图片的最新文章并发补抓原文 og:image（限制数量以保持刷新速度）"""
    cfg = config.get_ai_config()
    if not cfg.get("fetch_images", True):
        return articles

    targets = [a for a in articles if not a.get("images") and a.get("url")][:max_fetch]
    if not targets:
        return articles

    sem = asyncio.Semaphore(concurrency)

    async def _worker(art: Dict):
        async with sem:
            found = await extract_page_images(art["url"], max_images=4)
            if found:
                art["images"] = found
                art["cover_image"] = found[0]

    await asyncio.gather(*[_worker(a) for a in targets], return_exceptions=True)
    return articles


async def extract_page_text(url: str, max_chars: int = 5000) -> str:
    """抓取原文网页主体纯文本（带 SSRF 校验），用于站内文章多源汇总阅读"""
    if not url or not url.startswith(("http://", "https://")):
        return ""
    try:
        safe_url = validate_public_url(url)
    except ValueError:
        return ""

    try:
        import html as _html
        async with httpx.AsyncClient(**config.get_httpx_kwargs(timeout=12.0)) as client:
            resp = await client.get(
                safe_url,
                headers={"Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8"},
            )
            if resp.status_code != 200 or "html" not in (resp.headers.get("content-type", "") or "").lower():
                return ""
            raw = resp.text[:350_000]

        # Strip non-content blocks
        cleaned = re.sub(r"<!--.*?-->", " ", raw, flags=re.DOTALL)
        cleaned = re.sub(
            r"<(script|style|noscript|nav|header|footer|aside|svg|form|iframe)[^>]*>.*?</\1>",
            " ",
            cleaned,
            flags=re.IGNORECASE | re.DOTALL,
        )

        # Prefer <article> or <main> container if substantial
        scope = cleaned
        for tag in ("article", "main"):
            m = re.search(rf"<{tag}\b[^>]*>(.*?)</{tag}>", cleaned, flags=re.IGNORECASE | re.DOTALL)
            if m and len(m.group(1)) > 400:
                scope = m.group(1)
                break

        paras: List[str] = []
        for pm in re.finditer(r"<(?:p|h2|h3|li)\b[^>]*>(.*?)</(?:p|h2|h3|li)>", scope, flags=re.IGNORECASE | re.DOTALL):
            txt = re.sub(r"<[^>]+>", " ", pm.group(1))
            txt = _html.unescape(_html.unescape(txt)).replace("\xa0", " ")
            txt = re.sub(r"\s+", " ", txt).strip()
            if len(txt) >= 24 and txt not in paras:
                paras.append(txt)
            if sum(len(x) for x in paras) >= max_chars:
                break

        result = "\n\n".join(paras)
        return result[:max_chars].strip()
    except Exception as e:
        logger.debug(f"Page text extract skipped for {url}: {e}")
        return ""


def _ext_from_content_type(ctype: str, url: str = "") -> str:
    low = (ctype or "").lower()
    if "png" in low:
        return ".png"
    if "webp" in low:
        return ".webp"
    if "gif" in low:
        return ".gif"
    if "jpeg" in low or "jpg" in low:
        return ".jpg"
    path = urlparse(url).path.lower()
    for ext in (".png", ".webp", ".gif", ".jpg", ".jpeg"):
        if path.endswith(ext):
            return ".jpg" if ext == ".jpeg" else ext
    return ".jpg"


def _mime_from_ext(ext: str) -> str:
    return {
        ".png": "image/png",
        ".webp": "image/webp",
        ".gif": "image/gif",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
    }.get(ext.lower(), "image/jpeg")


_FAKE_IP_NET = ipaddress.ip_network("198.18.0.0/15")


def validate_public_url(url: str) -> str:
    """
    SSRF 防护：仅允许 http/https 公网地址，拦截回环、内网、链路本地与保留 IP。
    兼容 Clash/TUN 模式使用的 198.18.0.0/15 Fake-IP（仅当目标为域名而非纯 IP 字面量时放行）。
    """
    u = (url or "").strip()
    parsed = urlparse(u)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("仅支持 http/https 有效链接")

    host = parsed.hostname.lower().strip(".")
    if host in ("localhost", "ip6-localhost") or host.endswith((".local", ".internal", ".localhost")):
        raise ValueError("禁止访问本地或内网地址")

    is_ip_literal = False
    try:
        ip_obj = ipaddress.ip_address(host)
        is_ip_literal = True
        ips = [ip_obj]
    except ValueError:
        try:
            infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM)
            ips = [ipaddress.ip_address(info[4][0]) for info in infos]
        except socket.gaierror as e:
            raise ValueError(f"域名解析失败: {host}") from e

    for ip in ips:
        if not is_ip_literal and ip.version == 4 and ip in _FAKE_IP_NET:
            continue
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_multicast
            or ip.is_reserved
            or ip.is_unspecified
        ):
            raise ValueError(f"禁止访问内网或保留地址: {host}")

    return u


async def fetch_and_cache_image(url: str) -> Tuple[str, str]:
    """
    下载并本地缓存远程图片，返回 (local_file_path, content_type)。
    支持处理已有本地 /api/media/uploads/<name> 路径，带 SSRF 校验与重定向逐跳校验。
    """
    os.makedirs(config.MEDIA_CACHE_DIR, exist_ok=True)
    os.makedirs(config.UPLOAD_DIR, exist_ok=True)

    if url.startswith("/api/media/uploads/"):
        fname = os.path.basename(url)
        fpath = os.path.join(config.UPLOAD_DIR, fname)
        if os.path.exists(fpath):
            ext = os.path.splitext(fpath)[1]
            return fpath, _mime_from_ext(ext)
        raise FileNotFoundError(f"Uploaded image not found: {fname}")

    if url.startswith("/api/media/cache/"):
        fname = os.path.basename(url)
        fpath = os.path.join(config.MEDIA_CACHE_DIR, fname)
        if os.path.exists(fpath):
            ext = os.path.splitext(fpath)[1]
            return fpath, _mime_from_ext(ext)

    url = validate_public_url(url)

    url_hash = hashlib.md5(url.encode("utf-8")).hexdigest()
    for ext in (".jpg", ".png", ".webp", ".gif"):
        cached = os.path.join(config.MEDIA_CACHE_DIR, f"{url_hash}{ext}")
        if os.path.exists(cached) and os.path.getsize(cached) > 256:
            return cached, _mime_from_ext(ext)

    parsed = urlparse(url)
    kwargs = config.get_httpx_kwargs(timeout=20.0)
    kwargs["follow_redirects"] = False
    kwargs["headers"] = {
        **kwargs.get("headers", {}),
        "Referer": f"{parsed.scheme}://{parsed.netloc}/",
        "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
    }

    current_url = url
    async with httpx.AsyncClient(**kwargs) as client:
        resp = None
        for _ in range(5):
            resp = await client.get(current_url)
            if resp.status_code in (301, 302, 303, 307, 308) and resp.headers.get("location"):
                next_url = urljoin(current_url, resp.headers["location"])
                current_url = validate_public_url(next_url)
                continue
            break
        assert resp is not None
        resp.raise_for_status()
        raw = resp.content
        if len(raw) < 100 or len(raw) > 20 * 1024 * 1024:
            raise ValueError(f"Invalid image size: {len(raw)} bytes")
        ctype = resp.headers.get("content-type", "image/jpeg").split(";")[0].strip()
        if not ctype.startswith("image/"):
            if not (raw[:3] == b"\xff\xd8\xff" or raw[:8] == b"\x89PNG\r\n\x1a\n" or raw[:4] == b"RIFF" or raw[:3] == b"GIF"):
                raise ValueError(f"Not an image response: {ctype}")
            ctype = "image/jpeg"
        ext = _ext_from_content_type(ctype, url)
        out_path = os.path.join(config.MEDIA_CACHE_DIR, f"{url_hash}{ext}")
        with open(out_path, "wb") as f:
            f.write(raw)
        return out_path, _mime_from_ext(ext)


def save_uploaded_bytes(data: bytes, filename: str = "upload.png") -> Dict[str, str]:
    os.makedirs(config.UPLOAD_DIR, exist_ok=True)
    # Pillow 真实图像格式验证（防止伪造扩展名上传 HTML/脚本）
    try:
        with Image.open(io.BytesIO(data)) as im:
            fmt = (im.format or "").upper()
            im.verify()
    except Exception as e:
        raise ValueError("上传文件不是有效的图片格式（仅支持 PNG/JPG/WEBP/GIF）") from e

    ext_map = {"PNG": ".png", "JPEG": ".jpg", "WEBP": ".webp", "GIF": ".gif"}
    ext = ext_map.get(fmt)
    if not ext:
        raise ValueError(f"不支持的图片格式: {fmt}")

    out_name = f"{uuid.uuid4().hex[:12]}{ext}"
    out_path = os.path.join(config.UPLOAD_DIR, out_name)
    with open(out_path, "wb") as f:
        f.write(data)
    return {
        "filename": out_name,
        "local_path": out_path,
        "url": f"/api/media/uploads/{out_name}",
    }


def save_base64_image(data_url: str, prefix: str = "map") -> Dict[str, str]:
    """保存前端传来的 data:image/png;base64,...（用于航警地图一键截图入稿）"""
    if "," in data_url:
        header, b64 = data_url.split(",", 1)
        ext = ".png" if "png" in header.lower() else ".jpg"
    else:
        b64 = data_url
        ext = ".png"
    raw = base64.b64decode(b64)
    return save_uploaded_bytes(raw, f"{prefix}{ext}")
