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
  const [brokenImgs, setBrokenImgs] = useState<Record<string, boolean>>({})

  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [])

  const sortedLaunches = [...launches].sort((a, b) => {
    const ta = Date.parse(a.net || '')
    const tb = Date.parse(b.net || '')
    const pastA = !Number.isNaN(ta) && ta < nowMs ? 1 : 0
    const pastB = !Number.isNaN(tb) && tb < nowMs ? 1 : 0
    if (pastA !== pastB) return pastA - pastB
    return (Number.isNaN(ta) ? 0 : ta) - (Number.isNaN(tb) ? 0 : tb)
  })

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
    <div className="flex-1 overflow-y-auto p-4">
      <div className="max-w-7xl mx-auto space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <h1 className="text-[17px] font-semibold text-[#24211D]">全球火箭发射日程</h1>
            <p className="text-[13px] text-[#787166]">Launch Library 2 实时倒计时与任务高清图，点击即可生成 B站发射预告</p>
          </div>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="px-3.5 py-1.5 rounded-[7px] text-[13px] font-semibold bg-[#4E5D78] hover:bg-[#3D4B63] text-white flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            刷新日程
          </button>
        </div>

        {launches.length === 0 ? (
          <div className="monet-pane p-12 text-center space-y-3 text-[#787166]">
            <CalendarClock className="w-8 h-8 mx-auto opacity-45" />
            <div className="text-[14px]">尚未同步发射日程</div>
            <button type="button" onClick={handleRefresh} className="px-4 py-1.5 rounded-[7px] text-[13px] font-semibold bg-[#4E5D78] text-white">
              立即拉取
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
            {sortedLaunches.map((ln) => {
              const targetMs = Date.parse(ln.net || '')
              const isPast = !Number.isNaN(targetMs) && targetMs < nowMs
              return (
              <article key={ln.id} className="monet-pane overflow-hidden flex flex-col">
                <div className="relative aspect-[16/9] bg-[#E2DCD0] overflow-hidden">
                  {ln.image_url && !brokenImgs[ln.id] ? (
                    <img
                      src={mediaUrl(ln.image_url)}
                      alt={ln.name}
                      loading="lazy"
                      onError={() => setBrokenImgs((prev) => ({ ...prev, [ln.id]: true }))}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-[#787166]">
                      <Rocket className="w-9 h-9" />
                    </div>
                  )}
                  <div className="absolute inset-x-0 bottom-0 bg-[#24211D]/80 px-3.5 py-2 flex items-center justify-between">
                    <span className="text-[14px] font-semibold tabular-nums text-white">{formatCountdown(ln.net, nowMs)}</span>
                    <span className={`text-[12px] font-medium px-2 py-0.5 rounded-[5px] ${isPast ? 'bg-[#A66332] text-white' : 'bg-[#4E5D78] text-white'}`}>
                      {isPast ? '已过窗口 · 待同步' : (ln.status_abbrev || ln.status_name || '待定')}
                    </span>
                  </div>
                </div>

                <div className="p-3.5 flex-1 flex flex-col gap-1.5">
                  <h2 className="text-[15px] font-semibold text-[#24211D] leading-snug">{ln.name}</h2>
                  <div className="text-[13px] text-[#544E45]">{ln.provider}{ln.orbit ? ` · ${ln.orbit}` : ''}</div>
                  <div className="text-[13px] text-[#787166] flex items-start gap-1">
                    <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#4E5D78]" />
                    <span>{ln.pad_name} · {ln.location_name}</span>
                  </div>
                  {ln.mission_desc && <p className="text-[13px] text-[#544E45] line-clamp-3 leading-relaxed">{ln.mission_desc}</p>}
                  <div className="mt-auto pt-2.5 border-t border-[#D8D1C4] flex items-center justify-between gap-2">
                    <span className="text-[13px] tabular-nums text-[#787166]">
                      {ln.net ? new Date(ln.net).toLocaleString('zh-CN') : '待定'}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {ln.webcast_url && (
                        <a href={ln.webcast_url} target="_blank" rel="noreferrer" className="p-1.5 rounded-[6px] text-[#544E45] hover:text-[#4E5D78] hover:bg-[#E4E8EE]">
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => onLoadLaunchToStudio(ln)}
                        className="px-2.5 py-1 rounded-[7px] text-[13px] font-medium bg-[#E4E8EE] text-[#4E5D78] hover:bg-[#4E5D78] hover:text-white flex items-center gap-1 crisp-transition"
                      >
                        <Send className="w-3 h-3" />
                        发射预告
                      </button>
                    </div>
                  </div>
                </div>
              </article>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
