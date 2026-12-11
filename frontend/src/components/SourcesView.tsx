import React, { useState } from 'react'
import { AlertCircle, CheckCircle2, Loader2, Plus, Radio, TestTube2, Trash2 } from 'lucide-react'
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

  // Add Source Form
  const [srcName, setSrcName] = useState('')
  const [srcUrl, setSrcUrl] = useState('')
  const [srcChannel, setSrcChannel] = useState('space')
  const [srcCategory, setSrcCategory] = useState('自定义RSS')
  const [srcLang, setSrcLang] = useState('zh')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<string>('')

  // Add Channel Form
  const [chName, setChName] = useState('')
  const [chDesc, setChDesc] = useState('')
  const [chMode, setChMode] = useState<'space' | 'general' | 'none'>('general')

  const handleTest = async () => {
    if (!srcUrl.trim()) return
    setTesting(true)
    setTestResult('')
    try {
      const r = await api.testSource(srcUrl.trim())
      setTestResult(r.ok ? `✅ ${r.message}（样例：${r.sample_title?.slice(0, 40)}）` : `❌ ${r.message}`)
      if (r.ok && !srcName.trim() && r.feed_title) {
        setSrcName(r.feed_title)
      }
    } catch (e: any) {
      setTestResult(`❌ ${e.message}`)
    } finally {
      setTesting(false)
    }
  }

  const handleAddSource = async () => {
    if (!srcName.trim() || !srcUrl.trim()) {
      onToast('请填写名称与 RSS / RSSHub 链接', 'error')
      return
    }
    try {
      await api.saveSource({
        name: srcName.trim(),
        url: srcUrl.trim(),
        channel_id: srcChannel,
        source_type: 'rss',
        category: srcCategory.trim() || '自定义',
        lang: srcLang,
        enabled: true,
      })
      setSrcName('')
      setSrcUrl('')
      setTestResult('')
      await onReload()
      onToast('已添加消息源', 'success')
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
      description: chDesc.trim(),
      ai_filter_mode: chMode,
      enabled: true,
    })
    setChName('')
    setChDesc('')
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
    <div className="flex-1 overflow-y-auto p-5 mc-grid-bg">
      <div className="max-w-7xl mx-auto space-y-5">
        {/* Channels Section */}
        <section className="rounded-2xl border p-4 space-y-3" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center justify-between flex-wrap gap-2">
            <h2 className="text-sm font-bold flex items-center gap-2">
              <Radio className="w-4 h-4 text-sky-400" />
              内容频道管理（航天核心 + 可自定义扩展）
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {channels.map((c) => (
              <div
                key={c.id}
                className="p-3.5 rounded-xl border flex flex-col justify-between gap-2"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold">{c.name}</div>
                    <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                      {c.description || '自定义主题频道'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleToggleChannel(c)}
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                      c.enabled
                        ? 'bg-emerald-500/15 text-emerald-400 border-emerald-400/35'
                        : 'bg-slate-500/15 text-slate-400 border-slate-500/30'
                    }`}
                  >
                    {c.enabled ? '已启用' : '已暂停'}
                  </button>
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono pt-2 border-t" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                  <span>AI模式: {c.ai_filter_mode} · 启用源: {c.active_sources ?? 0}</span>
                  {c.id !== 'space' && (
                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteChannel(c.id)
                        await onReload()
                      }}
                      className="text-rose-400 hover:underline"
                    >
                      删除
                    </button>
                  )}
                </div>
              </div>
            ))}

            {/* Quick Create Channel Card */}
            <div className="p-3.5 rounded-xl border border-dashed space-y-2 text-xs" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="font-semibold text-sky-400">+ 新增扩展频道</div>
              <input
                type="text"
                value={chName}
                onChange={(e) => setChName(e.target.value)}
                placeholder="频道名（如 低空经济 / 半导体）"
                className="w-full px-2.5 py-1.5 rounded-lg border bg-transparent outline-none focus:border-sky-400"
                style={{ borderColor: 'var(--border-subtle)' }}
              />
              <div className="flex gap-1.5">
                <select
                  value={chMode}
                  onChange={(e) => setChMode(e.target.value as any)}
                  className="flex-1 px-2 py-1.5 rounded-lg border bg-slate-900 text-slate-200 text-xs"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <option value="general">AI 通用翻译摘要</option>
                  <option value="space">AI 航天严格过滤</option>
                  <option value="none">不走 AI（直通）</option>
                </select>
                <button
                  type="button"
                  onClick={handleAddChannel}
                  className="px-3 py-1.5 rounded-lg bg-sky-500 text-slate-950 font-semibold"
                >
                  创建
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* Add Custom RSS / RSSHub Source */}
        <section className="rounded-2xl border p-4 space-y-3" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
          <div className="text-sm font-bold flex items-center gap-2">
            <Plus className="w-4 h-4 text-sky-400" />
            挂载新消息源（支持任意 RSS / Atom / RSSHub 路由）
          </div>
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2 text-xs">
            <input
              type="text"
              value={srcName}
              onChange={(e) => setSrcName(e.target.value)}
              placeholder="来源名称（如 SpaceX 官方 X / RSSHub）"
              className="md:col-span-3 px-3 py-2 rounded-lg border bg-transparent outline-none focus:border-sky-400"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
            <input
              type="url"
              value={srcUrl}
              onChange={(e) => setSrcUrl(e.target.value)}
              placeholder="https://.../feed.xml 或 https://rsshub.app/..."
              className="md:col-span-4 px-3 py-2 rounded-lg border bg-transparent font-mono outline-none focus:border-sky-400"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
            <select
              value={srcChannel}
              onChange={(e) => setSrcChannel(e.target.value)}
              className="md:col-span-2 px-2.5 py-2 rounded-lg border bg-slate-900 text-slate-200"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              {channels.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleTest}
              disabled={testing}
              className="md:col-span-1 px-2.5 py-2 rounded-lg border hover:border-sky-400 flex items-center justify-center gap-1"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <TestTube2 className="w-3.5 h-3.5" />}
              测试
            </button>
            <button
              type="button"
              onClick={handleAddSource}
              className="md:col-span-2 px-3 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold"
            >
              挂载此源
            </button>
          </div>
          {testResult && <div className="text-xs font-mono text-sky-400">{testResult}</div>}
        </section>

        {/* Sources Health Table */}
        <section className="rounded-2xl border overflow-hidden" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
          <div className="px-4 py-3 border-b flex items-center justify-between flex-wrap gap-2" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="text-sm font-bold">已挂载数据源健康监控 ({visibleSources.length})</div>
            <div className="flex gap-1 text-xs">
              <button
                type="button"
                onClick={() => setFilterChannel('all')}
                className={`px-2.5 py-1 rounded-md ${filterChannel === 'all' ? 'bg-sky-500/15 text-sky-400' : ''}`}
              >
                全部
              </button>
              {channels.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setFilterChannel(c.id)}
                  className={`px-2.5 py-1 rounded-md ${filterChannel === c.id ? 'bg-sky-500/15 text-sky-400' : ''}`}
                >
                  {c.name}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}>
                <tr>
                  <th className="px-4 py-2.5 font-semibold">名称 / 分类</th>
                  <th className="px-4 py-2.5 font-semibold">频道</th>
                  <th className="px-4 py-2.5 font-semibold">类型</th>
                  <th className="px-4 py-2.5 font-semibold">健康状态</th>
                  <th className="px-4 py-2.5 font-semibold text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                {visibleSources.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-500/5">
                    <td className="px-4 py-2.5">
                      <div className="font-medium">{s.name}</div>
                      <div className="text-[10px] font-mono truncate max-w-sm" style={{ color: 'var(--text-muted)' }}>
                        {s.category} · {s.url}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 font-mono">{s.channel_id}</td>
                    <td className="px-4 py-2.5 font-mono uppercase">{s.source_type}</td>
                    <td className="px-4 py-2.5">
                      {s.last_status === 'ok' ? (
                        <span className="inline-flex items-center gap-1 text-emerald-400 font-mono">
                          <CheckCircle2 className="w-3.5 h-3.5" /> 正常 ({s.last_count ?? 0}条)
                        </span>
                      ) : s.last_status === 'error' ? (
                        <span className="inline-flex items-center gap-1 text-rose-400 font-mono" title={s.last_error}>
                          <AlertCircle className="w-3.5 h-3.5" /> 异常: {(s.last_error || '').slice(0, 36)}
                        </span>
                      ) : (
                        <span className="font-mono" style={{ color: 'var(--text-muted)' }}>待同步</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => handleToggleSource(s)}
                        className={`px-2 py-1 rounded text-[11px] border ${
                          s.enabled
                            ? 'border-emerald-400/35 text-emerald-400 bg-emerald-500/10'
                            : 'border-slate-500/30 text-slate-400'
                        }`}
                      >
                        {s.enabled ? '启用中' : '已停用'}
                      </button>
                      {s.source_type === 'rss' && (
                        <button
                          type="button"
                          onClick={() => handleDeleteSource(s.id)}
                          className="p-1 text-rose-400 hover:bg-rose-500/15 rounded align-middle"
                          title="删除"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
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
