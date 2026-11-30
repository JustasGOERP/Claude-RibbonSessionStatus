// usage-band: a personal mod. One line above the prompt:
//   7D ██████░░░░ 62% left · 3d 4h   5H ████████░░ 80% left · 2h 10m   Cache WARM 41m
// At the right end: a tag dropdown that puts an emoji at the start of the session name.
// Left of it, only while the session folder has uncommitted changes: a Commit & push button
// that opens a small pane asking for the commit message, then runs git add/commit/push.
// It reads Claude Code's own figures ($.session.usage), the clock, the tail of this
// session's transcript (for the current name) and `git status`. No model calls.
import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { LastAt } from '../types'

/** Prompt cache lifetime in this setup (1 hour; 5 minutes only in usage overage). */
const TTL_MIN = 60
/** Redraw every 30 s so countdowns and the warm/cold flip stay current. */
const TICK_MS = 30_000
/** Width of each usage bar, in cells (one cell = 10%). */
const BAR_CELLS = 10
/** Estimated cells the Push button and the dropdown's chevron and border take. */
const PUSH_WIDTH = 10
const SELECT_CHROME = 6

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

const COMMIT_PANE = 'commit-push'
/** Re-run `git status` at most this often while drawing. */
const GIT_CHECK_MS = 3000

const git = ($: any, args: string[], timeoutMs = 30_000) => $.process.run(['git', ...args], { timeoutMs })

// Changed paths in the session folder (`git status --porcelain` lines), [] when clean or not a repo.
async function pendingChanges($: any): Promise<string[]> {
  try {
    const r = await git($, ['status', '--porcelain'])
    return r.exitCode === 0 ? r.stdout.split('\n').filter((l: string) => l.trim()) : []
  } catch {
    return []
  }
}

type Change = { path: string; dir: string; name: string; label: string; color: string }

// One `git status --porcelain` line ("XY path", or "XY old -> new" for a rename) for display.
function parseChange(line: string): Change {
  const xy = line.slice(0, 2)
  const path = line.slice(3).split(' -> ').pop()!.replace(/^"|"$/g, '')
  const cut = path.lastIndexOf('/') + 1
  const [label, color] =
    xy === '??' ? ['new', 'green']
    : xy.includes('D') ? ['deleted', 'red']
    : xy.includes('A') ? ['added', 'green']
    : xy.includes('R') ? ['renamed', 'cyan']
    : xy.includes('U') ? ['conflict', 'magenta']
    : ['modified', 'yellow']
  return { path, dir: path.slice(0, cut), name: path.slice(cut), label, color }
}

/** Files listed in the commit popup before "… and N more". */
const MAX_FILES = 15

// Commit state; module variables, so a reload starts them over.
let changes: string[] = []
/** The commit message as typed so far; kept across redraws of the popup. */
let draft = ''
let gitReadAt = 0
let busy = false

async function commitAndPush($: any, message: string): Promise<void> {
  const msg = message.trim()
  if (!msg || busy) return
  busy = true
  $.ui.invalidate('ui.render')
  try {
    const steps: [string, string[]][] = [['add', ['add', '-A']], ['commit', ['commit', '-m', msg]]]
    for (const [name, args] of steps) {
      const r = await git($, args)
      if (r.exitCode !== 0) throw new Error(`git ${name}: ${(r.stderr || r.stdout).trim()}`)
    }
    draft = ''
    await $.ui.close({ id: COMMIT_PANE })
    let r = await git($, ['push'], 120_000)
    // A new branch has no upstream yet: push it to origin and track it.
    if (r.exitCode !== 0 && /no upstream/i.test(r.stderr)) r = await git($, ['push', '-u', 'origin', 'HEAD'], 120_000)
    if (r.exitCode !== 0) throw new Error(`Committed, but git push failed: ${r.stderr.trim()}`)
    $.ui.toast(`Committed and pushed: ${msg.split('\n')[0]}`)
  } catch (err) {
    $.ui.toast(err instanceof Error ? err.message : String(err))
  } finally {
    busy = false
    gitReadAt = 0
    $.ui.invalidate('ui.render')
  }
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
  // The commit popup: changed files (status on the right), a multi-line message, then the button.
  on('ui.render', { component: 'Pane', requestId: COMMIT_PANE }, async ($, e) => {
    const { Box, Text, Input, Button } = $.ui.resolve(e)
    const files = changes.map(parseChange)
    const shown = files.slice(0, MAX_FILES)
    const submit = () => commitAndPush($, draft)
    return (
      <Box flexDirection="column" paddingX={1} gap={1}>
        <Text bold>{files.length} changed file{files.length === 1 ? '' : 's'}</Text>
        <Box flexDirection="column">
          {shown.map(f => (
            <Box key={f.path} flexDirection="row" justifyContent="space-between">
              <Text wrap="truncate-start">
                <Text dimColor>{f.dir}</Text>{f.name}
              </Text>
              <Box flexShrink={0} paddingLeft={2}>
                <Text color={f.color} bold>{f.label}</Text>
              </Box>
            </Box>
          ))}
          {files.length > shown.length && <Text dimColor>… and {files.length - shown.length} more</Text>}
        </Box>
        <Input
          key="msg"
          label="Message"
          placeholder="what changed (Shift+Enter for a new line)"
          rows={4}
          value={draft}
          autoFocus
          onInput={(v: string) => { draft = v }}
          onSubmit={(v: string) => { draft = v; void submit() }}
        />
        <Box flexDirection="row" justifyContent="flex-end">
          {busy
            ? <Text color="yellow">Committing and pushing…</Text>
            : <Button key="commit-push" label="⬆ Commit & push" onPress={() => void submit()} />}
        </Box>
      </Box>
    )
  })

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
    const { Box, Text, Select, Button } = $.ui.resolve(e)
    const now = await $.clock.now()
    if (!busy && now - gitReadAt > GIT_CHECK_MS) {
      gitReadAt = now
      changes = await pendingChanges($)
    }
    if (now - tagReadAt > 2000) {  // tagReadAt may sit in the future right after a pick
      tagReadAt = now
      shownTag = splitTitle(await currentTitle($).catch(() => '')).icon
    }
    const { rateLimits } = await $.session.usage()
    const last = await read($, lastAt)

    const windows = [...rateLimits].sort((a, b) => (ORDER[a.kind] ?? 9) - (ORDER[b.kind] ?? 9))
    let cacheText = 'Cache: no request yet'
    let cache = <Text dimColor>{cacheText}</Text>
    if (last > 0) {
      const idleMin = Math.floor((now - last) / 60000)
      const warm = idleMin < TTL_MIN
      const tail = warm ? ` ${TTL_MIN - idleMin}m` : ` idle ${fmtLeft(now - last)}`
      cacheText = `Cache ${warm ? 'WARM' : 'COLD'}${tail}`
      cache = <Text><Text bold>Cache </Text><Text color={warm ? 'green' : 'cyan'} bold>{warm ? 'WARM' : 'COLD'}</Text><Text dimColor>{tail}</Text></Text>
    }

    // Pad every label to the same width: the dropdown is as wide as its current label,
    // so a short one (∅) would clip the names in the open list.
    const labels: [string, string][] = [[NONE, '∅ none'], ...TAGS.map(([icon, name]): [string, string] => [icon, `${icon} ${name}`])]
    const labelWidth = Math.max(...labels.map(([, l]) => l.length))
    const tagOptions = labels.map(([value, l]) => ({ value, label: l.padEnd(labelWidth) }))

    // Fit the status to the room left of the buttons: drop the word "left" first,
    // then halve the bars. Widths are estimates in character cells.
    const showPush = changes.length > 0 || busy
    const controls = 2 + (showPush ? PUSH_WIDTH : 0) + labelWidth + SELECT_CHROME
    const room = (e.viewport?.columns ?? 0) - controls
    const windowText = (w: (typeof windows)[number], word: boolean, cells: number) => {
      const left = Math.max(0, Math.round((100 - w.percentUsed) * 10) / 10)
      const reset = w.resetsAt ? Date.parse(w.resetsAt) - now : NaN
      return { left, reset, cells, word, width: `${NAMES[w.kind] ?? w.kind} ${'x'.repeat(cells)} ${left}%${word ? ' left' : ''}${Number.isNaN(reset) ? '' : ` · ${fmtLeft(reset)}`}   `.length }
    }
    const levels: [boolean, number][] = [[true, BAR_CELLS], [false, BAR_CELLS], [false, BAR_CELLS / 2]]
    const fitted = levels.map(([word, cells]) => windows.map(w => windowText(w, word, cells)))
    const fits = (ws: { width: number }[]) => ws.reduce((n, w) => n + w.width, 0) + cacheText.length <= room
    // No width reported: use the compact form, which leaves room for the longest tag.
    const chosen = e.viewport ? fitted.find(fits) ?? fitted[fitted.length - 1]! : fitted[1]!

    const parts = windows.map((w, i) => {
      const { left, reset, cells, word } = chosen[i]!
      const filled = Math.round((left / 100) * cells)
      const color = left < 15 ? 'red' : left < 50 ? 'yellow' : 'green'
      return (
        <Text key={w.kind}>
          <Text bold>{NAMES[w.kind] ?? w.kind} </Text>
          <Text color={color}>{'█'.repeat(filled)}</Text>
          <Text dimColor>{'░'.repeat(cells - filled)}</Text>{' '}
          <Text color={left < 15 ? 'red' : undefined} bold={left < 15}>{left}%{word ? ' left' : ''}</Text>
          {Number.isNaN(reset) ? '' : <Text dimColor> · {fmtLeft(reset)}</Text>}
          {'   '}
        </Text>
      )
    })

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
        {showPush && (
          <Box flexShrink={0} paddingLeft={1}>
            <Button
              key="commit"
              label={busy ? '⏳ Push' : '⬆ Push'}
              onPress={() => {
                if (!busy) void $.ui.open({ id: COMMIT_PANE, title: 'Commit & push', focus: true, closeOnEscape: true, holdToasts: true })
              }}
            />
          </Box>
        )}
        <Box flexShrink={0} paddingLeft={1}>
          <Select key="tag" options={tagOptions} value={shownTag} onSelect={pickTag} />
        </Box>
      </Box>
    )
  })
}
