// The reader page: Claude's last reply, typeset in a serif face, plus a tray of
// Claude's task list. Pure text helpers, no `$`, so tests can call them directly.

import type { Away } from '../types'
import { duration } from './sessions'
import type { Job } from './sessions'

export type Task = { id: string; subject: string; status: 'pending' | 'in_progress' | 'completed'; activeForm?: string }

const EM_SPACES = /^ +/

function escape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Bold, italics, inline code and links inside one line of escaped text. */
function inline(text: string): string {
  const codes: string[] = []
  const held = escape(text).replace(/`([^`]+)`/g, (_, code: string) => {
    codes.push(`<code>${code}</code>`)
    return `\u0000${codes.length - 1}\u0000`
  })
  return held
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\u0000(\d+)\u0000/g, (_, i: string) => codes[Number(i)] ?? '')
}

/**
 * Turns a reply's Markdown into HTML: paragraphs, headings, lists, quotes,
 * code blocks and tables (kept as preformatted text). Leading em spaces are
 * dropped, since the page indents paragraphs itself.
 */
export function markdownToHtml(markdown: string): string {
  const out: string[] = []
  const lines = markdown.replace(/\r/g, '').split('\n')
  let paragraph: string[] = []
  let list: { tag: 'ul' | 'ol'; items: string[] } | undefined

  const flush = () => {
    if (paragraph.length) out.push(`<p>${inline(paragraph.join(' '))}</p>`)
    paragraph = []
    if (list) out.push(`<${list.tag}>${list.items.map(item => `<li>${inline(item)}</li>`).join('')}</${list.tag}>`)
    list = undefined
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = (lines[i] ?? '').replace(EM_SPACES, '')

    if (/^\s*(```|~~~)/.test(line)) {
      flush()
      const block: string[] = []
      for (i += 1; i < lines.length && !/^\s*(```|~~~)/.test(lines[i] ?? ''); i += 1) block.push(lines[i] ?? '')
      out.push(`<pre>${escape(block.join('\n'))}</pre>`)
      continue
    }
    if (line.trim() === '') {
      flush()
      continue
    }
    if (line.startsWith('|')) {
      flush()
      const rows: string[] = []
      for (; i < lines.length && (lines[i] ?? '').startsWith('|'); i += 1) rows.push(lines[i] ?? '')
      i -= 1
      out.push(`<pre>${escape(rows.join('\n'))}</pre>`)
      continue
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      flush()
      out.push(`<h3>${inline(heading[2] ?? '')}</h3>`)
      continue
    }
    const quote = /^>\s?(.*)$/.exec(line)
    if (quote) {
      flush()
      out.push(`<blockquote>${inline(quote[1] ?? '')}</blockquote>`)
      continue
    }
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line)
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line)
    const item = bullet ?? numbered
    if (item) {
      const tag = bullet ? 'ul' : 'ol'
      if (paragraph.length || (list && list.tag !== tag)) flush()
      list ??= { tag, items: [] }
      list.items.push(item[1] ?? '')
      continue
    }
    if (list && /^\s+\S/.test(lines[i] ?? '')) {
      // A wrapped list item continues the one above it.
      list.items[list.items.length - 1] += ` ${line.trim()}`
      continue
    }
    if (list) flush()
    paragraph.push(line.trim())
  }
  flush()
  return out.join('\n')
}

/** How far through its task list Claude is, and what it is on now. */
export function taskProgress(tasks: readonly Task[]): { done: number; total: number; label: string } | undefined {
  if (tasks.length === 0) return undefined
  const done = tasks.filter(task => task.status === 'completed').length
  const current = tasks.find(task => task.status === 'in_progress')
  const label = current ? (current.activeForm ?? current.subject) : `${done} of ${tasks.length} done`
  return { done, total: tasks.length, label }
}

/**
 * The "since you left" marker: when the person left, when Claude finished,
 * what it touched, and the opening of its last reply. Plain lines, no markup.
 */
export function sinceYouLeft(away: Away, tasks: readonly Task[], time: (ms: number) => string): string[] {
  const lines = [
    away.finishedAt
      ? `You left at ${time(away.leftAt)}. Claude finished at ${time(away.finishedAt)} after ${away.replies} ${away.replies === 1 ? 'reply' : 'replies'}.`
      : `You left at ${time(away.leftAt)}. Claude is still working.`,
  ]
  if (away.files.length) {
    const shown = away.files.slice(0, 3).join(', ')
    const more = away.files.length > 3 ? ` and ${away.files.length - 3} more` : ''
    lines.push(`Edited ${shown}${more}.`)
  }
  const progress = taskProgress(tasks)
  if (progress) lines.push(`Tasks: ${progress.done} of ${progress.total} done.`)
  const opening = away.lastReply.replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim()
  if (opening) {
    const sentence = /^(.+?[.!?])(\s|$)/.exec(opening)?.[1] ?? opening
    lines.push(`Last reply: ${sentence.length > 140 ? sentence.slice(0, 139) + '…' : sentence}`)
  }
  return lines
}

const MARKS = { completed: '✓', in_progress: '▸', pending: '○' } as const
const JOB_MARKS = { running: '◌', completed: '✓', failed: '✗', killed: '–' } as const

/**
 * The whole reader page: the task tray, the brief from the last compaction
 * (open while new, folded after), then the last reply, typeset.
 */
export function readerPage(input: {
  reply: string
  tasks: readonly Task[]
  stamp: string
  brief?: { text: string; isNew: boolean }
  away?: string[]
  jobs?: readonly Job[]
  now?: number
  /** Claude's open choice questions, as Markdown. */
  asking?: string
}): string {
  const jobs = input.jobs?.length
    ? `<section class="tray jobs"><div class="label">Background · ${input.jobs.filter(job => job.status === 'running').length} running</div><ul>${input.jobs
        .map(job => {
          const took = duration((job.endedAt ?? input.now ?? job.startedAt) - job.startedAt)
          return `<li class="${job.status}"><span>${JOB_MARKS[job.status]}</span>${escape(job.label)} <small>${job.kind === 'agent' ? 'agent · ' : ''}${job.status === 'running' ? `${took} so far` : `${job.status} · ${took}`}</small></li>`
        })
        .join('')}</ul></section>`
    : ''
  const asking = input.asking?.trim()
    ? `<section class="asking"><div class="label">Claude is asking · answer in the terminal</div>${markdownToHtml(input.asking)}</section>`
    : ''
  const away = input.away?.length
    ? `<section class="away"><div class="label">Since you left</div>${input.away.map(line => `<p>${escape(line)}</p>`).join('')}</section>`
    : ''
  const tray = input.tasks.length
    ? `<section class="tray"><div class="label">Tasks · ${taskProgress(input.tasks)?.done ?? 0} of ${input.tasks.length} done</div><ul>${input.tasks
        .map(task => `<li class="${task.status}"><span>${MARKS[task.status]}</span>${escape(task.subject)}</li>`)
        .join('')}</ul></section>`
    : ''
  const brief = input.brief?.text.trim()
    ? `<details class="brief"${input.brief.isNew ? ' open' : ''}><summary>Where we are · from the last compaction</summary>${markdownToHtml(input.brief.text)}</details>`
    : ''
  const body = input.reply.trim() ? markdownToHtml(input.reply) : '<p class="empty">Claude’s next reply will appear here.</p>'

  return `<!doctype html>
<html><head><meta charset="utf-8"><title>Folio reader</title>
<style>
:root { color-scheme: dark; --bg: #1e1e2e; --ink: #e6e1d6; --dim: #9399b2; --rule: #313244; --accent: #f5c2e7; }
body { background: var(--bg); color: var(--ink); margin: 0; font: 19px/1.6 "Times New Roman", Times, serif; }
main { max-width: 34em; margin: 40px auto 80px; padding: 0 28px; }
.stamp, .label { color: var(--dim); font-size: 13px; letter-spacing: .06em; text-transform: uppercase; }
.stamp { margin-bottom: 28px; }
p { margin: 0 0 .5em; text-indent: 1.6em; }
p.empty { color: var(--dim); text-indent: 0; font-style: italic; }
h3 { font-size: 1.05em; font-style: italic; font-weight: normal; margin: 1.4em 0 .4em; }
ul, ol { margin: .2em 0 .8em; padding-left: 1.6em; }
li { margin: .15em 0; }
blockquote { margin: .6em 0; padding-left: 1em; border-left: 2px solid var(--rule); color: var(--dim); }
code, pre { font: 15px/1.5 "IBM Plex Mono", Menlo, monospace; }
code { background: #313244; padding: 0 .25em; border-radius: 3px; }
pre { background: #181825; padding: 12px 14px; border-radius: 6px; overflow-x: auto; }
a { color: var(--accent); }
.tray { border: 1px solid var(--rule); border-radius: 8px; padding: 12px 16px; margin-bottom: 32px; }
.tray ul { list-style: none; padding: 0; margin: 8px 0 0; font-size: 17px; }
.tray li span { display: inline-block; width: 1.4em; color: var(--dim); }
.tray li.completed { color: var(--dim); text-decoration: line-through; }
.tray li.in_progress { color: var(--accent); }
.away { border: 1px solid var(--accent); border-radius: 8px; padding: 12px 16px; margin-bottom: 32px; }
.away p { text-indent: 0; margin: .3em 0 0; }
.copy { font: 13px/1 -apple-system, sans-serif; color: var(--dim); background: none; border: 1px solid var(--rule); border-radius: 4px; padding: 3px 8px; cursor: pointer; }
.copy:hover { color: var(--ink); }
pre { position: relative; }
pre .copy { position: absolute; top: 8px; right: 8px; }
.reply-copy { margin-top: 12px; }
.tray small { color: var(--dim); font-size: 14px; }
.jobs li.failed { color: #f38ba8; text-decoration: none; }
.jobs li.completed { text-decoration: none; }
.asking { border: 1px solid #f9e2af; border-radius: 8px; padding: 12px 16px; margin-bottom: 32px; }
.asking .label { color: #f9e2af; }
.brief { border-left: 2px solid var(--accent); padding: 4px 0 4px 18px; margin-bottom: 32px; }
.brief summary { color: var(--dim); font-size: 13px; letter-spacing: .06em; text-transform: uppercase; cursor: pointer; margin-bottom: 10px; }
</style></head>
<body><main>
<div class="stamp">${escape(input.stamp)}</div>
${asking}
${away}
${tray}
${jobs}
${brief}
<article id="reply">
${body}
</article>
${input.reply.trim() ? '<button class="copy reply-copy" data-copy="reply">Copy reply</button>' : ''}
</main>
<script>
// One-click copy: the whole reply, or one code block.
function copyText(text, button) {
  const done = () => { button.textContent = 'Copied'; setTimeout(() => (button.textContent = button.dataset.label), 1200) }
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).then(done, () => fallback(text, done))
  fallback(text, done)
}
function fallback(text, done) {
  const area = document.createElement('textarea')
  area.value = text
  document.body.appendChild(area)
  area.select()
  document.execCommand('copy')
  area.remove()
  done()
}
document.querySelectorAll('#reply pre').forEach(pre => {
  const button = document.createElement('button')
  button.className = 'copy'
  button.textContent = 'Copy'
  pre.appendChild(button)
})
document.querySelectorAll('.copy').forEach(button => {
  button.dataset.label = button.textContent
  button.addEventListener('click', () => {
    const pre = button.closest('pre')
    const text = pre ? pre.firstChild.textContent : document.getElementById('reply').innerText
    copyText(text, button)
  })
})
</script>
</body></html>
`
}

/** Kept records older than this are dropped. */
export const AWAY_KEEP_MS = 14 * 24 * 60 * 60_000

function replyKey(text: string): string {
  return text.replace(/[ \s]+/g, ' ').trim().slice(0, 200)
}

/**
 * After a restart, picks the saved record that belongs to this conversation:
 * the newest one whose last reply is the conversation's last reply.
 */
export function pickAway(saved: readonly Away[], lastReply: string, now: number): Away | undefined {
  const want = replyKey(lastReply)
  if (!want) return undefined
  return saved
    .filter(log => log.finishedAt !== undefined && now - log.leftAt < AWAY_KEEP_MS && replyKey(log.lastReply) === want)
    .sort((a, b) => b.leftAt - a.leftAt)[0]
}
