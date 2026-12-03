import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderInput } from 'claude-code'

import type { FoldTurn } from '../types'

// Сменить тег, если поля FoldTurn поменяются: старое значение переживает перезагрузку.
const turns = atom({ plugin: 'fold-work', key: 'turns' } as const, [], { shape: 'turns-5' })
const open = atom({ plugin: 'fold-work', key: 'open' } as const, [], { shape: 'open-1' })

/** Эти вызовы никогда не прячем. */
const KEEP = new Set([
  'mcp__ccd_turn__update_plan',
  'mcp__ccd_turn__wrap_up',
  'AskUserQuestion',
  'SendUserFile',
  'Artifact',
])

const MAX_TURNS = 40

/** Что делать со строкой: оставить, кнопка, пусто, кнопка над строкой. */
type Fold = 'pass' | 'header' | 'empty' | 'open-header'

/**
 * tool_use_id вызовов, которые desktop собрал в свою сводку («Выполнено N команд ›»).
 * Строки этих вызовов не трогаем: в свернутом ходе мод заменяет саму сводку.
 */
const grouped = new Set<string>()

/** Номер текущего шага главного хода (turn.step). */
let stepIndex = -1

/** Ответ API (id без суффикса -tN) → ход и шаг, к которым он относится. */
const msgStep = new Map<string, { turn: string; step: number }>()

function norm(text: string) {
  return text.replace(/\s+/g, ' ').trim()
}

function plural(n: number) {
  const d10 = n % 10
  const d100 = n % 100
  if (d10 === 1 && d100 !== 11) return 'действие'
  if (d10 >= 2 && d10 <= 4 && (d100 < 12 || d100 > 14)) return 'действия'
  return 'действий'
}

function patch(list: readonly FoldTurn[], id: string, fn: (t: FoldTurn) => FoldTurn) {
  return list.map(t => (t.id === id ? fn(t) : t))
}

/** Ключ первой строки хода: на ее месте рисуется кнопка «Ход работы». */
function anchor(turn: FoldTurn) {
  return turn.order[0] ?? null
}

async function isOpenTurn($: EngineInterface, turn: FoldTurn) {
  return (await read($, open)).includes(turn.id)
}

async function decide($: EngineInterface, turn: FoldTurn | undefined, isFirst: boolean): Promise<Fold> {
  // Без вызовов кнопку ставить некуда, поэтому ничего не прячем
  if (!turn || !turn.isDone || turn.tools.length === 0) return 'pass'
  if (await isOpenTurn($, turn)) return isFirst ? 'open-header' : 'pass'
  return isFirst ? 'header' : 'empty'
}

/** Тусклая строка «Ход работы»; клик раскрывает или сворачивает ход. */
function header($: EngineInterface, e: RenderInput, turn: FoldTurn, isOpen: boolean) {
  const { Button, Text } = $.ui.resolve(e)
  const n = turn.tools.length
  return (
    <Button
      key={`fold-${turn.id}`}
      onPress={() =>
        update($, open, list =>
          list.includes(turn.id)
            ? list.filter(x => x !== turn.id)
            : [...list, turn.id].slice(-MAX_TURNS),
        )
      }
    >
      <Text dimColor>
        Ход работы · {n} {plural(n)} {isOpen ? '▾' : '▸'}
      </Text>
    </Button>
  )
}

/**
 * Скрытая строка. Хук обязан вернуть элемент, поэтому это невидимый Box.
 * Desktop оставляет вокруг каждой строки свой отступ, мод его не убирает.
 */
function hidden($: EngineInterface, e: RenderInput) {
  const { Box } = $.ui.resolve(e)
  return <Box display="none" />
}

function byTool(list: readonly FoldTurn[], id: string) {
  return list.find(t => t.tools.includes(id))
}

export const register: Register = on => {
  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const turn: FoldTurn = { id: e.turnId, isDone: false, tools: [], texts: [], order: [], finalStep: null }
    await update($, turns, list =>
      [...list.filter(t => t.id !== e.turnId), turn].slice(-MAX_TURNS),
    )
    return next(e)
  })

  // Порядок строк берем прямо из потока: текст до вызова записывается раньше вызова,
  // даже если desktop запускает инструмент до конца шага.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId !== undefined) return yield* next(e)
    const turnId = e.turnId
    stepIndex = e.index
    const pending = new Map<number, string>()
    let hasTool = false
    // Пересказы между вызовами приходят блоками thinking, desktop рисует их с isSummary
    const thoughts = new Map<number, string>()

    async function flush(callId?: string) {
      const texts = [...pending.values()].map(norm).filter(Boolean)
      pending.clear()
      const hidden = [...thoughts.values()].map(norm).filter(Boolean)
      thoughts.clear()
      if (texts.length === 0 && hidden.length === 0 && !callId) return
      try {
        await update($, turns, list =>
          patch(list, turnId, t => {
            const keys = [...texts.map(x => `text:${x}`), ...(callId ? [`tool:${callId}`] : [])]
            return {
              ...t,
              // thinking не идет в order: не каждый такой блок рисуется, кнопке там не место
              texts: [...t.texts, ...texts, ...hidden],
              tools: callId ? [...t.tools, callId] : t.tools,
              order: [...t.order, ...keys],
            }
          }),
        )
      } catch {
        // строки этого шага просто не свернутся
      }
    }

    const stream = next(e)
    while (true) {
      const step = await stream.next()
      if (step.done) {
        // Текст после вызовов в том же шаге — тоже промежуточный
        if (hasTool) await flush()
        // Шаг без вызовов — финальный ответ хода
        else {
          // Текст остается ответом, а пересказы этого шага прячем
          const answer = [...pending.values()].map(norm).filter(Boolean)
          pending.clear()
          await flush()
          const index = e.index
          await update($, turns, list => patch(list, turnId, t => ({ ...t, finalStep: index, answer })))
        }
        return step.value
      }
      const chunk = step.value
      if (chunk.kind === 'text') {
        pending.set(chunk.index, (pending.get(chunk.index) ?? '') + chunk.text)
      } else if (chunk.kind === 'thinking') {
        thoughts.set(chunk.index, (thoughts.get(chunk.index) ?? '') + chunk.text)
      } else if (chunk.kind === 'tool') {
        hasTool = true
        await flush(KEEP.has(chunk.name) ? undefined : chunk.id)
      }
      yield chunk
    }
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      await update($, turns, list => patch(list, e.turnId, t => ({ ...t, isDone: true })))
    }
    return next(e)
  })

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (e.props.isExpanded) return next(e)
    const id = e.props.tool_use_id
    // Вызов внутри сводки desktop: показываем как есть
    if (grouped.has(id)) return next(e)
    const turn = byTool(await read($, turns), id)
    const how = await decide($, turn, !!turn && anchor(turn) === `tool:${id}`)
    if (how === 'pass' || !turn) return next(e)
    const { Box } = $.ui.resolve(e)
    if (how === 'empty') return hidden($, e)
    if (how === 'header') return header($, e, turn, false)
    return (
      <Box flexDirection="column">
        {header($, e, turn, true)}
        {await next(e)}
      </Box>
    )
  })

  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    if (e.props.isExpanded || grouped.has(e.props.tool_use_id)) return next(e)
    const turn = byTool(await read($, turns), e.props.tool_use_id)
    // Кнопку рисует строка ToolUse, результат только прячется
    const how = await decide($, turn, false)
    if (how !== 'empty') return next(e)
    return hidden($, e)
  })

  // Сводка «Выполнено N команд ›». Если ход начался с нее, кнопка «Ход работы» встает сюда.
  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    const ids: string[] = []
    for (const call of e.props.calls) {
      if (call.tool_use_id !== undefined) {
        grouped.add(call.tool_use_id)
        ids.push(call.tool_use_id)
      }
    }
    if (e.props.isExpanded || e.props.isActive || ids.length === 0) return next(e)
    const list = await read($, turns)
    const turn = list.find(t => ids.some(id => t.tools.includes(id)))
    if (!turn || !turn.isDone) return next(e)
    const key = anchor(turn)
    const isOpen = await isOpenTurn($, turn)
    if (key && ids.some(id => key === `tool:${id}`)) return header($, e, turn, isOpen)
    // Сводку в середине свернутого хода заменяем пустотой. Группу с чужими вызовами
    // (план, вопрос, файл пользователю) не трогаем.
    if (isOpen || !ids.every(id => turn.tools.includes(id))) return next(e)
    return hidden($, e)
  })

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const list = await read($, turns)
    const text = norm(e.props.text)
    // requestId блока: `<id ответа API>-t<номер блока>`. Все блоки одного ответа = один шаг хода.
    const msg = e.requestId.replace(/-t\d+$/, '')
    let seen = msgStep.get(msg)
    const running = list[list.length - 1]
    if (!seen && running && !running.isDone && stepIndex >= 0) {
      // Первая отрисовка ответа во время хода: запоминаем, к какому шагу он относится.
      // Desktop потом может заменить текст своим пересказом, а id останется тем же.
      // Писать $.state во время отрисовки нельзя, поэтому это память модуля.
      seen = { turn: running.id, step: stepIndex }
      msgStep.set(msg, seen)
    }
    let turn: FoldTurn | undefined
    let isFirst = false
    if (seen) {
      const at = seen
      turn = list.find(t => t.id === at.turn)
      // Идущий ход и финальный ответ не прячем
      if (!turn || !turn.isDone) return next(e)
      // Пересказ последнего абзаца может впервые отрисоваться уже на финальном шаге.
      // Поэтому на этом шаге оставляем только то, что совпадает с текстом ответа.
      const isAnswer = !turn.answer?.length || turn.answer.some(a => a.includes(text))
      if (at.step === turn.finalStep && !e.props.isSummary && isAnswer) return next(e)
      let first = Infinity
      for (const s of msgStep.values()) if (s.turn === at.turn) first = Math.min(first, s.step)
      isFirst = !!turn.order[0]?.startsWith('text:') && at.step === first && /-t0$/.test(e.requestId)
    }
    if (!turn && text) {
      // Ход записан до запоминания шагов: ищем по тексту
      turn = list.find(t => t.texts.includes(text))
      isFirst = !!turn && anchor(turn) === `text:${text}`
    }
    const how = await decide($, turn, isFirst)
    if (how === 'pass' || !turn) return next(e)
    const { Box } = $.ui.resolve(e)
    if (how === 'empty') return hidden($, e)
    if (how === 'header') return header($, e, turn, false)
    return (
      <Box flexDirection="column">
        {header($, e, turn, true)}
        {await next(e)}
      </Box>
    )
  })
}
