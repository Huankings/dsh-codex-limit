import React, { useState } from 'react'
const date = (ms) => new Date(ms).toLocaleString('zh-CN', { hour12: false })
export function Management({ s, store }) {
  const i = s.authorization?.info
  const [step, choose] = useState(''),
    [phrase, type] = useState(''),
    [busy, setBusy] = useState(false),
    [consent, agree] = useState(false)
  if (!i) return null
  const q = i.management,
    exit = q?.exitAt
  async function submit(operation) {
    setBusy(true)
    const ok = await store.change(
      {
        action: 'management',
        operation,
        device: i.device,
        plan: i.effective?.id,
        version: i.effective?.revision,
        confirm: true,
        phrase,
      },
      {
        join: '已开启服务器托管',
        leave: '已申请退出托管',
        stay: '已撤销退出申请',
        emergency: '已紧急退出，恢复本地管理',
      }[operation],
    )
    if (ok) {
      choose('')
      type('')
      agree(false)
    }
    setBusy(false)
  }
  function select(next) {
    choose(next)
    type('')
    agree(false)
  }
  return (
    <div className="box dcl-management">
      <strong>{s.managed ? '服务器托管中 · ' + (q?.name || '同步中') : '本地自定义模式'}</strong>
      {s.reason && <p className="bad">{s.reason}，请检查后台服务并同步授权。</p>}
      {exit && <p>退出时间为 {date(exit)}，生效前继续遵守当前额度规则。</p>}
      {s.emergency && <p>紧急退出已在本机生效，恢复连接后将通知服务器。</p>}
      {!step && (
        <div className="actions">
          {s.managed ? (
            <>
              {exit ? (
                <button disabled={busy} onClick={() => submit('stay')}>
                  撤销退出申请
                </button>
              ) : (
                <button onClick={() => select('leave')}>申请退出托管</button>
              )}
              <button onClick={() => select('emergency')}>紧急退出</button>
            </>
          ) : (
            <button
              className="primary"
              disabled={!i.effective || s.authorization.failed || !!s.emergency}
              onClick={() => select('join')}
            >
              开启服务器托管
            </button>
          )}
        </div>
      )}
      {step === 'join' && (
        <>
          <p>
            当前连接的是{s.telemetry?.serviceLabel}
            。开启后，本机将和同一授权的其他托管设备共享额度。服务器决定价格、限额、卡片和重置规则。原本地额度和卡片保留，托管期间无法修改或使用。
          </p>
          <p>
            为申请额度及结算，插件会发送模型和提供方标识、请求编号、预估与实际 Token
            计数及设备授权。不会发送聊天内容、文件或模型密钥。失联期间暂停新调用。
          </p>
          <p>
            申请退出后需等待 24
            小时，可撤回。紧急情况可立即退出。可联系服务管理员解除绑定、删除密钥或处理数据。
          </p>
          <label>
            <input type="checkbox" checked={consent} onChange={(e) => agree(e.target.checked)} />{' '}
            我已了解并自愿接受托管规则
          </label>
        </>
      )}
      {step === 'leave' && <p>申请将在 24 小时后生效。期间仍由服务器管理额度，随时可撤销。</p>}
      {step === 'emergency' && (
        <>
          <p>立即恢复本地管理。断网时先在本机生效，联网后同步。请输入「紧急退出」确认。</p>
          <input value={phrase} aria-label="紧急退出确认" onChange={(e) => type(e.target.value)} />
        </>
      )}
      {step && (
        <div className="actions">
          <button disabled={busy} onClick={() => select('')}>
            取消
          </button>
          <button
            className="primary"
            disabled={
              busy || (step === 'join' && !consent) || (step === 'emergency' && phrase !== '紧急退出')
            }
            onClick={() => submit(step)}
          >
            {step === 'join' ? '确认开启托管' : step === 'leave' ? '确认申请退出' : '确认紧急退出'}
          </button>
        </div>
      )}
    </div>
  )
}
export function Messages({ s }) {
  const events = s.authorization?.info?.events ?? []
  if (!events.length) return null
  return (
    <details className="box dcl-messages">
      <summary>通知与托管记录 · {events.length}</summary>
      {events.map((e) => (
        <div key={e.id}>
          {e.text}
          <small>{date(e.at)}</small>
        </div>
      ))}
    </details>
  )
}
export function Display({ s, store, busy, Toggle, Row }) {
  return (
    <>
      <div className="box">
        <strong>额度由服务器管理 · {s.cfg.plan}</strong>
        <p>可更改显示偏好。切换套餐、价格、发卡和调试操作仅限管理员。</p>
        {s.reason && <small className="bad">{s.reason}</small>}
      </div>
      <div className="box">
        {Object.entries({
          indicator: '显示左下角额度入口',
          panel: '显示工作区上方入口',
        }).map(([key, label]) => (
          <Row key={key} name={label}>
            <Toggle
              label={label}
              value={s.cfg[key]}
              onChange={(v) =>
                !busy &&
                store.change(
                  { action: 'display', preferences: { [key]: v }, revision: s.revision },
                  '显示偏好已保存',
                )
              }
            />
          </Row>
        ))}
        {Object.entries({
          hoverDetails: '悬浮时显示用量详情',
          detailed: '默认显示详细消耗',
          compactHoverMoney: '简化悬浮金额',
          compactHoverTokens: '简化悬浮 Token 用量',
        }).map(([k, label]) => (
          <Row key={k} name={label}>
            <small>服务器控制 · {s.cfg[k] ? '已开启' : '已关闭'}</small>
          </Row>
        ))}
        {s.telemetry && (
          <Row name="参与插件使用统计" hint="可单独关闭自愿统计，托管所需的用量结算仍会继续。">
            <Toggle
              label="参与插件使用统计"
              value={!!s.telemetry.enabled}
              onChange={(enabled) =>
                !busy && store.change({ action: 'telemetry', expected: s.telemetry.enabled, enabled })
              }
            />
          </Row>
        )}
      </div>
      <Messages s={s} />
    </>
  )
}
