---
version: "2.0"
name: "Stratosphere Glass"
description: "Light atmospheric frosted-glass design system for AutoSpaceNews 2.0 aerospace intelligence and Bilibili publishing workbench."
colors:
  canvas_base: "#EEF3FA"
  canvas_sky: "#DCEBFF"
  canvas_mist: "#E6E8FB"
  glass_base: "rgba(255, 255, 255, 0.64)"
  glass_elevated: "rgba(255, 255, 255, 0.82)"
  glass_border: "rgba(255, 255, 255, 0.88)"
  hairline: "rgba(15, 23, 42, 0.08)"
  ink_primary: "#0F172A"
  ink_secondary: "#334155"
  ink_muted: "#475569"
  accent_primary: "#1D4ED8"
  accent_hover: "#1E40AF"
  accent_soft: "rgba(29, 78, 216, 0.09)"
  status_success: "#047857"
  status_warning: "#B45309"
  status_danger: "#BE123C"
typography:
  font_sans: '"Inter", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif'
  min_size: "13px"
  scale:
    meta: "13px"
    body: "14px"
    heading: "17px"
  numeric_variant: "tabular-nums"
  max_measure: "65ch"
rounded:
  control: "10px"
  panel: "18px"
  drawer: "20px"
  media: "12px"
spacing:
  topbar_height: "58px"
  sidebar_width: "256px"
  studio_width: "448px"
  feed_gap: "20px"
components:
  glass_panel: "backdrop-filter: blur(24px) saturate(165%); border: 1px solid rgba(255,255,255,0.88);"
  glass_drawer: "backdrop-filter: blur(32px) saturate(180%); border: 1px solid rgba(255,255,255,0.92);"
  transition: "180ms cubic-bezier(0.22, 1, 0.36, 1)"
---

# AutoSpaceNews 2.0 — Stratosphere Glass Design System

## 1. 视觉主张（Visual Thesis）
以**晴空平流层（Stratosphere Glass）**为统一视觉语言：柔和的冰蓝、云白与极浅薰衣草雾渐变画布承载分层奶白磨砂玻璃界面，辅以唯一克制的深钴蓝（`#1D4ED8`）作为主交互色，彻底去除暗黑霓虹、点阵网格与多色装饰胶囊带来的「AI 模板感」。

## 2. 排版与字号纪律
- **单一无衬线字体族**：全站使用系统几何无衬线字体，时间、计数、倒计时与经纬度统一启用 `font-variant-numeric: tabular-nums`，不额外引入第三字体。
- **字号严格锁定 3 级且全局 ≥ 13px**：`13px`（元信息/筛选/辅助操作）、`14px`（正文摘要/输入框/按钮）、`17px`（文章与区块标题）。
- **行宽与大小写**：正文摘要限制在 `65ch` 以内，所有 UI 标签采用自然句首大写（Sentence case），禁止 ALL CAPS 微标签与无意义眉标。
- **玻璃可读性**：磨砂玻璃表面上的文字字重至少 500，正文对比度全量满足 WCAG AA（≥ 4.5:1）。

## 3. 空间架构与反嵌套原则
- **去卡片套卡片**：新闻流采用单一通透毛玻璃容器配合 `1px` hairline 分割线与充足留白，不嵌套多层边框盒。
- **宽敞双栏 + 按需滑出创作台**：平时展示左侧精简毛玻璃筛选栏 + 中间宽阔杂志风图文流；进入创作或发帖时，右侧高通透毛玻璃 B站创作台平滑滑出（支持随时手动展开/收起）。
- **统一浅色地图**：航警地图默认采用清晰浅色底图（CartoDB Voyager），兼支持卫星影像切换，与全局浅色毛玻璃无缝融合。
