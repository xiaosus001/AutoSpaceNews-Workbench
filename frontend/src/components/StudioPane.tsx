import React, { useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Eye,
  ImagePlus,
  Loader2,
  Map as MapIcon,
  Save,
  Send,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { api, mediaUrl } from '../api'
import type { BiliAccount, NotamItem, Story } from '../types'

interface Props {
  open: boolean
  stories: Story[]
  notamContext: NotamItem | null
  draftId: string
  content: string
  selectedImages: string[]
  candidateImages: string[]
  bili: BiliAccount
  onClose: () => void
  onContentChange: (v: string) => void
  onSelectedImagesChange: (imgs: string[]) => void
  onAddCandidateImages: (imgs: string[]) => void
  onRemoveStory: (storyId: string) => void
  onClearNotam: () => void
  onClearAll: () => void
  onOpenBiliModal: () => void
  onGoToNotamMap: () => void
  onPublished: (publishUrl: string) => void
  onDraftSaved: (draftId: string) => void
  onToast: (msg: string, type?: 'info' | 'success' | 'error') => void
}

const STYLES = [
  { id: 'breaking', label: '航天快讯' },
  { id: 'explainer', label: '硬核科普' },
  { id: 'daily_digest', label: '航天日报' },
  { id: 'notam_alert', label: '航警预告' },
]

const QUICK_TAGS = ['#航天#', '#商业航天#', '#火箭发射#', '#SpaceX#', '#中国航天#', '#深空探测#', '#航警#']

export const StudioPane: React.FC<Props> = ({
  open,
  stories,
  notamContext,
  draftId,
  content,
  selectedImages,
  candidateImages,
  bili,
  onClose,
  onContentChange,
  onSelectedImagesChange,
  onAddCandidateImages,
  onRemoveStory,
  onClearNotam,
  onClearAll,
  onOpenBiliModal,
  onGoToNotamMap,
  onPublished,
  onDraftSaved,
  onToast,
}) => {
  const [style, setStyle] = useState<string>('breaking')
  const [customPrompt, setCustomPrompt] = useState('')
  const [rewriting, setRewriting] = useState(false)
  const [extracting, setExtracting] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [previewMode, setPreviewMode] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const handleRewrite = async () => {
    if (stories.length === 0 && !notamContext) {
      onToast('请先从列表选择至少一条新闻或航警素材', 'error')
      return
    }
    setRewriting(true)
    try {
      const effectiveStyle = stories.length > 1 && style === 'breaking' ? 'daily_digest' : style
      const res = await api.aiRewrite({
        story_ids: stories.map((s) => s.story_id),
        style: effectiveStyle,
        custom_instruction: customPrompt,
        notam_id: notamContext?.id,
      })
      onContentChange(res.content)
      onToast('AI 文案已生成，可自由微调后发布', 'success')
    } catch (e: any) {
      onToast(e.message || 'AI 改写失败', 'error')
    } finally {
      setRewriting(false)
    }
  }

  const handleExtractMoreImages = async () => {
    if (stories.length === 0) return
    setExtracting(true)
    try {
      const merged: string[] = []
      for (const s of stories.slice(0, 3)) {
        const res = await api.extractStoryImages(s.story_id)
        for (const u of res.images || []) {
          if (!merged.includes(u)) merged.push(u)
        }
      }
      if (merged.length > 0) {
        onAddCandidateImages(merged)
        if (selectedImages.length === 0) {
          onSelectedImagesChange(merged.slice(0, 3))
        }
        onToast(`已从原文提取 ${merged.length} 张候选图片`, 'success')
      } else {
        onToast('未在原文中提取到更多高清配图', 'info')
      }
    } catch (e: any) {
      onToast(e.message || '提取图片失败', 'error')
    } finally {
      setExtracting(false)
    }
  }

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    if (!files.length) return
    setUploading(true)
    try {
      const added: string[] = []
      for (const f of files.slice(0, 9 - selectedImages.length)) {
        const res = await api.uploadImage(f)
        added.push(res.url)
      }
      if (added.length) {
        onAddCandidateImages(added)
        onSelectedImagesChange([...selectedImages, ...added].slice(0, 9))
        onToast(`已上传 ${added.length} 张本地图片`, 'success')
      }
    } catch (err: any) {
      onToast(err.message || '上传图片失败', 'error')
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const toggleImage = (url: string) => {
    if (selectedImages.includes(url)) {
      onSelectedImagesChange(selectedImages.filter((u) => u !== url))
    } else {
      if (selectedImages.length >= 9) {
        onToast('B站图文动态最多支持 9 张图片', 'info')
        return
      }
      onSelectedImagesChange([...selectedImages, url])
    }
  }

  const moveImage = (idx: number, dir: -1 | 1) => {
    const next = [...selectedImages]
    const target = idx + dir
    if (target < 0 || target >= next.length) return
    ;[next[idx], next[target]] = [next[target], next[idx]]
    onSelectedImagesChange(next)
  }

  const handleSaveDraft = async () => {
    if (!content.trim() && selectedImages.length === 0) {
      onToast('内容和图片均为空，无需保存', 'info')
      return
    }
    setSaving(true)
    try {
      const firstLine = content.trim().split('\n')[0]?.slice(0, 40) || stories[0]?.title_zh || '航天动态草稿'
      const res = await api.saveDraft({
        id: draftId || undefined,
        platform: 'bilibili_dynamic',
        title: firstLine,
        content,
        images: selectedImages,
        story_ids: stories.map((s) => s.story_id),
        status: 'draft',
      })
      onDraftSaved(res.draft.id)
      onToast('已存入草稿箱', 'success')
    } catch (e: any) {
      onToast(e.message || '保存草稿失败', 'error')
    } finally {
      setSaving(false)
    }
  }

  const handlePublish = async () => {
    if (!bili.logged_in) {
      onOpenBiliModal()
      return
    }
    if (!content.trim()) {
      onToast('请先输入或由 AI 生成动态文案', 'error')
      return
    }
    setPublishing(true)
    try {
      const res = await api.publishBili({
        content,
        images: selectedImages,
        story_ids: stories.map((s) => s.story_id),
        draft_id: draftId || undefined,
        title: content.trim().split('\n')[0]?.slice(0, 40),
      })
      onToast(`已发布至 B站动态（附 ${res.uploaded_count} 张配图）`, 'success')
      onPublished(res.publish_url)
    } catch (e: any) {
      onToast(e.message || '发布失败', 'error')
    } finally {
      setPublishing(false)
    }
  }

  return (
    <aside
      aria-label="B站创作台"
      className={`fixed top-[72px] right-4 bottom-4 w-[min(92vw,456px)] glass-elevated rounded-[20px] flex flex-col overflow-hidden z-20 crisp-transition ${
        open ? 'translate-x-0 opacity-100 pointer-events-auto' : 'translate-x-[108%] opacity-0 pointer-events-none'
      }`}
    >
      {/* Header */}
      <div className="px-5 py-3.5 border-b border-slate-900/10 flex items-center justify-between shrink-0">
        <h2 className="text-[15px] font-semibold text-slate-900">B站图文动态创作台</h2>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setPreviewMode((p) => !p)}
            className={`px-2.5 py-1 rounded-[8px] text-[13px] font-medium flex items-center gap-1 crisp-transition ${
              previewMode ? 'bg-[#1D4ED8]/10 text-[#1D4ED8]' : 'text-slate-600 hover:bg-slate-900/5'
            }`}
          >
            <Eye className="w-4 h-4" />
            {previewMode ? '返回编辑' : '预览'}
          </button>
          {(stories.length > 0 || content || selectedImages.length > 0 || notamContext) && (
            <button
              type="button"
              onClick={onClearAll}
              className="p-1.5 rounded-[8px] text-slate-500 hover:text-[#BE123C] hover:bg-rose-50"
              aria-label="清空创作台"
              title="清空创作台"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-[8px] text-slate-500 hover:text-slate-900 hover:bg-slate-900/5"
            aria-label="收起创作台"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
        {/* Loaded Material */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[13px] text-slate-600">
            <span>
              已载入素材 <span className="tabular-nums font-medium text-slate-900">{stories.length}</span> 条
              {notamContext ? ' + 航警 1 条' : ''}
            </span>
            {stories.length > 0 && (
              <button
                type="button"
                onClick={handleExtractMoreImages}
                disabled={extracting}
                className="text-[#1D4ED8] font-medium hover:underline flex items-center gap-1 disabled:opacity-50"
              >
                {extracting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ImagePlus className="w-3.5 h-3.5" />}
                抓取原文配图
              </button>
            )}
          </div>

          {stories.length === 0 && !notamContext ? (
            <p className="text-[13px] text-slate-500 py-2">
              点击左侧新闻中的「载入创作台」，或勾选多条新闻合并生成今日航天日报。
            </p>
          ) : (
            <div className="divide-y divide-slate-900/8 max-h-32 overflow-y-auto">
              {stories.map((s) => (
                <div key={s.story_id} className="flex items-center justify-between gap-2 py-2 text-[13px]">
                  <span className="truncate font-medium text-slate-800">{s.title_zh || s.title}</span>
                  <button
                    type="button"
                    onClick={() => onRemoveStory(s.story_id)}
                    className="shrink-0 text-slate-400 hover:text-[#BE123C]"
                    aria-label="移除素材"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ))}
              {notamContext && (
                <div className="flex items-center justify-between gap-2 py-2 text-[13px] text-[#B45309]">
                  <span className="truncate font-medium">航警：{notamContext.title}</span>
                  <button type="button" onClick={onClearNotam} className="shrink-0 hover:text-[#BE123C]">
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* AI Copywriter */}
        <div className="pt-4 border-t border-slate-900/10 space-y-2.5">
          <div className="flex items-center gap-1 bg-slate-900/[0.04] p-1 rounded-[10px]">
            {STYLES.map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => setStyle(st.id)}
                className={`flex-1 py-1.5 rounded-[7px] text-[13px] crisp-transition ${
                  style === st.id ? 'bg-white text-[#1D4ED8] font-semibold shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={customPrompt}
              onChange={(e) => setCustomPrompt(e.target.value)}
              placeholder="可选：补充改写要求（如更简洁、突出对比）"
              className="flex-1 text-[13px] px-3 py-2 rounded-[10px] glass-input"
            />
            <button
              type="button"
              onClick={handleRewrite}
              disabled={rewriting}
              className="px-3.5 py-2 rounded-[10px] text-[13px] font-medium bg-[#1D4ED8] hover:bg-[#1E40AF] text-white disabled:opacity-50 flex items-center gap-1.5 shrink-0 crisp-transition"
            >
              {rewriting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              AI 改写
            </button>
          </div>
        </div>

        {/* Editor or Bilibili Preview */}
        {previewMode ? (
          <div className="pt-4 border-t border-slate-900/10 space-y-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-slate-200 flex items-center justify-center text-[13px] font-semibold text-slate-700 overflow-hidden">
                {bili.face ? <img src={mediaUrl(bili.face)} alt="" className="w-full h-full object-cover" /> : 'UP'}
              </div>
              <div>
                <div className="text-[14px] font-semibold text-slate-900">{bili.uname || '你的 B站账号'}</div>
                <div className="text-[13px] text-slate-500">刚刚 · 图文动态预览</div>
              </div>
            </div>
            <div className="text-[14px] leading-relaxed text-slate-800 whitespace-pre-wrap break-words">
              {content || '尚未输入动态正文'}
            </div>
            {selectedImages.length > 0 && (
              <div
                className={`grid gap-2 ${
                  selectedImages.length === 1
                    ? 'grid-cols-1'
                    : selectedImages.length <= 4
                    ? 'grid-cols-2'
                    : 'grid-cols-3'
                }`}
              >
                {selectedImages.map((u, i) => (
                  <img
                    key={u + i}
                    src={mediaUrl(u)}
                    alt=""
                    className="w-full aspect-[3/2] object-cover rounded-[10px]"
                  />
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="pt-4 border-t border-slate-900/10 space-y-2">
            <div className="flex items-center justify-between text-[13px] text-slate-600">
              <span>动态正文</span>
              <span className="tabular-nums text-slate-500">{content.length} / 2000</span>
            </div>
            <textarea
              rows={9}
              value={content}
              onChange={(e) => onContentChange(e.target.value)}
              placeholder="点击上方「AI 改写」生成 B站纯文本动态，或直接在此编辑..."
              className="w-full rounded-[12px] p-3 text-[14px] leading-relaxed glass-input resize-y"
            />
            <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
              {QUICK_TAGS.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => onContentChange(content + (content.endsWith(' ') || !content ? '' : ' ') + tag)}
                  className="px-2 py-0.5 rounded-[6px] text-[13px] text-slate-600 hover:text-[#1D4ED8] hover:bg-[#1D4ED8]/10 crisp-transition"
                >
                  {tag}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Images Deck */}
        <div className="pt-4 border-t border-slate-900/10 space-y-3">
          <div className="flex items-center justify-between text-[13px] text-slate-600">
            <span>
              已选配图 <span className="tabular-nums font-semibold text-slate-900">{selectedImages.length}/9</span>
            </span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={onGoToNotamMap}
                className="text-slate-700 hover:text-[#1D4ED8] font-medium flex items-center gap-1"
              >
                <MapIcon className="w-3.5 h-3.5" />
                航警截图
              </button>
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                disabled={uploading}
                className="text-[#1D4ED8] font-medium hover:underline flex items-center gap-1"
              >
                {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                上传图片
              </button>
              <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={handleUploadFile} />
            </div>
          </div>

          {selectedImages.length > 0 && (
            <div className="grid grid-cols-3 gap-2">
              {selectedImages.map((u, idx) => (
                <div key={u + idx} className="relative group rounded-[10px] overflow-hidden aspect-[3/2] bg-slate-200">
                  <img src={mediaUrl(u)} alt="" className="w-full h-full object-cover" />
                  <span className="absolute top-1.5 left-1.5 w-5 h-5 rounded-full bg-[#1D4ED8] text-white text-[13px] tabular-nums font-semibold flex items-center justify-center shadow-sm">
                    {idx + 1}
                  </span>
                  <div className="absolute inset-x-0 bottom-0 bg-slate-900/70 opacity-0 group-hover:opacity-100 crisp-transition flex items-center justify-around py-1">
                    <button
                      type="button"
                      onClick={() => moveImage(idx, -1)}
                      disabled={idx === 0}
                      className="p-0.5 text-white disabled:opacity-30"
                      aria-label="前移"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleImage(u)}
                      className="p-0.5 text-rose-300"
                      aria-label="移除"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveImage(idx, 1)}
                      disabled={idx === selectedImages.length - 1}
                      className="p-0.5 text-white disabled:opacity-30"
                      aria-label="后移"
                    >
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {candidateImages.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[13px] text-slate-500">候选配图（点击选择）</div>
              <div className="grid grid-cols-4 gap-2">
                {candidateImages.map((u) => {
                  const picked = selectedImages.includes(u)
                  return (
                    <button
                      key={u}
                      type="button"
                      onClick={() => toggleImage(u)}
                      className={`relative rounded-[8px] overflow-hidden aspect-[3/2] crisp-transition ${
                        picked ? 'ring-2 ring-[#1D4ED8]' : 'opacity-80 hover:opacity-100'
                      }`}
                    >
                      <img src={mediaUrl(u)} alt="" loading="lazy" className="w-full h-full object-cover" />
                      {picked && (
                        <span className="absolute top-1 right-1 w-4 h-4 rounded-full bg-[#1D4ED8] text-white flex items-center justify-center">
                          <Check className="w-3 h-3 stroke-[3]" />
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Footer */}
      <div className="px-5 py-3.5 border-t border-slate-900/10 bg-white/50 flex items-center gap-2.5 shrink-0">
        <button
          type="button"
          onClick={handleSaveDraft}
          disabled={saving}
          className="px-4 py-2 rounded-[10px] text-[14px] font-medium bg-white/85 border border-slate-900/12 text-slate-700 hover:bg-white flex items-center gap-1.5 crisp-transition"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          存草稿
        </button>

        <button
          type="button"
          onClick={handlePublish}
          disabled={publishing}
          className="flex-1 py-2 px-4 rounded-[10px] text-[14px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white shadow-sm disabled:opacity-50 flex items-center justify-center gap-1.5 crisp-transition"
        >
          {publishing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
          {bili.logged_in ? '发布到 B站动态' : '绑定 B站后发布'}
        </button>
      </div>
    </aside>
  )
}
