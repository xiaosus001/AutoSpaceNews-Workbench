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
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const list = filter === 'all' ? drafts : drafts.filter((d) => d.status === filter)

  const handleDelete = async (id: string) => {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id)
      return
    }
    setConfirmDeleteId(null)
    await api.deleteDraft(id)
    await onReload()
    onToast('已删除记录', 'info')
  }

  return (
    <div className="flex-1 overflow-y-auto p-4">
      <div className="max-w-4xl mx-auto space-y-3.5">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <h1 className="text-[17px] font-semibold text-[#24211D]">草稿箱与 B站发布历史</h1>
          <div className="flex bg-[#E2DCD0] p-0.5 rounded-[7px] text-[13px]">
            {(
              [
                ['all', `全部 (${drafts.length})`],
                ['draft', `草稿 (${drafts.filter((d) => d.status === 'draft').length})`],
                ['published', `已发布 (${drafts.filter((d) => d.status === 'published').length})`],
              ] as const
            ).map(([k, lbl]) => (
              <button key={k} type="button" onClick={() => setFilter(k)} className={`px-2.5 py-0.5 rounded-[5px] ${filter === k ? 'bg-[#F4F1EA] text-[#4E5D78] font-semibold shadow-sm' : 'text-[#544E45]'}`}>
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <section className="monet-pane overflow-hidden">
          {list.length === 0 ? (
            <div className="p-12 text-center text-[14px] text-[#787166]">暂无草稿或发布记录。</div>
          ) : (
            <div className="divide-y divide-[#D8D1C4]">
              {list.map((d) => (
                <article key={d.id} className="p-4 space-y-2.5 hover:bg-[#ECE7DE]">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="text-[15px] font-semibold text-[#24211D]">{d.title || '未命名动态'}</h2>
                        {d.status === 'published' ? (
                          <span className="inline-flex items-center gap-1 text-[13px] font-medium text-[#3A6F5E]">
                            <CheckCircle2 className="w-3.5 h-3.5" /> 已发布
                          </span>
                        ) : (
                          <span className="text-[13px] font-medium text-[#A66332]">草稿</span>
                        )}
                      </div>
                      <div className="text-[13px] text-[#787166] tabular-nums">
                        {d.updated_at}{d.published_at ? ` · 发布于 ${d.published_at}` : ''} · {d.images.length} 张配图
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {d.publish_url && (
                        <a href={d.publish_url} target="_blank" rel="noreferrer" className="px-2.5 py-1 rounded-[7px] text-[13px] bg-[#F4F1EA] border border-[#C4BBA9] text-[#544E45] hover:text-[#4E5D78] flex items-center gap-1">
                          <ExternalLink className="w-3.5 h-3.5" /> 查看动态
                        </a>
                      )}
                      <button type="button" onClick={() => onLoadDraft(d)} className="px-2.5 py-1 rounded-[7px] text-[13px] font-medium bg-[#E4E8EE] text-[#4E5D78] hover:bg-[#4E5D78] hover:text-white flex items-center gap-1">
                        <Edit3 className="w-3.5 h-3.5" /> 载入编辑
                      </button>
                      {confirmDeleteId === d.id ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleDelete(d.id)}
                            aria-label="确认删除草稿"
                            className="px-2 py-1 rounded-[6px] text-[12px] font-medium bg-[#A8465B] text-white"
                          >
                            确认删除
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            aria-label="取消删除"
                            className="px-2 py-1 rounded-[6px] text-[12px] bg-[#E2DCD0] text-[#544E45]"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleDelete(d.id)}
                          aria-label="删除草稿"
                          title="删除草稿"
                          className="p-1 text-[#787166] hover:text-[#A8465B]"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  <p className="text-[14px] text-[#544E45] whitespace-pre-wrap line-clamp-3 leading-relaxed max-w-[65ch]">{d.content}</p>
                  {d.images.length > 0 && (
                    <div className="flex gap-2 overflow-x-auto">
                      {d.images.map((u, i) => (
                        <img key={u + i} src={mediaUrl(u)} alt="" className="w-20 aspect-[3/2] rounded-[7px] object-cover shrink-0" />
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
