---
version: "2.5"
name: "Monet Water Lilies Terminal"
description: "Crisp low-saturation Monet Water Lilies Mist palette paired with draggable multi-pane terminal layout for AutoSpaceNews 2.5."
colors:
  canvas: "#EEF2F6"
  surface_primary: "#FAFCFE"
  surface_secondary: "#F4F7FA"
  surface_hover: "#EDF2F7"
  border_hairline: "#DCE4EE"
  border_strong: "#C5D2E0"
  ink_primary: "#182230"
  ink_secondary: "#445368"
  ink_muted: "#62738A"
  monet_iris: "#4663AC"
  monet_iris_hover: "#375194"
  monet_iris_soft: "#EBF0F9"
  monet_sage: "#3F7D63"
  monet_sage_soft: "#E9F3EE"
  monet_ochre: "#B8743B"
  monet_ochre_soft: "#F8EFE6"
  monet_rose: "#B84A5E"
  monet_rose_soft: "#F9ECEF"
  monet_violet: "#665E9B"
typography:
  font_sans: '"Inter", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif'
  min_size: "13px"
  scale:
    meta: "13px"
    body: "14px"
    heading: "16px"
  numeric_variant: "tabular-nums"
rounded:
  control: "7px"
  pane: "10px"
  modal: "14px"
spacing:
  topbar_height: "48px"
  pane_gap: "6px"
---

# AutoSpaceNews 2.5 — Monet Water Lilies Terminal Design System

## 1. 视觉与材质原则
- **去过度磨砂**：摒弃大面积高透明模糊带来的糊屏与低效率感；主体终端面板采用高锐度实底纸面（`#FAFCFE` / `#F4F7FA`）+ `1px` 莫奈冷灰结构线（`#DCE4EE`），仅顶栏与原生弹窗保留克制极轻 `blur(8px)`。
- **莫奈低饱和色阶**：参考莫奈《睡莲》与现代 IDE/AGY 极简生产力气质，以低饱和鸢尾靛蓝（`#4663AC`）作为唯一主交互色，配合鼠尾草绿（`#3F7D63` 谷价/已发布）、暖陶土（`#B8743B` 航警/多源热点）、莫奈玫瑰（`#B84A5E` 危险区/错误），长时间多屏盯盘不累眼。

## 2. 多终端分屏效率架构
- **三套布局预设一键切换**：
  1. `全能终端`（默认）：左筛选 + 中高密度双行情报流 + 右上实时航警/发射雷达 + 右下 B站创作台，所有水平/垂直分屏边界支持鼠标自由拖拽；
  2. `专注扫盲`：左筛选 + 宽幅情报流，最大化单屏阅读密度；
  3. `创作发稿`：情报流 + 宽幅 B站创作台，适合集中产出与配图。
- **快捷键驱动**：`J`/`K` 上下切条、`E` 载入创作台、`S` 收藏、`R` 立即同步、`1`/`2`/`3` 切换终端预设。
