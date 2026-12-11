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
  if (!iso) return 'TBD'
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
  return `${sign}${d > 0 ? `${d}d ` : ''}${pad(h)}:${pad(m)}:${pad(s)}`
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
      onToast(`已从 Launch Library 2 同步 ${res.count} 场全球火箭发射日程`, 'success')
    } catch (e: any) {
      onToast(e.message || '刷新发射日程失败', 'error')
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <div className="flex-1 overflow-y-auto p-5 mc-grid-bg">
      <div className="max-w-7xl mx-auto space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h2 className="text-base font-bold flex items-center gap-2">
              <Rocket className="w-4 h-4 text-sky-400" />
              全球火箭发射日程（Launch Library 2）
            </h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
              实时倒计时 + 任务高清图 + 发射场坐标，支持一键载入 B站创作台生成发射预告
            </p>
          </div>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-sky-500 hover:bg-sky-400 text-slate-950 flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            立即拉取发射日程
          </button>
        </div>

        {launches.length === 0 ? (
          <div
            className="rounded-2xl border border-dashed p-12 text-center space-y-3"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
          >
            <CalendarClock className="w-9 h-9 mx-auto opacity-40" />
            <div className="text-sm">尚未同步全球发射日程</div>
            <button
              type="button"
              onClick={handleRefresh}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-sky-500 text-slate-950"
            >
              点击拉取 Launch Library 2
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {launches.map((ln) => (
              <div
                key={ln.id}
                className="rounded-2xl border overflow-hidden flex flex-col transition-all hover:border-sky-400/45"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="relative h-44 bg-slate-900 overflow-hidden">
                  {ln.image_url ? (
                    <img src={mediaUrl(ln.image_url)} alt={ln.name} loading="lazy" className="w-full h-full object-cover" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-slate-600">
                      <Rocket className="w-10 h-10" />
                    </div>
                  )}
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/90 via-slate-950/50 to-transparent p-3 flex items-end justify-between">
                    <span className="font-mono text-sm font-bold text-amber-300 tracking-wide">
                      {formatCountdown(ln.net, nowMs)}
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/20 text-emerald-300 border border-emerald-400/35">
                      {ln.status_abbrev || ln.status_name || 'TBD'}
                    </span>
                  </div>
                </div>

                <div className="p-3.5 flex-1 flex flex-col gap-2">
                  <div className="text-sm font-semibold leading-snug">{ln.name}</div>
                  <div className="text-[11px] font-mono flex items-center gap-2 flex-wrap" style={{ color: 'var(--text-secondary)' }}>
                    <span className="px-1.5 py-0.5 rounded bg-sky-500/12 text-sky-400">{ln.provider}</span>
                    {ln.orbit && <span className="px-1.5 py-0.5 rounded bg-slate-500/15">{ln.orbit}</span>}
                  </div>
                  <div className="text-xs flex items-start gap-1.5" style={{ color: 'var(--text-muted)' }}>
                    <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5 text-sky-400" />
                    <span>{ln.pad_name} · {ln.location_name}</span>
                  </div>
                  {ln.mission_desc && (
                    <p className="text-xs line-clamp-3 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                      {ln.mission_desc}
                    </p>
                  )}

                  <div className="mt-auto pt-2.5 border-t flex items-center justify-between gap-2" style={{ borderColor: 'var(--border-subtle)' }}>
                    <span className="text-[10px] font-mono" style={{ color: 'var(--text-muted)' }}>
                      NET: {ln.net ? new Date(ln.net).toLocaleString('zh-CN') : '待定'}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {ln.webcast_url && (
                        <a
                          href={ln.webcast_url}
                          target="_blank"
                          rel="noreferrer"
                          className="p-1.5 rounded-lg border hover:border-sky-400"
                          style={{ borderColor: 'var(--border-subtle)' }}
                          title="观看官方直播"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => onLoadLaunchToStudio(ln)}
                        className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-pink-500/15 text-pink-400 border border-pink-400/35 hover:bg-pink-500/25 flex items-center gap-1"
                      >
                        <Send className="w-3 h-3" />
                        做发射预告
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
