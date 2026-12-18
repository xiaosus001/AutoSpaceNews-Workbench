import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Bold,
  Check,
  CheckSquare,
  CloudUpload,
  Copy,
  Download,
  EyeOff,
  ExternalLink,
  FileUp,
  Highlighter,
  Image as ImageIcon,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Square,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { api } from '../api'
import type {
  BitableAttachment,
  BitableRecord,
  FeishuField,
  FeishuStatus,
  SlideCategoryRule,
  SlideDraft,
  SlideFieldMapping,
  SlidesProfile,
  SlidesTemplateInfo,
} from '../types'

interface Props {
  feishu: FeishuStatus
  onOpenFeishuModal: () => void
  onToast: (msg: string, type?: 'info' | 'success' | 'error') => void
}

interface StyledRun {
  text: string
  bold: boolean
  red: boolean
}

function parseStyledRuns(text: string): StyledRun[] {
  if (!text) return []
  const tokens = text.split(/(\*\*|==)/)
  let bold = false
  let red = false
  const runs: StyledRun[] = []
  for (const tok of tokens) {
    if (tok === '**') bold = !bold
    else if (tok === '==') red = !red
    else if (tok) runs.push({ text: tok, bold, red })
  }
  return runs
}

function formatSplitDate(dateStr: string): [string, string] {
  const s = (dateStr || '').trim().replace(/[/.]/g, '-')
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (m) {
    return [m[1], `.${String(Number(m[2])).padStart(2, '0')}.${String(Number(m[3])).padStart(2, '0')}`]
  }
  const now = new Date()
  return [
    String(now.getFullYear()),
    `.${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}`,
  ]
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function markupToHtml(markup: string, redHex: string, fontPt: number): string {
  const lines = (markup || '').split(/\r?\n/).filter((l) => l.trim().length > 0)
  return lines
    .map((line) => {
      const spans = parseStyledRuns(line)
        .map((r) => {
          const inner = escapeHtml(r.text)
          const styleParts = [`font-size:${fontPt}pt`, 'font-family:Microsoft YaHei,sans-serif']
          if (r.red) styleParts.push(`color:${redHex}`, 'font-weight:700')
          else if (r.bold) styleParts.push('font-weight:700')
          const tag = r.bold || r.red ? `<b>${inner}</b>` : inner
          return `<span style="${styleParts.join(';')}">${tag}</span>`
        })
        .join('')
      return `<p style="margin:0 0 8px 0;line-height:1.35;">${spans}</p>`
    })
    .join('')
}

function markupToPlain(markup: string): string {
  return (markup || '').replace(/\*\*/g, '').replace(/==/g, '')
}

const DEFAULT_MAPPING: SlideFieldMapping = {
  title: '',
  summary: '',
  company: '',
  date: '',
  category: '',
  author: '',
  images: '',
  url: '',
}

const DEFAULT_PROFILE: SlidesProfile = {
  creator_name: '',
  creator_avatar: '',
  section_presets: ['新闻速览', '重点专题', '特别关注'],
  default_section: '新闻速览',
  accent_color: '#1D6FE2',
  page_num_color: '#8EB4EE',
  highlight_color: '#D93025',
  ink_color: '#1A1D26',
  font_family: 'Microsoft YaHei',
  min_font_pt: 20,
  field_mapping: DEFAULT_MAPPING,
  has_template: false,
  template_name: '',
  template_slide_index: 1,
  export_mode: 'generated_only',
  keep_slides: [],
  insert_after_slide: 0,
  slot_mappings: {},
  category_order: [],
  category_rules: {},
}

const SLOT_ROLES: { key: string; label: string; kind: 'text' | 'image' }[] = [
  { key: 'section_label', label: '顶部板块名', kind: 'text' },
  { key: 'card_title', label: '左卡短标题', kind: 'text' },
  { key: 'commentary', label: '左卡短评/评价', kind: 'text' },
  { key: 'company', label: '公司/机构', kind: 'text' },
  { key: 'date', label: '日期（支持双色年/月日）', kind: 'text' },
  { key: 'page_num', label: '页码/序号', kind: 'text' },
  { key: 'headline', label: '右栏大标题', kind: 'text' },
  { key: 'body', label: '右栏正文（支持加粗/标红）', kind: 'text' },
  { key: 'lead_image', label: '左卡主图框', kind: 'image' },
  { key: 'extra_image', label: '右侧副图框（可选）', kind: 'image' },
]

function cleanTemplateTitle(name?: string): string {
  const stem = (name || '').replace(/\.pptx$/i, '').replace(/\s*\(\d+\)\s*$/, '').trim()
  return stem
}

export const SlidesWorkshopView: React.FC<Props> = ({ feishu, onOpenFeishuModal, onToast }) => {
  // Bitable data
  const [loadingRecords, setLoadingRecords] = useState(false)
  const [tableTitle, setTableTitle] = useState('')
  const [fields, setFields] = useState<FeishuField[]>([])
  const [records, setRecords] = useState<BitableRecord[]>([])
  const [mapping, setMapping] = useState<SlideFieldMapping>(DEFAULT_MAPPING)
  const [profile, setProfile] = useState<SlidesProfile>(DEFAULT_PROFILE)

  // Real .pptx template state
  const [templateInfo, setTemplateInfo] = useState<SlidesTemplateInfo | null>(null)
  const [uploadingTemplate, setUploadingTemplate] = useState(false)

  // Filters & selection
  const [searchQ, setSearchQ] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [catFilter, setCatFilter] = useState('')
  const [authorFilter, setAuthorFilter] = useState('')
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())

  // Slide workshop queue
  const [slides, setSlides] = useState<SlideDraft[]>([])
  const [activeSlideId, setActiveSlideId] = useState<string>('')
  const [startPage, setStartPage] = useState<number>(1)
  const [genMode, setGenMode] = useState<'condense' | 'preserve'>('condense')
  const [shortenWithExtraImages, setShortenWithExtraImages] = useState(true)
  const [includeCommentary, setIncludeCommentary] = useState(true)
  const [autoFitOverflow, setAutoFitOverflow] = useState(true)
  const [generating, setGenerating] = useState(false)
  const [regeneratingId, setRegeneratingId] = useState('')
  const [layoutWarnings, setLayoutWarnings] = useState<Record<string, string[]>>({})
  const genAbortRef = useRef<AbortController | null>(null)

  // Export & Feishu import
  const [deckTitle, setDeckTitle] = useState(() => `NewsSlides_${new Date().toISOString().slice(0, 10)}`)
  const [exporting, setExporting] = useState(false)
  const [importingFeishu, setImportingFeishu] = useState(false)
  const [lastExport, setLastExport] = useState<{ file_id: string; download_url: string; filename: string } | null>(null)
  const [lastImport, setLastImport] = useState<{ url: string; message: string; mode: string } | null>(null)

  // Local profile & template modal
  const [showProfileModal, setShowProfileModal] = useState(false)
  const [modalTab, setModalTab] = useState<'template' | 'order' | 'basic'>('template')
  const [inspectSlideIdx, setInspectSlideIdx] = useState<number>(1)
  const [profileDraft, setProfileDraft] = useState<SlidesProfile>(DEFAULT_PROFILE)
  const [presetsInput, setPresetsInput] = useState('')
  const [savingProfile, setSavingProfile] = useState(false)

  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const avatarInputRef = useRef<HTMLInputElement>(null)
  const supplementImgRef = useRef<HTMLInputElement>(null)
  const templateInputRef = useRef<HTMLInputElement>(null)

  const loadProfileAndTemplate = async () => {
    try {
      const [pRes, tRes] = await Promise.all([
        api.getSlidesProfile().catch(() => null),
        api.getSlidesTemplate().catch(() => null),
      ])
      if (pRes?.profile) {
        setProfile(pRes.profile)
        setProfileDraft(pRes.profile)
        setPresetsInput((pRes.profile.section_presets || []).join('，'))
        setInspectSlideIdx(pRes.profile.template_slide_index || 1)
        const tplTitle = cleanTemplateTitle(pRes.profile.template_name)
        if (tplTitle) {
          setDeckTitle((prev) => (!prev || prev.startsWith('NewsSlides') ? tplTitle : prev))
        }
      }
      if (tRes) {
        setTemplateInfo(tRes)
      }
    } catch {
      // ignore
    }
  }

  const loadRecords = async () => {
    if (!feishu.logged_in || !feishu.table_url) return
    setLoadingRecords(true)
    try {
      const res = await api.getSlidesBitableRecords(300)
      setTableTitle(res.title || '')
      setFields(res.fields || [])
      setRecords(res.records || [])
      setMapping(res.field_mapping || DEFAULT_MAPPING)
      if (res.profile) {
        setProfile(res.profile)
        setProfileDraft(res.profile)
        setPresetsInput((res.profile.section_presets || []).join('，'))
        const tplTitle = cleanTemplateTitle(res.profile.template_name)
        if (tplTitle) {
          setDeckTitle((prev) => (!prev || prev.startsWith('NewsSlides') ? tplTitle : prev))
        }
      }
    } catch (e: any) {
      onToast(e.message || '读取多维表格失败', 'error')
    } finally {
      setLoadingRecords(false)
    }
  }

  useEffect(() => {
    loadProfileAndTemplate()
  }, [])

  useEffect(() => {
    if (feishu.logged_in && feishu.table_url) {
      loadRecords()
    }
  }, [feishu.logged_in, feishu.table_url])

  // Helper to read mapped cell string
  const cellText = (rec: BitableRecord, role: keyof SlideFieldMapping): string => {
    const col = mapping[role]
    if (!col) return ''
    const v = rec.fields?.[col]
    if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? x : x?.name || '')).filter(Boolean).join(', ')
    return String(v || '').trim()
  }

  const cellImages = (rec: BitableRecord): BitableAttachment[] => {
    const col = mapping.images
    if (!col) return []
    const v = rec.fields?.[col]
    return Array.isArray(v) ? v.filter((x) => x && x.file_token) : []
  }

  // Distinct category options (union of table schema options + actual cell values)
  const categoryOptions = useMemo(() => {
    const s = new Set<string>()
    const catField = fields.find((f) => f.field_name === mapping.category)
    if (catField?.options?.length) {
      catField.options.forEach((o) => o && s.add(o))
    }
    for (const r of records) {
      const c = cellText(r, 'category')
      if (c) c.split(',').forEach((x) => x.trim() && s.add(x.trim()))
    }
    return Array.from(s)
  }, [records, fields, mapping.category])

  const authorOptions = useMemo(() => {
    const s = new Set<string>()
    for (const r of records) {
      const a = cellText(r, 'author')
      if (a) a.split(',').forEach((x) => x.trim() && s.add(x.trim()))
    }
    return Array.from(s)
  }, [records, mapping.author])

  const filteredRecords = useMemo(() => {
    const q = searchQ.trim().toLowerCase()
    return records.filter((r) => {
      const title = cellText(r, 'title')
      const summary = cellText(r, 'summary')
      const company = cellText(r, 'company')
      const date = cellText(r, 'date')
      const cat = cellText(r, 'category')
      const author = cellText(r, 'author')
      if (!title && !summary) return false
      if (q && !`${title} ${summary} ${company} ${author}`.toLowerCase().includes(q)) return false
      if (catFilter && !cat.includes(catFilter)) return false
      if (authorFilter && !author.includes(authorFilter)) return false
      if (dateFrom && date && date < dateFrom) return false
      if (dateTo && date && date > dateTo) return false
      return true
    })
  }, [records, mapping, searchQ, catFilter, authorFilter, dateFrom, dateTo])

  const toggleSelect = (rid: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(rid)) next.delete(rid)
      else next.add(rid)
      return next
    })
  }

  const toggleSelectAllFiltered = () => {
    const allSelected = filteredRecords.length > 0 && filteredRecords.every((r) => selectedIds.has(r.record_id))
    if (allSelected) setSelectedIds(new Set())
    else setSelectedIds(new Set(filteredRecords.map((r) => r.record_id)))
  }

  const sortQueueByCategoryOrder = (list: SlideDraft[], order: string[], baseNum: number): SlideDraft[] => {
    const indexed = list.map((s, i) => {
      let r = typeof s.section_order === 'number' ? s.section_order : 0
      if (order.length) {
        const c = (s.category || '').trim()
        const idx = order.findIndex((o) => o && (c === o || c.includes(o)))
        r = idx >= 0 ? idx : Math.max(0, order.length - 1)
      }
      return { s, i, r }
    })
    indexed.sort((a, b) => (a.r !== b.r ? a.r - b.r : a.i - b.i))
    return indexed.map(({ s }, idx) => ({ ...s, page_num: baseNum + idx }))
  }

  const handleRelearnTemplate = async () => {
    setUploadingTemplate(true)
    try {
      const res = await api.relearnSlidesTemplate()
      setTemplateInfo(res)
      if (res.profile) {
        setProfile(res.profile)
        setProfileDraft(res.profile)
        setInspectSlideIdx(res.profile.template_slide_index || 1)
        const tplTitle = cleanTemplateTitle(res.template_name || res.profile.template_name)
        if (tplTitle) {
          setDeckTitle(tplTitle)
        }
      }
      const secCnt = res.learned_deck?.sections?.length || 0
      const hidCnt = res.learned_deck?.hidden_slides?.length || 0
      onToast(`已完成全文档学习：识别出 ${secCnt} 个内容板块、${hidCnt} 个隐藏页与原生母版占位符`, 'success')
    } catch (e: any) {
      onToast(e.message || '重新学习失败', 'error')
    } finally {
      setUploadingTemplate(false)
    }
  }

  const handleStopGenerate = () => {
    if (genAbortRef.current) {
      genAbortRef.current.abort()
      genAbortRef.current = null
    }
  }

  const handleGenerateSelected = async (useAi: boolean) => {
    const chosen = filteredRecords.filter((r) => selectedIds.has(r.record_id))
    if (!chosen.length) {
      onToast('请先在左侧勾选至少 1 条表格记录', 'error')
      return
    }
    const basePage = slides.length > 0 ? Math.max(...slides.map((s) => s.page_num)) + 1 : startPage
    const catOrder = profile.category_order || []
    const catRules = profile.category_rules || {}
    const learnedSecs = templateInfo?.learned_deck?.sections || profile.learned_deck?.sections || []

    if (!useAi) {
      const rawDirect: SlideDraft[] = chosen.map((r, i) => {
        const cat = cellText(r, 'category')
        const rule: SlideCategoryRule = catRules[cat] || {}
        // Auto-match category against learned deck sections
        let secIdx = 0
        if (learnedSecs.length > 1 && cat) {
          const found = learnedSecs.findIndex((sec, si) => si > 0 && sec.title && (cat.includes(sec.title.slice(0, 2)) || sec.title.includes(cat.slice(0, 2))))
          if (found >= 0) secIdx = found
        }
        const matchedSec = learnedSecs[secIdx]
        return {
          id: `slide_${Date.now()}_${i}`,
          record_id: r.record_id,
          page_num: basePage + i,
          section_label: rule.section_label || matchedSec?.title || profile.default_section || '新闻速览',
          section_order: secIdx,
          divider_slide_index: rule.divider_slide || matchedSec?.divider_slide || 0,
          category: cat,
          author: cellText(r, 'author'),
          template_slide_index: rule.template_slide || profile.template_slide_index || 1,
          card_title: cellText(r, 'title').slice(0, 22) || '未命名资讯',
          headline: cellText(r, 'title') || '未命名资讯',
          commentary: '',
          body_markup: cellText(r, 'summary') || cellText(r, 'title'),
          company: cellText(r, 'company'),
          date: cellText(r, 'date') || new Date().toISOString().slice(0, 10),
          images: cellImages(r).map((a) => `/api/slides/media/${a.file_token}`),
          mode: 'preserve',
          raw_summary: cellText(r, 'summary'),
          raw_title: cellText(r, 'title'),
        }
      })
      const merged = sortQueueByCategoryOrder([...slides, ...rawDirect], catOrder, startPage)
      setSlides(merged)
      setActiveSlideId(merged[0]?.id || rawDirect[0].id)
      setSelectedIds(new Set())
      onToast(`已直接加入 ${rawDirect.length} 页（0 Token，已按原文档板块顺序排列）`, 'success')
      return
    }

    const controller = new AbortController()
    genAbortRef.current = controller
    setGenerating(true)
    try {
      const res = await api.generateSlidesDrafts(
        {
          records: chosen,
          field_mapping: mapping,
          mode: genMode,
          start_page: basePage,
          section_label: '',
          shorten_when_extra_images: shortenWithExtraImages,
          include_commentary: includeCommentary,
        },
        controller.signal,
      )
      const created = res.slides || []
      const merged = sortQueueByCategoryOrder([...slides, ...created], catOrder, startPage)
      setSlides(merged)
      if (merged.length) setActiveSlideId(merged[0].id)
      setSelectedIds(new Set())
      setLastExport(null)
      onToast(
        res.used_ai
          ? `已 AI 加工 ${created.length} 页并按原文档板块顺序排列`
          : `未配置 AI Key，已按原文导入 ${created.length} 页`,
        'success',
      )
    } catch (e: any) {
      if (e?.name === 'AbortError' || controller.signal.aborted) {
        onToast('已停止生成，后续批次不会继续消耗 Token', 'info')
      } else {
        onToast(e.message || '生成幻灯片失败', 'error')
      }
    } finally {
      if (genAbortRef.current === controller) genAbortRef.current = null
      setGenerating(false)
    }
  }

  const activeSlide = useMemo(
    () => slides.find((s) => s.id === activeSlideId) || slides[0] || null,
    [slides, activeSlideId],
  )

  const updateActiveSlide = (patch: Partial<SlideDraft>) => {
    if (!activeSlide) return
    setSlides((prev) => prev.map((s) => (s.id === activeSlide.id ? { ...s, ...patch } : s)))
    setLastExport(null)
    setLayoutWarnings((prev) => {
      if (!prev[activeSlide.id]) return prev
      const next = { ...prev }
      delete next[activeSlide.id]
      return next
    })
  }

  const handleRegenerateSingle = async (mode: 'condense' | 'preserve') => {
    if (!activeSlide) return
    const srcRec = records.find((r) => r.record_id === activeSlide.record_id)
    const fallbackRec: BitableRecord = srcRec || {
      record_id: activeSlide.record_id || activeSlide.id,
      fields: {
        [mapping.title || 'title']: activeSlide.raw_title || activeSlide.headline,
        [mapping.summary || 'summary']: activeSlide.raw_summary || markupToPlain(activeSlide.body_markup),
        [mapping.company || 'company']: activeSlide.company,
        [mapping.date || 'date']: activeSlide.date,
      },
    }
    const useMapping = srcRec
      ? mapping
      : {
          ...mapping,
          title: mapping.title || 'title',
          summary: mapping.summary || 'summary',
          company: mapping.company || 'company',
          date: mapping.date || 'date',
        }
    setRegeneratingId(activeSlide.id)
    try {
      const res = await api.generateSlidesDrafts({
        records: [fallbackRec],
        field_mapping: useMapping,
        mode,
        start_page: activeSlide.page_num,
        section_label: activeSlide.section_label,
        include_commentary: includeCommentary,
      })
      const one = res.slides?.[0]
      if (one) {
        updateActiveSlide({
          card_title: one.card_title,
          headline: one.headline,
          commentary: one.commentary,
          body_markup: one.body_markup,
          company: one.company || activeSlide.company,
          mode,
        })
        onToast(mode === 'condense' ? '已切换为 AI 精炼要点' : '已切换为保留原文 + 重点标红', 'success')
      }
    } catch (e: any) {
      onToast(e.message || '重新生成失败', 'error')
    } finally {
      setRegeneratingId('')
    }
  }

  const moveSlide = (id: string, dir: -1 | 1) => {
    setSlides((prev) => {
      const idx = prev.findIndex((s) => s.id === id)
      if (idx < 0) return prev
      const target = idx + dir
      if (target < 0 || target >= prev.length) return prev
      const copy = [...prev]
      ;[copy[idx], copy[target]] = [copy[target], copy[idx]]
      return copy.map((s, i) => ({ ...s, page_num: startPage + i }))
    })
    setLastExport(null)
  }

  const removeSlide = (id: string) => {
    setSlides((prev) => {
      const next = prev.filter((s) => s.id !== id)
      if (activeSlideId === id) setActiveSlideId(next[0]?.id || '')
      return next
    })
    setLastExport(null)
  }

  const renumberSlides = (newStart: number) => {
    setStartPage(newStart)
    setSlides((prev) => prev.map((s, i) => ({ ...s, page_num: newStart + i })))
    setLastExport(null)
  }

  const handleSortQueueNow = () => {
    if (!slides.length) return
    const order = profile.category_order || []
    if (!order.length) {
      openSettingsModal('order')
      onToast('请先在「分类排序」中设置各分类的先后顺序', 'info')
      return
    }
    setSlides((prev) => sortQueueByCategoryOrder(prev, order, startPage))
    setLastExport(null)
    onToast('已按模板分类顺序重新排列并更新页码', 'success')
  }

  const addBlankSlide = () => {
    const nextPage = slides.length > 0 ? Math.max(...slides.map((s) => s.page_num)) + 1 : startPage
    const blank: SlideDraft = {
      id: `slide_${Date.now()}`,
      record_id: '',
      page_num: nextPage,
      section_label: profile.default_section || '新闻速览',
      template_slide_index: profile.template_slide_index || 1,
      card_title: '自定义新闻短标题',
      headline: '在此输入右侧主标题',
      commentary: '一句话点评或背景补充',
      body_markup: '在此输入正文要点，使用 **加粗** 和 ==标红== 突出关键信息。',
      company: '',
      date: new Date().toISOString().slice(0, 10),
      images: [],
      mode: 'condense',
    }
    setSlides((prev) => [...prev, blank])
    setActiveSlideId(blank.id)
  }

  const wrapSelection = (marker: '**' | '==') => {
    const ta = bodyRef.current
    if (!ta || !activeSlide) return
    const start = ta.selectionStart
    const end = ta.selectionEnd
    const text = activeSlide.body_markup || ''
    if (start === end) {
      const insert = `${marker}重点文字${marker}`
      updateActiveSlide({ body_markup: text.slice(0, start) + insert + text.slice(end) })
      return
    }
    const sel = text.slice(start, end)
    const wrapped =
      sel.startsWith(marker) && sel.endsWith(marker)
        ? sel.slice(marker.length, sel.length - marker.length)
        : `${marker}${sel}${marker}`
    updateActiveSlide({ body_markup: text.slice(0, start) + wrapped + text.slice(end) })
  }

  const handleCopyRichBody = async () => {
    if (!activeSlide) return
    const html = markupToHtml(activeSlide.body_markup, profile.highlight_color || '#D93025', profile.min_font_pt || 20)
    const plain = markupToPlain(activeSlide.body_markup)
    try {
      if (navigator.clipboard && 'write' in navigator.clipboard && typeof ClipboardItem !== 'undefined') {
        const item = new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([plain], { type: 'text/plain' }),
        })
        await navigator.clipboard.write([item])
        onToast('已复制带加粗/标红格式的正文，可直接粘贴进飞书幻灯片文本框', 'success')
        return
      }
    } catch {
      // fallback below
    }
    try {
      await navigator.clipboard.writeText(plain)
      onToast('已复制纯文本正文（当前浏览器限制 HTML 剪贴板）', 'info')
    } catch {
      onToast('复制失败，请手动选中复制', 'error')
    }
  }

  const handleSupplementImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !activeSlide) return
    try {
      const res = await api.uploadSlideSupplementImage(file)
      updateActiveSlide({ images: [...activeSlide.images, res.url] })
      onToast('已添加配图', 'success')
    } catch (err: any) {
      onToast(err.message || '上传图片失败', 'error')
    }
  }

  const handleTemplateUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setUploadingTemplate(true)
    try {
      const res = await api.uploadSlidesTemplate(file)
      setTemplateInfo(res)
      if (res.profile) {
        setProfile(res.profile)
        setProfileDraft(res.profile)
        setInspectSlideIdx(res.profile.template_slide_index || 1)
        const tplTitle = cleanTemplateTitle(res.template_name || res.profile.template_name)
        if (tplTitle) {
          setDeckTitle(tplTitle)
        }
      }
      onToast(`已载入真实模板「${res.template_name}」（共 ${res.slide_count} 页），仅存本地不进 Git`, 'success')
    } catch (err: any) {
      onToast(err.message || '上传 .pptx 模板失败', 'error')
    } finally {
      setUploadingTemplate(false)
    }
  }

  const handleDeleteTemplate = async () => {
    try {
      const res = await api.deleteSlidesTemplate()
      setTemplateInfo({ ok: true, has_template: false, slide_count: 0, slides: [] })
      setProfile(res.profile)
      setProfileDraft(res.profile)
      onToast('已移除本地 .pptx 模板', 'info')
    } catch (err: any) {
      onToast(err.message || '移除失败', 'error')
    }
  }

  const handleExportPptx = async () => {
    if (!slides.length) {
      onToast('队列为空，请先选择记录生成幻灯片', 'error')
      return
    }
    setExporting(true)
    try {
      const res = await api.exportSlidesPptx({
        slides,
        title: deckTitle || 'NewsSlides',
        auto_fit_overflow: autoFitOverflow,
      })
      setLastExport({ file_id: res.file_id, download_url: res.download_url, filename: res.filename })
      const wMap: Record<string, string[]> = {}
      for (const w of res.warnings || []) {
        const key = w.slide_id || String(w.page_num)
        if (!wMap[key]) wMap[key] = []
        wMap[key].push(w.reason)
      }
      setLayoutWarnings(wMap)
      const a = document.createElement('a')
      a.href = res.download_url
      a.download = res.filename
      document.body.appendChild(a)
      a.click()
      a.remove()
      const warnPages = Object.keys(wMap).length
      onToast(
        warnPages > 0
          ? `已导出 ${res.filename}（共 ${res.slide_count} 页）；注意有 ${warnPages} 页触发防重叠/溢出提示，已在队列中标橙`
          : res.used_real_template
            ? `已按真实模板深度克隆导出 ${res.filename}（共 ${res.slide_count} 页，原字体/格式/隐藏页已保留，零冲突）`
            : `已导出 ${res.filename}（共 ${res.slide_count} 页，建议上传真实 .pptx 模板以 100% 沿用原格式）`,
        warnPages > 0 ? 'info' : 'success',
      )
    } catch (e: any) {
      onToast(e.message || '导出 .pptx 失败', 'error')
    } finally {
      setExporting(false)
    }
  }

  const handleImportFeishu = async () => {
    if (!slides.length) {
      onToast('队列为空，请先选择记录生成幻灯片', 'error')
      return
    }
    setImportingFeishu(true)
    try {
      const res = await api.importSlidesToFeishu({
        slides,
        title: deckTitle || 'NewsSlides',
        file_id: lastExport?.file_id,
      })
      setLastImport({ url: res.url, message: res.message, mode: res.mode })
      onToast(res.message || '已导入个人飞书云空间', 'success')
    } catch (e: any) {
      onToast(e.message || '导入个人飞书失败', 'error')
    } finally {
      setImportingFeishu(false)
    }
  }

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const res = await api.uploadSlidesAvatar(file)
      setProfile(res.profile)
      setProfileDraft(res.profile)
      onToast('已更新本地圆形头像（仅保存在本地，不进入仓库）', 'success')
    } catch (err: any) {
      onToast(err.message || '头像上传失败', 'error')
    }
  }

  const openSettingsModal = (tab: 'template' | 'order' | 'basic' = 'template') => {
    // Merge discovered Bitable categories into category_order so user can immediately sort them
    const existingOrder = [...(profile.category_order || [])]
    for (const c of categoryOptions) {
      if (c && !existingOrder.includes(c)) existingOrder.push(c)
    }
    setProfileDraft({
      ...profile,
      field_mapping: mapping,
      category_order: existingOrder,
      category_rules: { ...(profile.category_rules || {}) },
      slot_mappings: JSON.parse(JSON.stringify(profile.slot_mappings || {})),
      keep_slides: [...(profile.keep_slides || [])],
    })
    setPresetsInput((profile.section_presets || []).join('，'))
    setInspectSlideIdx(profile.template_slide_index || 1)
    setModalTab(tab)
    setShowProfileModal(true)
  }

  const handleSaveProfile = async () => {
    setSavingProfile(true)
    try {
      const presets = presetsInput
        .split(/[,，\n]/)
        .map((x) => x.trim())
        .filter(Boolean)
      const next: Partial<SlidesProfile> = {
        ...profileDraft,
        section_presets: presets.length ? presets : ['新闻速览', '重点专题', '特别关注'],
        default_section: presets.includes(profileDraft.default_section)
          ? profileDraft.default_section
          : presets[0] || '新闻速览',
      }
      const res = await api.saveSlidesProfile(next)
      setProfile(res.profile)
      setMapping(res.profile.field_mapping || mapping)
      setShowProfileModal(false)
      onToast('已保存真实模板映射与排序配置（仅存本地）', 'success')
    } catch (e: any) {
      onToast(e.message || '保存配置失败', 'error')
    } finally {
      setSavingProfile(false)
    }
  }

  // Selected template slide metadata for slot-mapping UI
  const currentInspectSlide = useMemo(() => {
    const list = templateInfo?.slides || []
    return list.find((s) => s.index === inspectSlideIdx) || list[0] || null
  }, [templateInfo, inspectSlideIdx])

  const getDraftSlotMap = (slideIdx: number): Record<string, string> => {
    const saved = profileDraft.slot_mappings?.[String(slideIdx)]
    const slideMeta = templateInfo?.slides?.find((s) => s.index === slideIdx)
    return { ...(slideMeta?.suggested_mapping || {}), ...(saved || {}) }
  }

  const setDraftSlot = (slideIdx: number, role: string, shapeKey: string) => {
    const curMap = getDraftSlotMap(slideIdx)
    curMap[role] = shapeKey
    setProfileDraft({
      ...profileDraft,
      slot_mappings: {
        ...(profileDraft.slot_mappings || {}),
        [String(slideIdx)]: curMap,
      },
    })
  }

  const toggleKeepSlide = (idx: number) => {
    const cur = new Set(profileDraft.keep_slides || [])
    if (cur.has(idx)) cur.delete(idx)
    else cur.add(idx)
    setProfileDraft({ ...profileDraft, keep_slides: Array.from(cur).sort((a, b) => a - b) })
  }

  const moveCategoryOrder = (idx: number, dir: -1 | 1) => {
    const list = [...(profileDraft.category_order || [])]
    const target = idx + dir
    if (target < 0 || target >= list.length) return
    ;[list[idx], list[target]] = [list[target], list[idx]]
    setProfileDraft({ ...profileDraft, category_order: list })
  }

  const updateCategoryRule = (cat: string, patch: Partial<SlideCategoryRule>) => {
    const cur = { ...(profileDraft.category_rules || {}) }
    cur[cat] = { ...(cur[cat] || {}), ...patch }
    setProfileDraft({ ...profileDraft, category_rules: cur })
  }

  const previewDate = activeSlide ? formatSplitDate(activeSlide.date) : ['2026', '.01.01']
  const avatarUrl = profile.creator_avatar ? `/api/slides/avatar/${profile.creator_avatar}` : ''
  const hasRealTpl = Boolean(templateInfo?.has_template)

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#E9EDE9] overflow-hidden">
      {/* Hidden template file input */}
      <input
        ref={templateInputRef}
        type="file"
        accept=".pptx"
        className="hidden"
        onChange={handleTemplateUpload}
      />

      {/* Top Sub-bar */}
      <div className="shrink-0 bg-[#FAFBF9] border-b border-[#D4DDD4] px-4 py-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
          <div className="flex items-center gap-1.5 text-[14px] font-semibold text-[#1B241E]">
            <Layers className="w-4 h-4 text-[#3B6E52]" />
            <span>PPT 工坊</span>
          </div>
          {hasRealTpl ? (
            <button
              type="button"
              onClick={() => openSettingsModal('template')}
              className="text-[12px] text-[#2F6B4F] bg-[#D5E2D5] border border-[#B4CBB4] px-2.5 py-0.5 rounded-[6px] flex items-center gap-1.5 hover:bg-[#C5D8C5] crisp-transition"
              title="当前严格沿用此真实 .pptx 模板克隆填文案，点击配置槽位与固有隐藏页"
            >
              <Check className="w-3.5 h-3.5" />
              <span className="truncate max-w-[240px]">
                真实模板：{templateInfo?.template_name}（默认第 {profile.template_slide_index || 1} 页）
              </span>
            </button>
          ) : (
            <button
              type="button"
              disabled={uploadingTemplate}
              onClick={() => templateInputRef.current?.click()}
              className="text-[12px] text-[#A36733] bg-[#F4EBDF] border border-[#E7D4C0] px-2.5 py-0.5 rounded-[6px] flex items-center gap-1.5 hover:bg-[#EDE0CE] crisp-transition"
              title="在飞书幻灯片右上角导出 .pptx 上传到这里，100% 沿用原模板字体与版式"
            >
              {uploadingTemplate ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileUp className="w-3.5 h-3.5" />}
              <span>上传原云文档导出的 .pptx 模板（严格保真）</span>
            </button>
          )}
          {tableTitle && (
            <span className="hidden xl:inline text-[12px] text-[#46544A] bg-[#F1F4F1] border border-[#D4DDD4] px-2 py-0.5 rounded-[6px] truncate max-w-[200px]">
              表格：{tableTitle}（{records.length} 条）
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <input
            type="text"
            autoComplete="off"
            value={deckTitle}
            onChange={(e) => setDeckTitle(e.target.value)}
            placeholder="输出文件名"
            className="w-40 px-2.5 py-1 text-[12px] rounded-[7px] bg-[#F1F4F1] border border-[#D4DDD4] text-[#1B241E] focus:outline-none focus:border-[#3B6E52]"
          />
          <button
            type="button"
            onClick={() => openSettingsModal('template')}
            className="px-2.5 py-1 rounded-[7px] text-[12px] font-medium bg-[#F1F4F1] border border-[#D4DDD4] text-[#46544A] hover:text-[#1B241E] hover:border-[#BCC9BC] flex items-center gap-1.5 crisp-transition"
          >
            <Settings2 className="w-3.5 h-3.5" />
            <span>模板与排序配置</span>
          </button>
          <button
            type="button"
            disabled={exporting || !slides.length}
            onClick={handleExportPptx}
            className="px-3 py-1 rounded-[7px] text-[12px] font-medium bg-[#1B241E] text-white hover:bg-[#2A382F] disabled:opacity-45 flex items-center gap-1.5 crisp-transition"
          >
            {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
            <span>下载 .pptx ({slides.length})</span>
          </button>
          <button
            type="button"
            disabled={importingFeishu || !slides.length || !feishu.logged_in}
            onClick={handleImportFeishu}
            className="px-3 py-1 rounded-[7px] text-[12px] font-medium bg-[#3B6E52] text-white hover:bg-[#2D5840] disabled:opacity-45 flex items-center gap-1.5 crisp-transition"
            title="上传/导入到你自己的个人飞书云空间，绝不改动或替换共享文档"
          >
            {importingFeishu ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CloudUpload className="w-3.5 h-3.5" />}
            <span>导入个人飞书</span>
          </button>
        </div>
      </div>

      {/* Feishu Import Result Banner */}
      {lastImport && (
        <div className="shrink-0 bg-[#D5E2D5] border-b border-[#B4CBB4] px-4 py-1.5 flex items-center justify-between gap-2 text-[12px] text-[#2F6B4F]">
          <div className="flex items-center gap-2 min-w-0">
            <Check className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{lastImport.message}</span>
            <a
              href={lastImport.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-semibold underline hover:opacity-80 shrink-0"
            >
              <span>打开个人飞书文档</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
          <button type="button" onClick={() => setLastImport(null)} className="p-0.5 hover:opacity-70">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main 3-Pane Workspace */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-2.5 p-2.5 overflow-y-auto lg:overflow-hidden">
        {/* ══ LEFT: Bitable Record Picker (3 cols) ══ */}
        <section className="lg:col-span-3 min-h-[360px] lg:min-h-0 flex flex-col bg-[#FAFBF9] border border-[#D4DDD4] rounded-[10px] overflow-hidden">
          <div className="px-3 py-2 border-b border-[#D4DDD4] flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold text-[#1B241E]">1. 多维表格选稿</span>
            <button
              type="button"
              onClick={loadRecords}
              disabled={loadingRecords || !feishu.logged_in}
              className="px-2 py-0.5 rounded-[6px] text-[11px] bg-[#F1F4F1] border border-[#D4DDD4] text-[#46544A] hover:text-[#1B241E] flex items-center gap-1 disabled:opacity-45"
            >
              <RefreshCw className={`w-3 h-3 ${loadingRecords ? 'animate-spin' : ''}`} />
              <span>刷新</span>
            </button>
          </div>

          {!feishu.logged_in || !feishu.table_url ? (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-3">
              <p className="text-[13px] text-[#46544A]">尚未绑定飞书账号或多维表格链接</p>
              <p className="text-[11px] text-[#6C7B70]">
                复用个人 OAuth 只读拉取表格记录与附件图片，不打扰文档拥有者。
              </p>
              <button
                type="button"
                onClick={onOpenFeishuModal}
                className="px-3 py-1.5 rounded-[7px] text-[12px] font-medium bg-[#3B6E52] text-white hover:bg-[#2D5840]"
              >
                去绑定飞书表格
              </button>
            </div>
          ) : (
            <>
              {/* Filter Controls */}
              <div className="p-2.5 border-b border-[#D4DDD4] space-y-2 bg-[#F1F4F1]">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#6C7B70] absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    autoComplete="off"
                    value={searchQ}
                    onChange={(e) => setSearchQ(e.target.value)}
                    placeholder="搜标题 / 摘要 / 机构..."
                    className="w-full pl-8 pr-2.5 py-1 text-[12px] rounded-[6px] bg-[#FAFBF9] border border-[#D4DDD4] text-[#1B241E] focus:outline-none focus:border-[#3B6E52]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="date"
                    value={dateFrom}
                    onChange={(e) => setDateFrom(e.target.value)}
                    title="起始日期"
                    className="px-2 py-1 text-[11px] rounded-[6px] bg-[#FAFBF9] border border-[#D4DDD4] text-[#46544A]"
                  />
                  <input
                    type="date"
                    value={dateTo}
                    onChange={(e) => setDateTo(e.target.value)}
                    title="结束日期"
                    className="px-2 py-1 text-[11px] rounded-[6px] bg-[#FAFBF9] border border-[#D4DDD4] text-[#46544A]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <select
                    value={catFilter}
                    onChange={(e) => setCatFilter(e.target.value)}
                    className="px-2 py-1 text-[11px] rounded-[6px] bg-[#FAFBF9] border border-[#D4DDD4] text-[#46544A]"
                  >
                    <option value="">全部分类</option>
                    {categoryOptions.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <select
                    value={authorFilter}
                    onChange={(e) => setAuthorFilter(e.target.value)}
                    className="px-2 py-1 text-[11px] rounded-[6px] bg-[#FAFBF9] border border-[#D4DDD4] text-[#46544A]"
                  >
                    <option value="">全部录入人</option>
                    {authorOptions.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center justify-between text-[11px] text-[#6C7B70]">
                  <button
                    type="button"
                    onClick={toggleSelectAllFiltered}
                    className="inline-flex items-center gap-1 hover:text-[#1B241E]"
                  >
                    {filteredRecords.length > 0 && filteredRecords.every((r) => selectedIds.has(r.record_id)) ? (
                      <CheckSquare className="w-3.5 h-3.5 text-[#3B6E52]" />
                    ) : (
                      <Square className="w-3.5 h-3.5" />
                    )}
                    <span>全选筛选结果 ({filteredRecords.length})</span>
                  </button>
                  <span className="tabular-nums font-medium text-[#3B6E52]">已选 {selectedIds.size}</span>
                </div>
              </div>

              {/* Records List */}
              <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-[#E1E9E1]">
                {loadingRecords && !records.length ? (
                  <div className="p-6 text-center text-[12px] text-[#6C7B70] flex items-center justify-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>正在只读拉取多维表格...</span>
                  </div>
                ) : filteredRecords.length === 0 ? (
                  <div className="p-6 text-center text-[12px] text-[#6C7B70]">当前筛选条件下无记录</div>
                ) : (
                  filteredRecords.map((r) => {
                    const checked = selectedIds.has(r.record_id)
                    const imgs = cellImages(r)
                    const title = cellText(r, 'title') || '(无标题)'
                    const company = cellText(r, 'company')
                    const cat = cellText(r, 'category')
                    const date = cellText(r, 'date')
                    const author = cellText(r, 'author')
                    return (
                      <div
                        key={r.record_id}
                        onClick={() => toggleSelect(r.record_id)}
                        className={`px-3 py-2 cursor-pointer flex items-start gap-2 crisp-transition ${
                          checked ? 'bg-[#D5E2D5]' : 'hover:bg-[#F1F4F1]'
                        }`}
                      >
                        <div className="pt-0.5 shrink-0">
                          {checked ? (
                            <CheckSquare className="w-4 h-4 text-[#3B6E52]" />
                          ) : (
                            <Square className="w-4 h-4 text-[#7E8F82]" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-[12px] font-medium text-[#1B241E] line-clamp-2 leading-snug">{title}</div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[#6C7B70]">
                            {cat && (
                              <span className="px-1.5 py-0.2 rounded bg-[#D5E2D5] text-[#2F6B4F]">{cat}</span>
                            )}
                            {company && (
                              <span className="px-1.5 py-0.2 rounded bg-[#E1E9E1] text-[#46544A]">{company}</span>
                            )}
                            {date && <span className="tabular-nums">{date}</span>}
                            {author && <span>· {author}</span>}
                            {imgs.length > 0 && (
                              <span className="inline-flex items-center gap-0.5 text-[#2F6B4F]">
                                <ImageIcon className="w-3 h-3" />
                                {imgs.length}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })
                )}
              </div>

              {/* Bottom Generate Action Bar */}
              <div className="p-2.5 border-t border-[#D4DDD4] bg-[#F1F4F1] space-y-2">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <label className="flex items-center gap-1 text-[#46544A]">
                    <span>起始页码</span>
                    <input
                      type="number"
                      min={1}
                      value={startPage}
                      onChange={(e) => renumberSlides(Math.max(1, Number(e.target.value) || 1))}
                      className="w-14 px-1.5 py-0.5 rounded bg-[#FAFBF9] border border-[#D4DDD4] text-center tabular-nums text-[#1B241E]"
                    />
                  </label>
                  <select
                    value={genMode}
                    onChange={(e) => setGenMode(e.target.value as 'condense' | 'preserve')}
                    className="px-2 py-0.5 rounded bg-[#FAFBF9] border border-[#D4DDD4] text-[#1B241E]"
                  >
                    <option value="condense">AI 精炼要点 (120~200字)</option>
                    <option value="preserve">保留原文 + 仅标重点</option>
                  </select>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#46544A]">
                  {genMode === 'condense' && (
                    <label className="flex items-center gap-1 cursor-pointer select-none" title="带 2~4 张图时 AI 自动精简到 110~150 字，仅主图时 160~220 字">
                      <input
                        type="checkbox"
                        checked={shortenWithExtraImages}
                        onChange={(e) => setShortenWithExtraImages(e.target.checked)}
                        className="accent-[#3B6E52]"
                      />
                      <span>有副图时精简更短</span>
                    </label>
                  )}
                  <label className="flex items-center gap-1 cursor-pointer select-none" title="关闭后 AI 不生成左侧卡片的一句话点评，并强制留空">
                    <input
                      type="checkbox"
                      checked={includeCommentary}
                      onChange={(e) => setIncludeCommentary(e.target.checked)}
                      className="accent-[#3B6E52]"
                    />
                    <span>生成点评</span>
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer select-none" title="仅在真的会溢出或撞到副图时微缩字号（最低 18pt，字体族不变）">
                    <input
                      type="checkbox"
                      checked={autoFitOverflow}
                      onChange={(e) => setAutoFitOverflow(e.target.checked)}
                      className="accent-[#3B6E52]"
                    />
                    <span>防重叠微缩 (≥{profile.min_font_pt || 18}pt)</span>
                  </label>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {generating ? (
                    <button
                      type="button"
                      onClick={handleStopGenerate}
                      className="col-span-2 py-1.5 rounded-[7px] text-[12px] font-medium bg-[#B42318] text-white hover:bg-[#912018] flex items-center justify-center gap-1.5"
                      title="点击立即停止当前生成，后续批次不再消耗 Token"
                    >
                      <Square className="w-3 h-3 fill-current" />
                      <span>停止生成</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={selectedIds.size === 0}
                      onClick={() => handleGenerateSelected(true)}
                      className="col-span-2 py-1.5 rounded-[7px] text-[12px] font-medium bg-[#3B6E52] text-white hover:bg-[#2D5840] disabled:opacity-45 flex items-center justify-center gap-1.5"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>AI 填入模板 ({selectedIds.size})</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={generating || selectedIds.size === 0}
                    onClick={() => handleGenerateSelected(false)}
                    className="py-1.5 rounded-[7px] text-[11px] font-medium bg-[#FAFBF9] border border-[#D4DDD4] text-[#46544A] hover:text-[#1B241E] disabled:opacity-45"
                    title="不调用 AI，0 Token 直接按原文加入队列"
                  >
                    直接加入
                  </button>
                </div>
              </div>
            </>
          )}
        </section>

        {/* ══ MIDDLE: Queue & Slide Editor (4 cols) ══ */}
        <section className="lg:col-span-4 min-h-[420px] lg:min-h-0 flex flex-col bg-[#FAFBF9] border border-[#D4DDD4] rounded-[10px] overflow-hidden">
          <div className="px-3 py-2 border-b border-[#D4DDD4] flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold text-[#1B241E]">2. 队列排序与文案精修 ({slides.length})</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleSortQueueNow}
                className="px-2 py-0.5 rounded-[6px] text-[11px] bg-[#F1F4F1] border border-[#D4DDD4] text-[#46544A] hover:text-[#3B6E52] flex items-center gap-1"
                title="按你在「模板与排序配置 → 分类排序」设定的先后顺序一键排好队列"
              >
                <ArrowUpDown className="w-3 h-3" />
                <span>按分类重排</span>
              </button>
              <button
                type="button"
                onClick={addBlankSlide}
                className="px-2 py-0.5 rounded-[6px] text-[11px] bg-[#F1F4F1] border border-[#D4DDD4] text-[#46544A] hover:text-[#1B241E] flex items-center gap-1"
              >
                <Plus className="w-3 h-3" />
                <span>空白页</span>
              </button>
            </div>
          </div>

          {/* Slide Queue Strip */}
          {slides.length > 0 && (
            <div className="px-2.5 py-2 border-b border-[#D4DDD4] bg-[#F1F4F1] flex items-center gap-1.5 overflow-x-auto">
              {slides.map((s, idx) => {
                const isAct = activeSlide?.id === s.id
                const sWarns = layoutWarnings[s.id] || layoutWarnings[String(s.page_num)]
                const hasWarn = Boolean(sWarns && sWarns.length > 0)
                return (
                  <div
                    key={s.id}
                    onClick={() => setActiveSlideId(s.id)}
                    title={hasWarn ? sWarns.join('；') : undefined}
                    className={`shrink-0 flex items-center gap-1 px-2 py-1 rounded-[7px] text-[11px] cursor-pointer border crisp-transition ${
                      isAct
                        ? 'bg-[#3B6E52] text-white border-[#3B6E52] font-medium'
                        : hasWarn
                          ? 'bg-[#FEF3C7] text-[#92400E] border-[#F59E0B] hover:border-[#D97706]'
                          : 'bg-[#FAFBF9] text-[#46544A] border-[#D4DDD4] hover:border-[#BCC9BC]'
                    }`}
                  >
                    <span className="tabular-nums opacity-80">#{s.page_num}</span>
                    {hasWarn && (
                      <span
                        className={`px-1 rounded text-[10px] font-medium ${
                          isAct ? 'bg-[#F59E0B] text-[#1B241E]' : 'bg-[#FDE68A] text-[#92400E]'
                        }`}
                      >
                        需微调
                      </span>
                    )}
                    {s.category && (
                      <span
                        className={`px-1 rounded text-[10px] ${
                          isAct ? 'bg-white/20 text-white' : 'bg-[#D5E2D5] text-[#2F6B4F]'
                        }`}
                      >
                        {s.category.slice(0, 4)}
                      </span>
                    )}
                    <span className="max-w-[82px] truncate">{s.card_title || '未命名'}</span>
                    {isAct && (
                      <span className="flex items-center gap-0.5 ml-1">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={(e) => {
                            e.stopPropagation()
                            moveSlide(s.id, -1)
                          }}
                          className="p-0.5 hover:bg-white/20 rounded disabled:opacity-30"
                          title="手动上移"
                        >
                          <ArrowUp className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === slides.length - 1}
                          onClick={(e) => {
                            e.stopPropagation()
                            moveSlide(s.id, 1)
                          }}
                          className="p-0.5 hover:bg-white/20 rounded disabled:opacity-30"
                          title="手动下移"
                        >
                          <ArrowDown className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            removeSlide(s.id)
                          }}
                          className="p-0.5 hover:bg-white/20 rounded"
                          title="移除此页"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
          )}

          {/* Active Slide Form */}
          {!activeSlide ? (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-[12px] text-[#6C7B70] gap-2">
              <p>从左侧勾选多维表格记录后，点击「AI 填入模板」</p>
              <p className="text-[11px]">支持按模板分类自动排序、手动上下调整顺序、微调加粗与标红</p>
            </div>
          ) : (
            <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
              {/* Template slide binding + AI mode switcher */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {hasRealTpl && templateInfo?.slides?.length ? (
                    <label className="flex items-center gap-1 text-[11px] text-[#46544A]">
                      <span>套用模板页</span>
                      <select
                        value={activeSlide.template_slide_index || profile.template_slide_index || 1}
                        onChange={(e) => updateActiveSlide({ template_slide_index: Number(e.target.value) })}
                        className="px-1.5 py-0.5 rounded-[6px] bg-[#D5E2D5] border border-[#B4CBB4] text-[#2F6B4F] font-medium max-w-[160px]"
                      >
                        {templateInfo.slides.map((ts) => (
                          <option key={ts.index} value={ts.index}>
                            第{ts.index}页{ts.hidden ? '(隐藏)' : ''} {ts.summary.slice(0, 14)}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    (profile.section_presets || []).map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => updateActiveSlide({ section_label: preset })}
                        className={`px-2 py-0.5 rounded-[6px] text-[11px] border ${
                          activeSlide.section_label === preset
                            ? 'bg-[#D5E2D5] border-[#3B6E52] text-[#3B6E52] font-medium'
                            : 'bg-[#F1F4F1] border-[#D4DDD4] text-[#46544A]'
                        }`}
                      >
                        {preset}
                      </button>
                    ))
                  )}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={regeneratingId === activeSlide.id}
                    onClick={() => handleRegenerateSingle('condense')}
                    className="px-2 py-0.5 rounded-[6px] text-[11px] bg-[#F1F4F1] border border-[#D4DDD4] text-[#46544A] hover:text-[#3B6E52]"
                  >
                    精炼要点
                  </button>
                  <button
                    type="button"
                    disabled={regeneratingId === activeSlide.id}
                    onClick={() => handleRegenerateSingle('preserve')}
                    className="px-2 py-0.5 rounded-[6px] text-[11px] bg-[#F1F4F1] border border-[#D4DDD4] text-[#46544A] hover:text-[#3B6E52]"
                  >
                    原文标重点
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <label className="col-span-2 block">
                  <span className="text-[11px] text-[#6C7B70]">顶部板块名称（留空则保持模板原字）</span>
                  <input
                    type="text"
                    autoComplete="off"
                    value={activeSlide.section_label}
                    onChange={(e) => updateActiveSlide({ section_label: e.target.value })}
                    className="mt-0.5 w-full px-2.5 py-1 text-[12px] rounded-[6px] bg-[#F1F4F1] border border-[#D4DDD4] text-[#1B241E]"
                  />
                </label>
                <label className="block">
                  <span className="text-[11px] text-[#6C7B70]">页码</span>
                  <input
                    type="number"
                    value={activeSlide.page_num}
                    onChange={(e) => updateActiveSlide({ page_num: Number(e.target.value) || 1 })}
                    className="mt-0.5 w-full px-2.5 py-1 text-[12px] rounded-[6px] bg-[#F1F4F1] border border-[#D4DDD4] text-[#1B241E] tabular-nums"
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="text-[11px] text-[#6C7B70]">左卡短标题</span>
                  <input
                    type="text"
                    autoComplete="off"
                    value={activeSlide.card_title}
                    onChange={(e) => updateActiveSlide({ card_title: e.target.value })}
                    className="mt-0.5 w-full px-2.5 py-1 text-[12px] rounded-[6px] bg-[#F1F4F1] border border-[#D4DDD4] text-[#1B241E]"
                  />
                </label>
                <label className="block">
                  <span className="text-[11px] text-[#6C7B70]">公司 / 机构</span>
                  <input
                    type="text"
                    autoComplete="off"
                    value={activeSlide.company}
                    onChange={(e) => updateActiveSlide({ company: e.target.value })}
                    className="mt-0.5 w-full px-2.5 py-1 text-[12px] rounded-[6px] bg-[#F1F4F1] border border-[#D4DDD4] text-[#1B241E]"
                  />
                </label>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <label className="col-span-2 block">
                  <span className="text-[11px] text-[#6C7B70]">左卡评价 / 一句话短评</span>
                  <input
                    type="text"
                    autoComplete="off"
                    value={activeSlide.commentary}
                    onChange={(e) => updateActiveSlide({ commentary: e.target.value })}
                    placeholder="一句犀利点评或看点提示"
                    className="mt-0.5 w-full px-2.5 py-1 text-[12px] rounded-[6px] bg-[#F1F4F1] border border-[#D4DDD4] text-[#1B241E]"
                  />
                </label>
                <label className="block">
                  <span className="text-[11px] text-[#6C7B70]">日期</span>
                  <input
                    type="date"
                    value={activeSlide.date.slice(0, 10)}
                    onChange={(e) => updateActiveSlide({ date: e.target.value })}
                    className="mt-0.5 w-full px-2 py-1 text-[12px] rounded-[6px] bg-[#F1F4F1] border border-[#D4DDD4] text-[#1B241E]"
                  />
                </label>
              </div>

              <label className="block">
                <span className="text-[11px] text-[#6C7B70]">右栏大标题</span>
                <input
                  type="text"
                  autoComplete="off"
                  value={activeSlide.headline}
                  onChange={(e) => updateActiveSlide({ headline: e.target.value })}
                  className="mt-0.5 w-full px-2.5 py-1 text-[12px] font-medium rounded-[6px] bg-[#F1F4F1] border border-[#D4DDD4] text-[#1B241E]"
                />
              </label>

              {/* Body Markup Editor + Formatting Toolbar */}
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="text-[11px] text-[#6C7B70]">右栏正文（沿用原框字体，下限 {profile.min_font_pt}pt）</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => wrapSelection('**')}
                      className="px-1.5 py-0.5 rounded bg-[#F1F4F1] border border-[#D4DDD4] text-[11px] text-[#1B241E] hover:bg-[#E1E9E1] flex items-center gap-0.5"
                    >
                      <Bold className="w-3 h-3" />
                      <span>加粗</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => wrapSelection('==')}
                      className="px-1.5 py-0.5 rounded bg-[#F1F4F1] border border-[#D4DDD4] text-[11px] text-[#D93025] hover:bg-[#E1E9E1] flex items-center gap-0.5"
                    >
                      <Highlighter className="w-3 h-3" />
                      <span>标红</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCopyRichBody}
                      className="px-2 py-0.5 rounded bg-[#D5E2D5] border border-[#BCC9BC] text-[11px] text-[#3B6E52] font-medium hover:bg-[#C5D8C5] flex items-center gap-1"
                    >
                      <Copy className="w-3 h-3" />
                      <span>复制富文本</span>
                    </button>
                  </div>
                </div>
                <textarea
                  ref={bodyRef}
                  rows={6}
                  value={activeSlide.body_markup}
                  onChange={(e) => updateActiveSlide({ body_markup: e.target.value })}
                  className="w-full p-2.5 text-[12px] leading-relaxed rounded-[7px] bg-[#F1F4F1] border border-[#D4DDD4] text-[#1B241E] focus:outline-none focus:border-[#3B6E52] resize-y"
                />
              </div>

              {/* Images Manager */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[11px] text-[#6C7B70]">配图（第 1 张替换模板主图框，其余放右侧配图区）</span>
                  <button
                    type="button"
                    onClick={() => supplementImgRef.current?.click()}
                    className="px-2 py-0.5 rounded-[6px] text-[11px] bg-[#F1F4F1] border border-[#D4DDD4] text-[#46544A] hover:text-[#1B241E] flex items-center gap-1"
                  >
                    <Upload className="w-3 h-3" />
                    <span>补传图片</span>
                  </button>
                  <input
                    ref={supplementImgRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={handleSupplementImage}
                  />
                </div>
                {activeSlide.images.length === 0 ? (
                  <div className="p-3 rounded-[7px] border border-dashed border-[#BCC9BC] text-center text-[11px] text-[#6C7B70]">
                    当前无配图（导出时将完整保留原模板的占位图框，也可点击右上补传）
                  </div>
                ) : (
                  <div className="grid grid-cols-4 gap-2">
                    {activeSlide.images.map((u, i) => (
                      <div
                        key={`${u}_${i}`}
                        className="relative group rounded-[6px] overflow-hidden border border-[#D4DDD4] bg-[#F1F4F1] aspect-[4/3]"
                      >
                        <img src={u} alt="" className="w-full h-full object-cover" />
                        {i === 0 && (
                          <span className="absolute left-1 top-1 px-1 py-0.2 rounded bg-[#1B241E]/80 text-white text-[9px]">
                            主图
                          </span>
                        )}
                        <div className="absolute inset-x-0 bottom-0 bg-[#1B241E]/75 opacity-0 group-hover:opacity-100 flex items-center justify-center gap-1 py-1 crisp-transition">
                          {i > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                const reordered = [u, ...activeSlide.images.filter((_, idx) => idx !== i)]
                                updateActiveSlide({ images: reordered })
                              }}
                              className="text-white hover:text-[#FCD34D]"
                              title="设为左卡主图"
                            >
                              <Star className="w-3 h-3" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              updateActiveSlide({ images: activeSlide.images.filter((_, idx) => idx !== i) })
                            }
                            className="text-white hover:text-[#F87171]"
                            title="移除图片"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>

        {/* ══ RIGHT: 16:9 Live Preview (5 cols) ══ */}
        <section className="lg:col-span-5 min-h-[360px] lg:min-h-0 flex flex-col bg-[#FAFBF9] border border-[#D4DDD4] rounded-[10px] overflow-hidden">
          <div className="px-3 py-2 border-b border-[#D4DDD4] flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold text-[#1B241E]">
              3. 内容校对预览 {hasRealTpl ? '（导出严格按真实 .pptx 模板渲染）' : ''}
            </span>
            {activeSlide && (
              <span className="text-[11px] text-[#6C7B70] tabular-nums">
                第 {slides.findIndex((s) => s.id === activeSlide.id) + 1} / {slides.length} 页 · 页码 #{activeSlide.page_num}
              </span>
            )}
          </div>

          <div className="flex-1 min-h-0 p-4 flex flex-col items-center justify-center bg-[#E1E9E1] overflow-y-auto">
            {!activeSlide ? (
              <div className="text-[12px] text-[#6C7B70] text-center space-y-2 max-w-md">
                <p>选择或生成幻灯片后，此处将实时展示文案、加粗/标红与配图校对预览</p>
                {!hasRealTpl && (
                  <p className="text-[11px] text-[#46544A]">
                    提示：点顶部「上传原云文档导出的 .pptx 模板」即可 100% 沿用你云文档的原字体、圆角阴影与隐藏页，绝不自创模板。
                  </p>
                )}
              </div>
            ) : (
              <div
                className="w-full max-w-[680px] aspect-[16/9] bg-white rounded-[8px] border border-[#BCC9BC] shadow-sm p-[3.2%] flex flex-col overflow-hidden select-none"
                style={{ fontFamily: "'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', sans-serif" }}
              >
                {/* Slide Top Header */}
                <div className="flex items-center justify-between pb-[1.4%] border-b-[1.5px] border-[#1A1D26] shrink-0">
                  <div
                    className="font-bold tracking-tight truncate"
                    style={{ color: profile.accent_color, fontSize: 'clamp(12px, 1.5vw, 18px)' }}
                  >
                    {activeSlide.section_label || '（保持模板原板块名）'}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {profile.creator_name && (
                      <span className="text-[#46544A]" style={{ fontSize: 'clamp(9px, 0.9vw, 12px)' }}>
                        {profile.creator_name}
                      </span>
                    )}
                    {avatarUrl && (
                      <img
                        src={avatarUrl}
                        alt=""
                        className="w-5 h-5 rounded-full object-cover border border-[#D4DDD4]"
                      />
                    )}
                  </div>
                </div>

                {/* Slide 2-Column Body */}
                <div className="flex-1 min-h-0 grid grid-cols-12 gap-[3%] pt-[2.6%]">
                  {/* Left 1/3 Shadowed White Card */}
                  <div className="col-span-4 bg-white rounded-[6px] border border-[#E2E6EE] shadow-[2px_3px_8px_rgba(27,36,30,0.10)] p-[4%] flex flex-col justify-between min-h-0 overflow-hidden">
                    <div className="space-y-1.5 min-h-0">
                      <div className="w-full aspect-[4/2.8] rounded-[4px] overflow-hidden bg-[#F4F6FA] border border-[#E6E9F0] flex items-center justify-center">
                        {activeSlide.images[0] ? (
                          <img src={activeSlide.images[0]} alt="" className="w-full h-full object-cover" />
                        ) : (
                          <span className="text-[10px] text-[#9CA3AF]">保留模板原占位图</span>
                        )}
                      </div>
                      <div
                        className="font-bold leading-snug line-clamp-2"
                        style={{ color: profile.accent_color, fontSize: 'clamp(10px, 1.05vw, 13px)' }}
                      >
                        {activeSlide.card_title}
                      </div>
                      {activeSlide.commentary && (
                        <div
                          className="leading-snug line-clamp-3"
                          style={{ color: profile.ink_color, fontSize: 'clamp(8.5px, 0.85vw, 11px)' }}
                        >
                          {activeSlide.commentary}
                        </div>
                      )}
                    </div>

                    <div className="flex items-end justify-between pt-1 shrink-0">
                      <div className="min-w-0">
                        <div
                          className="font-bold truncate"
                          style={{ color: profile.accent_color, fontSize: 'clamp(9px, 0.95vw, 12px)' }}
                        >
                          {activeSlide.company || '—'}
                        </div>
                        <div className="font-bold tabular-nums" style={{ fontSize: 'clamp(8.5px, 0.9vw, 11px)' }}>
                          <span style={{ color: profile.ink_color }}>{previewDate[0]}</span>
                          <span style={{ color: profile.accent_color }}>{previewDate[1]}</span>
                        </div>
                      </div>
                      <div
                        className="font-bold leading-none tabular-nums shrink-0"
                        style={{ color: profile.page_num_color, fontSize: 'clamp(16px, 2.2vw, 28px)' }}
                      >
                        {activeSlide.page_num}
                      </div>
                    </div>
                  </div>

                  {/* Right 2/3 Open Area */}
                  <div className="col-span-8 flex flex-col min-h-0 overflow-hidden">
                    <div
                      className="font-bold leading-tight mb-2 shrink-0 line-clamp-2"
                      style={{
                        color: hasRealTpl ? '#1F2329' : profile.ink_color,
                        fontWeight: 500,
                        fontSize: 'clamp(12px, 1.55vw, 19px)',
                      }}
                    >
                      {activeSlide.headline}
                    </div>

                    <div
                      className="flex-1 min-h-0 overflow-hidden space-y-1.5"
                      style={{
                        color: hasRealTpl ? '#64666B' : profile.ink_color,
                        fontSize: 'clamp(9.5px, 1.05vw, 13px)',
                        lineHeight: 1.4,
                      }}
                    >
                      {(activeSlide.body_markup || '')
                        .split(/\r?\n/)
                        .filter((l) => l.trim())
                        .map((line, li) => (
                          <p key={li} className="m-0">
                            {parseStyledRuns(line).map((r, ri) => (
                              <span
                                key={ri}
                                style={{
                                  fontWeight: r.bold || r.red ? 700 : 400,
                                  color: r.red
                                    ? profile.highlight_color
                                    : hasRealTpl
                                      ? '#64666B'
                                      : profile.ink_color,
                                }}
                              >
                                {r.text}
                              </span>
                            ))}
                          </p>
                        ))}
                    </div>

                    {activeSlide.images.length > 1 && (
                      <div
                        className="mt-2 grid gap-1.5 shrink-0 h-[34%]"
                        style={{
                          gridTemplateColumns: `repeat(${Math.min(3, activeSlide.images.length - 1)}, minmax(0, 1fr))`,
                        }}
                      >
                        {activeSlide.images.slice(1, 4).map((u, ei) => (
                          <div key={ei} className="rounded-[4px] overflow-hidden border border-[#E6E9F0] bg-[#F4F6FA]">
                            <img src={u} alt="" className="w-full h-full object-cover" />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Helper Tip */}
            {activeSlide && (layoutWarnings[activeSlide.id] || layoutWarnings[String(activeSlide.page_num)])?.length ? (
              <div className="mt-2.5 max-w-[680px] w-full text-[11px] text-[#92400E] bg-[#FEF3C7] border border-[#F59E0B] rounded-[8px] px-3 py-2 flex items-center justify-between gap-2">
                <div>
                  <span className="font-semibold">此页需微调：</span>
                  {(layoutWarnings[activeSlide.id] || layoutWarnings[String(activeSlide.page_num)]).join('；')}
                </div>
                <button
                  type="button"
                  disabled={regeneratingId === activeSlide.id}
                  onClick={() => handleRegenerateSingle('condense')}
                  className="shrink-0 px-2 py-1 rounded-[6px] bg-[#D97706] text-white hover:bg-[#B45309] disabled:opacity-50 text-[11px] font-medium"
                >
                  {regeneratingId === activeSlide.id ? '精简中...' : '单页 AI 精炼'}
                </button>
              </div>
            ) : null}
            <div className="mt-3 max-w-[680px] w-full text-[11px] text-[#46544A] bg-[#FAFBF9] border border-[#D4DDD4] rounded-[8px] px-3 py-2">
              {hasRealTpl ? (
                <span>
                  当前已开启<strong>真实模板严格保真模式</strong>：导出 `.pptx` 将直接深度克隆原模板页 XML，原字体、颜色、圆角阴影、Logo 与你勾选的固有/隐藏页将 100% 保留，仅填入上方文案与图片。
                </span>
              ) : (
                <span>
                  尚未上传真实 `.pptx` 模板：在飞书幻灯片右上角点「导出为 PPTX」下载一次，点击顶部按钮上传到这里（仅存本机，不进 Git），即可严格沿用原模板格式。
                </span>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* ══ Local Template, Slot Mapping & Category Ordering Modal ══ */}
      {showProfileModal && (
        <div
          className="fixed inset-0 z-50 bg-[#1B241E]/40 flex items-center justify-center p-4"
          onClick={() => setShowProfileModal(false)}
        >
          <div
            className="w-full max-w-3xl bg-[#FAFBF9] border border-[#D4DDD4] rounded-[12px] overflow-hidden shadow-lg monet-sheet-enter"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-[#D4DDD4] flex items-center justify-between bg-[#F1F4F1]">
              <div className="flex items-center gap-3">
                <span className="text-[14px] font-semibold text-[#1B241E]">真实模板与排序配置（仅存本机，不进 Git）</span>
              </div>
              <button type="button" onClick={() => setShowProfileModal(false)} className="text-[#6C7B70] hover:text-[#1B241E]">
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Tabs */}
            <div className="px-4 pt-2.5 border-b border-[#D4DDD4] bg-[#FAFBF9] flex items-center gap-1.5 text-[12px]">
              {(
                [
                  ['template', '1. 真实 .pptx 模板与槽位绑定'],
                  ['order', '2. 分类顺序与分模板绑定'],
                  ['basic', '3. 字号/列名与基础设置'],
                ] as const
              ).map(([tid, tlbl]) => (
                <button
                  key={tid}
                  type="button"
                  onClick={() => setModalTab(tid)}
                  className={`px-3 py-1.5 rounded-t-[7px] border-b-2 font-medium crisp-transition ${
                    modalTab === tid
                      ? 'border-[#3B6E52] text-[#3B6E52] bg-[#D5E2D5]/50'
                      : 'border-transparent text-[#46544A] hover:text-[#1B241E]'
                  }`}
                >
                  {tlbl}
                </button>
              ))}
            </div>

            <div className="p-4 space-y-4 max-h-[70vh] overflow-y-auto text-[12px]">
              {modalTab === 'template' && (
                <>
                  {/* Upload / Status Card */}
                  <div className="p-3 rounded-[9px] bg-[#F1F4F1] border border-[#D4DDD4] flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="font-semibold text-[#1B241E]">
                        {hasRealTpl
                          ? `当前模板：${templateInfo?.template_name}（共 ${templateInfo?.slide_count} 页 · ${templateInfo?.width_in}×${templateInfo?.height_in} in）`
                          : '尚未上传原云文档导出的 .pptx 模板'}
                      </div>
                      <div className="text-[11px] text-[#6C7B70]">
                        严格深度克隆模板页 XML，100% 保持原字体族、颜色、阴影与圆角，绝不自创模板。
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={uploadingTemplate}
                        onClick={() => templateInputRef.current?.click()}
                        className="px-3 py-1.5 rounded-[7px] bg-[#3B6E52] text-white font-medium hover:bg-[#2D5840] flex items-center gap-1.5"
                      >
                        {uploadingTemplate ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileUp className="w-3.5 h-3.5" />}
                        <span>{hasRealTpl ? '更换 .pptx 模板' : '上传 .pptx 模板'}</span>
                      </button>
                      {hasRealTpl && (
                        <>
                          <button
                            type="button"
                            disabled={uploadingTemplate}
                            onClick={handleRelearnTemplate}
                            className="px-2.5 py-1.5 rounded-[7px] bg-[#D5E2D5] border border-[#B4CBB4] text-[#2F6B4F] font-medium hover:bg-[#C5D8C5] flex items-center gap-1"
                            title="重新扫描整份 .pptx 的多板块顺序、母版占位符与隐藏页"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${uploadingTemplate ? 'animate-spin' : ''}`} />
                            <span>重新学习全文档</span>
                          </button>
                          <button
                            type="button"
                            onClick={handleDeleteTemplate}
                            className="px-2.5 py-1.5 rounded-[7px] bg-[#FAFBF9] border border-[#BCC9BC] text-[#B24A5C] hover:bg-[#F5E6E9]"
                          >
                            移除
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Whole-Deck Learned Structure Summary */}
                  {hasRealTpl && templateInfo?.learned_deck?.sections && (
                    <div className="p-3 rounded-[9px] bg-[#D5E2D5]/55 border border-[#B4CBB4] space-y-1.5 text-[11px] text-[#1B241E]">
                      <div className="font-semibold text-[#2F6B4F]">
                        已自动学习整份文档结构（原生母版：{templateInfo.learned_deck.news_layout_name || '默认'} · 隐藏页 {templateInfo.learned_deck.hidden_slides?.length || 0} 页{templateInfo.learned_deck.avatar_bank_slide ? ` · 尾页头像库 P${templateInfo.learned_deck.avatar_bank_slide} (${templateInfo.learned_deck.avatar_count || 0} 人)` : ''}）
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[#46544A]">板块顺序：</span>
                        {templateInfo.learned_deck.sections.map((sec, si) => (
                          <span key={sec.title + si} className="px-2 py-0.5 rounded bg-[#FAFBF9] border border-[#B4CBB4] text-[#1B241E]">
                            {si + 1}. {sec.title}
                            {sec.divider_slide ? ` (带原分隔页 P${sec.divider_slide})` : ''}
                          </span>
                        ))}
                      </div>
                      <div className="flex flex-wrap items-center gap-4 pt-1">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer text-[#1B241E]">
                          <input
                            type="checkbox"
                            checked={profileDraft.auto_match_avatar !== false}
                            onChange={(e) => setProfileDraft({ ...profileDraft, auto_match_avatar: e.target.checked })}
                            className="accent-[#3B6E52]"
                          />
                          <span>按录入人自动从尾页头像库克隆右上角头像与署名</span>
                        </label>
                        <label className="inline-flex items-center gap-1.5 cursor-pointer text-[#1B241E]">
                          <input
                            type="checkbox"
                            checked={profileDraft.keep_middle_slides !== false}
                            onChange={(e) => setProfileDraft({ ...profileDraft, keep_middle_slides: e.target.checked })}
                            className="accent-[#3B6E52]"
                          />
                          <span>保留中间其他母版专题页</span>
                        </label>
                      </div>
                      <div className="text-[#46544A]">
                        安全提示：无论输出文件起什么名字，点「导入个人飞书」只会在<strong>你自己的个人云空间</strong>新建独立文件，绝不会覆盖或影响原共享云文档。
                      </div>
                    </div>
                  )}

                  {hasRealTpl && templateInfo?.slides?.length ? (
                    <>
                      {/* Default Template Slide + Export Mode */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <label className="block">
                          <span className="text-[#46544A] font-medium">默认新闻模板页（克隆此页填文案）</span>
                          <select
                            value={profileDraft.template_slide_index || 1}
                            onChange={(e) => {
                              const idx = Number(e.target.value)
                              setProfileDraft({ ...profileDraft, template_slide_index: idx })
                              setInspectSlideIdx(idx)
                            }}
                            className="mt-1 w-full px-2.5 py-1.5 rounded-[7px] bg-[#F1F4F1] border border-[#D4DDD4]"
                          >
                            {templateInfo.slides.map((s) => (
                              <option key={s.index} value={s.index}>
                                第 {s.index} 页{s.hidden ? ' [隐藏页]' : ''} — {s.summary}
                              </option>
                            ))}
                          </select>
                        </label>

                        <label className="block">
                          <span className="text-[#46544A] font-medium">导出结构模式</span>
                          <select
                            value={profileDraft.export_mode || 'generated_only'}
                            onChange={(e) =>
                              setProfileDraft({
                                ...profileDraft,
                                export_mode: e.target.value as 'generated_only' | 'keep_inherent',
                              })
                            }
                            className="mt-1 w-full px-2.5 py-1.5 rounded-[7px] bg-[#F1F4F1] border border-[#D4DDD4]"
                          >
                            <option value="generated_only">仅导出新填好的新闻页（方便全选复制到共享文档）</option>
                            <option value="keep_inherent">保留下方勾选的固有/隐藏页 + 插入新填好的新闻页</option>
                          </select>
                        </label>
                      </div>

                      {/* Keep Inherent Slides (including hidden slides) */}
                      {profileDraft.export_mode === 'keep_inherent' && (
                        <div className="p-3 rounded-[9px] bg-[#F1F4F1] border border-[#D4DDD4] space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-medium text-[#1B241E]">
                              勾选需要原样保留的固有页面（隐藏页会自动保持隐藏属性 `show=&quot;0&quot;`）：
                            </span>
                            <label className="flex items-center gap-1.5 text-[11px] text-[#46544A]">
                              <span>新新闻页插在第</span>
                              <input
                                type="number"
                                min={0}
                                max={templateInfo.slide_count}
                                value={profileDraft.insert_after_slide ?? 0}
                                onChange={(e) =>
                                  setProfileDraft({
                                    ...profileDraft,
                                    insert_after_slide: Math.max(0, Number(e.target.value) || 0),
                                  })
                                }
                                className="w-14 px-1.5 py-0.5 rounded bg-[#FAFBF9] border border-[#D4DDD4] text-center tabular-nums"
                              />
                              <span>页之后</span>
                            </label>
                          </div>
                          <div className="max-h-36 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5 pr-1">
                            {templateInfo.slides.map((s) => {
                              const kept = (profileDraft.keep_slides || []).includes(s.index)
                              return (
                                <button
                                  key={s.index}
                                  type="button"
                                  onClick={() => toggleKeepSlide(s.index)}
                                  className={`px-2 py-1 rounded-[6px] border text-left flex items-center gap-1.5 text-[11px] ${
                                    kept
                                      ? 'bg-[#D5E2D5] border-[#3B6E52] text-[#1B241E] font-medium'
                                      : 'bg-[#FAFBF9] border-[#D4DDD4] text-[#46544A]'
                                  }`}
                                >
                                  {kept ? (
                                    <CheckSquare className="w-3.5 h-3.5 text-[#3B6E52] shrink-0" />
                                  ) : (
                                    <Square className="w-3.5 h-3.5 text-[#7E8F82] shrink-0" />
                                  )}
                                  <span className="tabular-nums shrink-0">P{s.index}</span>
                                  {s.hidden && (
                                    <span className="px-1 rounded bg-[#F4EBDF] text-[#A36733] text-[10px] inline-flex items-center gap-0.5 shrink-0">
                                      <EyeOff className="w-2.5 h-2.5" />
                                      隐藏
                                    </span>
                                  )}
                                  <span className="truncate">{s.summary}</span>
                                </button>
                              )
                            })}
                          </div>
                        </div>
                      )}

                      {/* Slot Mapping Inspector for any chosen template slide */}
                      <div className="pt-2 border-t border-[#D4DDD4] space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-[#1B241E]">模板页原有文本框 / 图片框映射（自动匹配，可核对微调）</span>
                          <select
                            value={inspectSlideIdx}
                            onChange={(e) => setInspectSlideIdx(Number(e.target.value))}
                            className="px-2 py-1 rounded-[6px] bg-[#F1F4F1] border border-[#D4DDD4] text-[11px]"
                          >
                            {templateInfo.slides.map((s) => (
                              <option key={s.index} value={s.index}>
                                查看第 {s.index} 页槽位（{s.text_count}文/{s.image_count}图）
                              </option>
                            ))}
                          </select>
                        </div>

                        {currentInspectSlide && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {SLOT_ROLES.map((role) => {
                              const slotMap = getDraftSlotMap(currentInspectSlide.index)
                              const candidates = currentInspectSlide.shapes.filter((sh) =>
                                role.kind === 'image' ? sh.kind === 'image' : sh.kind === 'text',
                              )
                              return (
                                <label key={role.key} className="block">
                                  <span className="text-[11px] text-[#46544A]">{role.label}</span>
                                  <select
                                    value={slotMap[role.key] || ''}
                                    onChange={(e) => setDraftSlot(currentInspectSlide.index, role.key, e.target.value)}
                                    className="mt-0.5 w-full px-2 py-1 rounded-[6px] bg-[#F1F4F1] border border-[#D4DDD4] text-[11px]"
                                  >
                                    <option value="">（不替换，保持原样）</option>
                                    {candidates.map((sh) => (
                                      <option key={sh.key} value={sh.key}>
                                        [{sh.key}] {sh.text ? `「${sh.text.slice(0, 16)}」` : sh.name} ({sh.left_pct}%,{sh.top_pct}%)
                                        {sh.font_name ? ` · ${sh.font_name}` : ''}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    </>
                  ) : null}
                </>
              )}

              {modalTab === 'order' && (
                <div className="space-y-3">
                  <div className="p-3 rounded-[9px] bg-[#F1F4F1] border border-[#D4DDD4] text-[11px] text-[#46544A] leading-relaxed">
                    这里读取你飞书多维表格的真实分类选项（仅保存在本机）。把常规新闻分类排在上方、压轴/特殊分类排到最下方，每次批量生成 PPT 都会<strong>自动按此顺序排好页序</strong>，同时支持给每个分类单独指定套用原 `.pptx` 里的不同模板页、分隔页与板块名。
                  </div>

                  {!(profileDraft.category_order || []).length ? (
                    <div className="p-6 text-center text-[#6C7B70] border border-dashed border-[#BCC9BC] rounded-[9px]">
                      暂未检测到多维表格分类选项，请先在主界面点击「刷新」同步表格记录。
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {(profileDraft.category_order || []).map((cat, idx) => {
                        const rule = profileDraft.category_rules?.[cat] || {}
                        return (
                          <div
                            key={cat}
                            className="p-2.5 rounded-[8px] bg-[#F1F4F1] border border-[#D4DDD4] flex flex-wrap items-center gap-2"
                          >
                            <div className="flex items-center gap-1 shrink-0">
                              <span className="w-5 text-center font-bold tabular-nums text-[#3B6E52]">{idx + 1}</span>
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => moveCategoryOrder(idx, -1)}
                                className="p-1 rounded bg-[#FAFBF9] border border-[#D4DDD4] disabled:opacity-35 hover:border-[#3B6E52]"
                                title="上移（排更前面）"
                              >
                                <ArrowUp className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === (profileDraft.category_order || []).length - 1}
                                onClick={() => moveCategoryOrder(idx, 1)}
                                className="p-1 rounded bg-[#FAFBF9] border border-[#D4DDD4] disabled:opacity-35 hover:border-[#3B6E52]"
                                title="下移（排更后面）"
                              >
                                <ArrowDown className="w-3 h-3" />
                              </button>
                            </div>

                            <span className="font-semibold text-[#1B241E] min-w-[90px]">{cat}</span>

                            <input
                              type="text"
                              autoComplete="off"
                              value={rule.section_label || ''}
                              onChange={(e) => updateCategoryRule(cat, { section_label: e.target.value })}
                              placeholder="板块标题（留空沿用默认）"
                              className="flex-1 min-w-[130px] px-2 py-1 rounded-[6px] bg-[#FAFBF9] border border-[#D4DDD4] text-[11px]"
                            />

                            {hasRealTpl && templateInfo?.slides?.length ? (
                              <>
                                <select
                                  value={rule.template_slide || 0}
                                  onChange={(e) => updateCategoryRule(cat, { template_slide: Number(e.target.value) })}
                                  className="px-2 py-1 rounded-[6px] bg-[#FAFBF9] border border-[#D4DDD4] text-[11px] max-w-[140px]"
                                  title="该分类专用模板页"
                                >
                                  <option value={0}>模板：默认页</option>
                                  {templateInfo.slides.map((s) => (
                                    <option key={s.index} value={s.index}>
                                      模板 P{s.index}
                                    </option>
                                  ))}
                                </select>
                                <select
                                  value={rule.divider_slide || 0}
                                  onChange={(e) => updateCategoryRule(cat, { divider_slide: Number(e.target.value) })}
                                  className="px-2 py-1 rounded-[6px] bg-[#FAFBF9] border border-[#D4DDD4] text-[11px] max-w-[140px]"
                                  title="进入该分类前自动克隆插入的分隔页"
                                >
                                  <option value={0}>无分隔页</option>
                                  {templateInfo.slides.map((s) => (
                                    <option key={s.index} value={s.index}>
                                      分隔 P{s.index}
                                    </option>
                                  ))}
                                </select>
                              </>
                            ) : null}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}

              {modalTab === 'basic' && (
                <>
                  {/* Creator Identity (for preview / fallback) */}
                  <div className="grid grid-cols-3 gap-3 items-center">
                    <label className="col-span-2 block">
                      <span className="text-[#46544A]">制作人昵称（仅预览与未传模板时使用）</span>
                      <input
                        type="text"
                        autoComplete="off"
                        value={profileDraft.creator_name}
                        onChange={(e) => setProfileDraft({ ...profileDraft, creator_name: e.target.value })}
                        placeholder="填写你的署名（可留空）"
                        className="mt-1 w-full px-2.5 py-1.5 rounded-[7px] bg-[#F1F4F1] border border-[#D4DDD4]"
                      />
                    </label>
                    <div>
                      <span className="text-[#46544A] block mb-1">圆形头像</span>
                      <div className="flex items-center gap-2">
                        {profileDraft.creator_avatar ? (
                          <img
                            src={`/api/slides/avatar/${profileDraft.creator_avatar}`}
                            alt=""
                            className="w-9 h-9 rounded-full object-cover border border-[#D4DDD4]"
                          />
                        ) : (
                          <div className="w-9 h-9 rounded-full bg-[#E1E9E1] border border-[#D4DDD4]" />
                        )}
                        <button
                          type="button"
                          onClick={() => avatarInputRef.current?.click()}
                          className="px-2.5 py-1 rounded-[6px] bg-[#F1F4F1] border border-[#D4DDD4] hover:bg-[#E1E9E1]"
                        >
                          上传
                        </button>
                        <input
                          ref={avatarInputRef}
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={handleAvatarUpload}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Section Presets */}
                  <label className="block">
                    <span className="text-[#46544A]">常用板块标题预设（逗号分隔）</span>
                    <input
                      type="text"
                      autoComplete="off"
                      value={presetsInput}
                      onChange={(e) => setPresetsInput(e.target.value)}
                      placeholder="新闻速览，重点专题，特别关注"
                      className="mt-1 w-full px-2.5 py-1.5 rounded-[7px] bg-[#F1F4F1] border border-[#D4DDD4]"
                    />
                  </label>

                  {/* Font size floor & highlight red */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <label className="block">
                      <span className="text-[#46544A] text-[11px]">正文最小字号 (pt)</span>
                      <input
                        type="number"
                        min={14}
                        max={28}
                        value={profileDraft.min_font_pt}
                        onChange={(e) => setProfileDraft({ ...profileDraft, min_font_pt: Number(e.target.value) || 20 })}
                        className="mt-1 w-full h-8 px-2 rounded bg-[#F1F4F1] border border-[#D4DDD4] tabular-nums"
                      />
                    </label>
                    <label className="block">
                      <span className="text-[#46544A] text-[11px]">正文标红颜色</span>
                      <input
                        type="color"
                        value={profileDraft.highlight_color}
                        onChange={(e) => setProfileDraft({ ...profileDraft, highlight_color: e.target.value })}
                        className="mt-1 w-full h-8 rounded border border-[#D4DDD4] cursor-pointer"
                      />
                    </label>
                    <label className="block">
                      <span className="text-[#46544A] text-[11px]">预览主题蓝</span>
                      <input
                        type="color"
                        value={profileDraft.accent_color}
                        onChange={(e) => setProfileDraft({ ...profileDraft, accent_color: e.target.value })}
                        className="mt-1 w-full h-8 rounded border border-[#D4DDD4] cursor-pointer"
                      />
                    </label>
                    <label className="block">
                      <span className="text-[#46544A] text-[11px]">预览页码浅蓝</span>
                      <input
                        type="color"
                        value={profileDraft.page_num_color}
                        onChange={(e) => setProfileDraft({ ...profileDraft, page_num_color: e.target.value })}
                        className="mt-1 w-full h-8 rounded border border-[#D4DDD4] cursor-pointer"
                      />
                    </label>
                  </div>

                  {/* Dynamic Field Mapping */}
                  {fields.length > 0 && (
                    <div className="pt-2 border-t border-[#D4DDD4]">
                      <div className="text-[12px] font-medium text-[#1B241E] mb-2">多维表格列名映射（已自动识别，可微调）</div>
                      <div className="grid grid-cols-2 gap-2">
                        {(
                          [
                            ['title', '标题列'],
                            ['summary', '正文/摘要列'],
                            ['company', '机构/公司列'],
                            ['date', '日期列'],
                            ['category', '分类列'],
                            ['author', '录入人列'],
                            ['images', '图片附件列'],
                            ['url', '来源链接列'],
                          ] as [keyof SlideFieldMapping, string][]
                        ).map(([role, label]) => (
                          <label key={role} className="block">
                            <span className="text-[11px] text-[#6C7B70]">{label}</span>
                            <select
                              value={profileDraft.field_mapping[role] || ''}
                              onChange={(e) =>
                                setProfileDraft({
                                  ...profileDraft,
                                  field_mapping: { ...profileDraft.field_mapping, [role]: e.target.value },
                                })
                              }
                              className="mt-0.5 w-full px-2 py-1 rounded-[6px] bg-[#F1F4F1] border border-[#D4DDD4]"
                            >
                              <option value="">（未绑定）</option>
                              {fields.map((f) => (
                                <option key={f.field_name} value={f.field_name}>
                                  {f.field_name}
                                </option>
                              ))}
                            </select>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="px-4 py-3 border-t border-[#D4DDD4] flex justify-end gap-2 bg-[#F1F4F1]">
              <button
                type="button"
                onClick={() => setShowProfileModal(false)}
                className="px-3 py-1.5 rounded-[7px] text-[12px] border border-[#D4DDD4] bg-[#FAFBF9] text-[#46544A]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={savingProfile}
                onClick={handleSaveProfile}
                className="px-4 py-1.5 rounded-[7px] text-[12px] font-medium bg-[#3B6E52] text-white hover:bg-[#2D5840] disabled:opacity-50"
              >
                {savingProfile ? '保存中...' : '保存本地配置'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
