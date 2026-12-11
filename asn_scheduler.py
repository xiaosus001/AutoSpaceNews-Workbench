"""
AutoSpaceNews (ASN) 2.0 - 定时调度器与全链路更新编排
并发抓取多频道 RSS + SNAPI v4 + 新浪科技 + Launch Library 2 发射日程 + NGA 航警落区，
自动补抓缺失配图并执行并发 AI 处理，实时上报阶段状态供任务控制室展示。
"""
import asyncio
import logging
import threading
import time
from datetime import datetime
from typing import Dict, List

from apscheduler.schedulers.asyncio import AsyncIOScheduler

import asn_config as config
import asn_db as db
import asn_token_tracker as token_tracker
from asn_ai import process_articles, translate_missing_titles
from asn_fetchers import asn_ll2, asn_media, asn_notam, asn_rss, asn_sina, asn_snapi
from asn_storage import (
    calculate_title_similarity,
    cleanup_old_news,
    dedup_stories,
    load_news,
    merge_new_results,
    save_news,
)

logger = logging.getLogger(__name__)

_scheduler = None
_is_running = False
_stage = "idle"
_last_update = ""
_last_error = ""
_refresh_start_time = ""
_new_count = 0
_duration_seconds = 0.0

_cancel_event = threading.Event()


async def fetch_all_sources() -> List[Dict]:
    all_articles: List[Dict] = []

    tasks = [
        ("RSS", asn_rss.fetch()),
        ("SpaceflightNewsAPI", asn_snapi.fetch()),
        ("SinaTech", asn_sina.fetch()),
        ("LaunchLibrary2", asn_ll2.fetch_launches()),
        ("NGA_NOTMAR", asn_notam.fetch_auto_notams()),
    ]

    results = await asyncio.gather(*[t for _, t in tasks], return_exceptions=True)

    for (name, _), result in zip(tasks, results):
        if isinstance(result, Exception):
            logger.error(f"[{name}] failed: {result}")
        elif name in ("RSS", "SpaceflightNewsAPI", "SinaTech"):
            all_articles.extend(result)
            logger.info(f"[{name}] {len(result)} articles")
        else:
            logger.info(f"[{name}] {len(result)} items updated")

    seen = set()
    unique = []
    for a in all_articles:
        key = a.get("url") or a.get("title", "")
        if key and key not in seen:
            seen.add(key)
            unique.append(a)
        elif not key:
            unique.append(a)

    logger.info(f"Total fetched unique articles: {len(unique)}")
    return unique


def filter_duplicate_titles(new_articles: list, existing_stories: list, threshold: float = 0.85) -> list:
    if not existing_stories:
        return new_articles

    existing_urls = set()
    existing_titles = []
    for story in existing_stories:
        for src in story.get("sources", []):
            if src.get("url"):
                existing_urls.add(src["url"])
        if story.get("title"):
            existing_titles.append(story["title"])
        if story.get("title_zh"):
            existing_titles.append(story["title_zh"])

    filtered = []
    dup_cnt = 0
    for article in new_articles:
        if article.get("url") and article["url"] in existing_urls:
            dup_cnt += 1
            continue
        article_title = article.get("title", "")
        if not article_title:
            filtered.append(article)
            continue
        is_dup = any(calculate_title_similarity(article_title, t) >= threshold for t in existing_titles)
        if is_dup:
            dup_cnt += 1
        else:
            filtered.append(article)

    if dup_cnt:
        logger.info(f"Pre-AI dedup: {dup_cnt} duplicates skipped, {len(filtered)} new kept")
    return filtered


async def run_update(operation_type: str = "auto_refresh"):
    global _is_running, _stage, _last_update, _last_error, _duration_seconds, _refresh_start_time, _new_count

    if _is_running:
        logger.warning("Update already running, skip")
        return

    if not config.has_api_key():
        logger.warning("No API key configured, skipping update")
        _last_update = "未配置 API 密钥"
        return

    if token_tracker.should_update_pricing():
        await token_tracker.fetch_and_update_pricing()

    _is_running = True
    _stage = "fetching"
    _last_error = ""
    _cancel_event.clear()
    _refresh_start_time = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    _new_count = 0
    _start_ts = time.time()

    try:
        logger.info("=== ASN 2.0 Update cycle start ===")
        existing_stories = load_news()
        old_count = len(existing_stories)

        # 1. Fetch all sources + launches + NOTAMs concurrently
        new_articles = await fetch_all_sources()
        if not new_articles:
            _last_update = "完成（无新文章，发射日程与航警已同步）"
            _duration_seconds = time.time() - _start_ts
            return

        # 2. Pre-AI duplicate filter
        new_articles = filter_duplicate_titles(new_articles, existing_stories)
        if not new_articles:
            _last_update = "完成（无新内容）"
            _duration_seconds = time.time() - _start_ts
            return

        # 3. Group articles by channel & process with concurrent AI
        _stage = "ai_processing"
        channels_map = {c["id"]: c for c in db.list_channels()}
        grouped: Dict[str, List[Dict]] = {}
        for a in new_articles:
            grouped.setdefault(a.get("channel_id", "space"), []).append(a)

        all_processed: List[Dict] = []
        total_usage = {"input_tokens": 0, "output_tokens": 0}

        for cid, ch_articles in grouped.items():
            if _cancel_event.is_set():
                break
            ch_cfg = channels_map.get(cid, {"ai_filter_mode": "space", "custom_prompt": ""})
            ch_existing = [s for s in existing_stories if s.get("channel_id", "space") == cid]
            processed, _, u = await process_articles(
                ch_articles,
                ch_existing,
                filter_mode=ch_cfg.get("ai_filter_mode", "space"),
                custom_prompt=ch_cfg.get("custom_prompt", ""),
            )
            all_processed.extend(processed)
            total_usage["input_tokens"] += u["input_tokens"]
            total_usage["output_tokens"] += u["output_tokens"]

        if not all_processed:
            _last_update = "完成（无通过筛选的新闻）"
            _duration_seconds = time.time() - _start_ts
            token_tracker.record_usage(
                total_usage["input_tokens"],
                total_usage["output_tokens"],
                duration_seconds=round(_duration_seconds, 1),
                story_count=len(existing_stories),
                operation_type=operation_type,
            )
            return

        # 4. Enrich missing images for passed articles (fast concurrent og:image pull)
        _stage = "extracting_images"
        await asn_media.enrich_articles_images(all_processed, max_fetch=24, concurrency=6)

        # 5. Merge, dedup, cleanup, translate missing titles, save to SQLite
        _stage = "saving"
        merged = merge_new_results(existing_stories, all_processed)
        deduped = dedup_stories(merged)
        cleaned = cleanup_old_news(deduped)
        cleaned, tr_usage = await translate_missing_titles(cleaned)
        total_usage["input_tokens"] += tr_usage["input_tokens"]
        total_usage["output_tokens"] += tr_usage["output_tokens"]

        save_news(cleaned)

        _duration_seconds = time.time() - _start_ts
        token_tracker.record_usage(
            total_usage["input_tokens"],
            total_usage["output_tokens"],
            duration_seconds=round(_duration_seconds, 1),
            story_count=len(cleaned),
            operation_type=operation_type,
        )
        token_tracker.set_current_displayed_stories(len(cleaned))

        _new_count = max(0, len(cleaned) - old_count)
        _last_update = f"完成，共 {len(cleaned)} 条（新增 {_new_count} 条）"
        logger.info(f"=== Update done: {len(cleaned)} stories (+{_new_count}) in {_duration_seconds:.1f}s ===")

    except Exception as e:
        _last_error = str(e)
        _duration_seconds = time.time() - _start_ts
        logger.error(f"Update failed: {e}", exc_info=True)
    finally:
        _is_running = False
        _stage = "idle"


def get_status() -> dict:
    return {
        "is_running": _is_running,
        "stage": _stage,
        "last_update": _last_update,
        "last_error": _last_error,
        "refresh_start_time": _refresh_start_time,
        "new_count": _new_count,
        "duration_seconds": round(_duration_seconds, 1),
    }


def cancel_update() -> str:
    if not _is_running:
        return "当前没有正在执行的更新任务"
    _cancel_event.set()
    return "已发送中止信号，正在停止..."


def get_cancel_event() -> threading.Event:
    return _cancel_event


def start_scheduler():
    global _scheduler
    if _scheduler and _scheduler.running:
        return
    _scheduler = AsyncIOScheduler()
    _scheduler.add_job(
        run_update,
        "interval",
        minutes=config.FETCH_INTERVAL_MINUTES,
        id="asn_update",
        name="ASN定时更新",
        max_instances=1,
        coalesce=True,
    )
    _scheduler.start()
    logger.info(f"Scheduler started: every {config.FETCH_INTERVAL_MINUTES} min")


def stop_scheduler():
    global _scheduler
    if _scheduler and _scheduler.running:
        _scheduler.shutdown(wait=False)


def update_interval(minutes: int):
    global _scheduler
    if _scheduler and _scheduler.running:
        try:
            _scheduler.reschedule_job("asn_update", trigger="interval", minutes=minutes)
            config.FETCH_INTERVAL_MINUTES = minutes
            return True
        except Exception as e:
            logger.error(f"Failed to update interval: {e}")
            return False
    return False
