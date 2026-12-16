import React, { useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import { toPng } from 'html-to-image'
import { Camera, Crosshair, Loader2, Maximize2, Radio, RefreshCw, Rocket, Send } from 'lucide-react'
import { api } from '../api'
import type { LaunchItem, LaunchSite, LiveStation, NotamItem } from '../types'

interface Props {
  notams: NotamItem[]
  launchSites: LaunchSite[]
  launches: LaunchItem[]
  stations: LiveStation[]
  onReloadNotams: () => Promise<void>
  onOpenFullMap: () => void
  onSnapshotToStudio: (imgUrl: string, notam: NotamItem | null) => void
  onLoadLaunchToStudio: (launch: LaunchItem) => void
  onToast: (msg: string, type?: 'info' | 'success' | 'error') => void
}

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

function formatTMinus(iso: string, nowMs: number): string {
  if (!iso) return '待定'
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return iso
  const diff = t - nowMs
  const sign = diff >= 0 ? 'T-' : 'T+'
  const s = Math.abs(diff) / 1000
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  return `${sign}${d > 0 ? `${d}d ` : ''}${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

export const RadarMiniPane: React.FC<Props> = ({
  notams,
  launchSites,
  launches,
  stations,
  onReloadNotams,
  onOpenFullMap,
  onSnapshotToStudio,
  onLoadLaunchToStudio,
  onToast,
}) => {
  const [subTab, setSubTab] = useState<'radar' | 'launches'>('radar')
  const [capturing, setCapturing] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [nowMs, setNowMs] = useState(Date.now())
  const mapElRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const groupRef = useRef<L.LayerGroup | null>(null)

  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 30000)
    return () => window.clearInterval(t)
  }, [])

  // Init compact Leaflet map when radar tab active
  useEffect(() => {
    if (subTab !== 'radar' || !mapElRef.current) return
    if (!mapRef.current) {
      const map = L.map(mapElRef.current, {
        center: [28, 108],
        zoom: 3,
        preferCanvas: true,
        zoomControl: false,
        attributionControl: false,
      })
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}', {
        crossOrigin: 'anonymous',
        maxZoom: 18,
      }).addTo(map)
      mapRef.current = map
      groupRef.current = L.layerGroup().addTo(map)
    }

    const ro = new ResizeObserver(() => mapRef.current?.invalidateSize())
    ro.observe(mapElRef.current)
    setTimeout(() => mapRef.current?.invalidateSize(), 120)

    return () => {
      ro.disconnect()
      if (mapRef.current) {
        mapRef.current.remove()
        mapRef.current = null
        groupRef.current = null
      }
    }
  }, [subTab])

  const fitAllNotams = () => {
    const map = mapRef.current
    if (!map) return
    const pts = notams.flatMap((n) => (n.polygons || []).flat())
    if (pts.length >= 3) {
      map.fitBounds(L.latLngBounds(pts as L.LatLngExpression[]), { padding: [26, 26], maxZoom: 7 })
    } else {
      map.setView([28, 108], 3)
    }
  }

  // Render NOTAM polygons + pulsing beacons + launch sites + stations
  useEffect(() => {
    if (subTab !== 'radar' || !groupRef.current || !mapRef.current) return
    const group = groupRef.current
    group.clearLayers()

    launchSites.forEach((s) => {
      L.circleMarker([s.lat, s.lon], {
        radius: 4.5,
        color: '#ffffff',
        weight: 1.5,
        fillColor: '#3B6E52',
        fillOpacity: 0.9,
      })
        .bindTooltip(s.name)
        .addTo(group)
    })

    stations.forEach((st) => {
      const color = st.norad_id === 48274 ? '#2F6B4F' : '#556B63'
      L.circleMarker([st.lat, st.lon], {
        radius: 5.5,
        color: '#ffffff',
        weight: 2,
        fillColor: color,
        fillOpacity: 1,
      })
        .bindTooltip(`${st.name} (${st.alt_km}km)`)
        .addTo(group)
    })

    notams.filter((n) => !n.is_expired).forEach((n) => {
      const isUpcoming = n.time_status === 'upcoming'
      const color = isUpcoming ? '#3B6E52' : (HAZARD_COLORS[n.hazard_type] || '#A36733')
      ;(n.polygons || []).forEach((poly) => {
        if (!poly || poly.length < 3) return
        L.polygon(poly as L.LatLngExpression[], {
          color,
          weight: isUpcoming ? 1.8 : 2.2,
          dashArray: isUpcoming ? '5 4' : undefined,
          fillColor: color,
          fillOpacity: isUpcoming ? 0.2 : 0.32,
        })
          .bindPopup(
            `<div style="font-size:13px"><strong>${escapeHtml(n.title)}</strong><div style="color:#46544A;margin-top:3px">${escapeHtml(n.valid_from || '')} ${n.valid_to ? '→ ' + escapeHtml(n.valid_to) : ''}</div><div style="color:#3B6E52;margin-top:2px">${escapeHtml(n.nearest_site || n.region)}</div></div>`
          )
          .addTo(group)
      })

      if (n.center_lat != null && n.center_lon != null) {
        const icon = L.divIcon({
          className: '',
          iconSize: [14, 14],
          iconAnchor: [7, 7],
          html: isUpcoming
            ? `<div class="notam-beacon"><div class="notam-beacon-core" style="background:${color}"></div></div>`
            : `<div class="notam-beacon"><span class="notam-beacon-ring" style="background:${color}"></span><div class="notam-beacon-core" style="background:${color}"></div></div>`,
        })
        L.marker([n.center_lat, n.center_lon], { icon })
          .bindTooltip(n.short_label || n.code || n.title.slice(0, 20), { permanent: true, direction: 'top', offset: [0, -8], className: 'notam-map-label' })
          .addTo(group)
      }
    })

    // Auto-focus to active NOTAMs so user immediately sees them drawn!
    if (notams.length > 0) {
      fitAllNotams()
    }
  }, [subTab, notams, launchSites, stations])

  const handleCapture = async () => {
    if (!stageRef.current) return
    setCapturing(true)
    try {
      const dataUrl = await toPng(stageRef.current, { cacheBust: true, pixelRatio: 2, backgroundColor: '#e4ebf2' })
      const saved = await api.saveMapSnapshot(dataUrl)
      onSnapshotToStudio(saved.url, notams[0] || null)
      onToast('航警雷达图已截入下方 B站创作台', 'success')
    } catch (e: any) {
      onToast('截图失败：' + (e?.message || ''), 'error')
    } finally {
      setCapturing(false)
    }
  }

  const handleRefreshNotam = async () => {
    setRefreshing(true)
    try {
      const r = await api.refreshNotams()
      await onReloadNotams()
      onToast(`已刷新航警，命中 ${r.fetched} 条`, 'success')
    } catch (e: any) {
      onToast(e.message || '刷新失败', 'error')
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <section className="monet-pane flex flex-col overflow-hidden h-full">
      <div className="px-3 py-1.5 border-b border-[#D4DDD4] flex items-center justify-between gap-2 shrink-0 bg-[#F1F4F1]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setSubTab('radar')}
            className={`px-2 py-0.5 rounded-[6px] text-[13px] font-medium flex items-center gap-1 ${
              subTab === 'radar' ? 'bg-[#FAFBF9] text-[#3B6E52] shadow-sm border border-[#D4DDD4]' : 'text-[#46544A]'
            }`}
          >
            <Radio className="w-3.5 h-3.5" />
            航警雷达 ({notams.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('launches')}
            className={`px-2 py-0.5 rounded-[6px] text-[13px] font-medium flex items-center gap-1 ${
              subTab === 'launches' ? 'bg-[#FAFBF9] text-[#3B6E52] shadow-sm border border-[#D4DDD4]' : 'text-[#46544A]'
            }`}
          >
            <Rocket className="w-3.5 h-3.5" />
            发射倒计时 ({launches.length})
          </button>
        </div>

        <div className="flex items-center gap-1">
          {subTab === 'radar' && (
            <>
              <button
                type="button"
                onClick={fitAllNotams}
                className="p-1 rounded-[6px] text-[#46544A] hover:text-[#3B6E52] hover:bg-[#E1E9E1]"
                title="聚焦全部生效航警"
              >
                <Crosshair className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleRefreshNotam}
                disabled={refreshing}
                className="p-1 rounded-[6px] text-[#46544A] hover:text-[#3B6E52] hover:bg-[#E1E9E1]"
                title="刷新航警"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={handleCapture}
                disabled={capturing}
                className="px-2 py-0.5 rounded-[6px] text-[13px] font-medium bg-[#D5E2D5] text-[#3B6E52] hover:bg-[#3B6E52] hover:text-white flex items-center gap-1 crisp-transition"
                title="一键截图塞入下方 B站创作台"
              >
                {capturing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Camera className="w-3 h-3" />}
                入稿
              </button>
            </>
          )}
          <button
            type="button"
            onClick={onOpenFullMap}
            className="p-1 rounded-[6px] text-[#46544A] hover:text-[#3B6E52] hover:bg-[#E1E9E1]"
            title="打开全屏航警地图与手动粘贴解析"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {subTab === 'radar' ? (
        <div ref={stageRef} className="flex-1 relative min-h-0">
          <div ref={mapElRef} className="w-full h-full" />
          <div className="pointer-events-none absolute bottom-2 left-2 z-[400] px-2 py-1 rounded-[6px] bg-[#FAFBF9]/92 border border-[#D4DDD4] text-[12px] text-[#46544A] flex items-center gap-2">
            <span className="font-semibold text-[#1B241E]">生效航警 {notams.length}</span>
            {stations.length > 0 && <span className="text-[#2F6B4F]">· 空间站 {stations.length}</span>}
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto divide-y divide-[#D4DDD4]">
          {launches.slice(0, 15).map((ln) => (
            <div key={ln.id} className="px-3 py-2 hover:bg-[#F1F4F1] flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-[#1B241E] truncate">{ln.name}</div>
                <div className="text-[13px] text-[#6C7B70] tabular-nums truncate">
                  <span className="font-semibold text-[#A36733]">{formatTMinus(ln.net, nowMs)}</span> · {ln.provider}
                </div>
              </div>
              <button
                type="button"
                onClick={() => onLoadLaunchToStudio(ln)}
                className="px-2 py-1 rounded-[6px] text-[13px] font-medium bg-[#D5E2D5] text-[#3B6E52] hover:bg-[#3B6E52] hover:text-white shrink-0 flex items-center gap-1"
              >
                <Send className="w-3 h-3" />
                预告
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
