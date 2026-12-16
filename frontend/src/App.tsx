import React, { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  BookOpen,
  Bookmark,
  CheckCircle2,
  CheckSquare,
  ExternalLink,
  Image as ImageIcon,
  Keyboard,
  Loader2,
  Search,
  Send,
  Sparkles,
  Square,
} from 'lucide-react'
import { api, mediaUrl } from './api'
import { DraftsView } from './components/DraftsView'
import { SlidesWorkshopView } from './components/SlidesWorkshopView'
import { FeishuAuthModal } from './components/FeishuAuthModal'
import { FilterSidebar } from './components/FilterSidebar'
import { LaunchesView } from './components/LaunchesView'
import { BiliAuthModal, CostsModal, SettingsModal } from './components/Modals'
import { NotamMapView } from './components/NotamMapView'
import { RadarMiniPane } from './components/RadarMiniPane'
import { SourcesView } from './components/SourcesView'
import { StoryReaderModal } from './components/StoryReaderModal'
import { StudioPane } from './components/StudioPane'
import { TopBar } from './components/TopBar'
import type {
  ActiveTab,
  BiliAccount,
  Channel,
  DraftItem,
  FacetsData,
  FeishuStatus,
  FilterState,
  LaunchItem,
  LaunchSite,
  LayoutPreset,
  LiveStation,
  NotamItem,
  SourceItem,
  Story,
  UpdateStatus,
} from './types'

const DEFAULT_FILTERS: FilterState = {
  channel: 'all',
  search: '',
  country: '',
  org: '',
  domain: '',
  source: '',
  time_range: 'all',
  has_image: false,
  only_multi_source: false,
  publish_state: 'all',
  bookmarked_only: false,
  sort: 'latest',
  page: 1,
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('workbench')
  const [layoutPreset, setLayoutPreset] = useState<LayoutPreset>('terminal')

  // Draggable split sizes (persisted)
  const [leftWidth, setLeftWidth] = useState<number>(() => Number(localStorage.getItem('asn_lw')) || 224)
  const [rightWidth, setRightWidth] = useState<number>(() => Number(localStorage.getItem('asn_rw')) || 460)
  const [rightTopPct, setRightTopPct] = useState<number>(() => Number(localStorage.getItem('asn_rtp')) || 40)
  const rightColRef = useRef<HTMLDivElement>(null)

  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [bili, setBili] = useState<BiliAccount>({ logged_in: false })
  const [feishu, setFeishu] = useState<FeishuStatus>({
    has_app: false,
    app_id: '',
    table_url: '',
    logged_in: false,
    user_name: '',
    user_open_id: '',
    avatar_url: '',
    redirect_uri: '',
    fields: [],
  })
  const [channels, setChannels] = useState<Channel[]>([])
  const [sources, setSources] = useState<SourceItem[]>([])
  const [facets, setFacets] = useState<FacetsData | null>(null)

  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS)
  const [searchDraft, setSearchDraft] = useState('')
  const [stories, setStories] = useState<Story[]>([])
  const [activeIdx, setActiveIdx] = useState<number>(0)
  const [totalStories, setTotalStories] = useState(0)
  const [totalPages, setTotalPages] = useState(1)
  const [loadingNews, setLoadingNews] = useState(false)
  const [extractingId, setExtractingId] = useState('')
  const [brokenImgs, setBrokenImgs] = useState<Record<string, boolean>>({})
  const [isCompact, setIsCompact] = useState<boolean>(() => window.innerWidth < 1024)
  const [mobilePane, setMobilePane] = useState<'feed' | 'filter' | 'studio'>('feed')

  useEffect(() => {
    const onResize = () => setIsCompact(window.innerWidth < 1024)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const [launches, setLaunches] = useState<LaunchItem[]>([])
  const [notams, setNotams] = useState<NotamItem[]>([])
  const [launchSites, setLaunchSites] = useState<LaunchSite[]>([])
  const [hasChinaFirAuth, setHasChinaFirAuth] = useState(false)
  const [stations, setStations] = useState<LiveStation[]>([])
  const [drafts, setDrafts] = useState<DraftItem[]>([])

  const [checkedIds, setCheckedIds] = useState<string[]>([])

  // Shared Bilibili Studio State
  const [studioStories, setStudioStories] = useState<Story[]>([])
  const [studioNotam, setStudioNotam] = useState<NotamItem | null>(null)
  const [studioDraftId, setStudioDraftId] = useState('')
  const [studioContent, setStudioContent] = useState('')
  const [studioImages, setStudioImages] = useState<string[]>([])
  const [studioCandidates, setStudioCandidates] = useState<string[]>([])

  const [biliModalOpen, setBiliModalOpen] = useState(false)
  const [feishuModalOpen, setFeishuModalOpen] = useState(false)
  const [settingsModalOpen, setSettingsModalOpen] = useState(false)
  const [costsModalOpen, setCostsModalOpen] = useState(false)
  const [readerStory, setReaderStory] = useState<Story | null>(null)
  const [toast, setToast] = useState<{ msg: string; type: 'info' | 'success' | 'error' } | null>(null)

  const showToast = useCallback((msg: string, type: 'info' | 'success' | 'error' = 'info') => {
    setToast({ msg, type })
  }, [])

  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(() => setToast(null), 3800)
    return () => window.clearTimeout(t)
  }, [toast])

  useEffect(() => {
    api.getFeishuStatus().then(setFeishu).catch(() => {})
    const onMsg = (ev: MessageEvent) => {
      if (ev.data?.type === 'feishu_auth_ok') {
        api.getFeishuStatus().then((st) => {
          setFeishu(st)
          showToast(`飞书个人账号已绑定：${st.user_name || '成功'}`, 'success')
        }).catch(() => {})
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [showToast])

  // Mouse drag handlers for multi-pane terminal resizing
  const startDragLeft = (e: React.MouseEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const orig = leftWidth
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(180, Math.min(340, orig + (ev.clientX - startX)))
      setLeftWidth(next)
      localStorage.setItem('asn_lw', String(next))
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const startDragRight = (e: React.MouseEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const orig = rightWidth
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(340, Math.min(720, orig - (ev.clientX - startX)))
      setRightWidth(next)
      localStorage.setItem('asn_rw', String(next))
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const startDragRightSplit = (e: React.MouseEvent) => {
    e.preventDefault()
    const col = rightColRef.current
    if (!col) return
    const rect = col.getBoundingClientRect()
    const onMove = (ev: MouseEvent) => {
      const pct = Math.max(22, Math.min(68, ((ev.clientY - rect.top) / rect.height) * 100))
      const rounded = Math.round(pct)
      setRightTopPct(rounded)
      localStorage.setItem('asn_rtp', String(rounded))
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const loadCoreMeta = useCallback(async () => {
    try {
      const [st, bi, ch, sr, dr] = await Promise.all([
        api.getStatus(),
        api.getBiliStatus(),
        api.getChannels(),
        api.getSources(),
        api.getDrafts(),
      ])
      setStatus(st)
      setBili(bi)
      setChannels(ch.channels)
      setSources(sr.sources)
      setDrafts(dr.drafts)
    } catch {}
  }, [])

  const loadLaunches = useCallback(async () => {
    try {
      const r = await api.getLaunches()
      setLaunches(r.launches)
    } catch {}
  }, [])

  const loadNotams = useCallback(async () => {
    try {
      const r = await api.getNotams()
      setNotams(r.notams)
      setLaunchSites(r.launch_sites)
      setHasChinaFirAuth(!!r.has_china_fir_auth)
    } catch {}
  }, [])

  const loadStations = useCallback(async () => {
    try {
      const r = await api.getStations()
      setStations(r.stations || [])
    } catch {}
  }, [])

  const loadNewsAndFacets = useCallback(
    async (f: FilterState) => {
      setLoadingNews(true)
      try {
        const [newsRes, facRes] = await Promise.all([api.getNews(f, 30), api.getFacets(f.channel)])
        setStories(newsRes.items)
        setTotalStories(newsRes.total)
        setTotalPages(newsRes.total_pages)
        setFacets(facRes)
        setActiveIdx(0)
      } catch (e: any) {
        showToast(e.message || '加载新闻失败', 'error')
      } finally {
        setLoadingNews(false)
      }
    },
    [showToast]
  )

  useEffect(() => {
    loadCoreMeta()
    loadLaunches()
    loadNotams()
    loadStations()
  }, [loadCoreMeta, loadLaunches, loadNotams, loadStations])

  useEffect(() => {
    loadNewsAndFacets(filters)
  }, [filters, loadNewsAndFacets])

  useEffect(() => {
    if (!status?.is_running) return
    const timer = window.setInterval(async () => {
      try {
        const s = await api.getStatus()
        setStatus(s)
        if (!s.is_running) {
          loadNewsAndFacets(filters)
          loadCoreMeta()
          loadLaunches()
          loadNotams()
          showToast(s.last_error ? `更新异常：${s.last_error}` : s.last_update || '同步完成', s.last_error ? 'error' : 'success')
        }
      } catch {}
    }, 2500)
    return () => window.clearInterval(timer)
  }, [status?.is_running, filters, loadNewsAndFacets, loadCoreMeta, loadLaunches, loadNotams, showToast])

  useEffect(() => {
    const t = window.setTimeout(() => {
      setFilters((prev) => (prev.search === searchDraft ? prev : { ...prev, search: searchDraft, page: 1 }))
    }, 260)
    return () => window.clearTimeout(t)
  }, [searchDraft])

  const handleRefresh = useCallback(async () => {
    try {
      await api.triggerUpdate()
      const s = await api.getStatus()
      setStatus({ ...s, is_running: true })
      showToast('已启动多源并发同步', 'info')
    } catch (e: any) {
      if (String(e.message).includes('密钥')) setSettingsModalOpen(true)
      showToast(e.message || '启动同步失败', 'error')
    }
  }, [showToast])

  const handleCancel = async () => {
    const r = await api.cancelUpdate()
    showToast(r.message, 'info')
  }

  const addUniqueImages = (imgs: string[], alsoSelect = false) => {
    const clean = imgs.filter(Boolean)
    if (!clean.length) return
    setStudioCandidates((prev) => {
      const next = [...prev]
      for (const u of clean) if (!next.includes(u)) next.push(u)
      return next
    })
    if (alsoSelect) {
      setStudioImages((prev) => {
        const next = [...prev]
        for (const u of clean) if (!next.includes(u) && next.length < 9) next.push(u)
        return next
      })
    }
  }

  const loadSingleStoryToStudio = useCallback((story: Story, customBody?: string) => {
    setStudioDraftId('')
    setStudioStories([story])
    const imgs = story.images?.length ? story.images : story.cover_image ? [story.cover_image] : []
    setStudioCandidates(imgs)
    setStudioImages(imgs.slice(0, 4))
    const body = customBody || story.short_text || story.summary || ''
    setStudioContent(
      `【${story.title_zh || story.title}】\n\n${body}\n\n来源：${(story.sources || [])
        .map((s) => s.source)
        .slice(0, 3)
        .join(' / ')}\n#航天# #商业航天#`
    )
    setActiveTab('workbench')
    if (layoutPreset === 'focus') setLayoutPreset('terminal')
    if (isCompact) setMobilePane('studio')
  }, [layoutPreset, isCompact])

  const handleBookmark = useCallback(async (storyId: string) => {
    const r = await api.toggleBookmark(storyId)
    setStories((prev) => prev.map((s) => (s.story_id === storyId ? { ...s, is_bookmarked: r.is_bookmarked } : s)))
    setFacets((prev) =>
      prev
        ? { ...prev, bookmarked: Math.max(0, (prev.bookmarked || 0) + (r.is_bookmarked ? 1 : -1)) }
        : prev
    )
    api.getFacets(filters.channel).then(setFacets).catch(() => {})
  }, [filters.channel])

  const runViewTransition = useCallback((fn: () => void) => {
    const doc = document as Document & { startViewTransition?: (cb: () => void) => void }
    if (doc.startViewTransition && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      doc.startViewTransition(() => flushSync(fn))
    } else {
      fn()
    }
  }, [])

  const switchTab = useCallback(
    (tab: ActiveTab) => {
      if (tab === activeTab) return
      runViewTransition(() => setActiveTab(tab))
    },
    [activeTab, runViewTransition],
  )

  const switchLayout = useCallback(
    (preset: LayoutPreset) => {
      if (preset === layoutPreset) return
      runViewTransition(() => setLayoutPreset(preset))
    },
    [layoutPreset, runViewTransition],
  )

  // Keyboard shortcuts (J/K navigate, E load to studio, S bookmark, R refresh, 1/2/3 layout)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (e.metaKey || e.ctrlKey || e.altKey) return

      if (e.key === '1') { runViewTransition(() => { setActiveTab('workbench'); setLayoutPreset('terminal') }) }
      else if (e.key === '2') { runViewTransition(() => { setActiveTab('workbench'); setLayoutPreset('focus') }) }
      else if (e.key === '3') { runViewTransition(() => { setActiveTab('workbench'); setLayoutPreset('compose') }) }
      else if (e.key.toLowerCase() === 'r') { handleRefresh() }
      else if (activeTab === 'workbench' && stories.length > 0) {
        if (e.key.toLowerCase() === 'j') {
          setActiveIdx((i) => Math.min(stories.length - 1, i + 1))
        } else if (e.key.toLowerCase() === 'k') {
          setActiveIdx((i) => Math.max(0, i - 1))
        } else if (e.key.toLowerCase() === 'e') {
          const cur = stories[activeIdx]
          if (cur) loadSingleStoryToStudio(cur)
        } else if (e.key.toLowerCase() === 's') {
          const cur = stories[activeIdx]
          if (cur) handleBookmark(cur.story_id)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeTab, stories, activeIdx, handleRefresh, loadSingleStoryToStudio, handleBookmark])

  const loadBatchStoriesToStudio = () => {
    const picked = stories.filter((s) => checkedIds.includes(s.story_id))
    if (!picked.length) return
    setStudioDraftId('')
    setStudioStories(picked)
    const imgs: string[] = []
    picked.forEach((s) => {
      const list = s.images?.length ? s.images : s.cover_image ? [s.cover_image] : []
      list.slice(0, 2).forEach((u) => { if (!imgs.includes(u)) imgs.push(u) })
    })
    setStudioCandidates(imgs)
    setStudioImages(imgs.slice(0, 9))
    setCheckedIds([])
    if (layoutPreset === 'focus') setLayoutPreset('compose')
    showToast(`已载入 ${picked.length} 条新闻，点击「AI 改写」生成今日航天日报`, 'success')
  }

  const handleLoadLaunchToStudio = (ln: LaunchItem) => {
    setStudioDraftId('')
    setStudioStories([])
    const imgs = ln.image_url ? [ln.image_url] : []
    setStudioCandidates(imgs)
    setStudioImages(imgs)
    const timeStr = ln.net ? new Date(ln.net).toLocaleString('zh-CN') : '待定'
    setStudioContent(
      `【发射预告】${ln.name}\n\n发射商：${ln.provider}\n预计时间：${timeStr}\n发射场：${ln.pad_name}（${ln.location_name}）\n目标轨道：${ln.orbit || '待公布'}\n\n${ln.mission_desc || ''}\n\n#火箭发射# #航天# #商业航天#`
    )
    setActiveTab('workbench')
    if (layoutPreset === 'focus') setLayoutPreset('terminal')
  }

  const handleSnapshotToStudio = (imgUrl: string, notam: NotamItem | null) => {
    if (notam) setStudioNotam(notam)
    addUniqueImages([imgUrl], true)
    if (!studioContent.trim() && notam) {
      setStudioContent(
        `【航警速报】${notam.title}\n\n邻近发射场：${notam.nearest_site || '见落区图'}\n有效窗口：${notam.valid_from || '见附图'} ${notam.valid_to ? `~ ${notam.valid_to}` : ''}\n\n已附实时航警落区图，一起追踪本次发射！\n#航警# #火箭发射# #航天#`
      )
    }
    setActiveTab('workbench')
    if (layoutPreset === 'focus') setLayoutPreset('terminal')
  }

  const handleLoadDraft = (d: DraftItem) => {
    setStudioDraftId(d.id)
    setStudioContent(d.content)
    setStudioImages(d.images || [])
    setStudioCandidates(d.images || [])
    setActiveTab('workbench')
    if (layoutPreset === 'focus') setLayoutPreset('compose')
  }

  const handleExtractCardImages = async (story: Story) => {
    setExtractingId(story.story_id)
    try {
      const r = await api.extractStoryImages(story.story_id)
      if (r.images.length) {
        setStories((prev) =>
          prev.map((s) => (s.story_id === story.story_id ? { ...s, cover_image: r.images[0], images: r.images } : s))
        )
        showToast(`抓取到 ${r.images.length} 张配图`, 'success')
      } else {
        showToast('原文未找到可用配图', 'info')
      }
    } catch (e: any) {
      showToast(e.message || '抓取失败', 'error')
    } finally {
      setExtractingId('')
    }
  }

  const toggleCheck = (id: string) => {
    setCheckedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const showLeftPane = !isCompact && layoutPreset !== 'compose'
  const showRightPane = !isCompact && layoutPreset !== 'focus'
  const showRightRadar = layoutPreset === 'terminal'
  const activeNotamCount = notams.filter((n) => !n.is_expired).length

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[#F3F2F7]">
      <TopBar
        activeTab={activeTab}
        layoutPreset={layoutPreset}
        onTabChange={switchTab}
        onLayoutChange={switchLayout}
        status={status}
        bili={bili}
        feishu={feishu}
        onRefresh={handleRefresh}
        onCancel={handleCancel}
        onOpenBiliModal={() => setBiliModalOpen(true)}
        onOpenFeishuModal={() => setFeishuModalOpen(true)}
        onOpenSettings={() => setSettingsModalOpen(true)}
        onOpenCosts={() => setCostsModalOpen(true)}
        draftCount={drafts.filter((d) => d.status === 'draft').length}
        notamCount={activeNotamCount}
      />

      {/* Compact Viewport Switcher (<1024px) */}
      {activeTab === 'workbench' && isCompact && (
        <div className="px-2.5 py-1.5 bg-[#F6F5FA] border-b border-[#E0DDEA] flex items-center gap-1 shrink-0">
          {(
            [
              ['feed', `情报流 (${totalStories})`],
              ['filter', '筛选'],
              ['studio', `雷达与创作 (${studioStories.length})`],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => setMobilePane(k)}
              className={`flex-1 py-1 rounded-[7px] text-[13px] font-medium crisp-transition ${
                mobilePane === k ? 'bg-[#5B5EA6] text-white' : 'bg-[#FCFBFE] border border-[#E0DDEA] text-[#4E4C63]'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      )}

      {/* Multi-Pane Draggable Terminal Workbench */}
      {activeTab === 'workbench' && (
        <div className="flex-1 flex overflow-hidden p-2 gap-0 min-h-0">
          {/* Pane 1: Left Filter Rail */}
          {(showLeftPane || (isCompact && mobilePane === 'filter')) && (
            <>
              <FilterSidebar
                width={leftWidth}
                fullWidth={isCompact}
                channels={channels}
                facets={facets}
                filters={filters}
                onChange={(patch) => {
                  setFilters((prev) => ({ ...prev, ...patch }))
                  if (isCompact) setMobilePane('feed')
                }}
                onReset={() => {
                  setSearchDraft('')
                  setFilters(DEFAULT_FILTERS)
                }}
              />
              {!isCompact && <div className="pane-resizer-x" onMouseDown={startDragLeft} title="拖动调整筛选栏宽度" />}
            </>
          )}

          {/* Pane 2: Center High-Density News Terminal */}
          {(!isCompact || mobilePane === 'feed') && (
          <main className="flex-1 min-w-0 lg:min-w-[320px] monet-pane flex flex-col overflow-hidden">
            {/* Search & Sort Toolbar */}
            <div className="px-3 py-1.5 border-b border-[#E0DDEA] bg-[#F6F5FA] flex items-center justify-between gap-2 shrink-0">
              <div className="relative flex-1 max-w-md">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[#73708A]" />
                <input
                  type="search"
                  value={searchDraft}
                  onChange={(e) => setSearchDraft(e.target.value)}
                  placeholder="搜索标题、摘要、SpaceX、长征、机构..."
                  className="w-full pl-8 pr-2.5 py-1 rounded-[7px] text-[13px] monet-input"
                />
              </div>

              <div className="flex items-center gap-2 text-[13px]">
                <span className="hidden xl:inline-flex items-center gap-1 text-[#73708A]" title="J/K 切条 · E 入稿 · S 收藏 · 1/2/3 布局">
                  <Keyboard className="w-3.5 h-3.5" /> J/K · E · S
                </span>
                <span className="tabular-nums text-[#4E4C63] font-medium">{totalStories} 条</span>
                <div className="flex bg-[#ECEAF4] p-0.5 rounded-[7px]">
                  <button
                    type="button"
                    onClick={() => setFilters((f) => ({ ...f, sort: 'latest', page: 1 }))}
                    className={`px-2 py-0.5 rounded-[5px] ${
                      filters.sort === 'latest' ? 'bg-[#FCFBFE] text-[#5B5EA6] font-semibold shadow-sm' : 'text-[#4E4C63]'
                    }`}
                  >
                    最新
                  </button>
                  <button
                    type="button"
                    onClick={() => setFilters((f) => ({ ...f, sort: 'sources', page: 1 }))}
                    className={`px-2 py-0.5 rounded-[5px] ${
                      filters.sort === 'sources' ? 'bg-[#FCFBFE] text-[#B5723D] font-semibold shadow-sm' : 'text-[#4E4C63]'
                    }`}
                  >
                    多源热
                  </button>
                </div>
              </div>
            </div>

            {/* Batch Multi-Select Bar */}
            {checkedIds.length > 0 && (
              <div className="px-3 py-1.5 bg-[#EEEFFA] border-b border-[#CBC6DC] flex items-center justify-between text-[13px] shrink-0">
                <span className="font-medium text-[#1E1D2B]">
                  已勾选 <span className="tabular-nums text-[#5B5EA6] font-semibold">{checkedIds.length}</span> 条新闻
                </span>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => setCheckedIds([])} className="text-[#4E4C63] hover:underline">
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={loadBatchStoriesToStudio}
                    className="px-2.5 py-1 rounded-[6px] bg-[#5B5EA6] text-white font-medium flex items-center gap-1"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    合并生成航天日报
                  </button>
                </div>
              </div>
            )}

            {/* High-Density News Rows */}
            <div className="flex-1 overflow-y-auto divide-y divide-[#E0DDEA]">
              {loadingNews && stories.length === 0 ? (
                <div className="py-20 text-center text-[13px] text-[#73708A]">
                  <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2 text-[#5B5EA6]" />
                  加载情报流...
                </div>
              ) : stories.length === 0 ? (
                <div className="py-20 text-center text-[13px] text-[#73708A] space-y-2">
                  <div>当前筛选条件下暂无新闻</div>
                  <button type="button" onClick={() => { setSearchDraft(''); setFilters(DEFAULT_FILTERS) }} className="text-[#5B5EA6] font-medium hover:underline">
                    重置筛选
                  </button>
                </div>
              ) : (
                stories.map((s, idx) => {
                  const isChecked = checkedIds.includes(s.story_id)
                  const isActiveRow = idx === activeIdx
                  const inStudio = studioStories.some((x) => x.story_id === s.story_id)
                  const imgCount = s.images?.length || (s.cover_image ? 1 : 0)
                  const primaryUrl = s.sources?.[0]?.url || '#'
                  const primarySrc = (s.sources || []).map((x) => x.source).slice(0, 2).join(' · ')
                  const inlineTags = [
                    ...(s.tags?.countries || []).slice(0, 1),
                    ...(s.tags?.organizations || []).slice(0, 2),
                    ...(s.tags?.domains || []).slice(0, 1),
                  ]

                  return (
                    <article
                      key={s.story_id}
                      onClick={() => setActiveIdx(idx)}
                      className={`px-3.5 py-2.5 flex gap-3 items-start crisp-transition cursor-pointer border-l-[3px] ${
                        inStudio
                          ? 'bg-[#EEEFFA]/75 border-l-[#5B5EA6]'
                          : isActiveRow
                          ? 'bg-[#F6F5FA] border-l-[#5B5EA6]/60'
                          : 'border-l-transparent hover:bg-[#F6F5FA]/70'
                      }`}
                    >
                      {/* Check + Compact 3:2 Thumbnail */}
                      <div className="flex items-start gap-2 shrink-0 pt-0.5">
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); toggleCheck(s.story_id) }}
                          className="mt-0.5 text-[#73708A] hover:text-[#5B5EA6]"
                          aria-label="勾选"
                        >
                          {isChecked ? <CheckSquare className="w-4 h-4 text-[#5B5EA6]" /> : <Square className="w-4 h-4" />}
                        </button>

                        {s.cover_image && !brokenImgs[s.cover_image] ? (
                          <div
                            onClick={(e) => { e.stopPropagation(); setActiveIdx(idx); setReaderStory(s) }}
                            title="点击打开汇总全文与 400 字短文"
                            className="relative w-24 sm:w-28 aspect-[3/2] rounded-[7px] overflow-hidden bg-[#ECEAF4] shrink-0 cursor-pointer"
                          >
                            <img
                              src={mediaUrl(s.cover_image)}
                              alt=""
                              loading="lazy"
                              onError={() => setBrokenImgs((prev) => ({ ...prev, [s.cover_image]: true }))}
                              className="w-full h-full object-cover"
                            />
                            {imgCount > 1 && (
                              <span className="absolute bottom-1 right-1 px-1 py-0.5 rounded bg-[#1E1D2B]/75 text-white text-[12px] tabular-nums leading-none">
                                {imgCount}
                              </span>
                            )}
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); handleExtractCardImages(s) }}
                            disabled={extractingId === s.story_id}
                            className="w-28 aspect-[3/2] rounded-[7px] border border-dashed border-[#CBC6DC] bg-[#F6F5FA] hover:border-[#5B5EA6] flex flex-col items-center justify-center gap-0.5 text-[12px] text-[#73708A] hover:text-[#5B5EA6] shrink-0"
                          >
                            {extractingId === s.story_id ? <Loader2 className="w-3.5 h-3.5 animate-spin text-[#5B5EA6]" /> : <ImageIcon className="w-3.5 h-3.5" />}
                            <span>{extractingId === s.story_id ? '抓图' : '抓原文图'}</span>
                          </button>
                        )}
                      </div>

                      {/* Text Column */}
                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-start justify-between gap-2">
                          <a
                            href={primaryUrl}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="text-[15px] font-semibold leading-snug text-[#1E1D2B] hover:text-[#5B5EA6] inline-flex items-baseline gap-1 min-w-0"
                          >
                            <span>{s.title_zh || s.title}</span>
                            <ExternalLink className="w-3 h-3 text-[#73708A] shrink-0" />
                          </a>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); handleBookmark(s.story_id) }}
                              className={`p-1 rounded-[6px] ${s.is_bookmarked ? 'text-[#B5723D] bg-[#F9F0E6]' : 'text-[#73708A] hover:bg-[#ECEAF4]'}`}
                              title="收藏 (S)"
                            >
                              <Bookmark className={`w-3.5 h-3.5 ${s.is_bookmarked ? 'fill-current' : ''}`} />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); setActiveIdx(idx); setReaderStory(s) }}
                              className="px-2 py-0.5 rounded-[6px] text-[13px] font-medium bg-[#F6F5FA] border border-[#E0DDEA] text-[#4E4C63] hover:border-[#5B5EA6] hover:text-[#5B5EA6] flex items-center gap-1 crisp-transition"
                              title="查看汇总长文本与 400 字短文本"
                            >
                              <BookOpen className="w-3 h-3" />
                              汇总
                            </button>
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); loadSingleStoryToStudio(s) }}
                              className="px-2 py-0.5 rounded-[6px] text-[13px] font-medium bg-[#EEEFFA] text-[#5B5EA6] hover:bg-[#5B5EA6] hover:text-white flex items-center gap-1 crisp-transition"
                              title="载入创作台 (E)"
                            >
                              <Send className="w-3 h-3" />
                              入稿
                            </button>
                          </div>
                        </div>

                        <p
                          onClick={(e) => { e.stopPropagation(); setActiveIdx(idx); setReaderStory(s) }}
                          title="点击阅读汇总长文本与约 400 字缩略短文本"
                          className="text-[13px] leading-relaxed text-[#4E4C63] hover:text-[#1E1D2B] line-clamp-2 max-w-[65ch] cursor-pointer"
                        >
                          {s.summary}
                        </p>

                        <div className="flex items-center gap-x-2 gap-y-0.5 flex-wrap text-[13px] text-[#73708A]">
                          <span className="tabular-nums">{s.published_at?.slice(5, 16)}</span>
                          {primarySrc && <span>· {primarySrc}</span>}
                          {s.source_count > 1 && <span className="tabular-nums font-medium text-[#B5723D]">· {s.source_count}源</span>}
                          {s.is_published && (
                            <span className="inline-flex items-center gap-0.5 font-medium text-[#3D7A68]">
                              · <CheckCircle2 className="w-3.5 h-3.5" /> 已发B站
                            </span>
                          )}
                          {inlineTags.length > 0 && (
                            <span className="inline-flex items-center gap-1.5">
                              ·
                              {inlineTags.map((t) => (
                                <button
                                  key={t}
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); setSearchDraft(t) }}
                                  className="hover:text-[#5B5EA6] hover:underline"
                                >
                                  #{t}
                                </button>
                              ))}
                            </span>
                          )}
                        </div>
                      </div>
                    </article>
                  )
                })
              )}
            </div>

            {totalPages > 1 && (
              <div className="px-3 py-1.5 border-t border-[#E0DDEA] bg-[#F6F5FA] flex items-center justify-center gap-3 text-[13px] shrink-0">
                <button type="button" disabled={filters.page <= 1} onClick={() => setFilters((f) => ({ ...f, page: f.page - 1 }))} className="px-2.5 py-0.5 rounded-[6px] bg-[#FCFBFE] border border-[#CBC6DC] disabled:opacity-40">
                  上一页
                </button>
                <span className="tabular-nums text-[#4E4C63]">{filters.page} / {totalPages}</span>
                <button type="button" disabled={filters.page >= totalPages} onClick={() => setFilters((f) => ({ ...f, page: f.page + 1 }))} className="px-2.5 py-0.5 rounded-[6px] bg-[#FCFBFE] border border-[#CBC6DC] disabled:opacity-40">
                  下一页
                </button>
              </div>
            )}
          </main>
          )}

          {/* Pane 3 & 4: Right Dockable Split Column (Top: Live Radar/Launches, Bottom: Bilibili Studio) */}
          {(showRightPane || (isCompact && mobilePane === 'studio')) && (
            <>
              {!isCompact && <div className="pane-resizer-x" onMouseDown={startDragRight} title="拖动调整右侧终端宽度" />}
              <div
                ref={rightColRef}
                style={isCompact ? undefined : { width: layoutPreset === 'compose' ? Math.max(rightWidth, 520) : rightWidth }}
                className={`${isCompact ? 'flex-1 w-full' : 'shrink-0'} h-full flex flex-col min-h-0`}
              >
                {showRightRadar && (
                  <>
                    <div style={{ height: `${rightTopPct}%` }} className="min-h-[160px] shrink-0">
                      <RadarMiniPane
                        notams={notams}
                        launchSites={launchSites}
                        launches={launches}
                        stations={stations}
                        onReloadNotams={loadNotams}
                        onOpenFullMap={() => setActiveTab('notams')}
                        onSnapshotToStudio={handleSnapshotToStudio}
                        onLoadLaunchToStudio={handleLoadLaunchToStudio}
                        onToast={showToast}
                      />
                    </div>
                    <div className="pane-resizer-y" onMouseDown={startDragRightSplit} title="拖动调整雷达与创作台高度比例" />
                  </>
                )}

                <div className="flex-1 min-h-[220px]">
                  <StudioPane
                    stories={studioStories}
                    notamContext={studioNotam}
                    draftId={studioDraftId}
                    content={studioContent}
                    selectedImages={studioImages}
                    candidateImages={studioCandidates}
                    bili={bili}
                    feishu={feishu}
                    onContentChange={setStudioContent}
                    onSelectedImagesChange={setStudioImages}
                    onAddCandidateImages={(imgs) => addUniqueImages(imgs, false)}
                    onRemoveStory={(sid) => setStudioStories((prev) => prev.filter((s) => s.story_id !== sid))}
                    onClearNotam={() => setStudioNotam(null)}
                    onClearAll={() => {
                      setStudioDraftId('')
                      setStudioStories([])
                      setStudioNotam(null)
                      setStudioContent('')
                      setStudioImages([])
                      setStudioCandidates([])
                    }}
                    onOpenBiliModal={() => setBiliModalOpen(true)}
                    onOpenFeishuModal={() => setFeishuModalOpen(true)}
                    onGoToNotamMap={() => setActiveTab('notams')}
                    onPublished={() => {
                      loadNewsAndFacets(filters)
                      loadCoreMeta()
                    }}
                    onDraftSaved={(id) => {
                      setStudioDraftId(id)
                      loadCoreMeta()
                    }}
                    onStoryUpdated={(updated) => {
                      setStories((prev) => prev.map((x) => (x.story_id === updated.story_id ? updated : x)))
                      setStudioStories((prev) => prev.map((x) => (x.story_id === updated.story_id ? updated : x)))
                    }}
                    onToast={showToast}
                  />
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {activeTab === 'launches' && (
        <LaunchesView launches={launches} onReload={loadLaunches} onLoadLaunchToStudio={handleLoadLaunchToStudio} onToast={showToast} />
      )}

      {activeTab === 'notams' && (
        <NotamMapView
          notams={notams}
          launchSites={launchSites}
          launches={launches}
          stations={stations}
          hasChinaFirAuth={hasChinaFirAuth}
          onReload={loadNotams}
          onOpenSettings={() => setSettingsModalOpen(true)}
          onSnapshotToStudio={handleSnapshotToStudio}
          onToast={showToast}
        />
      )}

      {activeTab === 'sources' && (
        <SourcesView channels={channels} sources={sources} onReload={loadCoreMeta} onToast={showToast} />
      )}

      {activeTab === 'drafts' && (
        <DraftsView drafts={drafts} onReload={loadCoreMeta} onLoadDraft={handleLoadDraft} onToast={showToast} />
      )}

      {activeTab === 'slides' && (
        <SlidesWorkshopView
          feishu={feishu}
          onOpenFeishuModal={() => setFeishuModalOpen(true)}
          onToast={showToast}
        />
      )}

      <BiliAuthModal open={biliModalOpen} account={bili} onClose={() => setBiliModalOpen(false)} onUpdated={setBili} onToast={showToast} />
      <FeishuAuthModal
        open={feishuModalOpen}
        status={feishu}
        onClose={() => setFeishuModalOpen(false)}
        onUpdated={setFeishu}
        onToast={showToast}
      />
      <SettingsModal open={settingsModalOpen} onClose={() => setSettingsModalOpen(false)} onSaved={() => { loadCoreMeta(); loadNotams() }} onToast={showToast} />
      <CostsModal open={costsModalOpen} onClose={() => setCostsModalOpen(false)} />
      <StoryReaderModal
        story={readerStory}
        onClose={() => setReaderStory(null)}
        onStoryUpdated={(updated) => {
          setStories((prev) => prev.map((x) => (x.story_id === updated.story_id ? updated : x)))
          setReaderStory((cur) => (cur && cur.story_id === updated.story_id ? updated : cur))
        }}
        onSendToStudio={(st, text) => loadSingleStoryToStudio(st, text)}
        onToast={showToast}
      />

      {toast && (
        <div
          role="status"
          className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-[9px] bg-[#FCFBFE] border shadow-lg text-[13px] font-medium monet-toast-enter ${
            toast.type === 'error'
              ? 'border-[#E7C2C9] text-[#B84E65]'
              : toast.type === 'success'
              ? 'border-[#C4DDD2] text-[#3D7A68]'
              : 'border-[#CBC6DC] text-[#1E1D2B]'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  )
}
