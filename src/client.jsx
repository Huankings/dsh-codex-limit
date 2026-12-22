import React, { useState, useRef, useEffect, useLayoutEffect, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Display, Messages } from './management.jsx'
import { Authorization } from './authorization.jsx'
import { hoverDefaults, labels, YUAN } from './rules.js'
import { cash, hoverUsage, num, units } from './display.js'
import { usageBuckets, breakdown, dimensions, share } from './chart-data.js'
import css from './styles.css'

export const inject = ['slots', 'layout', 'conversation']
const id = 'dsh-codex-limit',
  pageTitle = '使用情况和计费'
const date = (t) =>
  t
    ? new Date(t).toLocaleString('zh-CN', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '首次使用后开始计时'
const pct = (w) => (!w.percent ? '0%' : w.percent < 1 ? '<1%' : Math.floor(w.percent) + '%')
const cardName = (t) => (t === 'all' ? '全额重置卡' : t === 'week' ? '每周重置卡' : '5 小时重置卡')
function until(t) {
  if (!t) return date(t)
  const m = Math.max(0, Math.ceil((t - Date.now()) / 60000)),
    h = Math.floor(m / 60)
  return (
    (h >= 24
      ? Math.floor(h / 24) + ' 天' + (h % 24 ? ' ' + (h % 24) + ' 小时' : '')
      : (h ? h + ' 小时' : '') + (m % 60 || !h ? ' ' + (m % 60) + ' 分钟' : '')) + '后重置'
  )
}
function limitHint(w, cfg) {
  const reset = until(w.end)
  return cfg.hoverDetails ? reset + '\n' + hoverUsage(w, cfg) : reset
}
function Gauge({ size = 18 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
    >
      <path d="M5 19a10 10 0 1 1 14 0M13.6 10.4 18 6" />
      <circle cx="12" cy="12" r="2.1" />
    </svg>
  )
}
function Toggle({ value, onChange, label }) {
  return (
    <button
      type="button"
      className="switch"
      role="switch"
      aria-label={label}
      aria-checked={value}
      onClick={() => onChange(!value)}
    >
      <i />
    </button>
  )
}
function Row({ name, hint, children }) {
  return (
    <div className="line">
      <div>
        <strong>{name}</strong>
        {hint && <small>{hint}</small>}
      </div>
      {children}
    </div>
  )
}
function Tabs({ labels, at, set }) {
  return (
    <div className="tabs">
      {labels.map((t, i) => (
        <button key={t} aria-pressed={i === at} onClick={() => set(i)}>
          {t}
        </button>
      ))}
    </div>
  )
}
function createStore(ctx, onMissing) {
  const lifetime = new AbortController()
  async function request(data, signal) {
    const signals = [lifetime.signal, AbortSignal.timeout(7000)]
    if (signal) signals.push(signal)
    const res = await fetch(new URL('dsh-codex-limit/api', document.baseURI), {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', 'x-dsh-limit': '1' },
      body: JSON.stringify(data),
      signal: AbortSignal.any(signals),
    })
    // Without the plugin route, DSH's web fallback rejects POST with 405.
    if ([404, 405, 410].includes(res.status) && !disposed && !signal?.aborted) {
      onMissing()
      throw Error('额度服务已停用')
    }
    const body = await res.json()
    if (!res.ok) throw Error(body.error || '额度服务不可用')
    return body
  }
  let data = { s: null, error: '', notice: null, busy: false, section: 0 },
    disposed = false,
    timer,
    panel,
    refresh = 0,
    details = 0
  const subs = new Set(),
    publish = (patch) => {
      if (disposed) return
      data = { ...data, ...patch }
      for (const f of subs) f()
    }
  const sub = (f) => {
    subs.add(f)
    return () => subs.delete(f)
  }
  function notice(text) {
    if (disposed) return
    clearTimeout(timer)
    publish({ notice: text })
    if (text) timer = setTimeout(() => publish({ notice: null }), 5500)
  }
  function set(s, saved) {
    // Older profiles and hosts may lack these fields during a client hot update.
    for (const [key, fallback] of Object.entries(hoverDefaults)) {
      if (s.managed) {
        s.cfg[key] = s.cfg[key] === true
        continue
      }
      if (s.cfg[key] !== undefined) continue
      const storageKey = id + '.' + key
      if (saved?.[key] !== undefined) localStorage.setItem(storageKey, String(saved[key]))
      const local = localStorage.getItem(storageKey)
      s.cfg[key] = local === null ? fallback : local === 'true'
    }
    const old = data.s
    if (old && s.event && old.event?.id !== s.event.id && (s.blocked || s.event.text !== '额度已耗尽'))
      notice(s.event.text)
    if (s.blocked && !old?.blocked) notice(s.reason || '额度已耗尽')
    else if (old && s.cfg.enabled && s.cfg.warnings)
      for (const w of s.windows) {
        if (
          w.on &&
          w.percent <= s.cfg.threshold &&
          old.windows.find((x) => x.key === w.key).percent > s.cfg.threshold
        )
          notice(labels[w.key] + '剩余 ' + pct(w))
      }
    if (!s.blocked && data.notice === '额度已耗尽') notice(null)
    if (s.cfg.panel && !panel) {
      panel = ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register({ name: 'sidebar.panellist', id, order: 5, label: () => pageTitle }, () => (
          <Gauge size={16} />
        )),
      )
    } else if (!s.cfg.panel && panel) {
      panel()
      panel = null
    }
    publish({ s, error: '' })
  }
  async function read() {
    if (disposed || data.busy) return
    const seq = ++refresh
    try {
      const s = await request({ action: 'read', detail: details > 0 })
      if (!disposed && seq === refresh) set(s)
    } catch (e) {
      if (!disposed && seq === refresh) publish({ error: '额度服务连接失败 · ' + e.message })
    }
  }
  async function change(p, msg) {
    if (disposed || data.busy) return false
    publish({ busy: true })
    ++refresh
    try {
      const s = await request({ ...p, detail: true })
      if (disposed) return false
      set(s, p.action === 'save' ? p.cfg : undefined)
      if (!s.blocked || data.notice !== '额度已耗尽') notice(msg || '已更新')
      return true
    } catch (e) {
      notice(e.message)
      return false
    } finally {
      publish({ busy: false })
    }
  }
  function useData(detail = false) {
    useEffect(() => {
      if (detail) {
        details++
        void read()
        return () => {
          details--
        }
      }
    }, [detail])
    return useSyncExternalStore(sub, () => data)
  }
  function open(section = 0) {
    if (disposed) return
    publish({ section, nav: Date.now() })
    ctx.layout.selectPanel(id)
  }
  let poll
  const tick = async () => {
    await read()
    if (!disposed) poll = setTimeout(tick, document.hidden ? 8000 : details || data.s?.active ? 1200 : 2500)
  }
  void tick()
  window.addEventListener('focus', read)
  function dispose() {
    disposed = true
    lifetime.abort()
    clearTimeout(timer)
    clearTimeout(poll)
    window.removeEventListener('focus', read)
    panel?.()
    subs.clear()
  }
  return { useData, notice, change, open, read, request, dispose, signal: lifetime.signal, ctx }
}
// Split at 10 and 2 o'clock. Leave 12° on each side of both cuts for the round caps and gap.
// Both arcs fill from the left, so the remaining portion always stays in its own track.
function ringArc(halfAngle, upper) {
  const angle = (halfAngle * Math.PI) / 180
  const dx = 11 * Math.sin(angle)
  const y = 14 + (upper ? -11 : 11) * Math.cos(angle)
  return `M ${14 - dx} ${y} A 11 11 0 ${halfAngle > 90 ? 1 : 0} ${upper ? 1 : 0} ${14 + dx} ${y}`
}
const splitTracks = { five: ringArc(60 - 12, true), week: ringArc(120 - 12, false) }
function QuotaRing({ windows, enabled }) {
  if (!windows.length) return <Gauge size={22} />
  const split = windows.length === 2
  const Track = split ? 'path' : 'circle'
  return (
    <svg
      width="25"
      height="25"
      viewBox="0 0 28 28"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      aria-hidden="true"
    >
      {windows.map(({ key, percent }) => {
        const shape = split
          ? { d: splitTracks[key] }
          : { cx: 14, cy: 14, r: 11, transform: 'rotate(-90 14 14)' }
        const color = !enabled ? undefined : percent <= 10 ? '#e76058' : percent <= 20 ? '#e89e43' : undefined
        return (
          <g key={key} data-quota={key} style={{ color }}>
            <Track {...shape} opacity={enabled && percent === 0 ? 0.65 : 0.22} />
            {percent > 0 && <Track {...shape} pathLength="100" strokeDasharray={percent + ' 100'} />}
          </g>
        )
      })}
      <rect
        x="10.5"
        y="10.5"
        width="7"
        height="7"
        rx="1.5"
        fill="currentColor"
        stroke="none"
        transform="rotate(45 14 14)"
        opacity=".7"
      />
    </svg>
  )
}
// Measure the actual tooltip, outside the scrollable menu and sidebar clipping regions.
function QuotaTooltip({ target, menu, children, tooltipId }) {
  const tip = useRef(null)
  useLayoutEffect(() => {
    const el = tip.current
    const trigger = target.el
    const panel = menu?.current
    const margin = 8
    // Leave room for a large custom Windows cursor when it reaches the percentage.
    let pointerX = target.x
    const position = () => {
      const r = trigger.getBoundingClientRect()
      const { width, height } = el.getBoundingClientRect()
      const bounds = panel?.getBoundingClientRect()
      const clamp = (value, max) => Math.max(margin, Math.min(value, max - margin))
      let left = (r.left + r.right - width) / 2
      let top = r.top - height - 6
      if (bounds) {
        const rightSide = Math.max(bounds.right + 9, pointerX + 44)
        const leftSide = bounds.left - width - 9
        if (rightSide + width <= innerWidth - margin || leftSide >= margin) {
          left = rightSide + width <= innerWidth - margin ? rightSide : leftSide
          top = (r.top + r.bottom - height) / 2
        }
      }
      if (top < margin && r.bottom + 44 + height <= innerHeight - margin) top = r.bottom + 44
      el.style.left = clamp(left, innerWidth - width) + 'px'
      el.style.top = clamp(top, innerHeight - height) + 'px'
    }
    const move = (event) => {
      if (!panel || event.clientX === pointerX) return
      pointerX = event.clientX
      position()
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(el)
    observer.observe(trigger)
    if (panel) observer.observe(panel)
    trigger.addEventListener('pointermove', move)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => {
      observer.disconnect()
      trigger.removeEventListener('pointermove', move)
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
    }
  }, [target, menu])
  return createPortal(
    <div id={tooltipId} ref={tip} role="tooltip" className="dcl dcl-tip">
      {children}
    </div>,
    document.body,
  )
}
function Indicator({ store, wide }) {
  const { s, error } = store.useData(),
    [popup, show] = useState(null),
    [hint, setHint] = useState(null),
    [row, setRow] = useState(null)
  const tooltipId = React.useId()
  const anchor = useRef(null),
    pop = useRef(null),
    [hidden, hide] = useState(!!window.dshDesktop?.updates),
    [occupied, occupy] = useState(false)
  useLayoutEffect(() => {
    const launcher = document.querySelector('[data-slot="settings.launcher"]')
    const parent = wide ? launcher?.parentElement : null
    setRow(parent)
    if (!parent) {
      occupy(false)
      return
    }
    const inspect = () =>
      occupy(
        [...parent.children].some(
          (el) => el !== launcher && !el.hasAttribute('data-dcl') && el.getBoundingClientRect().width > 0,
        ),
      )
    inspect()
    const mo = new MutationObserver(inspect)
    mo.observe(parent, { childList: true })
    return () => mo.disconnect()
  }, [wide, !!s])
  useEffect(() => {
    const bridge = window.dshDesktop?.updates
    if (!bridge) return
    let live = true,
      seen = false
    const receive = (v) => {
      if (live) hide(v.phase !== 'idle' || !!v.configurationError)
    }
    const off = bridge.subscribe((v) => {
      seen = true
      receive(v)
    })
    bridge.status().then(
      (v) => {
        if (!seen) receive(v)
      },
      () => {
        if (live) hide(true)
      },
    )
    return () => {
      live = false
      off?.()
    }
  }, [])
  const visible = !!s?.cfg.indicator && !hidden && !occupied
  const ws = s?.windows.filter((w) => w.on) ?? []
  const hovered = ws.find((w) => w.key === hint?.key)
  const hintActive = visible && (hint?.key === 'ring' ? !popup : !!popup && !!hovered)
  useEffect(() => {
    if (!hint) return
    const dismiss = () => setHint(null)
    if (!hintActive || !hint.el.isConnected) {
      dismiss()
      return
    }
    const escape = (e) => {
      if (e.key === 'Escape') dismiss()
    }
    window.addEventListener('blur', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('blur', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [hint, hintActive, row])
  useEffect(() => {
    if (!popup) return
    if (!visible) {
      show(null)
      return
    }
    const outside = (e) => {
      if (!anchor.current?.contains(e.target) && !pop.current?.contains(e.target)) show(null)
    }
    const escape = (e) => {
      if (e.key === 'Escape') {
        show(null)
        anchor.current?.focus()
      }
    }
    const close = () => show(null)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('resize', close)
    }
  }, [popup, visible])
  if (!visible) return null
  const summary = ws.map((w) => labels[w.key] + ' · 剩余 ' + pct(w)).join('\n') || '两项限额均已关闭'
  const hintText = hintActive ? (hovered ? limitHint(hovered, s.cfg) : error || summary) : ''
  const tipProps = (key) => {
    const open = (event) => {
      if (key === 'ring' && popup) return
      setHint({ key, el: event.currentTarget, x: event.clientX ?? 0 })
    }
    const close = () => setHint((prev) => (prev?.key === key ? null : prev))
    return {
      onPointerEnter: (event) => {
        if (event.pointerType !== 'touch') open(event)
      },
      onPointerLeave: close,
      onPointerCancel: close,
      onFocus: (event) => {
        if (event.currentTarget.matches(':focus-visible')) open(event)
      },
      onBlur: close,
      'aria-describedby': hintText && hint.key === key ? tooltipId : undefined,
    }
  }
  const go = (section) => {
    show(null)
    store.open(section)
  }
  const button = (
    <div data-dcl="" className="dcl dcl-icon">
      <button
        ref={anchor}
        aria-label="查看额度"
        aria-expanded={!!popup}
        aria-description={error || summary}
        {...tipProps('ring')}
        onClick={() => {
          setHint(null)
          const r = anchor.current.getBoundingClientRect()
          show(
            popup
              ? null
              : {
                  left: Math.max(8, Math.min(window.innerWidth - 280, r.right - 202)),
                  bottom: innerHeight - r.top + 6,
                },
          )
          void store.read()
        }}
      >
        <QuotaRing windows={ws} enabled={s.cfg.enabled} />
      </button>
      {hintText && (
        <QuotaTooltip target={hint} menu={popup ? pop : null} tooltipId={tooltipId}>
          {hintText}
        </QuotaTooltip>
      )}
      {popup &&
        createPortal(
          <div ref={pop} className="dcl dcl-pop" style={popup}>
            <small>额度来源：你的 {s.cfg.plan} 套餐</small>
            {!s.cfg.enabled && <small>限制已关闭 · 仅统计</small>}
            {error && <small className="bad">{error}</small>}
            <hr />
            {ws.map((w) => (
              <div
                key={w.key}
                className="mini"
                tabIndex={0}
                role="group"
                aria-label={labels[w.key] + ' · 剩余 ' + pct(w)}
                aria-description={limitHint(w, s.cfg)}
                {...tipProps(w.key)}
              >
                <span>{labels[w.key]}</span>
                <span>剩余 {pct(w)}</span>
                {s.cfg.detailed && (
                  <small>
                    {units(w, w.remaining)} · {until(w.end)}
                  </small>
                )}
              </div>
            ))}
            <button onClick={() => go(1)}>
              用量重置<span>可用 {s.count}</span>
            </button>
            <hr />
            <button onClick={() => go(0)}>
              管理用量<span>›</span>
            </button>
          </div>,
          document.body,
        )}
    </div>
  )
  return row ? createPortal(button, row) : button
}
function chooseStats(store, current, enabled) {
  return store.change(
    { action: 'telemetry', enabled, expected: current },
    enabled ? '已开启使用统计' : '已关闭使用统计',
  )
}
function Notice({ store }) {
  const { notice, s, error, busy } = store.useData()
  const msg = notice || (!s && error)
  if (!msg && s?.telemetry?.enabled === null)
    return createPortal(
      <section className="dcl dcl-consent" role="region" aria-label="插件使用统计">
        <strong>是否参与插件使用统计？</strong>
        <p>
          同意后，约每分钟向{s.telemetry.serviceLabel} 发送随机安装标识、插件与 DSH
          版本、今天是否调用过模型。当天首次调用时也会更新。
        </p>
        <p>此统计不发送对话、文件、密钥或用量。拒绝不影响本地额度。服务器托管另行确认。</p>
        <div className="actions">
          <button disabled={busy} onClick={() => chooseStats(store, null, false)}>
            不参与
          </button>
          <button disabled={busy} onClick={() => chooseStats(store, null, true)}>
            同意参与
          </button>
        </div>
      </section>,
      document.body,
    )
  if (!msg) return null
  return createPortal(
    <div className="dcl dcl-toast" role="status">
      <Gauge />
      {msg}
      {s?.blocked && (
        <button
          onClick={() => {
            store.open(1)
            store.notice(null)
          }}
        >
          管理用量
        </button>
      )}
      <button aria-label="关闭提示" onClick={() => store.notice(null)}>
        ×
      </button>
    </div>,
    document.body,
  )
}
function Dock({ sessionId, store }) {
  const { s, busy } = store.useData()
  const [confirm, ask] = useState(false)
  const block = s?.blocked
  useEffect(() => {
    const registry = store.ctx.conversation.blocks
    if (!sessionId || !block || !registry) return
    const state = registry.storeFor(sessionId)
    const active = { reason: s.reason || '额度已耗尽' }
    if (!state.getSnapshot()) registry.set(sessionId, active)
    return () => {
      if (state.getSnapshot() === active) registry.set(sessionId, undefined)
    }
  }, [sessionId, block, s?.reason])
  if (!block) return null
  const end = Math.max(...s.windows.filter((w) => w.blocked).map((w) => w.end))
  return (
    <div className="dcl dcl-dock">
      <Row name={s.reason || '额度已耗尽'} hint={s.reason ? '请在套餐授权中同步或检查服务' : until(end)}>
        {!s.reason && s.cfg.assistant && s.count > 0 && (
          <button onClick={() => ask(true)}>请助手使用重置卡</button>
        )}
        <button onClick={() => store.open(1)}>{s.count ? '使用重置卡' : '管理用量'}</button>
      </Row>
      {confirm && (
        <Confirm
          text="请助手为此已耗尽的限额使用 1 张适用的重置卡？"
          busy={busy}
          close={() => ask(false)}
          accept={async () => {
            ask(false)
            await store.change({ action: 'ask', request: crypto.randomUUID() }, '助手已使用 1 张重置卡')
          }}
        />
      )}
    </div>
  )
}
function WindowCard({ w, detailed, locked }) {
  const [show, set] = useState(detailed)
  return (
    <button
      className="window"
      aria-expanded={locked ? undefined : show}
      aria-disabled={locked || undefined}
      onClick={() => !locked && set(!show)}
    >
      <strong>
        {labels[w.key]}
        {w.simulated ? ' · 模拟中' : ''}
      </strong>
      <div className="between">
        <span>{until(w.end)}</span>
        <span className={w.blocked ? 'bad' : ''}>剩余 {pct(w)}</span>
      </div>
      <div className="track">
        <div style={{ width: w.percent + '%' }} />
      </div>
      {!locked && show && (
        <div className="extra">
          <Row name="已使用 / 上限">
            {units(w, w.used)} / {units(w, w.limit)}
          </Row>
          {w.held > 0 && <Row name="生成中预留">{units(w, w.held)}</Row>}
          <Row name="剩余">{units(w, w.remaining)}</Row>
          <Row name="周期开始">{date(w.start)}</Row>
          <Row name="下次重置">{date(w.end)}</Row>
        </div>
      )}
    </button>
  )
}
function Confirm({ text, accept, close, busy }) {
  const ref = useRef(null)
  useEffect(() => {
    const d = ref.current
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog className="dcl dcl-dialog" ref={ref} onCancel={close}>
      <h2>确认操作</h2>
      <p>{text}</p>
      <div className="actions">
        <button onClick={close}>取消</button>
        <button className="primary" disabled={busy} onClick={accept}>
          确认
        </button>
      </div>
    </dialog>
  )
}
function Cards({ store, s, busy }) {
  const [tab, set] = useState(0),
    [chosen, pick] = useState(null)
  const matches = (c) =>
    s.windows.filter(
      (w) => w.on && (c.target === 'all' || w.key === c.target) && (w.canReset ?? w.used + w.held > 0),
    )
  return (
    <section data-dcl-cards="">
      <Row
        name="允许助手使用用量重置次数"
        hint="仅在你单独发送「请使用重置卡」或 /额度重置，且适用限额剩余不超过 10% 时使用一次。系统不会自动使用。"
      >
        {s.managed ? (
          <small>{s.cfg.assistant ? '服务器已允许' : '服务器已关闭'}</small>
        ) : (
          <Toggle
            label="允许助手使用用量重置次数"
            value={s.cfg.assistant}
            onChange={(assistant) =>
              store.change({ action: 'save', cfg: { ...s.cfg, assistant }, revision: s.revision })
            }
          />
        )}
      </Row>
      <h2>{s.managed ? '服务器重置卡' : '使用限额重置'}</h2>
      <p>使用一次重置，即可恢复你的 5 小时限额、每周限额，或同时恢复两者。</p>
      <div className="between">
        <Tabs labels={['可用 ' + s.count, '历史记录']} at={tab} set={set} />
        <span>{tab ? (s.managed ? '最近托管记录' : '过去 30 天') : '优先显示即将到期的卡'}</span>
      </div>
      {tab === 0 ? (
        s.cards?.length ? (
          s.cards.map((c) => (
            <Row key={c.id} name={cardName(c.target)} hint={c.expiry ? date(c.expiry) + ' 到期' : '永久有效'}>
              <button disabled={!matches(c).length || busy || !!s.reason} onClick={() => pick(c)}>
                使用重置
              </button>
            </Row>
          ))
        ) : (
          <p>
            {s.managed ? '暂无可用服务器重置卡。' : '暂无可用重置卡。可在设置的「Codex 额度管理」中发放。'}
          </p>
        )
      ) : s.history?.length ? (
        s.history.map((h, i) => (
          <Row key={i} name={h.text}>
            <small>{date(h.at)}</small>
          </Row>
        ))
      ) : (
        <p>暂无重置记录</p>
      )}
      {chosen && (
        <Confirm
          text={
            '使用 1 张' +
            cardName(chosen.target) +
            '？\n' +
            matches(chosen)
              .map((w) => labels[w.key] + '　' + pct(w) + ' → 100%')
              .join('\n') +
            '\n使用后剩余 ' +
            (s.count - 1) +
            ' 张。'
          }
          busy={busy}
          close={() => pick(null)}
          accept={async () => {
            await store.change({ action: 'use', id: chosen.id }, '已使用重置卡')
            pick(null)
          }}
        />
      )}
    </section>
  )
}

function useStats(store, days, page = null, quota = null) {
  const scope = quota?.scope
  const unavailable = quota?.unavailable
  const [result, set] = useState(null)
  useEffect(() => {
    if (unavailable) return
    const query = new AbortController()
    let timer
    async function load() {
      let stats
      try {
        stats = await store.request(
          scope
            ? { action: 'percentHistory', days, page: page ?? 0 }
            : page === null
              ? { action: 'stats', days }
              : { action: 'history', days, page },
          query.signal,
        )
      } catch (e) {
        stats = { error: e.message }
      }
      if (query.signal.aborted || store.signal.aborted) return
      set({ days, page, stats, scope })
      timer = setTimeout(load, stats.indexing ? 700 : 8000)
    }
    load()
    return () => {
      query.abort()
      clearTimeout(timer)
    }
  }, [store, days, page, scope, unavailable])
  // Never apply an old range's indices to the new time scale while loading.
  if (unavailable) return { error: unavailable }
  return result?.days === days && result.page === page && result.scope === scope ? result.stats : null
}

function chartAmount(row, tokens) {
  if (tokens) return num(row.total) + ' Token'
  if (row.unknown && row.unknown === row.requests) return '未定价'
  return (row.unknown ? '已计价 ' : '') + cash(row.money)
}

function chartPeriod(start, end) {
  const finish = new Date(end)
  const sameDay = new Date(start).toDateString() === finish.toDateString()
  const to = sameDay ? finish.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : date(end)
  return date(start) + ' – ' + to
}

function quotaPct(n) {
  if (!Number.isFinite(n)) return '—'
  if (n > 0 && n < 0.01) return '<0.01%'
  if (n > 99.99 && n < 100) return '>99.99%'
  return n.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + '%'
}
function quotaScale(value) {
  if (value <= 0) return 100
  const unit = 10 ** Math.floor(Math.log10(value))
  const peak = [1, 2, 5, 10].find((v) => v * unit >= value) ?? 10
  return Math.max(0.02, peak * unit)
}
function QuotaSelector({ quota }) {
  if (quota.keys.length === 1) return <span className="quota-only">{labels[quota.field]}</span>
  return (
    <Tabs
      labels={quota.keys.map((k) => labels[k])}
      at={quota.keys.indexOf(quota.field)}
      set={(index) => quota.choose(quota.keys[index])}
    />
  )
}

function Chart({ days, stats, history, quota }) {
  const [ownMode, setOwnMode] = useState(0)
  const mode = history?.mode ?? ownMode,
    set = history?.setMode ?? setOwnMode
  const [active, select] = useState(null)
  const [highlight, emphasize] = useState(null)
  const chartId = React.useId()
  const field = quota?.field ?? (mode ? 'total' : 'money')
  const dimension = history?.dimension
  const format = (row) => (quota ? quotaPct(row[field]) : chartAmount(row, mode))
  const series = React.useMemo(
    () => (dimension && stats?.data ? breakdown(stats, dimension, field) : null),
    [stats, dimension, field],
  )
  const columns = React.useMemo(() => {
    if (!stats?.trend && !series && !stats?.data) return []
    const rows =
      series?.buckets ?? (quota ? breakdown(stats, 'feature', field).buckets : usageBuckets(stats, days))
    return rows.map((row) => ({
      ...row,
      period:
        (series || quota) && days !== 1
          ? new Date(row.start).toLocaleDateString('zh-CN', {
              year: 'numeric',
              month: 'long',
              day: 'numeric',
            })
          : chartPeriod(row.start, row.end),
      amount: format(row),
      detail: quota
        ? '占本期用量 ' + (stats.summary[field] ? share(row[field], stats.summary[field]) : '—')
        : num(row.requests) + ' 次请求 · ' + chartAmount(row, !mode),
    }))
  }, [stats, days, mode, series, field])
  useEffect(() => {
    const clear = () => {
      select(null)
      emphasize(null)
    }
    clear()
    window.addEventListener('blur', clear)
    return () => window.removeEventListener('blur', clear)
  }, [days, mode, field, dimension, history?.page])
  if (!stats || stats.error) return <p>{stats?.error || '载入用量中…'}</p>
  const peak = Math.max(0, ...columns.map((row) => row[field] ?? 0))
  const max = quota ? quotaScale(peak) : Math.max(1, peak)
  const current = columns[active]
  const focused = series?.legend.find((item) => item.name === highlight)
  const range = days === 1 ? '24 小时' : columns.length + ' 天'
  const axis = (ms) =>
    new Date(ms).toLocaleString(
      'zh-CN',
      days === 1 ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric' },
    )
  const last = columns.length - 1
  const navigate = (event) => {
    const index = active ?? last
    switch (event.key) {
      case 'ArrowLeft':
        select(Math.max(0, index - 1))
        break
      case 'ArrowRight':
        select(Math.min(last, index + 1))
        break
      case 'Home':
        select(0)
        break
      case 'End':
        select(last)
        break
      case 'Escape':
        select(null)
        break
      default:
        return
    }
    event.preventDefault()
  }
  return (
    <div className={'chart' + (history ? ' history-chart' : '') + (quota ? ' quota-chart' : '')}>
      {history && <PeriodNav stats={stats} setPage={history.setPage} />}
      <div className="chart-head">
        <b className="chart-value">{current?.amount ?? format(focused ?? stats.summary)}</b>
        {quota ? (
          <QuotaSelector quota={quota} />
        ) : (
          <Tabs labels={['估算费用', 'Token']} at={mode} set={set} />
        )}
        <div className="chart-caption">
          <span>
            {current?.period ?? focused?.name ?? (history?.page ? '本期' : '过去 ' + range) + '合计'}
          </span>
          <span>
            {quota
              ? (current?.detail ??
                (focused ? '占本期用量 ' + focused.percent : '按' + labels[field] + '折算'))
              : (current?.detail ??
                num((focused ?? stats.summary).requests) +
                  ' 次请求 · ' +
                  chartAmount(focused ?? stats.summary, !mode))}
          </span>
        </div>
      </div>
      <div className={quota ? 'quota-plot' : undefined}>
        {quota && (
          <div className="quota-scale" aria-hidden="true">
            {[max, max / 2, 0].map((n) => (
              <span key={n}>{quotaPct(n)}</span>
            ))}
          </div>
        )}
        <div
          className="bars"
          tabIndex={0}
          role="listbox"
          aria-orientation="horizontal"
          aria-label={range + '用量，按左右方向键查看各时段'}
          aria-activedescendant={current ? chartId + '-' + active : undefined}
          onPointerLeave={() => select(null)}
          onPointerCancel={() => select(null)}
          onBlur={() => select(null)}
          onFocus={(e) => {
            if (e.currentTarget.matches(':focus-visible')) select(last)
          }}
          onKeyDown={navigate}
        >
          {columns.map((row, i) => (
            <div
              className="bar"
              key={i}
              id={chartId + '-' + i}
              role="option"
              aria-selected={i === active}
              aria-label={
                row.period +
                ' · ' +
                row.amount +
                ' · ' +
                row.detail +
                (series ? row.segments.map((s) => ' · ' + s.name + ' ' + format(s)).join('') : '')
              }
              onPointerEnter={() => select(i)}
              onPointerDown={() => select(i)}
            >
              {series ? (
                <div className="stack" style={{ height: (100 * row[field]) / max + '%' }}>
                  {row.segments.map((part) => (
                    <span
                      key={part.name}
                      data-series={part.name}
                      data-highlighted={focused?.name === part.name}
                      style={{
                        flex: '0 0 ' + (100 * part[field]) / row[field] + '%',
                        backgroundColor: part.color,
                        opacity: focused && part.name !== focused.name ? 0.19 : 1,
                      }}
                    />
                  ))}
                </div>
              ) : (
                <i
                  className={quota && !row[field] ? 'no-usage' : undefined}
                  style={{ height: (100 * row[field]) / max + '%' }}
                />
              )}
            </div>
          ))}
        </div>
        {series || quota ? (
          <div className="axis-dates">
            {[0, Math.floor(last / 2), last].map((i) => (
              <span key={i} style={{ left: ((i + 0.5) / columns.length) * 100 + '%' }}>
                {axis(columns[i].start)}
              </span>
            ))}
          </div>
        ) : (
          <div className="between">
            <span>{axis(stats.since)}</span>
            <span>{axis(stats.since + days * 43200000)}</span>
            <span>现在</span>
          </div>
        )}
      </div>
      {quota && !stats.summary.hasUsage && <div className="empty-history">这个时段暂无托管消耗</div>}
      {quota && stats.summary.partial[field] && (
        <small className="bad">部分历史请求无法按当前限额折算，已从占比中排除。</small>
      )}
      {series && (!quota || stats.summary.hasUsage) && (
        <HistoryLegend
          quota={quota}
          key={dimension + mode + ':' + days + ':' + history.page}
          series={series}
          summary={stats.summary}
          field={field}
          current={current}
          emphasize={emphasize}
        />
      )}
      {!!stats.summary.unknown && (
        <small className="bad">{stats.summary.unknown} 次调用未配置价格，仅统计了 Token。</small>
      )}
    </div>
  )
}
function Arrow({ direction }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.65"
      aria-hidden="true"
      style={{ transform: 'rotate(' + direction + 'deg)' }}
    >
      <path d="m6 3.5 4.5 4.5L6 12.5" />
    </svg>
  )
}

function GroupPicker({ value, onChange }) {
  const [open, setOpen] = useState(false)
  const root = useRef(null)
  const trigger = useRef(null)
  const menuId = React.useId()
  useEffect(() => {
    if (!open) return
    root.current.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true })
    const away = (e) => {
      if (!root.current?.contains(e.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [open])
  const close = () => {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }
  const keys = (e) => {
    if (e.key === 'Escape') {
      close()
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    if (!open) {
      setOpen(true)
      return
    }
    const buttons = [...root.current.querySelectorAll('[role="menuitemradio"]')]
    const idx = buttons.indexOf(document.activeElement)
    const selected =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? buttons.length - 1
          : (idx + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
    buttons[selected]?.focus()
  }
  return (
    <div
      className="group-picker"
      ref={root}
      onKeyDown={keys}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false)
      }}
    >
      <button
        ref={trigger}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen(!open)}
      >
        {dimensions[value]}
        <Arrow direction={90} />
      </button>
      {open && (
        <div className="group-options" id={menuId} role="menu" aria-label="用量分组">
          {Object.entries(dimensions).map(([key, label]) => (
            <button
              key={key}
              tabIndex={-1}
              role="menuitemradio"
              aria-checked={value === key}
              onClick={() => {
                onChange(key)
                close()
              }}
            >
              {label}
              {key === value && (
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="m3 8 3 3 7-7" />
                </svg>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
function PeriodNav({ stats, setPage }) {
  const label = (ms) => new Date(ms).toLocaleDateString('zh-CN')
  const { since, until, days, page, older } = stats
  return (
    <div className="period-nav">
      <span>{days === 1 ? chartPeriod(since, until) : label(since) + ' – ' + label(until - 1)}</span>
      <div>
        <button aria-label="上一时段" disabled={!older} onClick={() => setPage(page + 1)}>
          <Arrow direction={180} />
        </button>
        <button aria-label="下一时段" disabled={page === 0} onClick={() => setPage(page - 1)}>
          <Arrow direction={0} />
        </button>
      </div>
    </div>
  )
}

function HistoryLegend({ series, summary, field, current, emphasize, quota }) {
  const tokens = field === 'total'
  if (!series.legend.length) return <div className="empty-history">这个时段暂无模型调用</div>
  return (
    <>
      <div className="share-note">
        {quota ? '占本期用量' : '本期' + (tokens ? ' Token' : '估算费用') + '占比'}
        {current ? (quota ? ' · 右侧为所选时段占' + labels[field] + '的比例' : ' · 右侧为所选时段用量') : ''}
      </div>
      <div
        className="share-list"
        role="list"
        aria-label="本期各项占比"
        onPointerLeave={() => emphasize(null)}
      >
        {series.legend.map((item) => (
          <div
            role="listitem"
            className="share"
            key={item.name}
            style={{ '--series': item.color }}
            onPointerEnter={() => emphasize(item.name)}
          >
            <span className="share-name">{item.name}</span>
            <div>
              <strong>{item.percent}</strong>
              {current && (
                <span>
                  {quota
                    ? quotaPct(current.parts.get(item.name)?.[field] ?? 0)
                    : chartAmount(current.parts.get(item.name) ?? {}, tokens)}
                </span>
              )}
            </div>
          </div>
        ))}
      </div>
      {!summary[field] && (
        <small>
          {quota
            ? '本期可计入的消耗为零，暂无占比。'
            : '本期' + (tokens ? 'Token' : '已计价金额') + '合计为零，暂无可计算的占比。'}
        </small>
      )}
    </>
  )
}

function Analysis({ store, quota }) {
  const [range, setRange] = useState(0)
  const [page, setPage] = useState(0)
  const [dimension, setDimension] = useState('feature')
  const [mode, setMode] = useState(0)
  const [group, setGroup] = useState(0)
  const days = [7, 30, 1][range]
  const stats = useStats(store, days, page, quota),
    u = stats?.summary
  const field = quota?.field ?? (mode ? 'total' : 'money')
  const sessions = store.ctx.get('sessions')?.list?.getSnapshot()?.byId
  const ranking = u
    ? [...stats[['session', 'model', 'workspace'][group]]].sort((a, b) => b[field] - a[field]).slice(0, 100)
    : []
  const nameOf = (r) =>
    group === 0
      ? sessions?.[r.name]?.displayTitle ||
        (r.name.startsWith('session-') ? '会话 ' + r.name.slice(8, 16) : r.name) ||
        '其他调用'
      : r.name || '其他调用'
  function download() {
    if (quota) return
    const a = document.createElement('a')
    a.download = 'dsh-usage-' + days + 'd-' + page + '.json'
    const shares = breakdown(stats, dimension, field).legend
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify({ moneyUnit: '10^-9 CNY', dimension, field, shares, ...stats }, null, 2)], {
        type: 'application/json',
      }),
    )
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 5000)
  }
  return (
    <section className="analysis" aria-busy={!stats}>
      <h2>用量历史记录</h2>
      <p>
        {quota
          ? '汇总同一授权下的托管消耗。柱高表示占单次限额的比例，跨周期累计可超过 100%。'
          : '查看本机 DSH 的模型消耗和各项用量占比，包含本机自定义与托管期间的请求。'}
      </p>
      <div className="history-controls">
        <Tabs
          labels={['7 天', '30 天', '24 小时']}
          at={range}
          set={(index) => {
            if (index !== range) {
              setRange(index)
              setPage(0)
            }
          }}
        />
        <GroupPicker value={dimension} onChange={setDimension} />
      </div>
      <Chart quota={quota} days={days} stats={stats} history={{ dimension, page, setPage, mode, setMode }} />
      {u && (
        <>
          {stats.indexing && <small>正在核对历史请求来源…</small>}
          <section className="rankings">
            <div className="between">
              <h2>{['聊天用量排行', '模型用量排行', '工作区用量排行'][group]}</h2>
              {!quota && <button onClick={download}>导出统计</button>}
            </div>
            <p>
              {quota
                ? '按本期用量占比排序，右侧为占' + labels[field] + '的比例。'
                : '按本期' + (mode ? ' Token 消耗' : '估算费用') + '从高到低排列。'}
            </p>
            <Tabs labels={['会话', '模型', '工作区']} at={group} set={setGroup} />
            {ranking.map((r, i) => (
              <div className="rank" key={r.name}>
                <span>{i + 1}</span>
                <div>
                  <strong>{nameOf(r)}</strong>
                  {quota ? (
                    <div className="quota-rank-line">
                      <i style={{ width: (u[field] ? (r[field] / u[field]) * 100 : 0) + '%' }} />
                    </div>
                  ) : (
                    <small>
                      {num(r.requests)} 次请求 · {chartAmount(r, !mode)}
                    </small>
                  )}
                </div>
                <div>
                  <strong>{quota ? quotaPct(r[field]) : chartAmount(r, mode)}</strong>
                  <small>
                    {quota ? '本期占比 ' : ''}
                    {u[field] ? share(r[field], u[field]) : '—'}
                  </small>
                </div>
              </div>
            ))}
            {(quota ? !u.hasUsage : !u.requests) && <p>这个时段尚无模型调用。</p>}
          </section>
          <section>
            <h2>用量明细</h2>
            {quota ? (
              <>
                <Row name={'累计消耗占' + labels[field]}>{quotaPct(u[field])}</Row>
                <Row name="输入消耗占比">
                  {u[field] ? share(Math.max(0, u[field] - u[field + 'Output']), u[field]) : '—'}
                </Row>
                <Row name="输出消耗占比">{u[field] ? share(u[field + 'Output'], u[field]) : '—'}</Row>
                <small>按当前套餐的计量范围折算。其他设备的会话和工作区合并显示。</small>
              </>
            ) : (
              <>
                <Row name="模型请求" hint={'其中 ' + num(u.estimated) + ' 次为中断或未上报用量的估算'}>
                  {num(u.requests)} 次
                </Row>
                <Row name="输入 Token" hint={'缓存命中 ' + num(u.hit) + ' · 未命中及写入 ' + num(u.miss)}>
                  {num(u.hit + u.miss)}
                </Row>
                <Row name="输出 Token">{num(u.output)}</Row>
              </>
            )}
          </section>
        </>
      )}
    </section>
  )
}
function Recent({ store, quota }) {
  const stats = useStats(store, 7, null, quota)
  return (
    <section>
      <h2>最近的套餐用量</h2>
      <p>
        {quota
          ? '过去 7 天，每根柱表示当天消耗占单次限额的比例。重置后保留历史，累计可超过 100%。'
          : '过去 7 天的模型消耗，重置额度不会清除历史记录。'}
      </p>
      <Chart days={7} stats={stats} quota={quota} />
    </section>
  )
}
function ManagedWindow({ w, report }) {
  const current = report?.windows?.find((x) => x.key === w.key)
  const left = current?.leftPct ?? w.percent
  return (
    <div className="window quota-window" aria-label={labels[w.key]}>
      <div className="between">
        <strong>{labels[w.key]}</strong>
        <strong className={w.blocked ? 'bad' : ''}>剩余 {current ? quotaPct(left) : pct(w)}</strong>
      </div>
      <div className="between">
        <span>{until(w.end)}</span>
        {current && (
          <span>
            已用 {quotaPct(current.usedPct)}
            {current.heldPct > 0 ? ' · 预留 ' + quotaPct(current.heldPct) : ''}
          </span>
        )}
      </div>
      <div className="track">
        <div style={{ width: Math.min(100, Math.max(0, left)) + '%' }} />
      </div>
    </div>
  )
}
function Overview({ s, busy, store, quota }) {
  const ws = s.windows.filter((w) => w.on)
  return (
    <>
      <div className="info">
        <Gauge size={26} />
        <div>
          <strong>{s.managed ? '已开启服务器托管 · ' + s.cfg.plan : 'DSH 的模型调用共用本地额度'}</strong>
          <small>
            {quota
              ? '同一授权下的托管设备共享额度，仅显示百分比。'
              : '统计当前宿主中的对话、子智能体及自动化模型请求。'}
          </small>
        </div>
      </div>
      <section>
        <h2>当前套餐</h2>
        <p>
          {s.managed
            ? s.reason || '当前限额由服务器管理，历史用量按当前套餐折算。'
            : '在设置的「Codex 额度管理」中更改名称和限额。套餐名称仅用于本地展示。'}
        </p>
        <Messages s={s} />
        <Row name={'DeepSeek Harness ' + s.cfg.plan} hint={s.managed ? '服务器统一管理' : '本地自定义套餐'}>
          <span className="tag">{s.cfg.enabled ? '已开启限制' : '仅统计'}</span>
        </Row>
        {quota?.report?.windows?.length > 0 && (
          <Row name="托管累计用量" hint="自首次托管起，按当前单次限额折算，可超过 100%">
            <div className="quota-lifetime">
              {quota.report.windows.map((w) => (
                <span key={w.key}>
                  {labels[w.key]} · {w.partial ? '部分 ' : ''}
                  {quotaPct(w.lifetimePct)}
                </span>
              ))}
            </div>
          </Row>
        )}
      </section>
      <section>
        <h2>套餐限额</h2>
        <p>任一启用的限额耗尽时停止任务。{!quota && '金额按模型价格估算。'}</p>
        {ws.map((w) =>
          quota ? (
            <ManagedWindow key={w.key} w={w} report={quota.report} />
          ) : (
            <WindowCard
              key={w.key + ':' + s.managed + ':' + s.cfg.detailed}
              w={w}
              detailed={s.cfg.detailed}
              locked={s.managed && !s.cfg.detailed}
            />
          ),
        )}
        {!ws.length && <p>两项限额均已关闭</p>}
        {!quota && ws.some((w) => w.unknown && w.mode === 'money') && (
          <small className="bad">本周期存在未定价的模型请求，费用统计可能不完整。</small>
        )}
      </section>
      <Recent store={store} quota={quota} />
      <Cards store={store} s={s} busy={busy} />
    </>
  )
}
function Page({ store }) {
  const { s, busy, error, section, nav } = store.useData(true),
    [tab, set] = useState(0)
  const viewport = useRef(null)
  const [selected, choose] = useState('week')
  const info = s?.authorization?.info
  const report = info?.management?.report
  const keys = (s?.windows ?? []).filter((w) => w.on).map((w) => w.key)
  const quota = s?.managed
    ? {
        keys,
        field: keys.includes(selected) ? selected : keys[0],
        choose,
        report,
        scope: [info?.user, info?.device, report?.revision].join('/'),
        unavailable:
          s.reason || (!keys.length ? '当前没有启用的限额' : !report ? '当前服务器尚未启用百分比历史。' : ''),
      }
    : null
  const context = quota ? 'managed-' + info?.user + '-' + info?.device : 'local'
  useEffect(() => {
    set(0)
    const t = requestAnimationFrame(() => {
      const el = viewport.current
      if (!el) return
      if (section) el.querySelector('[data-dcl-cards]')?.scrollIntoView({ block: 'start' })
      else el.scrollTop = 0
    })
    return () => cancelAnimationFrame(t)
  }, [nav])
  return (
    <div className="dcl dcl-page" ref={viewport}>
      <div className="inner">
        <button className="back" onClick={() => store.ctx.layout.selectPanel(null)}>
          ←　返回会话
        </button>
        <h1>{pageTitle}</h1>
        <p>跟踪你的使用情况并查看限额</p>
        <div className="sticky">
          <Tabs
            labels={['概览', '分析']}
            at={tab}
            set={(next) => {
              if (next !== tab) {
                set(next)
                viewport.current.scrollTop = 0
              }
            }}
          />
        </div>
        {error && <p className="bad">{error}</p>}
        {s &&
          (tab === 0 ? (
            <Overview key={context} s={s} store={store} busy={busy} quota={quota} />
          ) : (
            <Analysis key={context} store={store} quota={quota} />
          ))}
      </div>
    </div>
  )
}
function Select({ label, value, options, onChange }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {Object.entries(options).map(([key, label]) => (
        <option value={key} key={key}>
          {label}
        </option>
      ))}
    </select>
  )
}
function Numeric({ label, value, set, step = 1, min = 0, max }) {
  return (
    <input
      type="number"
      aria-label={label}
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => set(e.target.value === '' ? '' : Number(e.target.value))}
    />
  )
}
function SettingsForm({ store, s, busy }) {
  const [cfg, set] = useState(s.cfg),
    [revision, revisionSet] = useState(s.revision)
  const [dirty, edit] = useState(false),
    [prices, priceSet] = useState(JSON.stringify(cfg.prices, null, 2))
  useEffect(() => {
    if (!dirty) {
      set(s.cfg)
      revisionSet(s.revision)
      priceSet(JSON.stringify(s.cfg.prices, null, 2))
    }
  }, [dirty, s.revision])
  function patch(key, value) {
    edit(true)
    set((c) => ({ ...c, [key]: value }))
  }
  function toggle(key, label, hint) {
    return (
      <Row name={label} hint={hint}>
        <Toggle label={label} value={cfg[key]} onChange={(v) => patch(key, v)} />
      </Row>
    )
  }
  async function save() {
    let parsed
    try {
      parsed = JSON.parse(prices)
    } catch {
      return store.notice('模型价格表需要使用有效的 JSON')
    }
    if (await store.change({ action: 'save', cfg: { ...cfg, prices: parsed }, revision }, '额度设置已保存'))
      edit(false)
  }
  return (
    <>
      <div className="box">
        {toggle('enabled', '启用额度限制', '关闭时仍会统计模型用量，已有消耗会保留。')}
        <Row name="套餐名称" hint="切换名称不改变限额">
          <Select
            label="套餐名称"
            options={{ 免费: '免费', Plus: 'Plus', Pro: 'Pro' }}
            value={cfg.plan}
            onChange={(v) => patch('plan', v)}
          />
        </Row>
      </div>
      {s.windows.map((w) => {
        const k = w.key,
          r = cfg[k],
          label = labels[k],
          update = (p) => patch(k, { ...r, ...p })
        return (
          <div className="box" key={k}>
            <Row name={label} hint={'剩余 ' + pct(w) + ' · ' + until(w.end)}>
              <Toggle label={label} value={r.on} onChange={(on) => update({ on })} />
            </Row>
            <Row name="计量方式">
              <Select
                label={label + '计量方式'}
                value={r.mode}
                options={{ money: '人民币', tokens: 'Token' }}
                onChange={(mode) => update({ mode })}
              />
            </Row>
            <Row name={r.mode === 'money' ? '限额（元）' : '限额（Token）'}>
              <Numeric
                label={label + '上限'}
                value={r[r.mode]}
                step={r.mode === 'money' ? 'any' : 1}
                set={(v) => update({ [r.mode]: v })}
              />
            </Row>
            {r.mode === 'tokens' && (
              <Row name="统计范围">
                <Select
                  label={label + '统计范围'}
                  value={r.scope}
                  options={{ all: '全部 Token', miss: '排除缓存命中', output: '仅输出' }}
                  onChange={(scope) => update({ scope })}
                />
              </Row>
            )}
          </div>
        )
      })}
      <div className="box">
        {toggle('indicator', '显示左下角额度入口')}
        {toggle('panel', '显示工作区上方入口')}
        {toggle(
          'hoverDetails',
          '悬浮时显示用量详情',
          '在重置倒计时下方显示已用量和总额度，按各项限额的人民币或 Token 设置显示。',
        )}
        {toggle(
          'compactHoverMoney',
          '简化悬浮金额',
          '已用金额保留两位小数，如 ¥1.11。关闭后最多显示六位小数。实际计费精度不变。',
        )}
        {toggle(
          'compactHoverTokens',
          '简化悬浮 Token 用量',
          '用 K、M 等单位显示用量和上限，如 760K / 1M Token。关闭后显示完整数字。',
        )}
        {toggle('detailed', '默认显示详细消耗', '在菜单中显示剩余额度，并默认展开计费页的限额卡片。')}
        {toggle(
          'assistant',
          '允许助手使用用量重置次数',
          '剩余不超过 10% 且你在对话中单独请求「请使用重置卡」时生效。',
        )}
        {toggle('warnings', '低额度提醒')}
        {cfg.warnings && (
          <Row name="提醒阈值（%）">
            <Numeric
              label="提醒阈值"
              value={cfg.threshold}
              set={(v) => patch('threshold', v)}
              min={1}
              max={99}
            />
          </Row>
        )}
      </div>
      {s.telemetry && (
        <div className="box">
          <Row
            name="参与插件使用统计"
            hint="约每分钟发送随机安装标识、版本和当天是否调用过模型。关闭后立即停止发送，不影响本地额度。"
          >
            <Toggle
              label="参与插件使用统计"
              value={!!s.telemetry.enabled}
              onChange={(on) => !busy && chooseStats(store, s.telemetry.enabled, on)}
            />
          </Row>
          <small className="stats-status" role="status">
            {s.telemetry.serviceLabel} ·{' '}
            {s.telemetry.enabled
              ? s.telemetry.failed
                ? '连接失败，将自动重试'
                : s.telemetry.lastSuccess
                  ? '最近同步 ' + date(s.telemetry.lastSuccess)
                  : '正在连接'
              : '未发送'}{' '}
            · 单独保存，立即生效
          </small>
        </div>
      )}
      <details className="box">
        <summary>模型价格与峰谷时段</summary>
        <p>
          每百万 Token
          的人民币价格。依次填写空闲时段的缓存命中、未命中、输出，再填写高峰时段的同三项。键可填模型名或提供方/模型名，最多三位小数。
        </p>
        <textarea
          spellCheck={false}
          rows="9"
          aria-label="模型价格"
          value={prices}
          onChange={(e) => {
            edit(true)
            priceSet(e.target.value)
          }}
        />
        <p>北京时间工作日 9–12 时、14–18 时为高峰。可补充按空闲计价的节假日日期，以逗号分隔。</p>
        <input
          aria-label="节假日"
          placeholder="YYYY-MM-DD"
          value={cfg.holidays}
          onChange={(e) => patch('holidays', e.target.value)}
        />
      </details>
      <div className="save">
        <small>{dirty ? '更改尚未保存' : '设置已同步'}</small>
        <button className="primary" disabled={busy || !dirty} onClick={save}>
          保存设置
        </button>
      </div>
    </>
  )
}
function Debug({ store, s, busy, tab }) {
  const [scope, setScope] = useState(tab === 1 ? 'all' : 'five'),
    [count, setCount] = useState(1),
    [valid, setValid] = useState('0')
  const [custom, setCustom] = useState(''),
    [pc, setPc] = useState(5),
    [pending, ask] = useState(),
    [used, setUsed] = useState(0)
  const w = s.windows.find((x) => x.key === scope)
  const target = <Select label="目标额度" value={scope} onChange={setScope} options={labels} />
  const confirm = (text, action) => ask({ text, action })
  const dialog = pending && (
    <Confirm
      text={pending.text}
      busy={busy}
      close={() => ask(null)}
      accept={async () => {
        await store.change(pending.action)
        ask(null)
      }}
    />
  )
  if (tab === 1)
    return (
      <>
        {dialog}
        <div className="box">
          <Row name="卡片类型">{target}</Row>
          <Row name="发放数量">
            <Numeric label="发放数量" min={1} max={100} value={count} set={setCount} />
          </Row>
          <Row name="有效期">
            <Select
              label="有效期"
              options={{ 0: '永久有效', 7: '7 天', 30: '30 天', custom: '自定义' }}
              value={valid}
              onChange={setValid}
            />
          </Row>
          {valid === 'custom' && (
            <input type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} />
          )}
          <div className="actions">
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                store.change(
                  {
                    action: 'grant',
                    target: scope,
                    count,
                    expiry:
                      valid === 'custom'
                        ? Date.parse(custom)
                        : valid === '0'
                          ? 0
                          : Date.now() + Number(valid) * 86400000,
                  },
                  '已发放 ' + count + ' 张重置卡',
                )
              }
            >
              发放重置卡
            </button>
          </div>
        </div>
        <h3>可用 {s.count}</h3>
        <p>前往「使用情况和计费」选择要使用的卡片。</p>
        {s.cards?.map((c) => (
          <Row
            key={c.id}
            name={cardName(c.target)}
            hint={date(c.at) + ' 发放 · ' + (c.expiry ? date(c.expiry) + ' 到期' : '永久有效')}
          >
            <button onClick={() => confirm('撤销这张未使用的重置卡？', { action: 'revoke', id: c.id })}>
              撤销
            </button>
          </Row>
        ))}
      </>
    )
  const simulate = (percent) =>
    confirm('将' + labels[scope] + '模拟为剩余 ' + percent + '%。达到上限会停止正在运行的任务。', {
      action: 'simulate',
      target: scope,
      percent,
    })
  return (
    <>
      {dialog}
      <div className="box">
        {s.windows.map((x) => (
          <Row
            key={x.key}
            name={labels[x.key] + ' · ' + pct(x)}
            hint={'实际 ' + units(x, x.real) + (x.simulated ? ' · 模拟中' : '')}
          >
            <button
              onClick={() =>
                confirm('直接重置' + labels[x.key] + '？不会扣卡。', { action: 'reset', target: x.key })
              }
            >
              立即重置
            </button>
          </Row>
        ))}
        <div className="actions">
          <button onClick={() => confirm('直接恢复两项额度？不会扣卡。', { action: 'reset', target: 'all' })}>
            重置全部额度
          </button>
        </div>
      </div>
      <div className="box">
        <Row name="模拟额度消耗" hint="模拟不会写入真实消费记录，开启限制后会实际停止任务。">
          {target}
        </Row>
        <Row name="剩余比例（%）">
          <Numeric label="剩余比例" value={pc} max={100} set={setPc} />
          <button onClick={() => simulate(pc)}>应用模拟</button>
        </Row>
        {w && (
          <Row name={'模拟已用' + (w.mode === 'money' ? '（元）' : ' Token')}>
            <Numeric label="模拟已用" value={used} set={setUsed} step="any" />
            <button
              onClick={() =>
                confirm('应用模拟消耗？达到限额会停止任务。', {
                  action: 'simulate',
                  target: scope,
                  used: Math.round(used * (w.mode === 'money' ? YUAN : 1)),
                })
              }
            >
              应用
            </button>
          </Row>
        )}
        <div className="actions">
          {[20, 10, 1, 0].map((n) => (
            <button key={n} onClick={() => simulate(n)}>
              {n ? '剩余 ' + n + '%' : '模拟耗尽'}
            </button>
          ))}
          <button onClick={() => store.change({ action: 'clear' }, '已恢复真实用量')}>清除模拟</button>
        </div>
        <Row name="调整自然重置时间">
          <input type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} />
        </Row>
        <div className="actions">
          {[1, 60, 0].map((n) => (
            <button
              key={n}
              onClick={() =>
                confirm('调整' + labels[scope] + '的实际重置时间？', {
                  action: 'timer',
                  target: scope,
                  end: n ? Date.now() + n * 1000 : Date.parse(custom),
                })
              }
            >
              {n === 1 ? '模拟自然重置' : n ? '1 分钟后重置' : '应用时间'}
            </button>
          ))}
        </div>
      </div>
      <h3>最近的模型调用</h3>
      {!s.latest?.length && <p>暂无记录</p>}
      {s.latest?.map((r) => (
        <Row key={r.id} name={r.model} hint={date(r.at) + ' · ' + r.purpose + (r.estimated ? ' · 估算' : '')}>
          {num(r.total)} Token · {r.unknown ? '价格未知' : cash(r.money)}
        </Row>
      ))}
      <h3>最近的额度拦截</h3>
      {!s.blocks?.length && <p>暂无拦截</p>}
      {s.blocks?.map((r, i) => (
        <Row key={i} name={r.reason}>
          <small>{date(r.at)}</small>
        </Row>
      ))}
    </>
  )
}
function Settings({ store, close }) {
  const { s, busy, error } = store.useData(true),
    [tab, set] = useState(0)
  return (
    <div className="dcl dcl-settings">
      <Row name="Codex 额度管理" hint="dsh-codex-limit">
        <button
          onClick={() => {
            close?.()
            store.open()
          }}
        >
          管理用量
        </button>
      </Row>
      {s?.managed ? (
        <Tabs
          labels={['显示偏好', '重置卡', '套餐授权']}
          at={tab === 0 ? 0 : tab === 1 ? 1 : 2}
          set={(i) => set(i === 2 ? 3 : i)}
        />
      ) : (
        <Tabs labels={['额度设置', '重置卡', '调试中心', '套餐授权']} at={tab} set={set} />
      )}
      {error && <p className="bad">{error}</p>}
      {s && (
        <>
          <div hidden={tab !== 0}>
            {s.managed ? (
              <Display store={store} s={s} busy={busy} Row={Row} Toggle={Toggle} />
            ) : (
              <SettingsForm store={store} s={s} busy={busy} />
            )}
          </div>
          {tab === 3 || (s.managed && tab === 2) ? (
            <Authorization store={store} s={s} />
          ) : (
            tab !== 0 &&
            (s.managed ? (
              <Cards store={store} s={s} busy={busy} />
            ) : (
              <Debug key={tab} tab={tab} s={s} busy={busy} store={store} />
            ))
          )}
        </>
      )}
    </div>
  )
}
function mountUI(ctx, onMissing) {
  return ctx.effect(function* () {
    const store = createStore(ctx, onMissing)
    yield store.dispose
    const slot = (name, options, Component) =>
      ctx.slots.inject(name, () =>
        ctx.slots.register({ name, ...options }, (props) => (
          <Component store={store} {...props} {...props.owner} />
        )),
      )
    const tag = document.createElement('style')
    tag.textContent = css
    document.head.appendChild(tag)
    yield () => tag.remove()
    // Removing the slots unmounts their React portals and releases the
    // dock's own block. Layout also drops the selected main key.
    yield slot('main', { key: id }, Page)
    yield slot('sidebar.footer.action', { id }, Indicator)
    yield slot('settings.section', { id, order: 55, label: () => 'Codex 额度管理' }, Settings)
    yield slot('settings.section.icon', { id }, Gauge)
    yield slot('shell.overlay', { id }, Notice)
    yield slot('conversation.input.dock', { id }, Dock)
  }, 'quota: interface')
}

export function apply(ctx) {
  let unmount,
    manager,
    recheck,
    busy = false,
    disposed = false,
    revision = 0
  function hide() {
    ++revision
    const remove = unmount
    unmount = undefined
    remove?.()
  }
  function show() {
    if (!disposed && !busy && !unmount) unmount = mountUI(ctx, hide)
  }
  // Client module replacement may be delayed or unavailable in an open
  // window. Follow the actual bundle selection independently of that stream.
  async function syncBundle() {
    if (disposed || busy) return
    clearTimeout(recheck)
    const current = ++revision
    let enabled
    if (manager) {
      try {
        const result = await manager.listBundles({})
        if (result.ok) enabled = result.value.some((bundle) => bundle.name === id && bundle.enabled)
      } catch {
        // During reconnection the quota endpoint remains the fallback.
      }
    }
    if (disposed || busy || current !== revision) return
    if (enabled === false) hide()
    else show()
  }
  ctx.effect(() => {
    show()
    return () => {
      disposed = true
      clearTimeout(recheck)
      hide()
    }
  }, 'quota: lifecycle')
  ctx.inject(['pluginChanges'], (scope) => {
    const changes = scope.pluginChanges.bundle(id)
    scope.effect(() => {
      // The remote change event is sent only after the route has been removed.
      // Pause sibling windows early. Only DSH can confirm the final selection.
      const channel =
        typeof BroadcastChannel === 'function'
          ? new BroadcastChannel(id + ':' + new URL('.', document.baseURI).pathname)
          : null
      if (channel)
        channel.onmessage = ({ data }) => {
          if (disposed || busy || !unmount || data !== 'changing') return
          hide()
          // A failed operation or a closed manager may not emit a change event.
          recheck = setTimeout(syncBundle, 5000)
        }
      function update(initial) {
        const next = changes.getSnapshot()
        if (disposed || busy === next) return
        busy = next
        if (busy) {
          if (!initial) channel?.postMessage('changing')
          hide()
        } else void syncBundle()
      }
      update(true)
      const unsubscribe = changes.subscribe(() => update(false))
      return () => {
        unsubscribe()
        channel?.close()
      }
    }, 'quota: plugin switch')
  })
  ctx.inject(['remote', 'remote.pluginManager'], (scope) => {
    scope.effect(function* () {
      manager = scope.remote.pluginManager
      yield () => {
        manager = undefined
      }
      yield scope.remote.$on('plugin-manager/changed', syncBundle)
      yield scope.on('connection/reset', syncBundle)
    }, 'quota: profile changes')
  })
}
