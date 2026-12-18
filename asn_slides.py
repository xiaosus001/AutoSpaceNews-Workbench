"""
ASN 2.5 - 独立 PPT 工坊引擎（asn_slides.py）
- 全文档结构自动学习：扫描整份真实 .pptx（所有页 + 母版 Layout 占位符 + 隐藏页 show="false"/"0" + 分隔页 + 尾页头像库）
- 原生母版保真渲染：直接基于真实 .pptx 的原生 SlideLayout 创建新页，100% 沿用母版字体族、渐变/纯色字色、阴影卡片、分隔线与原生图片占位符
- 纯动态 Schema 适配：不硬编码任何私有表格列名、团队名、分类名、成员名或链接；所有模板与学习结果仅存本地 data/（.gitignore 忽略）
"""
import copy
import io
import json
import logging
import math
import os
import re
import uuid
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

from lxml import etree
from PIL import Image, ImageDraw, ImageOps
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE, MSO_SHAPE_TYPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.oxml.ns import qn
from pptx.util import Emu, Inches, Pt

import asn_ai
import asn_config as config
import asn_token_tracker as token_tracker
from asn_publishers import feishu

logger = logging.getLogger(__name__)

SLIDES_PROFILE_FILE = os.path.join(config.DATA_DIR, "slides_profile.json")
SLIDES_EXPORT_DIR = os.path.join(config.DATA_DIR, "slide_exports")
SLIDES_MEDIA_DIR = os.path.join(config.DATA_DIR, "slide_media")
SLIDES_AVATAR_DIR = os.path.join(config.DATA_DIR, "slide_avatars")
SLIDES_TEMPLATE_DIR = os.path.join(config.DATA_DIR, "slide_templates")
ACTIVE_TEMPLATE_PATH = os.path.join(SLIDES_TEMPLATE_DIR, "active_template.pptx")

_R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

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
    "min_font_pt": 18,
    "auto_fit_overflow": True,
    "shorten_when_extra_images": True,
    "include_commentary": True,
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
    # 真实 .pptx 模板与全文档学习配置（仅存本地 data/，绝不进 Git）
    "template_name": "",
    "template_slide_index": 1,
    "export_mode": "keep_inherent",   # 默认按全文档结构输出（保留固有/隐藏页 + 自动插入新板块），可切换 generated_only
    "keep_slides": [],
    "insert_after_slide": 0,
    "keep_middle_slides": True,
    "auto_match_avatar": True,
    "slot_mappings": {},
    "category_order": [],
    "category_rules": {},
    "learned_deck": {},               # 运行时从用户 .pptx 自动学出的板块顺序/固有页/分隔页/母版信息
}


def _ensure_dirs() -> None:
    os.makedirs(config.DATA_DIR, exist_ok=True)
    os.makedirs(SLIDES_EXPORT_DIR, exist_ok=True)
    os.makedirs(SLIDES_MEDIA_DIR, exist_ok=True)
    os.makedirs(SLIDES_AVATAR_DIR, exist_ok=True)
    os.makedirs(SLIDES_TEMPLATE_DIR, exist_ok=True)


def has_active_template() -> bool:
    return os.path.exists(ACTIVE_TEMPLATE_PATH) and os.path.getsize(ACTIVE_TEMPLATE_PATH) > 0


def _is_slide_hidden(slide) -> bool:
    val = (slide._element.get("show") or "").strip().lower()
    return val in ("0", "false")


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
    prof["has_template"] = has_active_template()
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
        "auto_fit_overflow",
        "shorten_when_extra_images",
        "include_commentary",
        "template_name",
        "template_slide_index",
        "export_mode",
        "keep_slides",
        "insert_after_slide",
        "keep_middle_slides",
        "auto_match_avatar",
        "slot_mappings",
        "category_order",
        "category_rules",
        "learned_deck",
    ):
        if key in patch and patch[key] is not None:
            prof[key] = patch[key]
    if isinstance(patch.get("field_mapping"), dict):
        prof["field_mapping"].update(patch["field_mapping"])
    prof["min_font_pt"] = max(14, min(28, int(prof.get("min_font_pt") or 18)))
    if prof.get("export_mode") not in ("generated_only", "keep_inherent"):
        prof["export_mode"] = "keep_inherent"
    if not isinstance(prof.get("section_presets"), list) or not prof["section_presets"]:
        prof["section_presets"] = list(DEFAULT_PROFILE["section_presets"])
    for lk in ("keep_slides", "category_order"):
        if not isinstance(prof.get(lk), list):
            prof[lk] = []
    for dk in ("slot_mappings", "category_rules", "learned_deck"):
        if not isinstance(prof.get(dk), dict):
            prof[dk] = {}

    prof.pop("has_template", None)
    _ensure_dirs()
    with open(SLIDES_PROFILE_FILE, "w", encoding="utf-8") as f:
        json.dump(prof, f, ensure_ascii=False, indent=2)
    prof["has_template"] = has_active_template()
    return prof


# ══════════════════════════════════════════════════════════════════════════════
# 母版占位符解析 & 全文档结构自动学习
# ══════════════════════════════════════════════════════════════════════════════

def _get_group_transform(grp_el) -> Tuple[float, float, float, float, float, float]:
    grpSpPr = grp_el.find(qn("p:grpSpPr"))
    if grpSpPr is None:
        return 0.0, 0.0, 0.0, 0.0, 1.0, 1.0
    xfrm = grpSpPr.find(qn("a:xfrm"))
    if xfrm is None:
        return 0.0, 0.0, 0.0, 0.0, 1.0, 1.0
    off = xfrm.find(qn("a:off"))
    ext = xfrm.find(qn("a:ext"))
    chOff = xfrm.find(qn("a:chOff"))
    chExt = xfrm.find(qn("a:chExt"))
    ox = float(off.get("x", 0)) if off is not None else 0.0
    oy = float(off.get("y", 0)) if off is not None else 0.0
    ecx = float(ext.get("cx", 1)) if ext is not None else 1.0
    ecy = float(ext.get("cy", 1)) if ext is not None else 1.0
    cox = float(chOff.get("x", 0)) if chOff is not None else 0.0
    coy = float(chOff.get("y", 0)) if chOff is not None else 0.0
    cecx = float(chExt.get("cx", ecx)) if chExt is not None else ecx
    cecy = float(chExt.get("cy", ecy)) if chExt is not None else ecy
    sx = (ecx / cecx) if cecx else 1.0
    sy = (ecy / cecy) if cecy else 1.0
    return ox, oy, cox, coy, sx, sy


def _layout_placeholder_meta(slide_layout) -> Dict[int, Dict[str, Any]]:
    """读取母版 SlideLayout 上所有占位符的提示文案、字体名与字号（按 ph.idx 索引）"""
    meta: Dict[int, Dict[str, Any]] = {}
    if slide_layout is None:
        return meta
    for ph in slide_layout.placeholders:
        try:
            pidx = int(ph.placeholder_format.idx)
            ptype = int(ph.placeholder_format.type)
        except Exception:
            continue
        prompt_txt = ""
        font_name = ""
        font_pt: Optional[float] = None
        if getattr(ph, "has_text_frame", False):
            prompt_txt = (ph.text_frame.text or "").strip()
            rpr = ph.text_frame._txBody.find(".//" + qn("a:rPr"))
            if rpr is None:
                rpr = ph.text_frame._txBody.find(".//" + qn("a:defRPr"))
            if rpr is not None:
                sz = rpr.get("sz")
                if sz and sz.isdigit():
                    font_pt = round(int(sz) / 100.0, 1)
                for tag in ("a:ea", "a:latin"):
                    el = rpr.find(qn(tag))
                    if el is not None and el.get("typeface"):
                        font_name = el.get("typeface")
                        break
        meta[pidx] = {
            "ph_idx": pidx,
            "ph_type": ptype,
            "prompt": prompt_txt,
            "font_name": font_name,
            "font_pt": font_pt,
        }
    return meta


def _collect_slide_shapes(
    shapes,
    slide_w: float,
    slide_h: float,
    layout_ph_map: Optional[Dict[int, Dict[str, Any]]] = None,
    prefix: str = "",
    tx: Tuple[float, float, float, float] = (0.0, 0.0, 1.0, 1.0),
) -> List[Dict[str, Any]]:
    """递归扫描幻灯片上所有形状，并与母版 Layout 占位符提示文本/字体关联"""
    ox_acc, oy_acc, sx_acc, sy_acc = tx
    lmap = layout_ph_map or {}
    items: List[Dict[str, Any]] = []
    for idx, sh in enumerate(shapes):
        key = f"{prefix}/s{idx}" if prefix else f"s{idx}"
        try:
            l_emu = float(sh.left or 0)
            t_emu = float(sh.top or 0)
            w_emu = float(sh.width or 0)
            h_emu = float(sh.height or 0)
        except Exception:
            l_emu = t_emu = w_emu = h_emu = 0.0

        abs_l = ox_acc + l_emu * sx_acc
        abs_t = oy_acc + t_emu * sy_acc
        abs_w = w_emu * sx_acc
        abs_h = h_emu * sy_acc

        if sh.shape_type == MSO_SHAPE_TYPE.GROUP:
            gox, goy, gcox, gcoy, gsx, gsy = _get_group_transform(sh._element)
            new_ox = ox_acc + (gox - gcox * gsx) * sx_acc
            new_oy = oy_acc + (goy - gcoy * gsy) * sy_acc
            items.extend(
                _collect_slide_shapes(sh.shapes, slide_w, slide_h, lmap, prefix=key, tx=(new_ox, new_oy, sx_acc * gsx, sy_acc * gsy))
            )
            continue

        left_pct = round(max(0.0, min(100.0, abs_l / max(slide_w, 1) * 100.0)), 1)
        top_pct = round(max(0.0, min(100.0, abs_t / max(slide_h, 1) * 100.0)), 1)
        width_pct = round(max(0.0, min(100.0, abs_w / max(slide_w, 1) * 100.0)), 1)
        height_pct = round(max(0.0, min(100.0, abs_h / max(slide_h, 1) * 100.0)), 1)

        ph_idx: Optional[int] = None
        ph_type: Optional[int] = None
        layout_prompt = ""
        layout_font = ""
        layout_pt: Optional[float] = None
        try:
            if sh.is_placeholder:
                ph_idx = int(sh.placeholder_format.idx)
                ph_type = int(sh.placeholder_format.type)
                lm = lmap.get(ph_idx) or {}
                layout_prompt = lm.get("prompt", "")
                layout_font = lm.get("font_name", "")
                layout_pt = lm.get("font_pt")
        except Exception:
            pass

        is_pic = sh.shape_type == MSO_SHAPE_TYPE.PICTURE
        is_pic_ph = ph_type == 18

        text = ""
        font_name = layout_font
        font_pt = layout_pt
        run_count = 0
        if getattr(sh, "has_text_frame", False):
            try:
                text = (sh.text_frame.text or "").strip()
                for p in sh.text_frame.paragraphs:
                    for r in p.runs:
                        if (r.text or "").strip():
                            run_count += 1
                            if r.font.name:
                                font_name = r.font.name
                            if r.font.size is not None:
                                font_pt = round(r.font.size.pt, 1)
            except Exception:
                pass

        label_text = text or layout_prompt
        low_txt = label_text.lower().strip()
        is_labeled_img_box = (
            not is_pic
            and width_pct >= 12
            and height_pct >= 15
            and low_txt in ("图片", "配图", "主图", "image", "photo", "picture", "插图", "待补充配图")
        )

        if is_pic or is_pic_ph or is_labeled_img_box:
            items.append({
                "key": key,
                "kind": "image",
                "is_pic": is_pic,
                "ph_idx": ph_idx,
                "name": getattr(sh, "name", "") or key,
                "text": label_text[:60],
                "layout_prompt": layout_prompt[:60],
                "left_pct": left_pct,
                "top_pct": top_pct,
                "width_pct": width_pct,
                "height_pct": height_pct,
                "abs_box": [int(abs_l), int(abs_t), int(abs_w), int(abs_h)],
            })
        elif getattr(sh, "has_text_frame", False) and (label_text or ph_idx is not None or (width_pct >= 8 and height_pct >= 3)):
            items.append({
                "key": key,
                "kind": "text",
                "is_pic": False,
                "ph_idx": ph_idx,
                "name": getattr(sh, "name", "") or key,
                "text": text[:120],
                "layout_prompt": layout_prompt[:80],
                "font_name": font_name,
                "font_pt": font_pt,
                "run_count": run_count,
                "left_pct": left_pct,
                "top_pct": top_pct,
                "width_pct": width_pct,
                "height_pct": height_pct,
                "abs_box": [int(abs_l), int(abs_t), int(abs_w), int(abs_h)],
            })
    return items


def suggest_slot_mapping(shapes: List[Dict[str, Any]]) -> Dict[str, str]:
    """
    结合母版 Layout 占位符提示词（layout_prompt）+ 严格从上到下几何位置，精准匹配所有槽位。
    （彻底解决之前空占位页把短标题/评价互换、或把正文误判为标题的问题）
    """
    mapping: Dict[str, str] = {
        "section_label": "",
        "card_title": "",
        "commentary": "",
        "company": "",
        "date": "",
        "page_num": "",
        "headline": "",
        "body": "",
        "lead_image": "",
        "extra_image": "",
    }
    used = set()

    # Sort text shapes strictly top-to-bottom, left-to-right so geometry fallbacks are deterministic
    text_shapes = sorted(
        [s for s in shapes if s.get("kind") == "text"],
        key=lambda s: (s.get("top_pct", 0), s.get("left_pct", 0)),
    )
    img_shapes = [s for s in shapes if s.get("kind") == "image"]

    def hint(s: Dict[str, Any]) -> str:
        return (s.get("layout_prompt") or s.get("text") or "").strip()

    def pick(role: str, pred) -> None:
        if mapping[role]:
            return
        for s in text_shapes:
            if s["key"] in used:
                continue
            if pred(s):
                mapping[role] = s["key"]
                used.add(s["key"])
                return

    # 1. Top-left header (strictly left < 20% AND top < 12%)
    pick("section_label", lambda s: s["top_pct"] < 12 and s["left_pct"] < 20 and bool(hint(s)))

    # 2. Layout prompt & explicit generic keyword matches
    pick("commentary", lambda s: any(k in hint(s) for k in ("评价", "点评", "短评", "批注", "Comment")))
    pick("company", lambda s: any(k in hint(s) for k in ("公司", "机构", "单位", "Company", "Org")) and s["left_pct"] < 35)
    pick("date", lambda s: any(k in hint(s) for k in ("日期", "时间", "Date")) or bool(re.search(r"20\d{2}[./-]\d{1,2}[./-]\d{1,2}", hint(s))))
    pick("page_num", lambda s: any(k in hint(s) for k in ("页码", "编号", "Page")) or (15 <= s["left_pct"] <= 38 and s["top_pct"] >= 75 and hint(s).isdigit()))
    pick("body", lambda s: any(k in hint(s) for k in ("内容", "正文", "摘要", "Body", "Content")) and s["left_pct"] >= 28)
    pick("headline", lambda s: any(k in hint(s) for k in ("标题", "Title", "Headline")) and s["left_pct"] >= 28 and s["top_pct"] < 35)
    pick("card_title", lambda s: any(k in hint(s) for k in ("标题", "Title")) and s["left_pct"] < 32 and s["top_pct"] >= 35)

    # 3. Clean top-to-bottom geometric fallbacks
    pick("section_label", lambda s: s["top_pct"] < 12 and s["left_pct"] < 20)
    pick("headline", lambda s: s["left_pct"] >= 28 and 10 <= s["top_pct"] <= 28 and s["width_pct"] >= 24)
    pick("body", lambda s: s["left_pct"] >= 28 and s["top_pct"] >= 20 and s["width_pct"] >= 22 and s["height_pct"] >= 20)
    pick("card_title", lambda s: s["left_pct"] < 20 and 45 <= s["top_pct"] <= 64)
    pick("commentary", lambda s: s["left_pct"] < 20 and 62 <= s["top_pct"] <= 80)
    pick("company", lambda s: s["left_pct"] < 20 and 78 <= s["top_pct"] <= 88)
    pick("date", lambda s: s["left_pct"] < 20 and s["top_pct"] >= 86)
    pick("page_num", lambda s: 15 <= s["left_pct"] <= 36 and s["top_pct"] >= 75 and s["width_pct"] <= 18)

    # 4. Images (prefer native picture placeholder in left card first)
    content_imgs = [
        s for s in img_shapes
        if not (s["top_pct"] < 14 and s["width_pct"] < 10 and s["height_pct"] < 14)
        and not (s["width_pct"] > 90 and s["height_pct"] > 90)
    ]
    content_imgs.sort(
        key=lambda s: (
            0 if s.get("ph_idx") is not None and s["left_pct"] < 35 else (1 if s["left_pct"] < 35 else 2),
            s["top_pct"],
            s["left_pct"],
        )
    )
    if content_imgs:
        mapping["lead_image"] = content_imgs[0]["key"]
    if len(content_imgs) >= 2:
        right_imgs = [s for s in content_imgs[1:] if s["left_pct"] >= 28]
        mapping["extra_image"] = right_imgs[0]["key"] if right_imgs else content_imgs[1]["key"]

    return mapping


def _extract_avatar_bank_pairs(slide, slide_w: float, slide_h: float) -> List[Dict[str, Any]]:
    """从隐藏头像库页动态配对（圆形头像图片 + 正下方昵称文本框），零硬编码人名"""
    pics = []
    texts = []
    for i, sh in enumerate(slide.shapes):
        try:
            cx = (float(sh.left) + float(sh.width) / 2.0) / max(slide_w, 1) * 100.0
            cy = (float(sh.top) + float(sh.height) / 2.0) / max(slide_h, 1) * 100.0
            wp = float(sh.width) / max(slide_w, 1) * 100.0
            hp = float(sh.height) / max(slide_h, 1) * 100.0
        except Exception:
            continue
        if sh.shape_type == MSO_SHAPE_TYPE.PICTURE and wp <= 12 and hp <= 18:
            pics.append({"idx": i, "cx": cx, "cy": cy})
        elif getattr(sh, "has_text_frame", False) and not sh.is_placeholder:
            txt = (sh.text_frame.text or "").strip()
            if txt and len(txt) <= 24:
                texts.append({"idx": i, "cx": cx, "cy": cy, "name": txt})

    pairs = []
    used_pics = set()
    for t in texts:
        best_p = None
        best_d = 999.0
        for p in pics:
            if p["idx"] in used_pics:
                continue
            # Picture sits directly above or near the nickname text
            dx = abs(p["cx"] - t["cx"])
            dy = t["cy"] - p["cy"]
            if dx <= 12.0 and -4.0 <= dy <= 16.0:
                d = math.hypot(dx, dy)
                if d < best_d:
                    best_d = d
                    best_p = p
        if best_p is not None:
            used_pics.add(best_p["idx"])
            pairs.append({"name": t["name"], "pic_idx": best_p["idx"], "text_idx": t["idx"]})
    return pairs


def _learn_deck_structure(prs: Presentation, slides_info: List[Dict[str, Any]]) -> Dict[str, Any]:
    """
    全文档自动学习：识别整份 .pptx 的固有前页、隐藏模板页、主新闻母版、
    多板块先后顺序与分隔页、中间其他母版页、尾页与隐藏头像库。
    """
    total = len(slides_info)
    if total == 0:
        return {}

    # 1. Identify primary news layout (most frequent layout among visible slides with >= 4 text shapes)
    layout_counts: Dict[str, int] = {}
    for s in slides_info:
        if not s["hidden"] and s["text_count"] >= 4 and s["layout_name"]:
            layout_counts[s["layout_name"]] = layout_counts.get(s["layout_name"], 0) + 1
    news_layout = max(layout_counts, key=lambda k: layout_counts[k]) if layout_counts else (slides_info[0]["layout_name"] or "")

    # Helper: extract top-left section header text from a slide
    def _slide_header_text(s: Dict[str, Any]) -> str:
        cands = [
            sh for sh in s["shapes"]
            if sh["kind"] == "text" and sh["top_pct"] < 12 and sh["left_pct"] < 20 and (sh.get("text") or "").strip()
        ]
        if cands:
            return cands[0]["text"].strip()
        # Fallback to layout prompt of top-left placeholder
        cands2 = [
            sh for sh in s["shapes"]
            if sh["kind"] == "text" and sh["top_pct"] < 12 and sh["left_pct"] < 20 and (sh.get("layout_prompt") or "").strip()
        ]
        return cands2[0]["layout_prompt"].strip() if cands2 else ""

    # 2. Classify visible news slides vs front/back/middle fixed slides
    news_indices = [s["index"] for s in slides_info if not s["hidden"] and s["layout_name"] == news_layout]
    first_news = news_indices[0] if news_indices else (total + 1)
    last_news = news_indices[-1] if news_indices else 0

    front_slides = [s["index"] for s in slides_info if s["index"] < first_news]
    back_slides = [s["index"] for s in slides_info if s["index"] > last_news]

    # Pick cleanest template slide for news_layout (prefer hidden slide on news_layout if exists, else first news slide)
    hidden_news_tpl = next((s["index"] for s in slides_info if s["hidden"] and s["layout_name"] == news_layout), None)
    primary_template_slide = hidden_news_tpl or (news_indices[0] if news_indices else 1)

    # 3. Walk news slides in page order to discover distinct sections + preceding divider slides
    sections: List[Dict[str, Any]] = []
    seen_sec_titles: Dict[str, int] = {}
    divider_indices = set()

    for idx_pos, sidx in enumerate(news_indices):
        s_meta = slides_info[sidx - 1]
        hdr = _slide_header_text(s_meta)
        # Strip parenthetical notes like （模板页）
        clean_hdr = re.sub(r"[（(][^）)]*[）)]", "", hdr).strip() or f"板块{len(sections) + 1}"
        if clean_hdr not in seen_sec_titles:
            # Check if the slide immediately before this new section is a non-news divider slide
            div_idx = 0
            if sidx > first_news:
                prev_s = slides_info[sidx - 2]
                if not prev_s["hidden"] and prev_s["layout_name"] != news_layout and prev_s["text_count"] <= 3:
                    div_idx = prev_s["index"]
                    divider_indices.add(div_idx)
            seen_sec_titles[clean_hdr] = len(sections)
            sections.append({
                "order": len(sections),
                "title": clean_hdr,
                "layout_name": news_layout,
                "sample_slide": sidx,
                "divider_slide": div_idx,
                "count_in_template": 1,
            })
        else:
            sections[seen_sec_titles[clean_hdr]]["count_in_template"] += 1

    # 4. Middle fixed slides (between first_news and last_news, not on news_layout, and not a section divider)
    middle_fixed_slides = [
        s["index"]
        for s in slides_info
        if first_news < s["index"] < last_news
        and not s["hidden"]
        and s["layout_name"] != news_layout
        and s["index"] not in divider_indices
    ]

    # 5. Detect hidden avatar bank slide (hidden slide with >= 4 pics & >= 4 textboxes)
    avatar_bank_slide = 0
    avatar_names: List[str] = []
    for s in reversed(slides_info):
        if s["hidden"] and s["image_count"] >= 4 and s["text_count"] >= 4:
            pairs = _extract_avatar_bank_pairs(prs.slides[s["index"] - 1], float(prs.slide_width), float(prs.slide_height))
            if len(pairs) >= 3:
                avatar_bank_slide = s["index"]
                avatar_names = [p["name"] for p in pairs]
                break

    # 6. Learn native Layout placeholder -> role mapping directly from primary news layout
    tpl_slide_meta = slides_info[primary_template_slide - 1]
    layout_slot_map = suggest_slot_mapping(tpl_slide_meta["shapes"])
    # Also map role -> placeholder idx for 100% native layout filling
    key_to_ph = {sh["key"]: sh.get("ph_idx") for sh in tpl_slide_meta["shapes"]}
    role_to_ph_idx = {
        role: key_to_ph[sk]
        for role, sk in layout_slot_map.items()
        if sk and key_to_ph.get(sk) is not None
    }

    return {
        "news_layout_name": news_layout,
        "primary_template_slide": primary_template_slide,
        "front_slides": front_slides,
        "middle_fixed_slides": middle_fixed_slides,
        "back_slides": back_slides,
        "divider_slides": sorted(divider_indices),
        "hidden_slides": [s["index"] for s in slides_info if s["hidden"]],
        "sections": sections,
        "avatar_bank_slide": avatar_bank_slide,
        "avatar_count": len(avatar_names),
        "role_to_ph_idx": role_to_ph_idx,
        "layout_slot_map": layout_slot_map,
    }


def inspect_template(pptx_path: str = ACTIVE_TEMPLATE_PATH) -> Dict[str, Any]:
    """扫描已上传的真实 .pptx 模板，返回所有页面元数据（含准确隐藏页标记）与全文档学习结构"""
    if not os.path.exists(pptx_path):
        return {"ok": True, "has_template": False, "slide_count": 0, "slides": [], "learned_deck": {}}

    prs = Presentation(pptx_path)
    slide_w = float(prs.slide_width)
    slide_h = float(prs.slide_height)
    layout_cache: Dict[str, Dict[int, Dict[str, Any]]] = {}
    slides_info: List[Dict[str, Any]] = []

    for i, slide in enumerate(prs.slides, 1):
        is_hidden = _is_slide_hidden(slide)
        lname = getattr(slide.slide_layout, "name", "") or ""
        if lname not in layout_cache:
            layout_cache[lname] = _layout_placeholder_meta(slide.slide_layout)
        shapes = _collect_slide_shapes(slide.shapes, slide_w, slide_h, layout_cache[lname])
        texts = [s["text"].replace("\n", " ").strip() for s in shapes if s["kind"] == "text" and s.get("text")]
        if not texts:
            texts = [s["layout_prompt"].replace("\n", " ").strip() for s in shapes if s["kind"] == "text" and s.get("layout_prompt")]
        summary = " · ".join(t[:24] for t in texts[:3]) if texts else "(空白/纯图页)"
        slides_info.append({
            "index": i,
            "hidden": is_hidden,
            "layout_name": lname,
            "summary": summary[:84],
            "text_count": sum(1 for s in shapes if s["kind"] == "text"),
            "image_count": sum(1 for s in shapes if s["kind"] == "image"),
            "shapes": shapes,
            "suggested_mapping": suggest_slot_mapping(shapes),
        })

    learned = _learn_deck_structure(prs, slides_info)
    prof = load_profile()
    return {
        "ok": True,
        "has_template": True,
        "template_name": prof.get("template_name") or os.path.basename(pptx_path),
        "slide_count": len(slides_info),
        "width_in": round(slide_w / 914400.0, 2),
        "height_in": round(slide_h / 914400.0, 2),
        "slides": slides_info,
        "learned_deck": learned,
    }


def _apply_learned_defaults(info: Dict[str, Any], template_name: str = "") -> Dict[str, Any]:
    """根据全文档自动学习结果，自动初始化固有页、模板页、精准槽位映射与板块预设"""
    learned = info.get("learned_deck") or {}
    slides_list = info.get("slides") or []
    prof = load_profile()

    tpl_idx = int(learned.get("primary_template_slide") or 1)
    front_slides = list(learned.get("front_slides") or [])
    mid_slides = list(learned.get("middle_fixed_slides") or [])
    back_slides = list(learned.get("back_slides") or [])
    keep_all = sorted(set(front_slides + mid_slides + back_slides))
    insert_after = max(front_slides) if front_slides else 0

    slot_mappings = dict(prof.get("slot_mappings") or {})
    if slides_list and 1 <= tpl_idx <= len(slides_list):
        slot_mappings[str(tpl_idx)] = slides_list[tpl_idx - 1]["suggested_mapping"]

    sec_titles = [s["title"] for s in (learned.get("sections") or []) if s.get("title")]
    patch: Dict[str, Any] = {
        "template_slide_index": tpl_idx,
        "export_mode": "keep_inherent" if keep_all else "generated_only",
        "keep_slides": keep_all,
        "insert_after_slide": insert_after,
        "slot_mappings": slot_mappings,
        "learned_deck": learned,
    }
    if template_name:
        patch["template_name"] = template_name
    if sec_titles:
        patch["section_presets"] = sec_titles
        patch["default_section"] = sec_titles[0]

    new_prof = save_profile(patch)
    return {**info, "profile": new_prof}


def relearn_active_template() -> Dict[str, Any]:
    """对已上传的本地 .pptx 重新执行全文档结构学习并刷新默认映射"""
    if not has_active_template():
        raise RuntimeError("尚未上传本地 .pptx 模板")
    info = inspect_template(ACTIVE_TEMPLATE_PATH)
    return _apply_learned_defaults(info)


def save_uploaded_template(raw: bytes, filename: str = "template.pptx") -> Dict[str, Any]:
    _ensure_dirs()
    if not raw or len(raw) > 200 * 1024 * 1024:
        raise RuntimeError("模板文件无效或超过 200MB 限制")
    try:
        prs = Presentation(io.BytesIO(raw))
        if len(prs.slides) == 0:
            raise RuntimeError("上传的 .pptx 中没有包含任何幻灯片页")
    except Exception as e:
        raise RuntimeError(f"无法解析 .pptx 文件，请确认是从飞书/PowerPoint 导出的标准 .pptx：{e}")

    with open(ACTIVE_TEMPLATE_PATH, "wb") as f:
        f.write(raw)

    info = inspect_template(ACTIVE_TEMPLATE_PATH)
    return _apply_learned_defaults(info, template_name=os.path.basename(filename or "template.pptx"))


def clear_uploaded_template() -> Dict[str, Any]:
    if os.path.exists(ACTIVE_TEMPLATE_PATH):
        os.remove(ACTIVE_TEMPLATE_PATH)
    prof = save_profile({"template_name": "", "keep_slides": [], "slot_mappings": {}, "learned_deck": {}})
    return {"ok": True, "profile": prof}


# ══════════════════════════════════════════════════════════════════════════════
# 头像与补传配图
# ══════════════════════════════════════════════════════════════════════════════

def save_avatar_bytes(raw: bytes, filename: str = "avatar.png") -> str:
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


# ══════════════════════════════════════════════════════════════════════════════
# 多维表格动态映射、自动对齐模板板块顺序 & AI 加工
# ══════════════════════════════════════════════════════════════════════════════

def infer_field_mapping(
    fields: List[Dict[str, Any]],
    saved_mapping: Optional[Dict[str, str]] = None,
    records: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, str]:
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
    if remaining_text and (not mapping["summary"] or not mapping["company"]):
        # Data-driven inference by average non-empty cell length (zero hardcoded private column names)
        avg_lens: Dict[str, float] = {}
        if records:
            for col in remaining_text:
                lens = []
                for r in records[:80]:
                    v = (r.get("fields") or {}).get(col)
                    if isinstance(v, list):
                        s = " ".join(str(x) for x in v if x).strip()
                    else:
                        s = str(v or "").strip()
                    if s:
                        lens.append(len(s))
                avg_lens[col] = (sum(lens) / len(lens)) if lens else 0.0
        if len(remaining_text) >= 2 and records and any(v > 0 for v in avg_lens.values()):
            ranked = sorted(remaining_text, key=lambda c: avg_lens.get(c, 0.0), reverse=True)
            if not mapping["summary"]:
                mapping["summary"] = ranked[0]
            if not mapping["company"]:
                short_cands = [c for c in reversed(ranked) if c != mapping["summary"] and avg_lens.get(c, 0.0) > 0]
                mapping["company"] = short_cands[0] if short_cands else next((c for c in reversed(ranked) if c != mapping["summary"]), "")
        else:
            if not mapping["summary"]:
                mapping["summary"] = remaining_text[0]
            if not mapping["company"] and len(remaining_text) >= 2:
                mapping["company"] = remaining_text[1]

    # Prefer a single-select (type 3) column with >= 2 options for category; if multiple, prefer non-geo/richer category
    select_fields = [f for f in fields if int(f.get("type") or 1) in (3, 4)]
    for f in fields:
        fn = f.get("field_name", "")
        ft = int(f.get("type") or 1)
        if ft == 5 and not mapping["date"]:
            mapping["date"] = fn
        elif ft == 11 and not mapping["author"]:
            mapping["author"] = fn
        elif ft == 17 and not mapping["images"]:
            mapping["images"] = fn
        elif ft == 15 and not mapping["url"]:
            mapping["url"] = fn

    if not mapping["category"] and select_fields:
        # Match against learned deck section titles if available, else pick the select column with most options
        learned_secs = (load_profile().get("learned_deck") or {}).get("sections") or []
        sec_titles = [s.get("title", "") for s in learned_secs]
        best_sf = select_fields[0]
        best_score = -1
        for sf in select_fields:
            opts = sf.get("options") or []
            score = len(opts)
            for o in opts:
                for st in sec_titles[1:]:
                    if _text_overlap_score(o, st) >= 2:
                        score += 20
            if score > best_score:
                best_score = score
                best_sf = sf
        mapping["category"] = best_sf.get("field_name", "")

    return mapping


def _text_overlap_score(a: str, b: str) -> int:
    """计算两段中文/英文短语的共同有意义字符数，用于动态匹配表格分类与 .pptx 模板板块名"""
    sa = set(re.findall(r"[\u4e00-\u9fff]|[a-z0-9]{2,}", (a or "").lower()))
    sb = set(re.findall(r"[\u4e00-\u9fff]|[a-z0-9]{2,}", (b or "").lower()))
    # Exclude overly generic words so only specific section identity matches
    stop = {"新", "闻", "报", "道", "周", "日", "一", "的", "与", "和"}
    return len((sa & sb) - stop)


def _resolve_section_for_record(
    cat_str: str,
    profile: Dict[str, Any],
) -> Tuple[int, str, int, int]:
    """
    动态决定某条记录所属的 (section_order, section_label, template_slide_idx, divider_slide_idx)：
    1. 优先遵循用户手动配置的 category_order / category_rules；
    2. 未手动配置时，自动将记录分类（或全部字段文本）与从 .pptx 学到的多板块顺序对齐，
       常规新闻自动归入第 1 板块在前，特殊/压轴板块自动归入对应后置板块并绑定原分隔页！
    """
    learned = profile.get("learned_deck") or {}
    sections = learned.get("sections") or []
    default_tpl = int(profile.get("template_slide_index") or learned.get("primary_template_slide") or 1)
    default_sec = (sections[0]["title"] if sections else "") or profile.get("default_section") or "新闻速览"

    cat_order = profile.get("category_order") or []
    cat_rules = profile.get("category_rules") or {}
    c = (cat_str or "").strip()

    # Check explicit user rule first
    rule: Dict[str, Any] = {}
    if c and c in cat_rules and isinstance(cat_rules[c], dict):
        rule = cat_rules[c]
    elif c:
        for k, v in cat_rules.items():
            if k and k in c and isinstance(v, dict):
                rule = v
                break

    # Match against learned deck sections (Section 1..K)
    matched_sec_idx = 0
    matched_sec = sections[0] if sections else {}
    if sections and c:
        best_sc = 0
        for s_i, sec in enumerate(sections):
            sc = _text_overlap_score(c, sec.get("title", ""))
            if sc >= 2 and sc > best_sc:
                best_sc = sc
                matched_sec_idx = s_i
                matched_sec = sec

    # Determine ordering rank
    if cat_order:
        rank = max(0, len(cat_order) - 1)
        for idx, oc in enumerate(cat_order):
            if oc and (c == oc or oc in c):
                rank = idx
                break
        # If user didn't put matched tail section earlier, respect cat_order
    else:
        rank = matched_sec_idx

    sec_label = (rule.get("section_label") or matched_sec.get("title") or default_sec).strip()
    tpl_idx = int(rule.get("template_slide") or default_tpl)
    div_idx = int(rule.get("divider_slide") or matched_sec.get("divider_slide") or 0)
    return rank, sec_label, tpl_idx, div_idx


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

    # Collect all select-like cell strings so secondary category columns also participate in section matching
    all_cat_hints = [_str("category")]
    for k, v in f.items():
        if k == mapping.get("category"):
            continue
        if isinstance(v, str) and 1 < len(v) <= 20 and not v.startswith("http"):
            all_cat_hints.append(v)
        elif isinstance(v, list) and v and isinstance(v[0], str):
            all_cat_hints.extend(x for x in v if len(x) <= 20)

    summary_val = _str("summary")
    company_val = _str("company")
    # Safety guard: if an obviously long paragraph was mapped to company while summary is tiny, swap them
    if len(company_val) > 60 and len(summary_val) < 35:
        summary_val, company_val = company_val, summary_val

    return {
        "record_id": rec.get("record_id", ""),
        "title": _str("title"),
        "summary": summary_val,
        "company": company_val,
        "date": _str("date"),
        "category": _str("category"),
        "category_hints": " ".join(x for x in all_cat_hints if x),
        "author": _str("author"),
        "url": _str("url"),
        "images": images,
    }


def parse_styled_runs(text: str) -> List[Tuple[str, bool, bool]]:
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
    shorten_when_extra_images: Optional[bool] = None,
    include_commentary: Optional[bool] = None,
    cancel_check: Optional[Any] = None,
) -> Dict[str, Any]:
    """
    将选中的多维表格记录批量加工为幻灯片草稿：
    - 自动结合从 .pptx 学到的全文档板块顺序进行排序（常规板块在前、压轴板块在后，并自动附带对应分隔页与板块标题）
    - 同时保留用户手动排序和单页修改能力
    """
    profile = load_profile()
    if has_active_template() and not (profile.get("learned_deck") or {}).get("sections"):
        relearn_active_template()
        profile = load_profile()

    items = [_extract_record_summary(r, mapping) for r in records]
    if not items:
        return {"ok": True, "slides": [], "used_ai": False}

    # Resolve each record's target deck section & sort cleanly by deck order (preserving chronological/date order inside each section)
    enriched = []
    for orig_i, it in enumerate(items):
        rank, sec_lbl, tpl_idx, div_idx = _resolve_section_for_record(it.get("category_hints") or it.get("category", ""), profile)
        if section_label and rank == 0:
            sec_lbl = section_label
        enriched.append({
            **it,
            "_orig_i": orig_i,
            "_rank": rank,
            "_sec_label": sec_lbl,
            "_tpl_idx": tpl_idx,
            "_div_idx": div_idx,
        })
    enriched.sort(key=lambda x: (x["_rank"], x.get("date") or "9999-99-99", x["_orig_i"]))

    api_key = config.get_api_key()
    used_ai = False
    cancelled = False
    ai_map: Dict[str, Dict[str, str]] = {}
    total_usage = {"input_tokens": 0, "output_tokens": 0, "cache_hit_tokens": 0}
    use_short_with_imgs = (
        bool(profile.get("shorten_when_extra_images", True))
        if shorten_when_extra_images is None
        else bool(shorten_when_extra_images)
    )
    want_commentary = (
        bool(profile.get("include_commentary", True))
        if include_commentary is None
        else bool(include_commentary)
    )

    async def _is_cancelled() -> bool:
        if cancel_check is None:
            return False
        try:
            return bool(await cancel_check())
        except Exception:
            return False

    if api_key:
        chunk_size = 4
        for idx in range(0, len(enriched), chunk_size):
            if await _is_cancelled():
                cancelled = True
                logger.info("Slide AI generation cancelled by client.")
                break
            chunk = enriched[idx : idx + chunk_size]

            if mode == "preserve":
                body_rule = (
                    "body_markup 必须完整保留原始 summary 文字内容（不要删减改写事实），"
                    "只在关键主语/结论处用 **加粗** 包裹，在核心数字/突破/时间节点处用 ==标红== 包裹，"
                    "重要且需要强调处可用 **==加粗标红==**；适当按自然段换行（用 \\n 分段）。"
                )
            elif use_short_with_imgs:
                body_rule = (
                    "body_markup 将新闻精炼为适合大屏 PPT 展示的高密度要点（2~4 段，每段用 \\n 分隔，可用 • 开头）："
                    "若该条 extra_images >= 1（带副图），请严格控制在 110~150 字以免图文拥挤；"
                    "若 extra_images == 0（仅主图），控制在 160~220 字。"
                    "必须使用 **加粗** 突出关键动作与结论，使用 ==标红== 突出最核心数字、型号或里程碑（每页 2~4 处标红，克制有重点）。"
                )
            else:
                body_rule = (
                    "body_markup 将新闻精炼为适合大屏 PPT 展示的 120~200 字高密度要点（2~4 段，每段用 \\n 分隔，可用 • 开头），"
                    "必须使用 **加粗** 突出关键动作与结论，使用 ==标红== 突出最核心数字、型号或里程碑（每页 2~4 处标红，克制有重点）。"
                )

            commentary_rule = (
                "3. commentary：左侧卡片一句点评（评价），12~24 字，犀利、自然、有网感或行业洞察，不要空洞套话。\n"
                if want_commentary
                else '3. commentary：留空字符串 ""（不要生成任何点评或评价文字）。\n'
            )
            sys_prompt = (
                "你是资深航天与科技演示文稿编辑。请把输入的新闻条目加工成严格 JSON 格式的幻灯片内容。\n"
                "要求：\n"
                "1. card_title：左侧卡片短标题，8~14 字，精炼吸睛，便于在原模板 23pt 字号下不换行或至多两行展示。\n"
                "2. headline：右侧大标题，10~18 字，完整概括核心事件，便于在原模板 36pt 字号下不溢出。\n"
                f"{commentary_rule}"
                f"4. {body_rule}\n"
                "5. company：机构/公司简称（若输入已有则沿用，否则从正文提炼，如 CASC、SpaceX、NASA、蓝箭航天等）。\n"
                '只输出合法 JSON（字符串内的换行必须转义为 \\n，双引号必须转义为 \\"）：'
                '{"slides": [{"id": "...", "card_title": "...", "headline": "...", "commentary": "...", "body_markup": "...", "company": "..."}]}'
            )

            async def _run_chunk(sub_chunk: List[Dict[str, Any]], sub_base: int) -> None:
                nonlocal used_ai, cancelled
                if await _is_cancelled():
                    cancelled = True
                    return
                sub_in = [
                    {
                        "id": it["record_id"] or f"row_{sub_base + j}",
                        "title": it["title"][:120],
                        "summary": it["summary"][:900],
                        "company": it["company"][:40],
                        "date": it["date"][:20],
                        "extra_images": max(0, len(it.get("images") or []) - 1),
                    }
                    for j, it in enumerate(sub_chunk)
                ]
                try:
                    raw_text, usage = await asn_ai._call_llm(
                        messages=[
                            {"role": "system", "content": sys_prompt},
                            {"role": "user", "content": json.dumps(sub_in, ensure_ascii=False)},
                        ],
                        temperature=0.35,
                        max_tokens=4000,
                        json_mode=True,
                    )
                    for k in total_usage:
                        total_usage[k] += int(usage.get(k, 0))
                    txt = (raw_text or "").strip()
                    if not txt.startswith("{"):
                        m = re.search(r"\{[\s\S]*\}", txt)
                        if m:
                            txt = m.group(0)
                    # Strip illegal unescaped control chars except standard whitespace
                    txt = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", txt)
                    parsed = json.loads(txt)
                    for s in parsed.get("slides") or []:
                        sid = str(s.get("id", ""))
                        if sid:
                            ai_map[sid] = s
                    used_ai = True
                except Exception as e:
                    if len(sub_chunk) > 1:
                        mid = len(sub_chunk) // 2
                        logger.warning(f"Slide AI chunk ({len(sub_chunk)} items) failed ({e}), splitting and retrying...")
                        await _run_chunk(sub_chunk[:mid], sub_base)
                        await _run_chunk(sub_chunk[mid:], sub_base + mid)
                    else:
                        logger.warning(f"Slide AI single item failed, using local fallback: {e}")

            await _run_chunk(chunk, idx)

        if sum(total_usage.values()) > 0:
            token_tracker.record_usage(
                total_usage["input_tokens"],
                total_usage["output_tokens"],
                duration_seconds=0,
                story_count=len(enriched),
                operation_type="slides_gen",
                cache_hit_tokens=total_usage.get("cache_hit_tokens", 0),
            )

    slides: List[Dict[str, Any]] = []
    for i, it in enumerate(enriched):
        rid = it["record_id"] or f"row_{i}"
        ai_s = ai_map.get(rid) or {}
        title_fallback = it["title"] or "未命名资讯"
        slides.append({
            "id": f"slide_{uuid.uuid4().hex[:8]}",
            "record_id": it["record_id"],
            "page_num": int(start_page or 1) + i,
            "section_label": it["_sec_label"],
            "section_order": it["_rank"],
            "divider_slide_index": it["_div_idx"],
            "category": it.get("category", ""),
            "author": it.get("author", ""),
            "template_slide_index": it["_tpl_idx"],
            "card_title": (ai_s.get("card_title") or title_fallback[:22]).strip(),
            "headline": (ai_s.get("headline") or title_fallback).strip(),
            "commentary": (ai_s.get("commentary") or "").strip() if want_commentary else "",
            "body_markup": (ai_s.get("body_markup") or it["summary"] or title_fallback).strip(),
            "company": (ai_s.get("company") or it["company"] or "").strip(),
            "date": it["date"] or datetime.now().strftime("%Y-%m-%d"),
            "images": it["images"],
            "mode": mode,
            "raw_summary": it["summary"],
            "raw_title": it["title"],
        })

    return {"ok": True, "slides": slides, "used_ai": used_ai, "cancelled": cancelled}


# ══════════════════════════════════════════════════════════════════════════════
# 图片路径解析与裁剪
# ══════════════════════════════════════════════════════════════════════════════

async def _resolve_image_path(img_ref: str) -> Optional[str]:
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


# ══════════════════════════════════════════════════════════════════════════════
# 原生母版渲染 & XML 克隆保真引擎（100% 沿用真实 .pptx 字体/渐变字色/卡片阴影）
# ══════════════════════════════════════════════════════════════════════════════

def _clone_slide(prs: Presentation, src_slide, clear_hidden: bool = True):
    new_slide = prs.slides.add_slide(src_slide.slide_layout)
    new_spTree = new_slide.shapes._spTree
    for child in list(new_spTree):
        tag = etree.QName(child).localname
        if tag not in ("nvGrpSpPr", "grpSpPr"):
            new_spTree.remove(child)

    rid_map: Dict[str, str] = {}
    for rel in src_slide.part.rels.values():
        if "notesSlide" in rel.reltype or "slideLayout" in rel.reltype:
            continue
        try:
            if rel.is_external:
                new_rid = new_slide.part.relate_to(rel.target_ref, rel.reltype, is_external=True)
            else:
                new_rid = new_slide.part.relate_to(rel.target_part, rel.reltype)
            rid_map[rel.rId] = new_rid
        except Exception as e:
            logger.debug(f"Rel clone skipped ({rel.reltype}): {e}")

    def _remap_rids(node) -> None:
        for el in node.iter():
            for attr_name, attr_val in list(el.attrib.items()):
                if attr_name.startswith(f"{{{_R_NS}}}") and attr_val in rid_map:
                    el.set(attr_name, rid_map[attr_val])

    src_csld = src_slide._element.find(qn("p:cSld"))
    new_csld = new_slide._element.find(qn("p:cSld"))
    if src_csld is not None and new_csld is not None:
        old_bg = new_csld.find(qn("p:bg"))
        if old_bg is not None:
            new_csld.remove(old_bg)
        src_bg = src_csld.find(qn("p:bg"))
        if src_bg is not None:
            bg_copy = copy.deepcopy(src_bg)
            _remap_rids(bg_copy)
            new_csld.insert(0, bg_copy)

    for child in src_slide.shapes._spTree:
        tag = etree.QName(child).localname
        if tag in ("nvGrpSpPr", "grpSpPr"):
            continue
        el_copy = copy.deepcopy(child)
        _remap_rids(el_copy)
        new_spTree.append(el_copy)

    if clear_hidden and "show" in new_slide._element.attrib:
        del new_slide._element.attrib["show"]
    elif not clear_hidden and _is_slide_hidden(src_slide):
        new_slide._element.set("show", src_slide._element.get("show", "0"))
    return new_slide


def _delete_slides_by_indices(prs: Presentation, indices_0based: List[int]) -> None:
    sldIdLst = prs.slides._sldIdLst
    entries = list(sldIdLst)
    for idx in sorted(set(indices_0based), reverse=True):
        if 0 <= idx < len(entries):
            sldId = entries[idx]
            rId = sldId.get(qn("r:id"))
            if rId:
                try:
                    prs.part.drop_rel(rId)
                except Exception:
                    pass
            sldIdLst.remove(sldId)


def _find_shape_by_key(slide, shape_key: str):
    if not shape_key:
        return None
    parts = [p for p in shape_key.split("/") if p]
    cur_shapes = slide.shapes
    target = None
    for part in parts:
        if not part.startswith("s"):
            return None
        try:
            idx = int(part[1:])
        except ValueError:
            return None
        if idx < 0 or idx >= len(cur_shapes):
            return None
        target = cur_shapes[idx]
        if target.shape_type == MSO_SHAPE_TYPE.GROUP:
            cur_shapes = target.shapes
    return target


def _find_placeholder_by_idx(slide, ph_idx: int):
    for ph in slide.placeholders:
        try:
            if int(ph.placeholder_format.idx) == int(ph_idx):
                return ph
        except Exception:
            continue
    return None


def _get_layout_proto_styles(layout_ph) -> Tuple[Any, List[Any]]:
    """从母版 SlideLayout 的对应占位符提取最权威的 <a:pPr> 与 <a:rPr>（含渐变字色、精确字体族和字号）"""
    if layout_ph is None or not getattr(layout_ph, "has_text_frame", False):
        return None, []
    txBody = layout_ph.text_frame._txBody
    tpl_pPr = None
    proto_rPrs: List[Any] = []
    for p in txBody.findall(qn("a:p")):
        if tpl_pPr is None:
            pPr = p.find(qn("a:pPr"))
            if pPr is not None:
                tpl_pPr = copy.deepcopy(pPr)
        for r in p.findall(qn("a:r")):
            rPr = r.find(qn("a:rPr"))
            if rPr is not None:
                proto_rPrs.append(copy.deepcopy(rPr))
    if not proto_rPrs:
        def_rpr = txBody.find(".//" + qn("a:defRPr"))
        if def_rpr is not None:
            rpr_el = etree.Element(qn("a:rPr"))
            for k, v in def_rpr.attrib.items():
                rpr_el.set(k, v)
            for ch in def_rpr:
                rpr_el.append(copy.deepcopy(ch))
            proto_rPrs.append(rpr_el)
    return tpl_pPr, proto_rPrs


def _estimate_wrapped_lines(text: str, width_emu: int, font_pt: float, horiz_inset_pt: float = 14.4) -> int:
    """估算纯文本在固定宽度与字号下实际折成的行数，用于多行标题时自动下移正文框避免重叠。"""
    if not text or not text.strip():
        return 0
    w_pt = max(24.0, width_emu / 12700.0 - horiz_inset_pt)
    cpl = max(3.0, w_pt / max(font_pt * 1.04, 6.0))
    total = 0
    for ln in text.splitlines():
        s = ln.strip()
        if not s:
            continue
        eff_len = sum(1.0 if ord(c) > 127 else 0.58 for c in s)
        total += max(1, math.ceil(eff_len / cpl))
    return total


def _first_run_pt(shape, fallback_pt: float) -> float:
    if shape is None or not getattr(shape, "has_text_frame", False):
        return fallback_pt
    try:
        for p in shape.text_frame.paragraphs:
            for r in p.runs:
                if r.font.size is not None:
                    return float(r.font.size.pt)
    except Exception:
        pass
    return fallback_pt


def _get_shape_box(shape, meta_box: Optional[List[int]] = None) -> List[int]:
    if meta_box and len(meta_box) == 4 and meta_box[2] > 0:
        return [int(meta_box[0]), int(meta_box[1]), int(meta_box[2]), int(meta_box[3])]
    return [int(shape.left or 0), int(shape.top or 0), int(shape.width or 0), int(shape.height or 0)]


def _set_shape_box(shape, box: List[int]) -> None:
    shape.left = Emu(int(box[0]))
    shape.top = Emu(int(box[1]))
    shape.width = Emu(int(box[2]))
    shape.height = Emu(int(box[3]))


def _estimate_text_height_emu(
    text: str,
    width_emu: int,
    font_pt: float,
    line_mult: float = 1.34,
    para_gap_mult: float = 0.28,
    horiz_inset_pt: float = 14.4,
    vert_inset_pt: float = 7.2,
) -> int:
    """估算多段纯文本（去除 ** / == 标记后）在固定宽度与字号下的实际渲染高度（EMU）。"""
    plain = re.sub(r"(\*\*|==)", "", text or "")
    lines = [ln.strip() for ln in plain.splitlines() if ln.strip()]
    if not lines:
        return int(vert_inset_pt * 12700)
    w_pt = max(24.0, width_emu / 12700.0 - horiz_inset_pt)
    cpl = max(3.0, w_pt / max(font_pt * 1.04, 6.0))
    total_lines = 0
    for ln in lines:
        eff_len = sum(1.0 if ord(c) > 127 else 0.58 for c in ln)
        total_lines += max(1, math.ceil(eff_len / cpl))
    h_pt = total_lines * font_pt * line_mult + max(0, len(lines) - 1) * (font_pt * para_gap_mult) + vert_inset_pt
    return int(h_pt * 12700)


def _set_shape_font_pt(shape, pt: float, tight_spacing: bool = False) -> None:
    """仅调整文本框内所有 <a:rPr> 的 sz 字号（可选收紧段间距），绝不改动字体族或渐变/纯色字色。"""
    if shape is None or not getattr(shape, "has_text_frame", False):
        return
    sz_val = str(int(round(pt * 100)))
    txBody = shape.text_frame._txBody
    for rpr in txBody.findall(".//" + qn("a:rPr")):
        rpr.set("sz", sz_val)
    if tight_spacing:
        for p in txBody.findall(qn("a:p")):
            pPr = p.find(qn("a:pPr"))
            if pPr is None:
                pPr = etree.Element(qn("a:pPr"))
                p.insert(0, pPr)
            for tag in ("a:spcAft", "a:spcBef"):
                old = pPr.find(qn(tag))
                if old is not None:
                    pPr.remove(old)
            spcAft = etree.SubElement(pPr, qn("a:spcAft"))
            spcPts = etree.SubElement(spcAft, qn("a:spcPts"))
            spcPts.set("val", "200")


def _estimate_fit_pt(text: str, box_w_emu: int, box_h_emu: int, orig_pt: float, min_pt: float) -> float:
    if not text or box_w_emu <= 0 or box_h_emu <= 0:
        return orig_pt
    w_pt = box_w_emu / 12700.0
    h_pt = box_h_emu / 12700.0
    lines = [ln for ln in text.splitlines() if ln.strip()] or [text]
    pt = float(orig_pt)
    while pt > min_pt:
        chars_per_line = max(4.0, (w_pt - 10.0) / (pt * 1.02))
        total_lines = 0
        for ln in lines:
            eff_len = sum(1.0 if ord(c) > 127 else 0.56 for c in ln)
            total_lines += max(1, math.ceil(eff_len / chars_per_line))
        needed_h = total_lines * pt * 1.32 + max(0, len(lines) - 1) * (pt * 0.28)
        if needed_h <= h_pt * 0.96:
            break
        pt = max(min_pt, pt - 1.0)
    return round(pt, 1)


def _set_rpr_color(rpr, hex_color: str) -> None:
    h = (hex_color or "#D93025").strip().lstrip("#").upper()
    if len(h) != 6:
        h = "D93025"
    for tag in ("a:solidFill", "a:gradFill", "a:noFill"):
        old = rpr.find(qn(tag))
        if old is not None:
            rpr.remove(old)
    sf = etree.Element(qn("a:solidFill"))
    clr = etree.SubElement(sf, qn("a:srgbClr"))
    clr.set("val", h)
    insert_pos = 0
    for i, ch in enumerate(list(rpr)):
        if etree.QName(ch).localname in ("ln",):
            insert_pos = i + 1
    rpr.insert(insert_pos, sf)


def _replace_text_preserve_format(
    shape,
    new_text: str,
    *,
    layout_ph=None,
    is_body: bool = False,
    is_split_date: bool = False,
    allow_shrink: bool = False,
    highlight_hex: str = "#D93025",
    min_font_pt: float = 20.0,
    box_override_emu: Optional[Tuple[int, int]] = None,
) -> None:
    """
    严格沿用母版占位符/原框的完整 <a:rPr>（含渐变字色、原字体族、精确字号、对齐与行距）与 <a:bodyPr>，
    只替换文案内容；默认锁定原模板字号不改动（仅当 allow_shrink=True 且正文明显溢出时才温和缩小且不低于 min_font_pt）。
    """
    if shape is None or not getattr(shape, "has_text_frame", False):
        return
    txBody = shape.text_frame._txBody
    orig_ps = txBody.findall(qn("a:p"))

    # Copy <a:bodyPr> from layout placeholder when the newly created slide placeholder has an empty one
    if layout_ph is not None and getattr(layout_ph, "has_text_frame", False):
        l_bpr = layout_ph.text_frame._txBody.find(qn("a:bodyPr"))
        cur_bpr = txBody.find(qn("a:bodyPr"))
        if l_bpr is not None and cur_bpr is not None and not cur_bpr.attrib and len(cur_bpr) == 0:
            txBody.replace(cur_bpr, copy.deepcopy(l_bpr))

    # Prefer authoritative styles from Layout placeholder if present, else from shape's own runs
    tpl_pPr, proto_rPrs = _get_layout_proto_styles(layout_ph)
    if not proto_rPrs:
        for p in orig_ps:
            if tpl_pPr is None:
                pPr = p.find(qn("a:pPr"))
                if pPr is not None:
                    tpl_pPr = copy.deepcopy(pPr)
            for r in p.findall(qn("a:r")):
                t_el = r.find(qn("a:t"))
                if t_el is not None and (t_el.text or "").strip():
                    rPr = r.find(qn("a:rPr"))
                    if rPr is not None:
                        proto_rPrs.append(copy.deepcopy(rPr))
            if not proto_rPrs:
                end_rPr = p.find(qn("a:endParaRPr"))
                if end_rPr is not None:
                    proto_rPrs.append(copy.deepcopy(end_rPr))

    base_rPr = proto_rPrs[0] if proto_rPrs else etree.Element(qn("a:rPr"))
    orig_sz = base_rPr.get("sz")
    orig_pt = (int(orig_sz) / 100.0) if (orig_sz and orig_sz.isdigit()) else (min_font_pt if is_body else 18.0)

    fitted_pt = orig_pt
    need_resize = False
    if allow_shrink and is_body and orig_pt > min_font_pt:
        box_w = box_override_emu[0] if box_override_emu else int(shape.width or 0)
        box_h = box_override_emu[1] if box_override_emu else int(shape.height or 0)
        plain_for_fit = re.sub(r"(\*\*|==)", "", new_text or "")
        fitted_pt = _estimate_fit_pt(plain_for_fit, box_w, box_h, orig_pt, float(min_font_pt))
        need_resize = abs(fitted_pt - orig_pt) >= 0.5

    for p in orig_ps:
        txBody.remove(p)

    def _make_run(txt: str, rpr_proto, bold_on: bool = False, red_on: bool = False):
        r_el = etree.Element(qn("a:r"))
        rpr = copy.deepcopy(rpr_proto)
        if need_resize:
            rpr.set("sz", str(int(round(fitted_pt * 100))))
        if bold_on or red_on:
            rpr.set("b", "1")
        if red_on:
            _set_rpr_color(rpr, highlight_hex)
        r_el.append(rpr)
        t_el = etree.SubElement(r_el, qn("a:t"))
        t_el.text = txt
        return r_el

    if is_split_date:
        yr, mmdd = _format_dot_date(new_text)
        p_el = etree.SubElement(txBody, qn("a:p"))
        if tpl_pPr is not None:
            p_el.append(copy.deepcopy(tpl_pPr))
        if len(proto_rPrs) >= 2 and etree.tostring(proto_rPrs[0]) != etree.tostring(proto_rPrs[1]):
            p_el.append(_make_run(yr, proto_rPrs[0]))
            p_el.append(_make_run(mmdd, proto_rPrs[1]))
        else:
            p_el.append(_make_run(f"{yr}{mmdd}", base_rPr))
        return

    lines = [ln.strip() for ln in (new_text or "").splitlines() if ln.strip()] or [""]
    for ln in lines:
        p_el = etree.SubElement(txBody, qn("a:p"))
        if tpl_pPr is not None:
            p_el.append(copy.deepcopy(tpl_pPr))
        if is_body:
            runs = parse_styled_runs(ln) or [(ln, False, False)]
            for chunk, is_bold, is_red in runs:
                p_el.append(_make_run(chunk, base_rPr, bold_on=is_bold, red_on=is_red))
        else:
            p_el.append(_make_run(ln, base_rPr))


def _replace_image_in_place(slide, shape, img_path: str, abs_box: Optional[List[int]] = None) -> bool:
    """
    原地替换图片框：
    - 若是原生 PICTURE 占位符（ph type=18）：优先调用 ph.insert_picture()（100% 沿用母版坐标与层级）
    - 若是已填充 <p:pic>：直接替换 blip 的 r:embed
    - 若是普通占位框：精确覆盖并清空占位文字
    """
    if shape is None or not img_path or not os.path.exists(img_path):
        return False
    w_emu = abs_box[2] if (abs_box and len(abs_box) == 4 and abs_box[2] > 0) else int(shape.width or Inches(3.5))
    h_emu = abs_box[3] if (abs_box and len(abs_box) == 4 and abs_box[3] > 0) else int(shape.height or Inches(2.4))
    fitted = _prepare_fitted_image_bytes(img_path, w_emu / 914400.0, h_emu / 914400.0, cover=True)
    if not fitted:
        return False

    # Native PicturePlaceholder.insert_picture
    try:
        if shape.is_placeholder and int(shape.placeholder_format.type) == 18 and hasattr(shape, "insert_picture"):
            shape.insert_picture(fitted)
            return True
    except Exception as e:
        logger.debug(f"Native insert_picture fallback: {e}")
        fitted.seek(0)

    if shape.shape_type == MSO_SHAPE_TYPE.PICTURE:
        blip = shape._element.find(".//" + qn("a:blip"))
        if blip is not None:
            _, new_rid = slide.part.get_or_add_image_part(fitted)
            blip.set(qn("r:embed"), new_rid)
            srcRect = shape._element.find(".//" + qn("a:srcRect"))
            if srcRect is not None:
                for a in ("l", "t", "r", "b"):
                    if a in srcRect.attrib:
                        del srcRect.attrib[a]
            return True

    l_emu = abs_box[0] if (abs_box and len(abs_box) == 4) else int(shape.left or 0)
    t_emu = abs_box[1] if (abs_box and len(abs_box) == 4) else int(shape.top or 0)
    slide.shapes.add_picture(fitted, Emu(l_emu), Emu(t_emu), width=Emu(w_emu), height=Emu(h_emu))
    if getattr(shape, "has_text_frame", False):
        try:
            shape.text_frame.clear()
        except Exception:
            pass
    return True


def _attach_author_from_avatar_bank(
    prs: Presentation,
    target_slide,
    bank_slide,
    bank_pairs: List[Dict[str, Any]],
    author_hint: str,
) -> bool:
    """从原文档隐藏头像库匹配录入人昵称，将其原版头像与名字样式克隆到右上角"""
    if not author_hint or not bank_pairs or bank_slide is None:
        return False
    ah = author_hint.strip().lower()
    matched = None
    for p in bank_pairs:
        nm = p["name"].strip().lower()
        if nm == ah or ah in nm or nm in ah:
            matched = p
            break
    if not matched:
        return False

    try:
        pic_sh = bank_slide.shapes[matched["pic_idx"]]
        txt_sh = bank_slide.shapes[matched["text_idx"]]
        # Clone picture blob cleanly to top-right
        blob = pic_sh.image.blob
        pic_w = int(prs.slide_width * 0.048)
        pic_h = int(prs.slide_height * 0.086)
        pic_l = int(prs.slide_width * 0.932)
        pic_t = int(prs.slide_height * 0.014)
        new_pic = target_slide.shapes.add_picture(io.BytesIO(blob), Emu(pic_l), Emu(pic_t), width=Emu(pic_w), height=Emu(pic_h))
        # Preserve circular/preset geometry clip from original avatar pic if present
        orig_geom = pic_sh._element.find(".//" + qn("a:prstGeom"))
        new_spPr = new_pic._element.find(qn("p:spPr"))
        if orig_geom is not None and new_spPr is not None:
            old_g = new_spPr.find(qn("a:prstGeom"))
            if old_g is not None:
                new_spPr.remove(old_g)
            new_spPr.append(copy.deepcopy(orig_geom))

        # Clone nickname textbox XML and position cleanly to left of avatar
        txt_copy = copy.deepcopy(txt_sh._element)
        xfrm = txt_copy.find(".//" + qn("a:xfrm"))
        if xfrm is not None:
            off = xfrm.find(qn("a:off"))
            ext = xfrm.find(qn("a:ext"))
            tw = int(prs.slide_width * 0.14)
            th = int(prs.slide_height * 0.045)
            if ext is not None:
                ext.set("cx", str(tw))
                ext.set("cy", str(th))
            if off is not None:
                off.set("x", str(pic_l - tw - int(prs.slide_width * 0.008)))
                off.set("y", str(pic_t + int(pic_h * 0.25)))
        # Right-align the cloned name so it sits flush next to the avatar
        for pPr in txt_copy.findall(".//" + qn("a:pPr")):
            pPr.set("algn", "r")
        target_slide.shapes._spTree.append(txt_copy)
        return True
    except Exception as e:
        logger.debug(f"Avatar bank attach skipped: {e}")
        return False


async def _build_pptx_from_real_template(
    slides_data: List[Dict[str, Any]],
    profile: Dict[str, Any],
    deck_title: str,
    auto_fit: Optional[bool] = None,
) -> Dict[str, Any]:
    """
    基于真实 .pptx 模板的原生母版（SlideLayout）+ 全文档结构渲染：
    - 100% 继承母版原生字体族、渐变/纯色字色、阴影卡片与分隔线
    - 自动保留原文档勾选的固有前页（含隐藏页 show="false"）、中间页、原分隔页与固有尾页
    - 不携带旧新闻页的残余图片与作者名，文件体积清爽
    """
    prs = Presentation(ACTIVE_TEMPLATE_PATH)
    orig_count = len(prs.slides)
    if orig_count == 0:
        raise RuntimeError("本地模板为空，请重新上传 .pptx 模板")

    tpl_info = inspect_template(ACTIVE_TEMPLATE_PATH)
    tpl_slides_meta = {s["index"]: s for s in (tpl_info.get("slides") or [])}
    learned = tpl_info.get("learned_deck") or profile.get("learned_deck") or {}

    default_tpl_idx = max(1, min(orig_count, int(profile.get("template_slide_index") or learned.get("primary_template_slide") or 1)))
    slot_mappings = profile.get("slot_mappings") or {}
    cat_rules = profile.get("category_rules") or {}
    highlight_hex = profile.get("highlight_color") or "#D93025"
    min_font_pt = float(profile.get("min_font_pt") or 18)
    use_auto_fit = bool(profile.get("auto_fit_overflow", True)) if auto_fit is None else bool(auto_fit)
    auto_match_avatar = bool(profile.get("auto_match_avatar", True))
    warnings: List[Dict[str, Any]] = []

    export_mode = profile.get("export_mode") or "keep_inherent"
    keep_slides_raw = sorted({int(x) for x in (profile.get("keep_slides") or []) if 1 <= int(x) <= orig_count})
    insert_after = int(profile.get("insert_after_slide") or 0)
    middle_fixed_set = set(learned.get("middle_fixed_slides") or [])
    keep_middle = bool(profile.get("keep_middle_slides", True))

    # Prepare avatar bank if present
    bank_idx = int(learned.get("avatar_bank_slide") or 0)
    bank_slide = prs.slides[bank_idx - 1] if (1 <= bank_idx <= orig_count) else None
    bank_pairs = _extract_avatar_bank_pairs(bank_slide, float(prs.slide_width), float(prs.slide_height)) if bank_slide else []

    orig_slides_map = {i: prs.slides[i - 1] for i in range(1, orig_count + 1)}
    orig_sld_ids = list(prs.slides._sldIdLst)[:orig_count]

    # Group generated slides into pre-middle (Section 0) vs post-middle (Section >= 1)
    # so middle inherent slides (e.g. highlight placeholders on Layout 02) sit cleanly in their original position!
    primary_sec_ids: List[Any] = []
    tail_sec_ids: List[Any] = []
    inserted_dividers = set()

    for idx, s in enumerate(slides_data):
        cat = (s.get("category") or "").strip()
        c_rule = {}
        if cat and cat in cat_rules and isinstance(cat_rules[cat], dict):
            c_rule = cat_rules[cat]

        sec_order = int(s.get("section_order") or 0)
        div_idx = int(s.get("divider_slide_index") or c_rule.get("divider_slide") or 0)
        target_bucket = tail_sec_ids if (sec_order > 0 or div_idx > 0) else primary_sec_ids

        # Clone original section divider slide once right before entering that section
        if div_idx and 1 <= div_idx <= orig_count and div_idx not in inserted_dividers:
            _clone_slide(prs, orig_slides_map[div_idx], clear_hidden=True)
            target_bucket.append(prs.slides._sldIdLst[-1])
            inserted_dividers.add(div_idx)

        tpl_idx = int(s.get("template_slide_index") or c_rule.get("template_slide") or default_tpl_idx)
        if tpl_idx < 1 or tpl_idx > orig_count:
            tpl_idx = default_tpl_idx

        src_slide = orig_slides_map[tpl_idx]
        src_layout = src_slide.slide_layout
        meta = tpl_slides_meta.get(tpl_idx) or {}
        smap = dict(meta.get("suggested_mapping") or {})
        if isinstance(slot_mappings.get(str(tpl_idx)), dict):
            for k, v in slot_mappings[str(tpl_idx)].items():
                if v:
                    smap[k] = v

        shape_meta_by_key = {sh["key"]: sh for sh in (meta.get("shapes") or [])}
        # Determine whether this template slide is driven by native SlideLayout placeholders
        role_to_ph_idx: Dict[str, int] = {}
        for role, sk in smap.items():
            sh_m = shape_meta_by_key.get(sk) or {}
            if sh_m.get("ph_idx") is not None:
                role_to_ph_idx[role] = int(sh_m["ph_idx"])

        use_native_layout = len(role_to_ph_idx) >= 4
        if use_native_layout:
            # Clean native slide directly from the authentic SlideLayout (zero old news clutter!)
            new_slide = prs.slides.add_slide(src_layout)
        else:
            new_slide = _clone_slide(prs, src_slide, clear_hidden=True)
        target_bucket.append(prs.slides._sldIdLst[-1])

        def _get_target_and_layout_ph(role: str):
            pidx = role_to_ph_idx.get(role)
            if use_native_layout and pidx is not None:
                return _find_placeholder_by_idx(new_slide, pidx), _find_placeholder_by_idx(src_layout, pidx)
            sk = smap.get(role, "")
            sh = _find_shape_by_key(new_slide, sk) if sk else None
            lph = None
            if sh is not None and getattr(sh, "is_placeholder", False):
                try:
                    lph = _find_placeholder_by_idx(src_layout, int(sh.placeholder_format.idx))
                except Exception:
                    pass
            return sh, lph

        # Resolve slide images
        img_refs: List[str] = [x for x in (s.get("images") or []) if isinstance(x, str) and x.strip()]
        resolved_paths: List[str] = []
        for ref in img_refs[:4]:
            p = await _resolve_image_path(ref)
            if p:
                resolved_paths.append(p)

        # Fill all text slots inheriting exact Layout <a:rPr> (gradient blue, Noto Sans SC, etc.)
        text_assignments = [
            ("section_label", (s.get("section_label") or "").strip(), False, False),
            ("card_title", (s.get("card_title") or s.get("headline") or "").strip(), False, False),
            ("headline", (s.get("headline") or s.get("card_title") or "").strip(), False, False),
            ("commentary", (s.get("commentary") or "").strip(), False, False),
            ("company", (s.get("company") or "").strip(), False, False),
            ("date", (s.get("date") or "").strip(), False, True),
            ("page_num", str(s.get("page_num") if s.get("page_num") is not None else (idx + 1)), False, False),
        ]
        for role, val, is_b, is_dt in text_assignments:
            sh, lph = _get_target_and_layout_ph(role)
            if sh is None:
                continue
            if role == "section_label" and not val:
                continue
            sk = smap.get(role, "")
            ab = (shape_meta_by_key.get(sk) or {}).get("abs_box")
            _replace_text_preserve_format(
                sh,
                val,
                layout_ph=lph,
                is_body=is_b,
                is_split_date=is_dt,
                highlight_hex=highlight_hex,
                min_font_pt=min_font_pt,
                box_override_emu=(ab[2], ab[3]) if ab else None,
            )

        # Lead image inside native picture placeholder
        lead_sh, _ = _get_target_and_layout_ph("lead_image")
        if resolved_paths and lead_sh is not None:
            lead_ab = (shape_meta_by_key.get(smap.get("lead_image", "")) or {}).get("abs_box")
            _replace_image_in_place(new_slide, lead_sh, resolved_paths[0], abs_box=lead_ab)

        # Extra images (2nd..4th)
        extra_paths = resolved_paths[1:4]
        ex_sh, _ = _get_target_and_layout_ph("extra_image")
        extra_placed_in_slot = False
        if extra_paths and ex_sh is not None:
            ex_ab = (shape_meta_by_key.get(smap.get("extra_image", "")) or {}).get("abs_box")
            extra_placed_in_slot = _replace_image_in_place(new_slide, ex_sh, extra_paths[0], abs_box=ex_ab)

        slide_page_num = s.get("page_num") if s.get("page_num") is not None else (idx + 1)
        slide_id_str = str(s.get("id") or "")

        # Left card zero-collision safety valve (keeps exact template font family & native size unless overflowing; floor = min_font_pt)
        ct_sh, _ = _get_target_and_layout_ph("card_title")
        cm_sh, _ = _get_target_and_layout_ph("commentary")
        co_sh, _ = _get_target_and_layout_ph("company")
        dt_sh, _ = _get_target_and_layout_ph("date")
        ct_text = (s.get("card_title") or s.get("headline") or "").strip()
        cm_text = (s.get("commentary") or "").strip()
        co_text = (s.get("company") or "").strip()
        co_box = _get_shape_box(co_sh, (shape_meta_by_key.get(smap.get("company", "")) or {}).get("abs_box")) if co_sh is not None else None
        dt_box = _get_shape_box(dt_sh, (shape_meta_by_key.get(smap.get("date", "")) or {}).get("abs_box")) if dt_sh is not None else None

        if use_auto_fit and co_sh is not None and co_text and co_box and dt_box:
            co_pt = _first_run_pt(co_sh, 23.0)
            co_avail_h = max(int(Inches(0.32)), dt_box[1] - co_box[1] - int(3.0 * 12700))
            while co_pt > min_font_pt and _estimate_text_height_emu(co_text, co_box[2], co_pt, line_mult=1.24, vert_inset_pt=4.0) > co_avail_h:
                co_pt = max(min_font_pt, co_pt - 1.0)
            if co_pt < _first_run_pt(co_sh, 23.0):
                _set_shape_font_pt(co_sh, co_pt)

        if ct_sh is not None and ct_text:
            ct_box = _get_shape_box(ct_sh, (shape_meta_by_key.get(smap.get("card_title", "")) or {}).get("abs_box"))
            ct_pt = _first_run_pt(ct_sh, 23.0)
            ct_lines = _estimate_wrapped_lines(ct_text, ct_box[2], ct_pt)
            if cm_sh is not None and cm_text:
                cm_box = _get_shape_box(cm_sh, (shape_meta_by_key.get(smap.get("commentary", "")) or {}).get("abs_box"))
                cm_bottom_limit = (co_box[1] - int(6.0 * 12700)) if co_box else (cm_box[1] + cm_box[3])
                cm_pt = _first_run_pt(cm_sh, 20.0)
                if use_auto_fit and ct_lines > 2:
                    while ct_pt > min_font_pt and _estimate_wrapped_lines(ct_text, ct_box[2], ct_pt) > 2:
                        ct_pt = max(min_font_pt, ct_pt - 1.0)
                    if ct_pt < _first_run_pt(ct_sh, 23.0):
                        _set_shape_font_pt(ct_sh, ct_pt)
                    ct_lines = _estimate_wrapped_lines(ct_text, ct_box[2], ct_pt)
                if ct_lines > 1:
                    needed_ct_h = int((ct_lines * ct_pt * 1.26 + 6.0) * 12700)
                    if needed_ct_h > ct_box[3]:
                        _set_shape_box(ct_sh, [ct_box[0], ct_box[1], ct_box[2], needed_ct_h])
                        new_cm_top = max(cm_box[1], ct_box[1] + needed_ct_h + int(4.0 * 12700))
                        cm_avail_h = max(int(Inches(0.32)), cm_bottom_limit - new_cm_top)
                        if use_auto_fit:
                            while cm_pt > min_font_pt and _estimate_text_height_emu(cm_text, cm_box[2], cm_pt, line_mult=1.26) > cm_avail_h:
                                cm_pt = max(min_font_pt, cm_pt - 1.0)
                            if cm_pt < _first_run_pt(cm_sh, 20.0):
                                _set_shape_font_pt(cm_sh, cm_pt)
                        _set_shape_box(cm_sh, [cm_box[0], new_cm_top, cm_box[2], cm_avail_h])
                        if use_auto_fit and _estimate_text_height_emu(cm_text, cm_box[2], cm_pt, line_mult=1.26) > cm_avail_h + int(6.0 * 12700):
                            warnings.append({
                                "slide_id": slide_id_str,
                                "page_num": slide_page_num,
                                "reason": f"左卡点评较长，在 {int(min_font_pt)}pt 下接近公司名，建议缩短点评",
                            })
                elif use_auto_fit:
                    cm_avail_h = max(int(Inches(0.32)), cm_bottom_limit - cm_box[1])
                    while cm_pt > min_font_pt and _estimate_text_height_emu(cm_text, cm_box[2], cm_pt, line_mult=1.26) > cm_avail_h:
                        cm_pt = max(min_font_pt, cm_pt - 1.0)
                    if cm_pt < _first_run_pt(cm_sh, 20.0):
                        _set_shape_font_pt(cm_sh, cm_pt)

        # Right column zero-collision solver: hybrid headline (1-2 lines lock 36pt; 3+ lines shrink to 30-32pt) + body (floor min_font_pt) + extra images strictly below actual rendered text bottom
        body_sh, body_lph = _get_target_and_layout_ph("body")
        body_ab = list((shape_meta_by_key.get(smap.get("body", "")) or {}).get("abs_box") or [0, 0, 0, 0])
        slide_bottom = int(prs.slide_height) - int(Inches(0.32))
        extra_to_show = list(extra_paths) if (extra_paths and not extra_placed_in_slot) else []
        actual_body_h = 0

        if body_sh is not None:
            if body_ab[2] == 0:
                body_ab = [int(body_sh.left or 0), int(body_sh.top or 0), int(body_sh.width or 0), int(body_sh.height or 0)]
            hl_sh, _ = _get_target_and_layout_ph("headline")
            hl_text = (s.get("headline") or s.get("card_title") or "").strip()
            if hl_sh is not None and hl_text:
                hl_box = _get_shape_box(hl_sh, (shape_meta_by_key.get(smap.get("headline", "")) or {}).get("abs_box"))
                orig_hl_pt = _first_run_pt(hl_sh, 36.0)
                hl_pt = orig_hl_pt
                hl_lines = _estimate_wrapped_lines(hl_text, hl_box[2], hl_pt)
                if use_auto_fit and hl_lines > 2:
                    for cand_pt in (34.0, 32.0, 30.0):
                        if cand_pt >= orig_hl_pt:
                            continue
                        hl_pt = cand_pt
                        hl_lines = _estimate_wrapped_lines(hl_text, hl_box[2], hl_pt)
                        if hl_lines <= 2:
                            break
                    if hl_pt < orig_hl_pt:
                        _set_shape_font_pt(hl_sh, hl_pt)
                if hl_lines > 1:
                    needed_hl_h = int((hl_lines * hl_pt * 1.28 + 10.0) * 12700)
                    if needed_hl_h > hl_box[3]:
                        _set_shape_box(hl_sh, [hl_box[0], hl_box[1], hl_box[2], needed_hl_h])
                        min_bd_top = hl_box[1] + needed_hl_h + int(6.0 * 12700)
                        max_bd_top = slide_bottom - int(Inches(1.6))
                        new_bd_top = min(max_bd_top, max(body_ab[1], min_bd_top))
                        if new_bd_top > body_ab[1]:
                            body_ab[1] = new_bd_top

            body_text = (s.get("body_markup") or "").strip()
            _replace_text_preserve_format(
                body_sh,
                body_text,
                layout_ph=body_lph,
                is_body=True,
                allow_shrink=False,
                highlight_hex=highlight_hex,
                min_font_pt=min_font_pt,
                box_override_emu=(body_ab[2], body_ab[3]) if body_ab[2] > 0 else None,
            )

            orig_bd_pt = _first_run_pt(body_sh, 20.0)
            chosen_pt = orig_bd_pt
            tight_sp = False
            total_avail_h = max(int(Inches(1.2)), slide_bottom - body_ab[1])
            img_gap = int(Inches(0.14))
            pref_img_h = int(Inches(1.45))
            min_img_h = int(Inches(1.10))

            if use_auto_fit:
                cand_pts: List[float] = []
                cur_p = orig_bd_pt
                while cur_p > min_font_pt:
                    cand_pts.append(round(cur_p, 1))
                    cur_p = max(min_font_pt, cur_p - 1.0)
                cand_pts.append(round(min(orig_bd_pt, min_font_pt), 1))

                def _try_fit(max_h: int) -> Tuple[bool, float, bool, int]:
                    for cp in cand_pts:
                        eh = _estimate_text_height_emu(body_text, body_ab[2], cp, line_mult=1.34, para_gap_mult=0.28)
                        if eh <= max_h:
                            return True, cp, False, eh
                    # Try slightly tighter line/paragraph spacing at the floor font size
                    eh_t = _estimate_text_height_emu(body_text, body_ab[2], cand_pts[-1], line_mult=1.24, para_gap_mult=0.14)
                    return (eh_t <= max_h), cand_pts[-1], True, eh_t

                if extra_to_show:
                    ok_pref, cp, tsp, eh = _try_fit(max(int(Inches(0.9)), total_avail_h - img_gap - pref_img_h))
                    if ok_pref:
                        chosen_pt, tight_sp, actual_body_h = cp, tsp, eh
                    else:
                        ok_min, cp, tsp, eh = _try_fit(max(int(Inches(0.9)), total_avail_h - img_gap - min_img_h))
                        if ok_min:
                            chosen_pt, tight_sp, actual_body_h = cp, tsp, eh
                        else:
                            # Cannot fit extra images without overlapping text at min_font_pt -> drop extra images first to protect text
                            dropped_cnt = len(extra_to_show)
                            extra_to_show = []
                            warnings.append({
                                "slide_id": slide_id_str,
                                "page_num": slide_page_num,
                                "reason": f"正文在 {int(min_font_pt)}pt 下占用较高，已自动隐藏 {dropped_cnt} 张副图以防压字",
                            })
                            ok_txt, cp, tsp, eh = _try_fit(total_avail_h)
                            chosen_pt, tight_sp, actual_body_h = cp, tsp, eh
                            if not ok_txt:
                                warnings.append({
                                    "slide_id": slide_id_str,
                                    "page_num": slide_page_num,
                                    "reason": f"正文在 {int(min_font_pt)}pt 下仍可能超出底边，建议单页 AI 精炼",
                                })
                else:
                    ok_txt, cp, tsp, eh = _try_fit(total_avail_h)
                    chosen_pt, tight_sp, actual_body_h = cp, tsp, eh
                    if not ok_txt:
                        warnings.append({
                            "slide_id": slide_id_str,
                            "page_num": slide_page_num,
                            "reason": f"正文较长，在 {int(min_font_pt)}pt 下仍可能超出底边，建议单页 AI 精炼",
                        })

                if chosen_pt < orig_bd_pt or tight_sp:
                    _set_shape_font_pt(body_sh, chosen_pt, tight_spacing=tight_sp)
            else:
                actual_body_h = _estimate_text_height_emu(body_text, body_ab[2], orig_bd_pt)

            body_ab[3] = min(total_avail_h, max(int(Inches(0.8)), actual_body_h))
            _set_shape_box(body_sh, body_ab)

        # Extra supporting images strictly placed below the ACTUAL rendered body text bottom (never overlapping text!)
        if extra_to_show:
            row_l = body_ab[0] if body_ab[0] > 0 else int(prs.slide_width * 0.323)
            row_w = body_ab[2] if body_ab[2] > 0 else int(prs.slide_width * 0.65)
            row_t = (body_ab[1] + max(actual_body_h, int(Inches(0.6))) + int(Inches(0.14))) if body_ab[1] > 0 else int(prs.slide_height * 0.64)
            avail_h = slide_bottom - row_t
            if avail_h >= int(Inches(1.05)):
                avail_h = min(avail_h, int(Inches(2.65)))
                n_ex = len(extra_to_show)
                gap = int(Inches(0.16))
                slot_w = max(int(Inches(1.2)), (row_w - gap * (n_ex - 1)) // n_ex)
                for ei, ep in enumerate(extra_to_show):
                    fitted_ex = _prepare_fitted_image_bytes(ep, slot_w / 914400.0, avail_h / 914400.0, cover=True)
                    if fitted_ex:
                        new_slide.shapes.add_picture(
                            fitted_ex,
                            Emu(row_l + ei * (slot_w + gap)),
                            Emu(row_t),
                            width=Emu(slot_w),
                            height=Emu(avail_h),
                        )

        # Optional: attach contributor's exact avatar + name from hidden avatar bank
        if auto_match_avatar and bank_pairs:
            author_name = (s.get("author") or profile.get("creator_name") or "").strip()
            if author_name:
                _attach_author_from_avatar_bank(prs, new_slide, bank_slide, bank_pairs, author_name)

    # Assemble final slide order cleanly (preserving hidden show="false" on all kept original slides!)
    sldIdLst = prs.slides._sldIdLst
    if export_mode == "keep_inherent" and keep_slides_raw:
        effective_keep = [i for i in keep_slides_raw if keep_middle or i not in middle_fixed_set]
        keep_set = set(effective_keep)
        front_ids = [orig_sld_ids[i - 1] for i in effective_keep if i <= insert_after]
        mid_ids = [orig_sld_ids[i - 1] for i in effective_keep if i > insert_after and i in middle_fixed_set]
        back_ids = [orig_sld_ids[i - 1] for i in effective_keep if i > insert_after and i not in middle_fixed_set]

        drop_indices = [i - 1 for i in range(1, orig_count + 1) if i not in keep_set]
        _delete_slides_by_indices(prs, drop_indices)
        desired = front_ids + primary_sec_ids + mid_ids + tail_sec_ids + back_ids
        for el in list(sldIdLst):
            sldIdLst.remove(el)
        for el in desired:
            sldIdLst.append(el)
    else:
        _delete_slides_by_indices(prs, list(range(orig_count)))

    file_id = f"deck_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
    raw_title = (deck_title or "").strip()
    if not raw_title or raw_title == "NewsSlides":
        tpl_nm = (profile.get("template_name") or "").strip()
        if tpl_nm:
            stem = re.sub(r"\.pptx$", "", tpl_nm, flags=re.IGNORECASE).strip()
            stem = re.sub(r"\s*\(\d+\)\s*$", "", stem).strip()
            raw_title = stem or "NewsSlides"
    safe_title = re.sub(r'[\\/:*?"<>|]+', "_", raw_title)[:50] or "NewsSlides"
    out_path = os.path.join(SLIDES_EXPORT_DIR, f"{file_id}.pptx")
    prs.save(out_path)
    return {
        "ok": True,
        "used_real_template": True,
        "file_id": file_id,
        "filename": f"{safe_title}.pptx",
        "path": out_path,
        "slide_count": len(prs.slides),
        "size_mb": round(os.path.getsize(out_path) / (1024 * 1024), 2),
        "download_url": f"/api/slides/download/{file_id}?name={safe_title}.pptx",
        "warnings": warnings,
    }


async def build_pptx(
    slides_data: List[Dict[str, Any]],
    deck_title: str = "NewsSlides",
    auto_fit: Optional[bool] = None,
) -> Dict[str, Any]:
    if not slides_data:
        raise RuntimeError("请先至少添加 1 页幻灯片")
    _ensure_dirs()
    profile = load_profile()
    if has_active_template():
        return await _build_pptx_from_real_template(slides_data, profile, deck_title, auto_fit=auto_fit)

    # Generic fallback when no .pptx template has been uploaded yet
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
        fill = slide.background.fill
        fill.solid()
        fill.fore_color.rgb = RGBColor(255, 255, 255)

        sec_label = (s.get("section_label") or profile.get("default_section") or "新闻速览").strip()
        tb_sec = slide.shapes.add_textbox(Inches(0.42), Inches(0.20), Inches(6.0), Inches(0.56))
        r_sec = tb_sec.text_frame.paragraphs[0].add_run()
        r_sec.text = sec_label
        r_sec.font.name = font_name
        r_sec.font.size = Pt(24)
        r_sec.font.bold = True
        r_sec.font.color.rgb = accent

        if avatar_raw:
            slide.shapes.add_picture(io.BytesIO(avatar_raw), Inches(12.46), Inches(0.24), width=Inches(0.45), height=Inches(0.45))
        if creator_name:
            name_right = 12.36 if avatar_raw else 12.90
            tb_au = slide.shapes.add_textbox(Inches(name_right - 3.2), Inches(0.28), Inches(3.2), Inches(0.40))
            p_au = tb_au.text_frame.paragraphs[0]
            p_au.alignment = PP_ALIGN.RIGHT
            r_au = p_au.add_run()
            r_au.text = creator_name
            r_au.font.name = font_name
            r_au.font.size = Pt(15)
            r_au.font.color.rgb = muted

        line = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(0.42), Inches(0.84), Inches(12.49), Inches(0.025))
        line.fill.solid()
        line.fill.fore_color.rgb = ink
        line.line.fill.background()

        card_l, card_t, card_w, card_h = 0.42, 1.06, 4.05, 6.06
        card = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(card_l), Inches(card_t), Inches(card_w), Inches(card_h))
        card.adjustments[0] = 0.03
        card.fill.solid()
        card.fill.fore_color.rgb = RGBColor(255, 255, 255)
        card.line.color.rgb = RGBColor(226, 230, 238)

        img_refs = [x for x in (s.get("images") or []) if isinstance(x, str) and x.strip()]
        resolved_paths = []
        for ref in img_refs[:4]:
            p = await _resolve_image_path(ref)
            if p:
                resolved_paths.append(p)

        img_l, img_t, img_w, img_h = card_l + 0.18, card_t + 0.18, card_w - 0.36, 2.52
        if resolved_paths:
            fitted = _prepare_fitted_image_bytes(resolved_paths[0], img_w, img_h, cover=True)
            if fitted:
                slide.shapes.add_picture(fitted, Inches(img_l), Inches(img_t), width=Inches(img_w), height=Inches(img_h))

        tb_ct = slide.shapes.add_textbox(Inches(img_l), Inches(card_t + 2.84), Inches(img_w), Inches(0.86))
        tb_ct.text_frame.word_wrap = True
        r_ct = tb_ct.text_frame.paragraphs[0].add_run()
        r_ct.text = (s.get("card_title") or s.get("headline") or "").strip()
        r_ct.font.name = font_name
        r_ct.font.size = Pt(18)
        r_ct.font.bold = True
        r_ct.font.color.rgb = accent

        tb_hl = slide.shapes.add_textbox(Inches(4.82), Inches(1.06), Inches(8.09), Inches(0.96))
        tb_hl.text_frame.word_wrap = True
        r_hl = tb_hl.text_frame.paragraphs[0].add_run()
        r_hl.text = (s.get("headline") or "").strip()
        r_hl.font.name = font_name
        r_hl.font.size = Pt(26)
        r_hl.font.bold = True
        r_hl.font.color.rgb = ink

        tb_bd = slide.shapes.add_textbox(Inches(4.82), Inches(2.08), Inches(8.09), Inches(4.9))
        tb_bd.text_frame.word_wrap = True
        lines = [ln.strip() for ln in (s.get("body_markup") or "").splitlines() if ln.strip()] or [""]
        for li, line_str in enumerate(lines):
            p = tb_bd.text_frame.paragraphs[0] if li == 0 else tb_bd.text_frame.add_paragraph()
            for chunk, is_bold, is_red in parse_styled_runs(line_str):
                run = p.add_run()
                run.text = chunk
                run.font.name = font_name
                run.font.size = Pt(min_pt)
                run.font.bold = bool(is_bold or is_red)
                run.font.color.rgb = red if is_red else ink

    file_id = f"deck_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
    raw_title = (deck_title or "").strip()
    if not raw_title or raw_title == "NewsSlides":
        tpl_nm = (profile.get("template_name") or "").strip()
        if tpl_nm:
            stem = re.sub(r"\.pptx$", "", tpl_nm, flags=re.IGNORECASE).strip()
            stem = re.sub(r"\s*\(\d+\)\s*$", "", stem).strip()
            raw_title = stem or "NewsSlides"
    safe_title = re.sub(r'[\\/:*?"<>|]+', "_", raw_title)[:50] or "NewsSlides"
    out_path = os.path.join(SLIDES_EXPORT_DIR, f"{file_id}.pptx")
    prs.save(out_path)
    return {
        "ok": True,
        "used_real_template": False,
        "file_id": file_id,
        "filename": f"{safe_title}.pptx",
        "path": out_path,
        "slide_count": len(slides_data),
        "size_mb": round(os.path.getsize(out_path) / (1024 * 1024), 2),
        "download_url": f"/api/slides/download/{file_id}?name={safe_title}.pptx",
    }
