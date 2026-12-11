import React, { useState } from 'react'
import { AlertCircle, CheckCircle2, Loader2, Plus, TestTube2, Trash2 } from 'lucide-react'
import { api } from '../api'
import type { Channel, SourceItem } from '../types'

interface Props {
  channels: Channel[]
  sources: SourceItem[]
  onReload: () => Promise<void>
  onToast: (msg: string, type?: 'info' | 'success' | 'error') => void
}

export const SourcesView: React.FC<Props> = ({ channels, sources, onReload, onToast }) => {
  const [filterChannel, setFilterChannel] = useState<string>('all')

  const [srcName, setSrcName] = useState('')
  const [srcUrl, setSrcUrl] = useState('')
  const [srcChannel, setSrcChannel] = useState('space')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<string>('')

  const [chName, setChName] = useState('')
  const [chMode, setChMode] = useState<'space' | 'general' | 'none'>('general')

  const handleTest = async () => {
    if (!srcUrl.trim()) return
    setTesting(true)
    setTestResult('')
    try {
      const r = await api.testSource(srcUrl.trim())
      setTestResult(r.ok ? `连通正常：${r.message}（样例：${r.sample_title?.slice(0, 40)}）` : `检测失败：${r.message}`)
      if (r.ok && !srcName.trim() && r.feed_title) setSrcName(r.feed_title)
    } catch (e: any) {
      setTestResult(`检测失败：${e.message}`)
    } finally {
      setTesting(false)
    }
  }

  const handleAddSource = async () => {
    if (!srcName.trim() || !srcUrl.trim()) {
      onToast('请填写名称与 RSS 或 RSSHub 链接', 'error')
      return
    }
    try {
      await api.saveSource({
        name: srcName.trim(),
        url: srcUrl.trim(),
        channel_id: srcChannel,
        source_type: 'rss',
        category: '自定义',
        lang: 'zh',
        enabled: true,
      })
      setSrcName('')
      setSrcUrl('')
      setTestResult('')
      await onReload()
      onToast('已挂载新消息源', 'success')
    } catch (e: any) {
      onToast(e.message || '添加失败', 'error')
    }
  }

  const handleToggleSource = async (s: SourceItem) => {
    await api.saveSource({ ...s, enabled: !s.enabled })
    await onReload()
  }

  const handleDeleteSource = async (id: string) => {
    await api.deleteSource(id)
    await onReload()
    onToast('已删除该消息源', 'info')
  }

  const handleAddChannel = async () => {
    if (!chName.trim()) {
      onToast('请输入频道名称', 'error')
      return
    }
    await api.saveChannel({
      name: chName.trim(),
      description: '自定义主题频道',
      ai_filter_mode: chMode,
      enabled: true,
    })
    setChName('')
    await onReload()
    onToast('已创建自定义频道', 'success')
  }

  const handleToggleChannel = async (c: Channel) => {
    await api.saveChannel({ ...c, enabled: !c.enabled })
    await onReload()
    onToast(`${c.name} 已${c.enabled ? '暂停抓取' : '启用抓取'}`, 'info')
  }

  const visibleSources = filterChannel === 'all' ? sources : sources.filter((s) => s.channel_id === filterChannel)

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-6xl mx-auto space-y-5">
        {/* Channels */}
        <section className="glass-panel rounded-[20px] p-5 space-y-4">
          <h1 className="text-[17px] font-semibold text-slate-900">内容频道管理</h1>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {channels.map((c) => (
              <div
                key={c.id}
                className="p-4 rounded-[14px] bg-white/65 border border-white/90 flex flex-col justify-between gap-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[15px] font-semibold text-slate-900">{c.name}</div>
                    <div className="text-[13px] text-slate-600 mt-0.5">{c.description || '自定义主题频道'}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleToggleChannel(c)}
                    className={`px-2.5 py-1 rounded-[8px] text-[13px] font-medium shrink-0 ${
                      c.enabled ? 'bg-emerald-50 text-[#047857]' : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {c.enabled ? '启用中' : '已暂停'}
                  </button>
                </div>
                <div className="flex items-center justify-between text-[13px] text-slate-500 pt-2 border-t border-slate-900/10 tabular-nums">
                  <span>模式：{c.ai_filter_mode} · 活跃源 {c.active_sources ?? 0}</span>
                  {c.id !== 'space' && (
                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteChannel(c.id)
                        await onReload()
                      }}
                      className="text-[#BE123C] hover:underline"
                    >
                      删除
                    </button>
                  )}
                </div>
              </div>
            ))}

            <div className="p-4 rounded-[14px] border border-dashed border-slate-900/15 bg-white/35 space-y-2.5">
              <div className="text-[14px] font-semibold text-[#1D4ED8]">新增扩展频道</div>
              <input
                type="text"
                value={chName}
                onChange={(e) => setChName(e.target.value)}
                placeholder="频道名（如 低空经济 / 半导体）"
                className="w-full px-3 py-1.5 rounded-[9px] text-[13px] glass-input"
              />
              <div className="flex gap-2">
                <select
                  value={chMode}
                  onChange={(e) => setChMode(e.target.value as any)}
                  className="flex-1 px-2.5 py-1.5 rounded-[9px] text-[13px] glass-input"
                >
                  <option value="general">AI 通用翻译摘要</option>
                  <option value="space">AI 航天严格过滤</option>
                  <option value="none">不走 AI 直通</option>
                </select>
                <button
                  type="button"
                  onClick={handleAddChannel}
                  className="px-3.5 py-1.5 rounded-[9px] bg-[#1D4ED8] text-white text-[13px] font-medium"
                >
                  创建
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* Add Custom RSS */}
        <section className="glass-panel rounded-[20px] p-5 space-y-3">
          <h2 className="text-[16px] font-semibold text-slate-900 flex items-center gap-1.5">
            <Plus className="w-4 h-4 text-[#1D4ED8]" />
            挂载新消息源（支持任意 RSS / Atom / RSSHub）
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
            <input
              type="text"
              value={srcName}
              onChange={(e) => setSrcName(e.target.value)}
              placeholder="来源名称"
              className="md:col-span-3 px-3 py-2 rounded-[10px] text-[13px] glass-input"
            />
            <input
              type="url"
              value={srcUrl}
              onChange={(e) => setSrcUrl(e.target.value)}
              placeholder="https://.../feed.xml 或 RSSHub 链接"
              className="md:col-span-4 px-3 py-2 rounded-[10px] text-[13px] glass-input"
            />
            <select
              value={srcChannel}
              onChange={(e) => setSrcChannel(e.target.value)}
              className="md:col-span-2 px-3 py-2 rounded-[10px] text-[13px] glass-input"
            >
              {channels.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleTest}
              disabled={testing}
              className="md:col-span-1 px-3 py-2 rounded-[10px] text-[13px] font-medium bg-white/80 border border-slate-900/12 text-slate-700 hover:bg-white flex items-center justify-center gap-1"
            >
              {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <TestTube2 className="w-4 h-4" />}
              测试
            </button>
            <button
              type="button"
              onClick={handleAddSource}
              className="md:col-span-2 px-3 py-2 rounded-[10px] text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white"
            >
              挂载此源
            </button>
          </div>
          {testResult && <div className="text-[13px] text-[#1D4ED8]">{testResult}</div>}
        </section>

        {/* Sources Table */}
        <section className="glass-panel rounded-[20px] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-900/10 flex items-center justify-between flex-wrap gap-2">
            <h2 className="text-[16px] font-semibold text-slate-900">数据源健康监控 ({visibleSources.length})</h2>
            <div className="flex gap-1 bg-slate-900/[0.04] p-1 rounded-[10px] text-[13px]">
              <button
                type="button"
                onClick={() => setFilterChannel('all')}
                className={`px-3 py-1 rounded-[7px] ${filterChannel === 'all' ? 'bg-white text-[#1D4ED8] font-semibold shadow-sm' : 'text-slate-600'}`}
              >
                全部
              </button>
              {channels.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setFilterChannel(c.id)}
                  className={`px-3 py-1 rounded-[7px] ${filterChannel === c.id ? 'bg-white text-[#1D4ED8] font-semibold shadow-sm' : 'text-slate-600'}`}
                >
                  {c.name}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-[13px] text-left">
              <thead className="bg-white/45 text-slate-600 border-b border-slate-900/10">
                <tr>
                  <th className="px-5 py-3 font-semibold">名称与地址</th>
                  <th className="px-4 py-3 font-semibold">频道</th>
                  <th className="px-4 py-3 font-semibold">类型</th>
                  <th className="px-4 py-3 font-semibold">最近同步状态</th>
                  <th className="px-5 py-3 font-semibold text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/8">
                {visibleSources.map((s) => (
                  <tr key={s.id} className="hover:bg-white/45">
                    <td className="px-5 py-3">
                      <div className="font-medium text-slate-900">{s.name}</div>
                      <div className="text-[13px] text-slate-500 truncate max-w-md">{s.url}</div>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{s.channel_id}</td>
                    <td className="px-4 py-3 text-slate-600">{s.source_type}</td>
                    <td className="px-4 py-3 tabular-nums">
                      {s.last_status === 'ok' ? (
                        <span className="inline-flex items-center gap-1 text-[#047857] font-medium">
                          <CheckCircle2 className="w-4 h-4" /> 正常（{s.last_count ?? 0} 条）
                        </span>
                      ) : s.last_status === 'error' ? (
                        <span className="inline-flex items-center gap-1 text-[#BE123C]" title={s.last_error}>
                          <AlertCircle className="w-4 h-4" /> {(s.last_error || '异常').slice(0, 32)}
                        </span>
                      ) : (
                        <span className="text-slate-500">待同步</span>
                      )}
                    </td>
                    <td className="px-5 py-3 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => handleToggleSource(s)}
                        className={`px-2.5 py-1 rounded-[8px] font-medium ${
                          s.enabled ? 'bg-emerald-50 text-[#047857]' : 'bg-slate-100 text-slate-500'
                        }`}
                      >
                        {s.enabled ? '启用中' : '已停用'}
                      </button>
                      {s.source_type === 'rss' && (
                        <button
                          type="button"
                          onClick={() => handleDeleteSource(s.id)}
                          className="p-1.5 text-slate-400 hover:text-[#BE123C] rounded-[8px] align-middle"
                          aria-label="删除"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  )
}
