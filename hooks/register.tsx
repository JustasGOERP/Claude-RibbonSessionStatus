// usage-band: a personal mod. One line above the prompt:
//   7D ██████░░░░ 62% left · 3d 4h   5H ████████░░ 80% left · 2h 10m   Cache WARM 41m
// At the right end: a tag dropdown that puts an emoji at the start of the session name.
// It reads Claude Code's own figures ($.session.usage), the clock, and the tail of this
// session's transcript (for the current name). No network, no processes, no model calls.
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

// Session tags for the dropdown: [icon, meaning]. Edit to add or change tags.
const TAGS: [string, string][] = [
  ['⭐', 'important'],
  ['🔥', 'urgent'],
  ['🚧', 'in progress'],
  ['⏳', 'waiting'],
  ['🔍', 'in review'],
  ['🐞', 'bug'],
  ['💡', 'idea'],
  ['🍕', 'break'],
  ['✅', 'done'],
  ['❌', 'blocked'],
]
const NONE = '__none__'

// Newest custom-title entry in the tail of the transcript, or ''.
async function currentTitle($: any): Promise<string> {
  const { transcriptPath } = await $.session.info()
  if (!transcriptPath) return ''
  const { size } = await $.fs.stat(transcriptPath)
  const text: string = await $.fs.read(transcriptPath, { offset: Math.max(0, size - 4 * 1024 * 1024) })
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (!line?.includes('"custom-title"')) continue
    try {
      const row = JSON.parse(line)
      if (row.type === 'custom-title' && typeof row.customTitle === 'string') return row.customTitle
    } catch {}
  }
  return ''
}

const splitTitle = (title: string): { icon: string; rest: string } => {
  const t = title.trim()
  for (const [icon] of TAGS) {
    if (t.startsWith(icon)) return { icon, rest: t.slice(icon.length).trim() }
  }
  // Old icons no longer in TAGS: strip them so a re-tag replaces instead of stacking.
  for (const old of ['🐛']) {
    if (t.startsWith(old)) return { icon: NONE, rest: t.slice(old.length).trim() }
  }
  return { icon: NONE, rest: t }
}

const NAMES: Record<string, string> = { seven_day: '7D', five_hour: '5H', spend_limit: 'SPEND' }
const ORDER: Record<string, number> = { seven_day: 0, five_hour: 1 }

const fmtLeft = (ms: number): string => {
  const mins = Math.max(0, Math.round(ms / 60000))
  if (mins < 60) return `${mins}m`
  const h = Math.floor(mins / 60)
  return h < 24 ? `${h}h ${mins % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`
}

export const register: Register = on => {
  let shownTag = NONE
  let tagReadAt = 0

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
    const { Box, Text, Select } = $.ui.resolve(e)
    const now = await $.clock.now()
    if (now - tagReadAt > 2000) {  // tagReadAt may sit in the future right after a pick
      tagReadAt = now
      shownTag = splitTitle(await currentTitle($).catch(() => '')).icon
    }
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

    const pickTag = async (value: string) => {
      const { rest } = splitTitle(await currentTitle($))
      const title = value === NONE ? rest : rest ? `${value} ${rest}` : value
      shownTag = value
      try {
        if (title) await $.command.run({ command: 'rename', args: title })
      } catch (err) {
        $.ui.toast(`Rename failed: ${String(err)}`)
      }
      // Hold the picked value for a while: the transcript may not show the new title yet,
      // and a read now would put the old tag back.
      tagReadAt = (await $.clock.now()) + 5000
      $.ui.invalidate('ui.render')
    }
    // Pad every label to the same width: the dropdown is as wide as its current label,
    // so a short one (∅) would clip the names in the open list.
    const labels: [string, string][] = [[NONE, '∅ none'], ...TAGS.map(([icon, name]): [string, string] => [icon, `${icon} ${name}`])]
    const labelWidth = Math.max(...labels.map(([, l]) => l.length))
    const tagOptions = labels.map(([value, l]) => ({ value, label: l.padEnd(labelWidth) }))

    return (
      // One Text for the status: on a narrow window it stays one line and is cut at the edge,
      // while the tag dropdown keeps its place at the right end.
      <Box flexDirection="row" paddingX={1}>
        <Box flexGrow={1} flexShrink={1} overflow="hidden">
          <Text wrap="clip">
            {parts.length ? parts : <Text dimColor>Usage: waiting for first reply   </Text>}
            {cache}
          </Text>
        </Box>
        <Box flexShrink={0} paddingLeft={1}>
          <Select key="tag" options={tagOptions} value={shownTag} onSelect={pickTag} />
        </Box>
      </Box>
    )
  })
}
