import React, { useState } from 'react'
import { CheckCircle2, Edit3, ExternalLink, Trash2 } from 'lucide-react'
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
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-4xl mx-auto space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <h1 className="text-[19px] font-semibold text-slate-900">草稿箱与 B站发布历史</h1>
          <div className="flex bg-slate-900/[0.04] p-1 rounded-[10px] text-[13px]">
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
                className={`px-3 py-1 rounded-[7px] crisp-transition ${
                  filter === k ? 'bg-white text-[#1D4ED8] font-semibold shadow-sm' : 'text-slate-600'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <section className="glass-panel rounded-[20px] overflow-hidden">
          {list.length === 0 ? (
            <div className="p-14 text-center text-[14px] text-slate-500">
              暂无草稿或发布记录。在资讯工作台生成文案并保存或发布后，会自动归档在这里。
            </div>
          ) : (
            <div className="divide-y divide-slate-900/10">
              {list.map((d) => (
                <article key={d.id} className="p-5 space-y-3 hover:bg-white/45 crisp-transition">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2.5 flex-wrap">
                        <h2 className="text-[16px] font-semibold text-slate-900">{d.title || '未命名动态'}</h2>
                        {d.status === 'published' ? (
                          <span className="inline-flex items-center gap-1 text-[13px] font-medium text-[#047857]">
                            <CheckCircle2 className="w-4 h-4" /> 已发布至 B站
                          </span>
                        ) : (
                          <span className="text-[13px] font-medium text-[#B45309]">草稿</span>
                        )}
                      </div>
                      <div className="text-[13px] text-slate-500 tabular-nums mt-0.5">
                        更新于 {d.updated_at}
                        {d.published_at ? ` · 发布于 ${d.published_at}` : ''} · {d.images.length} 张配图
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {d.publish_url && (
                        <a
                          href={d.publish_url}
                          target="_blank"
                          rel="noreferrer"
                          className="px-3 py-1.5 rounded-[9px] text-[13px] font-medium bg-white/80 border border-slate-900/12 text-slate-700 hover:text-[#1D4ED8] flex items-center gap-1"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          查看动态
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => onLoadDraft(d)}
                        className="px-3 py-1.5 rounded-[9px] text-[13px] font-medium bg-[#1D4ED8]/10 text-[#1D4ED8] hover:bg-[#1D4ED8] hover:text-white flex items-center gap-1 crisp-transition"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        载入编辑
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(d.id)}
                        className="p-1.5 rounded-[8px] text-slate-400 hover:text-[#BE123C]"
                        aria-label="删除"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  <p className="text-[14px] text-slate-700 whitespace-pre-wrap line-clamp-4 leading-relaxed max-w-[65ch]">
                    {d.content}
                  </p>

                  {d.images.length > 0 && (
                    <div className="flex gap-2 overflow-x-auto pt-1">
                      {d.images.map((u, i) => (
                        <img
                          key={u + i}
                          src={mediaUrl(u)}
                          alt=""
                          className="w-24 aspect-[3/2] rounded-[10px] object-cover shrink-0"
                        />
                      ))}
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
