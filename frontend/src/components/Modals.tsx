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
      <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#D4DDD4]">
        <h1 className="text-[15px] font-semibold text-[#1B241E]">{title}</h1>
        <button type="button" onClick={onClose} aria-label="关闭弹窗" className="p-1 rounded-[6px] text-[#6C7B70] hover:bg-[#E1E9E1]">
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="p-5 max-h-[80vh] overflow-y-auto">{open ? children : null}</div>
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
          <div className="flex items-center gap-3 p-3.5 rounded-[10px] bg-[#D5E2D5] border border-[#B4CBB4]">
            <CheckCircle2 className="w-5 h-5 text-[#2F6B4F] shrink-0" />
            <div>
              <div className="text-[14px] font-semibold text-[#1B241E]">{account.uname}</div>
              <div className="text-[13px] text-[#46544A] tabular-nums">UID {account.mid} · Lv{account.level ?? '?'}</div>
            </div>
          </div>
          <p className="text-[13px] text-[#46544A]">凭据已通过 Windows DPAPI 加密存储在本地，仅用于本机直连 B站动态接口。</p>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={handleLogout} className="px-3 py-1.5 rounded-[7px] text-[13px] text-[#B24A5C] hover:bg-[#F5E6E9] flex items-center gap-1">
              <LogOut className="w-3.5 h-3.5" /> 解绑
            </button>
            <button type="button" onClick={onClose} className="px-4 py-1.5 rounded-[7px] text-[13px] font-semibold bg-[#3B6E52] text-white">
              完成
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex bg-[#E1E9E1] p-0.5 rounded-[8px] text-[13px]">
            <button type="button" onClick={() => setMode('qr')} className={`flex-1 py-1.5 rounded-[6px] font-medium flex items-center justify-center gap-1.5 ${mode === 'qr' ? 'bg-[#FAFBF9] text-[#3B6E52] shadow-sm' : 'text-[#46544A]'}`}>
              <QrCode className="w-4 h-4" /> 手机扫码登录
            </button>
            <button type="button" onClick={() => setMode('cookie')} className={`flex-1 py-1.5 rounded-[6px] font-medium flex items-center justify-center gap-1.5 ${mode === 'cookie' ? 'bg-[#FAFBF9] text-[#3B6E52] shadow-sm' : 'text-[#46544A]'}`}>
              <KeyRound className="w-4 h-4" /> 手动粘贴 Cookie
            </button>
          </div>

          {mode === 'qr' ? (
            <div className="flex flex-col items-center gap-3 py-2">
              <div className="w-48 h-48 rounded-[12px] bg-white p-2 flex items-center justify-center border border-[#D4DDD4]">
                {loadingQr ? <Loader2 className="w-6 h-6 animate-spin text-[#6C7B70]" /> : qrImg ? <img src={qrImg} alt="B站登录二维码" className="w-full h-full object-contain" /> : null}
              </div>
              <div className="text-[13px] font-medium text-[#3B6E52]">{qrStatus}</div>
              <button type="button" onClick={loadQr} className="text-[13px] text-[#46544A] hover:text-[#1B241E] flex items-center gap-1">
                <RefreshCw className="w-3.5 h-3.5" /> 刷新二维码
              </button>
            </div>
          ) : (
            <div className="space-y-3 text-[13px]">
              <p className="text-[#46544A]">复制浏览器 t.bilibili.com 请求头 Cookie（含 SESSDATA 与 bili_jct）：</p>
              <textarea rows={4} value={cookieInput} onChange={(e) => setCookieInput(e.target.value)} placeholder="SESSDATA=xxx; bili_jct=xxx; DedeUserID=xxx" className="w-full rounded-[8px] p-2.5 text-[13px] monet-input" />
              <div className="flex justify-end">
                <button type="button" onClick={handleCookieSubmit} disabled={submitting} className="px-4 py-1.5 rounded-[7px] text-[13px] font-semibold bg-[#3B6E52] text-white disabled:opacity-50">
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
    ai_budget_mode: 'low_limit',
    daily_cost_limit_cny: 0.5,
    rsshub_base: 'https://rsshub.app',
    has_key: false,
    autorouter_email: '',
    has_autorouter: false,
  })
  const [todayCost, setTodayCost] = useState(0)
  const [apiKey, setApiKey] = useState('')
  const [arEmail, setArEmail] = useState('')
  const [arPass, setArPass] = useState('')
  const [interval, setIntervalVal] = useState(240)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    Promise.all([api.getAiConfig(), api.getSettings(), api.getCosts().catch(() => null)])
      .then(([aiCfg, st, costs]) => {
        setCfg({
          ...aiCfg,
          ai_budget_mode: aiCfg.ai_budget_mode || 'low_limit',
          daily_cost_limit_cny: aiCfg.daily_cost_limit_cny ?? 0.5,
        })
        setArEmail(aiCfg.autorouter_email || '')
        if (st.interval) setIntervalVal(st.interval)
        if (costs && typeof costs.today_cost_cny === 'number') setTodayCost(costs.today_cost_cny)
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
    <NativeModal open={open} title="AI 消耗模式、谷价定时刷新与航警设置" onClose={onClose}>
      <div className="space-y-4 text-[13px]">
        {/* AI Budget Mode & Daily Circuit Breaker */}
        <div className="p-3.5 rounded-[10px] bg-[#F1F4F1] border border-[#D4DDD4] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[#1B241E]">Token 消耗模式（防止不知情后台耗费）</span>
            <span className="text-[11px] tabular-nums text-[#46544A]">今日已消费 ¥{todayCost.toFixed(4)}</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setCfg({ ...cfg, ai_budget_mode: 'low_limit' })}
              className={`p-2.5 rounded-[8px] border text-left crisp-transition ${
                (cfg.ai_budget_mode || 'low_limit') === 'low_limit'
                  ? 'bg-[#D5E2D5] border-[#2F6B4F] text-[#1B241E]'
                  : 'bg-[#FAFBF9] border-[#D4DDD4] text-[#46544A] hover:border-[#BCC9BC]'
              }`}
            >
              <div className="font-semibold text-[12px] text-[#2F6B4F]">低限度消耗（推荐默认）</div>
              <div className="text-[11px] text-[#46544A] mt-0.5 leading-snug">
                中文源 0 Token 本地直通，外媒仅做极速中文标题+简略概要翻译（约 ¥0.01/次）；400 字短文/改写/PPT 均手动触发。
              </div>
            </button>
            <button
              type="button"
              onClick={() => setCfg({ ...cfg, ai_budget_mode: 'high_auto' })}
              className={`p-2.5 rounded-[8px] border text-left crisp-transition ${
                cfg.ai_budget_mode === 'high_auto'
                  ? 'bg-[#D5E2D5] border-[#3B6E52] text-[#1B241E]'
                  : 'bg-[#FAFBF9] border-[#D4DDD4] text-[#46544A] hover:border-[#BCC9BC]'
              }`}
            >
              <div className="font-semibold text-[12px] text-[#3B6E52]">高限度全自动</div>
              <div className="text-[11px] text-[#46544A] mt-0.5 leading-snug">
                后台同步时自动调用 AI 过滤、翻译外媒标题与提炼中文摘要（受下方每日熔断上限保护）。
              </div>
            </button>
          </div>
          <div className="flex items-center justify-between gap-2 pt-1 text-[12px]">
            <span className="text-[#46544A]">每日费用熔断上限（超额自动降级回低限度，0 为不限）</span>
            <div className="flex items-center gap-1 shrink-0">
              <span className="text-[#6C7B70]">¥</span>
              <input
                type="number"
                min={0}
                max={100}
                step={0.1}
                value={cfg.daily_cost_limit_cny ?? 0.5}
                onChange={(e) => setCfg({ ...cfg, daily_cost_limit_cny: Math.max(0, Number(e.target.value) || 0) })}
                className="w-20 px-2 py-1 rounded-[7px] tabular-nums monet-input text-right"
              />
              <span className="text-[#6C7B70]">/ 天</span>
            </div>
          </div>
        </div>

        {/* Schedule & Off-peak */}
        <div className="p-3.5 rounded-[10px] bg-[#D5E2D5]/60 border border-[#B4CBB4] space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[#1B241E]">自动刷新计划（DeepSeek 00:30–08:30 谷价半价）</span>
            <button
              type="button"
              onClick={() => setCfg({ ...cfg, schedule_mode: 'daily_twice', daily_times: ['07:30', '00:35'] })}
              className="text-[#2F6B4F] font-medium hover:underline"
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
                  <span className="text-[#46544A]">早班</span>
                  <input
                    type="time"
                    value={time0}
                    onChange={(e) => setCfg({ ...cfg, daily_times: [e.target.value, time1] })}
                    className="px-2 py-1 rounded-[7px] tabular-nums monet-input"
                  />
                </label>
                <label className="flex items-center gap-1.5">
                  <span className="text-[#46544A]">晚班</span>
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
                <span className="text-[#46544A]">每</span>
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
          <label className="flex items-center gap-2 cursor-pointer text-[#1B241E]">
            <input type="checkbox" checked={cfg.token_saver} onChange={(e) => setCfg({ ...cfg, token_saver: e.target.checked })} className="accent-[#3B6E52] w-4 h-4" />
            <span><strong>极致省 Token 模式</strong>（通用媒体本地快筛 + 省略无关输出 + KV 缓存，省 70%+）</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer text-[#1B241E]">
            <input type="checkbox" checked={cfg.zh_direct_pass} onChange={(e) => setCfg({ ...cfg, zh_direct_pass: e.target.checked })} className="accent-[#3B6E52] w-4 h-4" />
            <span><strong>中文航天源 0 Token 直通</strong>（中文源直接本地打标签入库，仅改写 B站文案时调 AI）</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer text-[#46544A]">
            <input type="checkbox" checked={cfg.fetch_images} onChange={(e) => setCfg({ ...cfg, fetch_images: e.target.checked })} className="accent-[#3B6E52] w-4 h-4" />
            <span>刷新时自动补抓缺失封面的原文配图</span>
          </label>
        </div>

        {/* AI API Settings */}
        <div className="pt-3 border-t border-[#D4DDD4] space-y-3">
          <div className="space-y-1">
            <label className="font-medium text-[#1B241E] block">
              AI API Key {cfg.has_key && <span className="text-[#2F6B4F] font-normal">（已 DPAPI 加密，留空不变）</span>}
            </label>
            <input type="password" autoComplete="new-password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={cfg.has_key ? '••••••••' : 'sk-...'} className="w-full px-3 py-1.5 rounded-[7px] monet-input" />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="font-medium text-[#1B241E] block">Base URL</label>
              <input type="text" value={cfg.base_url} onChange={(e) => setCfg({ ...cfg, base_url: e.target.value })} className="w-full px-2.5 py-1.5 rounded-[7px] monet-input" />
            </div>
            <div className="space-y-1">
              <label className="font-medium text-[#1B241E] block">模型名</label>
              <input type="text" value={cfg.model} onChange={(e) => setCfg({ ...cfg, model: e.target.value })} className="w-full px-2.5 py-1.5 rounded-[7px] monet-input" />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div className="space-y-1">
              <label className="font-medium text-[#1B241E] block">并发批数</label>
              <input type="number" min={1} max={10} value={cfg.concurrency} onChange={(e) => setCfg({ ...cfg, concurrency: Number(e.target.value) })} className="w-full px-2.5 py-1.5 rounded-[7px] tabular-nums monet-input" />
            </div>
            <div className="space-y-1">
              <label className="font-medium text-[#1B241E] block">保留天数</label>
              <input type="number" min={1} max={90} value={cfg.max_days_to_keep} onChange={(e) => setCfg({ ...cfg, max_days_to_keep: Number(e.target.value) })} className="w-full px-2.5 py-1.5 rounded-[7px] tabular-nums monet-input" />
            </div>
            <div className="space-y-1">
              <label className="font-medium text-[#1B241E] block">可选代理</label>
              <input type="text" value={cfg.http_proxy} onChange={(e) => setCfg({ ...cfg, http_proxy: e.target.value })} placeholder="http://127.0.0.1:7897" className="w-full px-2.5 py-1.5 rounded-[7px] monet-input" />
            </div>
          </div>
        </div>

        {/* China 9-FIR + US Space FIR Autorouter Optional Auth */}
        <div className="pt-3 border-t border-[#D4DDD4] space-y-2">
          <div className="font-medium text-[#1B241E]">
            中美航天航警自动抓取（免费注册 Autorouter.aero 账号，覆盖中国 9 大 FIR + 星舰/卡角/范登堡）
            {cfg.has_autorouter && <span className="text-[#2F6B4F] font-normal ml-1.5">已绑定</span>}
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <input type="email" autoComplete="off" value={arEmail} onChange={(e) => setArEmail(e.target.value)} placeholder="Autorouter 邮箱" className="px-2.5 py-1.5 rounded-[7px] monet-input" />
            <input type="password" autoComplete="new-password" value={arPass} onChange={(e) => setArPass(e.target.value)} placeholder={cfg.has_autorouter ? '留空保持原密码' : 'Autorouter 密码'} className="px-2.5 py-1.5 rounded-[7px] monet-input" />
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-3 border-t border-[#D4DDD4]">
          <button type="button" onClick={onClose} className="px-3.5 py-1.5 rounded-[7px] bg-[#F1F4F1] border border-[#BCC9BC] text-[#46544A]">
            取消
          </button>
          <button type="button" onClick={handleSave} disabled={saving} className="px-4 py-1.5 rounded-[7px] bg-[#3B6E52] hover:bg-[#2D5840] text-white font-semibold disabled:opacity-50">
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

  const tot = data?.total || data || {}
  const totalCost = Number(tot.cost ?? tot.total_cost ?? 0)
  const totalTokens = Number(
    tot.total_tokens ?? ((tot.input_tokens || tot.total_input_tokens || 0) + (tot.output_tokens || tot.total_output_tokens || 0))
  )
  const refreshCount = Number(tot.refresh_count ?? data?.refresh_count ?? 0)
  const avgCost = Number(data?.average?.cost ?? (refreshCount > 0 ? totalCost / refreshCount : 0))

  return (
    <NativeModal open={open} title="AI Token 用量与谷价费用统计" onClose={onClose}>
      {!data ? (
        <div className="py-10 text-center text-[13px] text-[#6C7B70]">加载中...</div>
      ) : (
        <div className="space-y-4 text-[13px]">
          <div className="grid grid-cols-3 gap-2.5">
            <div className="p-3 rounded-[9px] bg-[#F1F4F1] border border-[#D4DDD4]">
              <div className="text-[#6C7B70]">累计费用</div>
              <div className="text-[18px] font-semibold tabular-nums text-[#3B6E52] mt-0.5">¥{totalCost.toFixed(4)}</div>
              <div className="text-[12px] text-[#6C7B70] tabular-nums mt-0.5">单次均 ¥{avgCost.toFixed(4)}</div>
            </div>
            <div className="p-3 rounded-[9px] bg-[#F1F4F1] border border-[#D4DDD4]">
              <div className="text-[#6C7B70]">总 Tokens</div>
              <div className="text-[18px] font-semibold tabular-nums text-[#1B241E] mt-0.5">
                {(totalTokens / 1000).toFixed(1)}k
              </div>
              <div className="text-[12px] text-[#6C7B70] tabular-nums mt-0.5">
                入 {((tot.input_tokens || 0) / 1000).toFixed(0)}k / 出 {((tot.output_tokens || 0) / 1000).toFixed(0)}k
              </div>
            </div>
            <div className="p-3 rounded-[9px] bg-[#F1F4F1] border border-[#D4DDD4]">
              <div className="text-[#6C7B70]">刷新次数</div>
              <div className="text-[18px] font-semibold tabular-nums text-[#2F6B4F] mt-0.5">{refreshCount}</div>
              <div className="text-[12px] text-[#6C7B70] tabular-nums mt-0.5">
                最近 {data?.history?.length || 0} 条日志
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="font-semibold text-[#1B241E]">最近调用记录</div>
            <div className="max-h-56 overflow-y-auto divide-y divide-[#D4DDD4]">
              {(data.history || []).slice().reverse().slice(0, 15).map((h: any, i: number) => (
                <div key={i} className="flex items-center justify-between py-2 tabular-nums">
                  <span className="text-[#46544A] truncate">{h.time || h.timestamp} · {h.operation_type || 'refresh'}</span>
                  <span className="text-[#1B241E] font-medium ml-3 shrink-0">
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
