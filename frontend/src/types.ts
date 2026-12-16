export interface StorySource {
  url: string
  source: string
  published_at: string
  title: string
  image_url?: string
}

export interface StoryTags {
  countries: string[]
  organizations: string[]
  domains: string[]
}

export interface PublishRecord {
  platform: string
  dynamic_id: string
  publish_url: string
  published_at: string
}

export interface Story {
  story_id: string
  channel_id: string
  title: string
  title_zh: string
  summary: string
  content_raw?: string
  cover_image: string
  images: string[]
  tags: StoryTags
  sources: StorySource[]
  source_count: number
  published_at: string
  created_at: string
  is_bookmarked: boolean
  is_published: boolean
  published_records: PublishRecord[]
  short_text?: string
  long_text?: string
}

export interface FacetItem {
  name: string
  count: number
}

export interface FacetsData {
  total: number
  with_images: number
  published: number
  bookmarked: number
  multi_source: number
  countries: FacetItem[]
  organizations: FacetItem[]
  domains: FacetItem[]
  sources: FacetItem[]
}

export interface Channel {
  id: string
  name: string
  description: string
  ai_filter_mode: 'space' | 'general' | 'none'
  custom_prompt: string
  enabled: boolean
  sort_order: number
  story_count?: number
  active_sources?: number
}

export interface SourceItem {
  id: string
  channel_id: string
  name: string
  source_type: 'rss' | 'snapi' | 'sina' | 'll2'
  url: string
  category: string
  lang: string
  enabled: boolean
  last_fetch_at?: string
  last_status?: 'ok' | 'error' | 'idle'
  last_count?: number
  last_error?: string
}

export interface LaunchItem {
  id: string
  name: string
  status_name: string
  status_abbrev: string
  net: string
  window_start: string
  window_end: string
  provider: string
  rocket_name: string
  mission_name: string
  mission_desc: string
  orbit: string
  pad_name: string
  location_name: string
  country_code: string
  lat: number | null
  lon: number | null
  image_url: string
  webcast_url: string
  updated_at?: string
}

export interface LaunchSite {
  id: string
  name: string
  country: string
  lat: number
  lon: number
}

export interface NotamItem {
  id: string
  source_type: 'nga_msi' | 'faa_notam' | 'china_fir' | 'manual'
  code: string
  title: string
  raw_text: string
  region: string
  hazard_type: 'rocket' | 'debris' | 'splashdown' | 'airspace'
  valid_from: string
  valid_to: string
  polygons: [number, number][][]
  center_lat: number | null
  center_lon: number | null
  nearest_site: string
  created_at: string
  is_expired?: boolean
  time_status?: 'active' | 'upcoming' | 'expired'
  short_date?: string
  short_label?: string
}

export interface LiveStation {
  norad_id: number
  name: string
  lat: number
  lon: number
  alt_km: number
  track: [number, number][]
}

export interface RsshubPreset {
  name: string
  path: string
  category: string
  lang: string
}

export interface DraftItem {
  id: string
  platform: string
  title: string
  content: string
  images: string[]
  story_ids: string[]
  status: 'draft' | 'published' | 'failed'
  dynamic_id: string
  publish_url: string
  error_msg: string
  created_at: string
  updated_at: string
  published_at: string
}

export interface BiliAccount {
  logged_in: boolean
  expired?: boolean
  uname?: string
  mid?: number
  face?: string
  level?: number
}

export interface FeishuField {
  field_name: string
  type: number
  is_primary?: boolean
  options?: string[]
}

export interface FeishuStatus {
  has_app: boolean
  app_id: string
  table_url: string
  logged_in: boolean
  user_name: string
  user_open_id: string
  avatar_url: string
  redirect_uri: string
  fields: FeishuField[]
}

export interface UpdateStatus {
  is_running: boolean
  stage: string
  last_update: string
  last_error: string
  refresh_start_time: string
  new_count: number
  duration_seconds: number
  total_stories: number
  has_key: boolean
  bili_logged_in: boolean
  is_offpeak?: boolean
  schedule_mode?: 'daily_twice' | 'interval'
  daily_times?: string[]
  next_run?: string
  ai_budget_mode?: 'low_limit' | 'high_auto'
  daily_cost_limit_cny?: number
  today_cost_cny?: number
}

export interface AiConfig {
  provider: string
  base_url: string
  model: string
  concurrency: number
  http_proxy: string
  fetch_images: boolean
  max_days_to_keep: number
  schedule_mode: 'daily_twice' | 'interval'
  daily_times: string[]
  token_saver: boolean
  zh_direct_pass: boolean
  ai_budget_mode?: 'low_limit' | 'high_auto'
  daily_cost_limit_cny?: number
  rsshub_base: string
  has_key: boolean
  autorouter_email?: string
  has_autorouter?: boolean
}

export interface FilterState {
  channel: string
  search: string
  country: string
  org: string
  domain: string
  source: string
  time_range: 'all' | '24h' | '3d' | '7d'
  has_image: boolean
  only_multi_source: boolean
  publish_state: 'all' | 'unpublished' | 'published'
  bookmarked_only: boolean
  sort: 'latest' | 'sources'
  page: number
}

export type ActiveTab = 'workbench' | 'launches' | 'notams' | 'sources' | 'drafts' | 'slides'
export type LayoutPreset = 'terminal' | 'focus' | 'compose'

export interface SlideFieldMapping {
  title: string
  summary: string
  company: string
  date: string
  category: string
  author: string
  images: string
  url: string
}

export interface SlidesProfile {
  creator_name: string
  creator_avatar: string
  section_presets: string[]
  default_section: string
  accent_color: string
  page_num_color: string
  highlight_color: string
  ink_color: string
  font_family: string
  min_font_pt: number
  field_mapping: SlideFieldMapping
}

export interface BitableAttachment {
  file_token: string
  name: string
  type: string
  size: number
}

export interface BitableRecord {
  record_id: string
  fields: Record<string, any>
}

export interface SlideDraft {
  id: string
  record_id: string
  page_num: number
  section_label: string
  card_title: string
  headline: string
  commentary: string
  body_markup: string
  company: string
  date: string
  images: string[]
  mode: 'condense' | 'preserve'
  raw_summary?: string
  raw_title?: string
}
