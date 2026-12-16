import React, { useEffect, useRef, useState } from 'react'
import {
  AlignLeft,
  BookOpen,
  Check,
  Copy,
  ExternalLink,
  FileText,
  Loader2,
  RefreshCw,
  Send,
  X,
} from 'lucide-react'
import { api, mediaUrl } from '../api'
import type { Story } from '../types'

interface Props {
  story: Story | null
  onClose: () => void
  onStoryUpdated: (updated: Story) => void
  onSendToStudio: (story: Story, text: string) => void
  onToast: (msg: string, type?: 'info' | 'success' | 'error') => void
}

export const StoryReaderModal: React.FC<Props> = ({
  story,
  onClose,
  onStoryUpdated,
  onSendToStudio,
  onToast,
}) => {
  const dlgRef = useRef<HTMLDialogElement>(null)
  const [mode, setMode] = useState<'short' | 'long'>('short')
  const [shortText, setShortText] = useState('')
  const [longText, setLongText] = useState('')
  const [loading, setLoading] = useState(false)
  const [usedAi, setUsedAi] = useState<boolean | null>(null)
  const [copied, setCopied] = useState(false)
  const [brokenImgs, setBrokenImgs] = useState<Record<string, boolean>>({})

  useEffect(() => {
    const dlg = dlgRef.current
    if (!dlg) return
    if (story && !dlg.open) dlg.showModal()
    else if (!story && dlg.open) dlg.close()
  }, [story])

  const fetchDigest = async (target: Story, force = false) => {
    setLoading(true)
    try {
      const res = await api.getStoryDigest(target.story_id, force)
      setShortText(res.short_text || '')
      setLongText(res.long_text || '')
      setUsedAi(res.used_ai)
      if (res.story) onStoryUpdated(res.story)
      if (force) onToast('已重新抓取原文并更新汇总文本', 'success')
    } catch (e: any) {
      onToast(e.message || '汇总生成失败，已显示本地摘要', 'error')
      setShortText(target.summary || '')
      setLongText(target.content_raw || target.summary || '')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!story) return
    setCopied(false)
    setBrokenImgs({})
    if (story.short_text && story.long_text) {
      setShortText(story.short_text)
      setLongText(story.long_text)
      setUsedAi(true)
      setLoading(false)
    } else {
      setShortText(story.summary || '')
      setLongText(story.content_raw || story.summary || '')
      setUsedAi(null)
      fetchDigest(story, false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [story?.story_id])

  const activeText = mode === 'short' ? shortText : longText
  const primaryUrl = story?.sources?.[0]?.url || '#'
  const images = (story?.images?.length ? story.images : story?.cover_image ? [story.cover_image] : []).filter(
    (u) => u && !brokenImgs[u]
  )

  const handleCopy = async () => {
    if (!activeText.trim()) return
    try {
      await navigator.clipboard.writeText(activeText)
      setCopied(true)
      onToast(mode === 'short' ? '已复制 400 字缩略短文本' : '已复制完整汇总长文本', 'success')
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      onToast('复制失败，请手动选中复制', 'error')
    }
  }

  return (
    <dialog
      ref={dlgRef}
      className="monet-dialog monet-dialog-wide"
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === dlgRef.current) onClose()
      }}
    >
      {story && (
        <div className="flex flex-col max-h-[86vh] bg-[#FAFBF9]">
          {/* Header: Title jumps to original URL */}
          <div className="px-5 py-3.5 border-b border-[#D4DDD4] bg-[#F1F4F1] flex items-start justify-between gap-3 shrink-0">
            <div className="min-w-0 space-y-1">
              <a
                href={primaryUrl}
                target="_blank"
                rel="noreferrer"
                className="text-[16px] font-semibold text-[#1B241E] hover:text-[#3B6E52] leading-snug inline-flex items-baseline gap-1.5"
                title="点击跳转到原文链接"
              >
                <span>{story.title_zh || story.title}</span>
                <ExternalLink className="w-3.5 h-3.5 text-[#6C7B70] shrink-0" />
              </a>
              {story.title_zh && story.title && story.title_zh !== story.title && (
                <div className="text-[12px] text-[#6C7B70] truncate">{story.title}</div>
              )}
              <div className="flex items-center gap-2 flex-wrap text-[12px] text-[#46544A]">
                <span className="tabular-nums text-[#6C7B70]">{story.published_at?.slice(0, 16)}</span>
                {(story.sources || []).map((src, i) => (
                  <a
                    key={src.url + i}
                    href={src.url}
                    target="_blank"
                    rel="noreferrer"
                    className="px-1.5 py-0.5 rounded bg-[#E1E9E1] hover:bg-[#D5E2D5] hover:text-[#3B6E52] inline-flex items-center gap-1"
                  >
                    <span>{src.source}</span>
                    <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                ))}
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭阅读器"
              className="p-1.5 rounded-[7px] text-[#6C7B70] hover:bg-[#E1E9E1] hover:text-[#1B241E] shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Mode Switcher & Actions Bar */}
          <div className="px-5 py-2.5 border-b border-[#D4DDD4] bg-[#FAFBF9] flex items-center justify-between gap-2 flex-wrap shrink-0">
            <div className="flex items-center gap-1 bg-[#E1E9E1] p-0.5 rounded-[8px]">
              <button
                type="button"
                onClick={() => setMode('short')}
                className={`px-3 py-1 rounded-[6px] text-[13px] flex items-center gap-1.5 crisp-transition ${
                  mode === 'short'
                    ? 'bg-[#FAFBF9] text-[#3B6E52] font-semibold shadow-sm'
                    : 'text-[#46544A] hover:text-[#1B241E]'
                }`}
              >
                <AlignLeft className="w-3.5 h-3.5" />
                <span>缩略短文本 (~400字)</span>
                <span className="tabular-nums text-[12px] text-[#6C7B70]">
                  {shortText.length}字
                </span>
              </button>
              <button
                type="button"
                onClick={() => setMode('long')}
                className={`px-3 py-1 rounded-[6px] text-[13px] flex items-center gap-1.5 crisp-transition ${
                  mode === 'long'
                    ? 'bg-[#FAFBF9] text-[#3B6E52] font-semibold shadow-sm'
                    : 'text-[#46544A] hover:text-[#1B241E]'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>汇总长文本</span>
                <span className="tabular-nums text-[12px] text-[#6C7B70]">
                  {longText.length}字
                </span>
              </button>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => fetchDigest(story, true)}
                disabled={loading}
                className="px-2.5 py-1 rounded-[7px] text-[12px] font-medium bg-[#F1F4F1] border border-[#BCC9BC] text-[#46544A] hover:text-[#1B241E] flex items-center gap-1 disabled:opacity-50"
                title="重新抓取多源原文并生成短文与长文汇总"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                重新汇总
              </button>
              <button
                type="button"
                onClick={handleCopy}
                disabled={!activeText}
                className="px-2.5 py-1 rounded-[7px] text-[12px] font-medium bg-[#F1F4F1] border border-[#BCC9BC] text-[#46544A] hover:text-[#3B6E52] flex items-center gap-1 disabled:opacity-50"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-[#2F6B4F]" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? '已复制' : '复制'}
              </button>
              <button
                type="button"
                onClick={() => {
                  onSendToStudio(story, activeText)
                  onClose()
                }}
                disabled={!activeText}
                className="px-3 py-1 rounded-[7px] text-[12px] font-semibold bg-[#3B6E52] hover:bg-[#2D5840] text-white flex items-center gap-1 disabled:opacity-50"
              >
                <Send className="w-3 h-3" />
                载入创作台
              </button>
            </div>
          </div>

          {/* Reading Body */}
          <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
            {loading && (
              <div className="px-3.5 py-2.5 rounded-[8px] bg-[#D5E2D5] border border-[#D4D6EE] text-[13px] text-[#3B6E52] flex items-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span>正在抓取多源原文并汇总生成约 400 字缩略短文与完整长文（生成后自动缓存，下次秒开）...</span>
              </div>
            )}

            <div className="flex items-center gap-2 text-[12px] text-[#6C7B70]">
              <FileText className="w-3.5 h-3.5 text-[#3B6E52]" />
              <span>
                {mode === 'short'
                  ? '精华缩略版（约 400 字，适合快速扫读或直接发布 B站动态）'
                  : '多源完整汇总长文本（融合原文细节、技术参数与背景脉络）'}
              </span>
              {usedAi === false && <span className="px-1.5 py-0.5 rounded bg-[#F4EBDF] text-[#A36733]">本地原文提取</span>}
            </div>

            <div className="text-[15px] leading-[1.8] text-[#1B241E] whitespace-pre-wrap break-words max-w-[70ch]">
              {activeText || (loading ? '正在汇总正文内容...' : '暂无正文汇总内容，请点击上方「重新汇总」。')}
            </div>

            {images.length > 0 && (
              <div className="pt-4 border-t border-[#D4DDD4] space-y-2">
                <div className="text-[12px] font-medium text-[#6C7B70]">关联配图 ({images.length})</div>
                <div className="flex gap-2.5 overflow-x-auto pb-1">
                  {images.map((u, idx) => (
                    <a
                      key={u + idx}
                      href={mediaUrl(u)}
                      target="_blank"
                      rel="noreferrer"
                      className="w-40 aspect-[3/2] rounded-[8px] overflow-hidden bg-[#E1E9E1] border border-[#D4DDD4] shrink-0 block"
                    >
                      <img
                        src={mediaUrl(u)}
                        alt=""
                        loading="lazy"
                        onError={() => setBrokenImgs((prev) => ({ ...prev, [u]: true }))}
                        className="w-full h-full object-cover"
                      />
                    </a>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </dialog>
  )
}
