/** Isolated DSH smoke fixture only. Never included in the plugin package. */
import { setTimeout as delay } from 'node:timers/promises'
const provider = 'limit-fixture'
const model = { provider, id: 'deepseek-flash', name: 'Local Test Flash', context: { contextWindow: 1048576 } }
export function apply(ctx) {
  ctx.inject(['llm'], (scope) => {
    const adapter = {
      providerInfo: () => ({ id: provider, name: 'Local Test' }),
      providerRetryPolicy: () => undefined,
      imageRequestPricing: () => undefined,
      listModels: async () => [model],
      resolveModel: async () => model,
      prepareCall: async () => ({ model, stream: (q) => adapter.stream(q) }),
      async *stream(q) {
        const slow = JSON.stringify(q.messages.at(-1)).includes('slow-demo') && !q.purpose
        let text = ''
        yield { type: 'block-start', index: 0, blockType: 'text' }
        for (let i = 0; i < (slow ? 100 : 1); i++) {
          const part = slow ? '正在生成模拟文本。' : '这是本地测试回复。'
          text += part
          await delay(90, undefined, { signal: q.signal })
          yield { type: 'text-delta', index: 0, text: part }
        }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
        yield {
          type: 'usage',
          usage: { inputTokens: 1000, cacheReadTokens: 200, outputTokens: 300, totalTokens: 1500 },
        }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    }
    scope.llm.registerAdapter([provider], adapter)
  })
}
