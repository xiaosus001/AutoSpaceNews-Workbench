import React, { useEffect, useState } from 'react'
import { AlertCircle, CheckCircle2, Loader2, Plus, Sparkles, TestTube2, Trash2 } from 'lucide-react'
import { api } from '../api'
import type { Channel, RsshubPreset, SourceItem } from '../types'

interface Props {
  channels: Channel[]
  sources: SourceItem[]
  onReload: () => Promise<void>
  onToast: (msg: string, type?: 'info' | 'success' | 'error') => void
}

const AI_MODE_LABELS: Record<string, string> = {
  space: 'AI 航天过滤',
  general: 'AI 通用摘要',
  none: '不走 AI（0 Token）',
}

export const SourcesView: React.FC<Props> = ({ channels, sources, onReload, onToast }) => {
  const channelNameMap = Object.fromEntries(channels.map((c) => [c.id, c.name]))
  const [filterChannel, setFilterChannel] = useState<string>('all')
  const [rsshubBase, setRsshubBase] = useState('https://rsshub.app')
  const [presets, setPresets] = useState<RsshubPreset[]>([])

  const [srcName, setSrcName] = useState('')
  const [srcUrl, setSrcUrl] = useState('')
  const [srcChannel, setSrcChannel] = useState('space')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState('')

  const [chName, setChName] = useState('')
  const [chMode, setChMode] = useState<'space' | 'general' | 'none'>('general')

  useEffect(() => {
    api.getRsshubPresets().then((r) => {
      setRsshubBase(r.rsshub_base || 'https://rsshub.app')
      setPresets(r.presets || [])
    }).catch(() => {})
  }, [])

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
      onToast('请填写名称与 RSS / RSSHub 链接', 'error')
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

  const handleMountPreset = async (p: RsshubPreset) => {
    const base = rsshubBase.trim().replace(/\/+$/, '') || 'https://rsshub.app'
    const fullUrl = `${base}${p.path}`
    await api.saveSource({
      name: p.name,
      url: fullUrl,
      channel_id: 'space',
      source_type: 'rss',
      category: p.category,
      lang: p.lang,
      enabled: true,
    })
    await onReload()
    onToast(`已一键挂载 RSSHub 源：${p.name}`, 'success')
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
    if (!chName.trim()) return
    await api.saveChannel({ name: chName.trim(), description: '自定义频道', ai_filter_mode: chMode, enabled: true })
    setChName('')
    await onReload()
    onToast('已创建自定义频道', 'success')
  }

  const handleToggleChannel = async (c: Channel) => {
    await api.saveChannel({ ...c, enabled: !c.enabled })
    await onReload()
  }

  const visibleSources = filterChannel === 'all' ? sources : sources.filter((s) => s.channel_id === filterChannel)

  return (
    <div className="flex-1 overflow-y-auto p-4">
      <div className="max-w-6xl mx-auto space-y-4">
        {/* Channels */}
        <section className="monet-pane p-4 space-y-3">
          <h1 className="text-[16px] font-semibold text-[#1B241E]">内容频道管理</h1>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {channels.map((c) => (
              <div key={c.id} className="p-3.5 rounded-[8px] bg-[#F1F4F1] border border-[#D4DDD4] flex flex-col justify-between gap-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[14px] font-semibold text-[#1B241E]">{c.name}</div>
                    <div className="text-[13px] text-[#6C7B70] mt-0.5">{c.description}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleToggleChannel(c)}
                    className={`px-2 py-0.5 rounded-[6px] text-[13px] font-medium shrink-0 ${
                      c.enabled ? 'bg-[#D5E2D5] text-[#2F6B4F]' : 'bg-[#E1E9E1] text-[#6C7B70]'
                    }`}
                  >
                    {c.enabled ? '启用中' : '已暂停'}
                  </button>
                </div>
                <div className="flex items-center justify-between text-[13px] text-[#6C7B70] pt-2 border-t border-[#D4DDD4] tabular-nums">
                  <span>模式：{AI_MODE_LABELS[c.ai_filter_mode] || c.ai_filter_mode} · 活跃源 {c.active_sources ?? 0}</span>
                  {c.id !== 'space' && (
                    <button type="button" onClick={async () => { await api.deleteChannel(c.id); await onReload() }} className="text-[#B24A5C] hover:underline">
                      删除
                    </button>
                  )}
                </div>
              </div>
            ))}

            <div className="p-3.5 rounded-[8px] border border-dashed border-[#BCC9BC] bg-[#FAFBF9] space-y-2">
              <div className="text-[13px] font-semibold text-[#3B6E52]">新增扩展频道</div>
              <input
                type="text"
                value={chName}
                onChange={(e) => setChName(e.target.value)}
                placeholder="频道名（如 低空经济 / 半导体）"
                className="w-full px-2.5 py-1.5 rounded-[7px] text-[13px] monet-input"
              />
              <div className="flex gap-1.5">
                <select value={chMode} onChange={(e) => setChMode(e.target.value as any)} className="flex-1 px-2 py-1.5 rounded-[7px] text-[13px] monet-input">
                  <option value="general">AI 通用摘要</option>
                  <option value="space">AI 航天过滤</option>
                  <option value="none">不走 AI（0 Token）</option>
                </select>
                <button type="button" onClick={handleAddChannel} className="px-3 py-1.5 rounded-[7px] bg-[#3B6E52] text-white text-[13px] font-medium">
                  创建
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* RSSHub One-Click Social Presets */}
        <section className="monet-pane p-4 space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <h2 className="text-[15px] font-semibold text-[#1B241E] flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-[#3B6E52]" />
              RSSHub 社交大V一键挂载模板（X / 微博）
            </h2>
            <div className="flex items-center gap-2 text-[13px]">
              <span className="text-[#6C7B70]">RSSHub 实例：</span>
              <input
                type="url"
                value={rsshubBase}
                onChange={(e) => setRsshubBase(e.target.value)}
                className="w-56 px-2.5 py-1 rounded-[7px] text-[13px] monet-input"
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {presets.map((p) => {
              const mounted = sources.some((s) => s.url.endsWith(p.path))
              return (
                <button
                  key={p.path}
                  type="button"
                  disabled={mounted}
                  onClick={() => handleMountPreset(p)}
                  className={`px-3 py-1.5 rounded-[7px] text-[13px] border crisp-transition flex items-center gap-1.5 ${
                    mounted
                      ? 'bg-[#D5E2D5] border-[#B4CBB4] text-[#2F6B4F]'
                      : 'bg-[#F1F4F1] border-[#D4DDD4] text-[#1B241E] hover:border-[#3B6E52] hover:text-[#3B6E52]'
                  }`}
                >
                  <span>{p.name}</span>
                  <span className="text-[#6C7B70]">{mounted ? '已挂载' : '+ 挂载'}</span>
                </button>
              )
            })}
          </div>
        </section>

        {/* Add Custom RSS */}
        <section className="monet-pane p-4 space-y-2.5">
          <h2 className="text-[15px] font-semibold text-[#1B241E] flex items-center gap-1.5">
            <Plus className="w-4 h-4 text-[#3B6E52]" />
            挂载自定义 RSS / Atom 源
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2">
            <input
              type="text"
              value={srcName}
              onChange={(e) => setSrcName(e.target.value)}
              placeholder="来源名称"
              className="md:col-span-3 px-2.5 py-1.5 rounded-[7px] text-[13px] monet-input"
            />
            <input
              type="url"
              value={srcUrl}
              onChange={(e) => setSrcUrl(e.target.value)}
              placeholder="https://.../feed.xml"
              className="md:col-span-4 px-2.5 py-1.5 rounded-[7px] text-[13px] monet-input"
            />
            <select value={srcChannel} onChange={(e) => setSrcChannel(e.target.value)} className="md:col-span-2 px-2.5 py-1.5 rounded-[7px] text-[13px] monet-input">
              {channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <button
              type="button"
              onClick={handleTest}
              disabled={testing}
              className="md:col-span-1 px-2.5 py-1.5 rounded-[7px] text-[13px] bg-[#F1F4F1] border border-[#BCC9BC] text-[#46544A] flex items-center justify-center gap-1"
            >
              {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <TestTube2 className="w-3.5 h-3.5" />}
              测试
            </button>
            <button type="button" onClick={handleAddSource} className="md:col-span-2 px-3 py-1.5 rounded-[7px] text-[13px] font-semibold bg-[#3B6E52] hover:bg-[#2D5840] text-white">
              挂载此源
            </button>
          </div>
          {testResult && <div className="text-[13px] text-[#3B6E52]">{testResult}</div>}
        </section>

        {/* Sources Health Table */}
        <section className="monet-pane overflow-hidden">
          <div className="px-4 py-2.5 border-b border-[#D4DDD4] bg-[#F1F4F1] flex items-center justify-between flex-wrap gap-2">
            <h2 className="text-[15px] font-semibold text-[#1B241E]">已挂载数据源监控（共 {visibleSources.length} 个实测源）</h2>
            <div className="flex gap-0.5 bg-[#E1E9E1] p-0.5 rounded-[7px] text-[13px]">
              <button type="button" onClick={() => setFilterChannel('all')} className={`px-2.5 py-0.5 rounded-[5px] ${filterChannel === 'all' ? 'bg-[#FAFBF9] text-[#3B6E52] font-semibold shadow-sm' : 'text-[#46544A]'}`}>
                全部
              </button>
              {channels.map((c) => (
                <button key={c.id} type="button" onClick={() => setFilterChannel(c.id)} className={`px-2.5 py-0.5 rounded-[5px] ${filterChannel === c.id ? 'bg-[#FAFBF9] text-[#3B6E52] font-semibold shadow-sm' : 'text-[#46544A]'}`}>
                  {c.name}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-[13px] text-left">
              <thead className="bg-[#F1F4F1] text-[#46544A] border-b border-[#D4DDD4]">
                <tr>
                  <th className="px-4 py-2 font-semibold">名称 / 分类 / 地址</th>
                  <th className="px-3 py-2 font-semibold">频道</th>
                  <th className="px-3 py-2 font-semibold">健康状态</th>
                  <th className="px-4 py-2 font-semibold text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D4DDD4]">
                {visibleSources.map((s) => (
                  <tr key={s.id} className="hover:bg-[#F1F4F1]">
                    <td className="px-4 py-2">
                      <div className="font-medium text-[#1B241E]">
                        {s.name} <span className="text-[#6C7B70] font-normal">· {s.category}</span>
                      </div>
                      <div className="text-[13px] text-[#6C7B70] truncate max-w-lg">{s.url}</div>
                    </td>
                    <td className="px-3 py-2 text-[#46544A]">{channelNameMap[s.channel_id] || s.channel_id}</td>
                    <td className="px-3 py-2 tabular-nums">
                      {s.last_status === 'ok' ? (
                        <span className="inline-flex items-center gap-1 text-[#2F6B4F] font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5" /> 正常 ({s.last_count ?? 0})
                        </span>
                      ) : s.last_status === 'error' ? (
                        <span className="inline-flex items-center gap-1 text-[#B24A5C]" title={s.last_error}>
                          <AlertCircle className="w-3.5 h-3.5" /> {(s.last_error || '异常').slice(0, 28)}
                        </span>
                      ) : (
                        <span className="text-[#6C7B70]">待同步</span>
                      )}
                    </td>
                    <td className="px-4 py-2 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => handleToggleSource(s)}
                        className={`px-2 py-0.5 rounded-[6px] font-medium ${s.enabled ? 'bg-[#D5E2D5] text-[#2F6B4F]' : 'bg-[#E1E9E1] text-[#6C7B70]'}`}
                      >
                        {s.enabled ? '启用' : '停用'}
                      </button>
                      {s.source_type === 'rss' && (
                        <button type="button" onClick={() => handleDeleteSource(s.id)} aria-label={`删除消息源 ${s.name}`} title="删除消息源" className="p-1 text-[#6C7B70] hover:text-[#B24A5C] align-middle">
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
