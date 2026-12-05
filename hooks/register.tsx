import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Cache, Master, Parts, Usage } from '../types'

// One bar above the prompt, three parts (each can be switched off with /prompt-bar):
//   context 9% · 5h 5% · 7d 42%     the usage meter
//   cache warm 53m                  how long the prompt cache stays warm
//   [Master prompt]                 rewrites your draft to be more ambitious

const usage = atom({ plugin: 'prompt-bar', key: 'usage' } as const, { contextPct: null, fiveHour: null, sevenDay: null } as Usage)
const cache = atom({ plugin: 'prompt-bar', key: 'cache' } as const, null as Cache)
const parts = atom({ plugin: 'prompt-bar', key: 'parts' } as const, { master: true, usage: true, cache: true } as Parts)
const master = atom({ plugin: 'prompt-bar', key: 'master' } as const, { isBusy: false, original: null } as Master)
const tick = atom({ plugin: 'prompt-bar', key: 'tick' } as const, 0)

const FIVE_MIN = 5 * 60_000
const ONE_HOUR = 60 * 60_000

const REWRITE_SYSTEM = `You rewrite a user's draft prompt for an AI coding/working agent so it is more ambitious and more likely to produce excellent work.

Keep the user's intent, facts, names and constraints exactly. Never invent requirements, files or facts they didn't give.
Raise the bar:
- State the real goal behind the request (the outcome, not just the task).
- Ask the agent to first understand the context (read the relevant code/files/data) before acting.
- Spell out what "done" looks like and the quality bar (polish, edge cases, tests or checks to run, how to verify).
- Ask for a short plan for anything non-trivial, and to call out assumptions or questions instead of guessing.
- Keep it tight: no fluff, no role-play preamble, no markdown headings unless the draft had them.

Reply with ONLY the rewritten prompt text, nothing before or after it.`

function pctOf(list: readonly { kind: string; percentUsed: number }[], kind: string): number | null {
  const w = list.find(one => one.kind === kind)
  return w ? Math.round(w.percentUsed) : null
}

function shade(pct: number | null): 'red' | 'yellow' | undefined {
  if (pct === null) return undefined
  if (pct >= 90) return 'red'
  if (pct >= 70) return 'yellow'
  return undefined
}

function cacheText(c: Cache, now: number): string {
  if (!c) return 'cache –'
  const leftMs = c.lastAt + c.ttlMs - now
  return leftMs > 0 ? `cache warm ${Math.max(1, Math.ceil(leftMs / 60_000))}m` : 'cache cold'
}

// Mirror the bar into the status line too: some apps show that but not the bar.
async function summary($: EngineInterface): Promise<string> {
  const show = await read($, parts)
  const bits: string[] = []
  if (show.usage) {
    const u = await read($, usage)
    const f = (v: number | null) => (v === null ? '–' : `${v}%`)
    bits.push(`ctx ${f(u.contextPct)}`)
    if (u.fiveHour !== null || u.sevenDay !== null) bits.push(`5h ${f(u.fiveHour)}`, `7d ${f(u.sevenDay)}`)
  }
  if (show.cache) {
    const c = await read($, cache)
    bits.push(cacheText(c, Math.max(await read($, tick), c?.lastAt ?? 0)))
  }
  return bits.join(' · ')
}

async function refreshStatus($: EngineInterface) {
  const text = await summary($)
  $.ui.status(text || undefined)
}

// Rewrites `text` with the Master prompt instructions and puts the result in the prompt box.
async function rewriteDraft($: EngineInterface, text: string): Promise<string> {
  await update($, master, s => ({ ...s, isBusy: true }))
  try {
    const r = await $.model.complete({
      model: 'sonnet',
      system: REWRITE_SYSTEM,
      prompt: `Draft prompt:\n<<<\n${text}\n>>>`,
      maxTokens: 2000,
      effort: 'low',
    })
    if (r.isAnswered && r.text.trim()) {
      const better = r.text.trim()
      const filled = await $.prompt.fill({ text: better, mode: 'replace' })
      if (filled.isFilled) {
        await update($, master, () => ({ isBusy: false, original: text }))
        return 'Prompt rewritten and put in the prompt box.'
      }
      // this app has no prompt box the mod can reach: hand the text over to copy
      await update($, master, s => ({ ...s, isBusy: false }))
      return 'Your rewritten prompt (copy it into the box):\n\n' + better
    }
    await update($, master, s => ({ ...s, isBusy: false }))
    return `Couldn't rewrite the prompt (${r.isAnswered ? 'empty reply' : r.reason}).`
  } catch (err) {
    await update($, master, s => ({ ...s, isBusy: false }))
    return 'Master prompt failed: ' + String(err)
  }
}

export const register: Register = on => {
  // which surfaces asked to draw the bar, and how often (shown by /prompt-bar)
  const asks: Record<string, number> = {}


  // ---------------------------------------------------------------- startup
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'prompt-bar',
      description: 'Toggle prompt-bar parts: /prompt-bar master | usage | cache',
    })
    const u = await $.session.usage()
    await update($, usage, () => ({
      contextPct: u.context.percent ?? null,
      fiveHour: pctOf(u.rateLimits, 'five_hour'),
      sevenDay: pctOf(u.rateLimits, 'seven_day'),
    }))
    { const t0 = await $.clock.now(); await update($, tick, () => t0) }
    await refreshStatus($)
    // redraw every 30 s so the cache countdown stays current
    $.clock.every(30_000, () => {
      void $.clock.now().then(async now => {
        await update($, tick, () => now)
        await refreshStatus($)
      })
    })
    return next(e)
  })

  // ---------------------------------------------------------------- usage meter
  on('session.measure', async ($, e, next) => {
    await update($, usage, () => ({
      contextPct: e.context.percent ?? null,
      fiveHour: pctOf(e.rateLimits, 'five_hour'),
      sevenDay: pctOf(e.rateLimits, 'seven_day'),
    }))
    await refreshStatus($)
    return next(e)
  })

  // ---------------------------------------------------------------- prompt cache
  // Each main-thread request renews the cache. The response says whether it wrote a
  // 1-hour or 5-minute entry; a read-only hit keeps the lifetime the last write had.
  on('turn.step', async function* ($, e, next) {
    const sentAt = await $.clock.now()
    const result = yield* next(e)
    if (e.agentId === undefined && result && result.usage) {
      const u = result.usage
      const prev = await read($, cache)
      let ttlMs: number | null = null
      if ((u.ephemeral_1h_input_tokens ?? 0) > 0) ttlMs = ONE_HOUR
      else if ((u.ephemeral_5m_input_tokens ?? 0) > 0) ttlMs = FIVE_MIN
      else if (u.cache_creation_input_tokens > 0) ttlMs = FIVE_MIN
      else if (u.cache_read_input_tokens > 0) ttlMs = prev?.ttlMs ?? FIVE_MIN
      if (ttlMs !== null) {
        const ttl = ttlMs
        await update($, cache, () => ({ lastAt: sentAt, ttlMs: ttl }))
        await update($, tick, () => sentAt)
        await refreshStatus($)
      }
    }
    return result
  })

  // ---------------------------------------------------------------- toggles
  on('command.run', { command: 'prompt-bar' }, async ($, e) => {
    const raw = e.args.trim()
    const word = raw.split(/\s+/)[0]?.toLowerCase() ?? ''

    // /prompt-bar rewrite <your draft>: Master prompt for apps that don't show the button
    if (word === 'rewrite') {
      const draft = raw.slice(word.length).trim()
      if (!draft) return { text: 'Type your draft after it: /prompt-bar rewrite add a pricing page' }
      return { text: await rewriteDraft($, draft) }
    }

    if (word === 'master' || word === 'usage' || word === 'cache') {
      const key = word as keyof Parts
      const after = await update($, parts, p => ({ ...p, [key]: !p[key] }))
      await refreshStatus($)
      return { text: `${key} is now ${after[key] ? 'on' : 'off'}` }
    }

    const live = await $.session.usage()
    await update($, usage, () => ({
      contextPct: live.context.percent ?? null,
      fiveHour: pctOf(live.rateLimits, 'five_hour'),
      sevenDay: pctOf(live.rateLimits, 'seven_day'),
    }))
    { const t1 = await $.clock.now(); await update($, tick, () => t1) }
    const line = await summary($)
    const now = await read($, parts)
    const state = (k: keyof Parts) => `${k} ${now[k] ? 'on' : 'off'}`
    const surfaces = await $.session.surfaces()
    const drawn = Object.entries(asks).map(([s, n]) => `${s} ${n}x`).join(', ') || 'none yet'
    return {
      text:
        (line ? `${line}\n\n` : '') +
        `${state('master')}, ${state('usage')}, ${state('cache')}. Toggle one with /prompt-bar master|usage|cache\n` +
        `Rewrite a draft: /prompt-bar rewrite <your draft>\n` +
        `Open on: ${surfaces.join(', ') || 'none'} · bar requested by: ${drawn}`,
    }
  })

  // ---------------------------------------------------------------- the bar
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    asks[e.surface] = (asks[e.surface] ?? 0) + 1
    if (e.props.hasSurvey) return next(e)
    const show = await read($, parts)
    if (!show.master && !show.usage && !show.cache) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    const u = await read($, usage)
    const c = await read($, cache)
    const m = await read($, master)
    const now = Math.max(await read($, tick), c?.lastAt ?? 0)

    const pieces: RenderChildren[] = []
    const sep = (key: string) => <Text key={key} dimColor> · </Text>

    if (show.usage) {
      const fmt = (v: number | null) => (v === null ? '–' : `${v}%`)
      pieces.push(<Text key="ctx" color={shade(u.contextPct)} dimColor={shade(u.contextPct) === undefined}>context {fmt(u.contextPct)}</Text>)
      if (u.fiveHour !== null || u.sevenDay !== null) {
        pieces.push(sep('s1'))
        pieces.push(<Text key="5h" color={shade(u.fiveHour)} dimColor={shade(u.fiveHour) === undefined}>5h {fmt(u.fiveHour)}</Text>)
        pieces.push(sep('s2'))
        pieces.push(<Text key="7d" color={shade(u.sevenDay)} dimColor={shade(u.sevenDay) === undefined}>7d {fmt(u.sevenDay)}</Text>)
      }
    }

    if (show.cache) {
      if (pieces.length) pieces.push(sep('s3'))
      if (!c) {
        pieces.push(<Text key="cache" dimColor>cache –</Text>)
      } else {
        const leftMs = c.lastAt + c.ttlMs - now
        if (e.props.isWorking || leftMs > 0) {
          const mins = Math.max(1, Math.ceil(leftMs / 60_000))
          const isLow = !e.props.isWorking && leftMs < 5 * 60_000 && c.ttlMs > FIVE_MIN
          pieces.push(
            <Text key="cache" color={isLow ? 'yellow' : 'green'}>
              cache warm {e.props.isWorking ? '' : `${mins}m`}
            </Text>,
          )
        } else {
          pieces.push(<Text key="cache" color="yellow">cache cold (next prompt re-reads the chat)</Text>)
        }
      }
    }

    if (show.master) {
      if (pieces.length) pieces.push(<Text key="s4">  </Text>)
      pieces.push(
        <Button
          key="master"
          label={m.isBusy ? 'Rewriting…' : 'Master prompt'}
          onPress={async () => {
            const busy = await read($, master)
            if (busy.isBusy) return
            const { text } = await $.prompt.read()
            if (!text.trim()) {
              $.ui.toast('Type a draft first, then press Master prompt.')
              return
            }
            $.ui.toast(await rewriteDraft($, text))
          }}
        />,
      )
      if (m.original !== null && !m.isBusy) {
        pieces.push(<Text key="s5"> </Text>)
        pieces.push(
          <Button
            key="undo"
            label="Undo"
            onPress={async () => {
              const s = await read($, master)
              if (s.original === null) return
              await $.prompt.fill({ text: s.original, mode: 'replace' })
              await update($, master, () => ({ isBusy: false, original: null }))
            }}
          />,
        )
      }
    }

    return <Box>{pieces}</Box>
  })

  // after a prompt is sent, forget the undo copy
  on('prompt.submit', async ($, e, next) => {
    await update($, master, s => (s.original === null ? s : { ...s, original: null }))
    return next(e)
  })
}
