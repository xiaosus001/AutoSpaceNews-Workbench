import React, { useEffect, useRef, useState } from 'react'
import { CheckCircle2, KeyRound, Loader2, LogOut, QrCode, RefreshCw, X } from 'lucide-react'
import { api } from '../api'
import type { AiConfig, BiliAccount } from '../types'

/* ============================================================
 * Native <dialog> Wrapper (follows Modern Web Guidance)
 * ============================================================ */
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
    if (open && !dlg.open) {
      dlg.showModal()
    } else if (!open && dlg.open) {
      dlg.close()
    }
  }, [open])

  return (
    <dialog
      ref={ref}
      className="mc-dialog"
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose()
      }}
    >
      <div className="flex items-center justify-between px-5 py-3.5 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
        <h1 className="text-sm font-semibold">{title}</h1>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭弹窗"
          className="p-1 rounded-md hover:bg-slate-500/15"
          style={{ color: 'var(--text-secondary)' }}
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="p-5 max-h-[78vh] overflow-y-auto">{children}</div>
    </dialog>
  )
}

/* ============================================================
 * Bilibili QR + Cookie Login Modal
 * ============================================================ */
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
    if (open && !account.logged_in && mode === 'qr') {
      loadQr()
    }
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
      } catch {
        // ignore transient poll error
      }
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
    <NativeModal open={open} title="哔哩哔哩账号绑定（图文动态直发）" onClose={onClose}>
      {account.logged_in ? (
        <div className="space-y-4">
          <div className="flex items-center gap-3 p-3.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10">
            <CheckCircle2 className="w-6 h-6 text-emerald-400 shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-semibold">{account.uname}</div>
              <div className="text-xs font-mono" style={{ color: 'var(--text-secondary)' }}>
                UID: {account.mid} · LV{account.level ?? '?'} · 登录凭证有效
              </div>
            </div>
          </div>
          <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            凭据已通过本地混淆文件加密存储（仅用于本机直连 B站动态接口，不经过任何第三方服务器）。
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={handleLogout}
              className="px-3 py-1.5 rounded-lg text-xs border border-rose-500/40 text-rose-400 hover:bg-rose-500/15 flex items-center gap-1.5"
            >
              <LogOut className="w-3.5 h-3.5" />
              解绑账号
            </button>
            <button type="button" onClick={onClose} className="px-4 py-1.5 rounded-lg text-xs bg-sky-500 text-slate-950 font-semibold">
              完成
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex gap-2 border-b pb-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
            <button
              type="button"
              onClick={() => setMode('qr')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 ${
                mode === 'qr' ? 'bg-pink-500/15 text-pink-400 border border-pink-400/35' : ''
              }`}
            >
              <QrCode className="w-3.5 h-3.5" />
              手机扫码登录（推荐）
            </button>
            <button
              type="button"
              onClick={() => setMode('cookie')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 ${
                mode === 'cookie' ? 'bg-pink-500/15 text-pink-400 border border-pink-400/35' : ''
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" />
              手动粘贴 Cookie
            </button>
          </div>

          {mode === 'qr' ? (
            <div className="flex flex-col items-center gap-3 py-2">
              <div className="w-48 h-48 rounded-xl bg-white p-2 flex items-center justify-center border">
                {loadingQr ? (
                  <Loader2 className="w-7 h-7 animate-spin text-slate-500" />
                ) : qrImg ? (
                  <img src={qrImg} alt="B站登录二维码" className="w-full h-full object-contain" />
                ) : null}
              </div>
              <div className="text-xs text-center font-medium text-sky-400">{qrStatus}</div>
              <button
                type="button"
                onClick={loadQr}
                className="text-xs flex items-center gap-1 hover:underline"
                style={{ color: 'var(--text-secondary)' }}
              >
                <RefreshCw className="w-3 h-3" /> 刷新二维码
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                在浏览器打开 t.bilibili.com，按 F12 → Network 复制任意请求头中的 Cookie（必须包含 <code>SESSDATA</code> 与 <code>bili_jct</code>）：
              </p>
              <textarea
                rows={4}
                value={cookieInput}
                onChange={(e) => setCookieInput(e.target.value)}
                placeholder="SESSDATA=xxx; bili_jct=xxx; DedeUserID=xxx; buvid3=xxx"
                className="w-full rounded-lg border p-2.5 text-xs font-mono bg-transparent outline-none focus:border-sky-400"
                style={{ borderColor: 'var(--border-subtle)' }}
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleCookieSubmit}
                  disabled={submitting}
                  className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-pink-500 hover:bg-pink-400 text-white disabled:opacity-50"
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

/* ============================================================
 * AI & System Settings Modal
 * ============================================================ */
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
      await api.saveAiConfig({
        ...cfg,
        api_key: apiKey.trim() || undefined,
      })
      await api.saveSettings({ interval })
      setApiKey('')
      onToast('配置已保存并立即生效', 'success')
      onSaved()
      onClose()
    } catch (e: any) {
      onToast(e.message || '保存失败', 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <NativeModal open={open} title="AI 模型引擎与系统设置" onClose={onClose}>
      <div className="space-y-3.5 text-xs">
        <div className="space-y-1">
          <label className="font-medium">
            API Key {cfg.has_key && <span className="text-emerald-400 font-normal">（已配置，留空保持不变）</span>}
          </label>
          <input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={cfg.has_key ? '••••••••（输入新密钥可覆盖）' : 'sk-...'}
            className="w-full px-3 py-2 rounded-lg border bg-transparent font-mono outline-none focus:border-sky-400"
            style={{ borderColor: 'var(--border-subtle)' }}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="font-medium">OpenAI 兼容 Base URL</label>
            <input
              type="text"
              value={cfg.base_url}
              onChange={(e) => setCfg({ ...cfg, base_url: e.target.value })}
              className="w-full px-3 py-2 rounded-lg border bg-transparent font-mono outline-none focus:border-sky-400"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
          </div>
          <div className="space-y-1">
            <label className="font-medium">模型名称</label>
            <input
              type="text"
              value={cfg.model}
              onChange={(e) => setCfg({ ...cfg, model: e.target.value })}
              className="w-full px-3 py-2 rounded-lg border bg-transparent font-mono outline-none focus:border-sky-400"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div className="space-y-1">
            <label className="font-medium">AI 并发批数</label>
            <input
              type="number"
              min={1}
              max={10}
              value={cfg.concurrency}
              onChange={(e) => setCfg({ ...cfg, concurrency: Number(e.target.value) })}
              className="w-full px-3 py-2 rounded-lg border bg-transparent font-mono"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
          </div>
          <div className="space-y-1">
            <label className="font-medium">自动更新(分钟)</label>
            <input
              type="number"
              min={10}
              max={1440}
              value={interval}
              onChange={(e) => setIntervalVal(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-lg border bg-transparent font-mono"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
          </div>
          <div className="space-y-1">
            <label className="font-medium">新闻保留(天)</label>
            <input
              type="number"
              min={1}
              max={90}
              value={cfg.max_days_to_keep}
              onChange={(e) => setCfg({ ...cfg, max_days_to_keep: Number(e.target.value) })}
              className="w-full px-3 py-2 rounded-lg border bg-transparent font-mono"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
          </div>
        </div>

        <div className="space-y-1">
          <label className="font-medium">可选 HTTP 代理（留空则自动跟随系统代理）</label>
          <input
            type="text"
            value={cfg.http_proxy}
            onChange={(e) => setCfg({ ...cfg, http_proxy: e.target.value })}
            placeholder="例如 http://127.0.0.1:7890"
            className="w-full px-3 py-2 rounded-lg border bg-transparent font-mono outline-none focus:border-sky-400"
            style={{ borderColor: 'var(--border-subtle)' }}
          />
        </div>

        <label className="flex items-center gap-2 cursor-pointer pt-1">
          <input
            type="checkbox"
            checked={cfg.fetch_images}
            onChange={(e) => setCfg({ ...cfg, fetch_images: e.target.checked })}
            className="accent-sky-400"
          />
          <span>刷新时自动补抓缺失封面的原文配图（og:image）</span>
        </label>

        <div className="flex justify-end gap-2 pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <button type="button" onClick={onClose} className="px-3.5 py-1.5 rounded-lg border" style={{ borderColor: 'var(--border-subtle)' }}>
            取消
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="px-4 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold disabled:opacity-50"
          >
            {saving ? '保存中...' : '保存配置'}
          </button>
        </div>
      </div>
    </NativeModal>
  )
}

/* ============================================================
 * Token Cost Stats Modal
 * ============================================================ */
export const CostsModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const [data, setData] = useState<any>(null)
  useEffect(() => {
    if (open) api.getCosts().then(setData).catch(() => {})
  }, [open])

  return (
    <NativeModal open={open} title="AI Token 用量与费用统计" onClose={onClose}>
      {!data ? (
        <div className="py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
          加载中...
        </div>
      ) : (
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-3 gap-2.5">
            <div className="p-3 rounded-xl border" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
              <div style={{ color: 'var(--text-muted)' }}>累计费用</div>
              <div className="text-lg font-mono font-bold text-sky-400 mt-0.5">¥{Number(data.total_cost || 0).toFixed(4)}</div>
            </div>
            <div className="p-3 rounded-xl border" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
              <div style={{ color: 'var(--text-muted)' }}>总 Tokens</div>
              <div className="text-lg font-mono font-bold mt-0.5">
                {(((data.total_input_tokens || 0) + (data.total_output_tokens || 0)) / 1000).toFixed(1)}k
              </div>
            </div>
            <div className="p-3 rounded-xl border" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
              <div style={{ color: 'var(--text-muted)' }}>刷新次数</div>
              <div className="text-lg font-mono font-bold text-emerald-400 mt-0.5">{data.refresh_count || 0}</div>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="font-semibold">最近调用记录</div>
            <div className="max-h-56 overflow-y-auto space-y-1">
              {(data.history || [])
                .slice()
                .reverse()
                .slice(0, 15)
                .map((h: any, i: number) => (
                  <div
                    key={i}
                    className="flex items-center justify-between px-2.5 py-1.5 rounded-lg border font-mono text-[11px]"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <span className="truncate">{h.time || h.timestamp} · {h.operation_type || 'refresh'}</span>
                    <span className="text-sky-400">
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
