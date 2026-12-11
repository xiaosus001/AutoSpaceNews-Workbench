import React, { useEffect, useState } from 'react'
import { CalendarClock, ExternalLink, MapPin, RefreshCw, Rocket, Send } from 'lucide-react'
import { api, mediaUrl } from '../api'
import type { LaunchItem } from '../types'

interface Props {
  launches: LaunchItem[]
  onReload: () => Promise<void>
  onLoadLaunchToStudio: (launch: LaunchItem) => void
  onToast: (msg: string, type?: 'info' | 'success' | 'error') => void
}

function formatCountdown(iso: string, nowMs: number): string {
  if (!iso) return '待定'
  const target = Date.parse(iso)
  if (Number.isNaN(target)) return iso
  const diff = target - nowMs
  const sign = diff >= 0 ? 'T-' : 'T+'
  const abs = Math.abs(diff) / 1000
  const d = Math.floor(abs / 86400)
  const h = Math.floor((abs % 86400) / 3600)
  const m = Math.floor((abs % 3600) / 60)
  const s = Math.floor(abs % 60)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${sign}${d > 0 ? `${d}天 ` : ''}${pad(h)}:${pad(m)}:${pad(s)}`
}

export const LaunchesView: React.FC<Props> = ({ launches, onReload, onLoadLaunchToStudio, onToast }) => {
  const [refreshing, setRefreshing] = useState(false)
  const [nowMs, setNowMs] = useState(Date.now())

  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [])

  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      const res = await api.refreshLaunches()
      await onReload()
      onToast(`已同步 ${res.count} 场全球发射日程`, 'success')
    } catch (e: any) {
      onToast(e.message || '刷新发射日程失败', 'error')
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-6xl mx-auto space-y-5">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h1 className="text-[19px] font-semibold text-slate-900">全球火箭发射日程</h1>
            <p className="text-[13px] text-slate-600 mt-0.5">
              数据来自 Launch Library 2，支持一键载入 B站创作台生成发射预告
            </p>
          </div>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="px-4 py-2 rounded-[10px] text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white shadow-sm flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            刷新发射日程
          </button>
        </div>

        {launches.length === 0 ? (
          <div className="glass-panel rounded-[20px] p-14 text-center space-y-3 text-slate-600">
            <CalendarClock className="w-9 h-9 mx-auto opacity-45" />
            <div className="text-[14px]">尚未同步全球发射日程</div>
            <button
              type="button"
              onClick={handleRefresh}
              className="px-4 py-2 rounded-[10px] text-[13px] font-semibold bg-[#1D4ED8] text-white"
            >
              立即拉取
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
            {launches.map((ln) => (
              <article key={ln.id} className="glass-panel rounded-[18px] overflow-hidden flex flex-col">
                <div className="relative aspect-[16/10] bg-slate-200 overflow-hidden">
                  {ln.image_url ? (
                    <img src={mediaUrl(ln.image_url)} alt={ln.name} loading="lazy" className="w-full h-full object-cover" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-slate-400">
                      <Rocket className="w-10 h-10" />
                    </div>
                  )}
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/75 via-slate-950/35 to-transparent px-4 py-3 flex items-end justify-between">
                    <span className="text-[15px] font-semibold tabular-nums text-white">
                      {formatCountdown(ln.net, nowMs)}
                    </span>
                    <span className="text-[13px] font-medium text-white/95 bg-slate-900/50 backdrop-blur-md px-2 py-0.5 rounded-[7px]">
                      {ln.status_abbrev || ln.status_name || '待定'}
                    </span>
                  </div>
                </div>

                <div className="p-4 flex-1 flex flex-col gap-2">
                  <h2 className="text-[16px] font-semibold text-slate-900 leading-snug">{ln.name}</h2>
                  <div className="text-[13px] text-slate-600">
                    {ln.provider}{ln.orbit ? ` · ${ln.orbit}` : ''}
                  </div>
                  <div className="text-[13px] text-slate-500 flex items-start gap-1.5">
                    <MapPin className="w-4 h-4 shrink-0 mt-0.5 text-[#1D4ED8]" />
                    <span>{ln.pad_name} · {ln.location_name}</span>
                  </div>
                  {ln.mission_desc && (
                    <p className="text-[14px] text-slate-700 line-clamp-3 leading-relaxed">
                      {ln.mission_desc}
                    </p>
                  )}

                  <div className="mt-auto pt-3 border-t border-slate-900/10 flex items-center justify-between gap-2">
                    <span className="text-[13px] tabular-nums text-slate-500">
                      {ln.net ? new Date(ln.net).toLocaleString('zh-CN') : '时间待定'}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {ln.webcast_url && (
                        <a
                          href={ln.webcast_url}
                          target="_blank"
                          rel="noreferrer"
                          className="p-1.5 rounded-[8px] text-slate-600 hover:text-[#1D4ED8] hover:bg-white/80"
                          aria-label="观看直播"
                        >
                          <ExternalLink className="w-4 h-4" />
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => onLoadLaunchToStudio(ln)}
                        className="px-3 py-1.5 rounded-[9px] text-[13px] font-medium bg-[#1D4ED8]/10 text-[#1D4ED8] hover:bg-[#1D4ED8] hover:text-white flex items-center gap-1 crisp-transition"
                      >
                        <Send className="w-3.5 h-3.5" />
                        发射预告
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
