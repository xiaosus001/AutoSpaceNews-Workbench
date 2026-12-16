import React from 'react'
import {
  Activity,
  BarChart3,
  Clock,
  Columns2,
  Columns3,
  FileText,
  Layers,
  LayoutGrid,
  Map as MapIcon,
  Newspaper,
  Radio,
  RefreshCw,
  Rocket,
  Settings,
  ShieldCheck,
  Square,
  Table2,
  UserCheck,
  UserPlus,
  Zap,
} from 'lucide-react'
import type { ActiveTab, BiliAccount, FeishuStatus, LayoutPreset, UpdateStatus } from '../types'

interface Props {
  activeTab: ActiveTab
  layoutPreset: LayoutPreset
  onTabChange: (tab: ActiveTab) => void
  onLayoutChange: (preset: LayoutPreset) => void
  status: UpdateStatus | null
  bili: BiliAccount
  feishu: FeishuStatus
  onRefresh: () => void
  onCancel: () => void
  onOpenBiliModal: () => void
  onOpenFeishuModal: () => void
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
  feishu,
  onRefresh,
  onCancel,
  onOpenBiliModal,
  onOpenFeishuModal,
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
    { id: 'slides', label: 'PPT 工坊', icon: <Layers className="w-3.5 h-3.5" /> },
  ]

  const presets: { id: LayoutPreset; label: string; icon: React.ReactNode; title: string }[] = [
    { id: 'terminal', label: '全能终端', icon: <LayoutGrid className="w-3.5 h-3.5" />, title: '快捷键 1：筛选 + 情报流 + 实时雷达 + 创作台' },
    { id: 'focus', label: '专注扫盲', icon: <Columns2 className="w-3.5 h-3.5" />, title: '快捷键 2：筛选 + 宽幅情报流' },
    { id: 'compose', label: '创作发稿', icon: <Columns3 className="w-3.5 h-3.5" />, title: '快捷键 3：情报流 + 宽幅 B站创作台' },
  ]

  const isRunning = !!status?.is_running
  const stageLabel = STAGE_LABELS[status?.stage || ''] || '同步中'

  return (
    <header className="h-[48px] shrink-0 monet-bar px-2.5 lg:px-3.5 flex items-center justify-between gap-2 select-none z-30 overflow-hidden">
      {/* Brand + Tabs */}
      <div className="flex items-center gap-2 lg:gap-3 min-w-0 flex-1 overflow-hidden">
        <div className="flex items-center gap-2 shrink-0">
          <div className="w-7 h-7 rounded-[7px] bg-[#3B6E52] text-white flex items-center justify-center">
            <Rocket className="w-3.5 h-3.5" />
          </div>
          <span className="hidden md:inline text-[14px] font-semibold tracking-tight text-[#1B241E]">AutoSpaceNews</span>
        </div>

        <nav className="flex items-center gap-0.5 min-w-0 overflow-hidden" aria-label="主视图">
          {tabs.map((t) => {
            const active = activeTab === t.id
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => onTabChange(t.id)}
                title={t.label}
                aria-label={t.label}
                className={`px-1.5 sm:px-2 lg:px-2.5 py-1 rounded-[7px] text-[12px] lg:text-[13px] font-medium flex items-center gap-1 crisp-transition whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-[#D5E2D5] text-[#3B6E52]'
                    : 'text-[#46544A] hover:text-[#1B241E] hover:bg-[#E1E9E1]'
                }`}
              >
                {t.icon}
                <span className="hidden sm:inline">{t.label}</span>
                {t.count ? <span className="tabular-nums text-[#6C7B70]">({t.count})</span> : null}
              </button>
            )
          })}
        </nav>

        {/* Multi-pane Layout Presets (Visible on wide Workbench >= 1280px) */}
        {activeTab === 'workbench' && (
          <div className="hidden xl:flex items-center gap-0.5 pl-2.5 ml-0.5 border-l border-[#D4DDD4] shrink-0">
            {presets.map((p) => {
              const active = layoutPreset === p.id
              return (
                <button
                  key={p.id}
                  type="button"
                  title={p.title}
                  onClick={() => onLayoutChange(p.id)}
                  className={`px-2 py-1 rounded-[7px] text-[12px] flex items-center gap-1 crisp-transition whitespace-nowrap ${
                    active
                      ? 'bg-[#1B241E] text-white font-medium'
                      : 'text-[#46544A] hover:bg-[#E1E9E1]'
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
      <div className="flex items-center gap-1.5 shrink-0">
        {/* AI Budget Mode Pill (Always visible on >= md, clickable to Settings) */}
        <button
          type="button"
          onClick={onOpenSettings}
          title={
            (status?.ai_budget_mode || 'low_limit') === 'low_limit'
              ? `低限度消耗模式：中文源 0 Token，外媒仅极速翻译标题与简略概要，重度改写/400字/PPT 手动触发（今日已用 ¥${(status?.today_cost_cny ?? 0).toFixed(4)}）。点击前往设置切换`
              : `高限度全自动模式：后台同步自动调用 AI 过滤与翻译（今日已用 ¥${(status?.today_cost_cny ?? 0).toFixed(4)} / 熔断上限 ¥${(status?.daily_cost_limit_cny ?? 0.5).toFixed(2)}）。点击前往设置切换`
          }
          className={`inline-flex items-center gap-1 px-2 py-1 rounded-[7px] text-[12px] font-medium border crisp-transition whitespace-nowrap ${
            (status?.ai_budget_mode || 'low_limit') === 'low_limit'
              ? 'bg-[#D5E2D5] border-[#B4CBB4] text-[#2F6B4F] hover:border-[#96B59A]'
              : 'bg-[#D5E2D5] border-[#BCC9BC] text-[#3B6E52] hover:border-[#9BB5A2]'
          }`}
        >
          {(status?.ai_budget_mode || 'low_limit') === 'low_limit' ? (
            <>
              <ShieldCheck className="w-3.5 h-3.5" />
              <span className="hidden md:inline">低耗模式</span>
            </>
          ) : (
            <>
              <Zap className="w-3.5 h-3.5" />
              <span className="hidden md:inline">全自动 AI</span>
            </>
          )}
        </button>

        {/* Off-peak & Schedule Indicator */}
        <button
          type="button"
          onClick={onOpenSettings}
          className={`hidden 2xl:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[7px] text-[12px] tabular-nums border crisp-transition whitespace-nowrap ${
            status?.is_offpeak
              ? 'bg-[#D5E2D5] border-[#B4CBB4] text-[#2F6B4F] font-medium'
              : 'bg-[#F1F4F1] border-[#D4DDD4] text-[#46544A] hover:border-[#BCC9BC]'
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
          <div className="flex items-center gap-1">
            <span className="inline-flex items-center gap-1 text-[12px] font-medium px-2 py-1 rounded-[7px] bg-[#D5E2D5] text-[#3B6E52] whitespace-nowrap">
              <Activity className="w-3.5 h-3.5 animate-pulse" />
              <span className="hidden md:inline">{stageLabel}</span>
            </span>
            <button
              type="button"
              onClick={onCancel}
              aria-label="停止同步"
              className="px-2 py-1 rounded-[7px] text-[12px] font-medium bg-[#F5E6E9] text-[#B24A5C] hover:bg-rose-100 flex items-center gap-1"
            >
              <Square className="w-3 h-3 fill-current" />
              <span className="hidden sm:inline">停止</span>
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onRefresh}
            aria-label="立即同步"
            className="px-2.5 py-1 rounded-[7px] text-[12px] lg:text-[13px] font-medium bg-[#3B6E52] hover:bg-[#2D5840] text-white flex items-center gap-1 crisp-transition whitespace-nowrap"
            title="立即同步（快捷键 R）"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">同步</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenFeishuModal}
          aria-label="绑定飞书"
          title={feishu.logged_in ? `飞书已绑定：${feishu.user_name}` : '绑定个人飞书多维表格'}
          className={`px-2 py-1 rounded-[7px] text-[12px] lg:text-[13px] font-medium border flex items-center gap-1 crisp-transition whitespace-nowrap ${
            feishu.logged_in
              ? 'bg-[#D5E2D5] border-[#B4CBB4] text-[#2F6B4F]'
              : 'bg-[#F1F4F1] border-[#D4DDD4] text-[#46544A] hover:text-[#1B241E]'
          }`}
        >
          <Table2 className="w-3.5 h-3.5" />
          <span className="hidden lg:inline max-w-[68px] truncate">{feishu.logged_in ? (feishu.user_name || '飞书已连') : '飞书'}</span>
        </button>

        <button
          type="button"
          onClick={onOpenBiliModal}
          aria-label="绑定 B站"
          className={`px-2 py-1 rounded-[7px] text-[12px] lg:text-[13px] font-medium border flex items-center gap-1 crisp-transition whitespace-nowrap ${
            bili.logged_in
              ? 'bg-[#FAFBF9] border-[#D4DDD4] text-[#1B241E] hover:border-[#BCC9BC]'
              : 'bg-[#F1F4F1] border-[#D4DDD4] text-[#46544A] hover:text-[#1B241E]'
          }`}
        >
          {bili.logged_in ? (
            <>
              <UserCheck className="w-3.5 h-3.5 text-[#2F6B4F]" />
              <span className="hidden md:inline max-w-[76px] truncate">{bili.uname || 'B站已连'}</span>
            </>
          ) : (
            <>
              <UserPlus className="w-3.5 h-3.5" />
              <span className="hidden md:inline">绑定 B站</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenCosts}
          className="p-1.5 rounded-[7px] border border-[#D4DDD4] bg-[#FAFBF9] text-[#46544A] hover:text-[#1B241E] hover:border-[#BCC9BC]"
          aria-label="Token 统计"
          title="Token 统计与费用"
        >
          <BarChart3 className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className="p-1.5 rounded-[7px] border border-[#D4DDD4] bg-[#FAFBF9] text-[#46544A] hover:text-[#1B241E] hover:border-[#BCC9BC] relative"
          aria-label="设置"
          title="AI、定时刷新与中国航警设置"
        >
          <Settings className="w-4 h-4" />
          {status && !status.has_key && (
            <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-[#A36733]" />
          )}
        </button>
      </div>
    </header>
  )
}
