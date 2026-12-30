"""
AutoSpaceNews (ASN) 2.5 - 定时调度器（默认早晚双刷：07:30 谷价半价 + 20:30 晚报）
支持 CronTrigger 早晚定时双刷（可自由自定义任意时间点）或固定间隔模式，实时上报下次触发时间与谷价状态。
"""
import asyncio
import logging
import threading
import time
from datetime import datetime
from typing import Dict, List

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger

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
        ("AerospaceNOTAM", asn_notam.fetch_auto_notams()),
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


def filter_duplicate_titles(new_articles: list, existing_stories: list, threshold: float = 0.82) -> list:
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
        if any(calculate_title_similarity(article_title, t) >= threshold for t in existing_titles):
            dup_cnt += 1
        else:
            filtered.append(article)

    if dup_cnt:
        logger.info(f"Pre-AI dedup: {dup_cnt} duplicates skipped, {len(filtered)} new kept")
    return filtered


async def run_update(operation_type: str = "auto_refresh"):
    global _is_running, _stage, _last_update, _last_error, _duration_seconds, _refresh_start_time, _new_count

    if _is_running:
        return

    budget_state = token_tracker.check_and_enforce_daily_budget()
    if budget_state.get("effective_mode", "low_limit") == "high_auto" and not config.has_api_key():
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
        logger.info("=== ASN 2.5 Update cycle start ===")
        existing_stories = load_news()
        old_count = len(existing_stories)

        new_articles = await fetch_all_sources()
        if not new_articles:
            _last_update = "完成（无新文章，发射日程与航警已同步）"
            _duration_seconds = time.time() - _start_ts
            return

        new_articles = filter_duplicate_titles(new_articles, existing_stories)
        if not new_articles:
            _last_update = "完成（无新增内容，0 Token 消耗）"
            _duration_seconds = time.time() - _start_ts
            return

        await asn_rss.resolve_google_news_articles(new_articles, concurrency=4, max_resolve=80)

        _stage = "ai_processing"
        channels_map = {c["id"]: c for c in db.list_channels()}
        grouped: Dict[str, List[Dict]] = {}
        for a in new_articles:
            grouped.setdefault(a.get("channel_id", "space"), []).append(a)

        all_processed: List[Dict] = []
        total_usage = {"input_tokens": 0, "output_tokens": 0, "cache_hit_tokens": 0}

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
            total_usage["cache_hit_tokens"] += u.get("cache_hit_tokens", 0)

        if not all_processed:
            _last_update = "完成（无通过筛选的新闻）"
            _duration_seconds = time.time() - _start_ts
            token_tracker.record_usage(
                total_usage["input_tokens"],
                total_usage["output_tokens"],
                duration_seconds=round(_duration_seconds, 1),
                story_count=len(existing_stories),
                operation_type=operation_type,
                cache_hit_tokens=total_usage["cache_hit_tokens"],
            )
            return

        _stage = "extracting_images"
        await asn_media.enrich_articles_images(all_processed, max_fetch=24, concurrency=6)

        _stage = "saving"
        merged = merge_new_results(existing_stories, all_processed)
        deduped = dedup_stories(merged)
        cleaned = cleanup_old_news(deduped)
        cleaned, tr_usage = await translate_missing_titles(cleaned)
        total_usage["input_tokens"] += tr_usage["input_tokens"]
        total_usage["output_tokens"] += tr_usage["output_tokens"]
        total_usage["cache_hit_tokens"] += tr_usage.get("cache_hit_tokens", 0)

        save_news(cleaned)

        _duration_seconds = time.time() - _start_ts
        token_tracker.record_usage(
            total_usage["input_tokens"],
            total_usage["output_tokens"],
            duration_seconds=round(_duration_seconds, 1),
            story_count=len(cleaned),
            operation_type=operation_type,
            cache_hit_tokens=total_usage["cache_hit_tokens"],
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


def _get_next_run_str() -> str:
    if not _scheduler or not _scheduler.running:
        return ""
    times = []
    for job in _scheduler.get_jobs():
        if job.next_run_time:
            times.append(job.next_run_time)
    if not times:
        return ""
    soonest = min(times)
    return soonest.strftime("%m-%d %H:%M")


def get_status() -> dict:
    ai_cfg = config.get_ai_config()
    budget = token_tracker.check_and_enforce_daily_budget()
    return {
        "is_running": _is_running,
        "stage": _stage,
        "last_update": _last_update,
        "last_error": _last_error,
        "refresh_start_time": _refresh_start_time,
        "new_count": _new_count,
        "duration_seconds": round(_duration_seconds, 1),
        "is_offpeak": config.is_deepseek_offpeak(),
        "schedule_mode": ai_cfg.get("schedule_mode", "daily_twice"),
        "daily_times": ai_cfg.get("daily_times", ["07:30", "20:30"]),
        "next_run": _get_next_run_str(),
        "ai_budget_mode": budget.get("effective_mode", "low_limit"),
        "daily_cost_limit_cny": budget.get("daily_cost_limit_cny", 0.5),
        "today_cost_cny": budget.get("today_cost_cny", 0.0),
    }


def cancel_update() -> str:
    if not _is_running:
        return "当前没有正在执行的更新任务"
    _cancel_event.set()
    return "已发送中止信号，正在停止..."


def get_cancel_event() -> threading.Event:
    return _cancel_event


def _apply_schedule_jobs():
    if not _scheduler:
        return
    for job in list(_scheduler.get_jobs()):
        _scheduler.remove_job(job.id)

    ai_cfg = config.get_ai_config()
    mode = ai_cfg.get("schedule_mode", "daily_twice")

    if mode == "interval":
        _scheduler.add_job(
            run_update,
            "interval",
            minutes=config.FETCH_INTERVAL_MINUTES,
            id="asn_interval",
            max_instances=1,
            coalesce=True,
        )
        logger.info(f"Scheduler configured: interval every {config.FETCH_INTERVAL_MINUTES} min")
    else:
        daily_times = ai_cfg.get("daily_times") or ["07:30", "20:30"]
        added = 0
        for idx, hhmm in enumerate(daily_times):
            try:
                h_s, m_s = str(hhmm).strip().split(":")
                hour, minute = int(h_s), int(m_s)
                if 0 <= hour <= 23 and 0 <= minute <= 59:
                    _scheduler.add_job(
                        run_update,
                        CronTrigger(hour=hour, minute=minute),
                        id=f"asn_daily_{idx}",
                        max_instances=1,
                        coalesce=True,
                    )
                    added += 1
            except Exception as e:
                logger.warning(f"Invalid daily time '{hhmm}': {e}")
        if added == 0:
            _scheduler.add_job(run_update, CronTrigger(hour=7, minute=30), id="asn_daily_0", max_instances=1, coalesce=True)
            _scheduler.add_job(run_update, CronTrigger(hour=20, minute=30), id="asn_daily_1", max_instances=1, coalesce=True)
        logger.info(f"Scheduler configured: daily cron at {daily_times} (next: {_get_next_run_str()})")


def start_scheduler():
    global _scheduler
    if _scheduler and _scheduler.running:
        return
    _scheduler = AsyncIOScheduler()
    _scheduler.start()
    _apply_schedule_jobs()


def reload_schedule():
    if _scheduler and _scheduler.running:
        _apply_schedule_jobs()


def stop_scheduler():
    global _scheduler
    if _scheduler and _scheduler.running:
        _scheduler.shutdown(wait=False)


def update_interval(minutes: int):
    config.FETCH_INTERVAL_MINUTES = minutes
    reload_schedule()
    return True
