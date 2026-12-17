"""
ASN 2.5 - 飞书多维表格发布与读取模块（个人身份 OAuth user_access_token）
- 全程以用户个人飞书身份调用 API，不添加机器人到文档应用，不向拥有者发审批
- 支持 /wiki/{node_token}?table={table_id} 与 /base/{app_token}?table={table_id}
- 支持只读拉取表头字段与单选选项、上传新闻配图至飞书 Drive、人工确认后写入新记录
"""
import asyncio
import json
import logging
import os
import re
import secrets
import time
from datetime import datetime, timezone, timedelta
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import parse_qs, quote, urlparse

import httpx

import asn_config as config
from asn_fetchers import asn_media

logger = logging.getLogger(__name__)

_FEISHU_API = "https://open.feishu.cn/open-apis"
_REDIRECT_URI = "http://127.0.0.1:8890/api/feishu/oauth/callback"
_OAUTH_SCOPES = "docx:document wiki:wiki:readonly bitable:app drive:drive"

# In-memory CSRF state store for OAuth callback
_pending_states: Dict[str, float] = {}


def parse_feishu_table_url(url: str) -> Dict[str, str]:
    """解析飞书知识库多维表格 (/wiki/...) 或独立多维表格 (/base/...) 链接"""
    u = (url or "").strip()
    if not u:
        return {"kind": "", "token": "", "table_id": "", "view_id": ""}
    parsed = urlparse(u)
    qs = parse_qs(parsed.query)
    table_id = (qs.get("table") or [""])[0].strip()
    view_id = (qs.get("view") or [""])[0].strip()

    m_wiki = re.search(r"/wiki/([A-Za-z0-9]+)", parsed.path)
    if m_wiki:
        return {"kind": "wiki", "token": m_wiki.group(1), "table_id": table_id, "view_id": view_id}

    m_base = re.search(r"/base/([A-Za-z0-9]+)", parsed.path)
    if m_base:
        return {"kind": "base", "token": m_base.group(1), "table_id": table_id, "view_id": view_id}

    return {"kind": "", "token": "", "table_id": table_id, "view_id": view_id}


def get_status() -> Dict[str, Any]:
    cred = config.get_feishu_credentials()
    has_app = bool(cred.get("app_id") and cred.get("app_secret"))
    logged_in = bool(cred.get("user_access_token") or cred.get("refresh_token"))
    return {
        "has_app": has_app,
        "app_id": cred.get("app_id", ""),
        "table_url": cred.get("table_url", ""),
        "logged_in": logged_in,
        "user_name": cred.get("user_name", ""),
        "user_open_id": cred.get("user_open_id", ""),
        "avatar_url": cred.get("avatar_url", ""),
        "redirect_uri": _REDIRECT_URI,
        "fields": cred.get("fields") or [],
    }


def build_authorize_url() -> str:
    cred = config.get_feishu_credentials()
    app_id = (cred.get("app_id") or "").strip()
    if not app_id:
        raise RuntimeError("请先填写飞书 App ID 和 App Secret")
    state = secrets.token_urlsafe(16)
    _pending_states[state] = time.time() + 600
    # Prune expired states
    now = time.time()
    for k in [k for k, exp in _pending_states.items() if exp < now]:
        _pending_states.pop(k, None)

    return (
        f"https://open.feishu.cn/open-apis/authen/v1/authorize"
        f"?app_id={quote(app_id, safe='')}"
        f"&redirect_uri={quote(_REDIRECT_URI, safe='')}"
        f"&scope={quote(_OAUTH_SCOPES, safe='')}"
        f"&state={quote(state, safe='')}"
    )


async def _get_app_access_token(client: httpx.AsyncClient, app_id: str, app_secret: str) -> str:
    resp = await client.post(
        f"{_FEISHU_API}/auth/v3/app_access_token/internal",
        json={"app_id": app_id, "app_secret": app_secret},
    )
    resp.raise_for_status()
    data = resp.json()
    if data.get("code") != 0:
        raise RuntimeError(f"获取 app_access_token 失败: {data.get('msg', data)}")
    return data["app_access_token"]


async def exchange_oauth_code(code: str, state: str) -> Dict[str, Any]:
    exp = _pending_states.pop(state, None)
    if not exp or exp < time.time():
        raise RuntimeError("授权 state 已过期或无效，请重新发起飞书授权")

    cred = config.get_feishu_credentials()
    app_id = (cred.get("app_id") or "").strip()
    app_secret = (cred.get("app_secret") or "").strip()
    if not app_id or not app_secret:
        raise RuntimeError("缺少飞书 App ID / App Secret")

    async with httpx.AsyncClient(**config.get_httpx_kwargs(timeout=20.0)) as client:
        app_token = await _get_app_access_token(client, app_id, app_secret)
        resp = await client.post(
            f"{_FEISHU_API}/authen/v1/oidc/access_token",
            headers={"Authorization": f"Bearer {app_token}"},
            json={"grant_type": "authorization_code", "code": code},
        )
        resp.raise_for_status()
        res = resp.json()
        if res.get("code") != 0:
            raise RuntimeError(f"飞书 OAuth 换取令牌失败: {res.get('msg', res)}")
        d = res.get("data") or {}
        uat = d.get("access_token", "")
        rt = d.get("refresh_token", "")
        expires_in = int(d.get("expires_in", 7200))

        # Fetch user profile (name + open_id)
        u_resp = await client.get(
            f"{_FEISHU_API}/authen/v1/user_info",
            headers={"Authorization": f"Bearer {uat}"},
        )
        u_data = (u_resp.json() if u_resp.status_code == 200 else {}).get("data") or {}

    config.save_feishu_credentials({
        "user_access_token": uat,
        "refresh_token": rt,
        "token_expires_at": int(time.time()) + max(60, expires_in - 120),
        "user_open_id": u_data.get("open_id", ""),
        "user_name": u_data.get("name", ""),
        "avatar_url": u_data.get("avatar_thumb", "") or u_data.get("avatar_url", ""),
    })
    return get_status()


async def _ensure_user_token(client: httpx.AsyncClient) -> str:
    cred = config.get_feishu_credentials()
    uat = cred.get("user_access_token", "")
    rt = cred.get("refresh_token", "")
    exp = int(cred.get("token_expires_at", 0) or 0)

    if uat and time.time() < exp:
        return uat
    if not rt:
        raise RuntimeError("尚未完成飞书个人账号授权，请先点击「绑定飞书」完成授权")

    app_id = (cred.get("app_id") or "").strip()
    app_secret = (cred.get("app_secret") or "").strip()
    if not app_id or not app_secret:
        raise RuntimeError("缺少飞书 App ID / App Secret")

    app_token = await _get_app_access_token(client, app_id, app_secret)
    resp = await client.post(
        f"{_FEISHU_API}/authen/v1/oidc/refresh_access_token",
        headers={"Authorization": f"Bearer {app_token}"},
        json={"grant_type": "refresh_token", "refresh_token": rt},
    )
    resp.raise_for_status()
    res = resp.json()
    if res.get("code") != 0:
        raise RuntimeError(f"飞书令牌刷新失败，请重新授权: {res.get('msg', res)}")
    d = res.get("data") or {}
    new_uat = d.get("access_token", "")
    new_rt = d.get("refresh_token", rt)
    expires_in = int(d.get("expires_in", 7200))
    config.save_feishu_credentials({
        "user_access_token": new_uat,
        "refresh_token": new_rt,
        "token_expires_at": int(time.time()) + max(60, expires_in - 120),
    })
    return new_uat


async def _resolve_bitable_target(client: httpx.AsyncClient, uat: str, table_url: str) -> Tuple[str, str, str]:
    """解析 (app_token, table_id, title)，不修改任何内容"""
    info = parse_feishu_table_url(table_url)
    if not info["kind"] or not info["token"]:
        raise RuntimeError("无法识别飞书多维表格链接，请粘贴含 /wiki/... 或 /base/... 的完整链接")

    headers = {"Authorization": f"Bearer {uat}"}
    title = ""
    if info["kind"] == "wiki":
        r = await client.get(
            f"{_FEISHU_API}/wiki/v2/spaces/get_node",
            headers=headers,
            params={"token": info["token"]},
        )
        r.raise_for_status()
        res = r.json()
        if res.get("code") != 0:
            raise RuntimeError(f"读取知识库节点失败（code={res.get('code')}）：{res.get('msg', '')}")
        node = (res.get("data") or {}).get("node") or {}
        if node.get("obj_type") != "bitable":
            raise RuntimeError(f"该知识库节点类型为 {node.get('obj_type')}，并非多维表格")
        app_token = node.get("obj_token", "")
        title = node.get("title", "")
    else:
        app_token = info["token"]

    table_id = info["table_id"]
    if not table_id:
        r2 = await client.get(f"{_FEISHU_API}/bitable/v1/apps/{app_token}/tables", headers=headers)
        r2.raise_for_status()
        res2 = r2.json()
        if res2.get("code") != 0:
            raise RuntimeError(f"读取多维表格列表失败：{res2.get('msg', '')}")
        items = (res2.get("data") or {}).get("items") or []
        if not items:
            raise RuntimeError("多维表格中未找到数据表")
        table_id = items[0].get("table_id", "")

    return app_token, table_id, title


async def inspect_table(table_url: str) -> Dict[str, Any]:
    """只读检测表格结构、字段列表与单选选项"""
    async with httpx.AsyncClient(**config.get_httpx_kwargs(timeout=20.0)) as client:
        uat = await _ensure_user_token(client)
        app_token, table_id, title = await _resolve_bitable_target(client, uat, table_url)
        r = await client.get(
            f"{_FEISHU_API}/bitable/v1/apps/{app_token}/tables/{table_id}/fields",
            headers={"Authorization": f"Bearer {uat}"},
            params={"page_size": 100},
        )
        r.raise_for_status()
        res = r.json()
        if res.get("code") != 0:
            raise RuntimeError(f"读取表头字段失败（code={res.get('code')}）：{res.get('msg', '')}")

    fields = []
    for f in (res.get("data") or {}).get("items") or []:
        fname = f.get("field_name", "")
        ftype = f.get("type")
        opts = [o.get("name", "") for o in ((f.get("property") or {}).get("options") or []) if o.get("name")]
        fields.append({
            "field_name": fname,
            "type": ftype,
            "is_primary": bool(f.get("is_primary")),
            "options": opts,
        })

    config.save_feishu_credentials({"fields": fields})

    return {
        "ok": True,
        "title": title,
        "app_token": app_token,
        "table_id": table_id,
        "fields": fields,
    }


async def _upload_bitable_image(
    client: httpx.AsyncClient,
    uat: str,
    app_token: str,
    img_url: str,
) -> Optional[str]:
    """将本地上传图或远程新闻图上传到飞书多维表格附件，返回 file_token"""
    try:
        local_path = ""
        mime = "image/jpeg"
        if img_url.startswith("/api/media/upload/"):
            fname_raw = os.path.basename(img_url.split("?")[0])
            cand = os.path.join(config.UPLOAD_DIR, fname_raw)
            if os.path.exists(cand):
                local_path = cand
        elif img_url.startswith(("http://", "https://")):
            local_path, mime = await asn_media.fetch_and_cache_image(img_url)
        if not local_path or not os.path.exists(local_path):
            return None
        with open(local_path, "rb") as f:
            raw = f.read()
        if not raw or len(raw) > 15 * 1024 * 1024:
            return None

        fname = os.path.basename(local_path)
        if not os.path.splitext(fname)[1]:
            fname += ".jpg"

        resp = await client.post(
            f"{_FEISHU_API}/drive/v1/medias/upload_all",
            headers={"Authorization": f"Bearer {uat}"},
            data={
                "file_name": fname,
                "parent_type": "bitable_image",
                "parent_node": app_token,
                "size": str(len(raw)),
            },
            files={"file": (fname, raw, mime or "image/jpeg")},
        )
        resp.raise_for_status()
        res = resp.json()
        if res.get("code") == 0:
            return (res.get("data") or {}).get("file_token")
        logger.warning(f"Feishu media upload failed ({res.get('code')}): {res.get('msg')}")
    except Exception as e:
        logger.warning(f"Feishu media upload error for {img_url}: {e}")
    return None


def _date_str_to_ms(date_str: str) -> Optional[int]:
    s = (date_str or "").strip().replace("/", "-")
    if not s:
        return None
    try:
        dt = datetime.strptime(s[:10], "%Y-%m-%d").replace(tzinfo=timezone(timedelta(hours=8)))
        return int(dt.timestamp() * 1000)
    except Exception:
        return None


async def write_bitable_record(payload: Dict[str, Any]) -> Dict[str, Any]:
    """人工确认后，按动态表头 schema 写入一条新记录到飞书多维表格"""
    cred = config.get_feishu_credentials()
    table_url = (payload.get("table_url") or cred.get("table_url") or "").strip()
    if not table_url:
        raise RuntimeError("请先在「绑定飞书」中填写目标多维表格链接")

    raw_values: Dict[str, Any] = payload.get("values") or {}
    if not any(str(v).strip() for v in raw_values.values() if v is not None):
        raise RuntimeError("请先填写至少一个字段内容")

    async with httpx.AsyncClient(**config.get_httpx_kwargs(timeout=30.0)) as client:
        uat = await _ensure_user_token(client)
        app_token, table_id, _ = await _resolve_bitable_target(client, uat, table_url)

        schema: List[Dict[str, Any]] = cred.get("fields") or []
        if not schema:
            inspected = await inspect_table(table_url)
            schema = inspected.get("fields") or []

        # Upload selected images only if table has an attachment column (type == 17)
        has_attach = any(f.get("type") == 17 for f in schema)
        file_tokens: List[Dict[str, str]] = []
        if has_attach:
            for u in (payload.get("images") or [])[:5]:
                ft = await _upload_bitable_image(client, uat, app_token, u)
                if ft:
                    file_tokens.append({"file_token": ft})

        open_id = cred.get("user_open_id", "")
        fields: Dict[str, Any] = {}
        for f in schema:
            fname = f.get("field_name", "")
            ftype = f.get("type")
            val = raw_values.get(fname)

            if ftype == 17 and file_tokens:
                fields[fname] = file_tokens
            elif ftype == 11 and open_id and payload.get("include_author", True):
                fields[fname] = [{"id": open_id}]
            elif val is None or (isinstance(val, str) and not val.strip()):
                continue
            elif ftype == 5:
                ts_ms = _date_str_to_ms(str(val))
                if ts_ms is not None:
                    fields[fname] = ts_ms
            elif ftype == 15:
                link = str(val).strip()
                if link.startswith(("http://", "https://")):
                    fields[fname] = {"text": link[:40], "link": link}
            elif ftype == 4:
                fields[fname] = val if isinstance(val, list) else [x.strip() for x in str(val).split(",") if x.strip()]
            elif ftype == 2:
                try:
                    fields[fname] = float(val)
                except Exception:
                    pass
            else:
                fields[fname] = str(val).strip()

        resp = await client.post(
            f"{_FEISHU_API}/bitable/v1/apps/{app_token}/tables/{table_id}/records",
            headers={"Authorization": f"Bearer {uat}"},
            json={"fields": fields},
        )
        resp.raise_for_status()
        res = resp.json()
        if res.get("code") != 0:
            raise RuntimeError(f"写入飞书多维表格失败（code={res.get('code')}）：{res.get('msg', '')}")

        rec = (res.get("data") or {}).get("record") or {}
        return {
            "ok": True,
            "record_id": rec.get("record_id", ""),
            "uploaded_images": len(file_tokens),
            "table_url": table_url,
        }


def _normalize_cell_value(val: Any, ftype: int) -> Any:
    """将飞书多维表格单元格值规范化为前端与 PPT 引擎易用的结构"""
    if val is None:
        return ""
    if ftype == 17:
        # Attachments
        out = []
        if isinstance(val, list):
            for item in val:
                if isinstance(item, dict) and item.get("file_token"):
                    out.append({
                        "file_token": str(item.get("file_token", "")),
                        "name": str(item.get("name", "")),
                        "type": str(item.get("type", "")),
                        "size": int(item.get("size") or 0),
                    })
        return out
    if ftype == 5:
        # Date (ms timestamp)
        if isinstance(val, (int, float)):
            try:
                dt = datetime.fromtimestamp(val / 1000.0, tz=timezone(timedelta(hours=8)))
                return dt.strftime("%Y-%m-%d")
            except Exception:
                return ""
        return str(val).strip()
    if ftype == 11:
        # Person list
        if isinstance(val, list):
            names = []
            for p in val:
                if isinstance(p, dict):
                    nm = p.get("name") or p.get("en_name") or p.get("id") or ""
                    if nm:
                        names.append(str(nm))
            return ", ".join(names)
        return str(val).strip()
    if ftype == 15:
        # URL object
        if isinstance(val, dict):
            return str(val.get("link") or val.get("text") or "").strip()
        return str(val).strip()
    if ftype == 4:
        # Multi-select
        if isinstance(val, list):
            return [str(x).strip() for x in val if str(x).strip()]
        return [str(val).strip()] if str(val).strip() else []
    if isinstance(val, list):
        # Rich text segments from bitable
        parts = []
        for seg in val:
            if isinstance(seg, dict):
                parts.append(str(seg.get("text") or seg.get("name") or seg.get("link") or ""))
            else:
                parts.append(str(seg))
        return "".join(parts).strip()
    if isinstance(val, dict):
        return str(val.get("text") or val.get("link") or val.get("name") or "").strip()
    return str(val).strip()


async def list_bitable_records(table_url: str = "", limit: int = 300) -> Dict[str, Any]:
    """纯只读拉取飞书多维表格表头与记录（动态适配任意表结构，零写操作）"""
    cred = config.get_feishu_credentials()
    target_url = (table_url or cred.get("table_url") or "").strip()
    if not target_url:
        raise RuntimeError("请先在「绑定飞书」中填写目标多维表格链接")

    limit = max(1, min(int(limit or 300), 500))
    async with httpx.AsyncClient(**config.get_httpx_kwargs(timeout=25.0)) as client:
        uat = await _ensure_user_token(client)
        app_token, table_id, title = await _resolve_bitable_target(client, uat, target_url)
        headers = {"Authorization": f"Bearer {uat}"}

        # Fetch fresh field schema
        rf = await client.get(
            f"{_FEISHU_API}/bitable/v1/apps/{app_token}/tables/{table_id}/fields",
            headers=headers,
            params={"page_size": 100},
        )
        rf.raise_for_status()
        resf = rf.json()
        if resf.get("code") != 0:
            raise RuntimeError(f"读取表头字段失败（code={resf.get('code')}）：{resf.get('msg', '')}")

        fields = []
        type_map: Dict[str, int] = {}
        for f in (resf.get("data") or {}).get("items") or []:
            fname = f.get("field_name", "")
            ftype = int(f.get("type") or 1)
            opts = [o.get("name", "") for o in ((f.get("property") or {}).get("options") or []) if o.get("name")]
            type_map[fname] = ftype
            fields.append({
                "field_name": fname,
                "type": ftype,
                "is_primary": bool(f.get("is_primary")),
                "options": opts,
            })
        config.save_feishu_credentials({"fields": fields})

        # Paginate records (read-only)
        records: List[Dict[str, Any]] = []
        page_token = ""
        while len(records) < limit:
            params: Dict[str, Any] = {"page_size": min(100, limit - len(records))}
            if page_token:
                params["page_token"] = page_token
            rr = await client.get(
                f"{_FEISHU_API}/bitable/v1/apps/{app_token}/tables/{table_id}/records",
                headers=headers,
                params=params,
            )
            rr.raise_for_status()
            resr = rr.json()
            if resr.get("code") != 0:
                raise RuntimeError(f"读取表格记录失败（code={resr.get('code')}）：{resr.get('msg', '')}")
            data = resr.get("data") or {}
            items = data.get("items") or []
            for item in items:
                rid = item.get("record_id", "")
                raw_fields = item.get("fields") or {}
                norm: Dict[str, Any] = {}
                for fname, ftype in type_map.items():
                    if fname in raw_fields:
                        norm[fname] = _normalize_cell_value(raw_fields.get(fname), ftype)
                    else:
                        norm[fname] = [] if ftype in (4, 17) else ""
                records.append({
                    "record_id": rid,
                    "fields": norm,
                })
            if not data.get("has_more") or not data.get("page_token"):
                break
            page_token = data["page_token"]

    return {
        "ok": True,
        "title": title,
        "app_token": app_token,
        "table_id": table_id,
        "fields": fields,
        "records": records,
        "total": len(records),
    }


async def download_bitable_media(file_token: str) -> Tuple[str, str]:
    """下载并本地缓存飞书多维表格附件图片，返回 (local_path, mime)"""
    safe = re.sub(r"[^A-Za-z0-9_-]", "", file_token or "")
    if not safe:
        raise RuntimeError("无效的飞书附件 token")

    cache_dir = os.path.join(config.DATA_DIR, "slide_media")
    os.makedirs(cache_dir, exist_ok=True)
    for ext, mime in ((".jpg", "image/jpeg"), (".png", "image/png"), (".webp", "image/webp"), (".gif", "image/gif")):
        cand = os.path.join(cache_dir, f"{safe}{ext}")
        if os.path.exists(cand) and os.path.getsize(cand) > 0:
            return cand, mime

    async with httpx.AsyncClient(**config.get_httpx_kwargs(timeout=30.0)) as client:
        uat = await _ensure_user_token(client)
        r = await client.get(
            f"{_FEISHU_API}/drive/v1/medias/{safe}/download",
            headers={"Authorization": f"Bearer {uat}"},
            follow_redirects=True,
        )
        r.raise_for_status()
        ct = (r.headers.get("content-type") or "").lower()
        raw = r.content
        if not raw:
            raise RuntimeError("飞书附件内容为空")

    ext = ".jpg"
    mime = "image/jpeg"
    if "png" in ct or raw[:8] == b"\x89PNG\r\n\x1a\n":
        ext, mime = ".png", "image/png"
    elif "webp" in ct or raw[:4] == b"RIFF":
        ext, mime = ".webp", "image/webp"
    elif "gif" in ct or raw[:3] == b"GIF":
        ext, mime = ".gif", "image/gif"

    out_path = os.path.join(cache_dir, f"{safe}{ext}")
    with open(out_path, "wb") as f:
        f.write(raw)
    return out_path, mime


async def upload_or_import_pptx(pptx_path: str, title: str = "") -> Dict[str, Any]:
    """将本地 .pptx 导入为个人飞书幻灯片；若接口不支持直接转换，自动降级上传到个人云空间根目录"""
    if not os.path.exists(pptx_path):
        raise RuntimeError("待导入的 PPTX 文件不存在")

    with open(pptx_path, "rb") as f:
        raw = f.read()
    base_title = re.sub(r'[\\/:*?"<>|]+', "_", (title or "NewsSlides").strip())[:60] or "NewsSlides"
    file_name = base_title if base_title.lower().endswith(".pptx") else f"{base_title}.pptx"
    mime = "application/vnd.openxmlformats-officedocument.presentationml.presentation"

    async with httpx.AsyncClient(**config.get_httpx_kwargs(timeout=120.0)) as client:
        uat = await _ensure_user_token(client)
        headers = {"Authorization": f"Bearer {uat}"}

        # Fetch personal Drive root folder token
        root_token = ""
        try:
            rm = await client.get(f"{_FEISHU_API}/drive/explorer/v2/root_folder/meta", headers=headers)
            if rm.status_code == 200 and rm.json().get("code") == 0:
                root_token = (rm.json().get("data") or {}).get("token", "")
        except Exception as e:
            logger.warning(f"Feishu root folder meta failed: {e}")

        # Attempt 1: Native import_tasks -> slides (for <= 19MB files; larger files go via chunked Drive upload)
        if len(raw) <= 19 * 1024 * 1024:
            try:
                up = await client.post(
                    f"{_FEISHU_API}/drive/v1/medias/upload_all",
                    headers=headers,
                    data={
                        "file_name": file_name,
                        "parent_type": "ccm_import_open",
                        "size": str(len(raw)),
                        "extra": json.dumps({"obj_type": "slides", "file_extension": "pptx"}),
                    },
                    files={"file": (file_name, raw, mime)},
                )
                up_res = up.json() if up.status_code == 200 else {}
                if up_res.get("code") == 0:
                    ft = (up_res.get("data") or {}).get("file_token", "")
                    if ft:
                        task_body: Dict[str, Any] = {
                            "file_extension": "pptx",
                            "file_token": ft,
                            "type": "slides",
                            "file_name": base_title,
                            "point": {"mount_type": 1, "mount_key": root_token},
                        }
                        it = await client.post(f"{_FEISHU_API}/drive/v1/import_tasks", headers=headers, json=task_body)
                        it_res = it.json() if it.status_code == 200 else {}
                        if it_res.get("code") == 0:
                            ticket = (it_res.get("data") or {}).get("ticket", "")
                            for _ in range(15):
                                await asyncio.sleep(1.2)
                                chk = await client.get(f"{_FEISHU_API}/drive/v1/import_tasks/{ticket}", headers=headers)
                                chk_res = chk.json() if chk.status_code == 200 else {}
                                result = (chk_res.get("data") or {}).get("result") or {}
                                job_status = result.get("job_status")
                                if job_status == 0 and result.get("token"):
                                    url = result.get("url") or f"https://feishu.cn/slides/{result.get('token')}"
                                    return {
                                        "ok": True,
                                        "mode": "slides_imported",
                                        "token": result.get("token"),
                                        "url": url,
                                        "message": "已导入至你的个人飞书云空间并转换为在线飞书幻灯片（独立新文件，不影响原共享文档）",
                                    }
                                if job_status and job_status not in (1, 2):
                                    break
            except Exception as e:
                logger.info(f"Feishu slides import_tasks fallback to drive upload: {e}")

        # Attempt 2: Upload .pptx to personal Feishu Drive root folder (supports chunked upload for > 19MB)
        if not root_token:
            raise RuntimeError("未能获取个人飞书云空间根目录，请确认应用已开启 drive:drive 权限并重新登录")

        if len(raw) <= 19 * 1024 * 1024:
            up2 = await client.post(
                f"{_FEISHU_API}/drive/v1/files/upload_all",
                headers=headers,
                data={
                    "file_name": file_name,
                    "parent_type": "explorer",
                    "parent_node": root_token,
                    "size": str(len(raw)),
                },
                files={"file": (file_name, raw, mime)},
            )
            up2.raise_for_status()
            res2 = up2.json()
            if res2.get("code") != 0:
                raise RuntimeError(f"上传至个人飞书云空间失败（code={res2.get('code')}）：{res2.get('msg', '')}")
            ft2 = (res2.get("data") or {}).get("file_token", "")
        else:
            # Chunked upload (upload_prepare -> upload_part -> upload_finish)
            prep = await client.post(
                f"{_FEISHU_API}/drive/v1/files/upload_prepare",
                headers=headers,
                json={
                    "file_name": file_name,
                    "parent_type": "explorer",
                    "parent_node": root_token,
                    "size": len(raw),
                },
            )
            prep.raise_for_status()
            prep_res = prep.json()
            if prep_res.get("code") != 0:
                raise RuntimeError(f"分片上传初始化失败（code={prep_res.get('code')}）：{prep_res.get('msg', '')}")
            pdata = prep_res.get("data") or {}
            upload_id = pdata.get("upload_id", "")
            block_size = int(pdata.get("block_size") or (4 * 1024 * 1024))
            block_num = int(pdata.get("block_num") or ((len(raw) + block_size - 1) // block_size))
            for seq in range(block_num):
                chunk = raw[seq * block_size : (seq + 1) * block_size]
                pr = await client.post(
                    f"{_FEISHU_API}/drive/v1/files/upload_part",
                    headers=headers,
                    data={
                        "upload_id": upload_id,
                        "seq": str(seq),
                        "size": str(len(chunk)),
                    },
                    files={"file": (file_name, chunk, "application/octet-stream")},
                )
                pr.raise_for_status()
                pr_res = pr.json()
                if pr_res.get("code") != 0:
                    raise RuntimeError(f"分片 {seq + 1}/{block_num} 上传失败：{pr_res.get('msg', '')}")
            fin = await client.post(
                f"{_FEISHU_API}/drive/v1/files/upload_finish",
                headers=headers,
                json={"upload_id": upload_id, "block_num": block_num},
            )
            fin.raise_for_status()
            fin_res = fin.json()
            if fin_res.get("code") != 0:
                raise RuntimeError(f"分片上传合并失败（code={fin_res.get('code')}）：{fin_res.get('msg', '')}")
            ft2 = (fin_res.get("data") or {}).get("file_token", "")

        return {
            "ok": True,
            "mode": "drive_pptx",
            "token": ft2,
            "url": f"https://feishu.cn/file/{ft2}",
            "message": "已将 .pptx 上传至你的个人飞书云空间（全新独立文件，不影响原共享文档），打开后可一键转为在线幻灯片",
        }
