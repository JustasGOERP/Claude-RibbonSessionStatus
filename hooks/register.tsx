// usage-band: a personal mod. One line above the prompt:
//   7D ██████░░░░ 62% left · 3d 4h   5H ████████░░ 80% left · 2h 10m   Cache WARM 41m
// It only reads Claude Code's own figures ($.session.usage) and the clock.
// No network, no files, no processes, no model calls.
import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { LastAt } from '../types'

/** Prompt cache lifetime in this setup (1 hour; 5 minutes only in usage overage). */
const TTL_MIN = 60
/** Redraw every 30 s so countdowns and the warm/cold flip stay current. */
const TICK_MS = 30_000
/** Width of each usage bar, in cells (one cell = 10%). */
const BAR_CELLS = 10

const lastAt = atom({ plugin: 'usage-band', key: 'lastAt' } as const, 0 as LastAt)

const NAMES: Record<string, string> = { seven_day: '7D', five_hour: '5H', spend_limit: 'SPEND' }
const ORDER: Record<string, number> = { seven_day: 0, five_hour: 1 }

const fmtLeft = (ms: number): string => {
  const mins = Math.max(0, Math.round(ms / 60000))
  if (mins < 60) return `${mins}m`
  const h = Math.floor(mins / 60)
  return h < 24 ? `${h}h ${mins % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    $.clock.every(TICK_MS, () => $.ui.invalidate('ui.render'))
    return next(e)
  })

  // Each main-thread request to the model reads or refreshes the cache: stamp it.
  on('turn.step', async function* ($, e, next) {
    if (!e.agentId) {
      const now = await $.clock.now()
      await update($, lastAt, () => now)
    }
    yield* next(e)
  })

  // A cleared or compacted conversation starts with a fresh (cold) cache.
  on('classic.SessionStart', async ($, e, next) => {
    const r = await next(e)
    if (e.source === 'clear' || e.source === 'compact') await update($, lastAt, () => 0)
    return r
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    const now = await $.clock.now()
    const { rateLimits } = await $.session.usage()
    const last = await read($, lastAt)

    const windows = [...rateLimits].sort((a, b) => (ORDER[a.kind] ?? 9) - (ORDER[b.kind] ?? 9))
    const parts = windows.map(w => {
      const left = Math.max(0, Math.round((100 - w.percentUsed) * 10) / 10)
      const reset = w.resetsAt ? Date.parse(w.resetsAt) - now : NaN
      const filled = Math.round((left / 100) * BAR_CELLS)
      const color = left < 15 ? 'red' : left < 50 ? 'yellow' : 'green'
      return (
        <Text key={w.kind}>
          <Text bold>{NAMES[w.kind] ?? w.kind} </Text>
          <Text color={color}>{'█'.repeat(filled)}</Text>
          <Text dimColor>{'░'.repeat(BAR_CELLS - filled)}</Text>{' '}
          <Text color={left < 15 ? 'red' : undefined} bold={left < 15}>{left}% left</Text>
          {Number.isNaN(reset) ? '' : <Text dimColor> · {fmtLeft(reset)}</Text>}
          {'   '}
        </Text>
      )
    })

    let cache = <Text dimColor>Cache: no request yet</Text>
    if (last > 0) {
      const idleMin = Math.floor((now - last) / 60000)
      cache = idleMin < TTL_MIN
        ? <Text><Text bold>Cache </Text><Text color="green" bold>WARM</Text><Text dimColor> {TTL_MIN - idleMin}m</Text></Text>
        : <Text><Text bold>Cache </Text><Text color="cyan" bold>COLD</Text><Text dimColor> idle {fmtLeft(now - last)}</Text></Text>
    }

    return (
      // One Text for the whole row: on a narrow window it stays one line and is cut at the edge.
      <Box flexDirection="row" paddingX={1} overflow="hidden">
        <Text wrap="clip">
          {parts.length ? parts : <Text dimColor>Usage: waiting for first reply   </Text>}
          {cache}
        </Text>
      </Box>
    )
  })
}
