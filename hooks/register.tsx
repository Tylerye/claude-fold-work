import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderInput } from 'claude-code'

import type { FoldTurn } from '../types'

// Сменить тег, если поля FoldTurn поменяются: старое значение переживает перезагрузку.
const turns = atom({ plugin: 'fold-work', key: 'turns' } as const, [], { shape: 'turns-2' })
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

/** Что делать со строкой: оставить, заголовок, пусто, заголовок над строкой. */
type Fold = 'pass' | 'header' | 'empty' | 'open-header'

/**
 * tool_use_id вызовов, которые desktop собрал в свою сводку («Выполнено N команд ›»).
 * Сводку мод скрыть не может, поэтому ее вызовы не трогает, а кнопку «Ход работы»
 * ставит на первую строку вне сводок.
 */
const grouped = new Set<string>()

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

/** Ключ строки, на месте которой рисуется кнопка «Ход работы». */
function anchor(turn: FoldTurn) {
  return turn.order.find(k => !(k.startsWith('tool:') && grouped.has(k.slice(5)))) ?? null
}

async function decide($: EngineInterface, turn: FoldTurn | undefined, isFirst: boolean): Promise<Fold> {
  if (!turn || !turn.isDone) return 'pass'
  const isOpen = (await read($, open)).includes(turn.id)
  if (isOpen) return isFirst ? 'open-header' : 'pass'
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
    const turn: FoldTurn = { id: e.turnId, isDone: false, tools: [], texts: [], order: [] }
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
    const pending = new Map<number, string>()
    let hasTool = false

    async function flush(callId?: string) {
      const texts = [...pending.values()].map(norm).filter(Boolean)
      pending.clear()
      if (texts.length === 0 && !callId) return
      try {
        await update($, turns, list =>
          patch(list, turnId, t => {
            const keys = [...texts.map(x => `text:${x}`), ...(callId ? [`tool:${callId}`] : [])]
            return {
              ...t,
              texts: [...t.texts, ...texts],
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
        return step.value
      }
      const chunk = step.value
      if (chunk.kind === 'text') {
        pending.set(chunk.index, (pending.get(chunk.index) ?? '') + chunk.text)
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
    // Вызов внутри сводки desktop: показываем как есть, иначе сводка раскрывается в пустоту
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

  // Desktop рисует свою сводку «Выполнено N команд ›» сам, хук ее не заменяет.
  // Мод только запоминает ее вызовы, чтобы не прятать их и не ставить на них кнопку.
  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    let isNew = false
    for (const call of e.props.calls) {
      const id = call.tool_use_id
      if (id !== undefined && !grouped.has(id)) {
        grouped.add(id)
        isNew = true
      }
    }
    // Кнопка могла стоять на вызове из этой сводки: перерисовать, чтобы она переехала
    if (isNew) $.ui.invalidate('ui.render')
    return next(e)
  })

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.props.isSummary) return next(e)
    const text = norm(e.props.text)
    if (!text) return next(e)
    const turn = (await read($, turns)).find(t => t.texts.includes(text))
    const how = await decide($, turn, !!turn && anchor(turn) === `text:${text}`)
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
