"""
AutoSpaceNews (ASN) 2.0 - 存储与去重合并模块
底层持久化切换至 SQLite (asn_db.py)，保留并增强跨源去重合并、图片集合合并、多维分页查询。
"""
import logging
import re
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional

import asn_config as config
import asn_db as db

logger = logging.getLogger(__name__)


def load_news(channel_id: Optional[str] = None) -> List[Dict]:
    return db.load_all_stories(channel_id=channel_id)


def save_news(stories: List[Dict]):
    db.save_all_stories(stories)


def cleanup_old_news(stories: List[Dict]) -> List[Dict]:
    cfg = config.get_ai_config()
    keep_days = int(cfg.get("max_days_to_keep") or config.MAX_DAYS_TO_KEEP)
    cutoff = (datetime.now() - timedelta(days=keep_days)).strftime("%Y-%m-%d %H:%M:%S")
    cleaned = []
    for story in stories:
        if story.get("is_bookmarked") or story.get("is_published"):
            cleaned.append(story)
            continue
        earliest = story.get("published_at", "")
        for src in story.get("sources", []):
            t = src.get("published_at", "")
            if t and (not earliest or t < earliest):
                earliest = t
        if earliest and earliest < cutoff:
            continue
        cleaned.append(story)

    removed = len(stories) - len(cleaned)
    if removed:
        logger.info(f"Cleaned {removed} old stories (>{keep_days}d)")
    return cleaned


def _merge_images(existing: List[str], incoming: List[str], max_images: int = 12) -> List[str]:
    merged: List[str] = []
    for u in list(existing or []) + list(incoming or []):
        u = (u or "").strip()
        if u and u.startswith(("http://", "https://", "/api/media/")) and u not in merged:
            merged.append(u)
            if len(merged) >= max_images:
                break
    return merged


def merge_new_results(existing_stories: List[Dict], processed_articles: List[Dict]) -> List[Dict]:
    story_map = {}
    for i, story in enumerate(existing_stories):
        story_map[story.get("story_id", "")] = i

    new_count = 0
    updated_count = 0

    for article in processed_articles:
        match_idx = article.pop("_match_story_index", None)
        is_new = article.pop("_new_story", False)
        story_id = article.pop("_story_id", None)
        article_images = _merge_images(
            [article.get("cover_image", "")],
            article.get("images") or [],
        )
        article_channel = article.get("channel_id", "space")

        if match_idx is None and not is_new:
            article_title = article.get("title", "").lower().strip()
            article_title_zh = article.get("title_zh", "").lower().strip()
            best_match_idx = None
            best_similarity = 0.0

            for i, story in enumerate(existing_stories):
                if story.get("channel_id", "space") != article_channel:
                    continue
                story_title = story.get("title", "").lower().strip()
                story_title_zh = story.get("title_zh", "").lower().strip()

                similarity = calculate_title_similarity(article_title, story_title)
                if article_title_zh and story_title_zh:
                    similarity = max(similarity, calculate_title_similarity(article_title_zh, story_title_zh))

                if similarity > 0.8 and (best_match_idx is None or similarity > best_similarity):
                    best_match_idx = i
                    best_similarity = similarity

            if best_match_idx is not None:
                match_idx = best_match_idx

        if match_idx is not None and 0 <= match_idx < len(existing_stories):
            story = existing_stories[match_idx]
            existing_urls = {s.get("url", "") for s in story.get("sources", [])}

            # Merge images even if URL already exists
            merged_imgs = _merge_images(story.get("images") or [], article_images)
            if merged_imgs:
                story["images"] = merged_imgs
                if not story.get("cover_image"):
                    story["cover_image"] = merged_imgs[0]

            if article.get("url", "") and article["url"] in existing_urls:
                continue

            if not story.get("title_zh") and article.get("title_zh"):
                story["title_zh"] = article["title_zh"]
            if not story.get("summary") and article.get("summary"):
                story["summary"] = article["summary"]
            if (not story.get("tags") or not any(story.get("tags", {}).values())) and article.get("tags"):
                story["tags"] = article["tags"]

            source_entry = {
                "url": article.get("url", ""),
                "source": article.get("source_name", article.get("source", "")),
                "published_at": article.get("published_at", ""),
                "title": article.get("title", ""),
                "image_url": article_images[0] if article_images else "",
            }
            story.setdefault("sources", []).append(source_entry)
            if len(story["sources"]) > config.MAX_SOURCES_PER_STORY:
                story["sources"].sort(key=lambda s: s.get("published_at", ""), reverse=True)
                story["sources"] = story["sources"][:config.MAX_SOURCES_PER_STORY]
            story["source_count"] = len(story["sources"])
            updated_count += 1

        elif is_new and story_id:
            new_story = {
                "story_id": story_id,
                "channel_id": article_channel,
                "title": article.get("title", ""),
                "title_zh": article.get("title_zh", ""),
                "summary": article.get("summary", ""),
                "content_raw": article.get("content", ""),
                "cover_image": article_images[0] if article_images else "",
                "images": article_images,
                "tags": article.get("tags", {}),
                "published_at": article.get("published_at", ""),
                "sources": [{
                    "url": article.get("url", ""),
                    "source": article.get("source_name", article.get("source", "")),
                    "published_at": article.get("published_at", ""),
                    "title": article.get("title", ""),
                    "image_url": article_images[0] if article_images else "",
                }],
                "source_count": 1,
                "created_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                "is_bookmarked": False,
                "is_published": False,
                "published_records": [],
            }
            existing_stories.append(new_story)
            story_map[story_id] = len(existing_stories) - 1
            new_count += 1

    logger.info(f"Merge: {new_count} new, {updated_count} updated")
    return existing_stories


def dedup_stories(stories: List[Dict]) -> List[Dict]:
    if len(stories) <= 1:
        return stories

    merged_into = {}

    for i in range(len(stories)):
        if i in merged_into:
            continue
        for j in range(i + 1, len(stories)):
            if j in merged_into:
                continue
            if stories[i].get("channel_id", "space") != stories[j].get("channel_id", "space"):
                continue

            title_i = stories[i].get("title", "")
            title_j = stories[j].get("title", "")
            title_zh_i = stories[i].get("title_zh", "")
            title_zh_j = stories[j].get("title_zh", "")

            sim = calculate_title_similarity(title_i, title_j)
            if title_zh_i and title_zh_j:
                sim = max(sim, calculate_title_similarity(title_zh_i, title_zh_j))

            if 0.75 <= sim < 0.85:
                def extract_keywords(title):
                    cleaned = re.sub(r'^(Live Coverage|Breaking|Update|Report):\s*', '', title, flags=re.IGNORECASE)
                    words = set(re.findall(r'[\w\u4e00-\u9fff]+', cleaned.lower()))
                    stopwords = {'the', 'a', 'an', 'is', 'are', 'was', 'were', 'in', 'on', 'at', 'to', 'for', 'of', 'and', 'with'}
                    return words - stopwords

                kw_i = extract_keywords(title_i)
                kw_j = extract_keywords(title_j)
                if kw_i and kw_j:
                    min_kw = min(len(kw_i), len(kw_j))
                    if min_kw > 0 and len(kw_i & kw_j) / min_kw >= 0.8:
                        sim = 0.9

            if sim < 0.85:
                summary_i = stories[i].get("summary", "")
                summary_j = stories[j].get("summary", "")
                if summary_i and summary_j:
                    sim = max(sim, calculate_summary_similarity(summary_i, summary_j))

            if sim >= 0.85:
                def story_score(s):
                    score = 0.0
                    if s.get("is_published"):
                        score += 10
                    if s.get("is_bookmarked"):
                        score += 5
                    if s.get("title_zh"):
                        score += 3
                    if s.get("cover_image") or s.get("images"):
                        score += 2
                    score += len(s.get("summary", "")) // 100
                    score += len(s.get("sources", [])) * 0.5
                    return score

                keep, remove = (i, j) if story_score(stories[i]) >= story_score(stories[j]) else (j, i)

                keep_sources = stories[keep].get("sources", [])
                existing_urls = {s.get("url", "") for s in keep_sources}
                for src in stories[remove].get("sources", []):
                    if src.get("url", "") and src["url"] not in existing_urls:
                        keep_sources.append(src)
                        existing_urls.add(src["url"])
                    elif not src.get("url"):
                        keep_sources.append(src)
                stories[keep]["sources"] = keep_sources
                stories[keep]["source_count"] = len(keep_sources)

                merged_imgs = _merge_images(stories[keep].get("images") or [], stories[remove].get("images") or [])
                stories[keep]["images"] = merged_imgs
                if not stories[keep].get("cover_image") and merged_imgs:
                    stories[keep]["cover_image"] = merged_imgs[0]

                if not stories[keep].get("title_zh") and stories[remove].get("title_zh"):
                    stories[keep]["title_zh"] = stories[remove]["title_zh"]
                if not stories[keep].get("summary") and stories[remove].get("summary"):
                    stories[keep]["summary"] = stories[remove]["summary"]
                if not stories[keep].get("tags") or not any(stories[keep].get("tags", {}).values()):
                    if stories[remove].get("tags") and any(stories[remove]["tags"].values()):
                        stories[keep]["tags"] = stories[remove]["tags"]
                stories[keep]["is_bookmarked"] = bool(stories[keep].get("is_bookmarked") or stories[remove].get("is_bookmarked"))
                stories[keep]["is_published"] = bool(stories[keep].get("is_published") or stories[remove].get("is_published"))

                merged_into[remove] = keep

    deduped = [s for i, s in enumerate(stories) if i not in merged_into]
    removed = len(stories) - len(deduped)
    if removed:
        logger.info(f"Dedup: removed {removed} duplicate stories")
    return deduped


def calculate_title_similarity(title1: str, title2: str) -> float:
    if not title1 or not title2:
        return 0.0
    clean1 = re.sub(r'[^\w\u4e00-\u9fff]', ' ', title1.lower()).strip()
    clean2 = re.sub(r'[^\w\u4e00-\u9fff]', ' ', title2.lower()).strip()
    words1 = set(clean1.split())
    words2 = set(clean2.split())
    if not words1 and not words2:
        return 1.0
    if not words1 or not words2:
        return 0.0
    return len(words1 & words2) / len(words1 | words2)


def calculate_summary_similarity(summary1: str, summary2: str) -> float:
    if not summary1 or not summary2:
        return 0.0
    s1 = summary1[:200].lower()
    s2 = summary2[:200].lower()
    words1 = set(re.findall(r'[\w\u4e00-\u9fff]+', s1))
    words2 = set(re.findall(r'[\w\u4e00-\u9fff]+', s2))
    if not words1 or not words2:
        return 0.0
    return len(words1 & words2) / min(len(words1), len(words2))


def get_paginated(stories: List[Dict], page: int = 1, page_size: int = 30, search: str = "") -> Dict[str, Any]:
    return db.query_stories(page=page, page_size=page_size, search=search)
