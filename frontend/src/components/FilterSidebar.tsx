import React, { useState } from 'react'
import { Bookmark, ChevronDown, ChevronRight, Flame, Image as ImageIcon, RotateCcw } from 'lucide-react'
import type { Channel, FacetItem, FacetsData, FilterState } from '../types'

interface Props {
  width?: number
  channels: Channel[]
  facets: FacetsData | null
  filters: FilterState
  onChange: (patch: Partial<FilterState>) => void
  onReset: () => void
  fullWidth?: boolean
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
    <div className="pt-2.5 border-t border-[#D8D1C4]">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between text-[13px] font-semibold text-[#544E45] mb-1"
      >
        <span>{title}</span>
        {open ? <ChevronDown className="w-3.5 h-3.5 text-[#787166]" /> : <ChevronRight className="w-3.5 h-3.5 text-[#787166]" />}
      </button>
      {open && (
        <div className="space-y-0.5 max-h-40 overflow-y-auto pr-0.5">
          {items.map((it) => {
            const active = selected === it.name
            return (
              <button
                key={it.name}
                type="button"
                onClick={() => onSelect(active ? '' : it.name)}
                className={`w-full flex items-center justify-between px-2 py-1 rounded-[6px] text-[13px] crisp-transition ${
                  active ? 'bg-[#E4E8EE] text-[#4E5D78] font-semibold' : 'text-[#544E45] hover:bg-[#E2DCD0]'
                }`}
              >
                <span className="truncate text-left">{it.name}</span>
                <span className="tabular-nums text-[#787166] ml-1.5 shrink-0">{it.count}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

export const FilterSidebar: React.FC<Props> = ({ width, channels, facets, filters, onChange, onReset, fullWidth }) => {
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
      style={fullWidth ? undefined : { width }}
      className={`${fullWidth ? 'w-full flex-1' : 'shrink-0'} h-full monet-pane-sub flex flex-col overflow-hidden select-none`}
    >
      <div className="px-3 py-2 border-b border-[#D8D1C4] flex items-center justify-between shrink-0">
        <span className="text-[13px] font-semibold text-[#24211D]">情报筛选</span>
        {hasActiveFilter && (
          <button
            type="button"
            onClick={onReset}
            className="text-[13px] font-medium text-[#4E5D78] hover:underline flex items-center gap-1"
          >
            <RotateCcw className="w-3 h-3" />
            重置
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-2.5 space-y-3">
        {/* Channels */}
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => onChange({ channel: 'all', page: 1 })}
            className={`w-full flex items-center justify-between px-2 py-1 rounded-[6px] text-[13px] ${
              !filters.channel || filters.channel === 'all'
                ? 'bg-[#E4E8EE] text-[#4E5D78] font-semibold'
                : 'text-[#544E45] hover:bg-[#E2DCD0]'
            }`}
          >
            <span>全部频道</span>
            <span className="tabular-nums text-[#787166]">{facets?.total ?? 0}</span>
          </button>
          {channels.map((c) => {
            const active = filters.channel === c.id
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => onChange({ channel: c.id, page: 1 })}
                className={`w-full flex items-center justify-between px-2 py-1 rounded-[6px] text-[13px] ${
                  active ? 'bg-[#E4E8EE] text-[#4E5D78] font-semibold' : 'text-[#544E45] hover:bg-[#E2DCD0]'
                }`}
              >
                <span className="truncate">{c.name}</span>
                {typeof c.story_count === 'number' && (
                  <span className="tabular-nums text-[#787166]">{c.story_count}</span>
                )}
              </button>
            )
          })}
        </div>

        {/* Time range */}
        <div className="pt-2.5 border-t border-[#D8D1C4] grid grid-cols-4 gap-0.5 bg-[#E2DCD0] p-0.5 rounded-[7px]">
          {(
            [
              ['24h', '24h'],
              ['3d', '3天'],
              ['7d', '7天'],
              ['all', '全部'],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              onClick={() => onChange({ time_range: val, page: 1 })}
              className={`py-1 rounded-[5px] text-[13px] tabular-nums crisp-transition ${
                filters.time_range === val
                  ? 'bg-[#F4F1EA] text-[#4E5D78] font-semibold shadow-sm'
                  : 'text-[#544E45] hover:text-[#24211D]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Quick filters */}
        <div className="pt-2.5 border-t border-[#D8D1C4] space-y-0.5">
          <button
            type="button"
            onClick={() => onChange({ has_image: !filters.has_image, page: 1 })}
            className={`w-full flex items-center justify-between px-2 py-1 rounded-[6px] text-[13px] ${
              filters.has_image ? 'bg-[#E4E8EE] text-[#4E5D78] font-semibold' : 'text-[#544E45] hover:bg-[#E2DCD0]'
            }`}
          >
            <span className="flex items-center gap-1.5">
              <ImageIcon className="w-3.5 h-3.5" /> 仅看带图
            </span>
            <span className="tabular-nums text-[#787166]">{facets?.with_images ?? 0}</span>
          </button>

          <button
            type="button"
            onClick={() => onChange({ only_multi_source: !filters.only_multi_source, page: 1 })}
            className={`w-full flex items-center justify-between px-2 py-1 rounded-[6px] text-[13px] ${
              filters.only_multi_source ? 'bg-[#F2E7D9] text-[#A66332] font-semibold' : 'text-[#544E45] hover:bg-[#E2DCD0]'
            }`}
          >
            <span className="flex items-center gap-1.5">
              <Flame className="w-3.5 h-3.5" /> 多源热点
            </span>
            <span className="tabular-nums text-[#787166]">{facets?.multi_source ?? 0}</span>
          </button>

          <button
            type="button"
            onClick={() => onChange({ bookmarked_only: !filters.bookmarked_only, page: 1 })}
            className={`w-full flex items-center justify-between px-2 py-1 rounded-[6px] text-[13px] ${
              filters.bookmarked_only ? 'bg-[#F2E7D9] text-[#A66332] font-semibold' : 'text-[#544E45] hover:bg-[#E2DCD0]'
            }`}
          >
            <span className="flex items-center gap-1.5">
              <Bookmark className="w-3.5 h-3.5" /> 已收藏
            </span>
            <span className="tabular-nums text-[#787166]">{facets?.bookmarked ?? 0}</span>
          </button>

          <div className="grid grid-cols-3 gap-0.5 bg-[#E2DCD0] p-0.5 rounded-[7px] mt-1.5">
            {(
              [
                ['all', '全部'],
                ['unpublished', '未发'],
                ['published', '已发'],
              ] as const
            ).map(([val, lbl]) => (
              <button
                key={val}
                type="button"
                onClick={() => onChange({ publish_state: val, page: 1 })}
                className={`py-0.5 rounded-[5px] text-[13px] crisp-transition ${
                  filters.publish_state === val
                    ? 'bg-[#F4F1EA] text-[#3A6F5E] font-semibold shadow-sm'
                    : 'text-[#544E45]'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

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
