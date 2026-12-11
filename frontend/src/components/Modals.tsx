import React, { useEffect, useRef, useState } from 'react'
import { CheckCircle2, KeyRound, Loader2, LogOut, QrCode, RefreshCw, X } from 'lucide-react'
import { api } from '../api'
import type { AiConfig, BiliAccount } from '../types'

const NativeModal: React.FC<{
  open: boolean
  title: string
  onClose: () => void
  children: React.ReactNode
}> = ({ open, title, onClose, children }) => {
  const ref = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dlg = ref.current
    if (!dlg) return
    if (open && !dlg.open) dlg.showModal()
    else if (!open && dlg.open) dlg.close()
  }, [open])

  return (
    <dialog
      ref={ref}
      className="monet-dialog"
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose()
      }}
    >
      <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#DCE4EE]">
        <h1 className="text-[15px] font-semibold text-[#182230]">{title}</h1>
        <button type="button" onClick={onClose} aria-label="关闭弹窗" className="p-1 rounded-[6px] text-[#62738A] hover:bg-[#EDF2F7]">
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="p-5 max-h-[80vh] overflow-y-auto">{children}</div>
    </dialog>
  )
}

export const BiliAuthModal: React.FC<{
  open: boolean
  account: BiliAccount
  onClose: () => void
  onUpdated: (acc: BiliAccount) => void
  onToast: (msg: string, type?: 'info' | 'success' | 'error') => void
}> = ({ open, account, onClose, onUpdated, onToast }) => {
  const [mode, setMode] = useState<'qr' | 'cookie'>('qr')
  const [qrImg, setQrImg] = useState('')
  const [qrKey, setQrKey] = useState('')
  const [qrStatus, setQrStatus] = useState('')
  const [loadingQr, setLoadingQr] = useState(false)
  const [cookieInput, setCookieInput] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const loadQr = async () => {
    setLoadingQr(true)
    setQrStatus('正在生成二维码...')
    try {
      const res = await api.generateBiliQr()
      setQrImg(res.qr_data_url)
      setQrKey(res.qrcode_key)
      setQrStatus('请打开手机哔哩哔哩 App 扫一扫')
    } catch (e: any) {
      setQrStatus(e.message || '生成二维码失败')
    } finally {
      setLoadingQr(false)
    }
  }

  useEffect(() => {
    if (open && !account.logged_in && mode === 'qr') loadQr()
  }, [open, account.logged_in, mode])

  useEffect(() => {
    if (!open || !qrKey || account.logged_in || mode !== 'qr') return
    const timer = window.setInterval(async () => {
      try {
        const r = await api.pollBiliQr(qrKey)
        setQrStatus(r.message)
        if (r.status === 'confirmed' && r.account) {
          window.clearInterval(timer)
          onUpdated(r.account)
          onToast(`已绑定 B站账号：${r.account.uname}`, 'success')
          onClose()
        } else if (r.status === 'expired') {
          window.clearInterval(timer)
        }
      } catch {}
    }, 2200)
    return () => window.clearInterval(timer)
  }, [open, qrKey, account.logged_in, mode])

  const handleCookieSubmit = async () => {
    if (!cookieInput.trim()) return
    setSubmitting(true)
    try {
      const res = await api.loginBiliCookie(cookieInput)
      if (res.account) onUpdated(res.account)
      onToast(res.message, 'success')
      setCookieInput('')
      onClose()
    } catch (e: any) {
      onToast(e.message || 'Cookie 验证失败', 'error')
    } finally {
      setSubmitting(false)
    }
  }

  const handleLogout = async () => {
    await api.logoutBili()
    onUpdated({ logged_in: false })
    onToast('已解绑 B站账号', 'info')
  }

  return (
    <NativeModal open={open} title="哔哩哔哩账号绑定" onClose={onClose}>
      {account.logged_in ? (
        <div className="space-y-4">
          <div className="flex items-center gap-3 p-3.5 rounded-[10px] bg-[#E9F3EE] border border-[#C5DFD2]">
            <CheckCircle2 className="w-5 h-5 text-[#3F7D63] shrink-0" />
            <div>
              <div className="text-[14px] font-semibold text-[#182230]">{account.uname}</div>
              <div className="text-[13px] text-[#445368] tabular-nums">UID {account.mid} · Lv{account.level ?? '?'}</div>
            </div>
          </div>
          <p className="text-[13px] text-[#445368]">凭据已通过 Windows DPAPI 加密存储在本地，仅用于本机直连 B站动态接口。</p>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={handleLogout} className="px-3 py-1.5 rounded-[7px] text-[13px] text-[#B84A5E] hover:bg-[#F9ECEF] flex items-center gap-1">
              <LogOut className="w-3.5 h-3.5" /> 解绑
            </button>
            <button type="button" onClick={onClose} className="px-4 py-1.5 rounded-[7px] text-[13px] font-semibold bg-[#4663AC] text-white">
              完成
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex bg-[#E6ECF2] p-0.5 rounded-[8px] text-[13px]">
            <button type="button" onClick={() => setMode('qr')} className={`flex-1 py-1.5 rounded-[6px] font-medium flex items-center justify-center gap-1.5 ${mode === 'qr' ? 'bg-[#FAFCFE] text-[#4663AC] shadow-sm' : 'text-[#445368]'}`}>
              <QrCode className="w-4 h-4" /> 手机扫码登录
            </button>
            <button type="button" onClick={() => setMode('cookie')} className={`flex-1 py-1.5 rounded-[6px] font-medium flex items-center justify-center gap-1.5 ${mode === 'cookie' ? 'bg-[#FAFCFE] text-[#4663AC] shadow-sm' : 'text-[#445368]'}`}>
              <KeyRound className="w-4 h-4" /> 手动粘贴 Cookie
            </button>
          </div>

          {mode === 'qr' ? (
            <div className="flex flex-col items-center gap-3 py-2">
              <div className="w-48 h-48 rounded-[12px] bg-white p-2 flex items-center justify-center border border-[#DCE4EE]">
                {loadingQr ? <Loader2 className="w-6 h-6 animate-spin text-[#62738A]" /> : qrImg ? <img src={qrImg} alt="B站登录二维码" className="w-full h-full object-contain" /> : null}
              </div>
              <div className="text-[13px] font-medium text-[#4663AC]">{qrStatus}</div>
              <button type="button" onClick={loadQr} className="text-[13px] text-[#445368] hover:text-[#182230] flex items-center gap-1">
                <RefreshCw className="w-3.5 h-3.5" /> 刷新二维码
              </button>
            </div>
          ) : (
            <div className="space-y-3 text-[13px]">
              <p className="text-[#445368]">复制浏览器 t.bilibili.com 请求头 Cookie（含 SESSDATA 与 bili_jct）：</p>
              <textarea rows={4} value={cookieInput} onChange={(e) => setCookieInput(e.target.value)} placeholder="SESSDATA=xxx; bili_jct=xxx; DedeUserID=xxx" className="w-full rounded-[8px] p-2.5 text-[13px] monet-input" />
              <div className="flex justify-end">
                <button type="button" onClick={handleCookieSubmit} disabled={submitting} className="px-4 py-1.5 rounded-[7px] text-[13px] font-semibold bg-[#4663AC] text-white disabled:opacity-50">
                  {submitting ? '验证中...' : '验证并保存'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </NativeModal>
  )
}

export const SettingsModal: React.FC<{
  open: boolean
  onClose: () => void
  onSaved: () => void
  onToast: (msg: string, type?: 'info' | 'success' | 'error') => void
}> = ({ open, onClose, onSaved, onToast }) => {
  const [cfg, setCfg] = useState<AiConfig>({
    provider: 'deepseek',
    base_url: 'https://api.deepseek.com',
    model: 'deepseek-v4-flash',
    concurrency: 4,
    http_proxy: '',
    fetch_images: true,
    max_days_to_keep: 14,
    schedule_mode: 'daily_twice',
    daily_times: ['07:30', '20:30'],
    token_saver: true,
    zh_direct_pass: true,
    rsshub_base: 'https://rsshub.app',
    has_key: false,
    autorouter_email: '',
    has_autorouter: false,
  })
  const [apiKey, setApiKey] = useState('')
  const [arEmail, setArEmail] = useState('')
  const [arPass, setArPass] = useState('')
  const [interval, setIntervalVal] = useState(240)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    Promise.all([api.getAiConfig(), api.getSettings()])
      .then(([aiCfg, st]) => {
        setCfg(aiCfg)
        setArEmail(aiCfg.autorouter_email || '')
        if (st.interval) setIntervalVal(st.interval)
      })
      .catch(() => {})
  }, [open])

  const time0 = cfg.daily_times?.[0] || '07:30'
  const time1 = cfg.daily_times?.[1] || '20:30'

  const handleSave = async () => {
    setSaving(true)
    try {
      await api.saveAiConfig({
        ...cfg,
        api_key: apiKey.trim() || undefined,
        autorouter_email: arEmail.trim(),
        autorouter_password: arPass.trim(),
      })
      await api.saveSettings({ interval })
      setApiKey('')
      setArPass('')
      onToast('配置与定时计划已保存生效', 'success')
      onSaved()
      onClose()
    } catch (e: any) {
      onToast(e.message || '保存失败', 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <NativeModal open={open} title="AI 省流、谷价定时刷新与中国航警设置" onClose={onClose}>
      <div className="space-y-4 text-[13px]">
        {/* Schedule & Off-peak */}
        <div className="p-3.5 rounded-[10px] bg-[#E9F3EE]/60 border border-[#C5DFD2] space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[#182230]">自动刷新计划（DeepSeek 00:30–08:30 谷价半价）</span>
            <button
              type="button"
              onClick={() => setCfg({ ...cfg, schedule_mode: 'daily_twice', daily_times: ['07:30', '00:35'] })}
              className="text-[#3F7D63] font-medium hover:underline"
            >
              一键设双谷价 (07:30+00:35)
            </button>
          </div>
          <div className="flex gap-2 items-center flex-wrap">
            <select
              value={cfg.schedule_mode}
              onChange={(e) => setCfg({ ...cfg, schedule_mode: e.target.value as any })}
              className="px-2.5 py-1.5 rounded-[7px] monet-input"
            >
              <option value="daily_twice">每日早晚两次定时（推荐）</option>
              <option value="interval">固定分钟间隔</option>
            </select>

            {cfg.schedule_mode === 'daily_twice' ? (
              <>
                <label className="flex items-center gap-1.5">
                  <span className="text-[#445368]">早班</span>
                  <input
                    type="time"
                    value={time0}
                    onChange={(e) => setCfg({ ...cfg, daily_times: [e.target.value, time1] })}
                    className="px-2 py-1 rounded-[7px] tabular-nums monet-input"
                  />
                </label>
                <label className="flex items-center gap-1.5">
                  <span className="text-[#445368]">晚班</span>
                  <input
                    type="time"
                    value={time1}
                    onChange={(e) => setCfg({ ...cfg, daily_times: [time0, e.target.value] })}
                    className="px-2 py-1 rounded-[7px] tabular-nums monet-input"
                  />
                </label>
              </>
            ) : (
              <label className="flex items-center gap-1.5">
                <span className="text-[#445368]">每</span>
                <input
                  type="number"
                  min={15}
                  max={1440}
                  value={interval}
                  onChange={(e) => setIntervalVal(Number(e.target.value))}
                  className="w-20 px-2 py-1 rounded-[7px] tabular-nums monet-input"
                />
                <span>分钟</span>
              </label>
            )}
          </div>
        </div>

        {/* Token Saver Toggles */}
        <div className="space-y-2">
          <label className="flex items-center gap-2 cursor-pointer text-[#182230]">
            <input type="checkbox" checked={cfg.token_saver} onChange={(e) => setCfg({ ...cfg, token_saver: e.target.checked })} className="accent-[#4663AC] w-4 h-4" />
            <span><strong>极致省 Token 模式</strong>（通用媒体本地快筛 + 省略无关输出 + KV 缓存，省 70%+）</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer text-[#182230]">
            <input type="checkbox" checked={cfg.zh_direct_pass} onChange={(e) => setCfg({ ...cfg, zh_direct_pass: e.target.checked })} className="accent-[#4663AC] w-4 h-4" />
            <span><strong>中文航天源 0 Token 直通</strong>（中文源直接本地打标签入库，仅改写 B站文案时调 AI）</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer text-[#445368]">
            <input type="checkbox" checked={cfg.fetch_images} onChange={(e) => setCfg({ ...cfg, fetch_images: e.target.checked })} className="accent-[#4663AC] w-4 h-4" />
            <span>刷新时自动补抓缺失封面的原文配图</span>
          </label>
        </div>

        {/* AI API Settings */}
        <div className="pt-3 border-t border-[#DCE4EE] space-y-3">
          <div className="space-y-1">
            <label className="font-medium text-[#182230] block">
              AI API Key {cfg.has_key && <span className="text-[#3F7D63] font-normal">（已 DPAPI 加密，留空不变）</span>}
            </label>
            <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={cfg.has_key ? '••••••••' : 'sk-...'} className="w-full px-3 py-1.5 rounded-[7px] monet-input" />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="font-medium text-[#182230] block">Base URL</label>
              <input type="text" value={cfg.base_url} onChange={(e) => setCfg({ ...cfg, base_url: e.target.value })} className="w-full px-2.5 py-1.5 rounded-[7px] monet-input" />
            </div>
            <div className="space-y-1">
              <label className="font-medium text-[#182230] block">模型名</label>
              <input type="text" value={cfg.model} onChange={(e) => setCfg({ ...cfg, model: e.target.value })} className="w-full px-2.5 py-1.5 rounded-[7px] monet-input" />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div className="space-y-1">
              <label className="font-medium text-[#182230] block">并发批数</label>
              <input type="number" min={1} max={10} value={cfg.concurrency} onChange={(e) => setCfg({ ...cfg, concurrency: Number(e.target.value) })} className="w-full px-2.5 py-1.5 rounded-[7px] tabular-nums monet-input" />
            </div>
            <div className="space-y-1">
              <label className="font-medium text-[#182230] block">保留天数</label>
              <input type="number" min={1} max={90} value={cfg.max_days_to_keep} onChange={(e) => setCfg({ ...cfg, max_days_to_keep: Number(e.target.value) })} className="w-full px-2.5 py-1.5 rounded-[7px] tabular-nums monet-input" />
            </div>
            <div className="space-y-1">
              <label className="font-medium text-[#182230] block">可选代理</label>
              <input type="text" value={cfg.http_proxy} onChange={(e) => setCfg({ ...cfg, http_proxy: e.target.value })} placeholder="http://127.0.0.1:7897" className="w-full px-2.5 py-1.5 rounded-[7px] monet-input" />
            </div>
          </div>
        </div>

        {/* China 9-FIR Autorouter Optional Auth */}
        <div className="pt-3 border-t border-[#DCE4EE] space-y-2">
          <div className="font-medium text-[#182230]">
            中国 9 大飞行情报区航警（可选：Autorouter.aero 免费账号）
            {cfg.has_autorouter && <span className="text-[#3F7D63] font-normal ml-1.5">已绑定</span>}
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <input type="email" value={arEmail} onChange={(e) => setArEmail(e.target.value)} placeholder="Autorouter 邮箱" className="px-2.5 py-1.5 rounded-[7px] monet-input" />
            <input type="password" value={arPass} onChange={(e) => setArPass(e.target.value)} placeholder={cfg.has_autorouter ? '留空保持原密码' : 'Autorouter 密码'} className="px-2.5 py-1.5 rounded-[7px] monet-input" />
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-3 border-t border-[#DCE4EE]">
          <button type="button" onClick={onClose} className="px-3.5 py-1.5 rounded-[7px] bg-[#F4F7FA] border border-[#C5D2E0] text-[#445368]">
            取消
          </button>
          <button type="button" onClick={handleSave} disabled={saving} className="px-4 py-1.5 rounded-[7px] bg-[#4663AC] hover:bg-[#375194] text-white font-semibold disabled:opacity-50">
            {saving ? '保存中...' : '保存并立即生效'}
          </button>
        </div>
      </div>
    </NativeModal>
  )
}

export const CostsModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const [data, setData] = useState<any>(null)
  useEffect(() => {
    if (open) api.getCosts().then(setData).catch(() => {})
  }, [open])

  return (
    <NativeModal open={open} title="AI Token 用量与谷价费用统计" onClose={onClose}>
      {!data ? (
        <div className="py-10 text-center text-[13px] text-[#62738A]">加载中...</div>
      ) : (
        <div className="space-y-4 text-[13px]">
          <div className="grid grid-cols-3 gap-2.5">
            <div className="p-3 rounded-[9px] bg-[#F4F7FA] border border-[#DCE4EE]">
              <div className="text-[#62738A]">累计费用</div>
              <div className="text-[18px] font-semibold tabular-nums text-[#4663AC] mt-0.5">¥{Number(data.total_cost || 0).toFixed(4)}</div>
            </div>
            <div className="p-3 rounded-[9px] bg-[#F4F7FA] border border-[#DCE4EE]">
              <div className="text-[#62738A]">总 Tokens</div>
              <div className="text-[18px] font-semibold tabular-nums text-[#182230] mt-0.5">
                {(((data.total_input_tokens || 0) + (data.total_output_tokens || 0)) / 1000).toFixed(1)}k
              </div>
            </div>
            <div className="p-3 rounded-[9px] bg-[#F4F7FA] border border-[#DCE4EE]">
              <div className="text-[#62738A]">刷新次数</div>
              <div className="text-[18px] font-semibold tabular-nums text-[#3F7D63] mt-0.5">{data.refresh_count || 0}</div>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="font-semibold text-[#182230]">最近调用记录</div>
            <div className="max-h-56 overflow-y-auto divide-y divide-[#DCE4EE]">
              {(data.history || []).slice().reverse().slice(0, 15).map((h: any, i: number) => (
                <div key={i} className="flex items-center justify-between py-2 tabular-nums">
                  <span className="text-[#445368] truncate">{h.time || h.timestamp} · {h.operation_type || 'refresh'}</span>
                  <span className="text-[#182230] font-medium ml-3 shrink-0">
                    {((h.input_tokens || 0) + (h.output_tokens || 0)).toLocaleString()} tok · ¥{Number(h.cost || 0).toFixed(4)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </NativeModal>
  )
}
