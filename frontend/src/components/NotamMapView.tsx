import React, { useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import { toPng } from 'html-to-image'
import {
  Camera,
  Crosshair,
  Globe2,
  Layers,
  Loader2,
  Orbit,
  PlusCircle,
  RefreshCw,
  Settings,
  Trash2,
} from 'lucide-react'
import { api } from '../api'
import type { LaunchItem, LaunchSite, LiveStation, NotamItem } from '../types'

interface Props {
  notams: NotamItem[]
  launchSites: LaunchSite[]
  launches: LaunchItem[]
  stations: LiveStation[]
  hasChinaFirAuth: boolean
  onReload: () => Promise<void>
  onOpenSettings: () => void
  onSnapshotToStudio: (imgUrl: string, notam: NotamItem | null) => void
  onToast: (msg: string, type?: 'info' | 'success' | 'error') => void
}

const TILE_LAYERS = {
  voyager: {
    name: '标准浅色',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
    attr: '&copy; Esri &amp; Contributors',
  },
  light: {
    name: '极简雾白',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    attr: '&copy; Esri',
  },
  satellite: {
    name: '卫星影像',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attr: '&copy; Esri',
  },
}

const REGIONS = [
  { label: '中国全境', center: [31.5, 108.5] as [number, number], zoom: 4 },
  { label: '文昌/南海', center: [18.2, 114.5] as [number, number], zoom: 6 },
  { label: '西昌内陆', center: [28.0, 106.5] as [number, number], zoom: 6 },
  { label: '美国发射场', center: [34.0, -100.0] as [number, number], zoom: 4 },
  { label: '全球', center: [22.0, 20.0] as [number, number], zoom: 2 },
]

const SAMPLE_MULTI_NOTAM = `A2618/26 NOTAMN
Q) ZGZU/QRDCA/IV/BO/W/000/999/
B) 2612150210 C) 2612150320
E) A TEMPORARY DANGER AREA ESTABLISHED BOUNDED BY:
N275500E1081500-N275500E1091200-N271000E1091200-N271000E1081500
VERTICAL LIMITS: GND-UNL. ROCKET DEBRIS DROP ZONE.

HYDROPAC 3412/26
SOUTH CHINA SEA. ROCKETS.
HAZARDOUS OPERATIONS 160200Z TO 160430Z DEC
IN AREA BOUNDED BY
19-10.0N 113-20.0E, 19-10.0N 114-50.0E,
17-50.0N 114-50.0E, 17-50.0N 113-20.0E.`

const HAZARD_COLORS: Record<string, string> = {
  rocket: '#A36733',
  debris: '#B24A5C',
  splashdown: '#3B6E52',
  airspace: '#556B63',
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export const NotamMapView: React.FC<Props> = ({
  notams,
  launchSites,
  launches,
  stations,
  hasChinaFirAuth,
  onReload,
  onOpenSettings,
  onSnapshotToStudio,
  onToast,
}) => {
  const mapElRef = useRef<HTMLDivElement>(null)
  const mapStageRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const tileRef = useRef<L.TileLayer | null>(null)
  const overlayRef = useRef<L.LayerGroup | null>(null)

  const [baseLayer, setBaseLayer] = useState<'voyager' | 'light' | 'satellite'>('voyager')
  const [showStations, setShowStations] = useState(true)
  const [panelTab, setPanelTab] = useState<'list' | 'parse'>('list')
  const [statusFilter, setStatusFilter] = useState<'unexpired' | 'active' | 'upcoming' | 'expired'>('unexpired')
  const [selectedNotam, setSelectedNotam] = useState<NotamItem | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [capturing, setCapturing] = useState(false)
  const [rawText, setRawText] = useState('')
  const [customTitle, setCustomTitle] = useState('')
  const [parsing, setParsing] = useState(false)

  useEffect(() => {
    if (!mapElRef.current || mapRef.current) return
    const map = L.map(mapElRef.current, {
      center: [30.0, 108.0],
      zoom: 4,
      preferCanvas: true,
      zoomControl: true,
      attributionControl: true,
    })
    const tl = L.tileLayer(TILE_LAYERS.voyager.url, {
      attribution: TILE_LAYERS.voyager.attr,
      crossOrigin: 'anonymous',
      maxZoom: 18,
    }).addTo(map)
    const group = L.layerGroup().addTo(map)

    mapRef.current = map
    tileRef.current = tl
    overlayRef.current = group

    const ro = new ResizeObserver(() => map.invalidateSize())
    ro.observe(mapElRef.current)
    setTimeout(() => map.invalidateSize(), 150)

    return () => {
      ro.disconnect()
      map.remove()
      mapRef.current = null
      tileRef.current = null
      overlayRef.current = null
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (tileRef.current) map.removeLayer(tileRef.current)
    const cfg = TILE_LAYERS[baseLayer]
    tileRef.current = L.tileLayer(cfg.url, {
      attribution: cfg.attr,
      crossOrigin: 'anonymous',
      maxZoom: 18,
    }).addTo(map)
  }, [baseLayer])

  const getTimeStatus = (n: NotamItem): 'active' | 'upcoming' | 'expired' =>
    n.time_status || (n.is_expired ? 'expired' : 'active')

  const visibleNotams = notams.filter((n) => {
    const st = getTimeStatus(n)
    if (statusFilter === 'unexpired') return st !== 'expired'
    return st === statusFilter
  })

  const fitAllActiveNotams = () => {
    const map = mapRef.current
    if (!map) return
    const targetList = visibleNotams.length > 0 ? visibleNotams : notams
    const pts = targetList.flatMap((n) => (n.polygons || []).flat())
    if (pts.length >= 3) {
      map.fitBounds(L.latLngBounds(pts as L.LatLngExpression[]), { padding: [60, 60], maxZoom: 7 })
    } else {
      map.flyTo([30.0, 108.0], 4)
    }
  }

  useEffect(() => {
    const group = overlayRef.current
    const map = mapRef.current
    if (!group || !map) return
    group.clearLayers()

    // 1. Launch sites
    launchSites.forEach((site) => {
      L.circleMarker([site.lat, site.lon], {
        radius: 5.5,
        color: '#ffffff',
        weight: 2,
        fillColor: '#3B6E52',
        fillOpacity: 0.92,
      })
        .bindPopup(
          `<div style="font-size:13px"><strong>${escapeHtml(site.name)}</strong><div style="color:#6C7B70">${escapeHtml(site.country)} · ${site.lat.toFixed(3)}, ${site.lon.toFixed(3)}</div></div>`
        )
        .addTo(group)
    })

    // 2. Upcoming LL2 launches
    launches.slice(0, 15).forEach((ln) => {
      if (ln.lat == null || ln.lon == null) return
      L.circleMarker([ln.lat, ln.lon], {
        radius: 9,
        color: '#2F6B4F',
        weight: 1.5,
        dashArray: '3 3',
        fillColor: '#2F6B4F',
        fillOpacity: 0.14,
      })
        .bindTooltip(`即将发射：${ln.name}`)
        .addTo(group)
    })

    // 3. Live Space Stations (CSS Tiangong + ISS)
    if (showStations) {
      stations.forEach((st) => {
        const color = st.norad_id === 48274 ? '#2F6B4F' : '#556B63'
        // Split track at antimeridian jumps
        let seg: [number, number][] = []
        for (const pt of st.track || []) {
          if (seg.length && Math.abs(pt[1] - seg[seg.length - 1][1]) > 180) {
            if (seg.length >= 2) L.polyline(seg, { color, weight: 1.5, dashArray: '4 4', opacity: 0.65 }).addTo(group)
            seg = [pt]
          } else {
            seg.push(pt)
          }
        }
        if (seg.length >= 2) L.polyline(seg, { color, weight: 1.5, dashArray: '4 4', opacity: 0.65 }).addTo(group)

        L.circleMarker([st.lat, st.lon], {
          radius: 7,
          color: '#ffffff',
          weight: 2,
          fillColor: color,
          fillOpacity: 1,
        })
          .bindTooltip(`${st.name} · ${st.alt_km}km`, { permanent: true, direction: 'right', offset: [8, 0], className: 'notam-map-label' })
          .addTo(group)
      })
    }

    // 4. Active + Upcoming NOTAM / NOTMAR Polygons + Annotated Beacons + Trajectory Line
    visibleNotams.forEach((n) => {
      const tStatus = getTimeStatus(n)
      const isUpcoming = tStatus === 'upcoming'
      const isExpired = tStatus === 'expired'
      const baseColor = HAZARD_COLORS[n.hazard_type] || '#A36733'
      const color = isExpired ? '#7E8F82' : isUpcoming ? '#3B6E52' : baseColor
      const isSelected = selectedNotam?.id === n.id
      const statusBadge = isExpired ? '已过期' : isUpcoming ? '未来预告' : '生效中'
      ;(n.polygons || []).forEach((poly) => {
        if (!poly || poly.length < 3) return
        const layer = L.polygon(poly as L.LatLngExpression[], {
          color: isSelected ? '#1B241E' : color,
          weight: isSelected ? 3 : isUpcoming ? 2 : 2.4,
          dashArray: isUpcoming ? '6 4' : isExpired ? '3 4' : undefined,
          fillColor: color,
          fillOpacity: isSelected ? 0.42 : isExpired ? 0.14 : isUpcoming ? 0.2 : 0.3,
        })
        layer.bindPopup(
          `<div style="font-size:13px;max-width:290px;line-height:1.5">
            <div style="font-weight:600;color:${color}">[${statusBadge}] ${escapeHtml(n.title)}</div>
            ${n.valid_from ? `<div style="margin-top:4px;color:#46544A">窗口：${escapeHtml(n.valid_from)} ~ ${escapeHtml(n.valid_to)}</div>` : ''}
            ${n.nearest_site ? `<div style="margin-top:2px;color:#3B6E52">邻近发射场：${escapeHtml(n.nearest_site)}</div>` : ''}
            <div style="margin-top:6px;font-size:12px;color:#6C7B70;white-space:pre-wrap;max-height:96px;overflow:auto">${escapeHtml((n.raw_text || '').slice(0, 260))}</div>
          </div>`
        )
        layer.on('click', () => setSelectedNotam(n))
        layer.addTo(group)
      })

      if (n.center_lat != null && n.center_lon != null) {
        const icon = L.divIcon({
          className: '',
          iconSize: [14, 14],
          iconAnchor: [7, 7],
          html: isUpcoming || isExpired
            ? `<div class="notam-beacon"><div class="notam-beacon-core" style="background:${color};opacity:${isExpired ? 0.55 : 0.95}"></div></div>`
            : `<div class="notam-beacon"><span class="notam-beacon-ring" style="background:${color}"></span><div class="notam-beacon-core" style="background:${color}"></div></div>`,
        })
        const mapLabel = n.short_label || `${statusBadge} · ${n.code || n.title.slice(0, 18)}`
        L.marker([n.center_lat, n.center_lon], { icon })
          .bindTooltip(mapLabel, {
            permanent: true,
            direction: 'top',
            offset: [0, -10],
            className: 'notam-map-label',
          })
          .on('click', () => focusNotam(n))
          .addTo(group)

        // Dashed estimated trajectory line from nearest launch site
        if (n.nearest_site && !isExpired) {
          const siteName = n.nearest_site.split(' (')[0]
          const matchedSite = launchSites.find((s) => s.name === siteName)
          if (matchedSite) {
            L.polyline(
              [
                [matchedSite.lat, matchedSite.lon],
                [n.center_lat, n.center_lon],
              ],
              { color, weight: 1.8, dashArray: '6 5', opacity: isUpcoming ? 0.55 : 0.78 }
            ).addTo(group)
          }
        }
      }
    })
  }, [notams, statusFilter, launchSites, launches, stations, showStations, selectedNotam])

  // Auto-fit once when notams first load
  useEffect(() => {
    if (notams.length > 0 && !selectedNotam) {
      setTimeout(() => fitAllActiveNotams(), 220)
    }
  }, [notams.length])

  const focusNotam = (n: NotamItem) => {
    setSelectedNotam(n)
    const map = mapRef.current
    if (!map) return
    const allPts = (n.polygons || []).flat()
    if (allPts.length >= 3) {
      map.fitBounds(L.latLngBounds(allPts as L.LatLngExpression[]), { padding: [60, 60], maxZoom: 8 })
    } else if (n.center_lat != null && n.center_lon != null) {
      map.flyTo([n.center_lat, n.center_lon], 7)
    }
  }

  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      const res = await api.refreshNotams()
      await onReload()
      onToast(`航警同步完成，当前命中 ${res.fetched} 条有效落区`, 'success')
    } catch (e: any) {
      onToast(e.message || '刷新失败', 'error')
    } finally {
      setRefreshing(false)
    }
  }

  const handleParse = async () => {
    if (!rawText.trim()) {
      onToast('请粘贴原始 NOTAM 或海警报文', 'error')
      return
    }
    setParsing(true)
    try {
      const res = await api.parseNotam({ raw_text: rawText, title: customTitle })
      await onReload()
      setRawText('')
      setCustomTitle('')
      setPanelTab('list')
      if (res.notam) focusNotam(res.notam)
      onToast(`成功解析 ${res.count || 1} 条航警并绘制上地图！`, 'success')
    } catch (e: any) {
      onToast(e.message || '解析失败', 'error')
    } finally {
      setParsing(false)
    }
  }

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation()
    await api.deleteNotam(id)
    if (selectedNotam?.id === id) setSelectedNotam(null)
    await onReload()
    onToast('已删除航警记录', 'info')
  }

  const handleCaptureToStudio = async () => {
    if (!mapStageRef.current) return
    setCapturing(true)
    try {
      const dataUrl = await toPng(mapStageRef.current, { cacheBust: true, pixelRatio: 2, backgroundColor: '#e4ebf2' })
      const saved = await api.saveMapSnapshot(dataUrl)
      onSnapshotToStudio(saved.url, selectedNotam)
      onToast('航警地图截图已加入 B站创作台配图', 'success')
    } catch (e: any) {
      onToast('截图失败：' + (e?.message || ''), 'error')
    } finally {
      setCapturing(false)
    }
  }

  const activeNotams = notams.filter((n) => getTimeStatus(n) === 'active')
  const upcomingNotams = notams.filter((n) => getTimeStatus(n) === 'upcoming')
  const expiredNotams = notams.filter((n) => getTimeStatus(n) === 'expired')
  const unexpiredCount = activeNotams.length + upcomingNotams.length

  return (
    <div className="flex-1 flex flex-col lg:flex-row overflow-hidden p-2.5 gap-2.5">
      {/* Left NOTAM Panel */}
      <aside className="w-full lg:w-80 xl:w-96 max-h-[38vh] lg:max-h-none shrink-0 monet-pane flex flex-col overflow-hidden">
        <div className="p-2.5 border-b border-[#D4DDD4] bg-[#F1F4F1] flex items-center justify-between gap-2">
          <div className="flex bg-[#E1E9E1] p-0.5 rounded-[7px]">
            <button
              type="button"
              onClick={() => setPanelTab('list')}
              className={`px-2.5 py-1 rounded-[5px] text-[13px] ${
                panelTab === 'list' ? 'bg-[#FAFBF9] text-[#3B6E52] font-semibold shadow-sm' : 'text-[#46544A]'
              }`}
            >
              航警 ({unexpiredCount})
            </button>
            <button
              type="button"
              onClick={() => setPanelTab('parse')}
              className={`px-2.5 py-1 rounded-[5px] text-[13px] flex items-center gap-1 ${
                panelTab === 'parse' ? 'bg-[#FAFBF9] text-[#3B6E52] font-semibold shadow-sm' : 'text-[#46544A]'
              }`}
            >
              <PlusCircle className="w-3.5 h-3.5" />
              批量粘贴解析
            </button>
          </div>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="px-2.5 py-1 rounded-[7px] text-[13px] font-medium bg-[#FAFBF9] border border-[#BCC9BC] text-[#46544A] hover:text-[#1B241E] flex items-center gap-1"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            同步
          </button>
        </div>

        {/* China + US FIR Autorouter Hint Banner */}
        <div className="px-3 py-2 border-b border-[#D4DDD4] bg-[#F4EBDF]/60 flex items-center justify-between gap-2 text-[12px]">
          <span className={hasChinaFirAuth ? 'text-[#2F6B4F] font-medium' : 'text-[#A36733]'}>
            {hasChinaFirAuth
              ? '中美 FIR 航警自动抓取已启用（中国9大FIR + 星舰/卡角）'
              : '国内 + 星舰远海未来航警：填免费 Autorouter 账号一键解锁'}
          </span>
          <button
            type="button"
            onClick={onOpenSettings}
            className="text-[#3B6E52] font-medium hover:underline flex items-center gap-1 shrink-0"
          >
            <Settings className="w-3.5 h-3.5" />
            配置
          </button>
        </div>

        {/* Status Filter Pills */}
        {panelTab === 'list' && (
          <div className="px-2.5 py-1.5 border-b border-[#D4DDD4] bg-[#F1F4F1] flex items-center gap-1 text-[12px] overflow-x-auto">
            {(
              [
                ['unexpired', `全部有效 (${unexpiredCount})`],
                ['active', `生效中 (${activeNotams.length})`],
                ['upcoming', `未来预告 (${upcomingNotams.length})`],
                ['expired', `已过期 (${expiredNotams.length})`],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setStatusFilter(k)}
                className={`px-2 py-0.5 rounded-[6px] whitespace-nowrap crisp-transition ${
                  statusFilter === k
                    ? 'bg-[#3B6E52] text-white font-medium'
                    : 'bg-[#FAFBF9] border border-[#D4DDD4] text-[#46544A] hover:border-[#BCC9BC]'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        )}

        {panelTab === 'list' ? (
          <div className="flex-1 overflow-y-auto divide-y divide-[#D4DDD4]">
            {visibleNotams.length === 0 ? (
              <div className="text-[13px] text-[#6C7B70] text-center py-14 px-5 space-y-3">
                <Globe2 className="w-8 h-8 mx-auto opacity-45" />
                <div>当前筛选下暂无航警落区</div>
                <div className="flex justify-center gap-2">
                  <button type="button" onClick={handleRefresh} className="px-3 py-1.5 rounded-[7px] bg-[#3B6E52] text-white font-medium">
                    同步官方航警
                  </button>
                  <button type="button" onClick={() => setPanelTab('parse')} className="px-3 py-1.5 rounded-[7px] bg-[#FAFBF9] border border-[#BCC9BC] text-[#46544A]">
                    粘贴航警示例
                  </button>
                </div>
              </div>
            ) : (
              visibleNotams.map((n) => {
                const active = selectedNotam?.id === n.id
                const tStatus = getTimeStatus(n)
                const srcLabel =
                  n.source_type === 'manual'
                    ? '手动解析'
                    : n.source_type === 'china_fir'
                    ? '中国 FIR'
                    : n.source_type === 'faa_notam'
                    ? 'FAA 航天'
                    : 'NGA 海警'
                return (
                  <div
                    key={n.id}
                    onClick={() => focusNotam(n)}
                    className={`px-3.5 py-3 cursor-pointer crisp-transition space-y-1 ${
                      active ? 'bg-[#D5E2D5]' : 'hover:bg-[#F1F4F1]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-[13px] font-semibold text-[#1B241E] leading-snug flex items-center gap-1.5 flex-wrap">
                        {tStatus === 'active' && (
                          <span className="px-1.5 py-0.5 rounded text-[11px] font-medium bg-[#F4EBDF] text-[#A36733]">
                            生效中
                          </span>
                        )}
                        {tStatus === 'upcoming' && (
                          <span className="px-1.5 py-0.5 rounded text-[11px] font-medium bg-[#D5E2D5] text-[#2F6B4F]">
                            未来{n.short_date ? ` ${n.short_date}` : ''}
                          </span>
                        )}
                        {tStatus === 'expired' && (
                          <span className="px-1.5 py-0.5 rounded text-[11px] font-medium bg-[#E1E9E1] text-[#6C7B70]">
                            已过期
                          </span>
                        )}
                        <span>{n.title}</span>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => handleDelete(n.id, e)}
                        className="p-1 text-[#6C7B70] hover:text-[#B24A5C] shrink-0"
                        aria-label="删除"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="text-[13px] text-[#46544A] tabular-nums">
                      {srcLabel} · {n.polygons.length} 落区
                      {n.nearest_site ? ` · ${n.nearest_site}` : ''}
                    </div>
                    {n.valid_from && (
                      <div className="text-[13px] text-[#6C7B70] tabular-nums">
                        {n.valid_from} {n.valid_to ? `→ ${n.valid_to}` : ''}
                      </div>
                    )}
                  </div>
                )
              })
            )}
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-[13px]">
            <p className="text-[#46544A] leading-relaxed">
              支持一次粘贴<strong>单条或多条</strong>中国民航 NOTAM（N281500E1082000）、NGA 海警（19-10N 113-20E）或十进制度，自动绘出落区并拉出最近发射场估计弹道虚线。
            </p>
            <button
              type="button"
              onClick={() => {
                setCustomTitle('中国火箭落区双区示例')
                setRawText(SAMPLE_MULTI_NOTAM)
              }}
              className="px-2.5 py-1.5 rounded-[7px] bg-[#D5E2D5] text-[#3B6E52] font-medium hover:bg-[#3B6E52] hover:text-white crisp-transition"
            >
              填入「西昌 + 文昌南海」双落区示例
            </button>
            <input
              type="text"
              value={customTitle}
              onChange={(e) => setCustomTitle(e.target.value)}
              placeholder="可选：航警标题"
              className="w-full px-3 py-1.5 rounded-[7px] text-[14px] monet-input"
            />
            <textarea
              rows={9}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder="在此粘贴一条或多条原始 NOTAM / 航警报文..."
              className="w-full px-3 py-2 rounded-[7px] text-[13px] monet-input"
            />
            <button
              type="button"
              onClick={handleParse}
              disabled={parsing}
              className="w-full py-2 rounded-[8px] text-[14px] font-semibold bg-[#3B6E52] hover:bg-[#2D5840] text-white disabled:opacity-50"
            >
              {parsing ? '解析中...' : '解析并绘上地图'}
            </button>
          </div>
        )}
      </aside>

      {/* Right Full Interactive Map */}
      <div className="flex-1 monet-pane flex flex-col overflow-hidden">
        <div className="px-3 py-2 border-b border-[#D4DDD4] bg-[#F1F4F1] flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1 flex-wrap">
            <button
              type="button"
              onClick={fitAllActiveNotams}
              className="px-2.5 py-1 rounded-[7px] text-[13px] font-semibold bg-[#F4EBDF] text-[#A36733] hover:bg-[#A36733] hover:text-white flex items-center gap-1 crisp-transition"
            >
              <Crosshair className="w-3.5 h-3.5" />
              聚焦全部航警 ({notams.length})
            </button>
            {REGIONS.map((rg) => (
              <button
                key={rg.label}
                type="button"
                onClick={() => mapRef.current?.flyTo(rg.center, rg.zoom)}
                className="px-2 py-1 rounded-[6px] text-[13px] text-[#46544A] hover:bg-[#D5E2D5] hover:text-[#3B6E52]"
              >
                {rg.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowStations((v) => !v)}
              className={`px-2.5 py-1 rounded-[7px] text-[13px] flex items-center gap-1 border ${
                showStations
                  ? 'bg-[#D5E2D5] border-[#B4CBB4] text-[#2F6B4F] font-medium'
                  : 'bg-[#FAFBF9] border-[#D4DDD4] text-[#6C7B70]'
              }`}
            >
              <Orbit className="w-3.5 h-3.5" />
              天宫/ISS
            </button>

            <div className="flex items-center gap-0.5 bg-[#E1E9E1] p-0.5 rounded-[7px]">
              <Layers className="w-3.5 h-3.5 ml-1.5 text-[#6C7B70]" />
              {(['voyager', 'light', 'satellite'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setBaseLayer(k)}
                  className={`px-2 py-0.5 rounded-[5px] text-[13px] ${
                    baseLayer === k ? 'bg-[#FAFBF9] text-[#3B6E52] font-semibold shadow-sm' : 'text-[#46544A]'
                  }`}
                >
                  {TILE_LAYERS[k].name}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={handleCaptureToStudio}
              disabled={capturing}
              className="px-3 py-1 rounded-[7px] text-[13px] font-semibold bg-[#3B6E52] hover:bg-[#2D5840] text-white disabled:opacity-50 flex items-center gap-1.5"
            >
              {capturing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />}
              截图加入创作台
            </button>
          </div>
        </div>

        <div ref={mapStageRef} className="flex-1 relative">
          <div ref={mapElRef} className="w-full h-full" />
          <div className="pointer-events-none absolute bottom-3 left-3 z-[400] px-3 py-2 rounded-[10px] bg-[#FAFBF9]/95 border border-[#BCC9BC] text-[13px] text-[#1B241E] shadow-sm space-y-1">
            <div className="font-semibold">航天航警与落区态势</div>
            {selectedNotam && <div className="text-[#3B6E52] font-medium max-w-xs truncate">{selectedNotam.title}</div>}
            <div className="flex items-center gap-3 text-[13px] text-[#46544A]">
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#A36733]" />火箭落区</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#B24A5C]" />残骸区</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#3B6E52]" />发射场</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#2F6B4F]" />天宫/ISS</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
