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
        <div className="flex flex-col max-h-[86vh] bg-[#F4F1EA]">
          {/* Header: Title jumps to original URL */}
          <div className="px-5 py-3.5 border-b border-[#D8D1C4] bg-[#ECE7DE] flex items-start justify-between gap-3 shrink-0">
            <div className="min-w-0 space-y-1">
              <a
                href={primaryUrl}
                target="_blank"
                rel="noreferrer"
                className="text-[16px] font-semibold text-[#24211D] hover:text-[#4E5D78] leading-snug inline-flex items-baseline gap-1.5"
                title="点击跳转到原文链接"
              >
                <span>{story.title_zh || story.title}</span>
                <ExternalLink className="w-3.5 h-3.5 text-[#787166] shrink-0" />
              </a>
              {story.title_zh && story.title && story.title_zh !== story.title && (
                <div className="text-[12px] text-[#787166] truncate">{story.title}</div>
              )}
              <div className="flex items-center gap-2 flex-wrap text-[12px] text-[#544E45]">
                <span className="tabular-nums text-[#787166]">{story.published_at?.slice(0, 16)}</span>
                {(story.sources || []).map((src, i) => (
                  <a
                    key={src.url + i}
                    href={src.url}
                    target="_blank"
                    rel="noreferrer"
                    className="px-1.5 py-0.5 rounded bg-[#E2DCD0] hover:bg-[#E4E8EE] hover:text-[#4E5D78] inline-flex items-center gap-1"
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
              className="p-1.5 rounded-[7px] text-[#787166] hover:bg-[#E2DCD0] hover:text-[#24211D] shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Mode Switcher & Actions Bar */}
          <div className="px-5 py-2.5 border-b border-[#D8D1C4] bg-[#F4F1EA] flex items-center justify-between gap-2 flex-wrap shrink-0">
            <div className="flex items-center gap-1 bg-[#E2DCD0] p-0.5 rounded-[8px]">
              <button
                type="button"
                onClick={() => setMode('short')}
                className={`px-3 py-1 rounded-[6px] text-[13px] flex items-center gap-1.5 crisp-transition ${
                  mode === 'short'
                    ? 'bg-[#F4F1EA] text-[#4E5D78] font-semibold shadow-sm'
                    : 'text-[#544E45] hover:text-[#24211D]'
                }`}
              >
                <AlignLeft className="w-3.5 h-3.5" />
                <span>缩略短文本 (~400字)</span>
                <span className="tabular-nums text-[12px] text-[#787166]">
                  {shortText.length}字
                </span>
              </button>
              <button
                type="button"
                onClick={() => setMode('long')}
                className={`px-3 py-1 rounded-[6px] text-[13px] flex items-center gap-1.5 crisp-transition ${
                  mode === 'long'
                    ? 'bg-[#F4F1EA] text-[#4E5D78] font-semibold shadow-sm'
                    : 'text-[#544E45] hover:text-[#24211D]'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>汇总长文本</span>
                <span className="tabular-nums text-[12px] text-[#787166]">
                  {longText.length}字
                </span>
              </button>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => fetchDigest(story, true)}
                disabled={loading}
                className="px-2.5 py-1 rounded-[7px] text-[12px] font-medium bg-[#ECE7DE] border border-[#C4BBA9] text-[#544E45] hover:text-[#24211D] flex items-center gap-1 disabled:opacity-50"
                title="重新抓取多源原文并生成短文与长文汇总"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                重新汇总
              </button>
              <button
                type="button"
                onClick={handleCopy}
                disabled={!activeText}
                className="px-2.5 py-1 rounded-[7px] text-[12px] font-medium bg-[#ECE7DE] border border-[#C4BBA9] text-[#544E45] hover:text-[#4E5D78] flex items-center gap-1 disabled:opacity-50"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-[#3A6F5E]" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? '已复制' : '复制'}
              </button>
              <button
                type="button"
                onClick={() => {
                  onSendToStudio(story, activeText)
                  onClose()
                }}
                disabled={!activeText}
                className="px-3 py-1 rounded-[7px] text-[12px] font-semibold bg-[#4E5D78] hover:bg-[#3D4B63] text-white flex items-center gap-1 disabled:opacity-50"
              >
                <Send className="w-3 h-3" />
                载入创作台
              </button>
            </div>
          </div>

          {/* Reading Body */}
          <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
            {loading && (
              <div className="px-3.5 py-2.5 rounded-[8px] bg-[#E4E8EE] border border-[#D4D6EE] text-[13px] text-[#4E5D78] flex items-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span>正在抓取多源原文并汇总生成约 400 字缩略短文与完整长文（生成后自动缓存，下次秒开）...</span>
              </div>
            )}

            <div className="flex items-center gap-2 text-[12px] text-[#787166]">
              <FileText className="w-3.5 h-3.5 text-[#4E5D78]" />
              <span>
                {mode === 'short'
                  ? '精华缩略版（约 400 字，适合快速扫读或直接发布 B站动态）'
                  : '多源完整汇总长文本（融合原文细节、技术参数与背景脉络）'}
              </span>
              {usedAi === false && <span className="px-1.5 py-0.5 rounded bg-[#F2E7D9] text-[#A66332]">本地原文提取</span>}
            </div>

            <div className="text-[15px] leading-[1.8] text-[#24211D] whitespace-pre-wrap break-words max-w-[70ch]">
              {activeText || (loading ? '正在汇总正文内容...' : '暂无正文汇总内容，请点击上方「重新汇总」。')}
            </div>

            {images.length > 0 && (
              <div className="pt-4 border-t border-[#D8D1C4] space-y-2">
                <div className="text-[12px] font-medium text-[#787166]">关联配图 ({images.length})</div>
                <div className="flex gap-2.5 overflow-x-auto pb-1">
                  {images.map((u, idx) => (
                    <a
                      key={u + idx}
                      href={mediaUrl(u)}
                      target="_blank"
                      rel="noreferrer"
                      className="w-40 aspect-[3/2] rounded-[8px] overflow-hidden bg-[#E2DCD0] border border-[#D8D1C4] shrink-0 block"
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
