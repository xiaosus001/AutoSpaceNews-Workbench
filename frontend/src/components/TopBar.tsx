import React from 'react'
import {
  Activity,
  BarChart3,
  FileText,
  Map as MapIcon,
  Moon,
  Newspaper,
  Radio,
  RefreshCw,
  Rocket,
  Settings,
  Square,
  Sun,
  UserCheck,
  UserPlus,
} from 'lucide-react'
import type { ActiveTab, BiliAccount, UpdateStatus } from '../types'

interface Props {
  activeTab: ActiveTab
  onTabChange: (tab: ActiveTab) => void
  status: UpdateStatus | null
  bili: BiliAccount
  theme: 'dark' | 'light'
  onToggleTheme: () => void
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
  ai_processing: 'AI 并发提炼中',
  extracting_images: '补抓高清配图',
  saving: '去重入库中',
}

export const TopBar: React.FC<Props> = ({
  activeTab,
  onTabChange,
  status,
  bili,
  theme,
  onToggleTheme,
  onRefresh,
  onCancel,
  onOpenBiliModal,
  onOpenSettings,
  onOpenCosts,
  draftCount,
  notamCount,
}) => {
  const tabs: { id: ActiveTab; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: 'workbench', label: '资讯工作台', icon: <Newspaper className="w-4 h-4" /> },
    { id: 'launches', label: '发射日程', icon: <Rocket className="w-4 h-4" /> },
    { id: 'notams', label: '航警地图', icon: <MapIcon className="w-4 h-4" />, badge: notamCount || undefined },
    { id: 'sources', label: '频道与源', icon: <Radio className="w-4 h-4" /> },
    { id: 'drafts', label: '草稿与发布', icon: <FileText className="w-4 h-4" />, badge: draftCount || undefined },
  ]

  const isRunning = !!status?.is_running
  const stageLabel = STAGE_LABELS[status?.stage || ''] || '同步中'

  return (
    <header
      className="h-14 shrink-0 border-b px-4 flex items-center justify-between gap-3 select-none z-20"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
    >
      {/* Left Brand + Navigation */}
      <div className="flex items-center gap-4 min-w-0">
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="w-8 h-8 rounded-lg flex items-center justify-center bg-sky-500/15 border border-sky-400/35 text-sky-400">
            <Rocket className="w-4 h-4" />
          </div>
          <div className="leading-tight hidden sm:block">
            <div className="text-sm font-bold tracking-wide flex items-center gap-1.5">
              <span>ASN</span>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-400 border border-sky-400/30">
                2.0
              </span>
            </div>
            <div className="text-[10px] font-mono tracking-wider uppercase" style={{ color: 'var(--text-muted)' }}>
              MISSION WORKBENCH
            </div>
          </div>
        </div>

        <nav className="flex items-center gap-1 overflow-x-auto">
          {tabs.map((t) => {
            const active = activeTab === t.id
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => onTabChange(t.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-sky-500/15 text-sky-400 border border-sky-400/35'
                    : 'border border-transparent hover:bg-slate-500/10'
                }`}
                style={active ? undefined : { color: 'var(--text-secondary)' }}
              >
                {t.icon}
                <span>{t.label}</span>
                {t.badge ? (
                  <span className="ml-0.5 text-[10px] font-mono px-1.5 py-0.2 rounded-full bg-amber-500/20 text-amber-400">
                    {t.badge}
                  </span>
                ) : null}
              </button>
            )
          })}
        </nav>
      </div>

      {/* Right Telemetry & Actions */}
      <div className="flex items-center gap-2 shrink-0">
        {isRunning ? (
          <div className="flex items-center gap-1.5">
            <span className="hidden md:inline-flex items-center gap-1.5 text-xs font-mono px-2.5 py-1 rounded-lg bg-sky-500/15 text-sky-400 border border-sky-400/30">
              <Activity className="w-3.5 h-3.5 animate-pulse" />
              {stageLabel}
            </span>
            <button
              type="button"
              onClick={onCancel}
              className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-rose-500/15 text-rose-400 border border-rose-500/35 hover:bg-rose-500/25 flex items-center gap-1"
            >
              <Square className="w-3 h-3 fill-current" />
              停止
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onRefresh}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold flex items-center gap-1.5 transition-colors"
            title="抓取最新资讯、发射日程与航警落区"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>同步更新</span>
          </button>
        )}

        {/* Bilibili Account Pill */}
        <button
          type="button"
          onClick={onOpenBiliModal}
          className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border flex items-center gap-1.5 transition-colors ${
            bili.logged_in
              ? 'bg-pink-500/12 border-pink-400/35 text-pink-400 hover:bg-pink-500/20'
              : 'border-slate-500/30 hover:bg-slate-500/10'
          }`}
          style={bili.logged_in ? undefined : { color: 'var(--text-secondary)' }}
          title="管理哔哩哔哩发布账号"
        >
          {bili.logged_in ? (
            <>
              <UserCheck className="w-3.5 h-3.5" />
              <span className="max-w-[90px] truncate">{bili.uname || 'B站已绑定'}</span>
            </>
          ) : (
            <>
              <UserPlus className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">绑定 B站</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenCosts}
          className="p-1.5 rounded-lg border hover:bg-slate-500/10 transition-colors"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
          title="AI Token 开销统计"
        >
          <BarChart3 className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className="p-1.5 rounded-lg border hover:bg-slate-500/10 transition-colors relative"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
          title="AI 模型、代理与刷新设置"
        >
          <Settings className="w-4 h-4" />
          {status && !status.has_key && (
            <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-amber-400 ring-2 ring-slate-900" />
          )}
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          className="p-1.5 rounded-lg border hover:bg-slate-500/10 transition-colors"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
          title={theme === 'dark' ? '切换浅色模式' : '切换深空暗色模式'}
        >
          {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>
      </div>
    </header>
  )
}
