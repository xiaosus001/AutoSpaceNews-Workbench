import React from 'react'
import {
  Activity,
  BarChart3,
  Clock,
  Columns2,
  Columns3,
  FileText,
  LayoutGrid,
  Map as MapIcon,
  Newspaper,
  Radio,
  RefreshCw,
  Rocket,
  Settings,
  Square,
  UserCheck,
  UserPlus,
} from 'lucide-react'
import type { ActiveTab, BiliAccount, LayoutPreset, UpdateStatus } from '../types'

interface Props {
  activeTab: ActiveTab
  layoutPreset: LayoutPreset
  onTabChange: (tab: ActiveTab) => void
  onLayoutChange: (preset: LayoutPreset) => void
  status: UpdateStatus | null
  bili: BiliAccount
  onRefresh: () => void
  onCancel: () => void
  onOpenBiliModal: () => void
  onOpenSettings: () => void
  onOpenCosts: () => void
  draftCount: number
  notamCount: number
}

const STAGE_LABELS: Record<string, string> = {
  fetching: '多源抓取中',
  ai_processing: 'AI 提炼中',
  extracting_images: '补抓配图中',
  saving: '去重入库中',
}

export const TopBar: React.FC<Props> = ({
  activeTab,
  layoutPreset,
  onTabChange,
  onLayoutChange,
  status,
  bili,
  onRefresh,
  onCancel,
  onOpenBiliModal,
  onOpenSettings,
  onOpenCosts,
  draftCount,
  notamCount,
}) => {
  const tabs: { id: ActiveTab; label: string; icon: React.ReactNode; count?: number }[] = [
    { id: 'workbench', label: '工作台', icon: <Newspaper className="w-3.5 h-3.5" /> },
    { id: 'launches', label: '发射日程', icon: <Rocket className="w-3.5 h-3.5" /> },
    { id: 'notams', label: '航警全图', icon: <MapIcon className="w-3.5 h-3.5" />, count: notamCount || undefined },
    { id: 'sources', label: '频道与源', icon: <Radio className="w-3.5 h-3.5" /> },
    { id: 'drafts', label: '草稿与发布', icon: <FileText className="w-3.5 h-3.5" />, count: draftCount || undefined },
  ]

  const presets: { id: LayoutPreset; label: string; icon: React.ReactNode; title: string }[] = [
    { id: 'terminal', label: '全能终端', icon: <LayoutGrid className="w-3.5 h-3.5" />, title: '快捷键 1：筛选 + 情报流 + 实时雷达 + 创作台' },
    { id: 'focus', label: '专注扫盲', icon: <Columns2 className="w-3.5 h-3.5" />, title: '快捷键 2：筛选 + 宽幅情报流' },
    { id: 'compose', label: '创作发稿', icon: <Columns3 className="w-3.5 h-3.5" />, title: '快捷键 3：情报流 + 宽幅 B站创作台' },
  ]

  const isRunning = !!status?.is_running
  const stageLabel = STAGE_LABELS[status?.stage || ''] || '同步中'

  return (
    <header className="h-[48px] shrink-0 monet-bar px-3.5 flex items-center justify-between gap-3 select-none z-30">
      {/* Brand + Tabs */}
      <div className="flex items-center gap-4 min-w-0">
        <div className="flex items-center gap-2 shrink-0">
          <div className="w-7 h-7 rounded-[7px] bg-[#4663AC] text-white flex items-center justify-center">
            <Rocket className="w-3.5 h-3.5" />
          </div>
          <span className="text-[14px] font-semibold tracking-tight text-[#182230]">AutoSpaceNews</span>
        </div>

        <nav className="flex items-center gap-0.5 overflow-x-auto" aria-label="主视图">
          {tabs.map((t) => {
            const active = activeTab === t.id
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => onTabChange(t.id)}
                className={`px-2.5 py-1 rounded-[7px] text-[13px] font-medium flex items-center gap-1.5 crisp-transition whitespace-nowrap ${
                  active
                    ? 'bg-[#EBF0F9] text-[#4663AC]'
                    : 'text-[#445368] hover:text-[#182230] hover:bg-[#EDF2F7]'
                }`}
              >
                {t.icon}
                <span>{t.label}</span>
                {t.count ? <span className="tabular-nums text-[#62738A]">({t.count})</span> : null}
              </button>
            )
          })}
        </nav>

        {/* Multi-pane Layout Presets (Visible on Workbench) */}
        {activeTab === 'workbench' && (
          <div className="hidden lg:flex items-center gap-0.5 pl-3 ml-1 border-l border-[#DCE4EE]">
            {presets.map((p) => {
              const active = layoutPreset === p.id
              return (
                <button
                  key={p.id}
                  type="button"
                  title={p.title}
                  onClick={() => onLayoutChange(p.id)}
                  className={`px-2.5 py-1 rounded-[7px] text-[13px] flex items-center gap-1 crisp-transition ${
                    active
                      ? 'bg-[#182230] text-white font-medium'
                      : 'text-[#445368] hover:bg-[#EDF2F7]'
                  }`}
                >
                  {p.icon}
                  <span>{p.label}</span>
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* Right Status & Actions */}
      <div className="flex items-center gap-2 shrink-0">
        {/* Off-peak & Schedule Indicator */}
        <button
          type="button"
          onClick={onOpenSettings}
          className={`hidden xl:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[7px] text-[13px] tabular-nums border crisp-transition ${
            status?.is_offpeak
              ? 'bg-[#E9F3EE] border-[#C5DFD2] text-[#3F7D63] font-medium'
              : 'bg-[#F4F7FA] border-[#DCE4EE] text-[#445368] hover:border-[#C5D2E0]'
          }`}
          title="点击调整早晚定时刷新时间（北京时间 00:30–08:30 为 DeepSeek 谷价 5 折时段）"
        >
          <Clock className="w-3.5 h-3.5" />
          {status?.is_offpeak ? (
            <span>谷价 5折时段</span>
          ) : (
            <span>下次定时 {status?.next_run || '07:30 / 20:30'}</span>
          )}
        </button>

        {isRunning ? (
          <div className="flex items-center gap-1.5">
            <span className="inline-flex items-center gap-1.5 text-[13px] font-medium px-2.5 py-1 rounded-[7px] bg-[#EBF0F9] text-[#4663AC]">
              <Activity className="w-3.5 h-3.5 animate-pulse" />
              {stageLabel}
            </span>
            <button
              type="button"
              onClick={onCancel}
              className="px-2.5 py-1 rounded-[7px] text-[13px] font-medium bg-[#F9ECEF] text-[#B84A5E] hover:bg-rose-100 flex items-center gap-1"
            >
              <Square className="w-3 h-3 fill-current" />
              停止
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onRefresh}
            className="px-3 py-1 rounded-[7px] text-[13px] font-medium bg-[#4663AC] hover:bg-[#375194] text-white flex items-center gap-1.5 crisp-transition"
            title="立即同步（快捷键 R）"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>同步</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenBiliModal}
          className={`px-2.5 py-1 rounded-[7px] text-[13px] font-medium border flex items-center gap-1.5 crisp-transition ${
            bili.logged_in
              ? 'bg-[#FAFCFE] border-[#DCE4EE] text-[#182230] hover:border-[#C5D2E0]'
              : 'bg-[#F4F7FA] border-[#DCE4EE] text-[#445368] hover:text-[#182230]'
          }`}
        >
          {bili.logged_in ? (
            <>
              <UserCheck className="w-3.5 h-3.5 text-[#3F7D63]" />
              <span className="max-w-[84px] truncate">{bili.uname || 'B站已连'}</span>
            </>
          ) : (
            <>
              <UserPlus className="w-3.5 h-3.5" />
              <span>绑定 B站</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenCosts}
          className="p-1.5 rounded-[7px] border border-[#DCE4EE] bg-[#FAFCFE] text-[#445368] hover:text-[#182230] hover:border-[#C5D2E0]"
          aria-label="Token 统计"
          title="Token 统计与费用"
        >
          <BarChart3 className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className="p-1.5 rounded-[7px] border border-[#DCE4EE] bg-[#FAFCFE] text-[#445368] hover:text-[#182230] hover:border-[#C5D2E0] relative"
          aria-label="设置"
          title="AI、定时刷新与中国航警设置"
        >
          <Settings className="w-4 h-4" />
          {status && !status.has_key && (
            <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-[#B8743B]" />
          )}
        </button>
      </div>
    </header>
  )
}
