"""
AutoSpaceNews (ASN) 2.0 - 主程序
FastAPI 工作台后端 + SQLite + 发射日程 + 航警地图 + 图片代理 + B站图文动态发布 + 系统托盘
"""
import asyncio
import json
import logging
import os
import re
import sys
import threading
import webbrowser
from contextlib import asynccontextmanager
from datetime import datetime
from typing import List, Optional

import uvicorn
from fastapi import FastAPI, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

import asn_ai as ai
import asn_config as config
import asn_db as db
import asn_token_tracker as token_tracker
from asn_fetchers import asn_ll2, asn_media, asn_notam, asn_rss
from asn_publishers.bilibili import bilibili_publisher
from asn_publishers import feishu as feishu_publisher
from asn_scheduler import (
    cancel_update,
    get_status,
    reload_schedule,
    run_update,
    start_scheduler,
    stop_scheduler,
    update_interval,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    datefmt="%H:%M:%S",
    handlers=[
        logging.StreamHandler(),
        logging.FileHandler(
            os.path.join(config.BASE_DIR, "asn.log"),
            encoding="utf-8",
        ),
    ],
)
logger = logging.getLogger(__name__)

_DIST_DIR = os.path.join(config.BASE_DIR, "static", "dist")
_LEGACY_HTML = os.path.join(config.BASE_DIR, "static", "index.html")
_SETTINGS_FILE = os.path.join(config.DATA_DIR, "settings.json")


def _load_settings() -> dict:
    try:
        if os.path.exists(_SETTINGS_FILE):
            with open(_SETTINGS_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
    except Exception:
        pass
    return {"theme": "dark", "interval": config.FETCH_INTERVAL_MINUTES}


def _save_settings(settings: dict):
    os.makedirs(config.DATA_DIR, exist_ok=True)
    with open(_SETTINGS_FILE, "w", encoding="utf-8") as f:
        json.dump(settings, f, ensure_ascii=False, indent=2)


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("ASN 2.0 starting...")
    db.init_db()
    token_tracker.init_tracker()
    settings = _load_settings()
    if settings.get("interval"):
        config.FETCH_INTERVAL_MINUTES = int(settings["interval"])
    start_scheduler()
    if not os.environ.get("ASN_NO_BROWSER"):
        threading.Timer(1.5, lambda: webbrowser.open(f"http://localhost:{config.PORT}")).start()
    yield
    stop_scheduler()
    logger.info("ASN 2.0 stopped")


app = FastAPI(title="AutoSpaceNews Workbench 2.0", lifespan=lifespan)

_ALLOWED_HOSTS = {"localhost", "127.0.0.1", "[::1]", "test"}


@app.middleware("http")
async def local_security_middleware(request: Request, call_next):
    # 1. Host header validation (防 DNS Rebinding)
    raw_host = (request.headers.get("host") or "").split(":")[0].lower()
    if raw_host and raw_host not in _ALLOWED_HOSTS and config.HOST == "127.0.0.1":
        return JSONResponse(status_code=403, content={"error": "Forbidden host"})

    # 2. Origin validation on state-changing requests (防跨站 CSRF)
    if request.method in ("POST", "PUT", "DELETE", "PATCH"):
        origin = (request.headers.get("origin") or "").strip().lower()
        if origin:
            from urllib.parse import urlparse
            orig_host = (urlparse(origin).hostname or "").lower()
            if orig_host not in ("localhost", "127.0.0.1", "::1"):
                return JSONResponse(status_code=403, content={"error": "Cross-origin write blocked"})

    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    return response

# Mount built Vite assets if present
if os.path.isdir(os.path.join(_DIST_DIR, "assets")):
    app.mount("/assets", StaticFiles(directory=os.path.join(_DIST_DIR, "assets")), name="assets")


@app.get("/", response_class=HTMLResponse)
async def index():
    dist_index = os.path.join(_DIST_DIR, "index.html")
    target = dist_index if os.path.exists(dist_index) else _LEGACY_HTML
    with open(target, "r", encoding="utf-8") as f:
        content = f.read()
    resp = HTMLResponse(content=content)
    resp.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
    return resp


# ============================================================
# 新闻查询、多维筛选与收藏/抓图
# ============================================================
@app.get("/api/news")
async def api_news(
    page: int = Query(1, ge=1),
    page_size: int = Query(30, ge=1, le=100),
    channel: str = Query("", max_length=60),
    search: str = Query("", max_length=200),
    country: str = Query("", max_length=60),
    org: str = Query("", max_length=80),
    domain: str = Query("", max_length=60),
    source: str = Query("", max_length=100),
    time_range: str = Query("all", max_length=16),
    has_image: bool = Query(False),
    only_multi_source: bool = Query(False),
    publish_state: str = Query("all", max_length=20),
    bookmarked_only: bool = Query(False),
    sort: str = Query("latest", max_length=20),
):
    result = db.query_stories(
        page=page,
        page_size=page_size,
        channel=channel,
        search=search,
        country=country,
        org=org,
        domain=domain,
        source=source,
        time_range=time_range,
        has_image=has_image,
        only_multi_source=only_multi_source,
        publish_state=publish_state,
        bookmarked_only=bookmarked_only,
        sort=sort,
    )
    return JSONResponse(content=result)


@app.get("/api/facets")
async def api_facets(channel: str = Query("", max_length=60)):
    return JSONResponse(content=db.get_facets(channel=channel))


@app.post("/api/stories/{story_id}/bookmark")
async def api_toggle_bookmark(story_id: str, data: Optional[dict] = None):
    val = data.get("bookmarked") if isinstance(data, dict) else None
    new_state = db.toggle_bookmark(story_id, bookmarked=val)
    return JSONResponse(content={"ok": True, "story_id": story_id, "is_bookmarked": new_state})


@app.post("/api/stories/{story_id}/extract-images")
async def api_extract_story_images(story_id: str):
    story = db.get_story_by_id(story_id)
    if not story:
        return JSONResponse(status_code=404, content={"ok": False, "message": "未找到该新闻"})

    found = list(story.get("images") or [])
    urls_to_scan = [s.get("url") for s in (story.get("sources") or []) if s.get("url")][:3]
    for u in urls_to_scan:
        imgs = await asn_media.extract_page_images(u, max_images=8)
        for im in imgs:
            if im not in found:
                found.append(im)
        if len(found) >= 10:
            break

    db.update_story_images(story_id, found[:12])
    return JSONResponse(content={"ok": True, "images": found[:12]})


@app.post("/api/stories/{story_id}/digest")
async def api_story_digest(story_id: str, data: Optional[dict] = None):
    story = db.get_story_by_id(story_id)
    if not story:
        return JSONResponse(status_code=404, content={"ok": False, "message": "未找到该新闻"})

    force = bool((data or {}).get("force", False))
    if not force and story.get("short_text") and story.get("long_text"):
        return JSONResponse(content={
            "ok": True,
            "cached": True,
            "used_ai": True,
            "short_text": story["short_text"],
            "long_text": story["long_text"],
            "story": story,
        })

    # Concurrently fetch full text from up to 3 source URLs
    srcs = [s for s in (story.get("sources") or []) if s.get("url")][:3]
    texts = await asyncio.gather(
        *[asn_media.extract_page_text(s["url"], max_chars=4500) for s in srcs],
        return_exceptions=True,
    )
    fetched_texts = []
    for s, t in zip(srcs, texts):
        if isinstance(t, str) and t.strip():
            fetched_texts.append({"source": s.get("source", "原文"), "url": s.get("url", ""), "text": t})

    import asn_ai
    res = await asn_ai.generate_story_digest(story, fetched_texts)
    if res["used_ai"] or not config.has_api_key():
        db.update_story_digest(story_id, res["short_text"], res["long_text"])
    updated = db.get_story_by_id(story_id) or story
    return JSONResponse(content={
        "ok": True,
        "cached": False,
        "used_ai": res["used_ai"],
        "fetched_sources": len(fetched_texts),
        "short_text": res["short_text"],
        "long_text": res["long_text"],
        "story": updated,
    })


# ============================================================
# 抓取调度与去重
# ============================================================
@app.post("/api/update")
async def api_update():
    if not config.has_api_key():
        return JSONResponse(content={"message": "请先配置 AI API 密钥", "status": "no_key"}, status_code=400)
    status = get_status()
    if status["is_running"]:
        return JSONResponse(content={"message": "更新正在进行中", "status": "running"}, status_code=202)
    asyncio.create_task(run_update(operation_type="manual_refresh"))
    return JSONResponse(content={"message": "更新已启动", "status": "started"})


@app.post("/api/cancel")
async def api_cancel():
    return JSONResponse(content={"message": cancel_update(), "ok": True})


@app.get("/api/status")
async def api_status():
    status = get_status()
    stories = db.load_all_stories()
    status["total_stories"] = len(stories)
    status["has_key"] = config.has_api_key()
    status["bili_logged_in"] = bool(config.get_bili_credentials().get("SESSDATA"))
    return JSONResponse(content=status)


@app.post("/api/dedup")
async def api_force_dedup(data: Optional[dict] = None):
    from asn_ai import _should_skip_by_title, translate_missing_titles
    from asn_storage import dedup_stories, load_news, save_news

    re_filter = bool((data or {}).get("re_filter", False))
    stories = load_news()
    before_count = len(stories)
    if before_count == 0:
        return JSONResponse(content={"removed": 0, "remaining": 0, "filtered_out": 0, "message": "没有新闻数据"})

    filtered_out = 0
    if re_filter:
        kept = []
        for s in stories:
            if s.get("channel_id", "space") == "space" and _should_skip_by_title(s.get("title", "")):
                filtered_out += 1
            else:
                kept.append(s)
        stories = kept

    deduped = dedup_stories(stories)
    translated, usage = await translate_missing_titles(deduped)
    if usage.get("input_tokens") or usage.get("output_tokens"):
        token_tracker.record_usage(
            usage["input_tokens"], usage["output_tokens"], 0, len(translated), operation_type="dedup_filter"
        )
    save_news(translated)
    after_count = len(translated)
    removed = max(0, before_count - after_count - filtered_out)
    token_tracker.set_current_displayed_stories(after_count)
    return JSONResponse(content={
        "removed": removed,
        "filtered_out": filtered_out,
        "remaining": after_count,
        "message": f"完成：过滤 {filtered_out} 条，合并 {removed} 条，剩余 {after_count} 条",
    })


# ============================================================
# 频道与消息源管理
# ============================================================
@app.get("/api/channels")
async def api_list_channels():
    return JSONResponse(content={"channels": db.list_channels()})


@app.post("/api/channels")
async def api_upsert_channel(data: dict):
    ch = db.upsert_channel(data)
    return JSONResponse(content={"ok": True, "channel": ch})


@app.delete("/api/channels/{channel_id}")
async def api_delete_channel(channel_id: str):
    ok = db.delete_channel(channel_id)
    if not ok:
        return JSONResponse(status_code=400, content={"ok": False, "message": "默认航天核心频道不可删除"})
    return JSONResponse(content={"ok": True})


@app.get("/api/sources")
async def api_list_sources(channel: str = Query("", max_length=60)):
    return JSONResponse(content={"sources": db.list_sources(channel_id=channel or None)})


@app.post("/api/sources")
async def api_upsert_source(data: dict):
    if not (data.get("url") or "").strip():
        return JSONResponse(status_code=400, content={"ok": False, "message": "消息源 URL 不能为空"})
    src = db.upsert_source(data)
    return JSONResponse(content={"ok": True, "source": src})


@app.delete("/api/sources/{source_id}")
async def api_delete_source(source_id: str):
    db.delete_source(source_id)
    return JSONResponse(content={"ok": True})


@app.post("/api/sources/test")
async def api_test_source(data: dict):
    url = (data.get("url") or "").strip()
    if not url:
        return JSONResponse(status_code=400, content={"ok": False, "message": "URL 不能为空"})
    res = await asn_rss.test_feed(url)
    return JSONResponse(content=res)


# ============================================================
# 发射日程 (Launch Library 2)
# ============================================================
@app.get("/api/launches")
async def api_list_launches():
    items = db.list_launches(limit=40)
    return JSONResponse(content={"launches": items})


@app.post("/api/launches/refresh")
async def api_refresh_launches():
    items = await asn_ll2.fetch_launches()
    return JSONResponse(content={"ok": True, "count": len(items), "launches": db.list_launches(limit=40)})


# ============================================================
# 航警地图 (NOTAM / NGA NOTMAR)
# ============================================================
@app.get("/api/notams")
async def api_list_notams():
    ar = config.get_autorouter_credentials()
    return JSONResponse(content={
        "notams": db.list_notams(),
        "launch_sites": asn_notam.LAUNCH_SITES,
        "has_china_fir_auth": bool(ar.get("email")),
    })


@app.get("/api/stations")
async def api_live_stations():
    stations = await asn_notam.fetch_live_stations()
    return JSONResponse(content={"stations": stations})


@app.get("/api/rsshub/presets")
async def api_rsshub_presets():
    cfg = config.get_ai_config()
    return JSONResponse(content={
        "rsshub_base": cfg.get("rsshub_base", "https://rsshub.app"),
        "presets": config.RSSHUB_PRESETS,
    })


@app.post("/api/notams/refresh")
async def api_refresh_notams():
    items = await asn_notam.fetch_auto_notams()
    return JSONResponse(content={
        "ok": True,
        "fetched": len(items),
        "notams": db.list_notams(),
    })


@app.post("/api/notams/parse")
async def api_parse_notam(data: dict):
    raw_text = (data.get("raw_text") or "").strip()
    if not raw_text:
        return JSONResponse(status_code=400, content={"ok": False, "message": "请粘贴原始航警或 NOTAM 报文"})
    parsed_list = asn_notam.parse_multi_notams(
        raw_text=raw_text,
        title=(data.get("title") or "").strip(),
        region=(data.get("region") or "手动解析").strip(),
    )
    if not parsed_list:
        return JSONResponse(
            status_code=400,
            content={"ok": False, "message": "未能从报文中解析出有效经纬度多边形（支持 N281500E1082000、28-15.5N 108-20.3E 或十进制度）"},
        )
    saved_items = [db.add_manual_notam(p) for p in parsed_list]
    return JSONResponse(content={"ok": True, "count": len(saved_items), "notam": saved_items[0], "notams": saved_items})


@app.delete("/api/notams/{notam_id}")
async def api_delete_notam(notam_id: str):
    db.delete_notam(notam_id)
    return JSONResponse(content={"ok": True})


# ============================================================
# 图片代理、上传与地图截图保存
# ============================================================
@app.get("/api/media/proxy")
async def api_media_proxy(url: str = Query(..., min_length=5)):
    try:
        local_path, mime = await asn_media.fetch_and_cache_image(url)
        return FileResponse(local_path, media_type=mime, headers={"Cache-Control": "public, max-age=86400"})
    except Exception as e:
        return JSONResponse(status_code=404, content={"error": str(e)})


@app.get("/api/media/uploads/{filename}")
async def api_media_upload_get(filename: str):
    safe = os.path.basename(filename)
    fpath = os.path.join(config.UPLOAD_DIR, safe)
    if not os.path.exists(fpath):
        return JSONResponse(status_code=404, content={"error": "not found"})
    return FileResponse(fpath, headers={"Cache-Control": "public, max-age=86400"})


@app.post("/api/media/upload")
async def api_media_upload(file: UploadFile = File(...)):
    raw = await file.read()
    if not raw or len(raw) > 20 * 1024 * 1024:
        return JSONResponse(status_code=400, content={"ok": False, "message": "图片大小无效（最大 20MB）"})
    try:
        saved = asn_media.save_uploaded_bytes(raw, file.filename or "upload.png")
        return JSONResponse(content={"ok": True, **saved})
    except ValueError as e:
        return JSONResponse(status_code=400, content={"ok": False, "message": str(e)})


@app.post("/api/media/snapshot")
async def api_media_snapshot(data: dict):
    data_url = (data.get("data_url") or "").strip()
    if not data_url:
        return JSONResponse(status_code=400, content={"ok": False, "message": "缺少截图数据"})
    try:
        saved = asn_media.save_base64_image(data_url, prefix="notam_map")
        return JSONResponse(content={"ok": True, **saved})
    except Exception as e:
        return JSONResponse(status_code=400, content={"ok": False, "message": f"截图格式无效: {e}"})


# ============================================================
# AI 社交文案改写与草稿箱
# ============================================================
@app.post("/api/ai/rewrite")
async def api_ai_rewrite(data: dict):
    if not config.has_api_key():
        return JSONResponse(status_code=400, content={"ok": False, "message": "请先配置 AI API 密钥"})
    story_ids: List[str] = data.get("story_ids") or []
    style = data.get("style") or ("daily_digest" if len(story_ids) > 1 else "breaking")
    custom_instruction = data.get("custom_instruction") or ""
    notam_id = data.get("notam_id") or ""

    stories = []
    for sid in story_ids:
        s = db.get_story_by_id(sid)
        if s:
            stories.append(s)

    notam_ctx = None
    if notam_id:
        for n in db.list_notams():
            if n["id"] == notam_id:
                notam_ctx = n
                break

    try:
        res = await ai.generate_social_post(
            stories=stories,
            style=style,
            custom_instruction=custom_instruction,
            notam_context=notam_ctx,
        )
        return JSONResponse(content={"ok": True, **res})
    except Exception as e:
        logger.error(f"AI rewrite error: {e}")
        return JSONResponse(status_code=500, content={"ok": False, "message": f"AI 改写失败: {e}"})


@app.get("/api/drafts")
async def api_list_drafts(status: str = Query("all", max_length=20)):
    return JSONResponse(content={"drafts": db.list_drafts(status=status)})


@app.post("/api/drafts")
async def api_save_draft(data: dict):
    saved = db.save_draft(data)
    return JSONResponse(content={"ok": True, "draft": saved})


@app.delete("/api/drafts/{draft_id}")
async def api_delete_draft(draft_id: str):
    db.delete_draft(draft_id)
    return JSONResponse(content={"ok": True})


# ============================================================
# 哔哩哔哩账号与图文动态发布
# ============================================================
@app.get("/api/bilibili/status")
async def api_bili_status():
    res = await bilibili_publisher.check_auth()
    return JSONResponse(content=res)


@app.post("/api/bilibili/qr/generate")
async def api_bili_qr_generate():
    try:
        res = await bilibili_publisher.generate_qr()
        return JSONResponse(content=res)
    except Exception as e:
        return JSONResponse(status_code=500, content={"ok": False, "message": str(e)})


@app.get("/api/bilibili/qr/poll")
async def api_bili_qr_poll(qrcode_key: str = Query(..., min_length=4)):
    try:
        res = await bilibili_publisher.poll_qr(qrcode_key)
        return JSONResponse(content=res)
    except Exception as e:
        return JSONResponse(status_code=500, content={"status": "error", "message": str(e)})


@app.post("/api/bilibili/cookie")
async def api_bili_cookie(data: dict):
    res = await bilibili_publisher.login_with_cookie(data.get("cookie", ""))
    return JSONResponse(content=res, status_code=200 if res.get("ok") else 400)


@app.post("/api/bilibili/logout")
async def api_bili_logout():
    bilibili_publisher.logout()
    return JSONResponse(content={"ok": True, "message": "已解绑 B站账号"})


# ============================================================
# 飞书多维表格工作台（个人 OAuth 授权 + 只读结构检测 + 确认写入）
# ============================================================
@app.get("/api/feishu/status")
async def api_feishu_status():
    return JSONResponse(content=feishu_publisher.get_status())


@app.post("/api/feishu/config")
async def api_feishu_config(data: dict):
    patch: Dict[str, Any] = {}
    if "app_id" in data and str(data.get("app_id") or "").strip():
        patch["app_id"] = str(data["app_id"]).strip()
    if "app_secret" in data and str(data.get("app_secret") or "").strip():
        patch["app_secret"] = str(data["app_secret"]).strip()
    if "table_url" in data:
        patch["table_url"] = str(data.get("table_url") or "").strip()
    config.save_feishu_credentials(patch)
    return JSONResponse(content={"ok": True, "status": feishu_publisher.get_status()})


@app.get("/api/feishu/oauth/url")
async def api_feishu_oauth_url():
    try:
        url = feishu_publisher.build_authorize_url()
        return JSONResponse(content={"ok": True, "url": url})
    except Exception as e:
        return JSONResponse(status_code=400, content={"ok": False, "message": str(e)})


@app.get("/api/feishu/oauth/callback")
async def api_feishu_oauth_callback(code: str = Query(""), state: str = Query(""), error: str = Query("")):
    if error or not code:
        msg = error or "用户取消了飞书授权"
        return HTMLResponse(
            f"<html><body style='font-family:sans-serif;padding:32px;background:#F3F2F7;color:#1E1D2B'>"
            f"<h3>飞书授权未完成</h3><p>{msg}</p><p><a href='/'>返回 AutoSpaceNews</a></p></body></html>",
            status_code=400,
        )
    try:
        st = await feishu_publisher.exchange_oauth_code(code, state)
        name = st.get("user_name") or "个人账号"
        return HTMLResponse(
            f"<html><body style='font-family:sans-serif;padding:32px;background:#F3F2F7;color:#1E1D2B'>"
            f"<h3>飞书个人账号已绑定：{name}</h3>"
            f"<p>正在返回工作台...</p>"
            f"<script>if(window.opener){{window.opener.postMessage({{type:'feishu_auth_ok'}}, '*');window.close();}}else{{location.href='/?feishu_auth=ok';}}</script>"
            f"</body></html>"
        )
    except Exception as e:
        return HTMLResponse(
            f"<html><body style='font-family:sans-serif;padding:32px;background:#F3F2F7;color:#B84E65'>"
            f"<h3>飞书授权失败</h3><p>{e}</p><p><a href='/'>返回工作台</a></p></body></html>",
            status_code=400,
        )


@app.post("/api/feishu/logout")
async def api_feishu_logout():
    config.clear_feishu_credentials(keep_app=True)
    return JSONResponse(content={"ok": True, "status": feishu_publisher.get_status()})


@app.post("/api/feishu/inspect")
async def api_feishu_inspect(data: Optional[dict] = None):
    cred = config.get_feishu_credentials()
    table_url = ((data or {}).get("table_url") or cred.get("table_url") or "").strip()
    if not table_url:
        return JSONResponse(status_code=400, content={"ok": False, "message": "请先填写飞书多维表格链接"})
    try:
        res = await feishu_publisher.inspect_table(table_url)
        return JSONResponse(content=res)
    except Exception as e:
        return JSONResponse(status_code=400, content={"ok": False, "message": str(e)})


@app.post("/api/feishu/generate")
async def api_feishu_generate(data: dict):
    import asn_ai
    story_id = (data.get("story_id") or "").strip()
    story = db.get_story_by_id(story_id) if story_id else None
    if not story:
        return JSONResponse(status_code=404, content={"ok": False, "message": "请先选择一条新闻素材"})
    cred = config.get_feishu_credentials()
    fields = data.get("fields") or cred.get("fields") or []
    if not fields:
        return JSONResponse(status_code=400, content={"ok": False, "message": "请先在「绑定飞书」中点击「只读检测表头」同步表头结构"})
    res = await asn_ai.generate_feishu_row(
        story=story,
        fields=fields,
        custom_instruction=data.get("custom_instruction", ""),
    )
    return JSONResponse(content={"ok": True, **res})


@app.post("/api/feishu/write")
async def api_feishu_write(data: dict):
    try:
        res = await feishu_publisher.write_bitable_record(data)
        now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        values = data.get("values") or {}
        first_val = next((str(v).strip() for v in values.values() if str(v).strip()), "多维表格记录")
        images = data.get("images") or []
        story_ids = data.get("story_ids") or []
        db.save_draft({
            "platform": "feishu_bitable",
            "title": f"[飞书] {first_val[:36]}",
            "content": "\n".join(f"{k}：{v}" for k, v in values.items() if str(v).strip()),
            "images": images,
            "story_ids": story_ids,
            "status": "published",
            "dynamic_id": res.get("record_id", ""),
            "publish_url": res.get("table_url", ""),
            "error_msg": "",
            "published_at": now,
        })
        return JSONResponse(content=res)
    except Exception as e:
        return JSONResponse(status_code=400, content={"ok": False, "message": str(e)})


# ══════════════════════════════════════════════════════════════════════════════
# 独立 PPT 工坊（从飞书多维表格选稿 → AI 精炼标红 → 1:1 复刻 .pptx / 导入飞书）
# ══════════════════════════════════════════════════════════════════════════════

@app.get("/api/slides/profile")
async def api_slides_profile_get():
    import asn_slides
    return JSONResponse(content={"ok": True, "profile": asn_slides.load_profile()})


@app.put("/api/slides/profile")
async def api_slides_profile_put(data: dict):
    import asn_slides
    prof = asn_slides.save_profile(data or {})
    return JSONResponse(content={"ok": True, "profile": prof})


@app.get("/api/slides/template")
async def api_slides_template_get():
    import asn_slides
    try:
        return JSONResponse(content=asn_slides.inspect_template())
    except Exception as e:
        return JSONResponse(status_code=400, content={"ok": False, "message": str(e)})


@app.post("/api/slides/template")
async def api_slides_template_upload(file: UploadFile = File(...)):
    import asn_slides
    try:
        raw = await file.read()
        res = asn_slides.save_uploaded_template(raw, file.filename or "template.pptx")
        return JSONResponse(content=res)
    except Exception as e:
        return JSONResponse(status_code=400, content={"ok": False, "message": str(e)})


@app.delete("/api/slides/template")
async def api_slides_template_delete():
    import asn_slides
    return JSONResponse(content=asn_slides.clear_uploaded_template())


@app.post("/api/slides/template/relearn")
async def api_slides_template_relearn():
    import asn_slides
    try:
        return JSONResponse(content=asn_slides.relearn_active_template())
    except Exception as e:
        return JSONResponse(status_code=400, content={"ok": False, "message": str(e)})


@app.post("/api/slides/avatar")
async def api_slides_avatar_upload(file: UploadFile = File(...)):
    import asn_slides
    try:
        raw = await file.read()
        fname = asn_slides.save_avatar_bytes(raw, file.filename or "avatar.png")
        return JSONResponse(content={
            "ok": True,
            "filename": fname,
            "url": f"/api/slides/avatar/{fname}",
            "profile": asn_slides.load_profile(),
        })
    except Exception as e:
        return JSONResponse(status_code=400, content={"ok": False, "message": str(e)})


@app.get("/api/slides/avatar/{filename}")
async def api_slides_avatar_serve(filename: str):
    import asn_slides
    safe = os.path.basename(filename)
    fpath = os.path.join(asn_slides.SLIDES_AVATAR_DIR, safe)
    if not os.path.exists(fpath):
        raise HTTPException(status_code=404, detail="头像不存在")
    return FileResponse(fpath, media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})


@app.get("/api/slides/records")
async def api_slides_records(table_url: str = "", limit: int = 300):
    import asn_slides
    try:
        res = await feishu_publisher.list_bitable_records(table_url=table_url, limit=limit)
        prof = asn_slides.load_profile()
        mapping = asn_slides.infer_field_mapping(
            res.get("fields") or [],
            prof.get("field_mapping"),
            records=res.get("records") or [],
        )
        return JSONResponse(content={**res, "field_mapping": mapping, "profile": prof})
    except Exception as e:
        return JSONResponse(status_code=400, content={"ok": False, "message": str(e)})


@app.get("/api/slides/media/{file_token}")
async def api_slides_media(file_token: str):
    try:
        path, mime = await feishu_publisher.download_bitable_media(file_token)
        return FileResponse(path, media_type=mime, headers={"Cache-Control": "public, max-age=86400"})
    except Exception as e:
        raise HTTPException(status_code=404, detail=f"获取飞书附件失败: {e}")


@app.get("/api/slides/local-media/{filename}")
async def api_slides_local_media(filename: str):
    import asn_slides
    safe = os.path.basename(filename)
    fpath = os.path.join(asn_slides.SLIDES_MEDIA_DIR, safe)
    if not os.path.exists(fpath):
        raise HTTPException(status_code=404, detail="图片不存在")
    mt = "image/png" if safe.lower().endswith(".png") else "image/jpeg"
    return FileResponse(fpath, media_type=mt, headers={"Cache-Control": "public, max-age=86400"})


@app.post("/api/slides/image/upload")
async def api_slides_image_upload(file: UploadFile = File(...)):
    import asn_slides
    try:
        raw = await file.read()
        url = asn_slides.save_supplement_image(raw)
        return JSONResponse(content={"ok": True, "url": url})
    except Exception as e:
        return JSONResponse(status_code=400, content={"ok": False, "message": str(e)})


@app.post("/api/slides/generate")
async def api_slides_generate(request: Request, data: dict):
    import asn_slides
    try:
        records = data.get("records") or []
        mapping = data.get("field_mapping") or asn_slides.load_profile().get("field_mapping") or {}
        mode = data.get("mode", "condense")
        start_page = int(data.get("start_page") or 1)
        section_label = (data.get("section_label") or "").strip()
        shorten_extra = data.get("shorten_when_extra_images")
        include_commentary = data.get("include_commentary")
        res = await asn_slides.generate_slides_from_records(
            records=records,
            mapping=mapping,
            mode=mode,
            start_page=start_page,
            section_label=section_label,
            shorten_when_extra_images=shorten_extra,
            include_commentary=include_commentary,
            cancel_check=request.is_disconnected,
        )
        return JSONResponse(content=res)
    except Exception as e:
        return JSONResponse(status_code=400, content={"ok": False, "message": str(e)})


@app.post("/api/slides/export")
async def api_slides_export(data: dict):
    import asn_slides
    try:
        slides_data = data.get("slides") or []
        deck_title = (data.get("title") or "NewsSlides").strip()
        auto_fit = data.get("auto_fit_overflow")
        res = await asn_slides.build_pptx(slides_data, deck_title=deck_title, auto_fit=auto_fit)
        return JSONResponse(content={
            "ok": True,
            "used_real_template": bool(res.get("used_real_template")),
            "file_id": res["file_id"],
            "filename": res["filename"],
            "slide_count": res["slide_count"],
            "download_url": res["download_url"],
            "warnings": res.get("warnings") or [],
        })
    except Exception as e:
        return JSONResponse(status_code=400, content={"ok": False, "message": str(e)})


@app.get("/api/slides/download/{file_id}")
async def api_slides_download(file_id: str, name: str = "NewsSlides.pptx"):
    import asn_slides
    safe = re.sub(r"[^A-Za-z0-9_-]", "", file_id or "")
    fpath = os.path.join(asn_slides.SLIDES_EXPORT_DIR, f"{safe}.pptx")
    if not safe or not os.path.exists(fpath):
        raise HTTPException(status_code=404, detail="导出文件不存在或已过期")
    dl_name = os.path.basename(name or f"{safe}.pptx")
    if not dl_name.lower().endswith(".pptx"):
        dl_name += ".pptx"
    return FileResponse(
        fpath,
        media_type="application/vnd.openxmlformats-officedocument.presentationml.presentation",
        filename=dl_name,
    )


@app.post("/api/slides/import-feishu")
async def api_slides_import_feishu(data: dict):
    import asn_slides
    try:
        slides_data = data.get("slides") or []
        deck_title = (data.get("title") or "NewsSlides").strip()
        file_id = re.sub(r"[^A-Za-z0-9_-]", "", (data.get("file_id") or "").strip())
        pptx_path = ""
        if file_id:
            cand = os.path.join(asn_slides.SLIDES_EXPORT_DIR, f"{file_id}.pptx")
            if os.path.exists(cand):
                pptx_path = cand
        if not pptx_path:
            built = await asn_slides.build_pptx(slides_data, deck_title=deck_title)
            pptx_path = built["path"]
            file_id = built["file_id"]
        imported = await feishu_publisher.upload_or_import_pptx(pptx_path, title=deck_title)
        return JSONResponse(content={**imported, "file_id": file_id})
    except Exception as e:
        return JSONResponse(status_code=400, content={"ok": False, "message": str(e)})


@app.post("/api/bilibili/publish")
async def api_bili_publish(data: dict):
    content = (data.get("content") or "").strip()
    images = data.get("images") or []
    story_ids = data.get("story_ids") or []
    draft_id = (data.get("draft_id") or "").strip()
    title = (data.get("title") or "").strip() or (content.splitlines()[0][:40] if content else "航天动态")

    try:
        res = await bilibili_publisher.publish(content=content, image_urls=images)
        now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        draft = db.save_draft({
            "id": draft_id,
            "platform": "bilibili_dynamic",
            "title": title,
            "content": content,
            "images": images,
            "story_ids": story_ids,
            "status": "published",
            "dynamic_id": res.get("dynamic_id", ""),
            "publish_url": res.get("publish_url", ""),
            "error_msg": "",
            "published_at": now,
        })
        db.mark_stories_published(
            story_ids,
            {
                "platform": "bilibili_dynamic",
                "dynamic_id": res.get("dynamic_id", ""),
                "publish_url": res.get("publish_url", ""),
                "published_at": now,
            },
        )
        return JSONResponse(content={"ok": True, **res, "draft": draft})
    except Exception as e:
        logger.error(f"Bilibili publish failed: {e}")
        return JSONResponse(status_code=400, content={"ok": False, "message": str(e)})


# ============================================================
# API Key / AI 配置 / 设置 / 开销 / 注销
# ============================================================
@app.get("/api/key/check")
async def check_key():
    return JSONResponse(content={"has_key": config.has_api_key()})


@app.post("/api/key/save")
async def save_key(data: dict):
    key = (data.get("key") or "").strip()
    if not key:
        return JSONResponse(content={"ok": False, "message": "密钥不能为空"})
    ok = config.save_api_key(key)
    if ok:
        return JSONResponse(content={"ok": True, "message": "API 密钥已保存"})
    return JSONResponse(content={"ok": False, "message": "保存失败，请检查文件权限"})


@app.get("/api/ai-config")
async def api_get_ai_config():
    cfg = config.get_ai_config()
    cfg["has_key"] = config.has_api_key()
    ar = config.get_autorouter_credentials()
    cfg["autorouter_email"] = ar.get("email", "")
    cfg["has_autorouter"] = bool(ar.get("email") and ar.get("password"))
    return JSONResponse(content=cfg)


@app.post("/api/ai-config")
async def api_save_ai_config(data: dict):
    if data.get("api_key"):
        config.save_api_key(str(data["api_key"]).strip())
    if "autorouter_email" in data and "autorouter_password" in data:
        if data["autorouter_password"] or not data["autorouter_email"]:
            config.save_autorouter_credentials(str(data["autorouter_email"]), str(data["autorouter_password"]))
    saved = config.save_ai_config(data)
    reload_schedule()
    saved["has_key"] = config.has_api_key()
    ar = config.get_autorouter_credentials()
    saved["autorouter_email"] = ar.get("email", "")
    saved["has_autorouter"] = bool(ar.get("email") and ar.get("password"))
    return JSONResponse(content={"ok": True, "config": saved})


@app.get("/api/settings")
async def get_settings():
    return JSONResponse(content=_load_settings())


@app.post("/api/settings")
async def save_settings(data: dict):
    current = _load_settings()
    current.update(data)
    _save_settings(current)
    interval = data.get("interval")
    if interval:
        interval = int(interval)
        if interval != config.FETCH_INTERVAL_MINUTES:
            update_interval(interval)
    return JSONResponse(content={"ok": True})


@app.get("/api/costs")
async def api_costs():
    return JSONResponse(content=token_tracker.get_stats())


@app.get("/api/pricing")
async def api_get_pricing():
    return JSONResponse(content=token_tracker.get_pricing())


@app.post("/api/pricing")
async def api_update_pricing(data: dict):
    input_price = data.get("input_price")
    output_price = data.get("output_price")
    if input_price is None or output_price is None:
        return JSONResponse(status_code=400, content={"error": "Missing input_price or output_price"})
    ok = token_tracker.update_pricing(float(input_price), float(output_price), source="manual")
    return JSONResponse(content={"ok": ok, "message": "定价已更新" if ok else "无效数值"}, status_code=200 if ok else 400)


@app.post("/api/logout")
async def logout():
    try:
        if os.path.exists(config._KEY_FILE):
            os.remove(config._KEY_FILE)
        config.clear_key_cache()
        config.clear_bili_credentials()
        db.clear_all_user_data()
        token_tracker.reset()
        if os.path.exists(_SETTINGS_FILE):
            os.remove(_SETTINGS_FILE)
        return JSONResponse(content={"ok": True, "message": "已清空所有本地凭据与数据"})
    except Exception as e:
        return JSONResponse(status_code=500, content={"ok": False, "message": str(e)})


# ============================================================
# 系统托盘与入口
# ============================================================
def _create_tray_icon():
    try:
        from PIL import Image, ImageDraw
        import pystray

        img = Image.new("RGBA", (64, 64), (15, 23, 42, 255))
        draw = ImageDraw.Draw(img)
        draw.rectangle([24, 16, 40, 48], fill=(56, 189, 248, 255))
        draw.polygon([(32, 6), (24, 16), (40, 16)], fill="white")
        draw.polygon([(26, 48), (32, 58), (38, 48)], fill=(251, 146, 60, 255))
        draw.ellipse([28, 24, 36, 32], fill=(15, 23, 42, 255))

        def on_open(icon, item):
            webbrowser.open(f"http://localhost:{config.PORT}")

        def on_update(icon, item):
            import httpx as _httpx
            try:
                _httpx.post(f"http://localhost:{config.PORT}/api/update", timeout=5)
            except Exception:
                pass

        def on_quit(icon, item):
            icon.stop()
            sys.exit(0)

        menu = pystray.Menu(
            pystray.MenuItem("打开工作台", on_open, default=True),
            pystray.MenuItem("立即刷新", on_update),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("退出", on_quit),
        )
        return pystray.Icon("asn", img, "AutoSpaceNews 2.0", menu)
    except ImportError:
        return None


def _run_tray():
    icon = _create_tray_icon()
    if icon:
        try:
            icon.run()
        except Exception as e:
            logger.error(f"Tray error: {e}")


def main():
    print("=" * 54)
    print("  AutoSpaceNews (ASN) 2.0 - Aerospace Mission Workbench")
    print(f"  http://localhost:{config.PORT}")
    print(f"  Interval: {config.FETCH_INTERVAL_MINUTES} min")
    if not config.has_api_key():
        print("  [!] AI API key not configured - configure in web UI")
    print("=" * 54)

    tray_thread = threading.Thread(target=_run_tray, daemon=True)
    tray_thread.start()

    if getattr(sys, "frozen", False):
        uvicorn.run(app, host=config.HOST, port=config.PORT, log_level="info", access_log=False)
    else:
        uvicorn.run("asn_main:app", host=config.HOST, port=config.PORT, log_level="info", access_log=False)


if __name__ == "__main__":
    main()
