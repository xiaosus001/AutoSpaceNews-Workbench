import React, { useCallback, useEffect, useState } from 'react'
import {
  Bookmark,
  CheckCircle2,
  CheckSquare,
  ExternalLink,
  Image as ImageIcon,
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
  const [studioOpen, setStudioOpen] = useState(false)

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

  const [checkedIds, setCheckedIds] = useState<string[]>([])

  const [studioStories, setStudioStories] = useState<Story[]>([])
  const [studioNotam, setStudioNotam] = useState<NotamItem | null>(null)
  const [studioDraftId, setStudioDraftId] = useState('')
  const [studioContent, setStudioContent] = useState('')
  const [studioImages, setStudioImages] = useState<string[]>([])
  const [studioCandidates, setStudioCandidates] = useState<string[]>([])

  const [biliModalOpen, setBiliModalOpen] = useState(false)
  const [settingsModalOpen, setSettingsModalOpen] = useState(false)
  const [costsModalOpen, setCostsModalOpen] = useState(false)
  const [toast, setToast] = useState<{ msg: string; type: 'info' | 'success' | 'error' } | null>(null)

  const showToast = useCallback((msg: string, type: 'info' | 'success' | 'error' = 'info') => {
    setToast({ msg, type })
  }, [])

  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(() => setToast(null), 4000)
    return () => window.clearTimeout(t)
  }, [toast])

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

  const loadNewsAndFacets = useCallback(
    async (f: FilterState) => {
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
    },
    [showToast]
  )

  useEffect(() => {
    loadCoreMeta()
    loadLaunches()
    loadNotams()
  }, [loadCoreMeta, loadLaunches, loadNotams])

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
    }, 280)
    return () => window.clearTimeout(t)
  }, [searchDraft])

  const handleRefresh = async () => {
    try {
      await api.triggerUpdate()
      const s = await api.getStatus()
      setStatus({ ...s, is_running: true })
      showToast('已启动多源并发同步', 'info')
    } catch (e: any) {
      if (String(e.message).includes('密钥')) setSettingsModalOpen(true)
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
        for (const u of clean) if (!next.includes(u) && next.length < 9) next.push(u)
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
    setStudioOpen(true)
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
    setStudioOpen(true)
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
    setStudioOpen(true)
  }

  const handleSnapshotToStudio = (imgUrl: string, notam: NotamItem | null) => {
    if (notam) setStudioNotam(notam)
    addUniqueImages([imgUrl], true)
    if (!studioContent.trim() && notam) {
      setStudioContent(
        `【航警速报】${notam.title}\n\n邻近发射场：${notam.nearest_site || '详见落区图'}\n有效窗口：${notam.valid_from || '见附图'} ${notam.valid_to ? `~ ${notam.valid_to}` : ''}\n\n已附上实时解析的落区禁航地图，欢迎评论区一起追踪本次任务。\n#航警# #火箭发射# #航天#`
      )
    }
    setActiveTab('workbench')
    setStudioOpen(true)
  }

  const handleLoadDraft = (d: DraftItem) => {
    setStudioDraftId(d.id)
    setStudioContent(d.content)
    setStudioImages(d.images || [])
    setStudioCandidates(d.images || [])
    setActiveTab('workbench')
    setStudioOpen(true)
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
    <div className="h-screen w-screen flex flex-col overflow-hidden stratosphere-canvas">
      <TopBar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        status={status}
        bili={bili}
        studioOpen={studioOpen}
        studioItemCount={studioStories.length + (studioNotam ? 1 : 0)}
        onToggleStudio={() => setStudioOpen((o) => !o)}
        onRefresh={handleRefresh}
        onCancel={handleCancel}
        onOpenBiliModal={() => setBiliModalOpen(true)}
        onOpenSettings={() => setSettingsModalOpen(true)}
        onOpenCosts={() => setCostsModalOpen(true)}
        draftCount={drafts.filter((d) => d.status === 'draft').length}
        notamCount={notams.length}
      />

      {/* Workbench View: Spacious 2-column + Sliding Glass Studio Drawer */}
      {activeTab === 'workbench' && (
        <div className="flex-1 flex overflow-hidden relative">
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

          {/* Center Editorial Stream */}
          <main
            className={`flex-1 overflow-y-auto py-4 pr-5 pl-1 crisp-transition ${
              studioOpen ? 'xl:pr-[480px]' : ''
            }`}
          >
            <div className="max-w-[960px] mx-auto space-y-3.5">
              {/* Search & Sort Glass Bar */}
              <div className="glass-panel rounded-[16px] px-4 py-2.5 flex items-center justify-between gap-3 flex-wrap">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                  <input
                    type="search"
                    value={searchDraft}
                    onChange={(e) => setSearchDraft(e.target.value)}
                    placeholder="搜索标题、摘要、SpaceX、长征、机构或来源..."
                    className="w-full pl-9 pr-3 py-1.5 rounded-[10px] text-[14px] glass-input"
                  />
                </div>

                <div className="flex items-center gap-3 text-[13px]">
                  <span className="tabular-nums text-slate-600">共 {totalStories} 条</span>
                  <div className="flex bg-slate-900/[0.04] p-0.5 rounded-[9px]">
                    <button
                      type="button"
                      onClick={() => setFilters((f) => ({ ...f, sort: 'latest', page: 1 }))}
                      className={`px-2.5 py-1 rounded-[7px] crisp-transition ${
                        filters.sort === 'latest'
                          ? 'bg-white text-[#1D4ED8] font-semibold shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      最新
                    </button>
                    <button
                      type="button"
                      onClick={() => setFilters((f) => ({ ...f, sort: 'sources', page: 1 }))}
                      className={`px-2.5 py-1 rounded-[7px] crisp-transition ${
                        filters.sort === 'sources'
                          ? 'bg-white text-[#1D4ED8] font-semibold shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      多源热度
                    </button>
                  </div>
                </div>
              </div>

              {/* Multi-Select Batch Bar */}
              {checkedIds.length > 0 && (
                <div className="glass-elevated rounded-[14px] px-4 py-2.5 flex items-center justify-between text-[13px]">
                  <span className="font-medium text-slate-800">
                    已勾选 <span className="tabular-nums text-[#1D4ED8] font-semibold">{checkedIds.length}</span> 条新闻，可一键合并生成航天日报
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setCheckedIds([])}
                      className="px-3 py-1 rounded-[8px] text-slate-600 hover:bg-slate-900/5"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={loadBatchStoriesToStudio}
                      className="px-3.5 py-1.5 rounded-[9px] bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-medium flex items-center gap-1.5"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      合并载入创作台
                    </button>
                  </div>
                </div>
              )}

              {/* Single Frosted Glass Editorial Feed Sheet (Zero Card-in-Card Nesting) */}
              <section className="glass-panel rounded-[20px] overflow-hidden">
                {loadingNews && stories.length === 0 ? (
                  <div className="py-24 text-center text-[14px] text-slate-600">
                    <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2.5 text-[#1D4ED8]" />
                    正在加载情报流...
                  </div>
                ) : stories.length === 0 ? (
                  <div className="py-24 text-center text-[14px] text-slate-600 space-y-2">
                    <div>当前筛选条件下暂无新闻</div>
                    <button
                      type="button"
                      onClick={() => {
                        setSearchDraft('')
                        setFilters(DEFAULT_FILTERS)
                      }}
                      className="text-[#1D4ED8] font-medium hover:underline"
                    >
                      重置所有筛选条件
                    </button>
                  </div>
                ) : (
                  <div className="divide-y divide-slate-900/10">
                    {stories.map((s) => {
                      const isChecked = checkedIds.includes(s.story_id)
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
                          className={`px-6 py-5 flex gap-5 items-start crisp-transition ${
                            inStudio ? 'bg-[#1D4ED8]/[0.04]' : 'hover:bg-white/45'
                          }`}
                        >
                          {/* Checkbox + 3:2 Thumbnail */}
                          <div className="flex items-start gap-2.5 shrink-0 pt-0.5">
                            <button
                              type="button"
                              onClick={() => toggleCheck(s.story_id)}
                              className="mt-1 text-slate-400 hover:text-[#1D4ED8] crisp-transition"
                              aria-label="勾选合并航天日报"
                            >
                              {isChecked ? (
                                <CheckSquare className="w-4 h-4 text-[#1D4ED8]" />
                              ) : (
                                <Square className="w-4 h-4" />
                              )}
                            </button>

                            {s.cover_image ? (
                              <div className="relative w-40 aspect-[3/2] rounded-[12px] overflow-hidden bg-slate-200/80 shadow-sm shrink-0">
                                <img
                                  src={mediaUrl(s.cover_image)}
                                  alt=""
                                  loading="lazy"
                                  className="w-full h-full object-cover"
                                />
                                {imgCount > 1 && (
                                  <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded-[6px] bg-slate-900/72 text-white text-[13px] tabular-nums leading-none">
                                    {imgCount}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleExtractCardImages(s)}
                                disabled={extractingId === s.story_id}
                                className="w-40 aspect-[3/2] rounded-[12px] border border-dashed border-slate-900/15 bg-white/45 hover:bg-white/80 hover:border-[#1D4ED8]/40 flex flex-col items-center justify-center gap-1.5 text-[13px] text-slate-600 hover:text-[#1D4ED8] crisp-transition shrink-0"
                              >
                                {extractingId === s.story_id ? (
                                  <Loader2 className="w-4 h-4 animate-spin text-[#1D4ED8]" />
                                ) : (
                                  <ImageIcon className="w-4 h-4 opacity-70" />
                                )}
                                <span>{extractingId === s.story_id ? '抓图中' : '抓取原文图'}</span>
                              </button>
                            )}
                          </div>

                          {/* Editorial Text Column */}
                          <div className="flex-1 min-w-0 space-y-2">
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <a
                                  href={primaryUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-[17px] font-semibold leading-snug text-slate-900 hover:text-[#1D4ED8] crisp-transition inline-flex items-baseline gap-1.5"
                                >
                                  <span>{s.title_zh || s.title}</span>
                                  <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0 translate-y-0.5" />
                                </a>
                                {s.title_zh && s.title && s.title !== s.title_zh && (
                                  <div className="text-[13px] text-slate-500 truncate mt-0.5">{s.title}</div>
                                )}
                              </div>

                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => handleBookmark(s.story_id)}
                                  className={`p-1.5 rounded-[8px] crisp-transition ${
                                    s.is_bookmarked
                                      ? 'text-[#B45309] bg-amber-50'
                                      : 'text-slate-400 hover:text-slate-700 hover:bg-slate-900/5'
                                  }`}
                                  aria-label="收藏"
                                  title="收藏素材"
                                >
                                  <Bookmark className={`w-4 h-4 ${s.is_bookmarked ? 'fill-current' : ''}`} />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => loadSingleStoryToStudio(s)}
                                  className="px-3 py-1.5 rounded-[9px] text-[13px] font-medium bg-[#1D4ED8]/10 text-[#1D4ED8] hover:bg-[#1D4ED8] hover:text-white flex items-center gap-1.5 crisp-transition"
                                >
                                  <Send className="w-3.5 h-3.5" />
                                  创作
                                </button>
                              </div>
                            </div>

                            <p className="text-[14px] leading-relaxed text-slate-700 max-w-[65ch] line-clamp-3">
                              {s.summary}
                            </p>

                            {/* Clean Single-Line Metadata (No Rainbow Pill Clutter) */}
                            <div className="flex items-center gap-x-2.5 gap-y-1 flex-wrap text-[13px] text-slate-500 pt-0.5">
                              <span className="tabular-nums">{s.published_at?.slice(0, 16)}</span>
                              {primarySrc && <span>· {primarySrc}</span>}
                              {s.source_count > 1 && (
                                <span className="tabular-nums font-medium text-[#B45309]">· {s.source_count} 个信源报道</span>
                              )}
                              {s.is_published && (
                                <span className="inline-flex items-center gap-1 font-medium text-[#047857]">
                                  · <CheckCircle2 className="w-3.5 h-3.5" /> 已发 B站
                                </span>
                              )}
                              {inlineTags.length > 0 && (
                                <span className="inline-flex items-center gap-1.5">
                                  ·
                                  {inlineTags.map((t) => (
                                    <button
                                      key={t}
                                      type="button"
                                      onClick={() => setSearchDraft(t)}
                                      className="hover:text-[#1D4ED8] hover:underline"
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
                    })}
                  </div>
                )}

                {totalPages > 1 && (
                  <div className="px-6 py-4 border-t border-slate-900/10 flex items-center justify-center gap-3 text-[13px]">
                    <button
                      type="button"
                      disabled={filters.page <= 1}
                      onClick={() => setFilters((f) => ({ ...f, page: f.page - 1 }))}
                      className="px-3.5 py-1.5 rounded-[9px] bg-white/75 border border-slate-900/10 text-slate-700 disabled:opacity-40 hover:bg-white"
                    >
                      上一页
                    </button>
                    <span className="tabular-nums text-slate-600">
                      {filters.page} / {totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={filters.page >= totalPages}
                      onClick={() => setFilters((f) => ({ ...f, page: f.page + 1 }))}
                      className="px-3.5 py-1.5 rounded-[9px] bg-white/75 border border-slate-900/10 text-slate-700 disabled:opacity-40 hover:bg-white"
                    >
                      下一页
                    </button>
                  </div>
                )}
              </section>
            </div>
          </main>

          {/* Sliding Frosted-Glass Bilibili Studio Drawer */}
          <StudioPane
            open={studioOpen}
            stories={studioStories}
            notamContext={studioNotam}
            draftId={studioDraftId}
            content={studioContent}
            selectedImages={studioImages}
            candidateImages={studioCandidates}
            bili={bili}
            onClose={() => setStudioOpen(false)}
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

      {/* Native <dialog> Frosted Glass Modals */}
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

      {/* Elevated Glass Toast */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-[12px] glass-elevated text-[13px] font-medium flex items-center gap-2 ${
            toast.type === 'error'
              ? 'text-[#BE123C]'
              : toast.type === 'success'
              ? 'text-[#047857]'
              : 'text-slate-800'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  )
}
