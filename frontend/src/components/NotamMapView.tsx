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
  rocket: '#B5723D',
  debris: '#B84E65',
  splashdown: '#5B5EA6',
  airspace: '#7461A8',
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

  const fitAllActiveNotams = () => {
    const map = mapRef.current
    if (!map) return
    const pts = notams.flatMap((n) => (n.polygons || []).flat())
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
        fillColor: '#5B5EA6',
        fillOpacity: 0.92,
      })
        .bindPopup(
          `<div style="font-size:13px"><strong>${escapeHtml(site.name)}</strong><div style="color:#73708A">${escapeHtml(site.country)} · ${site.lat.toFixed(3)}, ${site.lon.toFixed(3)}</div></div>`
        )
        .addTo(group)
    })

    // 2. Upcoming LL2 launches
    launches.slice(0, 15).forEach((ln) => {
      if (ln.lat == null || ln.lon == null) return
      L.circleMarker([ln.lat, ln.lon], {
        radius: 9,
        color: '#3D7A68',
        weight: 1.5,
        dashArray: '3 3',
        fillColor: '#3D7A68',
        fillOpacity: 0.14,
      })
        .bindTooltip(`即将发射：${ln.name}`)
        .addTo(group)
    })

    // 3. Live Space Stations (CSS Tiangong + ISS)
    if (showStations) {
      stations.forEach((st) => {
        const color = st.norad_id === 48274 ? '#3D7A68' : '#7461A8'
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

    // 4. Active NOTAM / NOTMAR Polygons + Pulsing Beacons + Dashed Launch Trajectory Line
    notams.forEach((n) => {
      const color = HAZARD_COLORS[n.hazard_type] || '#B5723D'
      const isSelected = selectedNotam?.id === n.id
      ;(n.polygons || []).forEach((poly) => {
        if (!poly || poly.length < 3) return
        const layer = L.polygon(poly as L.LatLngExpression[], {
          color: isSelected ? '#1E1D2B' : color,
          weight: isSelected ? 3 : 2.2,
          fillColor: color,
          fillOpacity: isSelected ? 0.42 : 0.28,
        })
        layer.bindPopup(
          `<div style="font-size:13px;max-width:290px;line-height:1.5">
            <div style="font-weight:600;color:${color}">${escapeHtml(n.title)}</div>
            ${n.valid_from ? `<div style="margin-top:4px;color:#4E4C63">窗口：${escapeHtml(n.valid_from)} ~ ${escapeHtml(n.valid_to)}</div>` : ''}
            ${n.nearest_site ? `<div style="margin-top:2px;color:#5B5EA6">邻近发射场：${escapeHtml(n.nearest_site)}</div>` : ''}
            <div style="margin-top:6px;font-size:12px;color:#73708A;white-space:pre-wrap;max-height:96px;overflow:auto">${escapeHtml((n.raw_text || '').slice(0, 260))}</div>
          </div>`
        )
        layer.on('click', () => setSelectedNotam(n))
        layer.addTo(group)
      })

      if (n.center_lat != null && n.center_lon != null) {
        // Pulsing beacon + permanent label so polygons are unmistakable at any zoom!
        const icon = L.divIcon({
          className: '',
          iconSize: [14, 14],
          iconAnchor: [7, 7],
          html: `<div class="notam-beacon"><span class="notam-beacon-ring" style="background:${color}"></span><div class="notam-beacon-core" style="background:${color}"></div></div>`,
        })
        L.marker([n.center_lat, n.center_lon], { icon })
          .bindTooltip(n.code || n.title.slice(0, 24), {
            permanent: true,
            direction: 'top',
            offset: [0, -10],
            className: 'notam-map-label',
          })
          .on('click', () => focusNotam(n))
          .addTo(group)

        // Dashed estimated trajectory line from nearest launch site
        if (n.nearest_site) {
          const siteName = n.nearest_site.split(' (')[0]
          const matchedSite = launchSites.find((s) => s.name === siteName)
          if (matchedSite) {
            L.polyline(
              [
                [matchedSite.lat, matchedSite.lon],
                [n.center_lat, n.center_lon],
              ],
              { color, weight: 1.8, dashArray: '6 5', opacity: 0.78 }
            ).addTo(group)
          }
        }
      }
    })
  }, [notams, launchSites, launches, stations, showStations, selectedNotam])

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

  const activeNotams = notams.filter((n) => !n.is_expired)
  const expiredNotams = notams.filter((n) => n.is_expired)

  return (
    <div className="flex-1 flex flex-col lg:flex-row overflow-hidden p-2.5 gap-2.5">
      {/* Left NOTAM Panel */}
      <aside className="w-full lg:w-80 xl:w-96 max-h-[38vh] lg:max-h-none shrink-0 monet-pane flex flex-col overflow-hidden">
        <div className="p-2.5 border-b border-[#E0DDEA] bg-[#F6F5FA] flex items-center justify-between gap-2">
          <div className="flex bg-[#ECEAF4] p-0.5 rounded-[7px]">
            <button
              type="button"
              onClick={() => setPanelTab('list')}
              className={`px-2.5 py-1 rounded-[5px] text-[13px] ${
                panelTab === 'list' ? 'bg-[#FCFBFE] text-[#5B5EA6] font-semibold shadow-sm' : 'text-[#4E4C63]'
              }`}
            >
              生效 ({activeNotams.length}){expiredNotams.length > 0 ? ` · 过期 ${expiredNotams.length}` : ''}
            </button>
            <button
              type="button"
              onClick={() => setPanelTab('parse')}
              className={`px-2.5 py-1 rounded-[5px] text-[13px] flex items-center gap-1 ${
                panelTab === 'parse' ? 'bg-[#FCFBFE] text-[#5B5EA6] font-semibold shadow-sm' : 'text-[#4E4C63]'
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
            className="px-2.5 py-1 rounded-[7px] text-[13px] font-medium bg-[#FCFBFE] border border-[#CBC6DC] text-[#4E4C63] hover:text-[#1E1D2B] flex items-center gap-1"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            同步
          </button>
        </div>

        {/* China 9-FIR Autorouter Hint Banner */}
        <div className="px-3 py-2 border-b border-[#E0DDEA] bg-[#F9F0E6]/60 flex items-center justify-between gap-2 text-[13px]">
          <span className={hasChinaFirAuth ? 'text-[#3D7A68] font-medium' : 'text-[#B5723D]'}>
            {hasChinaFirAuth ? '中国 9 大 FIR 自动抓取已启用' : '中国 FIR 航警：可填免费 Autorouter 账号解锁'}
          </span>
          <button
            type="button"
            onClick={onOpenSettings}
            className="text-[#5B5EA6] font-medium hover:underline flex items-center gap-1 shrink-0"
          >
            <Settings className="w-3.5 h-3.5" />
            配置
          </button>
        </div>

        {panelTab === 'list' ? (
          <div className="flex-1 overflow-y-auto divide-y divide-[#E0DDEA]">
            {notams.length === 0 ? (
              <div className="text-[13px] text-[#73708A] text-center py-14 px-5 space-y-3">
                <Globe2 className="w-8 h-8 mx-auto opacity-45" />
                <div>暂无生效航警落区</div>
                <div className="flex justify-center gap-2">
                  <button type="button" onClick={handleRefresh} className="px-3 py-1.5 rounded-[7px] bg-[#5B5EA6] text-white font-medium">
                    同步官方航警
                  </button>
                  <button type="button" onClick={() => setPanelTab('parse')} className="px-3 py-1.5 rounded-[7px] bg-[#FCFBFE] border border-[#CBC6DC] text-[#4E4C63]">
                    粘贴航警示例
                  </button>
                </div>
              </div>
            ) : (
              notams.map((n) => {
                const active = selectedNotam?.id === n.id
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
                      active ? 'bg-[#EEEFFA]' : 'hover:bg-[#F6F5FA]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-[14px] font-semibold text-[#1E1D2B] leading-snug flex items-center gap-1.5 flex-wrap">
                        <span>{n.title}</span>
                        {n.is_expired && (
                          <span className="px-1.5 py-0.5 rounded text-[11px] font-medium bg-[#ECEAF4] text-[#73708A]">
                            已过期
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={(e) => handleDelete(n.id, e)}
                        className="p-1 text-[#73708A] hover:text-[#B84E65] shrink-0"
                        aria-label="删除"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="text-[13px] text-[#4E4C63] tabular-nums">
                      {srcLabel} · {n.polygons.length} 落区
                      {n.nearest_site ? ` · ${n.nearest_site}` : ''}
                    </div>
                    {n.valid_from && (
                      <div className="text-[13px] text-[#73708A] tabular-nums">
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
            <p className="text-[#4E4C63] leading-relaxed">
              支持一次粘贴<strong>单条或多条</strong>中国民航 NOTAM（N281500E1082000）、NGA 海警（19-10N 113-20E）或十进制度，自动绘出落区并拉出最近发射场估计弹道虚线。
            </p>
            <button
              type="button"
              onClick={() => {
                setCustomTitle('中国火箭落区双区示例')
                setRawText(SAMPLE_MULTI_NOTAM)
              }}
              className="px-2.5 py-1.5 rounded-[7px] bg-[#EEEFFA] text-[#5B5EA6] font-medium hover:bg-[#5B5EA6] hover:text-white crisp-transition"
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
              className="w-full py-2 rounded-[8px] text-[14px] font-semibold bg-[#5B5EA6] hover:bg-[#484B8F] text-white disabled:opacity-50"
            >
              {parsing ? '解析中...' : '解析并绘上地图'}
            </button>
          </div>
        )}
      </aside>

      {/* Right Full Interactive Map */}
      <div className="flex-1 monet-pane flex flex-col overflow-hidden">
        <div className="px-3 py-2 border-b border-[#E0DDEA] bg-[#F6F5FA] flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1 flex-wrap">
            <button
              type="button"
              onClick={fitAllActiveNotams}
              className="px-2.5 py-1 rounded-[7px] text-[13px] font-semibold bg-[#F9F0E6] text-[#B5723D] hover:bg-[#B5723D] hover:text-white flex items-center gap-1 crisp-transition"
            >
              <Crosshair className="w-3.5 h-3.5" />
              聚焦全部航警 ({notams.length})
            </button>
            {REGIONS.map((rg) => (
              <button
                key={rg.label}
                type="button"
                onClick={() => mapRef.current?.flyTo(rg.center, rg.zoom)}
                className="px-2 py-1 rounded-[6px] text-[13px] text-[#4E4C63] hover:bg-[#EEEFFA] hover:text-[#5B5EA6]"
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
                  ? 'bg-[#E8F3EE] border-[#C4DDD2] text-[#3D7A68] font-medium'
                  : 'bg-[#FCFBFE] border-[#E0DDEA] text-[#73708A]'
              }`}
            >
              <Orbit className="w-3.5 h-3.5" />
              天宫/ISS
            </button>

            <div className="flex items-center gap-0.5 bg-[#ECEAF4] p-0.5 rounded-[7px]">
              <Layers className="w-3.5 h-3.5 ml-1.5 text-[#73708A]" />
              {(['voyager', 'light', 'satellite'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setBaseLayer(k)}
                  className={`px-2 py-0.5 rounded-[5px] text-[13px] ${
                    baseLayer === k ? 'bg-[#FCFBFE] text-[#5B5EA6] font-semibold shadow-sm' : 'text-[#4E4C63]'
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
              className="px-3 py-1 rounded-[7px] text-[13px] font-semibold bg-[#5B5EA6] hover:bg-[#484B8F] text-white disabled:opacity-50 flex items-center gap-1.5"
            >
              {capturing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />}
              截图加入创作台
            </button>
          </div>
        </div>

        <div ref={mapStageRef} className="flex-1 relative">
          <div ref={mapElRef} className="w-full h-full" />
          <div className="pointer-events-none absolute bottom-3 left-3 z-[400] px-3 py-2 rounded-[10px] bg-[#FCFBFE]/95 border border-[#CBC6DC] text-[13px] text-[#1E1D2B] shadow-sm space-y-1">
            <div className="font-semibold">航天航警与落区态势</div>
            {selectedNotam && <div className="text-[#5B5EA6] font-medium max-w-xs truncate">{selectedNotam.title}</div>}
            <div className="flex items-center gap-3 text-[13px] text-[#4E4C63]">
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#B5723D]" />火箭落区</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#B84E65]" />残骸区</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#5B5EA6]" />发射场</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#3D7A68]" />天宫/ISS</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
