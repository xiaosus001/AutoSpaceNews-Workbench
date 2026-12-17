import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Eye,
  ImagePlus,
  Loader2,
  Map as MapIcon,
  Save,
  Send,
  Sparkles,
  Table2,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { api, mediaUrl } from '../api'
import type { BiliAccount, FeishuStatus, NotamItem, Story } from '../types'

interface Props {
  stories: Story[]
  notamContext: NotamItem | null
  draftId: string
  content: string
  selectedImages: string[]
  candidateImages: string[]
  bili: BiliAccount
  feishu: FeishuStatus
  onContentChange: (v: string) => void
  onSelectedImagesChange: (imgs: string[]) => void
  onAddCandidateImages: (imgs: string[]) => void
  onRemoveStory: (storyId: string) => void
  onClearNotam: () => void
  onClearAll: () => void
  onOpenBiliModal: () => void
  onOpenFeishuModal: () => void
  onGoToNotamMap: () => void
  onPublished: (publishUrl: string) => void
  onDraftSaved: (draftId: string) => void
  onStoryUpdated?: (updated: Story) => void
  onToast: (msg: string, type?: 'info' | 'success' | 'error') => void
}

const STYLES = [
  { id: 'breaking', label: '快讯' },
  { id: 'explainer', label: '科普' },
  { id: 'daily_digest', label: '日报' },
  { id: 'notam_alert', label: '航警' },
]

const QUICK_TAGS = ['#航天#', '#商业航天#', '#火箭发射#', '#SpaceX#', '#中国航天#', '#航警#']

const TIER1_OFFICIAL_DOMAINS = [
  'nasa.gov', 'esa.int', 'jaxa.jp', 'isro.gov.in', 'cnsa.gov.cn', 'cmse.gov.cn',
  'spacechina.com', 'spacex.com', 'blueorigin.com', 'rocketlabusa.com', 'ulalaunch.com',
  'arianespace.com', 'boeing.com', 'lockheedmartin.com', 'northropgrumman.com',
  'spaceforce.mil', 'faa.gov', 'noaa.gov', 'xinhuanet.com', 'news.cn', 'cctv.com',
  'people.com.cn', 'gov.cn', 'cas.cn',
]
const TIER2_AUTHORITATIVE_DOMAINS = [
  'spacenews.com', 'spaceflightnow.com', 'nasaspaceflight.com', 'arstechnica.com',
  'space.com', 'planetary.org', 'europeanspaceflight.com', 'payloadspace.com',
  'reuters.com', 'apnews.com', 'bbc.com', 'bbc.co.uk', 'nytimes.com',
  'theguardian.com', 'wsj.com', 'bloomberg.com', 'nature.com', 'science.org',
  'phys.org', 'scmp.com', 'stdaily.com', 'chinanews.com.cn', 'thepaper.cn',
]
const AGGREGATOR_DOMAINS = [
  'news.google.com', 'google.com', 'bing.com', 'msn.com', 'yahoo.com', 'apple.news',
  'flipboard.com', 'feedproxy.google.com', 'rsshub', 'toutiao.com', 'sohu.com',
  '163.com', 'sina.com.cn', 'eastmoney.com', 'stockstar.com', 'baidu.com', 'qq.com',
]

function scoreSourceUrl(url: string): { score: number; label: string; isAggregator: boolean } {
  try {
    const host = new URL(url).hostname.toLowerCase()
    if (TIER1_OFFICIAL_DOMAINS.some((d) => host === d || host.endsWith('.' + d))) {
      return { score: 100, label: '官方一手', isAggregator: false }
    }
    if (TIER2_AUTHORITATIVE_DOMAINS.some((d) => host === d || host.endsWith('.' + d))) {
      return { score: 80, label: '权威媒体', isAggregator: false }
    }
    if (AGGREGATOR_DOMAINS.some((d) => host.includes(d))) {
      return { score: 10, label: '聚合源', isAggregator: true }
    }
    return { score: 50, label: '独立媒体', isAggregator: false }
  } catch {
    return { score: 0, label: '', isAggregator: false }
  }
}

function rankStorySources(sources: Story['sources']) {
  return [...(sources || [])]
    .filter((s) => s.url && /^https?:\/\//i.test(s.url))
    .map((s) => ({ ...s, ...scoreSourceUrl(s.url) }))
    .sort((a, b) => b.score - a.score)
}

export const StudioPane: React.FC<Props> = ({
  stories,
  notamContext,
  draftId,
  content,
  selectedImages,
  candidateImages,
  bili,
  feishu,
  onContentChange,
  onSelectedImagesChange,
  onAddCandidateImages,
  onRemoveStory,
  onClearNotam,
  onClearAll,
  onOpenBiliModal,
  onOpenFeishuModal,
  onGoToNotamMap,
  onPublished,
  onDraftSaved,
  onStoryUpdated,
  onToast,
}) => {
  const [target, setTarget] = useState<'bili' | 'feishu'>('bili')
  const [style, setStyle] = useState<string>('breaking')
  const [customPrompt, setCustomPrompt] = useState('')
  const [rewriting, setRewriting] = useState(false)
  const [extracting, setExtracting] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [previewMode, setPreviewMode] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const editableFields = (feishu.fields || []).filter((f) => [1, 2, 3, 4, 5, 15].includes(f.type))
  const [fsValues, setFsValues] = useState<Record<string, string>>({})
  const [fsGenerating, setFsGenerating] = useState(false)
  const [fsWriting, setFsWriting] = useState(false)
  const [fsConfirmWrite, setFsConfirmWrite] = useState(false)
  const [fillingShortField, setFillingShortField] = useState('')
  const lastAutoFilledRef = useRef<string>('')

  // Auto-seed Feishu dynamic form whenever a story is loaded via 「入稿」 or schema syncs
  useEffect(() => {
    const primary = stories[0]
    setFsConfirmWrite(false)
    if (!primary || editableFields.length === 0) return
    const autoKey = `${primary.story_id}:${editableFields.length}`
    if (lastAutoFilledRef.current === autoKey) return
    lastAutoFilledRef.current = autoKey

    const rankedSources = rankStorySources(primary.sources)
    const primaryUrl = rankedSources[0]?.url || ''
    const pubDate = (primary.published_at || '').slice(0, 10) || new Date().toISOString().slice(0, 10)
    const orgs = (primary.tags?.organizations || []).slice(0, 3).join('、')
    const isCn = (primary.tags?.countries || []).includes('中国')
    const next: Record<string, string> = {}
    let extraTextIdx = 0

    for (const f of editableFields) {
      if (f.type === 1) {
        if (f.is_primary) {
          next[f.field_name] = primary.title_zh || primary.title || ''
        } else if (extraTextIdx === 0) {
          next[f.field_name] = primary.short_text || primary.summary || ''
          extraTextIdx++
        } else if (extraTextIdx === 1) {
          next[f.field_name] = orgs
          extraTextIdx++
        } else {
          next[f.field_name] = ''
          extraTextIdx++
        }
      } else if (f.type === 5) {
        next[f.field_name] = pubDate
      } else if (f.type === 15) {
        next[f.field_name] = primaryUrl
      } else if (f.type === 3 && f.options?.length) {
        const cnOpt = f.options.find((o) => o.includes('国内') || o.includes('中国'))
        const intlOpt = f.options.find((o) => o.includes('国外') || o.includes('国际') || o.includes('海外'))
        if (cnOpt && intlOpt) {
          next[f.field_name] = isCn ? cnOpt : intlOpt
        } else {
          next[f.field_name] = f.options[0]
        }
      }
    }
    setFsValues(next)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stories[0]?.story_id, feishu.fields.length])

  const handleFillShort400 = async (fieldName: string) => {
    const primary = stories[0]
    if (!primary) {
      onToast('请先选择一条新闻素材', 'error')
      return
    }
    if (primary.short_text) {
      setFsValues((prev) => ({ ...prev, [fieldName]: primary.short_text || '' }))
      setFsConfirmWrite(false)
      onToast(`已填入约 400 字短文本（${primary.short_text.length}字，本地缓存秒填）`, 'success')
      return
    }
    setFillingShortField(fieldName)
    try {
      const res = await api.getStoryDigest(primary.story_id, false)
      const shortTxt = res.short_text || primary.summary || ''
      setFsValues((prev) => ({ ...prev, [fieldName]: shortTxt }))
      setFsConfirmWrite(false)
      if (res.story) onStoryUpdated?.(res.story)
      onToast(`已生成并填入 400 字短文本（${shortTxt.length}字）`, 'success')
    } catch (e: any) {
      onToast(e.message || '生成 400 字短文本失败', 'error')
    } finally {
      setFillingShortField('')
    }
  }

  const handleFeishuGenerate = async () => {
    const primary = stories[0]
    if (!primary) {
      onToast('请先从左侧选择一条新闻（快捷键 E 载入）', 'error')
      return
    }
    if (!editableFields.length) {
      onOpenFeishuModal()
      onToast('请先在飞书绑定弹窗中点击「只读检测表头」', 'info')
      return
    }
    setFsGenerating(true)
    try {
      const res = await api.generateFeishuRow({
        story_id: primary.story_id,
        fields: feishu.fields,
        custom_instruction: customPrompt,
      })
      setFsValues(res.values || {})
      setFsConfirmWrite(false)
      onToast(res.used_ai ? 'AI 已按表格表头填好全部字段' : '已按基础规则填充字段', 'success')
    } catch (e: any) {
      onToast(e.message || 'AI 填充失败', 'error')
    } finally {
      setFsGenerating(false)
    }
  }

  const handleCopyFeishuRow = async () => {
    const lines = Object.entries(fsValues)
      .filter(([, v]) => String(v || '').trim())
      .map(([k, v]) => `${k}：${v}`)
      .join('\n')
    if (!lines) return
    try {
      await navigator.clipboard.writeText(lines)
      onToast('已复制该行全部字段内容，可直接粘贴', 'success')
    } catch {
      onToast('复制失败', 'error')
    }
  }

  const handleFeishuWrite = async () => {
    if (!feishu.logged_in || !feishu.table_url) {
      onOpenFeishuModal()
      return
    }
    if (!Object.values(fsValues).some((v) => String(v || '').trim())) {
      onToast('请先点击「AI 按表头填充」或手动填写字段', 'error')
      return
    }
    if (!fsConfirmWrite) {
      setFsConfirmWrite(true)
      return
    }
    setFsWriting(true)
    setFsConfirmWrite(false)
    try {
      const res = await api.writeFeishuRow({
        values: fsValues,
        images: selectedImages.slice(0, 5),
        story_ids: stories.map((s) => s.story_id),
        include_author: true,
      })
      onToast(`已写入飞书多维表格（附 ${res.uploaded_images} 张配图）`, 'success')
      onPublished(res.table_url)
    } catch (e: any) {
      onToast(e.message || '写入飞书失败（可用左侧「复制行」手动粘贴）', 'error')
    } finally {
      setFsWriting(false)
    }
  }

  const handleRewrite = async () => {
    if (stories.length === 0 && !notamContext) {
      onToast('请先选择至少一条新闻或航警素材（快捷键 E 载入）', 'error')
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
      onToast('AI 文案已生成', 'success')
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
        if (selectedImages.length === 0) onSelectedImagesChange(merged.slice(0, 3))
        onToast(`已提取 ${merged.length} 张原文配图`, 'success')
      } else {
        onToast('未找到更多高清配图', 'info')
      }
    } catch (e: any) {
      onToast(e.message || '提取失败', 'error')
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
        onToast(`已上传 ${added.length} 张图片`, 'success')
      }
    } catch (err: any) {
      onToast(err.message || '上传失败', 'error')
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
        onToast('最多支持 9 张配图', 'info')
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
    if (!content.trim() && selectedImages.length === 0) return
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
      onToast('已存草稿', 'success')
    } catch (e: any) {
      onToast(e.message || '保存失败', 'error')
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
      onToast('正文不能为空', 'error')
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
      onToast(`已发布至 B站动态（附 ${res.uploaded_count} 图）`, 'success')
      onPublished(res.publish_url)
    } catch (e: any) {
      onToast(e.message || '发布失败', 'error')
    } finally {
      setPublishing(false)
    }
  }

  return (
    <section aria-label="B站图文动态创作台" className="monet-pane flex flex-col overflow-hidden h-full">
      {/* Compact Header with Bilibili / Feishu Target Switch */}
      <div className="px-3 py-1.5 border-b border-[#D4DDD4] bg-[#F1F4F1] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex bg-[#E1E9E1] p-0.5 rounded-[7px] text-[12px] shrink-0">
            <button
              type="button"
              onClick={() => setTarget('bili')}
              className={`px-2 py-0.5 rounded-[5px] crisp-transition ${
                target === 'bili' ? 'bg-[#FAFBF9] text-[#3B6E52] font-semibold shadow-sm' : 'text-[#46544A]'
              }`}
            >
              B站动态
            </button>
            <button
              type="button"
              onClick={() => setTarget('feishu')}
              className={`px-2 py-0.5 rounded-[5px] flex items-center gap-1 crisp-transition ${
                target === 'feishu' ? 'bg-[#FAFBF9] text-[#3B6E52] font-semibold shadow-sm' : 'text-[#46544A]'
              }`}
            >
              <Table2 className="w-3 h-3" />
              飞书表格
            </button>
          </div>
          <span className="text-[12px] tabular-nums text-[#6C7B70] truncate">
            {stories.length} 素材 · {selectedImages.length}/{target === 'feishu' ? 3 : 9} 图
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {stories.length > 0 && (
            <button
              type="button"
              onClick={handleExtractMoreImages}
              disabled={extracting}
              className="px-2 py-0.5 rounded-[6px] text-[13px] text-[#3B6E52] hover:bg-[#D5E2D5] flex items-center gap-1"
            >
              {extracting ? <Loader2 className="w-3 h-3 animate-spin" /> : <ImagePlus className="w-3.5 h-3.5" />}
              抓图
            </button>
          )}
          {target === 'bili' && (
            <button
              type="button"
              onClick={() => setPreviewMode((p) => !p)}
              className={`px-2 py-0.5 rounded-[6px] text-[13px] flex items-center gap-1 ${
                previewMode ? 'bg-[#D5E2D5] text-[#3B6E52] font-medium' : 'text-[#46544A] hover:bg-[#E1E9E1]'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              {previewMode ? '编辑' : '预览'}
            </button>
          )}
          {(stories.length > 0 || content || selectedImages.length > 0 || notamContext || Object.keys(fsValues).length > 0) && (
            <button
              type="button"
              onClick={() => {
                onClearAll()
                setFsValues({})
                setFsConfirmWrite(false)
              }}
              aria-label="清空创作台"
              className="p-1 rounded-[6px] text-[#6C7B70] hover:text-[#B24A5C] hover:bg-[#F5E6E9]"
              title="清空"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {/* Loaded Material Strip */}
        {(stories.length > 0 || notamContext) && (
          <div className="flex flex-wrap gap-1.5">
            {stories.map((s) => (
              <span
                key={s.story_id}
                className="inline-flex items-center gap-1 max-w-full px-2 py-0.5 rounded-[6px] bg-[#F1F4F1] border border-[#D4DDD4] text-[13px] text-[#1B241E]"
              >
                <span className="truncate max-w-[200px]">{s.title_zh || s.title}</span>
                <button type="button" onClick={() => onRemoveStory(s.story_id)} className="text-[#6C7B70] hover:text-[#B24A5C]">
                  <X className="w-3.5 h-3.5" />
                </button>
              </span>
            ))}
            {notamContext && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] bg-[#F4EBDF] border border-[#E7D4C0] text-[13px] text-[#A36733]">
                <span className="truncate max-w-[180px]">航警：{notamContext.code || notamContext.title}</span>
                <button type="button" onClick={onClearNotam}><X className="w-3.5 h-3.5" /></button>
              </span>
            )}
          </div>
        )}

        {target === 'feishu' ? (
          /* Dynamic Schema-Driven Feishu Bitable Form */
          <div className="space-y-2.5 text-[13px]">
            <div className="flex items-center gap-1.5">
              <input
                type="search"
                name="asn_feishu_prompt_hint"
                autoComplete="off"
                data-lpignore="true"
                value={customPrompt}
                onChange={(e) => setCustomPrompt(e.target.value)}
                placeholder="可选：补充填写偏好"
                className="flex-1 min-w-[100px] px-2.5 py-1 rounded-[7px] text-[13px] monet-input"
              />
              <button
                type="button"
                onClick={handleFeishuGenerate}
                disabled={fsGenerating}
                className="px-2.5 py-1 rounded-[7px] text-[13px] font-medium bg-[#3B6E52] hover:bg-[#2D5840] text-white disabled:opacity-50 flex items-center gap-1 shrink-0"
              >
                {fsGenerating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                AI 按表头填充
              </button>
            </div>

            {editableFields.length === 0 ? (
              <div className="p-4 rounded-[9px] bg-[#F1F4F1] border border-dashed border-[#BCC9BC] text-center space-y-2 text-[#46544A]">
                <div>尚未同步目标飞书多维表格的表头结构</div>
                <button
                  type="button"
                  onClick={onOpenFeishuModal}
                  className="px-3 py-1.5 rounded-[7px] bg-[#3B6E52] text-white text-[13px] font-medium"
                >
                  去绑定并只读同步表头
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                {editableFields.map((f) => {
                  const val = fsValues[f.field_name] || ''
                  const setVal = (v: string) => {
                    setFsValues((prev) => ({ ...prev, [f.field_name]: v }))
                    setFsConfirmWrite(false)
                  }
                  return (
                    <div key={f.field_name} className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-[12px] font-medium text-[#46544A]">{f.field_name}</label>
                        {f.type === 1 && !f.is_primary && (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  const txt = await navigator.clipboard.readText()
                                  if (txt) {
                                    setVal(txt)
                                    onToast(`已粘贴到「${f.field_name}」`, 'success')
                                  } else {
                                    onToast('剪贴板为空', 'info')
                                  }
                                } catch {
                                  onToast('请点击下方输入框后按 Ctrl+V 粘贴', 'info')
                                }
                              }}
                              className="text-[11px] text-[#46544A] hover:text-[#3B6E52] hover:underline"
                            >
                              粘贴
                            </button>
                            {stories[0] && (
                              <button
                                type="button"
                                onClick={() => handleFillShort400(f.field_name)}
                                disabled={fillingShortField === f.field_name}
                                className="text-[11px] font-medium text-[#3B6E52] hover:underline disabled:opacity-50 inline-flex items-center gap-1"
                                title="若已汇总则秒填，未汇总则自动生成约 400 字缩略短文并填入"
                              >
                                {fillingShortField === f.field_name && <Loader2 className="w-3 h-3 animate-spin" />}
                                {stories[0].short_text ? '填入400字短文' : '生成并填入400字短文'}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                      {f.type === 3 && f.options?.length ? (
                        <select
                          value={val}
                          onChange={(e) => setVal(e.target.value)}
                          className="w-full px-2 py-1 rounded-[7px] monet-input"
                        >
                          <option value="">（留空）</option>
                          {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
                        </select>
                      ) : f.type === 5 ? (
                        <input
                          type="date"
                          value={val}
                          onChange={(e) => setVal(e.target.value)}
                          className="w-full px-2.5 py-1 rounded-[7px] tabular-nums monet-input"
                        />
                      ) : f.type === 15 ? (
                        <div className="space-y-1">
                          <input
                            type="url"
                            value={val}
                            onChange={(e) => setVal(e.target.value)}
                            placeholder="https://..."
                            className="w-full px-2.5 py-1 rounded-[7px] monet-input"
                          />
                          {val && scoreSourceUrl(val).isAggregator && (
                            <div className="text-[11px] text-[#A36733]">
                              当前为聚合转发链接，建议下方切换或手动替换为官方/权威媒体一手原文链接
                            </div>
                          )}
                          {stories[0] && rankStorySources(stories[0].sources).length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {rankStorySources(stories[0].sources).slice(0, 5).map((src, i) => {
                                const picked = val === src.url
                                return (
                                  <button
                                    key={src.url + i}
                                    type="button"
                                    onClick={() => setVal(src.url)}
                                    className={`px-1.5 py-0.5 rounded text-[11px] border crisp-transition ${
                                      picked
                                        ? 'bg-[#D5E2D5] border-[#3B6E52] text-[#3B6E52] font-medium'
                                        : src.isAggregator
                                        ? 'bg-[#F4EBDF] border-[#E7D4C0] text-[#A36733]'
                                        : 'bg-[#F1F4F1] border-[#D4DDD4] text-[#46544A] hover:border-[#3B6E52]'
                                    }`}
                                    title={src.url}
                                  >
                                    {src.source} · {src.label}
                                  </button>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      ) : f.type === 1 && !f.is_primary ? (
                        <textarea
                          rows={val.length > 60 ? 3 : 2}
                          value={val}
                          onChange={(e) => setVal(e.target.value)}
                          placeholder="支持直接输入或 Ctrl+V 粘贴文字..."
                          className="w-full rounded-[7px] p-2 text-[13px] leading-relaxed monet-input resize-y"
                        />
                      ) : (
                        <input
                          type="text"
                          autoComplete="off"
                          value={val}
                          onChange={(e) => setVal(e.target.value)}
                          className="w-full px-2.5 py-1 rounded-[7px] monet-input"
                        />
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        ) : (
        <>
        {/* AI Rewrite Bar */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <div className="flex bg-[#E1E9E1] p-0.5 rounded-[7px]">
            {STYLES.map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => setStyle(st.id)}
                className={`px-2 py-0.5 rounded-[5px] text-[13px] crisp-transition ${
                  style === st.id ? 'bg-[#FAFBF9] text-[#3B6E52] font-semibold shadow-sm' : 'text-[#46544A]'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>
          <input
            type="search"
            name="asn_bili_prompt_hint"
            autoComplete="off"
            data-lpignore="true"
            value={customPrompt}
            onChange={(e) => setCustomPrompt(e.target.value)}
            placeholder="补充要求（可选）"
            className="flex-1 min-w-[100px] px-2.5 py-1 rounded-[7px] text-[13px] monet-input"
          />
          <button
            type="button"
            onClick={handleRewrite}
            disabled={rewriting}
            className="px-2.5 py-1 rounded-[7px] text-[13px] font-medium bg-[#3B6E52] hover:bg-[#2D5840] text-white disabled:opacity-50 flex items-center gap-1 shrink-0"
          >
            {rewriting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            AI 改写
          </button>
        </div>

        {/* Editor or Preview */}
        {previewMode ? (
          <div className="p-3 rounded-[9px] bg-[#F1F4F1] border border-[#D4DDD4] space-y-2.5">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-full bg-[#D4DDD4] flex items-center justify-center text-[13px] font-semibold text-[#46544A] overflow-hidden">
                {bili.face ? <img src={mediaUrl(bili.face)} alt="" className="w-full h-full object-cover" /> : 'UP'}
              </div>
              <div className="text-[13px]">
                <div className="font-semibold text-[#1B241E]">{bili.uname || '你的 B站账号'}</div>
                <div className="text-[#6C7B70]">刚刚 · 图文动态预览</div>
              </div>
            </div>
            <div className="text-[14px] leading-relaxed text-[#1B241E] whitespace-pre-wrap break-words">
              {content || '尚未输入文案'}
            </div>
            {selectedImages.length > 0 && (
              <div className={`grid gap-1.5 ${selectedImages.length === 1 ? 'grid-cols-1' : 'grid-cols-3'}`}>
                {selectedImages.map((u, i) => (
                  <img key={u + i} src={mediaUrl(u)} alt="" className="w-full aspect-[3/2] object-cover rounded-[7px]" />
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-1.5">
            <textarea
              rows={6}
              maxLength={2000}
              value={content}
              onChange={(e) => onContentChange(e.target.value)}
              placeholder="选中新闻按 E 载入，或点「AI 改写」生成 B站动态纯文本..."
              className="w-full rounded-[8px] p-2.5 text-[14px] leading-relaxed monet-input resize-y"
            />
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1 flex-wrap">
                {QUICK_TAGS.map((tag) => {
                  const exists = content.includes(tag)
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => {
                        if (exists) {
                          onToast(`正文中已包含 ${tag}`, 'info')
                          return
                        }
                        const sep = content.endsWith(' ') || content.endsWith('\n') || !content ? '' : ' '
                        const next = content + sep + tag
                        if (next.length > 2000) {
                          onToast('已达 2000 字上限', 'info')
                          return
                        }
                        onContentChange(next)
                      }}
                      className={`px-1.5 py-0.5 rounded-[5px] text-[13px] crisp-transition ${
                        exists
                          ? 'bg-[#D5E2D5] text-[#3B6E52] font-medium'
                          : 'text-[#46544A] hover:text-[#3B6E52] hover:bg-[#D5E2D5]'
                      }`}
                    >
                      {tag}
                    </button>
                  )
                })}
              </div>
              <span className="text-[13px] tabular-nums text-[#6C7B70]">{content.length}/2000</span>
            </div>
          </div>
        )}
        </>
        )}

        {/* Image Strip */}
        <div className="space-y-2 pt-2 border-t border-[#D4DDD4]">
          <div className="flex items-center justify-between text-[13px] text-[#46544A]">
            <span>已选配图 ({selectedImages.length}/9)</span>
            <div className="flex items-center gap-2.5">
              <button type="button" onClick={onGoToNotamMap} className="hover:text-[#3B6E52] flex items-center gap-1">
                <MapIcon className="w-3.5 h-3.5" /> 航警图
              </button>
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                disabled={uploading}
                className="text-[#3B6E52] font-medium hover:underline flex items-center gap-1"
              >
                {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                上传
              </button>
              <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={handleUploadFile} />
            </div>
          </div>

          {selectedImages.length > 0 && (
            <div className="grid grid-cols-3 gap-1.5">
              {selectedImages.map((u, idx) => (
                <div key={u + idx} className="relative group rounded-[7px] overflow-hidden aspect-[3/2] bg-[#E1E9E1]">
                  <img src={mediaUrl(u)} alt="" className="w-full h-full object-cover" />
                  <span className="absolute top-1 left-1 w-4 h-4 rounded-full bg-[#3B6E52] text-white text-[12px] tabular-nums font-semibold flex items-center justify-center">
                    {idx + 1}
                  </span>
                  <div className="absolute inset-x-0 bottom-0 bg-[#1B241E]/75 opacity-0 group-hover:opacity-100 crisp-transition flex items-center justify-around py-0.5">
                    <button type="button" onClick={() => moveImage(idx, -1)} disabled={idx === 0} className="p-0.5 text-white disabled:opacity-30">
                      <ArrowLeft className="w-3 h-3" />
                    </button>
                    <button type="button" onClick={() => toggleImage(u)} className="p-0.5 text-rose-300">
                      <X className="w-3 h-3" />
                    </button>
                    <button type="button" onClick={() => moveImage(idx, 1)} disabled={idx === selectedImages.length - 1} className="p-0.5 text-white disabled:opacity-30">
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {candidateImages.length > 0 && (
            <div className="grid grid-cols-4 gap-1.5">
              {candidateImages.map((u) => {
                const picked = selectedImages.includes(u)
                return (
                  <button
                    key={u}
                    type="button"
                    onClick={() => toggleImage(u)}
                    className={`relative rounded-[6px] overflow-hidden aspect-[3/2] ${
                      picked ? 'ring-2 ring-[#3B6E52]' : 'opacity-75 hover:opacity-100'
                    }`}
                  >
                    <img src={mediaUrl(u)} alt="" loading="lazy" className="w-full h-full object-cover" />
                    {picked && (
                      <span className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-[#3B6E52] text-white flex items-center justify-center">
                        <Check className="w-2.5 h-2.5 stroke-[3]" />
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* Footer */}
      {target === 'feishu' ? (
        <div className="px-3 py-2 border-t border-[#D4DDD4] bg-[#F1F4F1] flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleCopyFeishuRow}
            className="px-3 py-1.5 rounded-[7px] text-[13px] font-medium bg-[#FAFBF9] border border-[#BCC9BC] text-[#46544A] hover:text-[#1B241E] flex items-center gap-1"
            title="复制全部字段，方便手动粘贴兜底"
          >
            <Copy className="w-3.5 h-3.5" />
            复制行
          </button>
          {fsConfirmWrite ? (
            <>
              <button
                type="button"
                onClick={() => setFsConfirmWrite(false)}
                className="px-2.5 py-1.5 rounded-[7px] text-[13px] bg-[#E1E9E1] text-[#46544A]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleFeishuWrite}
                disabled={fsWriting}
                className="flex-1 py-1.5 px-3 rounded-[7px] text-[13px] font-semibold bg-[#2F6B4F] hover:bg-[#326757] text-white disabled:opacity-50 flex items-center justify-center gap-1.5"
              >
                {fsWriting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                再次点击确认写入飞书
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={handleFeishuWrite}
              disabled={fsWriting}
              className="flex-1 py-1.5 px-3 rounded-[7px] text-[13px] font-semibold bg-[#3B6E52] hover:bg-[#2D5840] text-white disabled:opacity-50 flex items-center justify-center gap-1.5"
            >
              {fsWriting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Table2 className="w-3.5 h-3.5" />}
              {feishu.logged_in && feishu.table_url ? '确认写入飞书表格' : '绑定飞书后写入'}
            </button>
          )}
        </div>
      ) : (
        <div className="px-3 py-2 border-t border-[#D4DDD4] bg-[#F1F4F1] flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleSaveDraft}
            disabled={saving}
            className="px-3 py-1.5 rounded-[7px] text-[13px] font-medium bg-[#FAFBF9] border border-[#BCC9BC] text-[#46544A] hover:text-[#1B241E] flex items-center gap-1"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            存草稿
          </button>
          <button
            type="button"
            onClick={handlePublish}
            disabled={publishing}
            className="flex-1 py-1.5 px-3 rounded-[7px] text-[13px] font-semibold bg-[#3B6E52] hover:bg-[#2D5840] text-white disabled:opacity-50 flex items-center justify-center gap-1.5"
          >
            {publishing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
            {bili.logged_in ? '发布到 B站动态' : '绑定 B站后发布'}
          </button>
        </div>
      )}
    </section>
  )
}
