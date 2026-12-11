"""
ASN 2.0 - 哔哩哔哩（B站）图文动态发布适配器
遵循 SocialSisterYi/bilibili-API-collect 规范，纯 httpx 异步实现：
- 网页二维码扫码登录（Passport QR Generate + Poll）
- 手动 Cookie 登录兜底
- BFS 图床上传（支持远程图片自动代理下载或本地上传/航警截图，最多 9 张）
- 图文动态直发（/x/dynamic/feed/create/dyn）
"""
import base64
import io
import logging
import os
import re
from typing import Any, Dict, List
from urllib.parse import parse_qs, urlparse

import httpx
import qrcode
from PIL import Image

import asn_config as config
from asn_fetchers.asn_media import fetch_and_cache_image
from asn_publishers import BasePublisher

logger = logging.getLogger(__name__)

_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)

_QR_GEN_URL = "https://passport.bilibili.com/x/passport-login/web/qrcode/generate"
_QR_POLL_URL = "https://passport.bilibili.com/x/passport-login/web/qrcode/poll"
_NAV_URL = "https://api.bilibili.com/x/web-interface/nav"
_SPI_URL = "https://api.bilibili.com/x/frontend/finger/spi"
_UPLOAD_BFS_URL = "https://api.bilibili.com/x/dynamic/feed/draw/upload_bfs"
_CREATE_DYN_URL = "https://api.bilibili.com/x/dynamic/feed/create/dyn"


def _make_qr_data_url(text: str) -> str:
    qr = qrcode.QRCode(version=1, box_size=8, border=2)
    qr.add_data(text)
    qr.make(fit=True)
    img = qr.make_image(fill_color="black", back_color="white")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{b64}"


def _build_cookies(cred: Dict[str, Any]) -> Dict[str, str]:
    c = {}
    for k in ("SESSDATA", "bili_jct", "DedeUserID", "buvid3", "buvid4"):
        if cred.get(k):
            c[k] = str(cred[k])
    return c


def _base_headers(referer: str = "https://t.bilibili.com/") -> Dict[str, str]:
    return {
        "User-Agent": _UA,
        "Origin": "https://t.bilibili.com",
        "Referer": referer,
        "Accept": "application/json, text/plain, */*",
    }


def parse_cookie_string(raw_cookie: str) -> Dict[str, str]:
    result: Dict[str, str] = {}
    for part in re.split(r";\s*", (raw_cookie or "").strip()):
        if "=" in part:
            k, v = part.split("=", 1)
            k = k.strip()
            v = v.strip()
            if k in ("SESSDATA", "bili_jct", "DedeUserID", "buvid3", "buvid4"):
                result[k] = v
    return result


class BilibiliDynamicPublisher(BasePublisher):
    platform_id = "bilibili_dynamic"
    platform_name = "哔哩哔哩动态"

    async def _fetch_buvid3(self, client: httpx.AsyncClient) -> str:
        try:
            r = await client.get(_SPI_URL, headers=_base_headers("https://www.bilibili.com/"))
            j = r.json()
            return (j.get("data") or {}).get("b_3", "")
        except Exception:
            return ""

    async def generate_qr(self) -> Dict[str, Any]:
        async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
            resp = await client.get(_QR_GEN_URL, headers=_base_headers("https://www.bilibili.com/"))
            resp.raise_for_status()
            data = resp.json()
            if data.get("code") != 0:
                raise RuntimeError(data.get("message") or "获取 B站二维码失败")
            qr_url = data["data"]["url"]
            qr_key = data["data"]["qrcode_key"]
            return {
                "ok": True,
                "qrcode_key": qr_key,
                "login_url": qr_url,
                "qr_data_url": _make_qr_data_url(qr_url),
            }

    async def poll_qr(self, qrcode_key: str) -> Dict[str, Any]:
        async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
            resp = await client.get(
                _QR_POLL_URL,
                params={"qrcode_key": qrcode_key},
                headers=_base_headers("https://www.bilibili.com/"),
            )
            resp.raise_for_status()
            payload = resp.json()
            d = payload.get("data") or {}
            code = d.get("code", -1)

            if code == 86101:
                return {"status": "waiting", "message": "等待手机 B站 App 扫码..."}
            if code == 86090:
                return {"status": "scanned", "message": "已扫码，请在手机上点击确认登录"}
            if code == 86038:
                return {"status": "expired", "message": "二维码已过期，请重新生成"}
            if code != 0:
                return {"status": "error", "message": d.get("message") or f"扫码状态异常 ({code})"}

            # Success! Extract cookies from response cookies AND redirect URL query params
            cred: Dict[str, Any] = {}
            for k in ("SESSDATA", "bili_jct", "DedeUserID", "buvid3"):
                val = resp.cookies.get(k)
                if val:
                    cred[k] = val

            redir_url = d.get("url") or ""
            if redir_url:
                qs = parse_qs(urlparse(redir_url).query)
                for k in ("SESSDATA", "bili_jct", "DedeUserID"):
                    if not cred.get(k) and qs.get(k):
                        cred[k] = qs[k][0]

            if not cred.get("buvid3"):
                cred["buvid3"] = await self._fetch_buvid3(client)

            if not cred.get("SESSDATA") or not cred.get("bili_jct"):
                return {"status": "error", "message": "登录成功但未能提取完整凭证，请尝试手动粘贴 Cookie"}

            profile = await self._fetch_nav(cred)
            if not profile.get("logged_in"):
                return {"status": "error", "message": "凭证校验失败，请重试"}

            cred.update({
                "uname": profile.get("uname", ""),
                "mid": profile.get("mid", 0),
                "face": profile.get("face", ""),
            })
            config.save_bili_credentials(cred)
            return {
                "status": "confirmed",
                "message": f"已绑定 B站账号：{cred['uname']}",
                "account": profile,
            }

    async def login_with_cookie(self, raw_cookie: str) -> Dict[str, Any]:
        cred = parse_cookie_string(raw_cookie)
        if not cred.get("SESSDATA") or not cred.get("bili_jct"):
            return {"ok": False, "message": "Cookie 缺少 SESSDATA 或 bili_jct 字段"}

        async with httpx.AsyncClient(timeout=15.0) as client:
            if not cred.get("buvid3"):
                cred["buvid3"] = await self._fetch_buvid3(client)

        profile = await self._fetch_nav(cred)
        if not profile.get("logged_in"):
            return {"ok": False, "message": "Cookie 无效或已过期，请重新复制"}

        cred.update({
            "uname": profile.get("uname", ""),
            "mid": profile.get("mid", 0),
            "face": profile.get("face", ""),
        })
        config.save_bili_credentials(cred)
        return {"ok": True, "message": f"已绑定 B站账号：{cred['uname']}", "account": profile}

    async def _fetch_nav(self, cred: Dict[str, Any]) -> Dict[str, Any]:
        if not cred.get("SESSDATA") or not cred.get("bili_jct"):
            return {"logged_in": False}
        try:
            async with httpx.AsyncClient(timeout=15.0, cookies=_build_cookies(cred)) as client:
                resp = await client.get(_NAV_URL, headers=_base_headers("https://www.bilibili.com/"))
                resp.raise_for_status()
                j = resp.json()
                data = j.get("data") or {}
                if j.get("code") == 0 and data.get("isLogin"):
                    return {
                        "logged_in": True,
                        "uname": data.get("uname", ""),
                        "mid": data.get("mid", 0),
                        "face": data.get("face", ""),
                        "level": (data.get("level_info") or {}).get("current_level", 0),
                    }
        except Exception as e:
            logger.warning(f"Bilibili nav check error: {e}")
        return {"logged_in": False}

    async def check_auth(self) -> Dict[str, Any]:
        cred = config.get_bili_credentials()
        if not cred:
            return {"logged_in": False}
        profile = await self._fetch_nav(cred)
        if profile.get("logged_in"):
            return profile
        return {"logged_in": False, "expired": True}

    def logout(self):
        config.clear_bili_credentials()

    async def _upload_single_image(self, client: httpx.AsyncClient, cred: Dict[str, Any], image_url: str) -> Dict[str, Any]:
        local_path, mime = await fetch_and_cache_image(image_url)
        with open(local_path, "rb") as f:
            raw_bytes = f.read()

        # Inspect dimensions & convert WEBP to JPEG if needed for broad Bilibili compatibility
        width, height = 0, 0
        filename = os.path.basename(local_path)
        try:
            with Image.open(io.BytesIO(raw_bytes)) as im:
                width, height = im.size
                if im.format == "WEBP":
                    out = io.BytesIO()
                    im.convert("RGB").save(out, format="JPEG", quality=92)
                    raw_bytes = out.getvalue()
                    mime = "image/jpeg"
                    filename = os.path.splitext(filename)[0] + ".jpg"
        except Exception as e:
            logger.debug(f"PIL inspect warning: {e}")

        files = {"file_up": (filename, raw_bytes, mime)}
        form = {
            "biz": "new_dyn",
            "category": "daily",
            "csrf": cred["bili_jct"],
        }
        resp = await client.post(
            _UPLOAD_BFS_URL,
            data=form,
            files=files,
            headers=_base_headers("https://t.bilibili.com/"),
        )
        resp.raise_for_status()
        j = resp.json()
        if j.get("code") != 0:
            raise RuntimeError(f"图片上传失败 ({j.get('code')}): {j.get('message')}")
        d = j.get("data") or {}
        return {
            "img_src": d.get("image_url", ""),
            "img_width": int(d.get("image_width") or width or 1280),
            "img_height": int(d.get("image_height") or height or 720),
            "img_size": round(len(raw_bytes) / 1024.0, 2),
        }

    async def publish(self, content: str, image_urls: List[str], **kwargs) -> Dict[str, Any]:
        cred = config.get_bili_credentials()
        if not cred.get("SESSDATA") or not cred.get("bili_jct"):
            raise RuntimeError("尚未登录 B站账号，请先扫码绑定")

        text = (content or "").strip()
        if not text:
            raise RuntimeError("动态文案不能为空")

        clean_imgs = [u.strip() for u in (image_urls or []) if u and u.strip()][:9]

        async with httpx.AsyncClient(timeout=45.0, cookies=_build_cookies(cred)) as client:
            if not cred.get("buvid3"):
                b3 = await self._fetch_buvid3(client)
                if b3:
                    cred["buvid3"] = b3
                    client.cookies.set("buvid3", b3)
                    config.save_bili_credentials(cred)

            uploaded_pics = []
            for idx, img_url in enumerate(clean_imgs):
                try:
                    pic_meta = await self._upload_single_image(client, cred, img_url)
                    uploaded_pics.append(pic_meta)
                except Exception as e:
                    raise RuntimeError(f"第 {idx + 1} 张图片上传失败: {e}") from e

            dyn_req: Dict[str, Any] = {
                "content": {
                    "contents": [
                        {
                            "raw_text": text,
                            "type": 1,
                            "biz_id": "",
                        }
                    ]
                },
                "scene": 2 if uploaded_pics else 1,
                "meta": {
                    "app_meta": {
                        "from": "create.dynamic.web",
                        "mobi_app": "web",
                    }
                },
            }
            if uploaded_pics:
                dyn_req["pics"] = uploaded_pics

            headers = {
                **_base_headers("https://t.bilibili.com/"),
                "Content-Type": "application/json",
            }
            resp = await client.post(
                _CREATE_DYN_URL,
                params={"csrf": cred["bili_jct"]},
                json={"dyn_req": dyn_req},
                headers=headers,
            )
            resp.raise_for_status()
            j = resp.json()
            if j.get("code") != 0:
                raise RuntimeError(f"B站动态发布失败 ({j.get('code')}): {j.get('message')}")

            d = j.get("data") or {}
            dyn_id = str(d.get("dyn_id_str") or d.get("dyn_id") or "")
            publish_url = f"https://t.bilibili.com/{dyn_id}" if dyn_id else "https://t.bilibili.com/"
            logger.info(f"Bilibili dynamic published: {publish_url} ({len(uploaded_pics)} pics)")
            return {
                "ok": True,
                "dynamic_id": dyn_id,
                "publish_url": publish_url,
                "uploaded_count": len(uploaded_pics),
            }


bilibili_publisher = BilibiliDynamicPublisher()
