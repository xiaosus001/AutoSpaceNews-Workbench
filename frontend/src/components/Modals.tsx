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
      className="glass-dialog"
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose()
      }}
    >
      <div className="flex items-center justify-between px-6 py-4 border-b border-slate-900/10">
        <h1 className="text-[16px] font-semibold text-slate-900">{title}</h1>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭弹窗"
          className="p-1.5 rounded-[8px] text-slate-500 hover:text-slate-900 hover:bg-slate-900/5"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="p-6 max-h-[78vh] overflow-y-auto">{children}</div>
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
          <div className="flex items-center gap-3 p-4 rounded-[14px] bg-emerald-50/80 border border-emerald-200/70">
            <CheckCircle2 className="w-6 h-6 text-[#047857] shrink-0" />
            <div>
              <div className="text-[15px] font-semibold text-slate-900">{account.uname}</div>
              <div className="text-[13px] text-slate-600 tabular-nums">
                UID {account.mid} · Lv{account.level ?? '?'} · 凭证有效
              </div>
            </div>
          </div>
          <p className="text-[13px] text-slate-600 leading-relaxed">
            凭据已使用 Windows DPAPI 系统级加密保存在本机，仅用于直连 B站动态接口。
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={handleLogout}
              className="px-3.5 py-2 rounded-[10px] text-[13px] font-medium text-[#BE123C] hover:bg-rose-50 flex items-center gap-1.5"
            >
              <LogOut className="w-4 h-4" />
              解绑账号
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-[10px] text-[13px] font-semibold bg-[#1D4ED8] text-white"
            >
              完成
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex bg-slate-900/[0.04] p-1 rounded-[10px] text-[13px]">
            <button
              type="button"
              onClick={() => setMode('qr')}
              className={`flex-1 py-1.5 rounded-[7px] font-medium flex items-center justify-center gap-1.5 ${
                mode === 'qr' ? 'bg-white text-[#1D4ED8] shadow-sm' : 'text-slate-600'
              }`}
            >
              <QrCode className="w-4 h-4" />
              手机扫码登录
            </button>
            <button
              type="button"
              onClick={() => setMode('cookie')}
              className={`flex-1 py-1.5 rounded-[7px] font-medium flex items-center justify-center gap-1.5 ${
                mode === 'cookie' ? 'bg-white text-[#1D4ED8] shadow-sm' : 'text-slate-600'
              }`}
            >
              <KeyRound className="w-4 h-4" />
              手动粘贴 Cookie
            </button>
          </div>

          {mode === 'qr' ? (
            <div className="flex flex-col items-center gap-3 py-2">
              <div className="w-48 h-48 rounded-[16px] bg-white p-2.5 flex items-center justify-center border border-slate-900/10 shadow-sm">
                {loadingQr ? (
                  <Loader2 className="w-7 h-7 animate-spin text-slate-400" />
                ) : qrImg ? (
                  <img src={qrImg} alt="B站登录二维码" className="w-full h-full object-contain" />
                ) : null}
              </div>
              <div className="text-[13px] font-medium text-[#1D4ED8]">{qrStatus}</div>
              <button
                type="button"
                onClick={loadQr}
                className="text-[13px] text-slate-600 hover:text-slate-900 flex items-center gap-1"
              >
                <RefreshCw className="w-3.5 h-3.5" /> 刷新二维码
              </button>
            </div>
          ) : (
            <div className="space-y-3 text-[13px]">
              <p className="text-slate-600">
                在浏览器打开 t.bilibili.com，复制请求头中的 Cookie（需包含 SESSDATA 与 bili_jct）：
              </p>
              <textarea
                rows={4}
                value={cookieInput}
                onChange={(e) => setCookieInput(e.target.value)}
                placeholder="SESSDATA=xxx; bili_jct=xxx; DedeUserID=xxx; buvid3=xxx"
                className="w-full rounded-[10px] p-3 text-[13px] glass-input"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleCookieSubmit}
                  disabled={submitting}
                  className="px-4 py-2 rounded-[10px] text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white disabled:opacity-50"
                >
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
    has_key: false,
  })
  const [apiKey, setApiKey] = useState('')
  const [interval, setIntervalVal] = useState(240)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    Promise.all([api.getAiConfig(), api.getSettings()])
      .then(([aiCfg, st]) => {
        setCfg(aiCfg)
        if (st.interval) setIntervalVal(st.interval)
      })
      .catch(() => {})
  }, [open])

  const handleSave = async () => {
    setSaving(true)
    try {
      await api.saveAiConfig({ ...cfg, api_key: apiKey.trim() || undefined })
      await api.saveSettings({ interval })
      setApiKey('')
      onToast('配置已保存', 'success')
      onSaved()
      onClose()
    } catch (e: any) {
      onToast(e.message || '保存失败', 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <NativeModal open={open} title="AI 模型与系统设置" onClose={onClose}>
      <div className="space-y-4 text-[13px]">
        <div className="space-y-1.5">
          <label className="font-medium text-slate-800 block">
            API Key {cfg.has_key && <span className="text-[#047857] font-normal">（已加密存储，留空保持不变）</span>}
          </label>
          <input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={cfg.has_key ? '••••••••' : 'sk-...'}
            className="w-full px-3 py-2 rounded-[10px] glass-input"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="font-medium text-slate-800 block">Base URL</label>
            <input
              type="text"
              value={cfg.base_url}
              onChange={(e) => setCfg({ ...cfg, base_url: e.target.value })}
              className="w-full px-3 py-2 rounded-[10px] glass-input"
            />
          </div>
          <div className="space-y-1.5">
            <label className="font-medium text-slate-800 block">模型名称</label>
            <input
              type="text"
              value={cfg.model}
              onChange={(e) => setCfg({ ...cfg, model: e.target.value })}
              className="w-full px-3 py-2 rounded-[10px] glass-input"
            />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div className="space-y-1.5">
            <label className="font-medium text-slate-800 block">AI 并发数</label>
            <input
              type="number"
              min={1}
              max={10}
              value={cfg.concurrency}
              onChange={(e) => setCfg({ ...cfg, concurrency: Number(e.target.value) })}
              className="w-full px-3 py-2 rounded-[10px] tabular-nums glass-input"
            />
          </div>
          <div className="space-y-1.5">
            <label className="font-medium text-slate-800 block">刷新间隔(分)</label>
            <input
              type="number"
              min={10}
              max={1440}
              value={interval}
              onChange={(e) => setIntervalVal(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-[10px] tabular-nums glass-input"
            />
          </div>
          <div className="space-y-1.5">
            <label className="font-medium text-slate-800 block">保留天数</label>
            <input
              type="number"
              min={1}
              max={90}
              value={cfg.max_days_to_keep}
              onChange={(e) => setCfg({ ...cfg, max_days_to_keep: Number(e.target.value) })}
              className="w-full px-3 py-2 rounded-[10px] tabular-nums glass-input"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="font-medium text-slate-800 block">可选 HTTP 代理（留空自动跟随系统代理）</label>
          <input
            type="text"
            value={cfg.http_proxy}
            onChange={(e) => setCfg({ ...cfg, http_proxy: e.target.value })}
            placeholder="例如 http://127.0.0.1:7897"
            className="w-full px-3 py-2 rounded-[10px] glass-input"
          />
        </div>

        <label className="flex items-center gap-2 cursor-pointer text-slate-700">
          <input
            type="checkbox"
            checked={cfg.fetch_images}
            onChange={(e) => setCfg({ ...cfg, fetch_images: e.target.checked })}
            className="accent-[#1D4ED8] w-4 h-4"
          />
          <span>刷新时自动补抓缺失封面的原文配图</span>
        </label>

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-900/10">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-[10px] bg-white/80 border border-slate-900/12 text-slate-700 font-medium"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="px-4 py-2 rounded-[10px] bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-semibold disabled:opacity-50"
          >
            {saving ? '保存中...' : '保存配置'}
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
    <NativeModal open={open} title="AI Token 用量与费用统计" onClose={onClose}>
      {!data ? (
        <div className="py-10 text-center text-[13px] text-slate-500">加载中...</div>
      ) : (
        <div className="space-y-5 text-[13px]">
          <div className="grid grid-cols-3 gap-3">
            <div className="p-3.5 rounded-[14px] bg-white/75 border border-white">
              <div className="text-slate-500">累计费用</div>
              <div className="text-[19px] font-semibold tabular-nums text-[#1D4ED8] mt-1">
                ¥{Number(data.total_cost || 0).toFixed(4)}
              </div>
            </div>
            <div className="p-3.5 rounded-[14px] bg-white/75 border border-white">
              <div className="text-slate-500">总 Tokens</div>
              <div className="text-[19px] font-semibold tabular-nums text-slate-900 mt-1">
                {(((data.total_input_tokens || 0) + (data.total_output_tokens || 0)) / 1000).toFixed(1)}k
              </div>
            </div>
            <div className="p-3.5 rounded-[14px] bg-white/75 border border-white">
              <div className="text-slate-500">刷新次数</div>
              <div className="text-[19px] font-semibold tabular-nums text-[#047857] mt-1">
                {data.refresh_count || 0}
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="font-semibold text-slate-800">最近调用记录</div>
            <div className="max-h-56 overflow-y-auto divide-y divide-slate-900/8">
              {(data.history || [])
                .slice()
                .reverse()
                .slice(0, 15)
                .map((h: any, i: number) => (
                  <div key={i} className="flex items-center justify-between py-2 tabular-nums">
                    <span className="text-slate-600 truncate">
                      {h.time || h.timestamp} · {h.operation_type || 'refresh'}
                    </span>
                    <span className="text-slate-900 font-medium ml-3 shrink-0">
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
