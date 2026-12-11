"""
AutoSpaceNews - 免 API Key 抓取预览
只跑「抓取 + 标题关键词过滤 + URL去重」，不调 DeepSeek，零成本。
产出：data/fetched.json 和 data/fetched.html
用法：.venv\\Scripts\\python.exe fetch_only.py
"""
import asyncio
import html
import json
import os
import sys
import time
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from asn_scheduler import fetch_all_sources
from asn_ai import _should_skip_by_title

DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
OUT_JSON = os.path.join(DATA_DIR, "fetched.json")
OUT_HTML = os.path.join(DATA_DIR, "fetched.html")


async def main():
    os.makedirs(DATA_DIR, exist_ok=True)
    t0 = time.time()
    print("正在抓取 22 个数据源 ...")
    raw = await fetch_all_sources()
    print(f"原始条目: {len(raw)}   耗时 {time.time() - t0:.1f}s")

    kept, skipped = [], 0
    seen_url, seen_title = set(), set()
    for a in raw:
        title = (a.get("title") or "").strip()
        url = (a.get("url") or "").strip()
        if not title:
            continue
        if _should_skip_by_title(title):
            skipped += 1
            continue
        if url in seen_url or title.lower() in seen_title:
            continue
        seen_url.add(url)
        seen_title.add(title.lower())
        kept.append({
            "title": title,
            "source": a.get("source", "?"),
            "url": url,
            "published": a.get("published_at", ""),
            "preview": (a.get("content") or "")[:200],
        })

    print(f"关键词过滤掉: {skipped}   去重后保留: {len(kept)}")
    with open(OUT_JSON, "w", encoding="utf-8") as f:
        json.dump(kept, f, ensure_ascii=False, indent=2)
    write_html(kept, len(raw), skipped, time.time() - t0)
    print(f"已生成: {OUT_JSON}")
    print(f"已生成: {OUT_HTML}")


def write_html(items, raw_count, skipped, elapsed):
    by_source = {}
    for it in items:
        by_source.setdefault(it["source"], []).append(it)

    rows = []
    for src in sorted(by_source, key=lambda s: -len(by_source[s])):
        rows.append(
            '<h2>{} <span class="cnt">{} 条</span></h2>'.format(
                html.escape(src), len(by_source[src])
            )
        )
        for it in by_source[src]:
            rows.append(
                '<div class="card">'
                '<div class="t"><a href="{u}" target="_blank" rel="noopener">{t}</a></div>'
                '<div class="m">{s} · {p}</div>'
                '<div class="p">{c}</div>'
                "</div>".format(
                    u=html.escape(it["url"]),
                    t=html.escape(it["title"]),
                    s=html.escape(it["source"]),
                    p=html.escape(it["published"]),
                    c=html.escape(it["preview"]),
                )
            )

    doc = """<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>AutoSpaceNews 抓取预览（免 Key）</title>
<style>
body{{font-family:-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;background:#f7f7f5;color:#1f1f1d;margin:0;padding:32px 20px}}
.wrap{{max-width:860px;margin:0 auto}}
.sum{{background:#fff;border:1px solid #e3e1da;border-radius:10px;padding:16px 20px;margin-bottom:24px;font-size:14px;line-height:1.8}}
.sum b{{font-weight:600}}
h1{{font-size:20px;font-weight:600;margin:0 0 16px}}
h2{{font-size:15px;font-weight:600;margin:26px 0 10px;padding-bottom:6px;border-bottom:1px solid #e3e1da}}
.cnt{{font-weight:400;color:#888780;font-size:13px;margin-left:6px}}
.card{{background:#fff;border:1px solid #e3e1da;border-radius:8px;padding:12px 14px;margin-bottom:10px}}
.card .t a{{color:#185FA5;text-decoration:none;font-size:14px;font-weight:500;line-height:1.5}}
.card .t a:hover{{text-decoration:underline}}
.card .m{{color:#888780;font-size:12px;margin-top:5px}}
.card .p{{color:#5f5e5a;font-size:12px;margin-top:6px;line-height:1.5}}
</style></head><body><div class="wrap">
<h1>AutoSpaceNews 抓取预览（免 API Key）</h1>
<div class="sum">
抓取时间：{now}<br>
原始条目 <b>{raw}</b> 条 → 标题关键词过滤掉 <b>{sk}</b> 条 → 去重后保留 <b>{{}}</b> 条<br>
耗时 <b>{{}}</b> 秒 · 未调用 DeepSeek，本次花费 ¥0<br>
<span style="color:#993C1D">这只是第 1~3 步。AI 摘要和中文翻译需要配置 API Key 后才会执行。</span>
</div>
{body}
</div></body></html>""".format(
        now=datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        raw=raw_count,
        sk=skipped,
        body="".join(rows),
        )
    # 上面 format 只填了前三个槽，剩下两个用 replace 补，避免可读性灾难
    doc = doc.replace("{}", str(len(items)), 1)
    doc = doc.replace("{}", "{:.1f}".format(elapsed), 1)
    with open(OUT_HTML, "w", encoding="utf-8") as f:
        f.write(doc)


if __name__ == "__main__":
    asyncio.run(main())
