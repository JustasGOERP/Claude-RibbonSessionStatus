# Ribbon: session status for Claude Code

A small Claude Code mod (`usage-band`) that draws one line above the prompt with how much usage you have left, whether the prompt cache is warm, and a dropdown to tag the session with an emoji. While there are uncommitted changes, a button commits and pushes them.

![The ribbon above the Claude Code prompt](docs/ribbon.png)

It reads Claude Code's own usage figures, the clock, and the end of the current session's transcript (to find the session name). It makes no network calls, starts no processes and makes no model calls. It redraws every 30 seconds.

## What it shows

```
7D █████████░ 92% left · 6d 1h   5H ██████░░░░ 62% left · 2h 33m   Cache WARM 60m   [🐞 ▾]
```

| Part | Meaning |
| --- | --- |
| **7D** | Your 7-day usage limit. |
| **5H** | Your 5-hour usage limit. |
| Bar | What's left of that limit, 10 cells, one per 10%. Green from 50% left, yellow below 50%, red below 15%. |
| `97% left` | The exact percentage left. It turns red and bold below 15%. |
| `· 6d 8h` | Time until that limit resets. |
| **Cache WARM 60m** | The prompt cache is still alive. The number is the minutes left before it expires. |
| **Cache COLD idle 2h 5m** | The cache has expired. The number is how long since the last request to the model. |
| `Cache: no request yet` | No request has been sent in this session yet. |
| `Usage: waiting for first reply` | Claude Code hasn't reported usage figures yet. |
| **[⬆ Push]** | Shown only while the session folder has uncommitted changes. See [Commit & push](#commit--push). |
| **[🐞 ▾]** | The session tag dropdown, always at the right end. It shows the current tag, or `∅` when there is none. See [Session tags](#session-tags). |

If a spend limit applies, it shows as **SPEND** in the same format.

When the row gets tight (for example with the Push button and a long tag), the status gets shorter first: `90% left` becomes `90%`, then the bars shrink to 5 cells. If it still does not fit, the line is cut off at the right edge, so Cache disappears first, then 5H. The Push button and the tag dropdown stay at the right end.

## Session tags

The dropdown at the right end puts an emoji at the start of the session name, so you can see the state of each session in the sidebar. Each option in the list shows the icon and its name (for example `🐞 bug`).

| Icon | Meaning |
| --- | --- |
| ⭐ | important |
| 🔥 | urgent |
| 🚧 | in progress |
| ⏳ | waiting |
| 🔍 | in review |
| 🐞 | bug |
| 💡 | idea |
| 🍕 | break |
| ✅ | done |
| ❌ | blocked |
| `∅` | no tag |

- Picking an icon renames the session to `<icon> <name>` with the same command as `/rename`.
- Picking another icon replaces the old one, including the old 🐛 bug tag. The name never gets two tags.
- `∅` removes the tag and keeps the rest of the name.
- A session that has no name yet is renamed to just the icon.
- The dropdown reads the current name from the end of the session transcript, so a rename made elsewhere shows at the next redraw (at most 30 seconds).
- To change the list, edit `TAGS` in `hooks/register.tsx`.

## Commit & push

While the session folder has uncommitted changes, a **⬆ Push** button shows left of the tag dropdown. It hides again when the folder is clean or is not a git repository.

1. Press the button. A pane opens with the changed files. Each file shows its status on the right: **modified** (yellow), **new** or **added** (green), **deleted** (red), **renamed** (cyan), **conflict** (magenta).
2. Type the commit message in the 4-line **Message** field (Shift+Enter for a new line). Press **⬆ Commit & push** below it, or Enter. Esc closes the pane without committing; the message you typed is kept for next time.
3. The mod runs `git add -A`, `git commit -m "<message>"` and `git push`. A branch with no upstream is pushed with `git push -u origin HEAD`.
4. A toast shows the result. If a step fails, the toast shows git's error.

- The button checks `git status` at most every 3 seconds while the ribbon redraws (at least every 30 seconds).
- Git runs with the repository's own hooks turned off (Claude Code runs plugin git commands that way), so pre-commit hooks do not run.

## How the prompt cache works

Each time Claude replies, the whole conversation so far (system prompt, tools, messages, file contents) is sent to the model again. To avoid processing all of that from scratch every time, the API keeps a **prompt cache**: the start of the conversation that was already processed is stored for a while and reused on the next request.

- A request that reuses the cache is faster, and the cached part is much cheaper, so it uses up less of your 5H and 7D limits.
- The cache has a lifetime (TTL). Every request that reads it resets the timer. In this setup the TTL is **60 minutes**. It drops to **5 minutes** when you're in usage overage.
- If no request is sent within the TTL, the cache expires. The next message has to process the whole conversation again at full cost. In a long session that's a noticeably bigger chunk of your limits.

![One message in a 100k-token conversation: about 14k when WARM, about 200k when COLD](docs/cache-cost.svg)

Reading from the cache costs 0.1× the normal input price. Writing to it costs 2× with the 60-minute cache (1.25× with the 5-minute one). When WARM, only the new part of the conversation is written. When COLD, all of it is written again.

### WARM and COLD

- **WARM**: the last request to the model was less than 60 minutes ago, so the next message will reuse the cache. The countdown shows how long you have.
- **COLD**: more than 60 minutes have passed, so the next message rebuilds the cache from scratch.

![Timeline of one session: WARM turns cost about 10k each, the first message after a 2-hour break costs about 106k](docs/cache-timeline.svg)

The ribbon restarts the timer on every request the main conversation sends to the model. Subagent requests don't count, because they have their own cache. `/clear` and compaction start a new conversation, so they set the cache to COLD.

**In practice:** if a long session shows WARM with only a few minutes left and you plan to continue, sending a message now keeps the cache alive. If it's already COLD and the conversation is long, consider `/compact` or a fresh session rather than paying to reload all of it.

The WARM/COLD status is an estimate from the clock. The ribbon doesn't ask the API whether the cache is actually still there.

## Install

Claude Code loads the mod from a plugin folder. Point it at this repository, for example in `~/.claude/settings.json`:

```json
{
  "env": {
    "CLAUDE_CODE_PLUGIN_DIRS": "C:\\path\\to\\Claude-RibbonSessionStatus"
  }
}
```

or start a session with `claude --plugin-dir <path to this folder>`. Start a new session after changing it.

## Files

| File | What it is |
| --- | --- |
| `hooks/register.tsx` | The mod: draws the ribbon, tracks the last model request, renames the session from the tag dropdown, and commits and pushes from the Commit & push button. |
| `hooks/hooks.json` | Tells Claude Code which module to load. |
| `.claude-plugin/plugin.json` | Name, version and description. |
| `types/index.d.ts` | Type of the state the mod keeps (time of the last request). |
| `tsconfig.json` | Extends the typings Claude Code writes into `.claude-plugin/types/` (not committed). |
