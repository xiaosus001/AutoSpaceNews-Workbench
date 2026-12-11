import React, { useState } from 'react'
import {
  Bookmark,
  ChevronDown,
  ChevronRight,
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

const FacetGroup: React.FC<{
  title: string
  items: FacetItem[]
  selected: string
  onSelect: (val: string) => void
  defaultOpen?: boolean
}> = ({ title, items, selected, onSelect, defaultOpen = true }) => {
  const [open, setOpen] = useState(defaultOpen)
  if (!items || items.length === 0) return null

  return (
    <div className="pt-3 border-t border-slate-900/10">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between text-[13px] font-semibold text-slate-700 mb-1.5"
      >
        <span>{title}</span>
        {open ? <ChevronDown className="w-4 h-4 text-slate-500" /> : <ChevronRight className="w-4 h-4 text-slate-500" />}
      </button>
      {open && (
        <div className="space-y-0.5 max-h-48 overflow-y-auto pr-1">
          {items.map((it) => {
            const active = selected === it.name
            return (
              <button
                key={it.name}
                type="button"
                onClick={() => onSelect(active ? '' : it.name)}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-[8px] text-[13px] crisp-transition ${
                  active
                    ? 'bg-[#1D4ED8]/10 text-[#1D4ED8] font-semibold'
                    : 'text-slate-700 hover:bg-white/60'
                }`}
              >
                <span className="truncate text-left">{it.name}</span>
                <span className="tabular-nums text-[13px] text-slate-500 ml-2 shrink-0">{it.count}</span>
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
    <aside className="w-64 shrink-0 h-full overflow-y-auto p-4 select-none">
      <div className="glass-panel rounded-[18px] p-4 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-[14px] font-semibold text-slate-900">筛选视图</h2>
          {hasActiveFilter && (
            <button
              type="button"
              onClick={onReset}
              className="text-[13px] font-medium text-[#1D4ED8] hover:underline flex items-center gap-1"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              重置
            </button>
          )}
        </div>

        {/* Channels */}
        <div className="space-y-1">
          <div className="text-[13px] font-medium text-slate-500 mb-1">频道</div>
          <button
            type="button"
            onClick={() => onChange({ channel: 'all', page: 1 })}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-[8px] text-[13px] crisp-transition ${
              !filters.channel || filters.channel === 'all'
                ? 'bg-[#1D4ED8]/10 text-[#1D4ED8] font-semibold'
                : 'text-slate-700 hover:bg-white/60'
            }`}
          >
            <span>全部频道</span>
            <span className="tabular-nums text-slate-500">{facets?.total ?? 0}</span>
          </button>
          {channels.map((c) => {
            const active = filters.channel === c.id
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => onChange({ channel: c.id, page: 1 })}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-[8px] text-[13px] crisp-transition ${
                  active ? 'bg-[#1D4ED8]/10 text-[#1D4ED8] font-semibold' : 'text-slate-700 hover:bg-white/60'
                }`}
              >
                <span className="truncate">{c.name}</span>
                {typeof c.story_count === 'number' && (
                  <span className="tabular-nums text-slate-500">{c.story_count}</span>
                )}
              </button>
            )
          })}
        </div>

        {/* Time range */}
        <div className="pt-3 border-t border-slate-900/10 space-y-2">
          <div className="text-[13px] font-medium text-slate-500">时间范围</div>
          <div className="grid grid-cols-4 gap-1 bg-slate-900/[0.04] p-1 rounded-[10px]">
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
                  className={`py-1 rounded-[7px] text-[13px] tabular-nums crisp-transition ${
                    active ? 'bg-white text-[#1D4ED8] font-semibold shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              )
            })}
          </div>
        </div>

        {/* Quick conditions */}
        <div className="pt-3 border-t border-slate-900/10 space-y-1">
          <div className="text-[13px] font-medium text-slate-500 mb-1">快捷条件</div>
          <button
            type="button"
            onClick={() => onChange({ has_image: !filters.has_image, page: 1 })}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-[8px] text-[13px] crisp-transition ${
              filters.has_image ? 'bg-[#1D4ED8]/10 text-[#1D4ED8] font-semibold' : 'text-slate-700 hover:bg-white/60'
            }`}
          >
            <span className="flex items-center gap-2">
              <ImageIcon className="w-4 h-4" /> 仅看带配图
            </span>
            <span className="tabular-nums text-slate-500">{facets?.with_images ?? 0}</span>
          </button>

          <button
            type="button"
            onClick={() => onChange({ only_multi_source: !filters.only_multi_source, page: 1 })}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-[8px] text-[13px] crisp-transition ${
              filters.only_multi_source ? 'bg-[#1D4ED8]/10 text-[#1D4ED8] font-semibold' : 'text-slate-700 hover:bg-white/60'
            }`}
          >
            <span className="flex items-center gap-2">
              <Flame className="w-4 h-4" /> 多源热点
            </span>
            <span className="tabular-nums text-slate-500">{facets?.multi_source ?? 0}</span>
          </button>

          <button
            type="button"
            onClick={() => onChange({ bookmarked_only: !filters.bookmarked_only, page: 1 })}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-[8px] text-[13px] crisp-transition ${
              filters.bookmarked_only ? 'bg-[#1D4ED8]/10 text-[#1D4ED8] font-semibold' : 'text-slate-700 hover:bg-white/60'
            }`}
          >
            <span className="flex items-center gap-2">
              <Bookmark className="w-4 h-4" /> 已收藏
            </span>
            <span className="tabular-nums text-slate-500">{facets?.bookmarked ?? 0}</span>
          </button>

          <div className="grid grid-cols-3 gap-1 bg-slate-900/[0.04] p-1 rounded-[10px] mt-2">
            {(
              [
                ['all', '全部'],
                ['unpublished', '未发'],
                ['published', '已发'],
              ] as const
            ).map(([val, lbl]) => {
              const active = filters.publish_state === val
              return (
                <button
                  key={val}
                  type="button"
                  onClick={() => onChange({ publish_state: val, page: 1 })}
                  className={`py-1 rounded-[7px] text-[13px] crisp-transition ${
                    active ? 'bg-white text-[#1D4ED8] font-semibold shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {lbl}
                </button>
              )
            })}
          </div>
        </div>

        {/* Facets */}
        <FacetGroup
          title="国家与地区"
          items={facets?.countries || []}
          selected={filters.country}
          onSelect={(country) => onChange({ country, page: 1 })}
          defaultOpen={true}
        />
        <FacetGroup
          title="机构与企业"
          items={facets?.organizations || []}
          selected={filters.org}
          onSelect={(org) => onChange({ org, page: 1 })}
          defaultOpen={true}
        />
        <FacetGroup
          title="细分领域"
          items={facets?.domains || []}
          selected={filters.domain}
          onSelect={(domain) => onChange({ domain, page: 1 })}
          defaultOpen={false}
        />
        <FacetGroup
          title="信息源"
          items={facets?.sources || []}
          selected={filters.source}
          onSelect={(source) => onChange({ source, page: 1 })}
          defaultOpen={false}
        />
      </div>
    </aside>
  )
}
