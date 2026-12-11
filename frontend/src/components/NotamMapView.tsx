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
  Send,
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
  dark: {
    name: '深空暗色',
    url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
    attr: '&copy; OpenStreetMap &copy; CARTO',
  },
  satellite: {
    name: '卫星影像',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attr: '&copy; Esri',
  },
  voyager: {
    name: '标准底图',
    url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
    attr: '&copy; OpenStreetMap &copy; CARTO',
  },
}

const REGIONS = [
  { label: '中国全境', center: [31.5, 108.5] as [number, number], zoom: 4 },
  { label: '文昌 / 南海', center: [18.2, 114.5] as [number, number], zoom: 6 },
  { label: '西昌 / 内陆', center: [28.0, 106.5] as [number, number], zoom: 6 },
  { label: '美国发射场', center: [28.5, -88.0] as [number, number], zoom: 5 },
  { label: '全球视野', center: [22.0, 20.0] as [number, number], zoom: 2 },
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
  rocket: '#f59e0b',
  debris: '#f43f5e',
  splashdown: '#38bdf8',
  airspace: '#a855f7',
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

  const [baseLayer, setBaseLayer] = useState<'dark' | 'satellite' | 'voyager'>('dark')
  const [panelTab, setPanelTab] = useState<'list' | 'parse'>('list')
  const [selectedNotam, setSelectedNotam] = useState<NotamItem | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [capturing, setCapturing] = useState(false)

  // Manual parse form
  const [rawText, setRawText] = useState('')
  const [customTitle, setCustomTitle] = useState('')
  const [parsing, setParsing] = useState(false)

  // Initialize Leaflet map once
  useEffect(() => {
    if (!mapElRef.current || mapRef.current) return
    const map = L.map(mapElRef.current, {
      center: [30.0, 108.0],
      zoom: 4,
      preferCanvas: true,
      zoomControl: true,
      attributionControl: true,
    })
    const tl = L.tileLayer(TILE_LAYERS.dark.url, {
      attribution: TILE_LAYERS.dark.attr,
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

  // Switch tile layer
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (tileRef.current) {
      map.removeLayer(tileRef.current)
    }
    const cfg = TILE_LAYERS[baseLayer]
    tileRef.current = L.tileLayer(cfg.url, {
      attribution: cfg.attr,
      crossOrigin: 'anonymous',
      maxZoom: 18,
    }).addTo(map)
  }, [baseLayer])

  // Render polygons & launch sites
  useEffect(() => {
    const group = overlayRef.current
    if (!group) return
    group.clearLayers()

    // 1. Launch sites
    launchSites.forEach((site) => {
      const marker = L.circleMarker([site.lat, site.lon], {
        radius: 6,
        color: '#38bdf8',
        weight: 2,
        fillColor: '#0ea5e9',
        fillOpacity: 0.75,
      })
      marker.bindPopup(
        `<div style="font-size:12px"><strong>🚀 ${escapeHtml(site.name)}</strong><br/><span style="color:#94a3b8">${escapeHtml(site.country)} · ${site.lat.toFixed(3)}, ${site.lon.toFixed(3)}</span></div>`
      )
      marker.addTo(group)
    })

    // 2. Upcoming LL2 launches with coordinates
    launches.slice(0, 15).forEach((ln) => {
      if (ln.lat == null || ln.lon == null) return
      const m = L.circleMarker([ln.lat, ln.lon], {
        radius: 9,
        color: '#10b981',
        weight: 1.5,
        dashArray: '3 3',
        fillColor: '#10b981',
        fillOpacity: 0.15,
      })
      m.bindTooltip(`即将发射：${ln.name}`, { direction: 'top' })
      m.addTo(group)
    })

    // 3. NOTAM / NOTMAR hazard polygons
    notams.forEach((n) => {
      const color = HAZARD_COLORS[n.hazard_type] || '#f59e0b'
      const isSelected = selectedNotam?.id === n.id
      ;(n.polygons || []).forEach((poly) => {
        if (!poly || poly.length < 3) return
        const layer = L.polygon(poly as L.LatLngExpression[], {
          color: isSelected ? '#ffffff' : color,
          weight: isSelected ? 3 : 2,
          fillColor: color,
          fillOpacity: isSelected ? 0.42 : 0.24,
        })
        layer.bindPopup(
          `<div style="font-size:12px;max-width:260px">
            <div style="font-weight:700;color:${color}">${escapeHtml(n.title)}</div>
            ${n.valid_from ? `<div style="margin-top:4px;font-family:monospace;font-size:11px">窗口: ${escapeHtml(n.valid_from)} ~ ${escapeHtml(n.valid_to)}</div>` : ''}
            ${n.nearest_site ? `<div style="margin-top:2px;color:#38bdf8">邻近发射场: ${escapeHtml(n.nearest_site)}</div>` : ''}
            <div style="margin-top:4px;font-size:10px;color:#cbd5e1;white-space:pre-wrap;max-height:90px;overflow:auto">${escapeHtml((n.raw_text || '').slice(0, 260))}</div>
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
      onToast(`NGA 全球航天海警同步完成，命中 ${res.fetched} 条有效落区`, 'success')
    } catch (e: any) {
      onToast(e.message || '刷新航警失败', 'error')
    } finally {
      setRefreshing(false)
    }
  }

  const handleParse = async () => {
    if (!rawText.trim()) {
      onToast('请先粘贴原始 NOTAM / 航警文本', 'error')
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
      onToast(`成功解析 ${res.notam.polygons.length} 个落区多边形并绘制到地图！`, 'success')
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
        backgroundColor: '#060a12',
      })
      const saved = await api.saveMapSnapshot(dataUrl)
      onSnapshotToStudio(saved.url, selectedNotam)
      onToast('航警地图截图已自动加入 B站创作台配图！', 'success')
    } catch (e: any) {
      onToast('地图截图失败（请尝试切换为深空暗色底图再截）：' + (e?.message || ''), 'error')
    } finally {
      setCapturing(false)
    }
  }

  return (
    <div className="flex-1 flex overflow-hidden">
      {/* Left NOTAM Drawer */}
      <aside
        className="w-80 xl:w-96 shrink-0 border-r flex flex-col overflow-hidden"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="p-3 border-b flex items-center justify-between gap-2" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => setPanelTab('list')}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-medium ${
                panelTab === 'list' ? 'bg-amber-500/15 text-amber-400 border border-amber-400/35' : ''
              }`}
            >
              生效航警 ({notams.length})
            </button>
            <button
              type="button"
              onClick={() => setPanelTab('parse')}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1 ${
                panelTab === 'parse' ? 'bg-sky-500/15 text-sky-400 border border-sky-400/35' : ''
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
            className="px-2.5 py-1.5 rounded-lg text-xs border hover:bg-slate-500/10 flex items-center gap-1"
            style={{ borderColor: 'var(--border-subtle)' }}
            title="拉取 NGA 全球最新航天发射/落区海警"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            同步 NGA
          </button>
        </div>

        {panelTab === 'list' ? (
          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {notams.length === 0 ? (
              <div className="text-xs text-center py-10 space-y-3" style={{ color: 'var(--text-muted)' }}>
                <Globe2 className="w-8 h-8 mx-auto opacity-40" />
                <div>暂无航警落区数据</div>
                <div className="flex justify-center gap-2">
                  <button
                    type="button"
                    onClick={handleRefreshNga}
                    className="px-3 py-1.5 rounded-lg bg-amber-500/15 text-amber-400 border border-amber-400/35"
                  >
                    拉取全球 NGA 航警
                  </button>
                  <button
                    type="button"
                    onClick={() => setPanelTab('parse')}
                    className="px-3 py-1.5 rounded-lg bg-sky-500/15 text-sky-400 border border-sky-400/35"
                  >
                    手动粘贴报文
                  </button>
                </div>
              </div>
            ) : (
              notams.map((n) => {
                const active = selectedNotam?.id === n.id
                const color = HAZARD_COLORS[n.hazard_type] || '#f59e0b'
                return (
                  <div
                    key={n.id}
                    onClick={() => focusNotam(n)}
                    className={`p-3 rounded-xl border cursor-pointer transition-all space-y-1.5 ${
                      active ? 'border-amber-400 bg-amber-500/10' : 'hover:border-sky-400/40'
                    }`}
                    style={active ? undefined : { backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-xs font-semibold leading-snug">{n.title}</div>
                      <button
                        type="button"
                        onClick={(e) => handleDelete(n.id, e)}
                        className="p-1 opacity-50 hover:opacity-100 hover:text-rose-400 shrink-0"
                        title="删除"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap text-[10px] font-mono">
                      <span
                        className="px-1.5 py-0.5 rounded"
                        style={{ backgroundColor: `${color}22`, color }}
                      >
                        {n.source_type === 'manual' ? '手动解析' : n.source_type === 'faa_notam' ? 'FAA航天TFR' : 'NGA海警'} · {n.polygons.length}落区
                      </span>
                      {n.nearest_site && (
                        <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-400 truncate max-w-[180px]">
                          {n.nearest_site}
                        </span>
                      )}
                    </div>
                    {n.valid_from && (
                      <div className="text-[10px] font-mono" style={{ color: 'var(--text-muted)' }}>
                        窗口：{n.valid_from} {n.valid_to ? `→ ${n.valid_to}` : ''}
                      </div>
                    )}
                  </div>
                )
              })
            )}
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            <p style={{ color: 'var(--text-secondary)' }}>
              粘贴任意中国民航 NOTAM（如 <code>N281500E1082000</code>）、NGA 海警（<code>19-10N 113-20E</code>）或十进制度坐标，自动识别多落区并绘上地图：
            </p>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setCustomTitle('示例：西昌内陆临时危险区 (A2618/26)')
                  setRawText(SAMPLE_CN_NOTAM)
                }}
                className="px-2 py-1 rounded-md border text-[11px] hover:border-sky-400 text-sky-400"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                填入中国 NOTAM 示例
              </button>
              <button
                type="button"
                onClick={() => {
                  setCustomTitle('示例：文昌南海发射禁航区')
                  setRawText(SAMPLE_NGA_NOTMAR)
                }}
                className="px-2 py-1 rounded-md border text-[11px] hover:border-amber-400 text-amber-400"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                填入南海海警示例
              </button>
            </div>
            <input
              type="text"
              value={customTitle}
              onChange={(e) => setCustomTitle(e.target.value)}
              placeholder="可选：航警标题（如 长征五号南海落区）"
              className="w-full px-3 py-2 rounded-lg border bg-transparent outline-none focus:border-sky-400"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
            <textarea
              rows={8}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder="在此粘贴原始 NOTAM / 航警 / 海警报文..."
              className="w-full px-3 py-2 rounded-lg border bg-transparent font-mono text-[11px] outline-none focus:border-sky-400"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
            <button
              type="button"
              onClick={handleParse}
              disabled={parsing}
              className="w-full py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold disabled:opacity-50"
            >
              {parsing ? '解析中...' : '解析坐标并绘制上地图'}
            </button>
          </div>
        )}
      </aside>

      {/* Right Interactive Map Stage */}
      <div className="flex-1 flex flex-col relative overflow-hidden">
        {/* Top Floating Controls */}
        <div
          className="px-3 py-2 border-b flex items-center justify-between gap-2 flex-wrap z-10"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-1.5 flex-wrap">
            <Crosshair className="w-3.5 h-3.5 text-sky-400" />
            {REGIONS.map((rg) => (
              <button
                key={rg.label}
                type="button"
                onClick={() => mapRef.current?.flyTo(rg.center, rg.zoom)}
                className="px-2 py-1 rounded-md text-[11px] border hover:border-sky-400/50 hover:text-sky-400 transition-colors"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              >
                {rg.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1 border rounded-lg p-0.5" style={{ borderColor: 'var(--border-subtle)' }}>
              <Layers className="w-3.5 h-3.5 ml-1.5 text-slate-400" />
              {(['dark', 'satellite', 'voyager'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setBaseLayer(k)}
                  className={`px-2 py-0.5 rounded text-[11px] ${
                    baseLayer === k ? 'bg-sky-500/20 text-sky-400 font-medium' : ''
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
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-pink-500 hover:bg-pink-400 text-white disabled:opacity-50 flex items-center gap-1.5"
            >
              {capturing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />}
              一键截图发 B站
              <Send className="w-3 h-3" />
            </button>
          </div>
        </div>

        {/* Capturable Map Wrapper */}
        <div ref={mapStageRef} className="flex-1 relative">
          <div ref={mapElRef} className="w-full h-full" />
          {/* Telemetry Legend HUD */}
          <div className="pointer-events-none absolute bottom-4 left-4 z-[400] px-3 py-2 rounded-xl bg-slate-950/85 border border-sky-400/30 text-[11px] text-slate-200 backdrop-blur-sm space-y-1">
            <div className="font-mono font-semibold text-sky-400 flex items-center gap-2">
              <span>ASN // AEROSPACE NOTAM RADAR</span>
            </div>
            {selectedNotam && (
              <div className="text-amber-300 font-medium max-w-xs truncate">{selectedNotam.title}</div>
            )}
            <div className="flex items-center gap-3 text-[10px] text-slate-300">
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-amber-500 inline-block" />火箭落区</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-rose-500 inline-block" />残骸危险区</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-sky-400 inline-block" />溅落/发射场</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
