import React from 'react'
import {
  Activity,
  BarChart3,
  FileText,
  Map as MapIcon,
  Newspaper,
  PanelRight,
  Radio,
  RefreshCw,
  Rocket,
  Settings,
  Square,
  UserCheck,
  UserPlus,
} from 'lucide-react'
import type { ActiveTab, BiliAccount, UpdateStatus } from '../types'

interface Props {
  activeTab: ActiveTab
  onTabChange: (tab: ActiveTab) => void
  status: UpdateStatus | null
  bili: BiliAccount
  studioOpen: boolean
  studioItemCount: number
  onToggleStudio: () => void
  onRefresh: () => void
  onCancel: () => void
  onOpenBiliModal: () => void
  onOpenSettings: () => void
  onOpenCosts: () => void
  draftCount: number
  notamCount: number
}

const STAGE_LABELS: Record<string, string> = {
  fetching: '抓取多源中',
  ai_processing: 'AI 提炼中',
  extracting_images: '补抓配图中',
  saving: '去重入库中',
}

export const TopBar: React.FC<Props> = ({
  activeTab,
  onTabChange,
  status,
  bili,
  studioOpen,
  studioItemCount,
  onToggleStudio,
  onRefresh,
  onCancel,
  onOpenBiliModal,
  onOpenSettings,
  onOpenCosts,
  draftCount,
  notamCount,
}) => {
  const tabs: { id: ActiveTab; label: string; icon: React.ReactNode; count?: number }[] = [
    { id: 'workbench', label: '资讯', icon: <Newspaper className="w-4 h-4" /> },
    { id: 'launches', label: '发射日程', icon: <Rocket className="w-4 h-4" /> },
    { id: 'notams', label: '航警地图', icon: <MapIcon className="w-4 h-4" />, count: notamCount || undefined },
    { id: 'sources', label: '频道与源', icon: <Radio className="w-4 h-4" /> },
    { id: 'drafts', label: '草稿与发布', icon: <FileText className="w-4 h-4" />, count: draftCount || undefined },
  ]

  const isRunning = !!status?.is_running
  const stageLabel = STAGE_LABELS[status?.stage || ''] || '同步中'

  return (
    <header className="h-[58px] shrink-0 glass-bar px-5 flex items-center justify-between gap-4 select-none z-30">
      {/* Brand + Primary Navigation */}
      <div className="flex items-center gap-6 min-w-0">
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="w-8 h-8 rounded-[10px] bg-[#1D4ED8] text-white flex items-center justify-center shadow-sm">
            <Rocket className="w-4 h-4" />
          </div>
          <span className="text-[15px] font-semibold tracking-tight text-slate-900">AutoSpaceNews</span>
        </div>

        <nav className="flex items-center gap-1 overflow-x-auto" aria-label="主导航">
          {tabs.map((t) => {
            const active = activeTab === t.id
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => onTabChange(t.id)}
                className={`px-3 py-1.5 rounded-[10px] text-[13px] font-medium flex items-center gap-1.5 crisp-transition whitespace-nowrap ${
                  active
                    ? 'bg-white/90 text-[#1D4ED8] shadow-sm ring-1 ring-slate-900/5'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-white/45'
                }`}
              >
                {t.icon}
                <span>{t.label}</span>
                {t.count ? (
                  <span className="text-[13px] tabular-nums text-slate-500">({t.count})</span>
                ) : null}
              </button>
            )
          })}
        </nav>
      </div>

      {/* Right Actions */}
      <div className="flex items-center gap-2 shrink-0">
        {isRunning ? (
          <div className="flex items-center gap-2">
            <span className="hidden md:inline-flex items-center gap-1.5 text-[13px] font-medium px-3 py-1.5 rounded-[10px] bg-white/75 text-[#1D4ED8] border border-white/90">
              <Activity className="w-3.5 h-3.5 animate-pulse" />
              {stageLabel}
            </span>
            <button
              type="button"
              onClick={onCancel}
              className="px-3 py-1.5 rounded-[10px] text-[13px] font-medium bg-rose-50 text-[#BE123C] border border-rose-200 hover:bg-rose-100 flex items-center gap-1.5 crisp-transition"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              停止
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onRefresh}
            className="px-3.5 py-1.5 rounded-[10px] text-[13px] font-medium bg-[#1D4ED8] hover:bg-[#1E40AF] text-white shadow-sm flex items-center gap-1.5 crisp-transition"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>同步更新</span>
          </button>
        )}

        {activeTab === 'workbench' && (
          <button
            type="button"
            onClick={onToggleStudio}
            className={`px-3 py-1.5 rounded-[10px] text-[13px] font-medium flex items-center gap-1.5 crisp-transition border ${
              studioOpen
                ? 'bg-white/95 text-[#1D4ED8] border-blue-200 shadow-sm'
                : 'bg-white/55 text-slate-700 border-white/80 hover:bg-white/80'
            }`}
          >
            <PanelRight className="w-4 h-4" />
            <span>B站创作台</span>
            {studioItemCount > 0 && (
              <span className="tabular-nums text-[13px] text-[#1D4ED8] font-semibold">· {studioItemCount}</span>
            )}
          </button>
        )}

        <button
          type="button"
          onClick={onOpenBiliModal}
          className={`px-3 py-1.5 rounded-[10px] text-[13px] font-medium border flex items-center gap-1.5 crisp-transition ${
            bili.logged_in
              ? 'bg-white/80 border-white text-slate-800 hover:bg-white'
              : 'bg-white/55 border-white/80 text-slate-600 hover:bg-white/80'
          }`}
        >
          {bili.logged_in ? (
            <>
              <UserCheck className="w-4 h-4 text-[#047857]" />
              <span className="max-w-[96px] truncate">{bili.uname || 'B站已绑定'}</span>
            </>
          ) : (
            <>
              <UserPlus className="w-4 h-4" />
              <span className="hidden sm:inline">绑定 B站</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenCosts}
          className="p-2 rounded-[10px] bg-white/55 border border-white/80 text-slate-600 hover:text-slate-900 hover:bg-white/85 crisp-transition"
          aria-label="Token 用量统计"
          title="Token 用量统计"
        >
          <BarChart3 className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className="p-2 rounded-[10px] bg-white/55 border border-white/80 text-slate-600 hover:text-slate-900 hover:bg-white/85 crisp-transition relative"
          aria-label="模型与系统设置"
          title="模型与系统设置"
        >
          <Settings className="w-4 h-4" />
          {status && !status.has_key && (
            <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-[#B45309]" />
          )}
        </button>
      </div>
    </header>
  )
}
