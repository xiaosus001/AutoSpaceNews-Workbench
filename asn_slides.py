"""
ASN 2.5 - 独立 PPT 工坊引擎（asn_slides.py）
- 纯动态 Schema 适配：不硬编码任何私有表格列名、团队名、品牌或链接
- 本地配置持久化于 data/slides_profile.json（已被 .gitignore 忽略）
- 支持 AI 精炼模式（120-200 字要点 + **加粗** / ==标红== + 左侧短评）与保留原文仅标重点模式
- 1:1 复刻两栏阴影卡片 16:9 宽屏 .pptx 生成（≥20pt 字号、圆形头像裁剪、多图自动排版）
"""
import io
import json
import logging
import os
import re
import uuid
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

from PIL import Image, ImageDraw, ImageOps
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.util import Inches, Pt

import asn_ai
import asn_config as config
import asn_token_tracker as token_tracker
from asn_publishers import feishu

logger = logging.getLogger(__name__)

SLIDES_PROFILE_FILE = os.path.join(config.DATA_DIR, "slides_profile.json")
SLIDES_EXPORT_DIR = os.path.join(config.DATA_DIR, "slide_exports")
SLIDES_MEDIA_DIR = os.path.join(config.DATA_DIR, "slide_media")
SLIDES_AVATAR_DIR = os.path.join(config.DATA_DIR, "slide_avatars")

DEFAULT_PROFILE: Dict[str, Any] = {
    "creator_name": "",
    "creator_avatar": "",
    "section_presets": ["新闻速览", "重点专题", "特别关注"],
    "default_section": "新闻速览",
    "accent_color": "#1D6FE2",
    "page_num_color": "#8EB4EE",
    "highlight_color": "#D93025",
    "ink_color": "#1A1D26",
    "font_family": "Microsoft YaHei",
    "min_font_pt": 20,
    "field_mapping": {
        "title": "",
        "summary": "",
        "company": "",
        "date": "",
        "category": "",
        "author": "",
        "images": "",
        "url": "",
    },
}


def _ensure_dirs() -> None:
    os.makedirs(config.DATA_DIR, exist_ok=True)
    os.makedirs(SLIDES_EXPORT_DIR, exist_ok=True)
    os.makedirs(SLIDES_MEDIA_DIR, exist_ok=True)
    os.makedirs(SLIDES_AVATAR_DIR, exist_ok=True)


def load_profile() -> Dict[str, Any]:
    _ensure_dirs()
    prof = json.loads(json.dumps(DEFAULT_PROFILE))
    if os.path.exists(SLIDES_PROFILE_FILE):
        try:
            with open(SLIDES_PROFILE_FILE, "r", encoding="utf-8") as f:
                saved = json.load(f)
            if isinstance(saved, dict):
                fm = dict(prof["field_mapping"])
                if isinstance(saved.get("field_mapping"), dict):
                    fm.update(saved["field_mapping"])
                prof.update(saved)
                prof["field_mapping"] = fm
        except Exception as e:
            logger.warning(f"Failed to read slides_profile.json: {e}")
    return prof


def save_profile(patch: Dict[str, Any]) -> Dict[str, Any]:
    prof = load_profile()
    for key in (
        "creator_name",
        "creator_avatar",
        "section_presets",
        "default_section",
        "accent_color",
        "page_num_color",
        "highlight_color",
        "ink_color",
        "font_family",
        "min_font_pt",
    ):
        if key in patch and patch[key] is not None:
            prof[key] = patch[key]
    if isinstance(patch.get("field_mapping"), dict):
        prof["field_mapping"].update(patch["field_mapping"])
    prof["min_font_pt"] = max(16, min(28, int(prof.get("min_font_pt") or 20)))
    if not isinstance(prof.get("section_presets"), list) or not prof["section_presets"]:
        prof["section_presets"] = list(DEFAULT_PROFILE["section_presets"])
    _ensure_dirs()
    with open(SLIDES_PROFILE_FILE, "w", encoding="utf-8") as f:
        json.dump(prof, f, ensure_ascii=False, indent=2)
    return prof


def save_avatar_bytes(raw: bytes, filename: str = "avatar.png") -> str:
    """校验并保存制作人头像至本地 data/slide_avatars（不进 Git），返回文件名"""
    _ensure_dirs()
    if not raw or len(raw) > 8 * 1024 * 1024:
        raise RuntimeError("头像文件无效或超过 8MB 限制")
    img = Image.open(io.BytesIO(raw))
    img = ImageOps.exif_transpose(img).convert("RGBA")
    side = min(img.width, img.height)
    left = (img.width - side) // 2
    top = (img.height - side) // 2
    img = img.crop((left, top, left + side, top + side)).resize((256, 256), Image.Resampling.LANCZOS)

    out_name = f"avatar_{uuid.uuid4().hex[:10]}.png"
    out_path = os.path.join(SLIDES_AVATAR_DIR, out_name)
    img.save(out_path, format="PNG")
    save_profile({"creator_avatar": out_name})
    return out_name


def save_supplement_image(raw: bytes) -> str:
    """保存工作台补传的幻灯片配图至 data/slide_media，返回 URL 路径"""
    _ensure_dirs()
    if not raw or len(raw) > 15 * 1024 * 1024:
        raise RuntimeError("图片无效或超过 15MB 限制")
    img = Image.open(io.BytesIO(raw))
    img = ImageOps.exif_transpose(img)
    if img.mode not in ("RGB", "RGBA"):
        img = img.convert("RGB")
    ext = ".png" if img.mode == "RGBA" else ".jpg"
    fname = f"local_{uuid.uuid4().hex[:12]}{ext}"
    out_path = os.path.join(SLIDES_MEDIA_DIR, fname)
    if ext == ".png":
        img.save(out_path, format="PNG")
    else:
        img.save(out_path, format="JPEG", quality=92)
    return f"/api/slides/local-media/{fname}"


def infer_field_mapping(fields: List[Dict[str, Any]], saved_mapping: Optional[Dict[str, str]] = None) -> Dict[str, str]:
    """根据多维表格动态 Schema 自动推断各逻辑角色对应的列名（零硬编码列名）"""
    valid_names = {f.get("field_name", "") for f in fields}
    mapping: Dict[str, str] = {
        "title": "",
        "summary": "",
        "company": "",
        "date": "",
        "category": "",
        "author": "",
        "images": "",
        "url": "",
    }
    if saved_mapping:
        for k, v in saved_mapping.items():
            if k in mapping and v in valid_names:
                mapping[k] = v

    text_fields = [f["field_name"] for f in fields if int(f.get("type") or 1) == 1]
    primary = next((f["field_name"] for f in fields if f.get("is_primary")), "")

    if not mapping["title"]:
        mapping["title"] = primary or (text_fields[0] if text_fields else "")

    remaining_text = [n for n in text_fields if n != mapping["title"]]
    if not mapping["summary"] and remaining_text:
        mapping["summary"] = remaining_text[0]
    if not mapping["company"] and len(remaining_text) >= 2:
        mapping["company"] = remaining_text[1]

    for f in fields:
        fn = f.get("field_name", "")
        ft = int(f.get("type") or 1)
        if ft == 5 and not mapping["date"]:
            mapping["date"] = fn
        elif ft in (3, 4) and not mapping["category"]:
            mapping["category"] = fn
        elif ft == 11 and not mapping["author"]:
            mapping["author"] = fn
        elif ft == 17 and not mapping["images"]:
            mapping["images"] = fn
        elif ft == 15 and not mapping["url"]:
            mapping["url"] = fn

    return mapping


def _extract_record_summary(rec: Dict[str, Any], mapping: Dict[str, str]) -> Dict[str, Any]:
    f = rec.get("fields") or {}

    def _str(key: str) -> str:
        col = mapping.get(key, "")
        if not col:
            return ""
        v = f.get(col, "")
        if isinstance(v, list):
            return ", ".join(str(x) for x in v if x)
        return str(v or "").strip()

    imgs_raw = f.get(mapping.get("images", ""), []) if mapping.get("images") else []
    images: List[str] = []
    if isinstance(imgs_raw, list):
        for item in imgs_raw:
            if isinstance(item, dict) and item.get("file_token"):
                images.append(f"/api/slides/media/{item['file_token']}")

    return {
        "record_id": rec.get("record_id", ""),
        "title": _str("title"),
        "summary": _str("summary"),
        "company": _str("company"),
        "date": _str("date"),
        "category": _str("category"),
        "author": _str("author"),
        "url": _str("url"),
        "images": images,
    }


def parse_styled_runs(text: str) -> List[Tuple[str, bool, bool]]:
    """
    解析轻量级内联标记：**加粗**、==标红==、以及嵌套 **==加粗标红==** / ==**加粗标红**==。
    返回 [(text_chunk, is_bold, is_red), ...]
    """
    if not text:
        return []
    tokens = re.split(r"(\*\*|==)", text)
    bold = False
    red = False
    runs: List[Tuple[str, bool, bool]] = []
    for tok in tokens:
        if tok == "**":
            bold = not bold
        elif tok == "==":
            red = not red
        elif tok:
            runs.append((tok, bold, red))
    return runs


def _format_dot_date(date_str: str) -> Tuple[str, str]:
    """将 YYYY-MM-DD 转为 ('YYYY', '.MM.DD')"""
    s = (date_str or "").strip().replace("/", "-").replace(".", "-")
    m = re.match(r"(\d{4})-(\d{1,2})-(\d{1,2})", s)
    if m:
        return m.group(1), f".{int(m.group(2)):02d}.{int(m.group(3)):02d}"
    now = datetime.now()
    return str(now.year), f".{now.month:02d}.{now.day:02d}"


def _hex_to_rgb(hex_str: str, fallback: Tuple[int, int, int]) -> RGBColor:
    h = (hex_str or "").strip().lstrip("#")
    if len(h) == 6:
        try:
            return RGBColor(int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))
        except Exception:
            pass
    return RGBColor(*fallback)


async def generate_slides_from_records(
    records: List[Dict[str, Any]],
    mapping: Dict[str, str],
    mode: str = "condense",
    start_page: int = 1,
    section_label: str = "",
) -> Dict[str, Any]:
    """
    将选中的多维表格记录批量加工为幻灯片草稿：
    - mode == 'condense': 精炼为 120-200 字高密度 PPT 要点，自动标注 **加粗** 与 ==标红==，生成左侧短评
    - mode == 'preserve': 保留表格原文内容，仅添加 **加粗** 与 ==标红== 重点，并生成左侧短评
    """
    profile = load_profile()
    default_sec = section_label or profile.get("default_section") or "新闻速览"
    items = [_extract_record_summary(r, mapping) for r in records]
    if not items:
        return {"ok": True, "slides": [], "used_ai": False}

    api_key = config.get_api_key()
    used_ai = False
    ai_map: Dict[str, Dict[str, str]] = {}
    total_usage = {"input_tokens": 0, "output_tokens": 0, "cache_hit_tokens": 0}

    if api_key:
        # Process in chunks of 4 to stay fast and prevent JSON truncation
        chunk_size = 4
        for idx in range(0, len(items), chunk_size):
            chunk = items[idx : idx + chunk_size]
            compact_in = [
                {
                    "id": it["record_id"] or f"row_{idx + j}",
                    "title": it["title"][:120],
                    "summary": it["summary"][:900],
                    "company": it["company"][:40],
                    "date": it["date"][:20],
                }
                for j, it in enumerate(chunk)
            ]

            if mode == "preserve":
                body_rule = (
                    "body_markup 必须完整保留原始 summary 文字内容（不要删减改写事实），"
                    "只在关键主语/结论处用 **加粗** 包裹，在核心数字/突破/时间节点处用 ==标红== 包裹，"
                    "重要且需要强调处可用 **==加粗标红==**；适当按自然段换行（用 \\n 分段）。"
                )
            else:
                body_rule = (
                    "body_markup 将新闻精炼为适合大屏 PPT 展示的 120~200 字高密度要点（2~4 段，每段用 \\n 分隔，可用 • 开头），"
                    "必须使用 **加粗** 突出关键动作与结论，使用 ==标红== 突出最核心数字、型号或里程碑（每页 2~4 处标红，克制有重点）。"
                )

            sys_prompt = (
                "你是资深航天与科技演示文稿编辑。请把输入的新闻条目加工成严格 JSON 格式的幻灯片内容。\n"
                "要求：\n"
                "1. card_title：左侧卡片短标题，10~20 字，精炼吸睛。\n"
                "2. headline：右侧大标题，14~28 字，完整概括核心事件。\n"
                "3. commentary：左侧卡片一句点评（评价），12~28 字，犀利、自然、有网感或行业洞察，不要空洞套话。\n"
                f"4. {body_rule}\n"
                "5. company：机构/公司简称（若输入已有则沿用，否则从正文提炼，如 CASC、SpaceX、NASA、蓝箭航天等）。\n"
                '只输出合法 JSON：{"slides": [{"id": "...", "card_title": "...", "headline": "...", "commentary": "...", "body_markup": "...", "company": "..."}]}'
            )
            try:
                raw_text, usage = await asn_ai._call_llm(
                    messages=[
                        {"role": "system", "content": sys_prompt},
                        {"role": "user", "content": json.dumps(compact_in, ensure_ascii=False)},
                    ],
                    temperature=0.35,
                    max_tokens=3600,
                    json_mode=True,
                )
                for k in total_usage:
                    total_usage[k] += int(usage.get(k, 0))
                txt = (raw_text or "").strip()
                if not txt.startswith("{"):
                    m = re.search(r"\{[\s\S]*\}", txt)
                    if m:
                        txt = m.group(0)
                parsed = json.loads(txt)
                for s in parsed.get("slides") or []:
                    sid = str(s.get("id", ""))
                    if sid:
                        ai_map[sid] = s
                used_ai = True
            except Exception as e:
                logger.warning(f"Slide AI generation chunk failed, using local fallback: {e}")

        if sum(total_usage.values()) > 0:
            token_tracker.record_usage(
                total_usage["input_tokens"],
                total_usage["output_tokens"],
                duration_seconds=0,
                story_count=len(items),
                operation_type="slides_gen",
                cache_hit_tokens=total_usage.get("cache_hit_tokens", 0),
            )

    slides: List[Dict[str, Any]] = []
    for i, it in enumerate(items):
        rid = it["record_id"] or f"row_{i}"
        ai_s = ai_map.get(rid) or {}
        title_fallback = it["title"] or "未命名资讯"
        slides.append({
            "id": f"slide_{uuid.uuid4().hex[:8]}",
            "record_id": it["record_id"],
            "page_num": int(start_page or 1) + i,
            "section_label": default_sec,
            "card_title": (ai_s.get("card_title") or title_fallback[:22]).strip(),
            "headline": (ai_s.get("headline") or title_fallback).strip(),
            "commentary": (ai_s.get("commentary") or "").strip(),
            "body_markup": (ai_s.get("body_markup") or it["summary"] or title_fallback).strip(),
            "company": (ai_s.get("company") or it["company"] or "").strip(),
            "date": it["date"] or datetime.now().strftime("%Y-%m-%d"),
            "images": it["images"],
            "mode": mode,
            "raw_summary": it["summary"],
            "raw_title": it["title"],
        })

    return {"ok": True, "slides": slides, "used_ai": used_ai}


async def _resolve_image_path(img_ref: str) -> Optional[str]:
    """将 /api/slides/media/{token} 或 /api/slides/local-media/{name} 解析为本地真实文件路径"""
    if not img_ref:
        return None
    if img_ref.startswith("/api/slides/media/"):
        token = img_ref.split("/api/slides/media/", 1)[1].split("?")[0].strip()
        try:
            path, _ = await feishu.download_bitable_media(token)
            return path
        except Exception as e:
            logger.warning(f"Download bitable media failed ({token}): {e}")
            return None
    if img_ref.startswith("/api/slides/local-media/"):
        fname = os.path.basename(img_ref.split("/api/slides/local-media/", 1)[1].split("?")[0])
        cand = os.path.join(SLIDES_MEDIA_DIR, fname)
        return cand if os.path.exists(cand) else None
    if img_ref.startswith("/api/media/upload/"):
        fname = os.path.basename(img_ref.split("/api/media/upload/", 1)[1].split("?")[0])
        cand = os.path.join(config.UPLOAD_DIR, fname)
        return cand if os.path.exists(cand) else None
    if os.path.exists(img_ref):
        return img_ref
    return None


def _prepare_fitted_image_bytes(img_path: str, target_w_in: float, target_h_in: float, cover: bool = True) -> Optional[io.BytesIO]:
    """按目标宽高比无变形裁剪或等比缩放，输出清晰 JPEG/PNG 字节流"""
    try:
        im = Image.open(img_path)
        im = ImageOps.exif_transpose(im)
        if im.mode not in ("RGB", "RGBA"):
            im = im.convert("RGB")
        target_ratio = target_w_in / max(target_h_in, 0.01)
        src_ratio = im.width / max(im.height, 1)

        if cover:
            if src_ratio > target_ratio:
                new_w = int(im.height * target_ratio)
                left = (im.width - new_w) // 2
                im = im.crop((left, 0, left + new_w, im.height))
            else:
                new_h = int(im.width / target_ratio)
                top = (im.height - new_h) // 2
                im = im.crop((0, top, im.width, top + new_h))
        # Cap resolution to keep .pptx crisp yet lightweight
        max_px = 1400
        if max(im.width, im.height) > max_px:
            im.thumbnail((max_px, max_px), Image.Resampling.LANCZOS)

        buf = io.BytesIO()
        if im.mode == "RGBA":
            bg = Image.new("RGB", im.size, (255, 255, 255))
            bg.paste(im, mask=im.split()[3])
            bg.save(buf, format="JPEG", quality=90)
        else:
            im.save(buf, format="JPEG", quality=90)
        buf.seek(0)
        return buf
    except Exception as e:
        logger.warning(f"Image fit failed for {img_path}: {e}")
        return None


def _prepare_circular_avatar_bytes(avatar_name: str) -> Optional[io.BytesIO]:
    if not avatar_name:
        return None
    fpath = os.path.join(SLIDES_AVATAR_DIR, os.path.basename(avatar_name))
    if not os.path.exists(fpath):
        return None
    try:
        im = Image.open(fpath).convert("RGBA").resize((180, 180), Image.Resampling.LANCZOS)
        mask = Image.new("L", (180, 180), 0)
        draw = ImageDraw.Draw(mask)
        draw.ellipse((0, 0, 179, 179), fill=255)
        out = Image.new("RGBA", (180, 180), (0, 0, 0, 0))
        out.paste(im, (0, 0), mask)
        buf = io.BytesIO()
        out.save(buf, format="PNG")
        buf.seek(0)
        return buf
    except Exception as e:
        logger.warning(f"Circular avatar crop failed: {e}")
        return None


async def build_pptx(slides_data: List[Dict[str, Any]], deck_title: str = "NewsSlides") -> Dict[str, Any]:
    """1:1 复刻两栏阴影卡片 16:9 宽屏 .pptx，返回导出文件元数据"""
    if not slides_data:
        raise RuntimeError("请先至少添加 1 页幻灯片")

    _ensure_dirs()
    profile = load_profile()
    accent = _hex_to_rgb(profile.get("accent_color", "#1D6FE2"), (29, 111, 226))
    page_blue = _hex_to_rgb(profile.get("page_num_color", "#8EB4EE"), (142, 180, 238))
    red = _hex_to_rgb(profile.get("highlight_color", "#D93025"), (217, 48, 37))
    ink = _hex_to_rgb(profile.get("ink_color", "#1A1D26"), (26, 29, 38))
    muted = RGBColor(96, 102, 118)
    font_name = profile.get("font_family") or "Microsoft YaHei"
    min_pt = max(18, int(profile.get("min_font_pt") or 20))

    prs = Presentation()
    prs.slide_width = Inches(13.333)
    prs.slide_height = Inches(7.5)
    blank_layout = prs.slide_layouts[6]

    avatar_buf_proto = _prepare_circular_avatar_bytes(profile.get("creator_avatar", ""))
    avatar_raw = avatar_buf_proto.getvalue() if avatar_buf_proto else b""
    creator_name = (profile.get("creator_name") or "").strip()

    for idx, s in enumerate(slides_data):
        slide = prs.slides.add_slide(blank_layout)

        # Clean white background
        bg = slide.background
        fill = bg.fill
        fill.solid()
        fill.fore_color.rgb = RGBColor(255, 255, 255)

        # ── Top Bar ──────────────────────────────────────────────────────────
        sec_label = (s.get("section_label") or profile.get("default_section") or "新闻速览").strip()
        tb_sec = slide.shapes.add_textbox(Inches(0.42), Inches(0.20), Inches(6.0), Inches(0.56))
        tf_sec = tb_sec.text_frame
        tf_sec.word_wrap = True
        tf_sec.margin_left = tf_sec.margin_top = tf_sec.margin_right = tf_sec.margin_bottom = 0
        p_sec = tf_sec.paragraphs[0]
        r_sec = p_sec.add_run()
        r_sec.text = sec_label
        r_sec.font.name = font_name
        r_sec.font.size = Pt(24)
        r_sec.font.bold = True
        r_sec.font.color.rgb = accent

        # Creator nickname + circular avatar (top-right)
        if avatar_raw:
            slide.shapes.add_picture(
                io.BytesIO(avatar_raw),
                Inches(12.46),
                Inches(0.24),
                width=Inches(0.45),
                height=Inches(0.45),
            )
        if creator_name:
            name_right = 12.36 if avatar_raw else 12.90
            tb_au = slide.shapes.add_textbox(Inches(name_right - 3.2), Inches(0.28), Inches(3.2), Inches(0.40))
            tf_au = tb_au.text_frame
            tf_au.margin_left = tf_au.margin_top = tf_au.margin_right = tf_au.margin_bottom = 0
            p_au = tf_au.paragraphs[0]
            p_au.alignment = PP_ALIGN.RIGHT
            r_au = p_au.add_run()
            r_au.text = creator_name
            r_au.font.name = font_name
            r_au.font.size = Pt(15)
            r_au.font.color.rgb = muted

        # Horizontal divider rule
        line = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(0.42), Inches(0.84), Inches(12.49), Inches(0.025))
        line.fill.solid()
        line.fill.fore_color.rgb = ink
        line.line.fill.background()

        # ── Left Column (~1/3 width white card with simulated drop shadow) ──
        card_l, card_t, card_w, card_h = 0.42, 1.06, 4.05, 6.06
        shadow = slide.shapes.add_shape(
            MSO_SHAPE.ROUNDED_RECTANGLE,
            Inches(card_l + 0.05),
            Inches(card_t + 0.06),
            Inches(card_w),
            Inches(card_h),
        )
        shadow.adjustments[0] = 0.03
        shadow.fill.solid()
        shadow.fill.fore_color.rgb = RGBColor(232, 236, 244)
        shadow.line.fill.background()

        card = slide.shapes.add_shape(
            MSO_SHAPE.ROUNDED_RECTANGLE,
            Inches(card_l),
            Inches(card_t),
            Inches(card_w),
            Inches(card_h),
        )
        card.adjustments[0] = 0.03
        card.fill.solid()
        card.fill.fore_color.rgb = RGBColor(255, 255, 255)
        card.line.color.rgb = RGBColor(226, 230, 238)
        card.line.width = Pt(1)

        # Resolve slide images
        img_refs: List[str] = [x for x in (s.get("images") or []) if isinstance(x, str) and x.strip()]
        resolved_paths: List[str] = []
        for ref in img_refs[:4]:
            p = await _resolve_image_path(ref)
            if p:
                resolved_paths.append(p)

        # Lead image inside left card
        img_l, img_t, img_w, img_h = card_l + 0.18, card_t + 0.18, card_w - 0.36, 2.52
        lead_drawn = False
        if resolved_paths:
            fitted = _prepare_fitted_image_bytes(resolved_paths[0], img_w, img_h, cover=True)
            if fitted:
                slide.shapes.add_picture(fitted, Inches(img_l), Inches(img_t), width=Inches(img_w), height=Inches(img_h))
                lead_drawn = True
        if not lead_drawn:
            ph = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(img_l), Inches(img_t), Inches(img_w), Inches(img_h))
            ph.adjustments[0] = 0.04
            ph.fill.solid()
            ph.fill.fore_color.rgb = RGBColor(244, 246, 250)
            ph.line.color.rgb = RGBColor(222, 226, 235)
            tf_ph = ph.text_frame
            tf_ph.vertical_anchor = MSO_ANCHOR.MIDDLE
            p_ph = tf_ph.paragraphs[0]
            p_ph.alignment = PP_ALIGN.CENTER
            r_ph = p_ph.add_run()
            r_ph.text = "待补充配图"
            r_ph.font.name = font_name
            r_ph.font.size = Pt(14)
            r_ph.font.color.rgb = RGBColor(156, 163, 175)

        # Card short title (blue bold)
        card_title = (s.get("card_title") or s.get("headline") or "").strip()
        tb_ct = slide.shapes.add_textbox(Inches(img_l), Inches(card_t + 2.84), Inches(img_w), Inches(0.86))
        tf_ct = tb_ct.text_frame
        tf_ct.word_wrap = True
        tf_ct.margin_left = tf_ct.margin_top = tf_ct.margin_right = tf_ct.margin_bottom = 0
        p_ct = tf_ct.paragraphs[0]
        r_ct = p_ct.add_run()
        r_ct.text = card_title
        r_ct.font.name = font_name
        r_ct.font.size = Pt(18 if len(card_title) <= 22 else 16)
        r_ct.font.bold = True
        r_ct.font.color.rgb = accent

        # Card commentary (评价)
        commentary = (s.get("commentary") or "").strip()
        if commentary:
            tb_cm = slide.shapes.add_textbox(Inches(img_l), Inches(card_t + 3.74), Inches(img_w), Inches(1.12))
            tf_cm = tb_cm.text_frame
            tf_cm.word_wrap = True
            tf_cm.margin_left = tf_cm.margin_top = tf_cm.margin_right = tf_cm.margin_bottom = 0
            p_cm = tf_cm.paragraphs[0]
            p_cm.line_spacing = 1.25
            r_cm = p_cm.add_run()
            r_cm.text = commentary
            r_cm.font.name = font_name
            r_cm.font.size = Pt(15)
            r_cm.font.color.rgb = ink

        # Bottom-left: Company + YYYY.MM.DD
        company = (s.get("company") or "").strip()
        yr, mmdd = _format_dot_date(s.get("date", ""))
        tb_meta = slide.shapes.add_textbox(Inches(img_l), Inches(card_t + 5.02), Inches(2.55), Inches(0.88))
        tf_meta = tb_meta.text_frame
        tf_meta.word_wrap = True
        tf_meta.margin_left = tf_meta.margin_top = tf_meta.margin_right = tf_meta.margin_bottom = 0
        p_co = tf_meta.paragraphs[0]
        r_co = p_co.add_run()
        r_co.text = company or "—"
        r_co.font.name = font_name
        r_co.font.size = Pt(16)
        r_co.font.bold = True
        r_co.font.color.rgb = accent

        p_dt = tf_meta.add_paragraph()
        p_dt.space_before = Pt(3)
        r_yr = p_dt.add_run()
        r_yr.text = yr
        r_yr.font.name = font_name
        r_yr.font.size = Pt(15)
        r_yr.font.bold = True
        r_yr.font.color.rgb = ink
        r_md = p_dt.add_run()
        r_md.text = mmdd
        r_md.font.name = font_name
        r_md.font.size = Pt(15)
        r_md.font.bold = True
        r_md.font.color.rgb = accent

        # Bottom-right: large light-blue sequential page number
        page_num = str(s.get("page_num") if s.get("page_num") is not None else (idx + 1))
        tb_pg = slide.shapes.add_textbox(Inches(card_l + card_w - 1.32), Inches(card_t + 5.02), Inches(1.14), Inches(0.88))
        tf_pg = tb_pg.text_frame
        tf_pg.vertical_anchor = MSO_ANCHOR.BOTTOM
        tf_pg.margin_left = tf_pg.margin_top = tf_pg.margin_right = tf_pg.margin_bottom = 0
        p_pg = tf_pg.paragraphs[0]
        p_pg.alignment = PP_ALIGN.RIGHT
        r_pg = p_pg.add_run()
        r_pg.text = page_num
        r_pg.font.name = font_name
        r_pg.font.size = Pt(38)
        r_pg.font.bold = True
        r_pg.font.color.rgb = page_blue

        # ── Right Column (~2/3 width open white canvas) ──────────────────────
        rc_l, rc_w = 4.82, 8.09
        headline = (s.get("headline") or card_title).strip()
        tb_hl = slide.shapes.add_textbox(Inches(rc_l), Inches(1.06), Inches(rc_w), Inches(0.96))
        tf_hl = tb_hl.text_frame
        tf_hl.word_wrap = True
        tf_hl.margin_left = tf_hl.margin_top = tf_hl.margin_right = tf_hl.margin_bottom = 0
        p_hl = tf_hl.paragraphs[0]
        r_hl = p_hl.add_run()
        r_hl.text = headline
        r_hl.font.name = font_name
        r_hl.font.size = Pt(26 if len(headline) <= 28 else 23)
        r_hl.font.bold = True
        r_hl.font.color.rgb = ink

        # Determine if extra supporting images exist
        extra_paths = resolved_paths[1:4]
        body_h = 2.75 if extra_paths else 4.98
        body_text = (s.get("body_markup") or "").strip()

        tb_bd = slide.shapes.add_textbox(Inches(rc_l), Inches(2.08), Inches(rc_w), Inches(body_h))
        tf_bd = tb_bd.text_frame
        tf_bd.word_wrap = True
        tf_bd.margin_left = tf_bd.margin_top = tf_bd.margin_right = tf_bd.margin_bottom = 0

        lines = [ln.strip() for ln in body_text.splitlines() if ln.strip()] or [""]
        # Respect min_font_pt (default 20pt) strictly
        body_pt = min_pt if len(body_text) > 180 or extra_paths else min(min_pt + 2, 22)

        for li, line_str in enumerate(lines):
            p = tf_bd.paragraphs[0] if li == 0 else tf_bd.add_paragraph()
            p.line_spacing = 1.28
            if li > 0:
                p.space_before = Pt(8)
            runs = parse_styled_runs(line_str)
            for chunk, is_bold, is_red in runs:
                run = p.add_run()
                run.text = chunk
                run.font.name = font_name
                run.font.size = Pt(body_pt)
                run.font.bold = bool(is_bold or is_red)
                run.font.color.rgb = red if is_red else ink

        # Supporting images row at bottom of right column
        if extra_paths:
            n_ex = len(extra_paths)
            gap = 0.18
            slot_w = (rc_w - gap * (n_ex - 1)) / n_ex
            slot_h = 2.15
            slot_t = 4.96
            for ei, ep in enumerate(extra_paths):
                fitted_ex = _prepare_fitted_image_bytes(ep, slot_w, slot_h, cover=True)
                if fitted_ex:
                    slide.shapes.add_picture(
                        fitted_ex,
                        Inches(rc_l + ei * (slot_w + gap)),
                        Inches(slot_t),
                        width=Inches(slot_w),
                        height=Inches(slot_h),
                    )

    file_id = f"deck_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
    safe_title = re.sub(r'[\\/:*?"<>|]+', "_", (deck_title or "NewsSlides").strip())[:50] or "NewsSlides"
    out_path = os.path.join(SLIDES_EXPORT_DIR, f"{file_id}.pptx")
    prs.save(out_path)
    return {
        "ok": True,
        "file_id": file_id,
        "filename": f"{safe_title}.pptx",
        "path": out_path,
        "slide_count": len(slides_data),
        "download_url": f"/api/slides/download/{file_id}?name={safe_title}.pptx",
    }
