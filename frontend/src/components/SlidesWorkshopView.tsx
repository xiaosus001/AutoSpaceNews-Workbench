import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Bold,
  Check,
  CheckSquare,
  CloudUpload,
  Copy,
  Download,
  ExternalLink,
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
  SlideDraft,
  SlideFieldMapping,
  SlidesProfile,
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
}

export const SlidesWorkshopView: React.FC<Props> = ({ feishu, onOpenFeishuModal, onToast }) => {
  // Bitable data
  const [loadingRecords, setLoadingRecords] = useState(false)
  const [tableTitle, setTableTitle] = useState('')
  const [fields, setFields] = useState<FeishuField[]>([])
  const [records, setRecords] = useState<BitableRecord[]>([])
  const [mapping, setMapping] = useState<SlideFieldMapping>(DEFAULT_MAPPING)
  const [profile, setProfile] = useState<SlidesProfile>(DEFAULT_PROFILE)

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
  const [generating, setGenerating] = useState(false)
  const [regeneratingId, setRegeneratingId] = useState('')

  // Export & Feishu import
  const [deckTitle, setDeckTitle] = useState(() => `NewsSlides_${new Date().toISOString().slice(0, 10)}`)
  const [exporting, setExporting] = useState(false)
  const [importingFeishu, setImportingFeishu] = useState(false)
  const [lastExport, setLastExport] = useState<{ file_id: string; download_url: string; filename: string } | null>(null)
  const [lastImport, setLastImport] = useState<{ url: string; message: string; mode: string } | null>(null)

  // Local profile modal
  const [showProfileModal, setShowProfileModal] = useState(false)
  const [profileDraft, setProfileDraft] = useState<SlidesProfile>(DEFAULT_PROFILE)
  const [presetsInput, setPresetsInput] = useState('')
  const [savingProfile, setSavingProfile] = useState(false)

  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const avatarInputRef = useRef<HTMLInputElement>(null)
  const supplementImgRef = useRef<HTMLInputElement>(null)

  const loadProfileOnly = async () => {
    try {
      const res = await api.getSlidesProfile()
      if (res.profile) {
        setProfile(res.profile)
        setProfileDraft(res.profile)
        setPresetsInput((res.profile.section_presets || []).join('，'))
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
      }
    } catch (e: any) {
      onToast(e.message || '读取多维表格失败', 'error')
    } finally {
      setLoadingRecords(false)
    }
  }

  useEffect(() => {
    loadProfileOnly()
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

  // Distinct filter options
  const categoryOptions = useMemo(() => {
    const s = new Set<string>()
    for (const r of records) {
      const c = cellText(r, 'category')
      if (c) c.split(',').forEach((x) => x.trim() && s.add(x.trim()))
    }
    return Array.from(s)
  }, [records, mapping.category])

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
    if (allSelected) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(filteredRecords.map((r) => r.record_id)))
    }
  }

  const handleGenerateSelected = async (useAi: boolean) => {
    const chosen = filteredRecords.filter((r) => selectedIds.has(r.record_id))
    if (!chosen.length) {
      onToast('请先在左侧勾选至少 1 条表格记录', 'error')
      return
    }
    const basePage = slides.length > 0 ? Math.max(...slides.map((s) => s.page_num)) + 1 : startPage
    if (!useAi) {
      const direct: SlideDraft[] = chosen.map((r, i) => ({
        id: `slide_${Date.now()}_${i}`,
        record_id: r.record_id,
        page_num: basePage + i,
        section_label: profile.default_section || '新闻速览',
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
      }))
      setSlides((prev) => [...prev, ...direct])
      setActiveSlideId(direct[0].id)
      setSelectedIds(new Set())
      onToast(`已直接加入 ${direct.length} 页（0 Token）`, 'success')
      return
    }

    setGenerating(true)
    try {
      const res = await api.generateSlidesDrafts({
        records: chosen,
        field_mapping: mapping,
        mode: genMode,
        start_page: basePage,
        section_label: profile.default_section || '新闻速览',
      })
      const created = res.slides || []
      setSlides((prev) => [...prev, ...created])
      if (created.length) setActiveSlideId(created[0].id)
      setSelectedIds(new Set())
      setLastExport(null)
      onToast(
        res.used_ai
          ? `已 AI 加工 ${created.length} 页幻灯片（自动标粗/标红与短评）`
          : `未配置 AI Key，已按原文导入 ${created.length} 页`,
        'success',
      )
    } catch (e: any) {
      onToast(e.message || '生成幻灯片失败', 'error')
    } finally {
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

  const addBlankSlide = () => {
    const nextPage = slides.length > 0 ? Math.max(...slides.map((s) => s.page_num)) + 1 : startPage
    const blank: SlideDraft = {
      id: `slide_${Date.now()}`,
      record_id: '',
      page_num: nextPage,
      section_label: profile.default_section || '新闻速览',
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

  const handleExportPptx = async () => {
    if (!slides.length) {
      onToast('队列为空，请先选择记录生成幻灯片', 'error')
      return
    }
    setExporting(true)
    try {
      const res = await api.exportSlidesPptx({ slides, title: deckTitle || 'NewsSlides' })
      setLastExport({ file_id: res.file_id, download_url: res.download_url, filename: res.filename })
      const a = document.createElement('a')
      a.href = res.download_url
      a.download = res.filename
      document.body.appendChild(a)
      a.click()
      a.remove()
      onToast(`已生成并下载 ${res.filename}（共 ${res.slide_count} 页）`, 'success')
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
      onToast('已保存本地模板配置', 'success')
    } catch (e: any) {
      onToast(e.message || '保存配置失败', 'error')
    } finally {
      setSavingProfile(false)
    }
  }

  // Live preview computed values
  const previewDate = activeSlide ? formatSplitDate(activeSlide.date) : ['2026', '.01.01']
  const avatarUrl = profile.creator_avatar ? `/api/slides/avatar/${profile.creator_avatar}` : ''

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#E8E3D9] overflow-hidden">
      {/* Top Sub-bar */}
      <div className="shrink-0 bg-[#F4F1EA] border-b border-[#D8D1C4] px-4 py-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex items-center gap-1.5 text-[14px] font-semibold text-[#24211D]">
            <Layers className="w-4 h-4 text-[#4E5D78]" />
            <span>PPT 工坊</span>
          </div>
          {tableTitle && (
            <span className="text-[12px] text-[#544E45] bg-[#ECE7DE] border border-[#D8D1C4] px-2 py-0.5 rounded-[6px] truncate max-w-[240px]">
              数据源：{tableTitle}（{records.length} 条）
            </span>
          )}
          <span className="hidden xl:inline text-[11px] text-[#787166]">
            只读拉取多维表格 · 1:1 两栏卡片 .pptx · 个人云空间安全导入
          </span>
        </div>

        <div className="flex items-center gap-2">
          <input
            type="text"
            value={deckTitle}
            onChange={(e) => setDeckTitle(e.target.value)}
            placeholder="输出文件名"
            className="w-44 px-2.5 py-1 text-[12px] rounded-[7px] bg-[#ECE7DE] border border-[#D8D1C4] text-[#24211D] focus:outline-none focus:border-[#4E5D78]"
          />
          <button
            type="button"
            onClick={() => {
              setProfileDraft({ ...profile, field_mapping: mapping })
              setPresetsInput((profile.section_presets || []).join('，'))
              setShowProfileModal(true)
            }}
            className="px-2.5 py-1 rounded-[7px] text-[12px] font-medium bg-[#ECE7DE] border border-[#D8D1C4] text-[#544E45] hover:text-[#24211D] hover:border-[#C4BBA9] flex items-center gap-1.5"
          >
            <Settings2 className="w-3.5 h-3.5" />
            <span>本地模板设置</span>
          </button>
          <button
            type="button"
            disabled={exporting || !slides.length}
            onClick={handleExportPptx}
            className="px-3 py-1 rounded-[7px] text-[12px] font-medium bg-[#24211D] text-white hover:bg-[#3A352E] disabled:opacity-45 flex items-center gap-1.5"
          >
            {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
            <span>下载 .pptx ({slides.length})</span>
          </button>
          <button
            type="button"
            disabled={importingFeishu || !slides.length || !feishu.logged_in}
            onClick={handleImportFeishu}
            className="px-3 py-1 rounded-[7px] text-[12px] font-medium bg-[#4E5D78] text-white hover:bg-[#3D4B63] disabled:opacity-45 flex items-center gap-1.5"
            title="上传/导入到你自己的个人飞书云空间，不触动共享文档"
          >
            {importingFeishu ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CloudUpload className="w-3.5 h-3.5" />}
            <span>导入个人飞书</span>
          </button>
        </div>
      </div>

      {/* Feishu Import Result Banner */}
      {lastImport && (
        <div className="shrink-0 bg-[#E2ECE7] border-b border-[#BDD0C7] px-4 py-1.5 flex items-center justify-between gap-2 text-[12px] text-[#2F6353]">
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
        <section className="lg:col-span-3 min-h-[360px] lg:min-h-0 flex flex-col bg-[#F4F1EA] border border-[#D8D1C4] rounded-[10px] overflow-hidden">
          <div className="px-3 py-2 border-b border-[#D8D1C4] flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold text-[#24211D]">1. 多维表格选稿</span>
            <button
              type="button"
              onClick={loadRecords}
              disabled={loadingRecords || !feishu.logged_in}
              className="px-2 py-0.5 rounded-[6px] text-[11px] bg-[#ECE7DE] border border-[#D8D1C4] text-[#544E45] hover:text-[#24211D] flex items-center gap-1 disabled:opacity-45"
            >
              <RefreshCw className={`w-3 h-3 ${loadingRecords ? 'animate-spin' : ''}`} />
              <span>刷新</span>
            </button>
          </div>

          {!feishu.logged_in || !feishu.table_url ? (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-3">
              <p className="text-[13px] text-[#544E45]">尚未绑定飞书账号或多维表格链接</p>
              <p className="text-[11px] text-[#787166]">
                复用个人 OAuth 只读拉取表格记录与附件图片，不打扰文档拥有者。
              </p>
              <button
                type="button"
                onClick={onOpenFeishuModal}
                className="px-3 py-1.5 rounded-[7px] text-[12px] font-medium bg-[#4E5D78] text-white hover:bg-[#3D4B63]"
              >
                去绑定飞书表格
              </button>
            </div>
          ) : (
            <>
              {/* Filter Controls */}
              <div className="p-2.5 border-b border-[#D8D1C4] space-y-2 bg-[#ECE7DE]">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#787166] absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQ}
                    onChange={(e) => setSearchQ(e.target.value)}
                    placeholder="搜标题 / 摘要 / 机构..."
                    className="w-full pl-8 pr-2.5 py-1 text-[12px] rounded-[6px] bg-[#F4F1EA] border border-[#D8D1C4] text-[#24211D] focus:outline-none focus:border-[#4E5D78]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="date"
                    value={dateFrom}
                    onChange={(e) => setDateFrom(e.target.value)}
                    title="起始日期"
                    className="px-2 py-1 text-[11px] rounded-[6px] bg-[#F4F1EA] border border-[#D8D1C4] text-[#544E45]"
                  />
                  <input
                    type="date"
                    value={dateTo}
                    onChange={(e) => setDateTo(e.target.value)}
                    title="结束日期"
                    className="px-2 py-1 text-[11px] rounded-[6px] bg-[#F4F1EA] border border-[#D8D1C4] text-[#544E45]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <select
                    value={catFilter}
                    onChange={(e) => setCatFilter(e.target.value)}
                    className="px-2 py-1 text-[11px] rounded-[6px] bg-[#F4F1EA] border border-[#D8D1C4] text-[#544E45]"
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
                    className="px-2 py-1 text-[11px] rounded-[6px] bg-[#F4F1EA] border border-[#D8D1C4] text-[#544E45]"
                  >
                    <option value="">全部录入人</option>
                    {authorOptions.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center justify-between text-[11px] text-[#787166]">
                  <button
                    type="button"
                    onClick={toggleSelectAllFiltered}
                    className="inline-flex items-center gap-1 hover:text-[#24211D]"
                  >
                    {filteredRecords.length > 0 && filteredRecords.every((r) => selectedIds.has(r.record_id)) ? (
                      <CheckSquare className="w-3.5 h-3.5 text-[#4E5D78]" />
                    ) : (
                      <Square className="w-3.5 h-3.5" />
                    )}
                    <span>全选筛选结果 ({filteredRecords.length})</span>
                  </button>
                  <span className="tabular-nums font-medium text-[#4E5D78]">已选 {selectedIds.size}</span>
                </div>
              </div>

              {/* Records List */}
              <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-[#E2DCD0]">
                {loadingRecords && !records.length ? (
                  <div className="p-6 text-center text-[12px] text-[#787166] flex items-center justify-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>正在只读拉取多维表格...</span>
                  </div>
                ) : filteredRecords.length === 0 ? (
                  <div className="p-6 text-center text-[12px] text-[#787166]">当前筛选条件下无记录</div>
                ) : (
                  filteredRecords.map((r) => {
                    const checked = selectedIds.has(r.record_id)
                    const imgs = cellImages(r)
                    const title = cellText(r, 'title') || '(无标题)'
                    const company = cellText(r, 'company')
                    const date = cellText(r, 'date')
                    const author = cellText(r, 'author')
                    return (
                      <div
                        key={r.record_id}
                        onClick={() => toggleSelect(r.record_id)}
                        className={`px-3 py-2 cursor-pointer flex items-start gap-2 crisp-transition ${
                          checked ? 'bg-[#E4E8EE]' : 'hover:bg-[#ECE7DE]'
                        }`}
                      >
                        <div className="pt-0.5 shrink-0">
                          {checked ? (
                            <CheckSquare className="w-4 h-4 text-[#4E5D78]" />
                          ) : (
                            <Square className="w-4 h-4 text-[#8C8478]" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-[12px] font-medium text-[#24211D] line-clamp-2 leading-snug">{title}</div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[#787166]">
                            {company && (
                              <span className="px-1.5 py-0.2 rounded bg-[#E2DCD0] text-[#544E45]">{company}</span>
                            )}
                            {date && <span className="tabular-nums">{date}</span>}
                            {author && <span>· {author}</span>}
                            {imgs.length > 0 && (
                              <span className="inline-flex items-center gap-0.5 text-[#3A6F5E]">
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
              <div className="p-2.5 border-t border-[#D8D1C4] bg-[#ECE7DE] space-y-2">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <label className="flex items-center gap-1 text-[#544E45]">
                    <span>起始页码</span>
                    <input
                      type="number"
                      min={1}
                      value={startPage}
                      onChange={(e) => renumberSlides(Math.max(1, Number(e.target.value) || 1))}
                      className="w-14 px-1.5 py-0.5 rounded bg-[#F4F1EA] border border-[#D8D1C4] text-center tabular-nums text-[#24211D]"
                    />
                  </label>
                  <select
                    value={genMode}
                    onChange={(e) => setGenMode(e.target.value as 'condense' | 'preserve')}
                    className="px-2 py-0.5 rounded bg-[#F4F1EA] border border-[#D8D1C4] text-[#24211D]"
                  >
                    <option value="condense">AI 精炼要点 (120~200字)</option>
                    <option value="preserve">保留原文 + 仅标重点</option>
                  </select>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    disabled={generating || selectedIds.size === 0}
                    onClick={() => handleGenerateSelected(true)}
                    className="col-span-2 py-1.5 rounded-[7px] text-[12px] font-medium bg-[#4E5D78] text-white hover:bg-[#3D4B63] disabled:opacity-45 flex items-center justify-center gap-1.5"
                  >
                    {generating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                    <span>AI 生成幻灯片 ({selectedIds.size})</span>
                  </button>
                  <button
                    type="button"
                    disabled={generating || selectedIds.size === 0}
                    onClick={() => handleGenerateSelected(false)}
                    className="py-1.5 rounded-[7px] text-[11px] font-medium bg-[#F4F1EA] border border-[#D8D1C4] text-[#544E45] hover:text-[#24211D] disabled:opacity-45"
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
        <section className="lg:col-span-4 min-h-[420px] lg:min-h-0 flex flex-col bg-[#F4F1EA] border border-[#D8D1C4] rounded-[10px] overflow-hidden">
          <div className="px-3 py-2 border-b border-[#D8D1C4] flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold text-[#24211D]">2. 队列与内容精修 ({slides.length})</span>
            <button
              type="button"
              onClick={addBlankSlide}
              className="px-2 py-0.5 rounded-[6px] text-[11px] bg-[#ECE7DE] border border-[#D8D1C4] text-[#544E45] hover:text-[#24211D] flex items-center gap-1"
            >
              <Plus className="w-3 h-3" />
              <span>空白页</span>
            </button>
          </div>

          {/* Slide Queue Strip */}
          {slides.length > 0 && (
            <div className="px-2.5 py-2 border-b border-[#D8D1C4] bg-[#ECE7DE] flex items-center gap-1.5 overflow-x-auto">
              {slides.map((s, idx) => {
                const isAct = activeSlide?.id === s.id
                return (
                  <div
                    key={s.id}
                    onClick={() => setActiveSlideId(s.id)}
                    className={`shrink-0 flex items-center gap-1 px-2 py-1 rounded-[7px] text-[11px] cursor-pointer border crisp-transition ${
                      isAct
                        ? 'bg-[#4E5D78] text-white border-[#4E5D78] font-medium'
                        : 'bg-[#F4F1EA] text-[#544E45] border-[#D8D1C4] hover:border-[#C4BBA9]'
                    }`}
                  >
                    <span className="tabular-nums opacity-80">#{s.page_num}</span>
                    <span className="max-w-[90px] truncate">{s.card_title || '未命名'}</span>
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
                          title="上移"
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
                          title="下移"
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
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-[12px] text-[#787166] gap-2">
              <p>从左侧勾选多维表格记录后，点击「AI 生成幻灯片」</p>
              <p className="text-[11px]">支持随时修改加粗、标红、短评、页码与配图顺序</p>
            </div>
          ) : (
            <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
              {/* Section label & Per-slide AI mode switcher */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {(profile.section_presets || []).map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => updateActiveSlide({ section_label: preset })}
                      className={`px-2 py-0.5 rounded-[6px] text-[11px] border ${
                        activeSlide.section_label === preset
                          ? 'bg-[#E4E8EE] border-[#4E5D78] text-[#4E5D78] font-medium'
                          : 'bg-[#ECE7DE] border-[#D8D1C4] text-[#544E45]'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={regeneratingId === activeSlide.id}
                    onClick={() => handleRegenerateSingle('condense')}
                    className="px-2 py-0.5 rounded-[6px] text-[11px] bg-[#ECE7DE] border border-[#D8D1C4] text-[#544E45] hover:text-[#4E5D78]"
                    title="AI 精炼为 120~200 字要点并标红"
                  >
                    精炼要点
                  </button>
                  <button
                    type="button"
                    disabled={regeneratingId === activeSlide.id}
                    onClick={() => handleRegenerateSingle('preserve')}
                    className="px-2 py-0.5 rounded-[6px] text-[11px] bg-[#ECE7DE] border border-[#D8D1C4] text-[#544E45] hover:text-[#4E5D78]"
                    title="保留原文内容，仅由 AI 标粗与标红"
                  >
                    原文标重点
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <label className="col-span-2 block">
                  <span className="text-[11px] text-[#787166]">顶部板块名称</span>
                  <input
                    type="text"
                    value={activeSlide.section_label}
                    onChange={(e) => updateActiveSlide({ section_label: e.target.value })}
                    className="mt-0.5 w-full px-2.5 py-1 text-[12px] rounded-[6px] bg-[#ECE7DE] border border-[#D8D1C4] text-[#24211D]"
                  />
                </label>
                <label className="block">
                  <span className="text-[11px] text-[#787166]">页码</span>
                  <input
                    type="number"
                    value={activeSlide.page_num}
                    onChange={(e) => updateActiveSlide({ page_num: Number(e.target.value) || 1 })}
                    className="mt-0.5 w-full px-2.5 py-1 text-[12px] rounded-[6px] bg-[#ECE7DE] border border-[#D8D1C4] text-[#24211D] tabular-nums"
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="text-[11px] text-[#787166]">左卡短标题（蓝字）</span>
                  <input
                    type="text"
                    value={activeSlide.card_title}
                    onChange={(e) => updateActiveSlide({ card_title: e.target.value })}
                    className="mt-0.5 w-full px-2.5 py-1 text-[12px] rounded-[6px] bg-[#ECE7DE] border border-[#D8D1C4] text-[#24211D]"
                  />
                </label>
                <label className="block">
                  <span className="text-[11px] text-[#787166]">公司 / 机构</span>
                  <input
                    type="text"
                    value={activeSlide.company}
                    onChange={(e) => updateActiveSlide({ company: e.target.value })}
                    className="mt-0.5 w-full px-2.5 py-1 text-[12px] rounded-[6px] bg-[#ECE7DE] border border-[#D8D1C4] text-[#24211D]"
                  />
                </label>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <label className="col-span-2 block">
                  <span className="text-[11px] text-[#787166]">左卡评价 / 一句话短评</span>
                  <input
                    type="text"
                    value={activeSlide.commentary}
                    onChange={(e) => updateActiveSlide({ commentary: e.target.value })}
                    placeholder="例：一句犀利点评或看点提示"
                    className="mt-0.5 w-full px-2.5 py-1 text-[12px] rounded-[6px] bg-[#ECE7DE] border border-[#D8D1C4] text-[#24211D]"
                  />
                </label>
                <label className="block">
                  <span className="text-[11px] text-[#787166]">日期</span>
                  <input
                    type="date"
                    value={activeSlide.date.slice(0, 10)}
                    onChange={(e) => updateActiveSlide({ date: e.target.value })}
                    className="mt-0.5 w-full px-2 py-1 text-[12px] rounded-[6px] bg-[#ECE7DE] border border-[#D8D1C4] text-[#24211D]"
                  />
                </label>
              </div>

              <label className="block">
                <span className="text-[11px] text-[#787166]">右栏大标题（黑粗）</span>
                <input
                  type="text"
                  value={activeSlide.headline}
                  onChange={(e) => updateActiveSlide({ headline: e.target.value })}
                  className="mt-0.5 w-full px-2.5 py-1 text-[12px] font-medium rounded-[6px] bg-[#ECE7DE] border border-[#D8D1C4] text-[#24211D]"
                />
              </label>

              {/* Body Markup Editor + Formatting Toolbar */}
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="text-[11px] text-[#787166]">右栏正文（≥{profile.min_font_pt}pt）</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => wrapSelection('**')}
                      className="px-1.5 py-0.5 rounded bg-[#ECE7DE] border border-[#D8D1C4] text-[11px] text-[#24211D] hover:bg-[#E2DCD0] flex items-center gap-0.5"
                      title="选中文字后点击加粗 (**文字**)"
                    >
                      <Bold className="w-3 h-3" />
                      <span>加粗</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => wrapSelection('==')}
                      className="px-1.5 py-0.5 rounded bg-[#ECE7DE] border border-[#D8D1C4] text-[11px] text-[#D93025] hover:bg-[#E2DCD0] flex items-center gap-0.5"
                      title="选中文字后点击标红 (==文字==)"
                    >
                      <Highlighter className="w-3 h-3" />
                      <span>标红</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCopyRichBody}
                      className="px-2 py-0.5 rounded bg-[#E4E8EE] border border-[#C4BBA9] text-[11px] text-[#4E5D78] font-medium hover:bg-[#D7DEE7] flex items-center gap-1"
                      title="复制带加粗/标红格式的富文本，可直接粘贴到原飞书幻灯片 Layout_01 文本框"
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
                  className="w-full p-2.5 text-[12px] leading-relaxed rounded-[7px] bg-[#ECE7DE] border border-[#D8D1C4] text-[#24211D] focus:outline-none focus:border-[#4E5D78] resize-y"
                />
              </div>

              {/* Images Manager */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[11px] text-[#787166]">
                    配图（第 1 张放左卡主图，其余放右侧配图区）
                  </span>
                  <button
                    type="button"
                    onClick={() => supplementImgRef.current?.click()}
                    className="px-2 py-0.5 rounded-[6px] text-[11px] bg-[#ECE7DE] border border-[#D8D1C4] text-[#544E45] hover:text-[#24211D] flex items-center gap-1"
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
                  <div className="p-3 rounded-[7px] border border-dashed border-[#C4BBA9] text-center text-[11px] text-[#787166]">
                    当前无配图，可点击右上「补传图片」，或留白占位导出后再贴图
                  </div>
                ) : (
                  <div className="grid grid-cols-4 gap-2">
                    {activeSlide.images.map((u, i) => (
                      <div
                        key={`${u}_${i}`}
                        className="relative group rounded-[6px] overflow-hidden border border-[#D8D1C4] bg-[#ECE7DE] aspect-[4/3]"
                      >
                        <img src={u} alt="" className="w-full h-full object-cover" />
                        {i === 0 && (
                          <span className="absolute left-1 top-1 px-1 py-0.2 rounded bg-[#24211D]/80 text-white text-[9px]">
                            主图
                          </span>
                        )}
                        <div className="absolute inset-x-0 bottom-0 bg-[#24211D]/75 opacity-0 group-hover:opacity-100 flex items-center justify-center gap-1 py-1 crisp-transition">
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

        {/* ══ RIGHT: 16:9 Live WYSIWYG Preview (5 cols) ══ */}
        <section className="lg:col-span-5 min-h-[360px] lg:min-h-0 flex flex-col bg-[#F4F1EA] border border-[#D8D1C4] rounded-[10px] overflow-hidden">
          <div className="px-3 py-2 border-b border-[#D8D1C4] flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold text-[#24211D]">3. 16:9 版式实时预览</span>
            {activeSlide && (
              <span className="text-[11px] text-[#787166] tabular-nums">
                第 {slides.findIndex((s) => s.id === activeSlide.id) + 1} / {slides.length} 页 · 页码 #{activeSlide.page_num}
              </span>
            )}
          </div>

          <div className="flex-1 min-h-0 p-4 flex flex-col items-center justify-center bg-[#E2DCD0] overflow-y-auto">
            {!activeSlide ? (
              <div className="text-[12px] text-[#787166]">选择或生成幻灯片后，此处将实时渲染 16:9 两栏预览</div>
            ) : (
              <div className="w-full max-w-[680px] aspect-[16/9] bg-white rounded-[8px] border border-[#C4BBA9] shadow-sm p-[3.2%] flex flex-col overflow-hidden select-none">
                {/* Slide Top Header */}
                <div className="flex items-center justify-between pb-[1.4%] border-b-[1.5px] border-[#1A1D26] shrink-0">
                  <div
                    className="font-bold tracking-tight truncate"
                    style={{ color: profile.accent_color, fontSize: 'clamp(12px, 1.5vw, 18px)' }}
                  >
                    {activeSlide.section_label || '新闻速览'}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {profile.creator_name && (
                      <span className="text-[#544E45]" style={{ fontSize: 'clamp(9px, 0.9vw, 12px)' }}>
                        {profile.creator_name}
                      </span>
                    )}
                    {avatarUrl && (
                      <img
                        src={avatarUrl}
                        alt=""
                        className="w-5 h-5 rounded-full object-cover border border-[#D8D1C4]"
                      />
                    )}
                  </div>
                </div>

                {/* Slide 2-Column Body */}
                <div className="flex-1 min-h-0 grid grid-cols-12 gap-[3%] pt-[2.6%]">
                  {/* Left 1/3 Shadowed White Card */}
                  <div className="col-span-4 bg-white rounded-[6px] border border-[#E2E6EE] shadow-[2px_3px_8px_rgba(26,29,38,0.10)] p-[4%] flex flex-col justify-between min-h-0 overflow-hidden">
                    <div className="space-y-1.5 min-h-0">
                      <div className="w-full aspect-[4/2.8] rounded-[4px] overflow-hidden bg-[#F4F6FA] border border-[#E6E9F0] flex items-center justify-center">
                        {activeSlide.images[0] ? (
                          <img src={activeSlide.images[0]} alt="" className="w-full h-full object-cover" />
                        ) : (
                          <span className="text-[10px] text-[#9CA3AF]">待补充配图</span>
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
                      style={{ color: profile.ink_color, fontSize: 'clamp(12px, 1.55vw, 19px)' }}
                    >
                      {activeSlide.headline}
                    </div>

                    <div
                      className="flex-1 min-h-0 overflow-hidden space-y-1.5"
                      style={{ color: profile.ink_color, fontSize: 'clamp(9.5px, 1.05vw, 13px)', lineHeight: 1.4 }}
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
                                  color: r.red ? profile.highlight_color : profile.ink_color,
                                }}
                              >
                                {r.text}
                              </span>
                            ))}
                          </p>
                        ))}
                    </div>

                    {/* Supporting images */}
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
            <div className="mt-3 max-w-[680px] w-full text-[11px] text-[#544E45] bg-[#F4F1EA] border border-[#D8D1C4] rounded-[8px] px-3 py-2 flex flex-wrap items-center justify-between gap-2">
              <span>
                导出 `.pptx` 或导入个人飞书后，可直接 <b>Ctrl+C / Ctrl+V</b> 粘贴到协作幻灯片的空白页；若使用原文档母版，点中间「复制富文本」即可保留加粗与标红。
              </span>
            </div>
          </div>
        </section>
      </div>

      {/* Local Profile & Field Mapping Modal */}
      {showProfileModal && (
        <div
          className="fixed inset-0 z-50 bg-[#24211D]/40 flex items-center justify-center p-4"
          onClick={() => setShowProfileModal(false)}
        >
          <div
            className="w-full max-w-xl bg-[#F4F1EA] border border-[#D8D1C4] rounded-[12px] overflow-hidden shadow-lg monet-sheet-enter"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-[#D8D1C4] flex items-center justify-between">
              <span className="text-[14px] font-semibold text-[#24211D]">本地模板设置（仅存本机，不进入 Git）</span>
              <button type="button" onClick={() => setShowProfileModal(false)} className="text-[#787166] hover:text-[#24211D]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-4 max-h-[75vh] overflow-y-auto text-[12px]">
              {/* Creator Identity */}
              <div className="grid grid-cols-3 gap-3 items-center">
                <label className="col-span-2 block">
                  <span className="text-[#544E45]">右上角制作人昵称</span>
                  <input
                    type="text"
                    value={profileDraft.creator_name}
                    onChange={(e) => setProfileDraft({ ...profileDraft, creator_name: e.target.value })}
                    placeholder="填写你的署名（可留空）"
                    className="mt-1 w-full px-2.5 py-1.5 rounded-[7px] bg-[#ECE7DE] border border-[#D8D1C4]"
                  />
                </label>
                <div>
                  <span className="text-[#544E45] block mb-1">圆形头像</span>
                  <div className="flex items-center gap-2">
                    {profileDraft.creator_avatar ? (
                      <img
                        src={`/api/slides/avatar/${profileDraft.creator_avatar}`}
                        alt=""
                        className="w-9 h-9 rounded-full object-cover border border-[#D8D1C4]"
                      />
                    ) : (
                      <div className="w-9 h-9 rounded-full bg-[#E2DCD0] border border-[#D8D1C4]" />
                    )}
                    <button
                      type="button"
                      onClick={() => avatarInputRef.current?.click()}
                      className="px-2.5 py-1 rounded-[6px] bg-[#ECE7DE] border border-[#D8D1C4] hover:bg-[#E2DCD0]"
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
                <span className="text-[#544E45]">常用板块标题预设（逗号分隔）</span>
                <input
                  type="text"
                  value={presetsInput}
                  onChange={(e) => setPresetsInput(e.target.value)}
                  placeholder="新闻速览，重点专题，特别关注"
                  className="mt-1 w-full px-2.5 py-1.5 rounded-[7px] bg-[#ECE7DE] border border-[#D8D1C4]"
                />
              </label>

              {/* Colors & Font */}
              <div className="grid grid-cols-4 gap-2">
                <label className="block">
                  <span className="text-[#544E45] text-[11px]">主题蓝</span>
                  <input
                    type="color"
                    value={profileDraft.accent_color}
                    onChange={(e) => setProfileDraft({ ...profileDraft, accent_color: e.target.value })}
                    className="mt-1 w-full h-8 rounded border border-[#D8D1C4] cursor-pointer"
                  />
                </label>
                <label className="block">
                  <span className="text-[#544E45] text-[11px]">强调红</span>
                  <input
                    type="color"
                    value={profileDraft.highlight_color}
                    onChange={(e) => setProfileDraft({ ...profileDraft, highlight_color: e.target.value })}
                    className="mt-1 w-full h-8 rounded border border-[#D8D1C4] cursor-pointer"
                  />
                </label>
                <label className="block">
                  <span className="text-[#544E45] text-[11px]">页码浅蓝</span>
                  <input
                    type="color"
                    value={profileDraft.page_num_color}
                    onChange={(e) => setProfileDraft({ ...profileDraft, page_num_color: e.target.value })}
                    className="mt-1 w-full h-8 rounded border border-[#D8D1C4] cursor-pointer"
                  />
                </label>
                <label className="block">
                  <span className="text-[#544E45] text-[11px]">最小字号 (pt)</span>
                  <input
                    type="number"
                    min={16}
                    max={28}
                    value={profileDraft.min_font_pt}
                    onChange={(e) => setProfileDraft({ ...profileDraft, min_font_pt: Number(e.target.value) || 20 })}
                    className="mt-1 w-full h-8 px-2 rounded bg-[#ECE7DE] border border-[#D8D1C4] tabular-nums"
                  />
                </label>
              </div>

              {/* Dynamic Field Mapping */}
              {fields.length > 0 && (
                <div className="pt-2 border-t border-[#D8D1C4]">
                  <div className="text-[12px] font-medium text-[#24211D] mb-2">多维表格列名映射（已自动识别，可微调）</div>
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
                        <span className="text-[11px] text-[#787166]">{label}</span>
                        <select
                          value={profileDraft.field_mapping[role] || ''}
                          onChange={(e) =>
                            setProfileDraft({
                              ...profileDraft,
                              field_mapping: { ...profileDraft.field_mapping, [role]: e.target.value },
                            })
                          }
                          className="mt-0.5 w-full px-2 py-1 rounded-[6px] bg-[#ECE7DE] border border-[#D8D1C4]"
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
            </div>
            <div className="px-4 py-3 border-t border-[#D8D1C4] flex justify-end gap-2 bg-[#ECE7DE]">
              <button
                type="button"
                onClick={() => setShowProfileModal(false)}
                className="px-3 py-1.5 rounded-[7px] text-[12px] border border-[#D8D1C4] bg-[#F4F1EA] text-[#544E45]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={savingProfile}
                onClick={handleSaveProfile}
                className="px-4 py-1.5 rounded-[7px] text-[12px] font-medium bg-[#4E5D78] text-white hover:bg-[#3D4B63] disabled:opacity-50"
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
