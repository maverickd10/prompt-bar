export type Usage = {
  contextPct: number | null
  fiveHour: number | null
  sevenDay: number | null
}

/** When the main thread's last request went out, and how long its cache lives. */
export type Cache = { lastAt: number; ttlMs: number } | null

/** Which parts of the bar are switched on (/prompt-bar toggles them). */
export type Parts = { master: boolean; usage: boolean; cache: boolean }

/** The Master prompt button's state: working, and the draft to undo back to. */
export type Master = { isBusy: boolean; original: string | null }

declare module 'claude-code' {
  interface PluginState {
    'prompt-bar': {
      usage: Usage
      cache: Cache
      parts: Parts
      master: Master
      tick: number
    }
  }
}
