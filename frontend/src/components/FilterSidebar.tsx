import React, { useState } from 'react'
import {
  Bookmark,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Filter,
  Flame,
  Image as ImageIcon,
  RotateCcw,
} from 'lucide-react'
import type { Channel, FacetItem, FacetsData, FilterState } from '../types'

interface Props {
  channels: Channel[]
  facets: FacetsData | null
  filters: FilterState
  onChange: (patch: Partial<FilterState>) => void
  onReset: () => void
}

const FacetSection: React.FC<{
  title: string
  items: FacetItem[]
  selected: string
  onSelect: (val: string) => void
  defaultOpen?: boolean
}> = ({ title, items, selected, onSelect, defaultOpen = true }) => {
  const [open, setOpen] = useState(defaultOpen)
  if (!items || items.length === 0) return null

  return (
    <div className="border-t pt-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider mb-1.5"
        style={{ color: 'var(--text-muted)' }}
      >
        <span>{title}</span>
        {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
      </button>
      {open && (
        <div className="space-y-0.5 max-h-44 overflow-y-auto pr-1">
          {items.map((it) => {
            const active = selected === it.name
            return (
              <button
                key={it.name}
                type="button"
                onClick={() => onSelect(active ? '' : it.name)}
                className={`w-full flex items-center justify-between px-2 py-1 rounded-md text-xs transition-colors ${
                  active ? 'bg-sky-500/18 text-sky-400 font-medium' : 'hover:bg-slate-500/10'
                }`}
                style={active ? undefined : { color: 'var(--text-secondary)' }}
              >
                <span className="truncate text-left">{it.name}</span>
                <span className="text-[10px] font-mono opacity-75 ml-2 shrink-0">{it.count}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

export const FilterSidebar: React.FC<Props> = ({ channels, facets, filters, onChange, onReset }) => {
  const hasActiveFilter = Boolean(
    filters.country ||
      filters.org ||
      filters.domain ||
      filters.source ||
      filters.time_range !== 'all' ||
      filters.has_image ||
      filters.only_multi_source ||
      filters.publish_state !== 'all' ||
      filters.bookmarked_only
  )

  return (
    <aside
      className="w-60 shrink-0 border-r h-full overflow-y-auto p-3 flex flex-col gap-3 select-none"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-xs font-semibold">
          <Filter className="w-3.5 h-3.5 text-sky-400" />
          <span>多维情报筛选</span>
        </div>
        {hasActiveFilter && (
          <button
            type="button"
            onClick={onReset}
            className="text-[11px] text-sky-400 hover:underline flex items-center gap-1"
          >
            <RotateCcw className="w-3 h-3" />
            重置
          </button>
        )}
      </div>

      {/* Channels */}
      <div className="space-y-1">
        <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
          内容频道
        </div>
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            onClick={() => onChange({ channel: 'all', page: 1 })}
            className={`px-2 py-1 rounded-md text-xs border transition-colors ${
              filters.channel === 'all' || !filters.channel
                ? 'bg-sky-500/15 border-sky-400/40 text-sky-400 font-medium'
                : 'border-transparent hover:bg-slate-500/10'
            }`}
            style={filters.channel === 'all' || !filters.channel ? undefined : { color: 'var(--text-secondary)' }}
          >
            全部
          </button>
          {channels.map((c) => {
            const active = filters.channel === c.id
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => onChange({ channel: c.id, page: 1 })}
                className={`px-2 py-1 rounded-md text-xs border transition-colors flex items-center gap-1 ${
                  active
                    ? 'bg-sky-500/15 border-sky-400/40 text-sky-400 font-medium'
                    : 'border-transparent hover:bg-slate-500/10'
                }`}
                style={active ? undefined : { color: 'var(--text-secondary)' }}
              >
                <span>{c.name}</span>
                {typeof c.story_count === 'number' && (
                  <span className="text-[10px] font-mono opacity-70">{c.story_count}</span>
                )}
              </button>
            )
          })}
        </div>
      </div>

      {/* Time Range */}
      <div className="border-t pt-2.5 space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
          <Clock className="w-3 h-3" />
          时间窗口
        </div>
        <div className="grid grid-cols-4 gap-1">
          {(
            [
              ['24h', '24h'],
              ['3d', '3天'],
              ['7d', '7天'],
              ['all', '全部'],
            ] as const
          ).map(([val, label]) => {
            const active = filters.time_range === val
            return (
              <button
                key={val}
                type="button"
                onClick={() => onChange({ time_range: val, page: 1 })}
                className={`py-1 rounded-md text-[11px] font-mono border transition-colors ${
                  active
                    ? 'bg-sky-500/15 border-sky-400/40 text-sky-400 font-semibold'
                    : 'border-transparent hover:bg-slate-500/10'
                }`}
                style={active ? undefined : { color: 'var(--text-secondary)' }}
              >
                {label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Quick Switches */}
      <div className="border-t pt-2.5 space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
          快捷过滤
        </div>
        <div className="space-y-1">
          <button
            type="button"
            onClick={() => onChange({ has_image: !filters.has_image, page: 1 })}
            className={`w-full flex items-center justify-between px-2 py-1.5 rounded-md text-xs border transition-colors ${
              filters.has_image
                ? 'bg-sky-500/15 border-sky-400/35 text-sky-400'
                : 'border-transparent hover:bg-slate-500/10'
            }`}
            style={filters.has_image ? undefined : { color: 'var(--text-secondary)' }}
          >
            <span className="flex items-center gap-1.5">
              <ImageIcon className="w-3.5 h-3.5" /> 仅看带配图
            </span>
            <span className="text-[10px] font-mono opacity-75">{facets?.with_images ?? 0}</span>
          </button>

          <button
            type="button"
            onClick={() => onChange({ only_multi_source: !filters.only_multi_source, page: 1 })}
            className={`w-full flex items-center justify-between px-2 py-1.5 rounded-md text-xs border transition-colors ${
              filters.only_multi_source
                ? 'bg-amber-500/15 border-amber-400/35 text-amber-400'
                : 'border-transparent hover:bg-slate-500/10'
            }`}
            style={filters.only_multi_source ? undefined : { color: 'var(--text-secondary)' }}
          >
            <span className="flex items-center gap-1.5">
              <Flame className="w-3.5 h-3.5" /> 多源热点 (≥2)
            </span>
            <span className="text-[10px] font-mono opacity-75">{facets?.multi_source ?? 0}</span>
          </button>

          <button
            type="button"
            onClick={() => onChange({ bookmarked_only: !filters.bookmarked_only, page: 1 })}
            className={`w-full flex items-center justify-between px-2 py-1.5 rounded-md text-xs border transition-colors ${
              filters.bookmarked_only
                ? 'bg-amber-500/15 border-amber-400/35 text-amber-400'
                : 'border-transparent hover:bg-slate-500/10'
            }`}
            style={filters.bookmarked_only ? undefined : { color: 'var(--text-secondary)' }}
          >
            <span className="flex items-center gap-1.5">
              <Bookmark className="w-3.5 h-3.5" /> 已收藏素材
            </span>
            <span className="text-[10px] font-mono opacity-75">{facets?.bookmarked ?? 0}</span>
          </button>

          <div className="grid grid-cols-3 gap-1 pt-1">
            {(
              [
                ['all', '全部状态'],
                ['unpublished', '未发布'],
                ['published', '已发B站'],
              ] as const
            ).map(([val, lbl]) => {
              const active = filters.publish_state === val
              return (
                <button
                  key={val}
                  type="button"
                  onClick={() => onChange({ publish_state: val, page: 1 })}
                  className={`py-1 rounded-md text-[11px] border transition-colors ${
                    active
                      ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-400 font-medium'
                      : 'border-transparent hover:bg-slate-500/10'
                  }`}
                  style={active ? undefined : { color: 'var(--text-secondary)' }}
                >
                  {val === 'published' && <CheckCircle2 className="w-3 h-3 inline mr-0.5" />}
                  {lbl}
                </button>
              )
            })}
          </div>
        </div>
      </div>

      {/* Facet Lists */}
      <FacetSection
        title="国家 / 地区"
        items={facets?.countries || []}
        selected={filters.country}
        onSelect={(country) => onChange({ country, page: 1 })}
        defaultOpen={true}
      />
      <FacetSection
        title="机构 / 航天企业"
        items={facets?.organizations || []}
        selected={filters.org}
        onSelect={(org) => onChange({ org, page: 1 })}
        defaultOpen={true}
      />
      <FacetSection
        title="细分领域"
        items={facets?.domains || []}
        selected={filters.domain}
        onSelect={(domain) => onChange({ domain, page: 1 })}
        defaultOpen={false}
      />
      <FacetSection
        title="信息源"
        items={facets?.sources || []}
        selected={filters.source}
        onSelect={(source) => onChange({ source, page: 1 })}
        defaultOpen={false}
      />
    </aside>
  )
}
