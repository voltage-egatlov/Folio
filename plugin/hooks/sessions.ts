// Pure helpers for the session chrome: background jobs (S4), the sidebar card
// (S1), and Claude's choice prompts (I6). No `$`, so tests can call them directly.

import { baseName, clip } from './prose'

export type Job = {
  id: string
  label: string
  kind: 'shell' | 'agent'
  status: 'running' | 'completed' | 'failed' | 'killed'
  startedAt: number
  endedAt?: number
}

/** A task notification's id and how the task ended, read from its text. */
export function parseTaskNotification(text: string): { id: string; status: Job['status'] } | undefined {
  const id = /<task-id>\s*([^<\s]+)\s*<\/task-id>/.exec(text)?.[1]
  if (!id) return undefined
  return { id, status: jobStatus(/<status>\s*([^<]+?)\s*<\/status>/.exec(text)?.[1]) }
}

/** A notification's status word as a job status; anything unknown counts as completed. */
export function jobStatus(word: string | undefined): Job['status'] {
  const w = (word ?? '').toLowerCase()
  if (w.startsWith('fail') || w === 'error') return 'failed'
  if (w.startsWith('kill') || w.startsWith('stop') || w === 'cancelled') return 'killed'
  return 'completed'
}

/** "1m 4s" style duration. */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
}

/** The sidebar pill for background jobs: "2 running · 1 failed", or undefined when there are none. */
export function jobsPill(jobs: readonly Job[]): string | undefined {
  const running = jobs.filter(job => job.status === 'running').length
  const failed = jobs.filter(job => job.status === 'failed').length
  const parts = [running && `${running} running`, failed && `${failed} failed`].filter(Boolean)
  return parts.length ? `Background: ${parts.join(' · ')}` : undefined
}

/** The status word from a session-state file's `Status:` line (`🟢 on track`), if any. */
export function stateStatus(stateFile: string): string | undefined {
  return /^Status:\s*(.+)$/m.exec(stateFile)?.[1]?.trim()
}

/** The workspace description cmux shows under its name: "Folio · main · ✅ done". */
export function cardLine(root: string, branch: string | undefined, status: string | undefined): string {
  return [baseName(root), branch, status].filter(Boolean).join(' · ')
}

/** Markdown marks the choice dialog would draw raw, taken out. */
export function plainText(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|\W)\*([^*\s][^*]*)\*/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[ \t]+/g, ' ')
    .trim()
}

type Option = { label: string; description?: string; preview?: string }
type Question = { question: string; header?: string; options?: Option[]; multiSelect?: boolean }

/** Claude's choice questions with their wording cleaned; previews are left as written. */
export function cleanQuestions(questions: readonly unknown[]): unknown[] {
  return questions.map(raw => {
    const q = raw as Question
    if (typeof q?.question !== 'string') return raw
    return {
      ...q,
      question: plainText(q.question),
      options: q.options?.map(option => ({
        ...option,
        label: plainText(option.label),
        ...(option.description === undefined ? {} : { description: plainText(option.description) }),
      })),
    }
  })
}

/** The choice questions as Markdown for the reader: each question, then its options and what each means. */
export function questionsMarkdown(questions: readonly unknown[]): string {
  return questions
    .map(raw => {
      const q = raw as Question
      const options = (q.options ?? []).map(o => `- **${o.label}**${o.description ? ` — ${o.description}` : ''}`).join('\n')
      const pick = q.multiSelect ? '\n\n*Pick any that apply.*' : ''
      return `### ${clip(q.header ?? 'Question', 40)}\n\n${q.question}\n\n${options}${pick}`
    })
    .join('\n\n')
}
