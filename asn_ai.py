"""
AutoSpaceNews (ASN) 2.5 - 极致省 Token 并发 AI 与社交改写引擎
核心省 Token 优化（同等筛选与摘要质量下，预计节省 70%~85% Token）：
1. 通用媒体本地航天词典硬快筛（BBC/NYT/Guardian/DefenseScoop/LiveScience 等无关文章 0 Token 丢弃）
2. 中文原生航天源本地规则直通（可选 zh_direct_pass=True，0 Token 自动打国家/机构/领域标签）
3. 固定前缀 + 25篇大批量 + 150字预览 → 命中 DeepSeek KV 前缀缓存（输入 1 折）
4. 紧凑数组输出（完全省略不相关文章，不再输出 a:false，90~130字精炼摘要 → 输出 Token 直降 60%+）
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


_EXCLUDE_TITLE_KEYWORDS = (
    "apod", "astronomy picture of the day", "今日天文", "每日天文图片",
    "product review", "产品评测", "开箱", "unboxing",
    "crescent moon", "moon shine close", "meteor shower", "solar eclipse",
    "lunar eclipse", "comet visible", "planet alignment", "stargazing",
    "night sky guide", "what to see in the sky", "skywatching", "skywatch",
    "before dawn on", "tonight's sky", "this week in the sky", "monthly sky",
    "how to observe", "observing guide", "viewing guide", "smart telescope",
    "fighter jet", "air show", "airshow", "air race",
    "boeing 737", "boeing 777", "boeing 787", "airbus a320", "airbus a350",
    "airline", "commercial flight", "passenger jet",
    "f-16", "f-22", "f-35", "a-10", "su-27", "su-35", "rafale", "typhoon jet",
    "drone", "uav", "helicopter",
    "on this day", "this day in space", "today in space history", "space history",
    "anniversary", "retrospective", "throwback", "flashback", "每日卫星", "当日卫星",
    "video game", "gaming", "movie", "film", "tv show", "sci-fi",
    "sale", "discount", "promotion", "deal", "buy now", "sponsored",
)

# 通用媒体必须命中至少一个航天工程关键词才送 AI（零 Token 拦掉 65%+ 噪音）
_GENERAL_MEDIA_CATEGORIES = {"综合媒体", "前沿技术", "国防太空", "深空科学", "中文科技"}
_MUST_SPACE_KEYWORDS = (
    "space", "rocket", "launch", "orbit", "satellite", "starlink", "starship", "falcon",
    "spacex", "nasa", "esa", "jaxa", "isro", "roscosmos", "cnsa", "casc", "blue origin",
    "rocket lab", "ula", "arianespace", "relativity", "firefly", "boeing starliner",
    "artemis", "apollo", "lunar", "moon", "mars", "jupiter", "europa", "asteroid",
    "astronaut", "cosmonaut", "taikonaut", "iss", "tiangong", "space station", "capsule",
    "booster", "payload", "spacecraft", "spaceflight", "constellation", "reentry",
    "probe", "lander", "rover", "voyager", "webb", "jwst", "hubble", "space force",
    "fcc", "faa", "lunarlink", "lunalink", "月链", "starmind", "orbital data center", "direct-to-cell",
    "航天", "火箭", "发射", "卫星", "轨道", "空间站", "星舰", "星链", "猎鹰", "长征",
    "天宫", "神舟", "天舟", "嫦娥", "天问", "探月", "探火", "载人", "深空", "商业航天",
    "蓝箭", "朱雀", "星际荣耀", "力箭", "天兵", "星河动力", "快舟", "捷龙", "千帆星座",
    "可回收", "文昌", "酒泉", "西昌", "太原", "宇航员", "航天员", "太空",
)


def _should_skip_by_title(title: str) -> bool:
    t = (title or "").lower()
    return any(kw in t for kw in _EXCLUDE_TITLE_KEYWORDS)


def _passes_general_media_gate(article: Dict) -> bool:
    cat = article.get("category", "")
    if cat not in _GENERAL_MEDIA_CATEGORIES:
        return True
    blob = f"{article.get('title', '')} {article.get('content', '')}".lower()
    return any(kw in blob for kw in _MUST_SPACE_KEYWORDS)


def _rule_tag_zh_article(article: Dict) -> Dict[str, List[str]]:
    text = f"{article.get('title', '')} {article.get('content', '')}"
    low = text.lower()
    countries, orgs, domains = [], [], []

    c_rules = [
        ("中国", ("中国", "长征", "神舟", "天宫", "嫦娥", "天问", "文昌", "酒泉", "西昌", "太原", "蓝箭", "朱雀", "力箭", "千帆", "星河动力", "快舟", "china", "casc", "cnsa", "long march", "tiangong", "shenzhou")),
        ("美国", ("spacex", "nasa", "星舰", "星链", "猎鹰", "蓝色起源", "美国", "波音", "rocket lab", "阿尔忒弥斯", "blue origin", "ula", "boeing", "space force", "artemis", "starship", "falcon", "starlink")),
        ("欧洲", ("欧空局", "esa", "欧洲", "阿丽亚娜", "ariane", "arianespace", "europe")),
        ("俄罗斯", ("俄罗斯", "联盟号", "拜科努尔", "roscosmos", "soyuz", "russia")),
        ("日本", ("日本", "jaxa", "h3", "japan")),
        ("印度", ("印度", "isro", "india", "gaganyaan")),
    ]
    for cname, kws in c_rules:
        if any(k in low for k in kws):
            countries.append(cname)

    o_rules = [
        ("SpaceX", ("spacex", "星舰", "星链", "猎鹰", "starship", "falcon", "starlink")),
        ("NASA", ("nasa", "artemis")),
        ("中国航天", ("中国航天", "航天科技", "载人航天", "长征", "天宫", "神舟", "嫦娥", "casc", "cnsa")),
        ("蓝箭航天", ("蓝箭", "朱雀", "landspace")),
        ("中科宇航", ("中科宇航", "力箭", "cas space")),
        ("星河动力", ("星河动力", "谷神星", "智神星", "galactic energy")),
        ("天兵科技", ("天兵", "天龙", "space pioneer")),
        ("Rocket Lab", ("rocket lab", "火箭实验室", "electron", "neutron")),
        ("Blue Origin", ("blue origin", "蓝色起源", "new glenn")),
        ("ULA", ("united launch alliance", "vulcan")),
        ("美国太空军", ("space force", "太空军", "ussf")),
        ("ESA", ("esa", "欧空局")),
        ("JAXA", ("jaxa",)),
        ("ISRO", ("isro",)),
    ]
    for oname, kws in o_rules:
        if any(k in low for k in kws):
            orgs.append(oname)

    d_rules = [
        ("运载火箭", ("火箭", "发射", "长征", "星舰", "猎鹰", "朱雀", "力箭", "可回收", "rocket", "launch", "booster", "liftoff", "starship", "falcon")),
        ("卫星星座", ("卫星", "星链", "千帆", "低轨", "星座", "通信", "satellite", "constellation", "starlink", "leo", "orbit")),
        ("载人航天", ("空间站", "神舟", "天宫", "天舟", "航天员", "宇航员", "载人", "iss", "space station", "astronaut", "crew", "dragon")),
        ("深空探测", ("月球", "火星", "嫦娥", "天问", "深空", "小行星", "木星", "探月", "moon", "lunar", "mars", "asteroid", "deep space", "artemis", "webb")),
        ("商业航天", ("商业航天", "民营", "融资", "蓝箭", "星际荣耀", "星河动力", "commercial space", "funding", "contract")),
    ]
    for dname, kws in d_rules:
        if any(k in low for k in kws):
            domains.append(dname)

    return {
        "countries": countries[:2] or (["中国"] if article.get("lang") == "zh" else []),
        "organizations": orgs[:3],
        "domains": domains[:2] or ["商业航天"],
    }


# 固定 System Prompt（极致紧凑，最大化 DeepSeek KV Prefix Cache 命中率）
SYSTEM_PROMPT_SPACE_COMPACT = """你是航天新闻提炼员。仅保留真实航天工程/发射/商业航天/卫星/深空/太空政策新闻；排除纯天文观测(月相/流星雨/日食)、民航战机、历史回顾、影视游戏广告。
对保留文章：1)译简洁中文标题(留SpaceX/Starlink/NASA等原名)；2)写90~130字精炼中文摘要；3)标国家c/机构o/领域d(每类<=2词)；4)与已有故事同事件则填s="ID_x"，否则""。
【重要省流规则】完全忽略不相关文章，不要输出它们！只返回JSON：
{"r":[[编号,"中文标题","摘要",["国"],["机"],["域"],"ID或空"]]}"""

SYSTEM_PROMPT_GENERAL_COMPACT = """你是科技资讯提炼员。过滤广告水文，对有价值文章：1)译中文标题；2)写80~120字中文摘要；3)标国家c/机构o/领域d(<=2词)；4)同事件填s="ID_x"，否则""。
忽略无关项，只返回JSON：{"r":[[编号,"中文标题","摘要",["国"],["机"],["域"],"ID或空"]]}"""


def _build_compact_prefix(existing_stories: List[Dict]) -> str:
    if not existing_stories:
        return ""
    lines = ["已有故事:"]
    for i, s in enumerate(existing_stories[:config.EXISTING_STORIES_LIMIT]):
        lines.append(f"ID_{i}:{(s.get('title_zh') or s.get('title', ''))[:42]}")
    return "\n".join(lines) + "\n\n"


def _build_batch_prompt(prefix: str, batch: List[Dict], preview_len: int) -> str:
    lines = ["新文章:"]
    for i, art in enumerate(batch):
        c = (art.get("content", "") or "").replace("\n", " ")[:preview_len]
        lines.append(f"[{i}]{art.get('title', '')}|{c}|{art.get('source', '')}")
    return prefix + "\n".join(lines)


def _chat_endpoint(base_url: str) -> str:
    b = (base_url or config.DEEPSEEK_BASE_URL).rstrip("/")
    if b.endswith("/chat/completions"):
        return b
    if b.endswith("/v1"):
        return f"{b}/chat/completions"
    return f"{b}/chat/completions"


async def _call_llm(
    messages: List[Dict[str, str]],
    temperature: float = 0.2,
    max_tokens: int = 4096,
    json_mode: bool = False,
    disable_thinking: bool = True,
) -> Tuple[str, Dict[str, int]]:
    ai_cfg = config.get_ai_config()
    api_key = config.get_api_key()
    if not api_key:
        raise RuntimeError("未配置 AI API 密钥")

    model_name = ai_cfg.get("model") or config.DEEPSEEK_MODEL
    base_url = ai_cfg.get("base_url", "") or config.DEEPSEEK_BASE_URL
    payload: Dict[str, Any] = {
        "model": model_name,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
    }
    if json_mode:
        payload["response_format"] = {"type": "json_object"}
    # DeepSeek v4/flash models default to chain-of-thought reasoning which wastes 80%+ output tokens
    # and can exhaust max_tokens leaving content="". Explicitly disable thinking for fast structured tasks.
    sent_thinking = False
    if disable_thinking and "deepseek" in base_url.lower() and "reasoner" not in model_name.lower():
        payload["thinking"] = {"type": "disabled"}
        sent_thinking = True

    kwargs = config.get_httpx_kwargs(timeout=120.0)
    kwargs["headers"] = {
        **kwargs.get("headers", {}),
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }

    endpoint = _chat_endpoint(base_url)
    async with httpx.AsyncClient(**kwargs) as client:
        resp = await client.post(endpoint, json=payload)
        if resp.status_code == 400 and sent_thinking:
            payload.pop("thinking", None)
            resp = await client.post(endpoint, json=payload)
        resp.raise_for_status()
        data = resp.json()

    usage = data.get("usage") or {}
    content = data["choices"][0]["message"].get("content") or ""
    return content, {
        "input_tokens": int(usage.get("prompt_tokens", 0)),
        "output_tokens": int(usage.get("completion_tokens", 0)),
        "cache_hit_tokens": int(usage.get("prompt_cache_hit_tokens", 0)),
    }


def _needs_zh_translation(title: str, summary: str = "") -> bool:
    t = (title or "").strip()
    s = (summary or "").strip()
    t_cjk = sum(1 for ch in t if "\u4e00" <= ch <= "\u9fff")
    t_ascii = sum(1 for ch in t if ch.isascii() and ch.isalpha())
    if t and t_cjk < 3 and t_ascii >= 6:
        return True
    s_cjk = sum(1 for ch in s if "\u4e00" <= ch <= "\u9fff")
    s_ascii = sum(1 for ch in s if ch.isascii() and ch.isalpha())
    if s and s_cjk < 3 and s_ascii >= 25:
        return True
    return False


_LOW_LIMIT_TR_SYS = (
    "你是航天快讯极速译员。将英文航天新闻批量译为简洁中文标题（保留SpaceX/Starship/Starlink/NASA/ESA/FCC/FAA等专名）"
    '和80~110字中文概略。只返回严格JSON（双引号请转义）：{"r":[[编号,"中文标题","中文概略"]]}'
)


async def _translate_en_items_concurrent(
    items: List[Dict[str, Any]],
    indices: List[int],
    concurrency: int = 4,
    batch_sz: int = 12,
    check_cancel: bool = True,
) -> Dict[str, int]:
    """并发批量 EN->ZH 翻译，关闭思维链，遇到异常/截断自动二分重试（12->6->3->1），杜绝整批漏译。"""
    total_usage = {"input_tokens": 0, "output_tokens": 0, "cache_hit_tokens": 0}
    if not indices:
        return total_usage

    cancel_ev = None
    if check_cancel:
        try:
            from asn_scheduler import get_cancel_event
            cancel_ev = get_cancel_event()
        except Exception:
            cancel_ev = None

    sem = asyncio.Semaphore(max(1, min(6, concurrency)))

    async def _run_sub(sub_idxs: List[int]) -> Dict[str, int]:
        u_acc = {"input_tokens": 0, "output_tokens": 0, "cache_hit_tokens": 0}
        if not sub_idxs or (cancel_ev and cancel_ev.is_set()):
            return u_acc
        lines = []
        for j, oi in enumerate(sub_idxs):
            it = items[oi]
            title_src = (it.get("title") or it.get("title_zh") or "")[:140].replace("\n", " ")
            snippet = (it.get("content") or it.get("content_raw") or it.get("summary") or "")[:240].replace("\n", " ")
            lines.append(f"[{j}] {title_src} || {snippet}")
        try:
            async with sem:
                if cancel_ev and cancel_ev.is_set():
                    return u_acc
                raw_tr, u_tr = await _call_llm(
                    [
                        {"role": "system", "content": _LOW_LIMIT_TR_SYS},
                        {"role": "user", "content": "\n".join(lines)},
                    ],
                    temperature=0.2,
                    max_tokens=3200,
                    json_mode=True,
                    disable_thinking=True,
                )
            for k in u_acc:
                u_acc[k] += int(u_tr.get(k, 0))
            cleaned = _strip_markdown_code_block(raw_tr)
            if cleaned and not cleaned.startswith("{"):
                si, ei = cleaned.find("{"), cleaned.rfind("}")
                if si >= 0 and ei > si:
                    cleaned = cleaned[si:ei + 1]
            parsed_tr = json.loads(cleaned)
            rows_tr = parsed_tr.get("r", parsed_tr.get("results", [])) if isinstance(parsed_tr, dict) else parsed_tr
            if not isinstance(rows_tr, list) or not rows_tr:
                raise ValueError("empty translation list")
            applied = 0
            for row in rows_tr:
                if isinstance(row, list) and len(row) >= 2:
                    try:
                        j = int(row[0])
                    except Exception:
                        continue
                    if 0 <= j < len(sub_idxs):
                        target = items[sub_idxs[j]]
                        tz = _clean_unicode(str(row[1])).strip()
                        if tz:
                            target["title_zh"] = tz
                            applied += 1
                        if len(row) >= 3:
                            sm = _clean_unicode(str(row[2])).strip()
                            if sm:
                                target["summary"] = sm[:config.SUMMARY_MAX_LENGTH]
            if applied == 0:
                raise ValueError("zero items applied")
            return u_acc
        except Exception as e:
            if len(sub_idxs) > 1 and not (cancel_ev and cancel_ev.is_set()):
                mid = len(sub_idxs) // 2
                logger.warning(f"EN->ZH batch ({len(sub_idxs)} items) failed ({e}), splitting and retrying...")
                u1 = await _run_sub(sub_idxs[:mid])
                u2 = await _run_sub(sub_idxs[mid:])
                for k in u_acc:
                    u_acc[k] += u1[k] + u2[k]
                return u_acc
            logger.warning(f"EN->ZH single item failed, kept raw: {e}")
            return u_acc

    batches = [indices[i : i + batch_sz] for i in range(0, len(indices), batch_sz)]
    results = await asyncio.gather(*[_run_sub(b) for b in batches])
    for u in results:
        for k in total_usage:
            total_usage[k] += u[k]
    return total_usage


async def process_articles(
    new_articles: List[Dict],
    existing_stories: List[Dict],
    filter_mode: str = "space",
    custom_prompt: str = "",
) -> Tuple[List[Dict], List[Dict], Dict]:
    if not new_articles:
        return [], [], {"input_tokens": 0, "output_tokens": 0, "cache_hit_tokens": 0}

    ai_cfg = config.get_ai_config()
    token_saver = bool(ai_cfg.get("token_saver", True))
    zh_direct = bool(ai_cfg.get("zh_direct_pass", True))
    budget_state = token_tracker.check_and_enforce_daily_budget()
    low_limit_mode = (budget_state.get("effective_mode", "low_limit") == "low_limit") or (not config.has_api_key())
    base_ts = int(time.time())

    # 1. Bypass AI completely if channel mode is 'none'
    if filter_mode == "none":
        out = []
        for idx, a in enumerate(new_articles):
            out.append({
                **a,
                "title_zh": a.get("title", ""),
                "summary": (a.get("content", "") or "")[:config.SUMMARY_MAX_LENGTH],
                "tags": {"countries": [], "organizations": [], "domains": []},
                "source_name": a.get("source", ""),
                "_new_story": True,
                "_story_id": f"story_{base_ts}_{idx}",
            })
        return out, [], {"input_tokens": 0, "output_tokens": 0, "cache_hit_tokens": 0}

    # 1b. Low-limit budget mode: 0-token local gate & ZH pass + ultra-compact EN->ZH title & brief summary translation
    if low_limit_mode:
        out = []
        skipped_low = 0
        en_indices: List[int] = []
        for idx, a in enumerate(new_articles):
            title = a.get("title", "")
            if filter_mode == "space":
                if _should_skip_by_title(title):
                    skipped_low += 1
                    continue
                if token_saver and not _passes_general_media_gate(a):
                    skipped_low += 1
                    continue
            item = {
                **a,
                "title_zh": title,
                "summary": (a.get("content", "") or title)[:config.SUMMARY_MAX_LENGTH],
                "tags": _rule_tag_zh_article(a),
                "source_name": a.get("source", ""),
                "_new_story": True,
                "_story_id": f"story_{base_ts}_{idx}",
            }
            out.append(item)
            # Detect foreign non-Chinese articles needing lightweight Chinese translation
            if a.get("lang") != "zh" and _needs_zh_translation(title, item["summary"]):
                en_indices.append(len(out) - 1)

        total_in = total_out = total_cache = 0
        limit_cny = float(budget_state.get("daily_cost_limit_cny") or 0.0)
        today_cny = float(budget_state.get("today_cost_cny") or 0.0)
        can_translate = config.has_api_key() and (limit_cny <= 0 or today_cny < limit_cny)
        if en_indices and can_translate:
            tr_usage = await _translate_en_items_concurrent(
                out,
                en_indices,
                concurrency=int(ai_cfg.get("concurrency") or 4),
                batch_sz=12,
                check_cancel=True,
            )
            total_in = tr_usage["input_tokens"]
            total_out = tr_usage["output_tokens"]
            total_cache = tr_usage["cache_hit_tokens"]

        logger.info(
            f"Low-limit ingest ({filter_mode}): {len(out)} kept ({len(en_indices)} EN translated), "
            f"{skipped_low} skipped, {total_in}in/{total_out}out"
        )
        return out, [], {
            "input_tokens": total_in,
            "output_tokens": total_out,
            "cache_hit_tokens": total_cache,
        }

    # 2. Local zero-token filtering & optional Chinese direct pass
    direct_results: List[Dict] = []
    ai_candidates: List[Dict] = []
    skipped_local = 0

    for idx, a in enumerate(new_articles):
        title = a.get("title", "")
        if filter_mode == "space":
            if _should_skip_by_title(title):
                skipped_local += 1
                continue
            if token_saver and not _passes_general_media_gate(a):
                skipped_local += 1
                continue
            if token_saver and zh_direct and a.get("lang") == "zh":
                # Chinese native aerospace article -> 0-token rule tagger
                direct_results.append({
                    **a,
                    "title_zh": title,
                    "summary": (a.get("content", "") or title)[:config.SUMMARY_MAX_LENGTH],
                    "tags": _rule_tag_zh_article(a),
                    "source_name": a.get("source", ""),
                    "_new_story": True,
                    "_story_id": f"story_{base_ts}_zh_{idx}",
                })
                continue
        ai_candidates.append(a)

    if skipped_local:
        logger.info(f"Token-saver local gate skipped {skipped_local} irrelevant articles (0 tokens)")
    if direct_results:
        logger.info(f"Token-saver ZH direct-pass handled {len(direct_results)} Chinese articles (0 tokens)")

    if not ai_candidates:
        return direct_results, [], {"input_tokens": 0, "output_tokens": 0, "cache_hit_tokens": 0}

    from asn_scheduler import get_cancel_event

    sys_prompt = custom_prompt.strip() or (
        SYSTEM_PROMPT_SPACE_COMPACT if filter_mode == "space" else SYSTEM_PROMPT_GENERAL_COMPACT
    )
    batch_size = 25 if token_saver else 15
    preview_len = 140 if token_saver else 240
    concurrency = max(1, min(8, int(ai_cfg.get("concurrency") or 4)))
    sem = asyncio.Semaphore(concurrency)

    # Shared fixed prefix across batches maximizes DeepSeek KV cache hits!
    shared_prefix = _build_compact_prefix(existing_stories)
    batches = [ai_candidates[i:i + batch_size] for i in range(0, len(ai_candidates), batch_size)]

    async def _run_batch(batch_idx: int, batch: List[Dict]):
        if get_cancel_event().is_set():
            return [], {"input_tokens": 0, "output_tokens": 0, "cache_hit_tokens": 0}
        async with sem:
            if get_cancel_event().is_set():
                return [], {"input_tokens": 0, "output_tokens": 0, "cache_hit_tokens": 0}
            user_prompt = _build_batch_prompt(shared_prefix, batch, preview_len)
            try:
                raw_text, usage = await _call_llm(
                    [
                        {"role": "system", "content": sys_prompt},
                        {"role": "user", "content": user_prompt},
                    ],
                    temperature=0.2,
                    max_tokens=4096,
                    json_mode=True,
                )
                parsed = json.loads(_strip_markdown_code_block(raw_text))
                rows = parsed.get("r", parsed.get("results", [])) if isinstance(parsed, dict) else parsed
                if not isinstance(rows, list):
                    return [], usage

                batch_out = []
                for local_seq, row in enumerate(rows):
                    # Support compact array [i, tz, m, c, o, d, s] AND fallback dict
                    if isinstance(row, list) and len(row) >= 3:
                        idx = row[0]
                        tz = _clean_unicode(row[1])
                        summary = _clean_unicode(row[2])
                        raw_c = row[3] if len(row) > 3 and isinstance(row[3], list) else []
                        raw_o = row[4] if len(row) > 4 and isinstance(row[4], list) else []
                        raw_d = row[5] if len(row) > 5 and isinstance(row[5], list) else []
                        matched_str = str(row[6] or "") if len(row) > 6 else ""
                    elif isinstance(row, dict):
                        if row.get("a") is False:
                            continue
                        idx = row.get("i", -1)
                        tz = _clean_unicode(row.get("tz", ""))
                        summary = _clean_unicode(row.get("m", ""))
                        tags = row.get("t") or {}
                        raw_c = tags.get("c", [])
                        raw_o = tags.get("o", [])
                        raw_d = tags.get("d", [])
                        matched_str = str(row.get("s") or "")
                    else:
                        continue

                    if not isinstance(idx, int) or idx < 0 or idx >= len(batch):
                        continue

                    article = batch[idx]
                    processed = {
                        **article,
                        "title_zh": tz or article.get("title", ""),
                        "summary": summary[:config.SUMMARY_MAX_LENGTH],
                        "tags": {
                            "countries": [_clean_unicode(t) for t in raw_c if _clean_unicode(t)][:3],
                            "organizations": [_clean_unicode(t) for t in raw_o if _clean_unicode(t)][:3],
                            "domains": [_clean_unicode(t) for t in raw_d if _clean_unicode(t)][:3],
                        },
                        "source_name": article.get("source", ""),
                    }

                    if matched_str.startswith("ID_"):
                        try:
                            processed["_match_story_index"] = int(matched_str.replace("ID_", ""))
                        except ValueError:
                            processed["_match_story_index"] = None
                    else:
                        processed["_new_story"] = True
                        processed["_story_id"] = f"story_{base_ts}_{batch_idx}_{local_seq}"

                    batch_out.append(processed)
                return batch_out, usage
            except Exception as e:
                logger.error(f"AI compact batch {batch_idx} error: {e}")
                return [], {"input_tokens": 0, "output_tokens": 0, "cache_hit_tokens": 0}

    batch_results = await asyncio.gather(*[_run_batch(i, b) for i, b in enumerate(batches)])

    results: List[Dict] = list(direct_results)
    total_in = 0
    total_out = 0
    total_cache = 0
    for items, u in batch_results:
        results.extend(items)
        total_in += u["input_tokens"]
        total_out += u["output_tokens"]
        total_cache += u.get("cache_hit_tokens", 0)

    logger.info(
        f"AI ({filter_mode}, saver={token_saver}): {len(results)}/{len(new_articles)} kept, "
        f"{total_in}in ({total_cache} cached)/{total_out}out"
    )
    return results, [], {
        "input_tokens": total_in,
        "output_tokens": total_out,
        "cache_hit_tokens": total_cache,
    }


_TRANSLATE_SYSTEM_PROMPT = """译英文新闻标题为简洁中文(留SpaceX/Starlink/NASA等原名)。返回JSON：{"r":[[编号,"中文标题"]]}"""


async def translate_missing_titles(stories: list, max_items: int = 120) -> tuple:
    """补翻漏译的英文标题与摘要（low_limit 与 high_auto 均生效，受每日费用熔断保护）。"""
    budget_state = token_tracker.check_and_enforce_daily_budget()
    limit_cny = float(budget_state.get("daily_cost_limit_cny") or 0.0)
    today_cny = float(budget_state.get("today_cost_cny") or 0.0)
    if not config.has_api_key() or (limit_cny > 0 and today_cny >= limit_cny):
        return stories, {"input_tokens": 0, "output_tokens": 0, "cache_hit_tokens": 0}

    missing_indices: List[int] = []
    for i, story in enumerate(stories):
        tz = (story.get("title_zh") or story.get("title") or "").strip()
        sm = (story.get("summary") or "").strip()
        if _needs_zh_translation(tz, sm):
            missing_indices.append(i)
            if len(missing_indices) >= max_items:
                break

    if not missing_indices:
        return stories, {"input_tokens": 0, "output_tokens": 0, "cache_hit_tokens": 0}

    ai_cfg = config.get_ai_config()
    usage = await _translate_en_items_concurrent(
        stories,
        missing_indices,
        concurrency=int(ai_cfg.get("concurrency") or 4),
        batch_sz=12,
        check_cancel=True,
    )
    logger.info(f"Backfill translated {len(missing_indices)} missing EN stories ({usage['input_tokens']}in/{usage['output_tokens']}out)")
    return stories, usage


# ============================================================
# B站图文动态 AI 改写引擎
# ============================================================
_SOCIAL_PROMPTS = {
    "breaking": """你是哔哩哔哩（B站）航天科技区 UP 主文案编辑。请将素材写为【B站图文动态】快讯：
- 开头用【方括号】点明核心事件（<=25字）
- 正文 150~320 字，分点列出 2~4 个核心亮点，数据准确，留专有名词原文
- 结尾自然加一句互动提问 + 3~5 个 #话题# 标签 + 简短信息来源
- 禁止使用 Markdown 符号（不要 ** 或 ##），直接输出纯文本。""",

    "explainer": """你是哔哩哔哩（B站）硬核航天科普 UP 主。请将素材改写为【B站图文动态】科普解读：
- 开头抛出核心看点
- 正文 240~480 字，先讲事实再解释技术原理与行业意义
- 结尾附互动问题 + 3~5 个 #话题# 标签 + 信息来源
- 禁止 Markdown 符号，输出纯文本。""",

    "daily_digest": """你是哔哩哔哩（B站）航天资讯主理人。请将多条素材浓缩为【今日全球航天速递】B站图文动态：
- 开头：【航天日报 | 全球航天速递】
- 用 1. 2. 3. 逐条提炼（每条 45~80 字），总字数 320~700 字
- 结尾附互动提问 + 3~5 个 #话题# 标签
- 禁止 Markdown 符号，输出纯文本。""",

    "notam_alert": """你是哔哩哔哩（B站）火箭发射与航警追踪 UP 主。请将发射/航警信息写为【发射预告 / 航警速报】B站图文动态：
- 简明列出预计时间、发射场、落区特征与任务看点，提醒配合下方落区地图查看
- 结尾附 #火箭发射# #航警# #航天# 标签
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
        sys_prompt += f"\n额外要求：{custom_instruction.strip()}"

    blocks = []
    for idx, s in enumerate(stories, 1):
        srcs = ", ".join(x.get("source", "") for x in (s.get("sources") or [])[:3])
        blocks.append(
            f"{idx}. {s.get('title_zh') or s.get('title', '')}\n"
            f"摘要：{s.get('summary') or s.get('content_raw', '')}\n"
            f"来源：{srcs} ({s.get('published_at', '')})"
        )

    if notam_context:
        blocks.append(
            f"航警：{notam_context.get('title', '')} ({notam_context.get('code', '')})\n"
            f"窗口：{notam_context.get('valid_from', '')} ~ {notam_context.get('valid_to', '')}\n"
            f"邻近发射场：{notam_context.get('nearest_site', '')}"
        )

    user_msg = "\n\n".join(blocks) if blocks else "请生成一条今日航天动态模板。"
    text, usage = await _call_llm(
        [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": user_msg},
        ],
        temperature=0.5,
        max_tokens=1400,
        json_mode=False,
    )

    if usage["input_tokens"] or usage["output_tokens"]:
        token_tracker.record_usage(
            usage["input_tokens"],
            usage["output_tokens"],
            duration_seconds=0,
            story_count=len(stories),
            operation_type="social_rewrite",
            cache_hit_tokens=usage.get("cache_hit_tokens", 0),
        )

    return {
        "content": _clean_unicode(text).strip(),
        "usage": usage,
    }


# ============================================================
# 站内文章多源汇总引擎（约 400 字缩略短文 + 完整汇总长文）
# ============================================================
_DIGEST_SYSTEM_PROMPT = """你是专业中文航天情报编辑。请根据提供的多源新闻素材与原文抓取内容，一次性输出两份高质量中文汇总文本（必须返回严格 JSON，键名为 short_text 和 long_text）：
1. short_text（约 400 字缩略短文本，控制在 350~450 个汉字）：
   - 开头一句话点明核心事件与时间/主体
   - 紧接 2~3 个自然段，浓缩关键技术参数、发射/任务细节与行业意义
   - 保留专有名词（如 SpaceX、Starship、NASA、长征十号等），不要使用 Markdown 符号（不要 **、##、- 列表符）
2. long_text（完整多源汇总长文本，控制在 800~1600 个汉字，信息不足时按已有素材详尽展开不编造）：
   - 融合所有来源的事实、数据、时间线、背景上下文与各方表态，消除重复信息
   - 用清晰的小标题行（如「事件概述」「核心进展与技术细节」「背景与影响」，不要用 # 或 * 符号）分段排版，便于直接阅读
   - 严禁编造原文未提及的数字或细节。"""


def _build_fallback_digest(story: Dict[str, Any], fetched_texts: List[Dict[str, str]]) -> Tuple[str, str]:
    title = story.get("title_zh") or story.get("title") or ""
    summary = (story.get("summary") or "").strip()
    raw = (story.get("content_raw") or "").strip()

    long_parts: List[str] = []
    if title:
        long_parts.append(f"【{title}】")
    if summary:
        long_parts.append(f"核心摘要：\n{summary}")
    if raw and raw not in summary:
        long_parts.append(f"抓取正文摘录：\n{raw}")
    for ft in fetched_texts:
        body = (ft.get("text") or "").strip()
        if body:
            long_parts.append(f"来源原文（{ft.get('source', '原文')}）：\n{body}")
    long_text = "\n\n".join(long_parts).strip() or summary or raw or title

    short_base = summary or raw or (fetched_texts[0]["text"] if fetched_texts else title)
    if len(short_base) > 420:
        short_text = short_base[:415].rstrip("，,、 ") + "……"
    else:
        short_text = short_base
    return short_text.strip(), long_text.strip()


async def generate_story_digest(
    story: Dict[str, Any],
    fetched_texts: List[Dict[str, str]],
) -> Dict[str, Any]:
    """生成单篇新闻的 400 字缩略短文本 + 完整汇总长文本"""
    if not config.has_api_key():
        short_t, long_t = _build_fallback_digest(story, fetched_texts)
        return {"short_text": short_t, "long_text": long_t, "used_ai": False, "usage": {}}

    src_lines = []
    for i, s in enumerate((story.get("sources") or [])[:5], 1):
        src_lines.append(f"{i}. {s.get('source', '')} ({s.get('published_at', '')}): {s.get('title', '')}")

    parts = [
        f"中文标题：{story.get('title_zh') or story.get('title', '')}",
        f"原始标题：{story.get('title', '')}",
        f"发布时间：{story.get('published_at', '')}",
        f"已有摘要：{story.get('summary', '')}",
    ]
    if story.get("content_raw"):
        parts.append(f"RSS 原始摘录：{story.get('content_raw', '')[:1200]}")
    if src_lines:
        parts.append("多源报道列表：\n" + "\n".join(src_lines))
    for ft in fetched_texts[:3]:
        txt = (ft.get("text") or "").strip()
        if txt:
            parts.append(f"【原文抓取 - {ft.get('source', '来源')}】\n{txt[:2600]}")

    user_msg = "\n\n".join(parts)
    try:
        raw, usage = await _call_llm(
            [
                {"role": "system", "content": _DIGEST_SYSTEM_PROMPT},
                {"role": "user", "content": user_msg},
            ],
            temperature=0.3,
            max_tokens=4096,
            json_mode=True,
        )
        if usage.get("input_tokens") or usage.get("output_tokens"):
            token_tracker.record_usage(
                usage["input_tokens"],
                usage["output_tokens"],
                duration_seconds=0,
                story_count=1,
                operation_type="story_digest",
                cache_hit_tokens=usage.get("cache_hit_tokens", 0),
            )
        cleaned_raw = _strip_markdown_code_block(raw)
        if cleaned_raw and not cleaned_raw.startswith("{"):
            s_idx = cleaned_raw.find("{")
            e_idx = cleaned_raw.rfind("}")
            if s_idx >= 0 and e_idx > s_idx:
                cleaned_raw = cleaned_raw[s_idx:e_idx + 1]
        parsed = json.loads(cleaned_raw)
        short_t = _clean_unicode(parsed.get("short_text", "")).strip()
        long_t = _clean_unicode(parsed.get("long_text", "")).strip()
        if not short_t or not long_t:
            fb_s, fb_l = _build_fallback_digest(story, fetched_texts)
            short_t = short_t or fb_s
            long_t = long_t or fb_l
        return {"short_text": short_t, "long_text": long_t, "used_ai": True, "usage": usage}
    except Exception as e:
        logger.warning(f"Story digest AI fallback: {e}")
        short_t, long_t = _build_fallback_digest(story, fetched_texts)
        return {"short_text": short_t, "long_text": long_t, "used_ai": False, "usage": {}}


# ============================================================
# 通用多维表格动态字段 AI 填充引擎（无硬编码 schema）
# ============================================================
_TIER1_OFFICIAL_DOMAINS = (
    "nasa.gov", "esa.int", "jaxa.jp", "isro.gov.in", "cnsa.gov.cn", "cmse.gov.cn",
    "spacechina.com", "spacex.com", "blueorigin.com", "rocketlabusa.com", "ulalaunch.com",
    "arianespace.com", "boeing.com", "lockheedmartin.com", "northropgrumman.com",
    "spaceforce.mil", "faa.gov", "noaa.gov", "xinhuanet.com", "news.cn", "cctv.com",
    "people.com.cn", "gov.cn", "cas.cn",
)
_TIER2_AUTHORITATIVE_DOMAINS = (
    "spacenews.com", "spaceflightnow.com", "nasaspaceflight.com", "arstechnica.com",
    "space.com", "planetary.org", "europeanspaceflight.com", "payloadspace.com",
    "reuters.com", "apnews.com", "bbc.com", "bbc.co.uk", "nytimes.com",
    "theguardian.com", "wsj.com", "bloomberg.com", "nature.com", "science.org",
    "phys.org", "scmp.com", "stdaily.com", "chinanews.com.cn", "thepaper.cn",
)
_AGGREGATOR_DOMAINS = (
    "news.google.com", "google.com", "bing.com", "msn.com", "yahoo.com", "apple.news",
    "flipboard.com", "feedproxy.google.com", "rsshub", "toutiao.com", "sohu.com",
    "163.com", "sina.com.cn", "eastmoney.com", "stockstar.com", "baidu.com", "qq.com",
)


def _score_source_url(url: str) -> int:
    from urllib.parse import urlparse
    host = (urlparse(url or "").hostname or "").lower()
    if not host:
        return 0
    if any(host == d or host.endswith("." + d) for d in _TIER1_OFFICIAL_DOMAINS):
        return 100
    if any(host == d or host.endswith("." + d) for d in _TIER2_AUTHORITATIVE_DOMAINS):
        return 80
    if any(d in host for d in _AGGREGATOR_DOMAINS):
        return 10
    return 50


def pick_best_source_url(sources: List[Dict[str, Any]]) -> str:
    valid = [s for s in (sources or []) if (s.get("url") or "").startswith(("http://", "https://"))]
    if not valid:
        return ""
    valid.sort(key=lambda s: _score_source_url(s.get("url", "")), reverse=True)
    return valid[0].get("url", "")


async def generate_feishu_row(
    story: Dict[str, Any],
    fields: List[Dict[str, Any]],
    custom_instruction: str = "",
) -> Dict[str, Any]:
    """根据目标多维表格动态拉取的任意表头 schema，将选中新闻填充为一行键值"""
    primary_url = pick_best_source_url(story.get("sources") or [])
    pub_date = (story.get("published_at") or "").strip()[:10]
    editable = [f for f in (fields or []) if f.get("type") in (1, 2, 3, 4, 5, 15)]

    # Deterministic baseline
    fb: Dict[str, str] = {}
    for f in editable:
        fname = f.get("field_name", "")
        ftype = f.get("type")
        opts = f.get("options") or []
        if ftype == 15:
            fb[fname] = primary_url
        elif ftype == 5:
            fb[fname] = pub_date
        elif ftype == 3 and opts:
            fb[fname] = opts[0]
        elif ftype == 1 and f.get("is_primary"):
            fb[fname] = (story.get("title_zh") or story.get("title") or "").strip()
        else:
            fb[fname] = ""

    if not config.has_api_key() or not editable:
        return {"values": fb, "used_ai": False}

    schema_desc = []
    for f in editable:
        fname = f.get("field_name", "")
        ftype = f.get("type")
        opts = f.get("options") or []
        if ftype == 3 and opts:
            schema_desc.append(f'- "{fname}"（单选，必须严格从 {json.dumps(opts, ensure_ascii=False)} 中选一个）')
        elif ftype == 5:
            schema_desc.append(f'- "{fname}"（日期，格式 YYYY-MM-DD）')
        elif ftype == 15:
            schema_desc.append(f'- "{fname}"（原文 URL 链接）')
        else:
            schema_desc.append(f'- "{fname}"（纯文本，不要 Markdown 符号）')

    sys_prompt = (
        "你是资讯整理助手。请根据新闻素材，严格按照下方动态表头字段生成一行 JSON 对象（键名必须与字段名完全一致，不确定或无需填写的留空字符串）：\n"
        + "\n".join(schema_desc)
    )
    if custom_instruction.strip():
        sys_prompt += f"\n额外要求：{custom_instruction.strip()}"

    user_msg = (
        f"中文标题：{story.get('title_zh') or story.get('title', '')}\n"
        f"原始标题：{story.get('title', '')}\n"
        f"发布时间：{story.get('published_at', '')}\n"
        f"原文链接：{primary_url}\n"
        f"摘要/正文：{(story.get('short_text') or story.get('summary') or story.get('content_raw') or '')[:1800]}"
    )

    try:
        raw, usage = await _call_llm(
            [
                {"role": "system", "content": sys_prompt},
                {"role": "user", "content": user_msg},
            ],
            temperature=0.25,
            max_tokens=1600,
            json_mode=True,
        )
        if usage.get("input_tokens") or usage.get("output_tokens"):
            token_tracker.record_usage(
                usage["input_tokens"],
                usage["output_tokens"],
                duration_seconds=0,
                story_count=1,
                operation_type="feishu_fill",
                cache_hit_tokens=usage.get("cache_hit_tokens", 0),
            )
        cleaned = _strip_markdown_code_block(raw)
        if cleaned and not cleaned.startswith("{"):
            s_i, e_i = cleaned.find("{"), cleaned.rfind("}")
            if s_i >= 0 and e_i > s_i:
                cleaned = cleaned[s_i:e_i + 1]
        parsed = json.loads(cleaned)
        values: Dict[str, str] = {}
        for f in editable:
            fname = f.get("field_name", "")
            ftype = f.get("type")
            opts = f.get("options") or []
            v = parsed.get(fname)
            if ftype == 3 and opts:
                values[fname] = v if v in opts else fb.get(fname, opts[0])
            elif ftype == 15:
                values[fname] = str(v or primary_url).strip()
            else:
                values[fname] = _clean_unicode(str(v if v is not None else fb.get(fname, ""))).strip()
        return {"values": values, "used_ai": True}
    except Exception as e:
        logger.warning(f"Feishu dynamic row AI fill fallback: {e}")
        return {"values": fb, "used_ai": False}
