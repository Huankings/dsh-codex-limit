/** Monetary totals are stored as integer billionths of a yuan. Rates use CNY / million. */
export const YUAN = 1e9
export const keys = ['five', 'week']
export const labels = { five: '5 小时限额', week: '每周限额', all: '全部限额' }
export const hours = { five: 5, week: 168 }
export const hoverDefaults = { hoverDetails: true, compactHoverMoney: true, compactHoverTokens: true }
export const defaults = {
  enabled: false,
  plan: 'Pro',
  indicator: true,
  panel: true,
  detailed: false,
  ...hoverDefaults,
  warnings: true,
  threshold: 20,
  assistant: false,
  five: { on: true, mode: 'money', money: 5, tokens: 10000000, scope: 'all' },
  week: { on: true, mode: 'money', money: 30, tokens: 60000000, scope: 'all' },
  // Off-peak cache hit / miss / output, followed by peak equivalents.
  prices: { 'deepseek-flash': [0.02, 1, 4, 0.04, 2, 8], 'deepseek-v4-pro': [0.15, 4.5, 13.5, 0.3, 9, 27] },
  holidays: '',
}
export function check(ok, text = '输入无效') {
  if (!ok) throw new Error(text)
}
export function config(value) {
  check(value && ['免费', 'Plus', 'Pro'].includes(value.plan), '套餐名称无效')
  const out = { plan: value.plan }
  for (const k of ['enabled', 'indicator', 'panel', 'detailed', 'warnings', 'assistant']) {
    check(typeof value[k] === 'boolean')
    out[k] = value[k]
  }
  for (const [key, fallback] of Object.entries(hoverDefaults)) {
    check(value[key] === undefined || typeof value[key] === 'boolean')
    out[key] = value[key] ?? fallback
  }
  check(
    Number.isInteger(value.threshold) && value.threshold > 0 && value.threshold < 100,
    '提醒阈值应为 1 到 99',
  )
  out.threshold = value.threshold
  for (const key of keys) {
    const { on, mode, money, tokens, scope } = value[key] || {}
    check(
      typeof on === 'boolean' &&
        ['money', 'tokens'].includes(mode) &&
        ['all', 'miss', 'output'].includes(scope),
    )
    check(Number.isInteger(tokens) && tokens > 0 && tokens <= 1e12, 'Token 限额应为正整数，最高 1 万亿')
    check(Number.isFinite(money) && money >= 0.000001 && money <= 1e6, '金额应介于 0.000001 和 100 万元之间')
    out[key] = { on, mode, money, tokens, scope }
  }
  check(
    typeof value.holidays === 'string' &&
      value.holidays.length < 4096 &&
      value.holidays.split(/[\s,，]+/).every((v) => !v || /^\d{4}-\d\d-\d\d$/.test(v)),
    '节假日格式应为 YYYY-MM-DD',
  )
  out.holidays = value.holidays
  check(value.prices && typeof value.prices === 'object' && !Array.isArray(value.prices))
  out.prices = Object.create(null)
  for (const [model, rates] of Object.entries(value.prices)) {
    check(
      model.trim() === model &&
        model.length > 0 &&
        model.length < 200 &&
        !Object.hasOwn(Object.prototype, model) &&
        Array.isArray(rates) &&
        rates.length === 6 &&
        rates.every(
          (rate) =>
            Number.isFinite(rate) &&
            rate >= 0 &&
            rate <= 100000 &&
            Math.abs(rate * 1000 - Math.round(rate * 1000)) < 1e-6,
        ),
      '每个模型需要 6 个非负价格，最多三位小数',
    )
    out.prices[model] = rates
  }
  return out
}
export function price(c, provider, model, ms) {
  const alias = /^deepseek-(v4(?:\.1)?-flash|flash)(?:-1214|-vision-exp)?$/i.test(model)
    ? 'deepseek-flash'
    : /^deepseek-v4-pro(?:-0813)?$/i.test(model)
      ? 'deepseek-v4-pro'
      : ''
  const name = [provider + '/' + model, model, alias].find((key) => Object.hasOwn(c.prices, key))
  if (!name) return null
  const local = new Date(ms + 8 * 3600000),
    h = local.getUTCHours(),
    day = local.getUTCDay()
  const peak =
    day >= 1 &&
    day <= 5 &&
    ((h >= 9 && h < 12) || (h >= 14 && h < 18)) &&
    !c.holidays.includes(local.toISOString().slice(0, 10))
  return c.prices[name].slice(peak ? 3 : 0, peak ? 6 : 3).map((n) => Math.round(n * 1000))
}
const n = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0)
export function measure(usage, rates) {
  const hit = n(usage.cacheReadTokens),
    output = n(usage.outputTokens)
  const miss = n(usage.inputTokens) + n(usage.cacheWriteTokens)
  const total = n(usage.totalTokens) || miss + hit + output
  const money = rates ? hit * rates[0] + miss * rates[1] + output * rates[2] : 0
  check(Number.isSafeInteger(money) && Number.isSafeInteger(total), '计量超出安全范围')
  return { hit, miss, output, total, money, unknown: rates ? 0 : 1 }
}
export function add(to, u) {
  for (const k of ['hit', 'miss', 'output', 'total', 'money', 'unknown']) to[k] += u[k]
  return to
}
export function amount(w, u) {
  return w.mode === 'money'
    ? u.money
    : w.scope === 'output'
      ? u.output
      : w.scope === 'miss'
        ? u.miss + u.output
        : u.total
}
export const cap = (w) => (w.mode === 'money' ? Math.round(w.money * YUAN) : w.tokens)
export function emptyWindow(id = 0) {
  return { id, start: 0, sum: measure({}, [0, 0, 0]), simulated: null }
}
export function view(c, key, w, live) {
  const rule = c[key],
    limit = cap(rule),
    real = amount(rule, w.sum)
  const used = Math.max(
    0,
    real + (w.simulated === null ? 0 : Math.round(limit * w.simulated.fraction) - w.simulated.base),
  )
  const held = amount(rule, live)
  const remaining = Math.max(0, limit - used - held)
  return {
    key,
    limit,
    used,
    held,
    remaining,
    percent: (100 * remaining) / limit,
    real,
    unknown: w.sum.unknown,
    start: w.start,
    end: w.start ? w.start + hours[key] * 3600000 : 0,
    simulated: w.simulated !== null,
    blocked: c.enabled && rule.on && remaining === 0,
    mode: rule.mode,
    on: rule.on,
  }
}
export function assistantRequest(message) {
  const source = message?.source
  if (
    source?.kind !== 'user' ||
    !source.rpcId ||
    source.principal != null ||
    message.content?.length !== 1 ||
    message.content[0].type !== 'text'
  )
    return false
  // A whole, owner-authored command only. Never match quoted text or tool outputs.
  return /^(?:\/(?:额度重置|重置额度|quota-reset)|(?:请)?(?:你)?(?:帮我|为我)?(?:使用|用|消耗)(?:一张|一次|1张|1次)?(?:用量|额度|限额)?重置(?:卡|次数)(?:重置(?:用量|额度|限额))?)[。！!]?$/u.test(
    message.content[0].text.replace(/\s/g, ''),
  )
}
