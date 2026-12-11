"""
AutoSpaceNews (ASN) 2.0 - 并发 AI 处理与社交文案改写引擎
1. 支持 DeepSeek 及任意 OpenAI 兼容 API（动态读取 Base URL / Model / Concurrency）
2. 并发批处理（asyncio.Semaphore）提速 3~4 倍
3. 按频道支持 space（航天精筛）/ general（通用科技摘要）/ none（免 AI）
4. 新增 B站图文动态文案改写与多新闻航天日报汇总生成
"""
import asyncio
import json
import logging
import time
from typing import Any, Dict, List, Tuple

import httpx

import asn_config as config
import asn_token_tracker as token_tracker

logger = logging.getLogger(__name__)


def _clean_unicode(text: str) -> str:
    if not text:
        return text
    return "".join(ch for ch in str(text) if not (0xD800 <= ord(ch) <= 0xDFFF))


def _strip_markdown_code_block(text: str) -> str:
    text = (text or "").strip()
    if text.startswith("```"):
        nl = text.find("\n")
        if nl > 0:
            text = text[nl + 1:]
        if text.endswith("```"):
            text = text[:-3]
        text = text.strip()
    return text


_EXCLUDE_TITLE_KEYWORDS = [
    "apod", "astronomy picture of the day", "今日天文", "每日天文图片",
    "product review", "产品评测", "开箱", "unboxing",
    "crescent moon", "moon shine close", "meteor shower", "solar eclipse",
    "lunar eclipse", "comet visible", "planet alignment", "stargazing",
    "night sky guide", "what to see in the sky", "astronomy event",
    "skywatching", "skywatch", "observe the", "before dawn on",
    "tonight's sky", "this week in the sky", "monthly sky",
    "safely observe", "how to observe", "observing guide", "viewing guide",
    "smart telescope", "eclipses",
    "fighter jet", "air show", "airshow", "air race",
    "boeing 737", "boeing 777", "boeing 787", "airbus a320", "airbus a350",
    "airline", "commercial flight", "passenger jet",
    "f-16", "f-22", "f-35", "a-10", "su-27", "su-35", "rafale", "typhoon jet",
    "fighter aircraft", "combat aircraft", "drone", "uav", "helicopter",
    "on this day", "this day in space", "today in space history", "space history",
    "historical", "anniversary", "retrospective", "looking back",
    "in space history", "space milestones", "historic space", "remembering",
    "space history timeline", "past achievements", "throwback", "flashback",
    "today in aerospace", "historical moment", "anniversary celebration",
    "每日卫星", "当日卫星", "今日卫星",
    "game", "gaming", "simulator", "virtual", "fictional", "made up",
    "science fiction", "sci-fi", "movie", "film", "tv show", "entertainment",
    "sale", "discount", "promotion", "deal", "offer", "buy now", "shop now",
    "advertisement", "sponsored", "marketing", "campaign",
]


def _should_skip_by_title(title: str) -> bool:
    t = (title or "").lower()
    return any(kw in t for kw in _EXCLUDE_TITLE_KEYWORDS)


SYSTEM_PROMPT_SPACE = """你是航天新闻分析师。本频道仅收集航天(SPACE)工程与产业新闻，不收集民航/战斗机新闻，也不收集纯天文观测（月相/流星雨/日食等）、历史回顾（On this day）、游戏影视或广告评测。
处理新文章，完成：
1. 过滤：判定是否为有效航天新闻（a=true/false）
2. 标题翻译：将外文标题译为简洁准确的中文新闻标题，保留专有名词原文（如 SpaceX、Starship、Starlink、NASA 等）；中文标题则适当精炼
3. 摘要：生成 <=300 字中文简介，聚焦核心事实、时间、型号与意义
4. 标签：提取国家/地区(c)、机构/公司(o)、领域(d，如 运载火箭/卫星星座/载人航天/深空探测/商业航天/太空政策)
5. 去重：若与已有故事为同一事件则返回 s="故事ID_X"，否则 null

返回 JSON 对象：{"results": [{"i":编号,"a":true,"s":null,"tz":"中文标题","m":"简介","t":{"c":[],"o":[],"d":[]}}]}。a 为 false 只需 {"i":编号,"a":false}。只返回 JSON。"""

SYSTEM_PROMPT_GENERAL = """你是科技与综合资讯分析师。过滤纯广告、促销、水文后，对每篇有价值的新闻完成：
1. 过滤：a=true/false
2. 标题翻译：外文译为流畅中文标题，保留专有名词原文；中文直接精炼
3. 摘要：生成 <=260 字中文摘要，提炼核心信息
4. 标签：提取国家/地区(c)、机构/公司(o)、领域(d)
5. 去重：与已有故事同一事件则填 s="故事ID_X"，否则 null

返回 JSON 对象：{"results": [{"i":编号,"a":true,"s":null,"tz":"中文标题","m":"简介","t":{"c":[],"o":[],"d":[]}}]}。只返回 JSON。"""


def _build_user_prompt(new_articles: List[Dict], existing_stories: List[Dict]) -> str:
    parts = []
    if existing_stories:
        parts.append("## 已有故事(去重用):")
        for i, story in enumerate(existing_stories[:config.EXISTING_STORIES_LIMIT]):
            parts.append(f"  故事ID_{i}: {story.get('title_zh') or story.get('title', '')}")
        parts.append("")

    parts.append("## 新文章:")
    preview_len = config.CONTENT_PREVIEW
    for i, art in enumerate(new_articles):
        content = (art.get("content", "") or "")[:preview_len]
        parts.append(
            f"  [{i}] {art.get('title', '')}\n"
            f"    内容:{content}\n"
            f"    来源:{art.get('source', '')} 时间:{art.get('published_at', '')}"
        )

    parts.append('\n请返回 JSON：{"results": [...]}。')
    return "\n".join(parts)


def _try_recover_json(text: str):
    start = text.find("[")
    if start < 0:
        return None
    results = []
    depth = 0
    obj_start = -1
    for i in range(start + 1, len(text)):
        ch = text[i]
        if ch == "{":
            if depth == 0:
                obj_start = i
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0 and obj_start >= 0:
                try:
                    results.append(json.loads(text[obj_start:i + 1]))
                except json.JSONDecodeError:
                    pass
                obj_start = -1
    return results if results else None


def _chat_endpoint(base_url: str) -> str:
    b = (base_url or config.DEEPSEEK_BASE_URL).rstrip("/")
    if b.endswith("/chat/completions"):
        return b
    if b.endswith("/v1"):
        return f"{b}/chat/completions"
    return f"{b}/chat/completions"


async def _call_llm(messages: List[Dict[str, str]], temperature: float = 0.3, max_tokens: int = 8192, json_mode: bool = False) -> Tuple[str, Dict[str, int]]:
    ai_cfg = config.get_ai_config()
    api_key = config.get_api_key()
    if not api_key:
        raise RuntimeError("未配置 AI API 密钥")

    payload: Dict[str, Any] = {
        "model": ai_cfg.get("model") or config.DEEPSEEK_MODEL,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
    }
    if json_mode:
        payload["response_format"] = {"type": "json_object"}

    kwargs = config.get_httpx_kwargs(timeout=120.0)
    kwargs["headers"] = {
        **kwargs.get("headers", {}),
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }

    async with httpx.AsyncClient(**kwargs) as client:
        resp = await client.post(_chat_endpoint(ai_cfg.get("base_url", "")), json=payload)
        resp.raise_for_status()
        data = resp.json()

    usage = data.get("usage") or {}
    content = data["choices"][0]["message"]["content"]
    return content, {
        "input_tokens": int(usage.get("prompt_tokens", 0)),
        "output_tokens": int(usage.get("completion_tokens", 0)),
    }


async def process_articles(
    new_articles: List[Dict],
    existing_stories: List[Dict],
    filter_mode: str = "space",
    custom_prompt: str = "",
) -> Tuple[List[Dict], List[Dict], Dict]:
    if not new_articles:
        return [], [], {"input_tokens": 0, "output_tokens": 0}

    # Mode 'none': bypass AI completely
    if filter_mode == "none":
        out = []
        ts = int(time.time())
        for idx, a in enumerate(new_articles):
            out.append({
                **a,
                "title_zh": a.get("title", ""),
                "summary": (a.get("content", "") or "")[:config.SUMMARY_MAX_LENGTH],
                "tags": {"countries": [], "organizations": [], "domains": []},
                "source_name": a.get("source", ""),
                "_new_story": True,
                "_story_id": f"story_{ts}_{idx}",
            })
        return out, [], {"input_tokens": 0, "output_tokens": 0}

    if filter_mode == "space":
        articles = [a for a in new_articles if not _should_skip_by_title(a.get("title", ""))]
        sys_prompt = custom_prompt.strip() or SYSTEM_PROMPT_SPACE
    else:
        articles = list(new_articles)
        sys_prompt = custom_prompt.strip() or SYSTEM_PROMPT_GENERAL

    if not articles:
        return [], [], {"input_tokens": 0, "output_tokens": 0}

    from asn_scheduler import get_cancel_event

    ai_cfg = config.get_ai_config()
    concurrency = max(1, min(8, int(ai_cfg.get("concurrency") or 4)))
    sem = asyncio.Semaphore(concurrency)

    batches = [articles[i:i + config.BATCH_SIZE] for i in range(0, len(articles), config.BATCH_SIZE)]
    base_ts = int(time.time())

    async def _run_batch(batch_idx: int, batch: List[Dict]):
        if get_cancel_event().is_set():
            return [], {"input_tokens": 0, "output_tokens": 0}

        async with sem:
            if get_cancel_event().is_set():
                return [], {"input_tokens": 0, "output_tokens": 0}
            user_prompt = _build_user_prompt(batch, existing_stories)
            try:
                raw_text, usage = await _call_llm(
                    [
                        {"role": "system", "content": sys_prompt},
                        {"role": "user", "content": user_prompt},
                    ],
                    temperature=0.25,
                    max_tokens=8192,
                    json_mode=True,
                )
                content = _strip_markdown_code_block(raw_text)
                try:
                    ai_results = json.loads(content)
                except json.JSONDecodeError:
                    ai_results = _try_recover_json(content)

                if ai_results is None:
                    logger.error(f"Batch {batch_idx}: failed to parse AI JSON")
                    return [], usage

                if isinstance(ai_results, dict):
                    ai_results = ai_results.get("results", ai_results.get("data", [ai_results]))

                batch_out = []
                for local_seq, result in enumerate(ai_results):
                    if not isinstance(result, dict):
                        continue
                    idx = result.get("i", result.get("article_index", -1))
                    if not isinstance(idx, int) or idx < 0 or idx >= len(batch):
                        continue
                    is_ok = result.get("a", result.get("is_aerospace", False))
                    if not is_ok:
                        continue

                    article = batch[idx]
                    matched_story_id = result.get("s", result.get("story_id"))
                    tags = result.get("t", result.get("tags", {})) or {}
                    summary = _clean_unicode(result.get("m", result.get("summary", "")))
                    title_zh = _clean_unicode(result.get("tz", result.get("title_zh", "")))

                    raw_c = tags.get("c", tags.get("countries", [])) or []
                    raw_o = tags.get("o", tags.get("organizations", [])) or []
                    raw_d = tags.get("d", tags.get("domains", [])) or []

                    processed = {
                        **article,
                        "title_zh": title_zh or article.get("title", ""),
                        "summary": summary[:config.SUMMARY_MAX_LENGTH],
                        "tags": {
                            "countries": [_clean_unicode(t) for t in raw_c if _clean_unicode(t)],
                            "organizations": [_clean_unicode(t) for t in raw_o if _clean_unicode(t)],
                            "domains": [_clean_unicode(t) for t in raw_d if _clean_unicode(t)],
                        },
                        "source_name": article.get("source", ""),
                    }

                    matched_str = str(matched_story_id) if matched_story_id is not None else ""
                    if matched_str.startswith("故事ID_"):
                        try:
                            processed["_match_story_index"] = int(matched_str.replace("故事ID_", ""))
                        except ValueError:
                            processed["_match_story_index"] = None
                    else:
                        processed["_new_story"] = True
                        processed["_story_id"] = f"story_{base_ts}_{batch_idx}_{local_seq}"

                    batch_out.append(processed)
                return batch_out, usage
            except Exception as e:
                logger.error(f"AI batch {batch_idx} error: {e}")
                return [], {"input_tokens": 0, "output_tokens": 0}

    batch_results = await asyncio.gather(*[_run_batch(i, b) for i, b in enumerate(batches)])

    results: List[Dict] = []
    total_in = 0
    total_out = 0
    for items, u in batch_results:
        results.extend(items)
        total_in += u["input_tokens"]
        total_out += u["output_tokens"]

    logger.info(f"AI ({filter_mode}, x{concurrency}): {len(results)}/{len(new_articles)} passed, {total_in}in/{total_out}out")
    return results, [], {"input_tokens": total_in, "output_tokens": total_out}


_TRANSLATE_SYSTEM_PROMPT = """你是标题翻译员。将以下英文新闻标题翻译为简洁准确的中文，保留专有名词原文（SpaceX、Starlink、NASA等）。
只返回 JSON：{"results": [{"i":编号,"tz":"中文标题"}]}。"""


async def translate_missing_titles(stories: list) -> tuple:
    missing = []
    for i, story in enumerate(stories):
        if not story.get("title_zh"):
            title = story.get("title", "")
            if title and any(c.isascii() and c.isalpha() for c in title):
                missing.append((i, title))
    if not missing:
        return stories, {"input_tokens": 0, "output_tokens": 0}

    total_in, total_out = 0, 0
    batch_size = 30
    for start in range(0, len(missing), batch_size):
        batch = missing[start:start + batch_size]
        titles_text = "\n".join(f"[{j}] {t}" for j, (_, t) in enumerate(batch))
        try:
            raw, usage = await _call_llm(
                [
                    {"role": "system", "content": _TRANSLATE_SYSTEM_PROMPT},
                    {"role": "user", "content": titles_text},
                ],
                temperature=0.2,
                max_tokens=4096,
                json_mode=True,
            )
            total_in += usage["input_tokens"]
            total_out += usage["output_tokens"]
            parsed = json.loads(_strip_markdown_code_block(raw))
            if isinstance(parsed, dict):
                parsed = parsed.get("results", parsed.get("data", []))
            for item in parsed:
                idx = item.get("i", -1)
                tz = _clean_unicode(item.get("tz", ""))
                if 0 <= idx < len(batch) and tz:
                    stories[batch[idx][0]]["title_zh"] = tz
        except Exception as e:
            logger.error(f"Translate batch error: {e}")

    return stories, {"input_tokens": total_in, "output_tokens": total_out}


# ============================================================
# B站图文动态 / 航天日报 AI 改写引擎
# ============================================================
_SOCIAL_PROMPTS = {
    "breaking": """你是哔哩哔哩（B站）人气航天科技区 UP 主的文案编辑。
请根据提供的新闻素材，撰写一条适合发布在【B站图文动态】的中文航天快讯：
- 开头用【方括号】或简短吸睛标题点明核心事件（不超过 25 字）
- 正文 150~350 字，分段清晰，用简洁的符号（如 🔹 / 🚀）列 2~4 个核心亮点，数据/型号/机构准确，保留 SpaceX、Starship、NASA 等专有名词
- 结尾自然加一句互动提问（引导评论区讨论），并附 3~5 个 B站话题标签（格式：#航天# #商业航天# ...）
- 最后一行简短注明信息来源（如：来源：SpaceNews）
- 不要使用 Markdown 的 ** 加粗或 ### 标题符号（B站动态不渲染 Markdown），直接输出纯文本！""",

    "explainer": """你是哔哩哔哩（B站）硬核航天科普 UP 主。
请把新闻素材改写成一条有深度的【B站图文动态】科普帖：
- 开头抛出核心看点或反直觉事实
- 正文 250~500 字，先讲发生了什么，再通俗解释背后的技术原理或行业意义
- 语气克制专业又带点亲和力，适合配多张任务图阅读
- 结尾附互动问题 + 3~5 个 #话题# 标签 + 信息来源
- 禁止 Markdown 语法符号（不要 ** 或 ##），输出纯文本。""",

    "daily_digest": """你是哔哩哔哩（B站）航天资讯号主理人。
请将提供的多条新闻整理为一篇结构紧凑的【今日全球航天速递】B站图文动态：
- 开头标题：【航天日报 | MM月DD日全球航天速递】
- 用 1️⃣ 2️⃣ 3️⃣ ... 按重要度逐条浓缩（每条 50~90 字，标题+关键信息）
- 整体控制在 350~750 字以内，节奏紧凑适合手机一屏速览
- 结尾加一句互动 + 3~5 个 #话题# 标签
- 禁止 Markdown 符号（不要 ** 或 ##），输出纯文本。""",

    "notam_alert": """你是哔哩哔哩（B站）火箭发射与航警追踪 UP 主。
请根据提供的发射任务/航警落区信息，撰写一条【发射预告 / 航警速报】B站图文动态：
- 开头：【发射预告】或【航警速报】点明火箭型号/发射场/预计窗口
- 简明列出：预计时间、发射场、落区/航警特点、任务看点（提醒配合下方航警落区地图查看）
- 结尾加互动 + #火箭发射# #航警# #航天# 等标签
- 禁止 Markdown 符号，输出纯文本。""",
}


async def generate_social_post(
    stories: List[Dict[str, Any]],
    style: str = "breaking",
    custom_instruction: str = "",
    notam_context: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    sys_prompt = _SOCIAL_PROMPTS.get(style, _SOCIAL_PROMPTS["breaking"])
    if custom_instruction.strip():
        sys_prompt += f"\n\n用户额外要求：{custom_instruction.strip()}"

    blocks = []
    for idx, s in enumerate(stories, 1):
        srcs = ", ".join(x.get("source", "") for x in (s.get("sources") or [])[:4])
        tags = s.get("tags") or {}
        tag_str = " / ".join((tags.get("countries") or []) + (tags.get("organizations") or []) + (tags.get("domains") or []))
        blocks.append(
            f"素材 {idx}：\n"
            f"- 中文标题：{s.get('title_zh') or s.get('title', '')}\n"
            f"- 英文原标题：{s.get('title', '')}\n"
            f"- 摘要：{s.get('summary') or s.get('content_raw', '')}\n"
            f"- 标签：{tag_str}\n"
            f"- 来源：{srcs} | 时间：{s.get('published_at', '')}"
        )

    if notam_context:
        blocks.append(
            f"附带航警/落区信息：\n"
            f"- 编号/标题：{notam_context.get('title', '')} ({notam_context.get('code', '')})\n"
            f"- 有效窗口：{notam_context.get('valid_from', '')} ~ {notam_context.get('valid_to', '')}\n"
            f"- 邻近发射场：{notam_context.get('nearest_site', '')}\n"
            f"- 原始摘要：{(notam_context.get('raw_text') or '')[:300]}"
        )

    user_msg = "\n\n".join(blocks) if blocks else "请生成一条今日航天动态模板。"
    text, usage = await _call_llm(
        [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": user_msg},
        ],
        temperature=0.55,
        max_tokens=1500,
        json_mode=False,
    )

    if usage["input_tokens"] or usage["output_tokens"]:
        token_tracker.record_usage(
            usage["input_tokens"],
            usage["output_tokens"],
            duration_seconds=0,
            story_count=len(stories),
            operation_type="social_rewrite",
        )

    return {
        "content": _clean_unicode(text).strip(),
        "usage": usage,
    }
