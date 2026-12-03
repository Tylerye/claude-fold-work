/** Один ход главного цикла и то, что в нем можно свернуть. */
export type FoldTurn = {
  id: string
  isDone: boolean
  /** tool_use_id свертываемых вызовов, по порядку */
  tools: string[]
  /** Нормализованный промежуточный текст (answer шагов с toolUses) */
  texts: string[]
  /** Все свертываемые строки по порядку: `tool:<id>` или `text:<текст>` */
  order: string[]
  /** Номер шага с финальным ответом (шаг без вызовов) */
  finalStep: number | null
  /** Нормализованные блоки финального ответа */
  answer?: string[]
}

declare module 'claude-code' {
  interface PluginState {
    'fold-work': {
      turns: Shaped<FoldTurn[]>
      open: Shaped<string[]>
    }
  }
}
