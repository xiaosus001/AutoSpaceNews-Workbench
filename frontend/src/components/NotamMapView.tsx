import React, { useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import { toPng } from 'html-to-image'
import {
  Camera,
  Crosshair,
  Globe2,
  Layers,
  Loader2,
  PlusCircle,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import { api } from '../api'
import type { LaunchItem, LaunchSite, NotamItem } from '../types'

interface Props {
  notams: NotamItem[]
  launchSites: LaunchSite[]
  launches: LaunchItem[]
  onReload: () => Promise<void>
  onSnapshotToStudio: (imgUrl: string, notam: NotamItem | null) => void
  onToast: (msg: string, type?: 'info' | 'success' | 'error') => void
}

const TILE_LAYERS = {
  voyager: {
    name: '浅色标准',
    url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
    attr: '&copy; OpenStreetMap &copy; CARTO',
  },
  light: {
    name: '极简雾白',
    url: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
    attr: '&copy; OpenStreetMap &copy; CARTO',
  },
  satellite: {
    name: '卫星影像',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attr: '&copy; Esri',
  },
}

const REGIONS = [
  { label: '中国全境', center: [31.5, 108.5] as [number, number], zoom: 4 },
  { label: '文昌与南海', center: [18.2, 114.5] as [number, number], zoom: 6 },
  { label: '西昌内陆', center: [28.0, 106.5] as [number, number], zoom: 6 },
  { label: '美国发射场', center: [28.5, -88.0] as [number, number], zoom: 5 },
  { label: '全球', center: [22.0, 20.0] as [number, number], zoom: 2 },
]

const SAMPLE_CN_NOTAM = `A2618/26 NOTAMN
Q) ZGZU/QRDCA/IV/BO/W/000/999/
B) 2612150210 C) 2612150320
E) A TEMPORARY DANGER AREA ESTABLISHED BOUNDED BY:
N275500E1081500-N275500E1091200-N271000E1091200-N271000E1081500
VERTICAL LIMITS: GND-UNL. ROCKET DEBRIS DROP ZONE.`

const SAMPLE_NGA_NOTMAR = `HYDROPAC 3412/26
SOUTH CHINA SEA. ROCKETS.
HAZARDOUS OPERATIONS 160200Z TO 160430Z DEC
IN AREA BOUNDED BY
19-10.0N 113-20.0E, 19-10.0N 114-50.0E,
17-50.0N 114-50.0E, 17-50.0N 113-20.0E.`

const HAZARD_COLORS: Record<string, string> = {
  rocket: '#d97706',
  debris: '#e11d48',
  splashdown: '#1d4ed8',
  airspace: '#7c3aed',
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
  onReload,
  onSnapshotToStudio,
  onToast,
}) => {
  const mapElRef = useRef<HTMLDivElement>(null)
  const mapStageRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const tileRef = useRef<L.TileLayer | null>(null)
  const overlayRef = useRef<L.LayerGroup | null>(null)

  const [baseLayer, setBaseLayer] = useState<'voyager' | 'light' | 'satellite'>('voyager')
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

    setTimeout(() => map.invalidateSize(), 150)

    return () => {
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

  useEffect(() => {
    const group = overlayRef.current
    if (!group) return
    group.clearLayers()

    launchSites.forEach((site) => {
      const marker = L.circleMarker([site.lat, site.lon], {
        radius: 6,
        color: '#ffffff',
        weight: 2,
        fillColor: '#1d4ed8',
        fillOpacity: 0.9,
      })
      marker.bindPopup(
        `<div style="font-size:13px;line-height:1.5"><strong>${escapeHtml(site.name)}</strong><br/><span style="color:#475569">${escapeHtml(site.country)} · ${site.lat.toFixed(3)}, ${site.lon.toFixed(3)}</span></div>`
      )
      marker.addTo(group)
    })

    launches.slice(0, 15).forEach((ln) => {
      if (ln.lat == null || ln.lon == null) return
      const m = L.circleMarker([ln.lat, ln.lon], {
        radius: 10,
        color: '#047857',
        weight: 1.5,
        dashArray: '3 3',
        fillColor: '#047857',
        fillOpacity: 0.12,
      })
      m.bindTooltip(`即将发射：${ln.name}`, { direction: 'top' })
      m.addTo(group)
    })

    notams.forEach((n) => {
      const color = HAZARD_COLORS[n.hazard_type] || '#d97706'
      const isSelected = selectedNotam?.id === n.id
      ;(n.polygons || []).forEach((poly) => {
        if (!poly || poly.length < 3) return
        const layer = L.polygon(poly as L.LatLngExpression[], {
          color: isSelected ? '#0f172a' : color,
          weight: isSelected ? 3 : 2,
          fillColor: color,
          fillOpacity: isSelected ? 0.36 : 0.22,
        })
        layer.bindPopup(
          `<div style="font-size:13px;max-width:280px;line-height:1.5">
            <div style="font-weight:600;color:${color}">${escapeHtml(n.title)}</div>
            ${n.valid_from ? `<div style="margin-top:4px;color:#334155">窗口：${escapeHtml(n.valid_from)} ~ ${escapeHtml(n.valid_to)}</div>` : ''}
            ${n.nearest_site ? `<div style="margin-top:2px;color:#1d4ed8">邻近发射场：${escapeHtml(n.nearest_site)}</div>` : ''}
            <div style="margin-top:6px;font-size:12px;color:#475569;white-space:pre-wrap;max-height:96px;overflow:auto">${escapeHtml((n.raw_text || '').slice(0, 260))}</div>
          </div>`
        )
        layer.on('click', () => setSelectedNotam(n))
        layer.addTo(group)
      })
    })
  }, [notams, launchSites, launches, selectedNotam])

  const focusNotam = (n: NotamItem) => {
    setSelectedNotam(n)
    const map = mapRef.current
    if (!map) return
    const allPts = (n.polygons || []).flat()
    if (allPts.length >= 3) {
      map.fitBounds(L.latLngBounds(allPts as L.LatLngExpression[]), { padding: [50, 50], maxZoom: 8 })
    } else if (n.center_lat != null && n.center_lon != null) {
      map.flyTo([n.center_lat, n.center_lon], 6)
    }
  }

  const handleRefreshNga = async () => {
    setRefreshing(true)
    try {
      const res = await api.refreshNotams()
      await onReload()
      onToast(`航警同步完成，当前命中 ${res.fetched} 条有效落区`, 'success')
    } catch (e: any) {
      onToast(e.message || '刷新航警失败', 'error')
    } finally {
      setRefreshing(false)
    }
  }

  const handleParse = async () => {
    if (!rawText.trim()) {
      onToast('请先粘贴原始 NOTAM 或航警报文', 'error')
      return
    }
    setParsing(true)
    try {
      const res = await api.parseNotam({ raw_text: rawText, title: customTitle })
      await onReload()
      setRawText('')
      setCustomTitle('')
      setPanelTab('list')
      focusNotam(res.notam)
      onToast(`已解析 ${res.notam.polygons.length} 个落区多边形并绘上地图`, 'success')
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
    onToast('已删除该航警记录', 'info')
  }

  const handleCaptureToStudio = async () => {
    if (!mapStageRef.current) return
    setCapturing(true)
    try {
      const dataUrl = await toPng(mapStageRef.current, {
        cacheBust: true,
        pixelRatio: 2,
        backgroundColor: '#e5edf7',
      })
      const saved = await api.saveMapSnapshot(dataUrl)
      onSnapshotToStudio(saved.url, selectedNotam)
      onToast('航警地图截图已加入 B站创作台配图', 'success')
    } catch (e: any) {
      onToast('截图失败，请切换为浅色标准底图重试：' + (e?.message || ''), 'error')
    } finally {
      setCapturing(false)
    }
  }

  return (
    <div className="flex-1 flex overflow-hidden p-4 gap-4">
      {/* Left Frosted Glass Drawer */}
      <aside className="w-80 xl:w-96 shrink-0 glass-panel rounded-[20px] flex flex-col overflow-hidden">
        <div className="p-3.5 border-b border-slate-900/10 flex items-center justify-between gap-2">
          <div className="flex bg-slate-900/[0.04] p-1 rounded-[10px]">
            <button
              type="button"
              onClick={() => setPanelTab('list')}
              className={`px-3 py-1 rounded-[7px] text-[13px] crisp-transition ${
                panelTab === 'list' ? 'bg-white text-[#1D4ED8] font-semibold shadow-sm' : 'text-slate-600'
              }`}
            >
              生效航警 ({notams.length})
            </button>
            <button
              type="button"
              onClick={() => setPanelTab('parse')}
              className={`px-3 py-1 rounded-[7px] text-[13px] flex items-center gap-1 crisp-transition ${
                panelTab === 'parse' ? 'bg-white text-[#1D4ED8] font-semibold shadow-sm' : 'text-slate-600'
              }`}
            >
              <PlusCircle className="w-3.5 h-3.5" />
              粘贴解析
            </button>
          </div>

          <button
            type="button"
            onClick={handleRefreshNga}
            disabled={refreshing}
            className="px-2.5 py-1.5 rounded-[9px] text-[13px] font-medium bg-white/80 border border-slate-900/10 text-slate-700 hover:bg-white flex items-center gap-1"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            同步
          </button>
        </div>

        {panelTab === 'list' ? (
          <div className="flex-1 overflow-y-auto divide-y divide-slate-900/8">
            {notams.length === 0 ? (
              <div className="text-[13px] text-slate-500 text-center py-14 px-5 space-y-3">
                <Globe2 className="w-8 h-8 mx-auto opacity-45" />
                <div>暂无生效航警落区</div>
                <div className="flex justify-center gap-2">
                  <button
                    type="button"
                    onClick={handleRefreshNga}
                    className="px-3.5 py-1.5 rounded-[9px] bg-[#1D4ED8] text-white font-medium"
                  >
                    同步官方航警
                  </button>
                  <button
                    type="button"
                    onClick={() => setPanelTab('parse')}
                    className="px-3.5 py-1.5 rounded-[9px] bg-white border border-slate-900/12 text-slate-700 font-medium"
                  >
                    手动粘贴报文
                  </button>
                </div>
              </div>
            ) : (
              notams.map((n) => {
                const active = selectedNotam?.id === n.id
                const sourceLabel =
                  n.source_type === 'manual' ? '手动解析' : n.source_type === 'faa_notam' ? 'FAA 航天禁飞' : 'NGA 海警'
                return (
                  <div
                    key={n.id}
                    onClick={() => focusNotam(n)}
                    className={`px-4 py-3.5 cursor-pointer crisp-transition space-y-1.5 ${
                      active ? 'bg-[#1D4ED8]/[0.07]' : 'hover:bg-white/55'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-[14px] font-semibold text-slate-900 leading-snug">{n.title}</div>
                      <button
                        type="button"
                        onClick={(e) => handleDelete(n.id, e)}
                        className="p-1 text-slate-400 hover:text-[#BE123C] shrink-0"
                        aria-label="删除航警"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="text-[13px] text-slate-600 tabular-nums">
                      {sourceLabel} · {n.polygons.length} 个落区
                      {n.nearest_site ? ` · ${n.nearest_site}` : ''}
                    </div>
                    {n.valid_from && (
                      <div className="text-[13px] text-slate-500 tabular-nums">
                        窗口：{n.valid_from} {n.valid_to ? `→ ${n.valid_to}` : ''}
                      </div>
                    )}
                  </div>
                )
              })
            )}
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-4 space-y-3.5 text-[13px]">
            <p className="text-slate-600 leading-relaxed">
              粘贴中国民航 NOTAM（如 N281500E1082000）、NGA 海警（19-10N 113-20E）或十进制度坐标，自动解析多落区并绘上地图。
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setCustomTitle('西昌内陆临时危险区 (A2618/26)')
                  setRawText(SAMPLE_CN_NOTAM)
                }}
                className="px-2.5 py-1.5 rounded-[8px] bg-white/80 border border-slate-900/12 text-[#1D4ED8] font-medium hover:bg-white"
              >
                填入中国 NOTAM 示例
              </button>
              <button
                type="button"
                onClick={() => {
                  setCustomTitle('文昌南海发射禁航区')
                  setRawText(SAMPLE_NGA_NOTMAR)
                }}
                className="px-2.5 py-1.5 rounded-[8px] bg-white/80 border border-slate-900/12 text-slate-700 font-medium hover:bg-white"
              >
                填入南海海警示例
              </button>
            </div>
            <input
              type="text"
              value={customTitle}
              onChange={(e) => setCustomTitle(e.target.value)}
              placeholder="可选：航警标题（如 长征五号南海落区）"
              className="w-full px-3 py-2 rounded-[10px] text-[14px] glass-input"
            />
            <textarea
              rows={8}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder="在此粘贴原始 NOTAM / 航警 / 海警报文..."
              className="w-full px-3 py-2 rounded-[10px] text-[13px] glass-input"
            />
            <button
              type="button"
              onClick={handleParse}
              disabled={parsing}
              className="w-full py-2.5 rounded-[10px] text-[14px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white disabled:opacity-50"
            >
              {parsing ? '解析中...' : '解析坐标并绘制上地图'}
            </button>
          </div>
        )}
      </aside>

      {/* Right Interactive Map Container */}
      <div className="flex-1 glass-panel rounded-[20px] flex flex-col overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-900/10 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap">
            <Crosshair className="w-4 h-4 text-[#1D4ED8]" />
            {REGIONS.map((rg) => (
              <button
                key={rg.label}
                type="button"
                onClick={() => mapRef.current?.flyTo(rg.center, rg.zoom)}
                className="px-2.5 py-1 rounded-[8px] text-[13px] text-slate-700 hover:bg-white/80 hover:text-[#1D4ED8] crisp-transition"
              >
                {rg.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2.5">
            <div className="flex items-center gap-1 bg-slate-900/[0.04] p-1 rounded-[10px]">
              <Layers className="w-3.5 h-3.5 ml-1.5 text-slate-500" />
              {(['voyager', 'light', 'satellite'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setBaseLayer(k)}
                  className={`px-2.5 py-0.5 rounded-[7px] text-[13px] crisp-transition ${
                    baseLayer === k ? 'bg-white text-[#1D4ED8] font-semibold shadow-sm' : 'text-slate-600'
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
              className="px-3.5 py-1.5 rounded-[10px] text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white disabled:opacity-50 flex items-center gap-1.5 shadow-sm"
            >
              {capturing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Camera className="w-4 h-4" />}
              截图并加入创作台
            </button>
          </div>
        </div>

        <div ref={mapStageRef} className="flex-1 relative">
          <div ref={mapElRef} className="w-full h-full" />
          <div className="pointer-events-none absolute bottom-4 left-4 z-[400] px-3.5 py-2.5 rounded-[14px] glass-elevated text-[13px] text-slate-800 space-y-1">
            <div className="font-semibold text-slate-900">航天航警与落区态势</div>
            {selectedNotam && (
              <div className="text-[#1D4ED8] font-medium max-w-xs truncate">{selectedNotam.title}</div>
            )}
            <div className="flex items-center gap-3 text-[13px] text-slate-600">
              <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-[#d97706] inline-block" />火箭落区</span>
              <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-[#e11d48] inline-block" />残骸区</span>
              <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-[#1d4ed8] inline-block" />发射场</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
