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
  stories: Story[]
  notamContext: NotamItem | null
  draftId: string
  content: string
  selectedImages: string[]
  candidateImages: string[]
  bili: BiliAccount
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

const QUICK_TAGS = ['#航天#', '#商业航天#', '#火箭发射#', '#SpaceX#', '#中国航天#', '#深空探测#', '#星舰#', '#航警#']

export const StudioPane: React.FC<Props> = ({
  stories,
  notamContext,
  draftId,
  content,
  selectedImages,
  candidateImages,
  bili,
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
      onToast('请先从左侧选择至少一条新闻或航警素材', 'error')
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
      onToast(`发布成功！（已上传 ${res.uploaded_count} 张配图）`, 'success')
      onPublished(res.publish_url)
    } catch (e: any) {
      onToast(e.message || '发布失败', 'error')
    } finally {
      setPublishing(false)
    }
  }

  return (
    <aside
      className="w-[410px] xl:w-[440px] shrink-0 border-l h-full flex flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
    >
      {/* Header */}
      <div
        className="px-4 py-2.5 border-b flex items-center justify-between shrink-0"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-pink-400" />
          <span className="text-xs font-semibold tracking-wide">B站图文动态创作台</span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setPreviewMode((p) => !p)}
            className={`px-2 py-1 rounded text-[11px] flex items-center gap-1 border ${
              previewMode ? 'bg-sky-500/15 border-sky-400/40 text-sky-400' : 'border-transparent hover:bg-slate-500/10'
            }`}
            style={previewMode ? undefined : { color: 'var(--text-secondary)' }}
          >
            <Eye className="w-3 h-3" />
            {previewMode ? '返回编辑' : '预览动态'}
          </button>
          {(stories.length > 0 || content || selectedImages.length > 0 || notamContext) && (
            <button
              type="button"
              onClick={onClearAll}
              className="p-1 rounded hover:bg-rose-500/15 text-rose-400"
              title="清空当前创作台"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
        {/* Loaded Material Pills */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
            <span>已载入素材（{stories.length} 条新闻{notamContext ? ' + 1 条航警' : ''}）</span>
            {stories.length > 0 && (
              <button
                type="button"
                onClick={handleExtractMoreImages}
                disabled={extracting}
                className="text-sky-400 hover:underline flex items-center gap-1 disabled:opacity-50"
              >
                {extracting ? <Loader2 className="w-3 h-3 animate-spin" /> : <ImagePlus className="w-3 h-3" />}
                抓取原文高清图
              </button>
            )}
          </div>

          {stories.length === 0 && !notamContext ? (
            <div
              className="rounded-lg border border-dashed p-3 text-xs text-center"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
            >
              点击新闻卡片上的「载入创作台」或勾选多条新闻合并生成航天日报
            </div>
          ) : (
            <div className="space-y-1 max-h-28 overflow-y-auto">
              {stories.map((s) => (
                <div
                  key={s.story_id}
                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-xs"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <span className="truncate">{s.title_zh || s.title}</span>
                  <button
                    type="button"
                    onClick={() => onRemoveStory(s.story_id)}
                    className="shrink-0 opacity-60 hover:opacity-100 hover:text-rose-400"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              {notamContext && (
                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-amber-400/35 bg-amber-500/10 text-xs text-amber-300">
                  <span className="truncate">航警：{notamContext.title}</span>
                  <button type="button" onClick={onClearNotam} className="shrink-0 hover:text-rose-400">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* AI Copywriter Controls */}
        <div
          className="rounded-xl border p-2.5 space-y-2"
          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between gap-1.5 flex-wrap">
            <div className="flex items-center gap-1 flex-wrap">
              {STYLES.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setStyle(st.id)}
                  className={`px-2 py-1 rounded-md text-[11px] border transition-colors ${
                    style === st.id
                      ? 'bg-sky-500/20 border-sky-400/45 text-sky-400 font-medium'
                      : 'border-transparent hover:bg-slate-500/10'
                  }`}
                  style={style === st.id ? undefined : { color: 'var(--text-secondary)' }}
                >
                  {st.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex gap-1.5">
            <input
              type="text"
              value={customPrompt}
              onChange={(e) => setCustomPrompt(e.target.value)}
              placeholder="可选：补充口吻要求（如更幽默/突出中国航天对比）"
              className="flex-1 text-xs px-2.5 py-1.5 rounded-lg border bg-transparent outline-none focus:border-sky-400"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
            <button
              type="button"
              onClick={handleRewrite}
              disabled={rewriting}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-gradient-to-r from-sky-500 to-cyan-400 text-slate-950 hover:opacity-95 disabled:opacity-50 flex items-center gap-1 shrink-0"
            >
              {rewriting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
              AI 改写
            </button>
          </div>
        </div>

        {/* Editor or Bilibili Live Preview */}
        {previewMode ? (
          <div
            className="rounded-xl border p-3.5 space-y-3"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-full bg-pink-500/20 border border-pink-400/40 flex items-center justify-center text-pink-400 text-xs font-bold overflow-hidden">
                {bili.face ? <img src={mediaUrl(bili.face)} alt="" className="w-full h-full object-cover" /> : 'UP'}
              </div>
              <div>
                <div className="text-xs font-semibold">{bili.uname || '你的 B站账号'}</div>
                <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  刚刚 · 图文动态预览
                </div>
              </div>
            </div>
            <div className="text-xs leading-relaxed whitespace-pre-wrap break-words">
              {content || '（尚未输入文案）'}
            </div>
            {selectedImages.length > 0 && (
              <div
                className={`grid gap-1.5 ${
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
                    className="w-full aspect-[4/3] object-cover rounded-lg border border-slate-700/40"
                  />
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
              <span>动态正文（纯文本，可直接编辑）</span>
              <span className="font-mono">{content.length} / 2000 字</span>
            </div>
            <textarea
              rows={9}
              value={content}
              onChange={(e) => onContentChange(e.target.value)}
              placeholder="点击上方「AI 改写」自动生成 B站图文动态文案，或直接在此撰写..."
              className="w-full rounded-xl border p-3 text-xs leading-relaxed bg-transparent outline-none focus:border-sky-400 resize-y"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
            <div className="flex items-center gap-1 flex-wrap">
              {QUICK_TAGS.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => onContentChange(content + (content.endsWith(' ') || !content ? '' : ' ') + tag)}
                  className="px-1.5 py-0.5 rounded text-[10px] border hover:border-sky-400/50 hover:text-sky-400 transition-colors"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                >
                  {tag}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Selected Images Deck (Max 9) */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
            <span>已选配图 ({selectedImages.length}/9，发帖按此顺序)</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onGoToNotamMap}
                className="text-amber-400 hover:underline flex items-center gap-1"
              >
                <MapIcon className="w-3 h-3" />
                航警截图
              </button>
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                disabled={uploading}
                className="text-sky-400 hover:underline flex items-center gap-1"
              >
                {uploading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
                上传本地图
              </button>
              <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={handleUploadFile} />
            </div>
          </div>

          {selectedImages.length > 0 && (
            <div className="grid grid-cols-3 gap-1.5">
              {selectedImages.map((u, idx) => (
                <div
                  key={u + idx}
                  className="relative group rounded-lg overflow-hidden border border-sky-400/45 aspect-[4/3] bg-slate-900"
                >
                  <img src={mediaUrl(u)} alt="" className="w-full h-full object-cover" />
                  <span className="absolute top-1 left-1 w-4 h-4 rounded-full bg-sky-500 text-slate-950 text-[10px] font-bold flex items-center justify-center">
                    {idx + 1}
                  </span>
                  <div className="absolute inset-x-0 bottom-0 bg-slate-950/75 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-around py-0.5">
                    <button
                      type="button"
                      onClick={() => moveImage(idx, -1)}
                      disabled={idx === 0}
                      className="p-0.5 text-slate-200 disabled:opacity-30"
                    >
                      <ArrowLeft className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleImage(u)}
                      className="p-0.5 text-rose-400"
                    >
                      <X className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveImage(idx, 1)}
                      disabled={idx === selectedImages.length - 1}
                      className="p-0.5 text-slate-200 disabled:opacity-30"
                    >
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Candidate Images Pool */}
          {candidateImages.length > 0 && (
            <div className="space-y-1 pt-1">
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                候选图片库（点击勾选/取消）
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {candidateImages.map((u) => {
                  const picked = selectedImages.includes(u)
                  return (
                    <button
                      key={u}
                      type="button"
                      onClick={() => toggleImage(u)}
                      className={`relative rounded-md overflow-hidden aspect-[4/3] border transition-all ${
                        picked ? 'border-sky-400 ring-1 ring-sky-400' : 'border-slate-700/40 opacity-75 hover:opacity-100'
                      }`}
                    >
                      <img src={mediaUrl(u)} alt="" loading="lazy" className="w-full h-full object-cover" />
                      {picked && (
                        <span className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-sky-500 text-slate-950 flex items-center justify-center">
                          <Check className="w-2.5 h-2.5 stroke-[3]" />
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

      {/* Action Footer */}
      <div
        className="p-3 border-t flex items-center gap-2 shrink-0"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
      >
        <button
          type="button"
          onClick={handleSaveDraft}
          disabled={saving}
          className="px-3 py-2 rounded-lg text-xs font-medium border hover:bg-slate-500/10 flex items-center gap-1.5"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
          存草稿
        </button>

        <button
          type="button"
          onClick={handlePublish}
          disabled={publishing}
          className="flex-1 py-2 px-4 rounded-lg text-xs font-semibold bg-pink-500 hover:bg-pink-400 text-white disabled:opacity-50 flex items-center justify-center gap-1.5 transition-colors"
        >
          {publishing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
          {bili.logged_in ? '一键发布到 B站动态' : '绑定 B站账号后发布'}
        </button>
      </div>
    </aside>
  )
}
