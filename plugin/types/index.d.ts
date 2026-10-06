/** One edited file's plain-language summary, keyed by the call's tool_use_id. */
export type Card = {
  status: 'pending' | 'done' | 'failed'
  file: string
  added: number
  removed: number
  purpose?: string
  changed?: string
  means?: string
}

/** What happened since the person last sent a prompt, for the "since you left" marker (S3). */
export type Away = {
  leftAt: number
  finishedAt?: number
  replies: number
  files: string[]
  lastReply: string
  /** True once the person has been gone long enough for the marker to show. */
  isShown: boolean
}

declare module 'claude-code' {
  interface PluginState {
    folio: {
      cards: StateFamily<Card | null>
      showCode: boolean
      showLogs: boolean
      away: Away | null
    }
  }
}
