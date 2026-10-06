import { atom, memberOf, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Away, Card } from '../types'
import {
  MEASURE,
  baseName,
  charCount,
  clip,
  codeBlocks,
  countChanges,
  foldHookErrors,
  foldPaste,
  indentParagraphs,
  parseSummary,
} from './prose'
import { AWAY_KEEP_MS, pickAway, readerPage, sinceYouLeft, taskProgress } from './reader'
import {
  cardLine,
  cleanQuestions,
  jobStatus,
  jobsPill,
  parseTaskNotification,
  questionsMarkdown,
  stateStatus,
} from './sessions'
import type { Job } from './sessions'
import type { Task } from './reader'

// Folio: the Folio requirements Claude Code's own plugin API can meet.
// R2/R3 capped, indented replies · R9 change cards · R6 folded logs ·
// S1/S2 live status (cmux sidebar too) · I5 duplicate-send guard ·
// R1 serif reader pane and S4 task tray (cmux browser split) · S2 progress bar ·
// R7 compaction summaries rewritten as a short brief in the reader ·
// R8 hook-error dumps folded to one line each · S3 "since you left" marker ·
// I2 long pastes folded · I3 one-click copy of a reply or its code ·
// S4 background jobs · S1 sidebar card · S5 "needs you" badge · I6 cleaner choice prompts.

const cards = atom({ plugin: 'folio', key: 'cards' } as const, null)
const showCode = atom({ plugin: 'folio', key: 'showCode' } as const, false)
const showLogs = atom({ plugin: 'folio', key: 'showLogs' } as const, false)
const away = atom({ plugin: 'folio', key: 'away' } as const, null)

const EDIT_TOOLS = ['Edit', 'Write']
const LOG_FOLD_AT = 8
const DUPLICATE_WINDOW_MS = 15_000
// Gone this long after sending a prompt counts as having left.
const AWAY_MS = 10 * 60_000
// Reply blocks this long, or with code, get copy buttons.
const COPY_FROM_CHARS = 300
// A permission question still open after this long is waiting on the person, not auto mode.
const NEEDS_YOU_AFTER_MS = 3000
// Finished background jobs stay in the tray this long.
const JOB_KEEP_MS = 30 * 60_000

// Status pill colors (Catppuccin): working, waiting, needs you, stopped on an error.
const TONES = {
  working: ['--color', '#a6e3a1', '--icon', 'sparkle'],
  waiting: ['--color', '#89b4fa'],
  needs: ['--color', '#f9e2af', '--icon', 'bell', '--priority', '100'],
  error: ['--color', '#f38ba8'],
} as const
type Tone = keyof typeof TONES

const SUMMARY_SYSTEM = `You describe one code edit for a product owner who never reads code.
Reply with exactly three lines, plain everyday words, no code, no markdown:
For: what this file is for (max 12 words)
Changed: what was added, removed or changed — name each function, type, setting or endpoint, its inputs, what it returns or does, and side effects like database writes, network calls or UI changes (max 40 words)
Means: how the app now behaves differently for its users, what else could break, and anything the owner must do (migration, env var, redeploy, manual test); say "nothing to do" if so (max 35 words)`

const BRIEF_SYSTEM = `You rewrite a coding session's compaction summary as a short brief for its owner, who never reads code.
Plain everyday words, short sentences, no code, no file paths beyond a bare file name, no headings.
Write at most 180 words as four short paragraphs, each starting with its label in bold:
**Where things stand.** what the project is and what the session was doing
**Done.** what was finished
**Next.** the one or two steps that come next
**Needs you.** decisions or actions waiting on the owner; "Nothing right now." if none`

// Module variables reset on reload; none of them is drawn from.
let cmuxCli: string | undefined
let cmuxWorkspace: string | undefined
let lastStatus = ''
let hookErrors: string[] = []
let turnStartedAt = 0
let lastPrompt = { text: '', at: 0 }
let readerPath: string | undefined
let readerSurface: string | undefined
let lastReply = ''
let tasks: Task[] = []
let lastProgress = ''
let brief = ''
let briefIsNew = false
// Where this session's "since you left" record is saved: `away:<cwd>:<session id>`.
let awayKey: string | undefined
let jobs: Job[] = []
let asking = ''
let sessionCwd = ''
let lastCard = ''
let isNeedingYou = false
let checkToken = 0

/** Runs one cmux command for this workspace; resolves its output, or undefined outside cmux or on failure. */
async function runCmux($: EngineInterface, args: string[]): Promise<string | undefined> {
  if (!cmuxCli || !cmuxWorkspace) return undefined
  const ran = await $.process.run([cmuxCli, ...args], { timeoutMs: 3000 }).catch(() => undefined)
  return ran && ran.exitCode === 0 ? ran.stdout : undefined
}

/** Shows what Claude is doing in the status line and, inside cmux, the sidebar. */
function setStatus($: EngineInterface, text: string | undefined, tone: Tone = 'working') {
  // While a question waits on the person, only clearing it changes the pill.
  if (isNeedingYou && tone !== 'needs') return
  $.ui.status(text)
  const label = text ?? 'Idle'
  if (`${tone}:${label}` === lastStatus) return
  lastStatus = `${tone}:${label}`
  void runCmux($, ['set-status', 'folio', label, ...TONES[tone], '--workspace', cmuxWorkspace ?? ''])
}

/** Flags the session as waiting on the person: a yellow pill and a cmux badge, no desktop banner. */
function needsYou($: EngineInterface, what: string) {
  isNeedingYou = true
  setStatus($, `Needs you: ${clip(what, 60)}`, 'needs')
  void runCmux($, ['notify', '--title', 'Claude needs you', '--body', what, '--desktop', 'false', '--workspace', cmuxWorkspace ?? ''])
}

function clearNeedsYou($: EngineInterface) {
  checkToken += 1
  if (!isNeedingYou) return
  isNeedingYou = false
  void runCmux($, ['clear-notifications', '--workspace', cmuxWorkspace ?? ''])
  setStatus($, 'Working…')
}

/** The workspace's description line in the cmux sidebar: project · branch · session-state status. */
async function syncCard($: EngineInterface) {
  if (!cmuxCli || !sessionCwd) return
  const git = await $.process
    .run(['git', 'rev-parse', '--show-toplevel', '--abbrev-ref', 'HEAD'], { cwd: sessionCwd, timeoutMs: 3000 })
    .catch(() => undefined)
  const [root, branch] = git?.exitCode === 0 ? git.stdout.trim().split('\n') : [sessionCwd, undefined]
  const state = await $.fs.read(`${root ?? sessionCwd}/.claude/session-state.md`).catch(() => '')
  const line = cardLine(root ?? sessionCwd, branch, stateStatus(state))
  if (line === lastCard) return
  lastCard = line
  await runCmux($, ['workspace-action', '--action', 'set-description', '--description', line, '--workspace', cmuxWorkspace ?? ''])
}

/** Background jobs changed: the sidebar pill and the reader follow. */
function syncJobs($: EngineInterface) {
  const pill = jobsPill(jobs)
  const failed = jobs.some(job => job.status === 'failed')
  void runCmux(
    $,
    pill
      ? ['set-status', 'folio-jobs', pill, '--icon', 'hammer', '--color', failed ? '#f38ba8' : '#fab387', '--workspace', cmuxWorkspace ?? '']
      : ['clear-status', 'folio-jobs', '--workspace', cmuxWorkspace ?? ''],
  )
  scheduleReader($)
}

async function startJob($: EngineInterface, job: Omit<Job, 'status' | 'startedAt'>) {
  jobs = [...jobs.filter(j => j.id !== job.id), { ...job, status: 'running', startedAt: await $.clock.now() }]
  syncJobs($)
}

async function finishJob($: EngineInterface, id: string, status: Job['status']) {
  if (!jobs.some(job => job.id === id && job.status === 'running')) return
  const now = await $.clock.now()
  jobs = jobs.map(job => (job.id === id ? { ...job, status, endedAt: now } : job))
  syncJobs($)
}

/** Rewrites the reader page and, when its pane is open, reloads it. */
function clockTime(ms: number): string {
  return new Date(ms).toLocaleString('en-US', { hour: 'numeric', minute: '2-digit' })
}

/** The "since you left" lines, once the person has been gone long enough. */
async function awayLines($: EngineInterface): Promise<string[] | undefined> {
  const log = await read($, away)
  return log?.isShown ? sinceYouLeft(log, tasks, clockTime) : undefined
}

/** Changes the "since you left" record and saves it, so it outlives a restart. */
async function changeAway($: EngineInterface, fn: (log: Away | null) => Away | null) {
  await update($, away, fn)
  if (!awayKey) return
  const log = await read($, away)
  await (log ? $.store.set(awayKey, log) : $.store.delete(awayKey)).catch(() => undefined)
}

/**
 * After a restart or --resume, takes back the record whose last reply matches
 * this conversation's, and drops records past their keep time.
 */
async function restoreAway($: EngineInterface, cwd: string) {
  if (!awayKey || (await read($, away))) return
  const now = await $.clock.now()
  const prefix = `away:${cwd}:`
  const saved: { key: string; log: Away }[] = []
  for (const key of await $.store.keys()) {
    if (!key.startsWith('away:')) continue
    const log = (await $.store.get(key)) as Away | undefined
    if (!log || now - log.leftAt >= AWAY_KEEP_MS) await $.store.delete(key)
    else if (key.startsWith(prefix)) saved.push({ key, log })
  }
  const messages = await $.session.messages()
  const reply = messages.findLast(message => message.role === 'assistant' && message.text.trim() !== '')
  const log = pickAway(
    saved.map(entry => entry.log),
    reply?.text ?? '',
    now,
  )
  if (!log) return
  for (const entry of saved) if (entry.log === log && entry.key !== awayKey) await $.store.delete(entry.key)
  const isShown = now - log.leftAt >= AWAY_MS
  await changeAway($, () => ({ ...log, isShown }))
  if (!isShown) $.clock.after(AWAY_MS - (now - log.leftAt), () => void markAway($, log.leftAt).catch(() => undefined))
  scheduleReader($)
}

/** Shows the marker if the person still hasn't sent anything since `leftAt`. */
async function markAway($: EngineInterface, leftAt: number) {
  const log = await read($, away)
  if (!log || log.leftAt !== leftAt) return
  await changeAway($, () => ({ ...log, isShown: true }))
  scheduleReader($)
}

/** Puts text on the clipboard and says so. */
async function copy($: EngineInterface, text: string, surface?: string) {
  const copied = await $.ui.copy({ text, surface: surface as never })
  $.ui.toast(copied.isCopied ? 'Copied' : `Couldn't copy (${copied.reason})`)
}

async function refreshReader($: EngineInterface) {
  if (!readerPath) return
  const stamp = new Date(await $.clock.now()).toLocaleString('en-US', {
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
  })
  const page = readerPage({
    reply: lastReply,
    tasks,
    stamp,
    brief: { text: brief, isNew: briefIsNew },
    away: await awayLines($),
    jobs,
    now: await $.clock.now(),
    asking,
  })
  await $.fs.write(readerPath, page).catch(() => undefined)
  if (!readerSurface) return
  const reloaded = await runCmux($, ['browser', '--surface', readerSurface, 'reload'])
  // The pane was closed by hand: stop reloading it.
  if (reloaded === undefined) readerSurface = undefined
}

/** Refreshes the reader on a timer, so no tool call or reply waits on it. */
function scheduleReader($: EngineInterface) {
  $.clock.after(1, () => void refreshReader($).catch(() => undefined))
}

/** Mirrors Claude's task list into the cmux sidebar's progress bar. */
function syncProgress($: EngineInterface) {
  const progress = taskProgress(tasks)
  const isRunning = progress !== undefined && progress.done < progress.total
  const key = isRunning ? `${progress.done}/${progress.total}/${progress.label}` : ''
  if (key === lastProgress) return
  lastProgress = key
  const where = ['--workspace', cmuxWorkspace ?? '']
  void runCmux(
    $,
    isRunning
      ? ['set-progress', (progress.done / progress.total).toFixed(2), '--label', clip(progress.label, 40), ...where]
      : ['clear-progress', ...where],
  )
}

/** Records a change to Claude's task list, then updates the tray and the bar. */
async function changeTasks($: EngineInterface, change: (current: Task[]) => Task[]) {
  tasks = change(tasks)
  syncProgress($)
  scheduleReader($)
}

/**
 * After a reload the module forgets everything: picks the reader pane back up
 * if it is still open, and the last reply back out of the conversation.
 */
async function restoreReader($: EngineInterface) {
  const tree = await runCmux($, ['tree', '--workspace', cmuxWorkspace ?? ''])
  readerSurface = /surface (surface:\d+) \[browser\] "Folio reader"/.exec(tree ?? '')?.[1]
  brief = await $.fs.read(briefPathFor(readerPath ?? '')).catch(() => '')
  const messages = await $.session.messages()
  const reply = messages.findLast(message => message.role === 'assistant' && message.text.trim() !== '')
  if (!reply) return
  lastReply = reply.text
  await refreshReader($)
}

/** Where the brief is kept, beside the reader page, so it outlives a reload. */
function briefPathFor(pagePath: string): string {
  return pagePath.replace(/\.html$/, '-brief.md')
}

/** Rewrites a compaction summary as a short brief, shows it in the reader, and opens the reader on a manual /compact. */
async function writeBrief($: EngineInterface, summary: string, isManual: boolean) {
  const answer = await $.model.complete({
    model: 'haiku',
    system: BRIEF_SYSTEM,
    prompt: clip(summary, 30_000),
    maxTokens: 700,
    effort: 'low',
    timeoutMs: 60_000,
  })
  if (!answer.isAnswered || !answer.text.trim()) return
  brief = answer.text.trim()
  briefIsNew = true
  if (readerPath) await $.fs.write(briefPathFor(readerPath), brief).catch(() => undefined)
  if (isManual && !readerSurface) await toggleReader($)
  else await refreshReader($)
}

/** Opens the reader as a split beside the terminal, or closes it if open. */
async function toggleReader($: EngineInterface): Promise<string> {
  if (!cmuxCli || !cmuxWorkspace || !readerPath) return 'The reader needs cmux: open this session in cmux first.'
  if (readerSurface) {
    await runCmux($, ['close-surface', '--surface', readerSurface, '--workspace', cmuxWorkspace])
    readerSurface = undefined
    return 'Reader closed.'
  }
  await refreshReader($)
  const opened = await runCmux($, [
    'new-pane', '--type', 'browser', '--direction', 'right',
    '--workspace', cmuxWorkspace, '--url', `file://${readerPath}`, '--focus', 'false',
  ])
  readerSurface = /surface:\d+/.exec(opened ?? '')?.[0]
  return readerSurface ? 'Reader open on the right. "/folio reader" closes it.' : 'cmux could not open the reader.'
}

/** Asks a small model for the three-line card of one edit and stores it. */
async function summarize($: EngineInterface, id: string, file: string, change: string) {
  const cell = memberOf(cards, { requestId: id })
  const answer = await $.model.complete({
    model: 'haiku',
    system: SUMMARY_SYSTEM,
    prompt: `File: ${file}\n\n${clip(change, 8000)}`,
    maxTokens: 400,
    effort: 'low',
    timeoutMs: 30_000,
  })
  const fields = answer.isAnswered ? parseSummary(answer.text) : {}
  const isUsable = fields.changed !== undefined
  const status: Card['status'] = isUsable ? 'done' : 'failed'
  await update($, cell, card => (card ? { ...card, ...fields, status } : card))
}

/** Stores a pending card for one edit, then summarizes it outside the dispatch. */
async function startCard($: EngineInterface, id: string, file: string, result: unknown, change: string) {
  const patch = (result as { structuredPatch?: { lines: string[] }[] } | undefined)?.structuredPatch ?? []
  const card: Card = { status: 'pending', file, ...countChanges(patch) }
  await update($, memberOf(cards, { requestId: id }), () => card)
  const name = baseName(file)
  await changeAway($, log => (log && !log.files.includes(name) ? { ...log, files: [...log.files, name] } : log))
  // A timer, so the edit isn't held up waiting on the summary.
  $.clock.after(1, () => void summarize($, id, file, change).catch(() => undefined))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    cmuxCli = await $.env.get('CMUX_BUNDLED_CLI_PATH')
    cmuxWorkspace = await $.env.get('CMUX_WORKSPACE_ID')
    const home = await $.env.get('HOME')
    readerPath = home && cmuxWorkspace ? `${home}/.claude/folio/reader-${cmuxWorkspace}.html` : undefined
    if (readerPath) $.clock.after(1, () => void restoreReader($).catch(() => undefined))
    awayKey = `away:${e.cwd}:${await $.session.id()}`
    sessionCwd = e.cwd
    $.clock.after(1, () => void syncCard($).catch(() => undefined))
    $.clock.after(1, () => void restoreAway($, e.cwd).catch(() => undefined))
    await $.command.register({
      name: 'folio',
      description: 'Folio: "/folio reader" opens the serif reader, "/folio brief" shows the last compaction brief; "/folio code" or "/folio logs" shows raw diffs or full logs',
    })

    return next(e)
  })

  on('command.run', { command: 'folio' }, async ($, e) => {
    const what = e.args.trim()
    if (what === 'code') {
      await update($, showCode, isOn => !isOn)
      return { text: (await read($, showCode)) ? 'Showing code diffs.' : 'Showing change cards.' }
    }
    if (what === 'logs') {
      await update($, showLogs, isOn => !isOn)
      return { text: (await read($, showLogs)) ? 'Showing full logs.' : 'Folding long logs.' }
    }
    if (what === 'reader') return { text: await toggleReader($) }
    if (what === 'brief') return { text: brief || 'No brief yet: one is written after the next /compact.' }
    if (what === 'hooks') return { text: hookErrors.length ? hookErrors.join('\n\n') : 'No hook errors folded this session.' }
    return {
      text: 'Use "/folio reader" for the serif reader, "/folio brief" for the last compaction brief, "/folio hooks" for the last hook errors in full, "/folio code" for code diffs, or "/folio logs" for full logs.',
    }
  })

  // ---- I5: duplicate-send guard ------------------------------------------
  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind === 'task-notification') {
      const ended = parseTaskNotification(e.text)
      if (ended) await finishJob($, ended.id, ended.status)
    }
    if (e.origin.kind === 'composer') {
      const now = await $.clock.now()
      const isRepeat = e.text.trim() !== '' && e.text === lastPrompt.text && now - lastPrompt.at < DUPLICATE_WINDOW_MS
      // A repeat is dropped once; sending it again goes through.
      lastPrompt = isRepeat ? { text: '', at: 0 } : { text: e.text, at: now }
      if (isRepeat) return { drop: 'Folio: that was the same message twice in a row, so it was skipped. Send it again to force it.' }
      turnStartedAt = now
      briefIsNew = false
      const left: Away = { leftAt: now, replies: 0, files: [], lastReply: '', isShown: false }
      await changeAway($, () => left)
      $.clock.after(AWAY_MS, () => void markAway($, now).catch(() => undefined))
      setStatus($, 'Working…')
      // A finished task list is cleared when the next piece of work starts.
      if (tasks.length && tasks.every(task => task.status === 'completed')) await changeTasks($, () => [])
      const before = jobs.length
      jobs = jobs.filter(job => job.status === 'running' || now - (job.endedAt ?? now) < JOB_KEEP_MS)
      if (jobs.length !== before) syncJobs($)
    }

    return next(e)
  })

  // ---- S1/S2: live "currently doing" status --------------------------------
  on('tool.call', async ($, e, next) => {
    const input = e as unknown as Record<string, unknown>
    const file = typeof input.file_path === 'string' ? baseName(input.file_path) : ''
    const doing =
      e.tool === 'Edit' || e.tool === 'Write'
        ? `Editing ${file}`
        : e.tool === 'Read'
          ? `Reading ${file}`
          : e.tool === 'Bash'
            ? clip(String(input.description ?? input.command ?? 'Running a command'), 48)
            : e.tool === 'Agent'
              ? 'Running a helper agent'
              : clip(String(e.tool).replace(/^mcp__[^_]+__/, ''), 40)
    if (e.tool !== 'AskUserQuestion') setStatus($, doing)

    const ran = await next(e)
    // The call ran or was refused, so any permission question about it is settled.
    clearNeedsYou($)
    return ran
  })

  // ---- S5: a permission question left open is waiting on the person ----------
  on('tool.check', async ($, e, next) => {
    const ran = await next(e)
    if (ran.decision === 'ask') {
      const token = (checkToken += 1)
      const tool = String(e.tool).replace(/^mcp__[^_]+__/, '')
      $.clock.after(NEEDS_YOU_AFTER_MS, () => {
        if (token === checkToken) needsYou($, `allow ${tool}?`)
      })
    }
    return ran
  })

  // ---- S5/I6: Claude's choice questions --------------------------------------
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    const questions = (e as unknown as { questions?: unknown[] }).questions ?? []
    asking = questionsMarkdown(cleanQuestions(questions))
    needsYou($, (questions[0] as { question?: string } | undefined)?.question ?? 'a question')
    scheduleReader($)
    try {
      return await next(e)
    } finally {
      asking = ''
      clearNeedsYou($)
      scheduleReader($)
    }
  })

  on('ui.render', { component: 'AskUserQuestion' }, ($, e, next) =>
    next({ ...e, props: { ...e.props, questions: cleanQuestions(e.props.questions) } }),
  )

  // ---- S4: background jobs ---------------------------------------------------
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    const id = (ran.result as { backgroundTaskId?: string } | undefined)?.backgroundTaskId
    if (id) await startJob($, { id, kind: 'shell', label: clip(e.description ?? e.command, 60) })
    return ran
  })

  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    const ran = await next(e)
    const result = ran.result as { agentId?: string; status?: string } | undefined
    const id = result?.agentId
    if (result?.status === 'async_launched' && id) await startJob($, { id, kind: 'agent', label: clip(e.description, 60) })
    return ran
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const seconds = turnStartedAt ? Math.round(((await $.clock.now()) - turnStartedAt) / 1000) : 0
    if (e.reason === 'error') setStatus($, 'Stopped on an error', 'error')
    else if (e.isAborted) setStatus($, 'Stopped · waiting for you', 'waiting')
    else setStatus($, seconds ? `Done · ${seconds}s · waiting for you` : 'Waiting for you', 'waiting')
    void syncCard($).catch(() => undefined)
    if (e.answer.trim()) {
      lastReply = e.answer
      const now = await $.clock.now()
      await changeAway($, log => (log ? { ...log, replies: log.replies + 1, finishedAt: now, lastReply: e.answer } : log))
      scheduleReader($)
    }

    return next(e)
  })

  // ---- R9: change cards instead of diffs -----------------------------------
  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && !ran.isError && e.tool_use_id) {
      await startCard($, e.tool_use_id, e.file_path, ran.result, `Before:\n${e.old_string}\n\nAfter:\n${e.new_string}`)
    }
    return ran
  })

  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && !ran.isError && e.tool_use_id) {
      const result = ran.result as { structuredPatch?: { lines: string[] }[]; type?: string } | undefined
      const change =
        result?.type === 'create'
          ? `New file:\n${e.content}`
          : `Diff:\n${(result?.structuredPatch ?? []).flatMap(h => h.lines).join('\n')}`
      await startCard($, e.tool_use_id, e.file_path, ran.result, change)
    }
    return ran
  })

  // ---- R7: compaction summaries as a short brief in the reader ---------------
  on('session.compact', async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId !== undefined || e.trigger === 'precompute' || !ran.messages) return ran
    const summary = ran.messages.find(message => message.role === 'user')?.text ?? ''
    const isManual = e.trigger === 'manual'
    // A timer, so the compaction isn't held up waiting on the brief.
    if (summary.trim()) $.clock.after(1, () => void writeBrief($, summary, isManual).catch(() => undefined))
    return ran
  })

  // ---- S4/S2: Claude's task list → reader tray and cmux progress bar --------
  on('tool.call', { tool: 'TodoWrite' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && !ran.isError) {
      await changeTasks($, () =>
        e.todos.map((todo, i) => ({ id: String(i), subject: todo.content, status: todo.status, activeForm: todo.activeForm })),
      )
    }
    return ran
  })

  on('tool.call', { tool: 'TaskCreate' }, async ($, e, next) => {
    const ran = await next(e)
    const created = (ran.result as { task?: { id: string; subject: string } } | undefined)?.task
    if (ran.deny === undefined && !ran.isError && created) {
      const task: Task = { id: created.id, subject: created.subject, status: 'pending', activeForm: e.activeForm }
      await changeTasks($, current => [...current.filter(t => t.id !== task.id), task])
    }
    return ran
  })

  on('tool.call', { tool: 'TaskUpdate' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && !ran.isError) {
      const status = e.status === 'deleted' ? undefined : e.status
      await changeTasks($, current =>
        e.status === 'deleted'
          ? current.filter(t => t.id !== e.taskId)
          : current.map(t =>
              t.id === e.taskId
                ? { ...t, subject: e.subject ?? t.subject, status: status ?? t.status, activeForm: e.activeForm ?? t.activeForm }
                : t,
            ),
      )
    }
    return ran
  })

  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    const { tool } = e.props
    if (e.props.isErrored) return next(e)

    if (EDIT_TOOLS.includes(tool)) {
      const card = await read($, memberOf(cards, e))
      if (!card || (await read($, showCode))) return next(e)

      const { Box, Text } = $.ui.resolve(e)
      const width = Math.min(MEASURE, (e.viewport?.columns ?? MEASURE) - 6)
      const stats = `+${card.added} −${card.removed} lines · "/folio code" shows the code`

      return (
        <Box flexDirection="column" width={width}>
          {card.status === 'pending' && <Text dimColor>Summarizing this change…</Text>}
          {card.status === 'failed' && <Text dimColor>No summary available for this change.</Text>}
          {card.purpose && <Text><Text bold>For </Text>{card.purpose}</Text>}
          {card.changed && <Text><Text bold>Changed </Text>{card.changed}</Text>}
          {card.means && <Text><Text bold>Means </Text>{card.means}</Text>}
          <Text dimColor>{stats}</Text>
        </Box>
      )
    }

    // ---- R6: fold long command output to its last line -------------------
    if (tool === 'Bash') {
      if (await read($, showLogs)) return next(e)
      const output = e.props.output as { stdout?: string; stderr?: string } | undefined
      const text = `${output?.stdout ?? ''}\n${output?.stderr ?? ''}`.trim()
      const lines = text.split('\n').filter(line => line.trim() !== '')
      if (lines.length <= LOG_FOLD_AT) return next(e)

      const { Box, Text } = $.ui.resolve(e)
      const width = Math.min(MEASURE, (e.viewport?.columns ?? MEASURE) - 6)

      return (
        <Box flexDirection="column" width={width}>
          <Text wrap="truncate-end">{lines[lines.length - 1]}</Text>
          <Text dimColor>{lines.length} lines folded · "/folio logs" shows them all</Text>
        </Box>
      )
    }

    return next(e)
  })

  // ---- R8: a hook's error dump folds to one line ------------------------
  on('ui.render', { component: 'CommandOutput' }, async ($, e, next) => {
    if (e.props.command === 'folio') return next(e)
    const folded = foldHookErrors(e.props.text)
    if (!folded.errors.length) return next(e)
    hookErrors = folded.errors
    return next({ ...e, props: { ...e.props, text: folded.text } })
  })

  // ---- S3: "since you left" band above the prompt ----------------------------
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const lines = e.props.hasSurvey ? undefined : await awayLines($)
    if (!lines) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    const width = Math.min(MEASURE, (e.viewport?.columns ?? MEASURE) - 2)

    return (
      <Box flexDirection="column" width={width} borderStyle="round" borderDimColor paddingX={1}>
        <Box>
          <Text bold>Since you left </Text>
          <Button key="dismiss" label="Dismiss" onPress={() => changeAway($, () => null)} />
        </Box>
        {lines.map(line => (
          <Text key={line}>{line}</Text>
        ))}
      </Box>
    )
  })

  // ---- I2: a long paste folds to its first and last lines --------------------
  on('ui.render', { component: 'UserMessage' }, async ($, e, next) => {
    // A background task's notification row: its job is over.
    if (e.props.task?.id) await finishJob($, e.props.task.id, jobStatus(e.props.task.status))
    if (e.props.isExpanded || e.props.origin.kind !== 'composer') return next(e)
    const fold = foldPaste(e.props.text)
    if (!fold) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const width = Math.min(MEASURE, (e.viewport?.columns ?? MEASURE) - 2)

    return (
      <Box flexDirection="column" width={width}>
        <Text wrap="truncate-end">
          <Text dimColor>{'❯ '}</Text>
          {fold.head}
        </Text>
        <Text dimColor>
          {'  ▸ '}
          {fold.folded} more lines folded · {charCount(fold.chars)} in all · ctrl+o shows it
        </Text>
        {fold.tail && <Text wrap="truncate-end">{`  ${fold.tail}`}</Text>}
      </Box>
    )
  })

  // ---- R2/R3: replies at a reading measure, with indented paragraphs --------
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const text = indentParagraphs(e.props.text)
    if (text.length > 10_000) return next(e)

    const { Box, Button, Text, Markdown } = $.ui.resolve(e)
    const code = codeBlocks(e.props.text)
    const columns = e.viewport?.columns ?? MEASURE + 2
    const width = Math.max(20, Math.min(MEASURE, columns - 2))
    const margin = Math.max(0, Math.floor((columns - width - 2) / 2))

    return (
      <Box flexDirection="row" marginLeft={margin}>
        <Box width={2} flexShrink={0}>
          <Text>{e.props.isFirstOfReply ? '● ' : '  '}</Text>
        </Box>
        <Box width={width} flexDirection="column">
          <Markdown text={text} />
          {(e.props.text.length >= COPY_FROM_CHARS || code.length > 0) && (
            <Box flexDirection="row">
              <Button key="copy" label="copy" plain dimColor onPress={press => copy($, e.props.text, press.surface)} />
              {code.length > 0 && <Text dimColor> · </Text>}
              {code.length > 0 && (
                <Button
                  key="copy-code"
                  label={code.length === 1 ? 'copy code' : `copy ${code.length} code blocks`}
                  plain
                  dimColor
                  onPress={press => copy($, code.join('\n\n'), press.surface)}
                />
              )}
            </Box>
          )}
        </Box>
      </Box>
    )
  })
}
