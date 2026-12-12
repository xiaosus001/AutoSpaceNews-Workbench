# AutoSpaceNews (ASN) 2.0 — 航天资讯、航警地图与 B站发布工作台

AutoSpaceNews 2.0 是一款**本地化航天情报与社交内容生产工作台**。支持多频道全球航天资讯聚合、Launch Library 2 火箭发射日程、FAA/NGA 航天航警落区交互地图、多级高清配图抓取、并发 AI 提炼改写，以及**哔哩哔哩图文动态直发**。

## 🏗️ 系统架构

![AutoSpaceNews 架构框架图](assets/autospacenews-architecture.svg)

五层架构：数据源层 → 抓取调度层 → 存储去重层 → AI 加工层 → 工作台发布层。本地化单机工作台，FastAPI 单端口托管前端，SQLite 本地持久化，凭据经 Windows DPAPI 加密、不出本机。

---

## 核心特性

### 1. 多源聚合与自定义频道
- **32+ 内置数据源**：覆盖 SpaceNews、NASA Breaking/JPL、ESA、Space.com、Spaceflight Now、NASASpaceFlight、Payload Space、European Spaceflight、Everyday Astronaut、Teslarati SpaceX、Universe Today、The Planetary Society、Spaceflight News API v4（Articles/Blogs/Reports）及新浪科技航天。
- **可扩展频道**：默认「航天核心」频道 + 预置「科技与 AI」扩展频道，可在工作台自由新增主题频道、挂载任意 RSS / Atom / RSSHub 路由并一键测试连通性、查看源健康监控。
- **多级配图抓取与防盗链代理**：自动提取 API `image_url` → RSS 媒体标签 → 原文 `og:image` 与正文高清多图，经本地 `/api/media/proxy` 缓存展示。

### 2. 全球火箭发射日程（Launch Library 2）
- 实时拉取全球即将发射的火箭任务、T- 倒计时、发射窗口、目标轨道、发射场坐标与高清任务配图（内置 429 自动镜像回退）。
- 支持一键载入 B站创作台生成发射预告。

### 3. 航天航警地图（NOTAM / NOTMAR）
- 基于 **Leaflet** 构建深空暗色 / 卫星影像 / 标准三底图交互地图，标注全球 15 座主要航天发射场。
- **双模式数据源**：
  - **自动拉取**：同步 FAA 官方 `SPACE OPERATIONS` 航天禁飞区（XML 精确多边形）与 NGA 全球海警落区；
  - **手动解析**：粘贴任意中国民航 NOTAM（`N281500E1082000`）、NGA 海警（`19-10N 113-20E`）或十进制度/圆形禁区报文，一键绘制落区多边形并自动匹配最近发射场。
- **一键截图入稿**：支持把当前航警地图直接导出高清截图并塞入 B站动态配图队列。

### 4. 任务控制室前端与 B站图文动态直发
- **三栏式工作台**（React 18 + Vite + Tailwind CSS，暗色/亮色切换）：
  - **左栏**：频道、时间窗口、国家、机构、领域、来源、含图/多源热点/收藏/发布状态多维组合筛选；
  - **中栏**：图文卡片流，支持单条载入或**多选合并生成「今日航天日报」**；
  - **右栏**：B站图文动态创作台（AI 四种风格改写：航天快讯/硬核科普/航天日报/航警预告 + 最多 9 图排序/本地上传/航警截图 + B站动态实时预览 + 草稿箱）。
- **B站直连发布**：工作台内支持**手机 B站扫码登录**（兼支持手动 Cookie），自动上传图片至 B站图床并发布图文动态，发布后自动标记「已发B站」防重发。

### 5. 性能与本地安全加固
- **SQLite 持久化**（`data/asn.db`）：首次启动自动无损迁移旧版 `data/news.json`。
- **并发 AI 引擎**：支持 DeepSeek 及任意 OpenAI 兼容 API（可自定义 Base URL、模型名、并发批数与 HTTP 代理）。
- **本地安全防护**：默认绑定 `127.0.0.1`、Host/Origin 防 CSRF 与 DNS Rebinding、Windows DPAPI 系统级凭据加密（`.asn_key` / `.asn_bili_cred`）、出站 SSRF 内网拦截、Pillow 上传图片真格式校验与地图 Popup XSS 转义。

---

## 技术栈

- **后端**：Python 3.10+ / FastAPI / Uvicorn / SQLite / httpx / APScheduler / feedparser / BeautifulSoup / Pillow / qrcode / pystray
- **前端**：React 18 / TypeScript / Vite 6 / Tailwind CSS / Lucide / Leaflet / html-to-image（构建产物输出至 `static/dist/`，由 FastAPI 单端口托管）

---

## 快速开始

### 1. 准备 Python 环境
```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

### 2. 启动工作台
双击 `start.bat`（或运行 `.\.venv\Scripts\python.exe asn_main.py`），浏览器将自动打开：
```text
http://localhost:8890
```

### 3. 前端二次开发（可选）
日常使用无需启动 Node；仅在修改 `frontend/` 源码后重新构建静态产物：
```powershell
cd frontend
npm install
npm run build
```

---

## 目录结构

```text
AutoSpaceNews/
├── asn_main.py                 # FastAPI 2.0 主服务、安全中间件与系统托盘
├── asn_config.py               # 配置管理、Windows DPAPI 凭据加密与默认源
├── asn_db.py                   # SQLite 存储层与旧版 news.json 自动迁移
├── asn_storage.py              # 跨源去重合并与图片集合合并
├── asn_ai.py                   # 并发 AI 提炼与 B站文案改写引擎
├── asn_scheduler.py            # 多源/发射日程/航警并发调度器
├── asn_token_tracker.py        # AI Token 用量与费用追踪
├── asn_fetchers/
│   ├── asn_rss.py              # 动态 RSS/Atom 抓取与连通性测试
│   ├── asn_snapi.py            # Spaceflight News API v4 (Articles/Blogs/Reports)
│   ├── asn_ll2.py              # Launch Library 2 全球火箭发射日程
│   ├── asn_sina.py             # 新浪科技航天多频道抓取
│   ├── asn_notam.py            # FAA Space TFR + NGA 海警 + 通用 NOTAM 坐标解析
│   └── asn_media.py            # 多级图片提取、SSRF 防护代理与本地缓存
├── asn_publishers/
│   ├── __init__.py             # 可扩展社交平台发布器基类
│   └── bilibili.py             # 哔哩哔哩扫码/Cookie 登录与图文动态直发
├── assets/
│   └── autospacenews-architecture.svg  # 系统架构框架图
├── frontend/                   # React + Vite + Tailwind + Leaflet 前端源码
├── static/dist/                # 前端生产构建产物（由 FastAPI 直接托管）
├── requirements.txt            # Python 依赖清单
└── start.bat                   # Windows 一键启动脚本
```

---

## 协议

本项目遵循 [MIT License](LICENSE)。
