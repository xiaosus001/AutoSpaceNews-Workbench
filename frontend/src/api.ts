import type {
  AiConfig,
  BiliAccount,
  BitableRecord,
  Channel,
  DraftItem,
  FacetsData,
  FeishuField,
  FeishuStatus,
  FilterState,
  LaunchItem,
  LaunchSite,
  LiveStation,
  NotamItem,
  RsshubPreset,
  SlideDraft,
  SlideFieldMapping,
  SlidesProfile,
  SlidesTemplateInfo,
  SourceItem,
  Story,
  UpdateStatus,
} from './types'

async function req<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: options?.body instanceof FormData ? undefined : { 'Content-Type': 'application/json' },
    ...options,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data.message || data.error || `HTTP ${res.status}`)
  }
  return data as T
}

export function mediaUrl(raw: string): string {
  if (!raw) return ''
  if (raw.startsWith('/api/media/') || raw.startsWith('data:')) return raw
  return `/api/media/proxy?url=${encodeURIComponent(raw)}`
}

export const api = {
  getStatus: () => req<UpdateStatus>('/api/status'),
  triggerUpdate: () => req<{ message: string; status: string }>('/api/update', { method: 'POST' }),
  cancelUpdate: () => req<{ message: string; ok: boolean }>('/api/cancel', { method: 'POST' }),
  forceDedup: (re_filter = false) =>
    req<{ message: string; remaining: number }>('/api/dedup', {
      method: 'POST',
      body: JSON.stringify({ re_filter }),
    }),

  getNews: (f: FilterState, pageSize = 30) => {
    const p = new URLSearchParams({
      page: String(f.page),
      page_size: String(pageSize),
      channel: f.channel,
      search: f.search,
      country: f.country,
      org: f.org,
      domain: f.domain,
      source: f.source,
      time_range: f.time_range,
      has_image: String(f.has_image),
      only_multi_source: String(f.only_multi_source),
      publish_state: f.publish_state,
      bookmarked_only: String(f.bookmarked_only),
      sort: f.sort,
    })
    return req<{ items: Story[]; total: number; page: number; page_size: number; total_pages: number }>(
      `/api/news?${p.toString()}`
    )
  },

  getFacets: (channel: string) => req<FacetsData>(`/api/facets?channel=${encodeURIComponent(channel)}`),

  toggleBookmark: (storyId: string) =>
    req<{ ok: boolean; is_bookmarked: boolean }>(`/api/stories/${encodeURIComponent(storyId)}/bookmark`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  extractStoryImages: (storyId: string) =>
    req<{ ok: boolean; images: string[] }>(`/api/stories/${encodeURIComponent(storyId)}/extract-images`, {
      method: 'POST',
    }),

  getStoryDigest: (storyId: string, force = false) =>
    req<{
      ok: boolean
      cached: boolean
      used_ai: boolean
      fetched_sources?: number
      short_text: string
      long_text: string
      story: Story
    }>(`/api/stories/${encodeURIComponent(storyId)}/digest`, {
      method: 'POST',
      body: JSON.stringify({ force }),
    }),

  getChannels: () => req<{ channels: Channel[] }>('/api/channels'),
  saveChannel: (ch: Partial<Channel>) =>
    req<{ ok: boolean; channel: Channel }>('/api/channels', { method: 'POST', body: JSON.stringify(ch) }),
  deleteChannel: (id: string) =>
    req<{ ok: boolean }>(`/api/channels/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  getSources: (channel = '') =>
    req<{ sources: SourceItem[] }>(`/api/sources${channel ? `?channel=${encodeURIComponent(channel)}` : ''}`),
  saveSource: (src: Partial<SourceItem>) =>
    req<{ ok: boolean; source: SourceItem }>('/api/sources', { method: 'POST', body: JSON.stringify(src) }),
  deleteSource: (id: string) =>
    req<{ ok: boolean }>(`/api/sources/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testSource: (url: string) =>
    req<{ ok: boolean; message: string; count: number; feed_title?: string; sample_title?: string }>(
      '/api/sources/test',
      { method: 'POST', body: JSON.stringify({ url }) }
    ),

  getRsshubPresets: () => req<{ rsshub_base: string; presets: RsshubPreset[] }>('/api/rsshub/presets'),

  getLaunches: () => req<{ launches: LaunchItem[] }>('/api/launches'),
  refreshLaunches: () =>
    req<{ ok: boolean; count: number; launches: LaunchItem[] }>('/api/launches/refresh', { method: 'POST' }),

  getNotams: () => req<{ notams: NotamItem[]; launch_sites: LaunchSite[]; has_china_fir_auth: boolean }>('/api/notams'),
  getStations: () => req<{ stations: LiveStation[] }>('/api/stations'),
  refreshNotams: () => req<{ ok: boolean; fetched: number; notams: NotamItem[] }>('/api/notams/refresh', { method: 'POST' }),
  parseNotam: (payload: { raw_text: string; title?: string; code?: string; region?: string }) =>
    req<{ ok: boolean; count?: number; notam: NotamItem; notams?: NotamItem[] }>('/api/notams/parse', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteNotam: (id: string) => req<{ ok: boolean }>(`/api/notams/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  uploadImage: (file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    return req<{ ok: boolean; url: string; filename: string }>('/api/media/upload', { method: 'POST', body: fd })
  },
  saveMapSnapshot: (dataUrl: string) =>
    req<{ ok: boolean; url: string; filename: string }>('/api/media/snapshot', {
      method: 'POST',
      body: JSON.stringify({ data_url: dataUrl }),
    }),

  aiRewrite: (payload: { story_ids: string[]; style: string; custom_instruction?: string; notam_id?: string }) =>
    req<{ ok: boolean; content: string; usage: { input_tokens: number; output_tokens: number } }>('/api/ai/rewrite', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getDrafts: (status = 'all') => req<{ drafts: DraftItem[] }>(`/api/drafts?status=${encodeURIComponent(status)}`),
  saveDraft: (draft: Partial<DraftItem>) =>
    req<{ ok: boolean; draft: DraftItem }>('/api/drafts', { method: 'POST', body: JSON.stringify(draft) }),
  deleteDraft: (id: string) => req<{ ok: boolean }>(`/api/drafts/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  getBiliStatus: () => req<BiliAccount>('/api/bilibili/status'),
  generateBiliQr: () =>
    req<{ ok: boolean; qrcode_key: string; qr_data_url: string; login_url: string }>('/api/bilibili/qr/generate', {
      method: 'POST',
    }),
  pollBiliQr: (key: string) =>
    req<{ status: string; message: string; account?: BiliAccount }>(
      `/api/bilibili/qr/poll?qrcode_key=${encodeURIComponent(key)}`
    ),
  loginBiliCookie: (cookie: string) =>
    req<{ ok: boolean; message: string; account?: BiliAccount }>('/api/bilibili/cookie', {
      method: 'POST',
      body: JSON.stringify({ cookie }),
    }),
  logoutBili: () => req<{ ok: boolean; message: string }>('/api/bilibili/logout', { method: 'POST' }),
  publishBili: (payload: {
    content: string
    images: string[]
    story_ids: string[]
    draft_id?: string
    title?: string
  }) =>
    req<{ ok: boolean; dynamic_id: string; publish_url: string; uploaded_count: number; draft: DraftItem }>(
      '/api/bilibili/publish',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  getAiConfig: () => req<AiConfig>('/api/ai-config'),
  saveAiConfig: (cfg: Partial<AiConfig> & { api_key?: string; autorouter_email?: string; autorouter_password?: string }) =>
    req<{ ok: boolean; config: AiConfig }>('/api/ai-config', { method: 'POST', body: JSON.stringify(cfg) }),
  getSettings: () => req<{ theme: string; interval: number }>('/api/settings'),
  saveSettings: (s: { theme?: string; interval?: number }) =>
    req<{ ok: boolean }>('/api/settings', { method: 'POST', body: JSON.stringify(s) }),
  getCosts: () => req<any>('/api/costs'),

  getFeishuStatus: () => req<FeishuStatus>('/api/feishu/status'),
  saveFeishuConfig: (payload: { app_id?: string; app_secret?: string; table_url?: string }) =>
    req<{ ok: boolean; status: FeishuStatus }>('/api/feishu/config', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getFeishuOAuthUrl: () => req<{ ok: boolean; url: string }>('/api/feishu/oauth/url'),
  logoutFeishu: () => req<{ ok: boolean; status: FeishuStatus }>('/api/feishu/logout', { method: 'POST' }),
  inspectFeishuTable: (table_url?: string) =>
    req<{
      ok: boolean
      title: string
      app_token: string
      table_id: string
      fields: FeishuField[]
    }>('/api/feishu/inspect', {
      method: 'POST',
      body: JSON.stringify({ table_url }),
    }),
  generateFeishuRow: (payload: {
    story_id: string
    fields?: FeishuField[]
    custom_instruction?: string
  }) =>
    req<{ ok: boolean; values: Record<string, string>; used_ai: boolean }>('/api/feishu/generate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  writeFeishuRow: (payload: {
    values: Record<string, string>
    images: string[]
    story_ids: string[]
    table_url?: string
    include_author?: boolean
  }) =>
    req<{ ok: boolean; record_id: string; uploaded_images: number; table_url: string }>('/api/feishu/write', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // ── 独立 PPT 工坊 API ──
  getSlidesProfile: () => req<{ ok: boolean; profile: SlidesProfile }>('/api/slides/profile'),
  saveSlidesProfile: (profile: Partial<SlidesProfile>) =>
    req<{ ok: boolean; profile: SlidesProfile }>('/api/slides/profile', {
      method: 'PUT',
      body: JSON.stringify(profile),
    }),
  getSlidesTemplate: () => req<SlidesTemplateInfo>('/api/slides/template'),
  uploadSlidesTemplate: async (file: File): Promise<SlidesTemplateInfo> => {
    const fd = new FormData()
    fd.append('file', file)
    const r = await fetch('/api/slides/template', { method: 'POST', body: fd })
    const data = await r.json()
    if (!r.ok || data?.ok === false) throw new Error(data?.message || data?.detail || '模板上传失败')
    return data
  },
  deleteSlidesTemplate: () =>
    req<{ ok: boolean; profile: SlidesProfile }>('/api/slides/template', { method: 'DELETE' }),
  relearnSlidesTemplate: () =>
    req<SlidesTemplateInfo>('/api/slides/template/relearn', { method: 'POST' }),
  uploadSlidesAvatar: async (file: File): Promise<{ ok: boolean; filename: string; url: string; profile: SlidesProfile }> => {
    const fd = new FormData()
    fd.append('file', file)
    const r = await fetch('/api/slides/avatar', { method: 'POST', body: fd })
    const data = await r.json()
    if (!r.ok || data?.ok === false) throw new Error(data?.message || data?.detail || '头像上传失败')
    return data
  },
  uploadSlideSupplementImage: async (file: File): Promise<{ ok: boolean; url: string }> => {
    const fd = new FormData()
    fd.append('file', file)
    const r = await fetch('/api/slides/image/upload', { method: 'POST', body: fd })
    const data = await r.json()
    if (!r.ok || data?.ok === false) throw new Error(data?.message || data?.detail || '图片上传失败')
    return data
  },
  getSlidesBitableRecords: (limit = 300) =>
    req<{
      ok: boolean
      title: string
      fields: FeishuField[]
      records: BitableRecord[]
      total: number
      field_mapping: SlideFieldMapping
      profile: SlidesProfile
    }>(`/api/slides/records?limit=${limit}`),
  generateSlidesDrafts: (
    payload: {
      records: BitableRecord[]
      field_mapping: SlideFieldMapping
      mode: 'condense' | 'preserve'
      start_page: number
      section_label?: string
      shorten_when_extra_images?: boolean
      include_commentary?: boolean
    },
    signal?: AbortSignal,
  ) =>
    req<{ ok: boolean; slides: SlideDraft[]; used_ai: boolean; cancelled?: boolean }>('/api/slides/generate', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    }),
  exportSlidesPptx: (payload: { slides: SlideDraft[]; title: string; auto_fit_overflow?: boolean }) =>
    req<{
      ok: boolean
      used_real_template?: boolean
      file_id: string
      filename: string
      slide_count: number
      download_url: string
      warnings?: { slide_id: string; page_num: number; reason: string }[]
    }>('/api/slides/export', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  importSlidesToFeishu: (payload: { slides: SlideDraft[]; title: string; file_id?: string }) =>
    req<{
      ok: boolean
      mode: 'slides_imported' | 'drive_pptx'
      token: string
      url: string
      message: string
      file_id: string
    }>('/api/slides/import-feishu', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
}
