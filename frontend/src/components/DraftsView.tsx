import React, { useState } from 'react'
import { CheckCircle2, Edit3, ExternalLink, FileText, Trash2 } from 'lucide-react'
import { api, mediaUrl } from '../api'
import type { DraftItem } from '../types'

interface Props {
  drafts: DraftItem[]
  onReload: () => Promise<void>
  onLoadDraft: (d: DraftItem) => void
  onToast: (msg: string, type?: 'info' | 'success' | 'error') => void
}

export const DraftsView: React.FC<Props> = ({ drafts, onReload, onLoadDraft, onToast }) => {
  const [filter, setFilter] = useState<'all' | 'draft' | 'published'>('all')

  const list = filter === 'all' ? drafts : drafts.filter((d) => d.status === filter)

  const handleDelete = async (id: string) => {
    await api.deleteDraft(id)
    await onReload()
    onToast('已删除记录', 'info')
  }

  return (
    <div className="flex-1 overflow-y-auto p-5 mc-grid-bg">
      <div className="max-w-5xl mx-auto space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <h2 className="text-base font-bold flex items-center gap-2">
            <FileText className="w-4 h-4 text-sky-400" />
            草稿箱与 B站发布历史
          </h2>
          <div className="flex gap-1 text-xs">
            {(
              [
                ['all', `全部 (${drafts.length})`],
                ['draft', `草稿 (${drafts.filter((d) => d.status === 'draft').length})`],
                ['published', `已发布 (${drafts.filter((d) => d.status === 'published').length})`],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setFilter(k)}
                className={`px-3 py-1.5 rounded-lg border ${
                  filter === k ? 'bg-sky-500/15 border-sky-400/40 text-sky-400 font-medium' : 'border-transparent'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        {list.length === 0 ? (
          <div
            className="rounded-2xl border border-dashed p-12 text-center text-xs"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
          >
            暂无草稿或发布记录。在「资讯工作台」选择新闻改写并保存/发布后将自动记录在此。
          </div>
        ) : (
          <div className="space-y-3">
            {list.map((d) => (
              <div
                key={d.id}
                className="rounded-2xl border p-4 space-y-3"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold">{d.title || '未命名动态'}</span>
                      {d.status === 'published' ? (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/15 text-emerald-400 border border-emerald-400/35 flex items-center gap-1">
                          <CheckCircle2 className="w-3 h-3" /> 已发布至 B站
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-500/15 text-amber-400 border border-amber-400/35">
                          草稿
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      更新于 {d.updated_at} {d.published_at ? `· 发布于 ${d.published_at}` : ''} · {d.images.length} 张配图
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {d.publish_url && (
                      <a
                        href={d.publish_url}
                        target="_blank"
                        rel="noreferrer"
                        className="px-2.5 py-1.5 rounded-lg text-xs border border-pink-400/35 text-pink-400 hover:bg-pink-500/15 flex items-center gap-1"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        查看 B站动态
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => onLoadDraft(d)}
                      className="px-2.5 py-1.5 rounded-lg text-xs border border-sky-400/35 text-sky-400 hover:bg-sky-500/15 flex items-center gap-1"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      载入编辑
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(d.id)}
                      className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-500/15"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <p className="text-xs whitespace-pre-wrap line-clamp-4 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  {d.content}
                </p>

                {d.images.length > 0 && (
                  <div className="flex gap-2 overflow-x-auto pb-1">
                    {d.images.map((u, i) => (
                      <img
                        key={u + i}
                        src={mediaUrl(u)}
                        alt=""
                        className="w-20 h-14 rounded-lg object-cover border shrink-0"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      />
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
