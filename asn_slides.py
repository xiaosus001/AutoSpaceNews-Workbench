"""
ASN 2.5 - 独立 PPT 工坊引擎（asn_slides.py）
- 严格支持真实 .pptx 模板深度 XML 克隆：100% 原样保留模板的母版、字体族、字色、阴影、圆角、线条、Logo 与隐藏页
- 纯动态 Schema 适配：不硬编码任何私有表格列名、团队名、分类名、品牌或链接
- 所有个人模板文件与配置均保存在 data/（已被 .gitignore 忽略，绝不进入公开仓库）
- 支持动态分类排序规则 + 手动微调顺序 + AI 精炼/原文标重点双模式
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
_A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
_P_NS = "http://schemas.openxmlformats.org/presentationml/2006/main"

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
    # 真实 .pptx 模板配置（仅存本地 data/，不进 Git）
    "template_name": "",
    "template_slide_index": 1,       # 默认新闻模板页（1-based）
    "export_mode": "generated_only", # generated_only | keep_inherent
    "keep_slides": [],               # 保留的固有页（1-based，含隐藏页/封面/尾页）
    "insert_after_slide": 0,         # keep_inherent 模式下新页面插在哪一固有页之后（0 表示最前）
    "slot_mappings": {},             # { "<slide_idx>": { "card_title": "s2/s1", ... } }
    "category_order": [],            # 动态分类排序顺序（排前面的先出，排后面的在后）
    "category_rules": {},            # { "<category>": { "template_slide": 1, "divider_slide": 0, "section_label": "" } }
}


def _ensure_dirs() -> None:
    os.makedirs(config.DATA_DIR, exist_ok=True)
    os.makedirs(SLIDES_EXPORT_DIR, exist_ok=True)
    os.makedirs(SLIDES_MEDIA_DIR, exist_ok=True)
    os.makedirs(SLIDES_AVATAR_DIR, exist_ok=True)
    os.makedirs(SLIDES_TEMPLATE_DIR, exist_ok=True)


def has_active_template() -> bool:
    return os.path.exists(ACTIVE_TEMPLATE_PATH) and os.path.getsize(ACTIVE_TEMPLATE_PATH) > 0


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
        "template_name",
        "template_slide_index",
        "export_mode",
        "keep_slides",
        "insert_after_slide",
        "slot_mappings",
        "category_order",
        "category_rules",
    ):
        if key in patch and patch[key] is not None:
            prof[key] = patch[key]
    if isinstance(patch.get("field_mapping"), dict):
        prof["field_mapping"].update(patch["field_mapping"])
    prof["min_font_pt"] = max(14, min(28, int(prof.get("min_font_pt") or 20)))
    if prof.get("export_mode") not in ("generated_only", "keep_inherent"):
        prof["export_mode"] = "generated_only"
    if not isinstance(prof.get("section_presets"), list) or not prof["section_presets"]:
        prof["section_presets"] = list(DEFAULT_PROFILE["section_presets"])
    if not isinstance(prof.get("keep_slides"), list):
        prof["keep_slides"] = []
    if not isinstance(prof.get("slot_mappings"), dict):
        prof["slot_mappings"] = {}
    if not isinstance(prof.get("category_order"), list):
        prof["category_order"] = []
    if not isinstance(prof.get("category_rules"), dict):
        prof["category_rules"] = {}

    prof.pop("has_template", None)
    _ensure_dirs()
    with open(SLIDES_PROFILE_FILE, "w", encoding="utf-8") as f:
        json.dump(prof, f, ensure_ascii=False, indent=2)
    prof["has_template"] = has_active_template()
    return prof


# ══════════════════════════════════════════════════════════════════════════════
# 真实 .pptx 模板上传、深度扫描与槽位推断
# ══════════════════════════════════════════════════════════════════════════════

def _get_group_transform(grp_el) -> Tuple[float, float, float, float, float, float]:
    """返回 (off_x, off_y, ext_cx, ext_cy, chOff_x, chOff_y, scale_x, scale_y) 用于换算组内绝对坐标"""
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


def _collect_slide_shapes(
    shapes,
    slide_w: float,
    slide_h: float,
    prefix: str = "",
    tx: Tuple[float, float, float, float] = (0.0, 0.0, 1.0, 1.0),
) -> List[Dict[str, Any]]:
    """递归扫描幻灯片上所有形状（含组合图形 <p:grpSp>），返回标准化槽位列表"""
    ox_acc, oy_acc, sx_acc, sy_acc = tx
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
            new_sx = sx_acc * gsx
            new_sy = sy_acc * gsy
            items.extend(_collect_slide_shapes(sh.shapes, slide_w, slide_h, prefix=key, tx=(new_ox, new_oy, new_sx, new_sy)))
            continue

        left_pct = round(max(0.0, min(100.0, abs_l / max(slide_w, 1) * 100.0)), 1)
        top_pct = round(max(0.0, min(100.0, abs_t / max(slide_h, 1) * 100.0)), 1)
        width_pct = round(max(0.0, min(100.0, abs_w / max(slide_w, 1) * 100.0)), 1)
        height_pct = round(max(0.0, min(100.0, abs_h / max(slide_h, 1) * 100.0)), 1)

        is_pic = sh.shape_type == MSO_SHAPE_TYPE.PICTURE
        is_pic_ph = False
        try:
            if sh.is_placeholder and sh.placeholder_format.type == 18:
                is_pic_ph = True
        except Exception:
            pass

        text = ""
        font_name = ""
        font_pt: Optional[float] = None
        run_count = 0
        if getattr(sh, "has_text_frame", False):
            try:
                text = (sh.text_frame.text or "").strip()
                for p in sh.text_frame.paragraphs:
                    for r in p.runs:
                        if (r.text or "").strip():
                            run_count += 1
                            if not font_name and r.font.name:
                                font_name = r.font.name
                            if font_pt is None and r.font.size is not None:
                                font_pt = round(r.font.size.pt, 1)
            except Exception:
                pass

        # Identify whether a rectangle/shape is an image placeholder by generic label
        low_txt = text.lower().strip()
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
                "name": getattr(sh, "name", "") or key,
                "text": text[:60],
                "left_pct": left_pct,
                "top_pct": top_pct,
                "width_pct": width_pct,
                "height_pct": height_pct,
                "abs_box": [int(abs_l), int(abs_t), int(abs_w), int(abs_h)],
            })
        elif getattr(sh, "has_text_frame", False) and (text or (width_pct >= 8 and height_pct >= 3)):
            items.append({
                "key": key,
                "kind": "text",
                "is_pic": False,
                "name": getattr(sh, "name", "") or key,
                "text": text[:120],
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
    """根据通用占位词和几何位置自动推断各角色对应的模板槽位（零私密硬编码）"""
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

    text_shapes = [s for s in shapes if s.get("kind") == "text"]
    img_shapes = [s for s in shapes if s.get("kind") == "image"]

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

    # 1. Explicit generic placeholder text matches
    pick("section_label", lambda s: s["top_pct"] < 14 and s["left_pct"] < 45 and bool(s.get("text")))
    pick("company", lambda s: any(k in (s.get("text") or "") for k in ("公司", "机构", "单位", "Company", "Org")) and s["left_pct"] < 42)
    pick("date", lambda s: any(k in (s.get("text") or "") for k in ("日期", "时间", "Date")) or bool(re.search(r"20\d{2}[./-]\d{1,2}[./-]\d{1,2}", s.get("text") or "")))
    pick("page_num", lambda s: any(k in (s.get("text") or "") for k in ("页码", "编号", "Page")) or (s["left_pct"] >= 18 and s["left_pct"] < 42 and s["top_pct"] >= 68 and (s.get("text") or "").strip().isdigit()))
    pick("commentary", lambda s: any(k in (s.get("text") or "") for k in ("评价", "点评", "短评", "批注", "Comment")))
    pick("body", lambda s: any(k in (s.get("text") or "") for k in ("内容", "正文", "摘要", "Body", "Content")) and s["left_pct"] >= 32)
    pick("headline", lambda s: any(k in (s.get("text") or "") for k in ("标题", "Title", "Headline")) and s["left_pct"] >= 32 and s["top_pct"] < 38)
    pick("card_title", lambda s: any(k in (s.get("text") or "") for k in ("标题", "Title")) and s["left_pct"] < 40 and s["top_pct"] >= 35)

    # 2. Geometric fallbacks for two-column news card layouts
    pick("headline", lambda s: s["left_pct"] >= 32 and 12 <= s["top_pct"] <= 34 and s["width_pct"] >= 25)
    pick("body", lambda s: s["left_pct"] >= 32 and s["top_pct"] >= 22 and s["width_pct"] >= 30 and s["height_pct"] >= 18)
    pick("card_title", lambda s: s["left_pct"] < 38 and 35 <= s["top_pct"] <= 68 and s["width_pct"] >= 12)
    pick("commentary", lambda s: s["left_pct"] < 38 and 45 <= s["top_pct"] <= 80 and s["width_pct"] >= 12)
    pick("company", lambda s: s["left_pct"] < 28 and s["top_pct"] >= 68)
    pick("date", lambda s: s["left_pct"] < 30 and s["top_pct"] >= 74)

    # 3. Images: exclude tiny top-right avatar/logo (< 8% width & top < 14%)
    content_imgs = [
        s for s in img_shapes
        if not (s["top_pct"] < 14 and s["width_pct"] < 10 and s["height_pct"] < 14)
        and not (s["width_pct"] > 90 and s["height_pct"] > 90)
    ]
    content_imgs.sort(key=lambda s: (0 if s["left_pct"] < 38 else 1, s["top_pct"], s["left_pct"]))
    if content_imgs:
        mapping["lead_image"] = content_imgs[0]["key"]
    if len(content_imgs) >= 2:
        right_imgs = [s for s in content_imgs[1:] if s["left_pct"] >= 32]
        mapping["extra_image"] = right_imgs[0]["key"] if right_imgs else content_imgs[1]["key"]

    return mapping


def inspect_template(pptx_path: str = ACTIVE_TEMPLATE_PATH) -> Dict[str, Any]:
    """扫描已上传的真实 .pptx 模板，返回所有页面元数据（含隐藏页标记）与形状槽位"""
    if not os.path.exists(pptx_path):
        return {"ok": True, "has_template": False, "slide_count": 0, "slides": []}

    prs = Presentation(pptx_path)
    slide_w = float(prs.slide_width)
    slide_h = float(prs.slide_height)
    slides_info: List[Dict[str, Any]] = []

    for i, slide in enumerate(prs.slides, 1):
        is_hidden = slide._element.get("show") == "0"
        shapes = _collect_slide_shapes(slide.shapes, slide_w, slide_h)
        texts = [s["text"].replace("\n", " ").strip() for s in shapes if s["kind"] == "text" and s.get("text")]
        summary = " · ".join(t[:24] for t in texts[:3]) if texts else "(空白/纯图页)"
        slides_info.append({
            "index": i,
            "hidden": is_hidden,
            "layout_name": getattr(slide.slide_layout, "name", "") or "",
            "summary": summary[:84],
            "text_count": sum(1 for s in shapes if s["kind"] == "text"),
            "image_count": sum(1 for s in shapes if s["kind"] == "image"),
            "shapes": shapes,
            "suggested_mapping": suggest_slot_mapping(shapes),
        })

    prof = load_profile()
    return {
        "ok": True,
        "has_template": True,
        "template_name": prof.get("template_name") or os.path.basename(pptx_path),
        "slide_count": len(slides_info),
        "width_in": round(slide_w / 914400.0, 2),
        "height_in": round(slide_h / 914400.0, 2),
        "slides": slides_info,
    }


def save_uploaded_template(raw: bytes, filename: str = "template.pptx") -> Dict[str, Any]:
    """校验并保存用户上传的真实 .pptx 模板至本地 data/slide_templates/（不进 Git）"""
    _ensure_dirs()
    if not raw or len(raw) > 120 * 1024 * 1024:
        raise RuntimeError("模板文件无效或超过 120MB 限制")
    # Validate readable PPTX
    try:
        prs = Presentation(io.BytesIO(raw))
        if len(prs.slides) == 0:
            raise RuntimeError("上传的 .pptx 中没有包含任何幻灯片页")
    except Exception as e:
        raise RuntimeError(f"无法解析 .pptx 文件，请确认是从飞书/PowerPoint 导出的标准 .pptx：{e}")

    with open(ACTIVE_TEMPLATE_PATH, "wb") as f:
        f.write(raw)

    info = inspect_template(ACTIVE_TEMPLATE_PATH)
    slides_list = info.get("slides") or []

    # Auto-detect sensible defaults without hardcoding any private names
    prof = load_profile()
    hidden_idxs = [s["index"] for s in slides_list if s.get("hidden")]
    default_tpl_idx = prof.get("template_slide_index") or 1
    if default_tpl_idx < 1 or default_tpl_idx > len(slides_list):
        default_tpl_idx = 1

    # Seed slot mapping for default template slide if not configured yet
    slot_mappings = dict(prof.get("slot_mappings") or {})
    if str(default_tpl_idx) not in slot_mappings and slides_list:
        slot_mappings[str(default_tpl_idx)] = slides_list[default_tpl_idx - 1]["suggested_mapping"]

    # Default keep_slides: preserve all hidden slides automatically if empty
    keep_slides = [x for x in (prof.get("keep_slides") or []) if 1 <= int(x) <= len(slides_list)]
    if not keep_slides:
        keep_slides = list(hidden_idxs)

    save_profile({
        "template_name": os.path.basename(filename or "template.pptx"),
        "template_slide_index": default_tpl_idx,
        "keep_slides": keep_slides,
        "slot_mappings": slot_mappings,
    })
    return {**info, "profile": load_profile()}


def clear_uploaded_template() -> Dict[str, Any]:
    if os.path.exists(ACTIVE_TEMPLATE_PATH):
        os.remove(ACTIVE_TEMPLATE_PATH)
    prof = save_profile({"template_name": "", "keep_slides": [], "slot_mappings": {}})
    return {"ok": True, "profile": prof}


# ══════════════════════════════════════════════════════════════════════════════
# 头像与补传配图
# ══════════════════════════════════════════════════════════════════════════════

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


# ══════════════════════════════════════════════════════════════════════════════
# 多维表格动态映射与 AI 加工（含动态分类排序）
# ══════════════════════════════════════════════════════════════════════════════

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


def _match_category_rank(cat_str: str, category_order: List[str]) -> int:
    """根据用户本地配置的 category_order 确定排序优先级（越小越靠前，未配置的居中）"""
    if not category_order:
        return 0
    c = (cat_str or "").strip()
    for idx, rule_cat in enumerate(category_order):
        rc = (rule_cat or "").strip()
        if rc and (c == rc or rc in c):
            return idx
    # Unmatched categories sit before the last category if user configured >= 2 groups, else at end
    return max(0, len(category_order) - 1)


def _match_category_rule(cat_str: str, category_rules: Dict[str, Any]) -> Dict[str, Any]:
    if not category_rules or not cat_str:
        return {}
    c = cat_str.strip()
    if c in category_rules and isinstance(category_rules[c], dict):
        return category_rules[c]
    for k, v in category_rules.items():
        if k and k in c and isinstance(v, dict):
            return v
    return {}


async def generate_slides_from_records(
    records: List[Dict[str, Any]],
    mapping: Dict[str, str],
    mode: str = "condense",
    start_page: int = 1,
    section_label: str = "",
) -> Dict[str, Any]:
    """
    将选中的多维表格记录批量加工为幻灯片草稿：
    - 自动按本地配置的 category_order 排序（例如普通类在前、特定类在后），仍支持前端手动调序
    - 自动应用每类绑定的模板页编号与板块标题
    """
    profile = load_profile()
    default_sec = section_label or profile.get("default_section") or "新闻速览"
    default_tpl = int(profile.get("template_slide_index") or 1)
    cat_order = profile.get("category_order") or []
    cat_rules = profile.get("category_rules") or {}

    items = [_extract_record_summary(r, mapping) for r in records]
    if not items:
        return {"ok": True, "slides": [], "used_ai": False}

    # Sort according to user's local template category order (stable within same category)
    if cat_order:
        items.sort(key=lambda it: _match_category_rank(it.get("category", ""), cat_order))

    api_key = config.get_api_key()
    used_ai = False
    ai_map: Dict[str, Dict[str, str]] = {}
    total_usage = {"input_tokens": 0, "output_tokens": 0, "cache_hit_tokens": 0}

    if api_key:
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
        c_rule = _match_category_rule(it.get("category", ""), cat_rules)
        sec_lbl = (c_rule.get("section_label") or default_sec).strip()
        tpl_idx = int(c_rule.get("template_slide") or default_tpl)
        slides.append({
            "id": f"slide_{uuid.uuid4().hex[:8]}",
            "record_id": it["record_id"],
            "page_num": int(start_page or 1) + i,
            "section_label": sec_lbl,
            "category": it.get("category", ""),
            "template_slide_index": tpl_idx,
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
# 真实 .pptx 模板深度 XML 克隆 & 严格保真填文案/替换图片引擎
# ══════════════════════════════════════════════════════════════════════════════

def _clone_slide(prs: Presentation, src_slide, clear_hidden: bool = True):
    """深度克隆 src_slide 的全部 XML（形状/组合/背景/图片/关系），100% 保留原版式与字体样式"""
    new_slide = prs.slides.add_slide(src_slide.slide_layout)
    new_spTree = new_slide.shapes._spTree

    # Clear default placeholders copied from slideLayout
    for child in list(new_spTree):
        tag = etree.QName(child).localname
        if tag not in ("nvGrpSpPr", "grpSpPr"):
            new_spTree.remove(child)

    # Remap relationships from src_slide to new_slide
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

    # Copy explicit slide background if present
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

    # Deep copy all shapes from src_slide spTree
    for child in src_slide.shapes._spTree:
        tag = etree.QName(child).localname
        if tag in ("nvGrpSpPr", "grpSpPr"):
            continue
        el_copy = copy.deepcopy(child)
        _remap_rids(el_copy)
        new_spTree.append(el_copy)

    # Cloned content slides should be visible even if template slide was hidden (show="0")
    if clear_hidden and new_slide._element.get("show") == "0":
        del new_slide._element.attrib["show"]
    elif not clear_hidden and src_slide._element.get("show") == "0":
        new_slide._element.set("show", "0")

    return new_slide


def _delete_slides_by_indices(prs: Presentation, indices_0based: List[int]) -> None:
    """安全删除指定索引的幻灯片并清理关系"""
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
    """按 s0 / s2/s1 路径精确查找形状（支持组合图形内部嵌套）"""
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


def _estimate_fit_pt(text: str, box_w_emu: int, box_h_emu: int, orig_pt: float, min_pt: float) -> float:
    """仅当文案长度明显超出文本框容量时，在不低于 min_pt 的前提下温和缩小字号，不改变原字体"""
    if not text or box_w_emu <= 0 or box_h_emu <= 0:
        return orig_pt
    w_pt = box_w_emu / 12700.0
    h_pt = box_h_emu / 12700.0
    lines = [ln for ln in text.splitlines() if ln.strip()] or [text]
    pt = float(orig_pt)
    while pt > min_pt:
        # Approximate average CJK char width ~ 1.02 * pt, line height ~ 1.32 * pt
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
    # In OOXML a:rPr child order, fill must come before a:latin / a:ea / a:cs
    insert_pos = 0
    for i, ch in enumerate(list(rpr)):
        local = etree.QName(ch).localname
        if local in ("ln",):
            insert_pos = i + 1
    rpr.insert(insert_pos, sf)


def _replace_text_preserve_format(
    shape,
    new_text: str,
    *,
    is_body: bool = False,
    is_split_date: bool = False,
    highlight_hex: str = "#D93025",
    min_font_pt: float = 20.0,
    box_override_emu: Optional[Tuple[int, int]] = None,
) -> None:
    """
    严格保留模板文本框原始 XML 样式（字体族、字色、粗斜体、对齐、行距、边距），
    只替换文字内容；仅在溢出不协调时按原样式温和调字号，正文支持 **加粗** 和 ==标红==。
    """
    if shape is None or not getattr(shape, "has_text_frame", False):
        return
    txBody = shape.text_frame._txBody
    orig_ps = txBody.findall(qn("a:p"))

    # Capture template pPr and up to 2 distinct rPr prototypes from original runs
    tpl_pPr = None
    proto_rPrs: List[Any] = []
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
        if len(proto_rPrs) < 1:
            end_rPr = p.find(qn("a:endParaRPr"))
            if end_rPr is not None:
                proto_rPrs.append(copy.deepcopy(end_rPr))

    base_rPr = proto_rPrs[0] if proto_rPrs else etree.Element(qn("a:rPr"))
    orig_sz = base_rPr.get("sz")
    orig_pt = (int(orig_sz) / 100.0) if (orig_sz and orig_sz.isdigit()) else (min_font_pt if is_body else 18.0)

    box_w = box_override_emu[0] if box_override_emu else int(shape.width or 0)
    box_h = box_override_emu[1] if box_override_emu else int(shape.height or 0)
    plain_for_fit = re.sub(r"(\*\*|==)", "", new_text or "")
    floor_pt = float(min_font_pt) if is_body else min(orig_pt, 12.0)
    fitted_pt = _estimate_fit_pt(plain_for_fit, box_w, box_h, orig_pt, floor_pt)
    need_resize = abs(fitted_pt - orig_pt) >= 0.5

    # Remove old paragraphs while preserving <a:bodyPr> and <a:lstStyle>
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

    # Split-color date (e.g. "2026" in proto_rPrs[0] + ".12.18" in proto_rPrs[1])
    if is_split_date:
        yr, mmdd = _format_dot_date(new_text)
        p_el = etree.SubElement(txBody, qn("a:p"))
        if tpl_pPr is not None:
            p_el.append(copy.deepcopy(tpl_pPr))
        if len(proto_rPrs) >= 2:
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
    严格原地替换模板中的图片框：
    - 若槽位是 <p:pic>（含组合内图片）：直接替换 blip 的 r:embed，100% 保留坐标/尺寸/圆角裁剪/阴影/层级
    - 若槽位是矩形占位符 <p:sp>：在精确位置叠放裁剪好的图片并清空占位字
    """
    if shape is None or not img_path or not os.path.exists(img_path):
        return False
    w_emu = abs_box[2] if (abs_box and len(abs_box) == 4 and abs_box[2] > 0) else int(shape.width or Inches(3.5))
    h_emu = abs_box[3] if (abs_box and len(abs_box) == 4 and abs_box[3] > 0) else int(shape.height or Inches(2.4))
    fitted = _prepare_fitted_image_bytes(img_path, w_emu / 914400.0, h_emu / 914400.0, cover=True)
    if not fitted:
        return False

    if shape.shape_type == MSO_SHAPE_TYPE.PICTURE:
        blip = shape._element.find(".//" + qn("a:blip"))
        if blip is not None:
            _, new_rid = slide.part.get_or_add_image_part(fitted)
            blip.set(qn("r:embed"), new_rid)
            # Reset crop so fitted aspect ratio fills cleanly without double-cropping
            srcRect = shape._element.find(".//" + qn("a:srcRect"))
            if srcRect is not None:
                for a in ("l", "t", "r", "b"):
                    if a in srcRect.attrib:
                        del srcRect.attrib[a]
            return True

    # Non-picture placeholder box: place image at its exact slide coordinates & hide placeholder text
    l_emu = abs_box[0] if (abs_box and len(abs_box) == 4) else int(shape.left or 0)
    t_emu = abs_box[1] if (abs_box and len(abs_box) == 4) else int(shape.top or 0)
    slide.shapes.add_picture(fitted, Emu(l_emu), Emu(t_emu), width=Emu(w_emu), height=Emu(h_emu))
    if getattr(shape, "has_text_frame", False):
        try:
            shape.text_frame.clear()
        except Exception:
            pass
    return True


async def _build_pptx_from_real_template(
    slides_data: List[Dict[str, Any]],
    profile: Dict[str, Any],
    deck_title: str,
) -> Dict[str, Any]:
    """基于用户上传的真实 .pptx 模板深度克隆并填文案/图片，绝不自创模板"""
    prs = Presentation(ACTIVE_TEMPLATE_PATH)
    orig_count = len(prs.slides)
    if orig_count == 0:
        raise RuntimeError("本地模板为空，请重新上传 .pptx 模板")

    tpl_info = inspect_template(ACTIVE_TEMPLATE_PATH)
    tpl_slides_meta = {s["index"]: s for s in (tpl_info.get("slides") or [])}

    default_tpl_idx = max(1, min(orig_count, int(profile.get("template_slide_index") or 1)))
    slot_mappings = profile.get("slot_mappings") or {}
    cat_rules = profile.get("category_rules") or {}
    highlight_hex = profile.get("highlight_color") or "#D93025"
    min_font_pt = float(profile.get("min_font_pt") or 20)

    export_mode = profile.get("export_mode") or "generated_only"
    keep_slides_raw = sorted({int(x) for x in (profile.get("keep_slides") or []) if 1 <= int(x) <= orig_count})
    insert_after = int(profile.get("insert_after_slide") or 0)

    # Snapshot original slide objects (1-based) BEFORE appending new ones
    orig_slides_map = {i: prs.slides[i - 1] for i in range(1, orig_count + 1)}

    generated_sld_ids: List[Any] = []
    inserted_dividers = set()

    for idx, s in enumerate(slides_data):
        cat = (s.get("category") or "").strip()
        c_rule = _match_category_rule(cat, cat_rules)

        # Optional per-category divider slide cloned once when entering a category
        div_idx = int(c_rule.get("divider_slide") or 0)
        if div_idx and 1 <= div_idx <= orig_count and div_idx not in inserted_dividers:
            div_slide = _clone_slide(prs, orig_slides_map[div_idx], clear_hidden=True)
            generated_sld_ids.append(prs.slides._sldIdLst[-1])
            inserted_dividers.add(div_idx)

        tpl_idx = int(s.get("template_slide_index") or c_rule.get("template_slide") or default_tpl_idx)
        if tpl_idx < 1 or tpl_idx > orig_count:
            tpl_idx = default_tpl_idx

        src_slide = orig_slides_map[tpl_idx]
        new_slide = _clone_slide(prs, src_slide, clear_hidden=True)
        generated_sld_ids.append(prs.slides._sldIdLst[-1])

        # Resolve slot mapping for this template slide
        meta = tpl_slides_meta.get(tpl_idx) or {}
        smap = dict(meta.get("suggested_mapping") or {})
        if isinstance(slot_mappings.get(str(tpl_idx)), dict):
            for k, v in slot_mappings[str(tpl_idx)].items():
                if v is not None:
                    smap[k] = v
        shape_meta_by_key = {sh["key"]: sh for sh in (meta.get("shapes") or [])}

        # Resolve slide images
        img_refs: List[str] = [x for x in (s.get("images") or []) if isinstance(x, str) and x.strip()]
        resolved_paths: List[str] = []
        for ref in img_refs[:4]:
            p = await _resolve_image_path(ref)
            if p:
                resolved_paths.append(p)

        # Fill text slots strictly preserving template XML fonts/colors/formatting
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
            sk = smap.get(role, "")
            if not sk:
                continue
            # Keep original template text for section_label if user left it empty
            if role == "section_label" and not val:
                continue
            sh = _find_shape_by_key(new_slide, sk)
            sm = shape_meta_by_key.get(sk) or {}
            ab = sm.get("abs_box")
            _replace_text_preserve_format(
                sh,
                val,
                is_body=is_b,
                is_split_date=is_dt,
                highlight_hex=highlight_hex,
                min_font_pt=min_font_pt,
                box_override_emu=(ab[2], ab[3]) if ab else None,
            )

        # Lead image in-place replacement (if no image, leave original template placeholder untouched)
        lead_key = smap.get("lead_image", "")
        if resolved_paths and lead_key:
            lead_sh = _find_shape_by_key(new_slide, lead_key)
            lead_meta = shape_meta_by_key.get(lead_key) or {}
            _replace_image_in_place(new_slide, lead_sh, resolved_paths[0], abs_box=lead_meta.get("abs_box"))

        # Extra images (2nd..4th)
        extra_paths = resolved_paths[1:4]
        extra_key = smap.get("extra_image", "")
        extra_placed_in_slot = False
        if extra_paths and extra_key:
            ex_sh = _find_shape_by_key(new_slide, extra_key)
            ex_meta = shape_meta_by_key.get(extra_key) or {}
            extra_placed_in_slot = _replace_image_in_place(new_slide, ex_sh, extra_paths[0], abs_box=ex_meta.get("abs_box"))

        # Body slot (if extra images must be placed below body, adjust body box height cleanly)
        body_key = smap.get("body", "")
        body_sh = _find_shape_by_key(new_slide, body_key) if body_key else None
        body_meta = shape_meta_by_key.get(body_key) or {}
        body_ab = list(body_meta.get("abs_box") or [0, 0, 0, 0])
        need_fallback_extra_row = bool(extra_paths) and not extra_placed_in_slot

        if body_sh is not None:
            if need_fallback_extra_row and body_ab[3] > int(Inches(3.2)):
                # Gently reserve bottom ~2.0in of body box for extra supporting images
                reserved_h = int(Inches(2.05))
                new_body_h = max(int(Inches(2.1)), body_ab[3] - reserved_h - int(Inches(0.14)))
                try:
                    body_sh.height = Emu(new_body_h)
                except Exception:
                    pass
                body_ab[3] = new_body_h

            _replace_text_preserve_format(
                body_sh,
                (s.get("body_markup") or "").strip(),
                is_body=True,
                highlight_hex=highlight_hex,
                min_font_pt=min_font_pt,
                box_override_emu=(body_ab[2], body_ab[3]) if body_ab[2] > 0 else None,
            )

        if need_fallback_extra_row:
            # Neatly place extra images below body without touching left card
            row_l = body_ab[0] if body_ab[0] > 0 else int(prs.slide_width * 0.36)
            row_w = body_ab[2] if body_ab[2] > 0 else int(prs.slide_width * 0.60)
            row_t = (body_ab[1] + body_ab[3] + int(Inches(0.12))) if body_ab[1] > 0 else int(prs.slide_height * 0.66)
            row_h = max(int(Inches(1.5)), int(prs.slide_height) - row_t - int(Inches(0.32)))
            n_ex = len(extra_paths)
            gap = int(Inches(0.16))
            slot_w = max(int(Inches(1.2)), (row_w - gap * (n_ex - 1)) // n_ex)
            for ei, ep in enumerate(extra_paths):
                fitted_ex = _prepare_fitted_image_bytes(ep, slot_w / 914400.0, row_h / 914400.0, cover=True)
                if fitted_ex:
                    new_slide.shapes.add_picture(
                        fitted_ex,
                        Emu(row_l + ei * (slot_w + gap)),
                        Emu(row_t),
                        width=Emu(slot_w),
                        height=Emu(row_h),
                    )

    # Assemble final slide order (preserving hidden attributes on all kept original slides!)
    sldIdLst = prs.slides._sldIdLst
    orig_sld_ids = list(sldIdLst)[:orig_count]

    if export_mode == "keep_inherent" and keep_slides_raw:
        keep_set = set(keep_slides_raw)
        # Reorder XML: kept slides <= insert_after -> generated slides -> kept slides > insert_after
        before_ids = [orig_sld_ids[i - 1] for i in keep_slides_raw if i <= insert_after]
        after_ids = [orig_sld_ids[i - 1] for i in keep_slides_raw if i > insert_after]
        drop_indices = [i - 1 for i in range(1, orig_count + 1) if i not in keep_set]
        _delete_slides_by_indices(prs, drop_indices)
        desired = before_ids + generated_sld_ids + after_ids
        for el in list(sldIdLst):
            sldIdLst.remove(el)
        for el in desired:
            sldIdLst.append(el)
    else:
        # generated_only: remove all original slides, leaving only newly cloned & filled slides
        _delete_slides_by_indices(prs, list(range(orig_count)))

    file_id = f"deck_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
    safe_title = re.sub(r'[\\/:*?"<>|]+', "_", (deck_title or "NewsSlides").strip())[:50] or "NewsSlides"
    out_path = os.path.join(SLIDES_EXPORT_DIR, f"{file_id}.pptx")
    prs.save(out_path)
    return {
        "ok": True,
        "used_real_template": True,
        "file_id": file_id,
        "filename": f"{safe_title}.pptx",
        "path": out_path,
        "slide_count": len(prs.slides),
        "download_url": f"/api/slides/download/{file_id}?name={safe_title}.pptx",
    }


async def build_pptx(slides_data: List[Dict[str, Any]], deck_title: str = "NewsSlides") -> Dict[str, Any]:
    """
    导出 .pptx：
    - 只要本机已上传真实 .pptx 模板，严格走真实模板 XML 深度克隆模式（绝不自创模板）
    - 若尚未上传模板，回退至内置通用两栏卡片引擎
    """
    if not slides_data:
        raise RuntimeError("请先至少添加 1 页幻灯片")

    _ensure_dirs()
    profile = load_profile()

    if has_active_template():
        return await _build_pptx_from_real_template(slides_data, profile, deck_title)

    # Fallback generic two-column builder when user hasn't uploaded a .pptx template yet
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
        bg = slide.background
        fill = bg.fill
        fill.solid()
        fill.fore_color.rgb = RGBColor(255, 255, 255)

        sec_label = (s.get("section_label") or profile.get("default_section") or "新闻速览").strip()
        tb_sec = slide.shapes.add_textbox(Inches(0.42), Inches(0.20), Inches(6.0), Inches(0.56))
        tf_sec = tb_sec.text_frame
        tf_sec.word_wrap = True
        tf_sec.margin_left = tf_sec.margin_top = tf_sec.margin_right = tf_sec.margin_bottom = 0
        r_sec = tf_sec.paragraphs[0].add_run()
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
            tf_au = tb_au.text_frame
            tf_au.margin_left = tf_au.margin_top = tf_au.margin_right = tf_au.margin_bottom = 0
            p_au = tf_au.paragraphs[0]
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
        shadow = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(card_l + 0.05), Inches(card_t + 0.06), Inches(card_w), Inches(card_h))
        shadow.adjustments[0] = 0.03
        shadow.fill.solid()
        shadow.fill.fore_color.rgb = RGBColor(232, 236, 244)
        shadow.line.fill.background()

        card = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(card_l), Inches(card_t), Inches(card_w), Inches(card_h))
        card.adjustments[0] = 0.03
        card.fill.solid()
        card.fill.fore_color.rgb = RGBColor(255, 255, 255)
        card.line.color.rgb = RGBColor(226, 230, 238)
        card.line.width = Pt(1)

        img_refs: List[str] = [x for x in (s.get("images") or []) if isinstance(x, str) and x.strip()]
        resolved_paths: List[str] = []
        for ref in img_refs[:4]:
            p = await _resolve_image_path(ref)
            if p:
                resolved_paths.append(p)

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

        card_title = (s.get("card_title") or s.get("headline") or "").strip()
        tb_ct = slide.shapes.add_textbox(Inches(img_l), Inches(card_t + 2.84), Inches(img_w), Inches(0.86))
        tf_ct = tb_ct.text_frame
        tf_ct.word_wrap = True
        tf_ct.margin_left = tf_ct.margin_top = tf_ct.margin_right = tf_ct.margin_bottom = 0
        r_ct = tf_ct.paragraphs[0].add_run()
        r_ct.text = card_title
        r_ct.font.name = font_name
        r_ct.font.size = Pt(18 if len(card_title) <= 22 else 16)
        r_ct.font.bold = True
        r_ct.font.color.rgb = accent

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

        company = (s.get("company") or "").strip()
        yr, mmdd = _format_dot_date(s.get("date", ""))
        tb_meta = slide.shapes.add_textbox(Inches(img_l), Inches(card_t + 5.02), Inches(2.55), Inches(0.88))
        tf_meta = tb_meta.text_frame
        tf_meta.word_wrap = True
        tf_meta.margin_left = tf_meta.margin_top = tf_meta.margin_right = tf_meta.margin_bottom = 0
        r_co = tf_meta.paragraphs[0].add_run()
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

        rc_l, rc_w = 4.82, 8.09
        headline = (s.get("headline") or card_title).strip()
        tb_hl = slide.shapes.add_textbox(Inches(rc_l), Inches(1.06), Inches(rc_w), Inches(0.96))
        tf_hl = tb_hl.text_frame
        tf_hl.word_wrap = True
        tf_hl.margin_left = tf_hl.margin_top = tf_hl.margin_right = tf_hl.margin_bottom = 0
        r_hl = tf_hl.paragraphs[0].add_run()
        r_hl.text = headline
        r_hl.font.name = font_name
        r_hl.font.size = Pt(26 if len(headline) <= 28 else 23)
        r_hl.font.bold = True
        r_hl.font.color.rgb = ink

        extra_paths = resolved_paths[1:4]
        body_h = 2.75 if extra_paths else 4.98
        body_text = (s.get("body_markup") or "").strip()
        tb_bd = slide.shapes.add_textbox(Inches(rc_l), Inches(2.08), Inches(rc_w), Inches(body_h))
        tf_bd = tb_bd.text_frame
        tf_bd.word_wrap = True
        tf_bd.margin_left = tf_bd.margin_top = tf_bd.margin_right = tf_bd.margin_bottom = 0
        lines = [ln.strip() for ln in body_text.splitlines() if ln.strip()] or [""]
        body_pt = min_pt if len(body_text) > 180 or extra_paths else min(min_pt + 2, 22)
        for li, line_str in enumerate(lines):
            p = tf_bd.paragraphs[0] if li == 0 else tf_bd.add_paragraph()
            p.line_spacing = 1.28
            if li > 0:
                p.space_before = Pt(8)
            for chunk, is_bold, is_red in parse_styled_runs(line_str):
                run = p.add_run()
                run.text = chunk
                run.font.name = font_name
                run.font.size = Pt(body_pt)
                run.font.bold = bool(is_bold or is_red)
                run.font.color.rgb = red if is_red else ink

        if extra_paths:
            n_ex = len(extra_paths)
            gap = 0.18
            slot_w = (rc_w - gap * (n_ex - 1)) / n_ex
            slot_h = 2.15
            slot_t = 4.96
            for ei, ep in enumerate(extra_paths):
                fitted_ex = _prepare_fitted_image_bytes(ep, slot_w, slot_h, cover=True)
                if fitted_ex:
                    slide.shapes.add_picture(fitted_ex, Inches(rc_l + ei * (slot_w + gap)), Inches(slot_t), width=Inches(slot_w), height=Inches(slot_h))

    file_id = f"deck_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
    safe_title = re.sub(r'[\\/:*?"<>|]+', "_", (deck_title or "NewsSlides").strip())[:50] or "NewsSlides"
    out_path = os.path.join(SLIDES_EXPORT_DIR, f"{file_id}.pptx")
    prs.save(out_path)
    return {
        "ok": True,
        "used_real_template": False,
        "file_id": file_id,
        "filename": f"{safe_title}.pptx",
        "path": out_path,
        "slide_count": len(slides_data),
        "download_url": f"/api/slides/download/{file_id}?name={safe_title}.pptx",
    }
