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

declare module 'claude-code' {
  interface PluginState {
    folio: {
      cards: StateFamily<Card | null>
      showCode: boolean
      showLogs: boolean
    }
  }
}
