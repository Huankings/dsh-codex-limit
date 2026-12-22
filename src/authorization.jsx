import React, { useState } from 'react'
import { Management, Messages } from './management.jsx'

const labels = { new: '待激活', active: '已激活', paused: '已暂停', revoked: '已失效', expired: '已过期' }
const date = (n) => (n ? new Date(n + 28800000).toISOString().slice(0, 19).replace('T', ' ') : '—')
function amount(w) {
  if (!w.on) return '关闭'
  if (!Number.isFinite(w.limit)) return '按套餐管理'
  if (w.mode === 'money')
    return '¥' + w.limit.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
  return (
    w.limit.toLocaleString('zh-CN') +
    ' Token · ' +
    { all: '全部', miss: '排除缓存命中', output: '仅输出' }[w.scope]
  )
}
function Details({ info: i }) {
  const ended = i.status === 'expired' || i.status === 'revoked'
  const p = ended ? i.effective?.policy : i.plan.policy
  const duration =
    i.term === 'permanent'
      ? '永久有效'
      : i.expires
        ? date(i.expires)
        : '首次激活后 ' + i.duration + (i.term === 'trial' ? ' 分钟' : ' 天')
  const rows = [
    [ended ? '原授权套餐' : '授权套餐', i.plan.name + ' · v' + i.plan.revision],
    ...(ended ? [['当前回退', i.effective?.name || '本地自定义']] : []),
    ...(p
      ? [
          ['5 小时限额', amount(p.five)],
          ['每周限额', amount(p.week)],
          ['全额重置卡', '首次 ' + p.initial + ' 张 · 每月 ' + p.monthly + ' 张'],
        ]
      : []),
    ['授权设备', i.used + ' / ' + i.capacity + ' 台'],
    ['有效期', duration],
    ...(!ended ? [['到期或失效后', i.fallback === 'free' ? '免费套餐' : '本地自定义']] : []),
    ...(!i.activated && i.deadline ? [['激活截止', date(i.deadline)]] : []),
    ...(i.device
      ? [
          ['用户编号', i.user],
          ['设备编号', 'D' + i.device],
          ['激活时间', date(i.activated)],
        ]
      : []),
  ]
  return (
    <div className="box license-info">
      <div>
        <strong>DCL-••••-{i.suffix}</strong>
        <b>{labels[i.status]}</b>
      </div>
      {i.plan.policy.description && <p>{i.plan.policy.description}</p>}
      {rows.map(([label, v]) => (
        <div key={label}>
          <span>{label}</span>
          <strong>{v}</strong>
        </div>
      ))}
      {i.term === 'trial' && <small>试用授权限制累计激活次数，解绑后不恢复次数。</small>}
    </div>
  )
}
export function Authorization({ store, s }) {
  const [value, input] = useState(''),
    [preview, setPreview] = useState(null),
    [pending, setPending] = useState(false),
    [message, show] = useState(''),
    [confirm, ask] = useState(false)
  const status = s.authorization
  if (!status) return <p>授权模块尚未加载，请在插件管理中重新启用本插件。</p>
  const current = status.info
  async function send(op) {
    if (pending) return
    setPending(true)
    show('')
    try {
      const r = await store.request({
        action: 'authorization',
        op,
        ...(op === 'preview'
          ? { key: value.trim() }
          : op === 'activate'
            ? { id: preview.id }
            : op === 'release'
              ? { device: current.device }
              : {}),
      })
      if (op === 'preview') {
        setPreview(r)
        input('')
      } else {
        await store.read()
        setPreview(null)
        ask(false)
        show(op === 'activate' ? '授权激活成功' : op === 'release' ? '已解除本机绑定' : '已同步授权状态')
      }
    } catch (e) {
      show(e.message)
      if (op === 'activate') setPreview(null)
    } finally {
      setPending(false)
    }
  }
  return (
    <section className="authorization">
      <h3>套餐授权</h3>
      <p>激活仅绑定设备。确认开启托管后，才会使用服务器的额度和重置卡。</p>
      {current ? (
        <>
          <Details info={current} />
          <Management store={store} s={s} />
          <Messages s={s} />
          <small>
            {status.failed ? '授权服务暂不可用，显示上次同步的状态' : '上次同步 ' + date(status.synced)} ·
            北京时间
          </small>
          {confirm ? (
            <>
              <p>确认解除 D{current.device} 的授权？此设备将停止同步，已使用的试用次数不会恢复。</p>
              <div className="actions">
                <button disabled={pending} onClick={() => ask(false)}>
                  取消
                </button>
                <button className="primary" disabled={pending} onClick={() => send('release')}>
                  确认解绑
                </button>
              </div>
            </>
          ) : (
            <div className="actions">
              <button disabled={pending} onClick={() => send('refresh')}>
                同步授权
              </button>
              <button disabled={pending || s.managed || s.emergency} onClick={() => ask(true)}>
                解除本机绑定
              </button>
            </div>
          )}
        </>
      ) : preview ? (
        <>
          <Details info={preview.info} />
          <p>
            预览 5 分钟内有效。确认后将占用一个设备名额，插件会接收变更通知并定期核对授权状态。此操作不会开启使用统计。
          </p>
          <div className="actions">
            <button disabled={pending} onClick={() => setPreview(null)}>
              取消预览
            </button>
            <button className="primary" disabled={pending} onClick={() => send('activate')}>
              确认激活
            </button>
          </div>
        </>
      ) : (
        <div className="box">
          {status.removed && <p>本机绑定已解除。</p>}
          {status.failed && <p>授权同步失败，请检查网络和服务器状态。</p>}
          <strong>输入激活密钥</strong>
          <input
            aria-label="激活密钥"
            type="password"
            autoComplete="off"
            maxLength={64}
            spellCheck={false}
            placeholder="DCL-…"
            value={value}
            onChange={(e) => input(e.target.value)}
          />
          <small>密钥仅发送至{s.telemetry?.serviceLabel}。验证密钥不会占用名额，也不会开始计时。</small>
          <div className="actions">
            <button className="primary" disabled={pending || !value.trim()} onClick={() => send('preview')}>
              验证密钥
            </button>
            <button disabled={pending} onClick={() => send('refresh')}>
              同步授权
            </button>
          </div>
        </div>
      )}
      {(pending || message) && <p role="status">{pending ? '处理中…' : message}</p>}
    </section>
  )
}
