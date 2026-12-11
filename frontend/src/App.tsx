import React, { useCallback, useEffect, useState } from 'react'
import {
  Bookmark,
  CheckCircle2,
  CheckSquare,
  ExternalLink,
  Image as ImageIcon,
  Layers,
  Loader2,
  Search,
  Send,
  Sparkles,
  Square,
} from 'lucide-react'
import { api, mediaUrl } from './api'
import { DraftsView } from './components/DraftsView'
import { FilterSidebar } from './components/FilterSidebar'
import { LaunchesView } from './components/LaunchesView'
import { BiliAuthModal, CostsModal, SettingsModal } from './components/Modals'
import { NotamMapView } from './components/NotamMapView'
import { SourcesView } from './components/SourcesView'
import { StudioPane } from './components/StudioPane'
import { TopBar } from './components/TopBar'
import type {
  ActiveTab,
  BiliAccount,
  Channel,
  DraftItem,
  FacetsData,
  FilterState,
  LaunchItem,
  LaunchSite,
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
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark'
  )

  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [bili, setBili] = useState<BiliAccount>({ logged_in: false })
  const [channels, setChannels] = useState<Channel[]>([])
  const [sources, setSources] = useState<SourceItem[]>([])
  const [facets, setFacets] = useState<FacetsData | null>(null)

  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS)
  const [searchDraft, setSearchDraft] = useState('')
  const [stories, setStories] = useState<Story[]>([])
  const [totalStories, setTotalStories] = useState(0)
  const [totalPages, setTotalPages] = useState(1)
  const [loadingNews, setLoadingNews] = useState(false)
  const [extractingId, setExtractingId] = useState<string>('')

  const [launches, setLaunches] = useState<LaunchItem[]>([])
  const [notams, setNotams] = useState<NotamItem[]>([])
  const [launchSites, setLaunchSites] = useState<LaunchSite[]>([])
  const [drafts, setDrafts] = useState<DraftItem[]>([])

  // Batch multi-select for Daily Digest
  const [checkedIds, setCheckedIds] = useState<string[]>([])

  // Shared Bilibili Composer Studio state
  const [studioStories, setStudioStories] = useState<Story[]>([])
  const [studioNotam, setStudioNotam] = useState<NotamItem | null>(null)
  const [studioDraftId, setStudioDraftId] = useState('')
  const [studioContent, setStudioContent] = useState('')
  const [studioImages, setStudioImages] = useState<string[]>([])
  const [studioCandidates, setStudioCandidates] = useState<string[]>([])

  // Modals & Toast
  const [biliModalOpen, setBiliModalOpen] = useState(false)
  const [settingsModalOpen, setSettingsModalOpen] = useState(false)
  const [costsModalOpen, setCostsModalOpen] = useState(false)
  const [toast, setToast] = useState<{ msg: string; type: 'info' | 'success' | 'error' } | null>(null)

  const showToast = useCallback((msg: string, type: 'info' | 'success' | 'error' = 'info') => {
    setToast({ msg, type })
  }, [])

  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(() => setToast(null), 4200)
    return () => window.clearTimeout(t)
  }, [toast])

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark'
    setTheme(next)
    document.documentElement.setAttribute('data-theme', next)
    const meta = document.querySelector('meta[name="color-scheme"]')
    if (meta) meta.setAttribute('content', next)
    try {
      localStorage.setItem('asn_theme', next)
    } catch {}
    api.saveSettings({ theme: next }).catch(() => {})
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
    } catch {}
  }, [])

  const loadNewsAndFacets = useCallback(async (f: FilterState) => {
    setLoadingNews(true)
    try {
      const [newsRes, facRes] = await Promise.all([api.getNews(f, 24), api.getFacets(f.channel)])
      setStories(newsRes.items)
      setTotalStories(newsRes.total)
      setTotalPages(newsRes.total_pages)
      setFacets(facRes)
    } catch (e: any) {
      showToast(e.message || '加载新闻失败', 'error')
    } finally {
      setLoadingNews(false)
    }
  }, [showToast])

  useEffect(() => {
    loadCoreMeta()
    loadLaunches()
    loadNotams()
  }, [loadCoreMeta, loadLaunches, loadNotams])

  useEffect(() => {
    loadNewsAndFacets(filters)
  }, [filters, loadNewsAndFacets])

  // Poll status while running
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
          showToast(s.last_error ? `更新异常: ${s.last_error}` : s.last_update || '同步完成', s.last_error ? 'error' : 'success')
        }
      } catch {}
    }, 2500)
    return () => window.clearInterval(timer)
  }, [status?.is_running, filters, loadNewsAndFacets, loadCoreMeta, loadLaunches, loadNotams, showToast])

  // Debounce search input
  useEffect(() => {
    const t = window.setTimeout(() => {
      setFilters((prev) => (prev.search === searchDraft ? prev : { ...prev, search: searchDraft, page: 1 }))
    }, 300)
    return () => window.clearTimeout(t)
  }, [searchDraft])

  const handleRefresh = async () => {
    try {
      await api.triggerUpdate()
      const s = await api.getStatus()
      setStatus({ ...s, is_running: true })
      showToast('已启动多源并发同步（资讯 + 发射日程 + NGA 航警）', 'info')
    } catch (e: any) {
      if (String(e.message).includes('密钥')) {
        setSettingsModalOpen(true)
      }
      showToast(e.message || '启动同步失败', 'error')
    }
  }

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
        for (const u of clean) {
          if (!next.includes(u) && next.length < 9) next.push(u)
        }
        return next
      })
    }
  }

  const loadSingleStoryToStudio = (story: Story) => {
    setStudioDraftId('')
    setStudioStories([story])
    const imgs = story.images?.length ? story.images : story.cover_image ? [story.cover_image] : []
    setStudioCandidates(imgs)
    setStudioImages(imgs.slice(0, 4))
    setStudioContent(
      `【${story.title_zh || story.title}】\n\n${story.summary || ''}\n\n来源：${(story.sources || [])
        .map((s) => s.source)
        .slice(0, 3)
        .join(' / ')}\n#航天# #商业航天#`
    )
    setActiveTab('workbench')
  }

  const loadBatchStoriesToStudio = () => {
    const picked = stories.filter((s) => checkedIds.includes(s.story_id))
    if (!picked.length) return
    setStudioDraftId('')
    setStudioStories(picked)
    const imgs: string[] = []
    picked.forEach((s) => {
      const list = s.images?.length ? s.images : s.cover_image ? [s.cover_image] : []
      list.slice(0, 2).forEach((u) => {
        if (!imgs.includes(u)) imgs.push(u)
      })
    })
    setStudioCandidates(imgs)
    setStudioImages(imgs.slice(0, 9))
    setCheckedIds([])
    showToast(`已载入 ${picked.length} 条新闻，点击右侧「AI 改写」即可生成航天日报`, 'success')
  }

  const handleLoadLaunchToStudio = (ln: LaunchItem) => {
    setStudioDraftId('')
    setStudioStories([])
    const imgs = ln.image_url ? [ln.image_url] : []
    setStudioCandidates(imgs)
    setStudioImages(imgs)
    const timeStr = ln.net ? new Date(ln.net).toLocaleString('zh-CN') : '待定'
    setStudioContent(
      `【发射预告】${ln.name}\n\n🚀 发射商：${ln.provider}\n🕒 预计时间：${timeStr}\n📍 发射场：${ln.pad_name}（${ln.location_name}）\n🛰️ 目标轨道：${ln.orbit || '待公布'}\n\n${ln.mission_desc || ''}\n\n#火箭发射# #航天# #商业航天#`
    )
    setActiveTab('workbench')
    showToast('已载入发射任务到 B站创作台，可继续用 AI 润色后发布', 'success')
  }

  const handleSnapshotToStudio = (imgUrl: string, notam: NotamItem | null) => {
    if (notam) setStudioNotam(notam)
    addUniqueImages([imgUrl], true)
    if (!studioContent.trim() && notam) {
      setStudioContent(
        `【航警速报】${notam.title}\n\n📍 邻近发射场：${notam.nearest_site || '详见落区图'}\n🕒 有效窗口：${notam.valid_from || '见附图'} ${notam.valid_to ? `~ ${notam.valid_to}` : ''}\n\n已附上实时解析的落区禁航地图，欢迎评论区一起追踪本次任务！\n#航警# #火箭发射# #航天#`
      )
    }
    setActiveTab('workbench')
  }

  const handleLoadDraft = (d: DraftItem) => {
    setStudioDraftId(d.id)
    setStudioContent(d.content)
    setStudioImages(d.images || [])
    setStudioCandidates(d.images || [])
    setActiveTab('workbench')
  }

  const handleBookmark = async (storyId: string) => {
    const r = await api.toggleBookmark(storyId)
    setStories((prev) => prev.map((s) => (s.story_id === storyId ? { ...s, is_bookmarked: r.is_bookmarked } : s)))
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
        showToast('原文未找到可用高清配图', 'info')
      }
    } catch (e: any) {
      showToast(e.message || '抓取图片失败', 'error')
    } finally {
      setExtractingId('')
    }
  }

  const toggleCheck = (id: string) => {
    setCheckedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden">
      <TopBar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        status={status}
        bili={bili}
        theme={theme}
        onToggleTheme={toggleTheme}
        onRefresh={handleRefresh}
        onCancel={handleCancel}
        onOpenBiliModal={() => setBiliModalOpen(true)}
        onOpenSettings={() => setSettingsModalOpen(true)}
        onOpenCosts={() => setCostsModalOpen(true)}
        draftCount={drafts.filter((d) => d.status === 'draft').length}
        notamCount={notams.length}
      />

      {/* Main Workspace Area */}
      {activeTab === 'workbench' && (
        <div className="flex-1 flex overflow-hidden">
          <FilterSidebar
            channels={channels}
            facets={facets}
            filters={filters}
            onChange={(patch) => setFilters((prev) => ({ ...prev, ...patch }))}
            onReset={() => {
              setSearchDraft('')
              setFilters(DEFAULT_FILTERS)
            }}
          />

          {/* Center Stream */}
          <main className="flex-1 flex flex-col overflow-hidden mc-grid-bg">
            {/* Search & Sort Toolbar */}
            <div
              className="px-4 py-2.5 border-b flex items-center justify-between gap-3 shrink-0"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={searchDraft}
                  onChange={(e) => setSearchDraft(e.target.value)}
                  placeholder="搜索标题、摘要、SpaceX、长征、机构或来源..."
                  className="w-full pl-9 pr-3 py-1.5 rounded-lg border text-xs bg-transparent outline-none focus:border-sky-400"
                  style={{ borderColor: 'var(--border-subtle)' }}
                />
              </div>

              <div className="flex items-center gap-2 text-xs">
                <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  共 {totalStories} 条
                </span>
                <div className="flex rounded-lg border p-0.5" style={{ borderColor: 'var(--border-subtle)' }}>
                  <button
                    type="button"
                    onClick={() => setFilters((f) => ({ ...f, sort: 'latest', page: 1 }))}
                    className={`px-2 py-0.5 rounded text-[11px] ${
                      filters.sort === 'latest' ? 'bg-sky-500/20 text-sky-400 font-medium' : ''
                    }`}
                  >
                    最新
                  </button>
                  <button
                    type="button"
                    onClick={() => setFilters((f) => ({ ...f, sort: 'sources', page: 1 }))}
                    className={`px-2 py-0.5 rounded text-[11px] ${
                      filters.sort === 'sources' ? 'bg-amber-500/20 text-amber-400 font-medium' : ''
                    }`}
                  >
                    多源热度
                  </button>
                </div>
              </div>
            </div>

            {/* Batch Multi-Select Bar */}
            {checkedIds.length > 0 && (
              <div className="px-4 py-2 bg-sky-500/15 border-b border-sky-400/35 flex items-center justify-between text-xs">
                <span className="text-sky-300 font-medium">
                  已勾选 {checkedIds.length} 条新闻素材，可一键合并生成「今日航天日报」
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCheckedIds([])}
                    className="px-2.5 py-1 rounded-md border border-sky-400/30 text-sky-300"
                  >
                    取消勾选
                  </button>
                  <button
                    type="button"
                    onClick={loadBatchStoriesToStudio}
                    className="px-3 py-1 rounded-md bg-sky-500 text-slate-950 font-semibold flex items-center gap-1"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    合并载入创作台
                  </button>
                </div>
              </div>
            )}

            {/* News Cards List */}
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {loadingNews && stories.length === 0 ? (
                <div className="py-20 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                  <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2 text-sky-400" />
                  正在加载情报流...
                </div>
              ) : stories.length === 0 ? (
                <div className="py-20 text-center text-xs space-y-2" style={{ color: 'var(--text-muted)' }}>
                  <div>当前筛选条件下暂无新闻</div>
                  <button
                    type="button"
                    onClick={() => {
                      setSearchDraft('')
                      setFilters(DEFAULT_FILTERS)
                    }}
                    className="text-sky-400 hover:underline"
                  >
                    重置所有筛选条件
                  </button>
                </div>
              ) : (
                stories.map((s) => {
                  const isChecked = checkedIds.includes(s.story_id)
                  const inStudio = studioStories.some((x) => x.story_id === s.story_id)
                  const imgCount = s.images?.length || (s.cover_image ? 1 : 0)
                  const primaryUrl = s.sources?.[0]?.url || '#'
                  return (
                    <article
                      key={s.story_id}
                      className={`rounded-2xl border p-3.5 transition-all flex gap-3.5 ${
                        inStudio
                          ? 'border-pink-400/60 ring-1 ring-pink-400/25'
                          : isChecked
                          ? 'border-sky-400/60'
                          : 'hover:border-sky-400/40'
                      }`}
                      style={{ backgroundColor: 'var(--bg-surface)', borderColor: inStudio || isChecked ? undefined : 'var(--border-subtle)' }}
                    >
                      {/* Checkbox + Optional Cover Image */}
                      <div className="flex flex-col items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => toggleCheck(s.story_id)}
                          className="text-slate-400 hover:text-sky-400"
                          title="勾选合并做航天日报"
                        >
                          {isChecked ? <CheckSquare className="w-4 h-4 text-sky-400" /> : <Square className="w-4 h-4" />}
                        </button>
                        {s.cover_image ? (
                          <div className="relative w-32 h-24 rounded-xl overflow-hidden bg-slate-900 border border-slate-700/40">
                            <img
                              src={mediaUrl(s.cover_image)}
                              alt=""
                              loading="lazy"
                              className="w-full h-full object-cover"
                            />
                            {imgCount > 1 && (
                              <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-slate-950/80 text-[10px] font-mono text-sky-300">
                                {imgCount} 图
                              </span>
                            )}
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleExtractCardImages(s)}
                            disabled={extractingId === s.story_id}
                            className="w-32 h-24 rounded-xl border border-dashed flex flex-col items-center justify-center gap-1 text-[10px] hover:border-sky-400/50 hover:text-sky-400 transition-colors"
                            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                            title="尝试抓取原文配图"
                          >
                            {extractingId === s.story_id ? (
                              <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                            ) : (
                              <ImageIcon className="w-4 h-4 opacity-60" />
                            )}
                            <span>{extractingId === s.story_id ? '抓图中...' : '抓取原文图'}</span>
                          </button>
                        )}
                      </div>

                      {/* Main Content */}
                      <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <a
                              href={primaryUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="text-sm font-semibold leading-snug hover:text-sky-400 transition-colors inline-flex items-center gap-1"
                            >
                              <span>{s.title_zh || s.title}</span>
                              <ExternalLink className="w-3 h-3 opacity-45 shrink-0" />
                            </a>
                            {s.title_zh && s.title && s.title !== s.title_zh && (
                              <div className="text-[11px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                                {s.title}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {s.is_published && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/15 text-emerald-400 border border-emerald-400/35 flex items-center gap-0.5">
                                <CheckCircle2 className="w-3 h-3" /> 已发B站
                              </span>
                            )}
                            {s.source_count > 1 && (
                              <span className="px-1.5 py-0.5 rounded-md text-[10px] font-mono bg-amber-500/15 text-amber-400 border border-amber-400/30 flex items-center gap-0.5">
                                <Layers className="w-3 h-3" /> {s.source_count}源
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => handleBookmark(s.story_id)}
                              className={`p-1 rounded hover:bg-slate-500/15 ${
                                s.is_bookmarked ? 'text-amber-400' : 'text-slate-400'
                              }`}
                              title="收藏素材"
                            >
                              <Bookmark className={`w-4 h-4 ${s.is_bookmarked ? 'fill-current' : ''}`} />
                            </button>
                          </div>
                        </div>

                        <p className="text-xs leading-relaxed line-clamp-3" style={{ color: 'var(--text-secondary)' }}>
                          {s.summary}
                        </p>

                        {/* Tags + Meta Footer */}
                        <div className="flex items-center justify-between gap-2 flex-wrap pt-1 mt-auto">
                          <div className="flex items-center gap-1 flex-wrap text-[10px]">
                            <span className="font-mono mr-1" style={{ color: 'var(--text-muted)' }}>
                              {s.published_at?.slice(0, 16)}
                            </span>
                            {(s.tags?.countries || []).slice(0, 2).map((t) => (
                              <button
                                key={'c' + t}
                                type="button"
                                onClick={() => setFilters((f) => ({ ...f, country: t, page: 1 }))}
                                className="px-1.5 py-0.5 rounded bg-sky-500/12 text-sky-400 hover:bg-sky-500/25"
                              >
                                {t}
                              </button>
                            ))}
                            {(s.tags?.organizations || []).slice(0, 3).map((t) => (
                              <button
                                key={'o' + t}
                                type="button"
                                onClick={() => setFilters((f) => ({ ...f, org: t, page: 1 }))}
                                className="px-1.5 py-0.5 rounded bg-violet-500/12 text-violet-400 hover:bg-violet-500/25"
                              >
                                {t}
                              </button>
                            ))}
                            {(s.tags?.domains || []).slice(0, 2).map((t) => (
                              <button
                                key={'d' + t}
                                type="button"
                                onClick={() => setFilters((f) => ({ ...f, domain: t, page: 1 }))}
                                className="px-1.5 py-0.5 rounded bg-emerald-500/12 text-emerald-400 hover:bg-emerald-500/25"
                              >
                                {t}
                              </button>
                            ))}
                            <span className="text-[10px] font-mono ml-1" style={{ color: 'var(--text-muted)' }}>
                              · {(s.sources || []).map((x) => x.source).slice(0, 2).join(', ')}
                            </span>
                          </div>

                          <button
                            type="button"
                            onClick={() => loadSingleStoryToStudio(s)}
                            className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-pink-500/15 text-pink-400 border border-pink-400/35 hover:bg-pink-500/25 flex items-center gap-1 shrink-0"
                          >
                            <Send className="w-3 h-3" />
                            载入创作台
                          </button>
                        </div>
                      </div>
                    </article>
                  )
                })
              )}

              {/* Pagination */}
              {totalPages > 1 && (
                <div className="flex items-center justify-center gap-2 py-3 text-xs">
                  <button
                    type="button"
                    disabled={filters.page <= 1}
                    onClick={() => setFilters((f) => ({ ...f, page: f.page - 1 }))}
                    className="px-3 py-1.5 rounded-lg border disabled:opacity-40"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    上一页
                  </button>
                  <span className="font-mono">
                    {filters.page} / {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={filters.page >= totalPages}
                    onClick={() => setFilters((f) => ({ ...f, page: f.page + 1 }))}
                    className="px-3 py-1.5 rounded-lg border disabled:opacity-40"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    下一页
                  </button>
                </div>
              )}
            </div>
          </main>

          {/* Right Bilibili Studio */}
          <StudioPane
            stories={studioStories}
            notamContext={studioNotam}
            draftId={studioDraftId}
            content={studioContent}
            selectedImages={studioImages}
            candidateImages={studioCandidates}
            bili={bili}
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
            onGoToNotamMap={() => setActiveTab('notams')}
            onPublished={() => {
              loadNewsAndFacets(filters)
              loadCoreMeta()
            }}
            onDraftSaved={(id) => {
              setStudioDraftId(id)
              loadCoreMeta()
            }}
            onToast={showToast}
          />
        </div>
      )}

      {activeTab === 'launches' && (
        <LaunchesView
          launches={launches}
          onReload={loadLaunches}
          onLoadLaunchToStudio={handleLoadLaunchToStudio}
          onToast={showToast}
        />
      )}

      {activeTab === 'notams' && (
        <NotamMapView
          notams={notams}
          launchSites={launchSites}
          launches={launches}
          onReload={loadNotams}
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

      {/* Native <dialog> Modals */}
      <BiliAuthModal
        open={biliModalOpen}
        account={bili}
        onClose={() => setBiliModalOpen(false)}
        onUpdated={setBili}
        onToast={showToast}
      />
      <SettingsModal
        open={settingsModalOpen}
        onClose={() => setSettingsModalOpen(false)}
        onSaved={loadCoreMeta}
        onToast={showToast}
      />
      <CostsModal open={costsModalOpen} onClose={() => setCostsModalOpen(false)} />

      {/* Toast */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl border text-xs font-medium shadow-xl backdrop-blur-md ${
            toast.type === 'error'
              ? 'bg-rose-950/90 border-rose-500/50 text-rose-200'
              : toast.type === 'success'
              ? 'bg-emerald-950/90 border-emerald-500/50 text-emerald-200'
              : 'bg-slate-900/90 border-sky-400/45 text-sky-100'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  )
}
