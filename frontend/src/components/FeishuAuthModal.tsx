import React, { useEffect, useRef, useState } from 'react'
import { CheckCircle2, ExternalLink, KeyRound, Loader2, LogOut, SearchCheck, Table2, X } from 'lucide-react'
import { api } from '../api'
import type { FeishuStatus } from '../types'

interface Props {
  open: boolean
  status: FeishuStatus
  onClose: () => void
  onUpdated: (st: FeishuStatus) => void
  onToast: (msg: string, type?: 'info' | 'success' | 'error') => void
}

export const FeishuAuthModal: React.FC<Props> = ({
  open,
  status,
  onClose,
  onUpdated,
  onToast,
}) => {
  const dlgRef = useRef<HTMLDialogElement>(null)
  const [appId, setAppId] = useState('')
  const [appSecret, setAppSecret] = useState('')
  const [tableUrl, setTableUrl] = useState('')
  const [saving, setSaving] = useState(false)
  const [inspecting, setInspecting] = useState(false)
  const [inspectInfo, setInspectInfo] = useState<string>('')

  useEffect(() => {
    const dlg = dlgRef.current
    if (!dlg) return
    if (open && !dlg.open) dlg.showModal()
    else if (!open && dlg.open) dlg.close()
  }, [open])

  useEffect(() => {
    if (!open) return
    setAppId(status.app_id || '')
    setTableUrl(status.table_url || '')
    setAppSecret('')
    setInspectInfo('')
  }, [open, status.app_id, status.table_url])

  const handleSaveConfig = async () => {
    setSaving(true)
    try {
      const res = await api.saveFeishuConfig({
        app_id: appId.trim(),
        app_secret: appSecret.trim() || undefined,
        table_url: tableUrl.trim(),
      })
      onUpdated(res.status)
      setAppSecret('')
      onToast('飞书配置已加密保存（本地 DPAPI）', 'success')
    } catch (e: any) {
      onToast(e.message || '保存失败', 'error')
    } finally {
      setSaving(false)
    }
  }

  const handleOAuth = async () => {
    try {
      if (appId.trim() || appSecret.trim() || tableUrl.trim() !== status.table_url) {
        const saved = await api.saveFeishuConfig({
          app_id: appId.trim(),
          app_secret: appSecret.trim() || undefined,
          table_url: tableUrl.trim(),
        })
        onUpdated(saved.status)
        setAppSecret('')
      }
      const res = await api.getFeishuOAuthUrl()
      window.open(res.url, 'feishu_oauth', 'width=640,height=720')
      onToast('已打开飞书个人授权窗口，确认后自动绑定', 'info')
    } catch (e: any) {
      onToast(e.message || '发起飞书授权失败', 'error')
    }
  }

  const handleInspect = async () => {
    if (!tableUrl.trim()) {
      onToast('请先粘贴飞书多维表格链接', 'error')
      return
    }
    setInspecting(true)
    setInspectInfo('')
    try {
      if (tableUrl.trim() !== status.table_url) {
        const saved = await api.saveFeishuConfig({ table_url: tableUrl.trim() })
        onUpdated(saved.status)
      }
      const res = await api.inspectFeishuTable(tableUrl.trim())
      const fieldNames = res.fields.map((f) => f.field_name).join('、')
      setInspectInfo(`连通成功（只读未改动）：${res.title || '多维表格'} · 共 ${res.fields.length} 列（${fieldNames}）`)
      const refreshed = await api.getFeishuStatus()
      onUpdated(refreshed)
      onToast('已只读同步表头结构', 'success')
    } catch (e: any) {
      setInspectInfo(`检测失败：${e.message || '请先完成飞书个人授权，或检查企业是否限制外部应用'}`)
      onToast(e.message || '只读检测失败', 'error')
    } finally {
      setInspecting(false)
    }
  }

  const handleLogout = async () => {
    const res = await api.logoutFeishu()
    onUpdated(res.status)
    onToast('已解除飞书个人账号授权', 'info')
  }

  return (
    <dialog
      ref={dlgRef}
      className="monet-dialog"
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === dlgRef.current) onClose()
      }}
    >
      <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#D4DDD4] bg-[#F1F4F1]">
        <div className="flex items-center gap-2">
          <Table2 className="w-4 h-4 text-[#3B6E52]" />
          <h1 className="text-[15px] font-semibold text-[#1B241E]">飞书多维表格绑定（个人身份）</h1>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭弹窗"
          className="p-1 rounded-[6px] text-[#6C7B70] hover:bg-[#E1E9E1]"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-5 space-y-4 text-[13px] max-h-[80vh] overflow-y-auto bg-[#FAFBF9]">
        {open && (<>
        {status.logged_in ? (
          <div className="p-3 rounded-[9px] bg-[#D5E2D5] border border-[#B4CBB4] flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-[#2F6B4F] font-medium">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>已授权个人飞书：{status.user_name || '个人账号'}</span>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="px-2.5 py-1 rounded-[6px] text-[12px] bg-[#FAFBF9] border border-[#B4CBB4] text-[#B24A5C] hover:bg-[#F5E6E9] flex items-center gap-1"
            >
              <LogOut className="w-3.5 h-3.5" />
              解绑
            </button>
          </div>
        ) : (
          <div className="p-3 rounded-[9px] bg-[#F1F4F1] border border-[#D4DDD4] text-[#46544A] leading-relaxed">
            使用你自己的个人飞书应用授权（<code className="text-[#3B6E52]">user_access_token</code>），仅以本人身份读写你有编辑权限的表格，<strong>不会向文档拥有者发送任何申请或通知</strong>。
          </div>
        )}

        <div className="space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="font-medium text-[#1B241E] block">飞书 App ID</label>
              <input
                type="text"
                autoComplete="off"
                value={appId}
                onChange={(e) => setAppId(e.target.value)}
                placeholder="cli_xxxxxxxxxxxxxxxx"
                className="w-full px-2.5 py-1.5 rounded-[7px] monet-input"
              />
            </div>
            <div className="space-y-1">
              <label className="font-medium text-[#1B241E] block">
                飞书 App Secret {status.has_app && <span className="text-[#2F6B4F] font-normal">（已加密保存）</span>}
              </label>
              <input
                type="password"
                autoComplete="new-password"
                value={appSecret}
                onChange={(e) => setAppSecret(e.target.value)}
                placeholder={status.has_app ? '留空保持原密钥' : '粘贴 App Secret'}
                className="w-full px-2.5 py-1.5 rounded-[7px] monet-input"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="font-medium text-[#1B241E] block">目标多维表格链接（/wiki/... 或 /base/...）</label>
            <input
              type="url"
              value={tableUrl}
              onChange={(e) => setTableUrl(e.target.value)}
              placeholder="https://xxx.feishu.cn/wiki/... ?table=tbl..."
              className="w-full px-2.5 py-1.5 rounded-[7px] monet-input"
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 flex-wrap pt-2 border-t border-[#D4DDD4]">
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={handleSaveConfig}
              disabled={saving}
              className="px-3 py-1.5 rounded-[7px] bg-[#F1F4F1] border border-[#BCC9BC] text-[#46544A] hover:text-[#1B241E] font-medium disabled:opacity-50"
            >
              {saving ? '保存中...' : '保存配置'}
            </button>
            <button
              type="button"
              onClick={handleInspect}
              disabled={inspecting || !status.logged_in}
              className="px-3 py-1.5 rounded-[7px] bg-[#D5E2D5] text-[#3B6E52] hover:bg-[#3B6E52] hover:text-white font-medium flex items-center gap-1 disabled:opacity-45 crisp-transition"
              title="纯只读测试连通并同步表头单选选项，不会改动表格"
            >
              {inspecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <SearchCheck className="w-3.5 h-3.5" />}
              只读检测表头
            </button>
          </div>

          <button
            type="button"
            onClick={handleOAuth}
            className="px-3.5 py-1.5 rounded-[7px] bg-[#3B6E52] hover:bg-[#2D5840] text-white font-semibold flex items-center gap-1.5 crisp-transition"
          >
            <KeyRound className="w-3.5 h-3.5" />
            {status.logged_in ? '重新授权飞书' : '授权个人飞书'}
            <ExternalLink className="w-3 h-3" />
          </button>
        </div>

        {inspectInfo && (
          <div
            className={`p-2.5 rounded-[8px] text-[12px] leading-relaxed border ${
              inspectInfo.startsWith('连通成功')
                ? 'bg-[#D5E2D5] border-[#B4CBB4] text-[#2F6B4F]'
                : 'bg-[#F5E6E9] border-[#E0BBC2] text-[#B24A5C]'
            }`}
          >
            {inspectInfo}
          </div>
        )}
        </>)}
      </div>
    </dialog>
  )
}
