import { YUAN } from './rules.js'

export const num = (n) => (n || 0).toLocaleString('zh-CN')
export const cash = (n, digits = 6) =>
  '¥' + ((n || 0) / YUAN).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: digits })
export const units = (w, n) => (w.mode === 'tokens' ? num(n) + ' Token' : cash(n))

function shortTokens(n) {
  if (n < 1000) return num(n)
  let scale = 1000
  for (const suffix of ['K', 'M', 'B', 'T']) {
    const hundredths = Math.round((n * 100) / scale)
    // Carry a rounded 1000K into 1M, and likewise at the larger boundaries.
    if (hundredths < 100000 || suffix === 'T') return hundredths / 100 + suffix
    scale *= 1000
  }
}

// Only the menu tooltip uses these formats. Keep monetary caps as configured.
export function hoverUsage(w, cfg) {
  const tokens = w.mode === 'tokens'
  const formatTokens = cfg.compactHoverTokens === false ? num : shortTokens
  const used = tokens ? formatTokens(w.used) : cash(w.used, cfg.compactHoverMoney === false ? 6 : 2)
  const withUnit = (n) => (tokens ? formatTokens(n) + ' Token' : cash(n))
  const lines = ['已用 ' + used + ' / ' + withUnit(w.limit)]
  if (w.held > 0) lines.push('生成中预留 ' + withUnit(w.held))
  return lines.join('\n')
}
