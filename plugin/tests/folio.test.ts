import { describe, expect, mock, test } from 'claude-code/testing'

import type { RenderElement } from 'claude-code'

import { charCount, codeBlocks, countChanges, foldHookErrors, foldPaste, indentParagraphs, parseSummary } from '../hooks/prose'
import {
  cardLine,
  cleanQuestions,
  jobStatus,
  jobsPill,
  parseTaskNotification,
  questionsMarkdown,
  stateStatus,
} from '../hooks/sessions'
import { AWAY_KEEP_MS, markdownToHtml, pickAway, readerPage, sinceYouLeft, taskProgress } from '../hooks/reader'

const EM3 = '   '
const SURFACES = ['terminal', 'desktop'] as const

describe('prose helpers', () => {
  test('indents prose paragraphs but not lists, headings or code', async () => {
    const out = indentParagraphs('One.\nstill one.\n\n- item\n\n# Head\n\n```\ncode\n```\n\nTwo.')
    expect(out).toBe(`${EM3}One.\nstill one.\n\n- item\n\n# Head\n\n\`\`\`\ncode\n\`\`\`\n\n${EM3}Two.`)
  })

  test('leaves already-indented paragraphs alone', async () => {
    expect(indentParagraphs(`${EM3}Already.`)).toBe(`${EM3}Already.`)
  })

  test('counts patch lines and parses a summary', async () => {
    expect(countChanges([{ lines: ['+a', '+b', '-c', ' d'] }])).toEqual({ added: 2, removed: 1 })
    expect(parseSummary('For: login screen\nChanged: added signIn(email)\nMeans: nothing to do')).toEqual({
      purpose: 'login screen',
      changed: 'added signIn(email)',
      means: 'nothing to do',
    })
  })
})

describe('reading measure', () => {
  test('draws replies indented and capped', async $ => {
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({
        plugin: 'folio',
        surface,
        component: 'AssistantMessage',
        props: { text: 'Hello there.\n\nSecond paragraph.', isFirstOfReply: true },
        viewport: { columns: 160, rows: 40 },
      })
      const markdown = await ui.find({ type: 'Markdown' })
      expect(markdown?.props.text).toBe(`${EM3}Hello there.\n\n${EM3}Second paragraph.`)
      await ui.unmount()
    }
  })
})

describe('folded logs', () => {
  test('folds long command output to its last line', async $ => {
    const stdout = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n')
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({
        plugin: 'folio',
        surface,
        component: 'ToolResult',
        props: { tool_use_id: 't1', tool: 'Bash', output: { stdout, stderr: '', interrupted: false }, isErrored: false },
      })
      expect(await ui.find({ text: /20 lines folded/ })).toBeDefined()
      expect(await ui.find({ text: 'line 20' })).toBeDefined()
      await ui.unmount()
    }
  })

  test('leaves short output to the engine', async ($, on) => {
    on('ui.render', ($, e) => {
      const { Text } = $.ui.resolve(e)
      return h(Text, {}, 'engine drawing') as RenderElement
    })
    const ui = await $.ui.mount({
      plugin: 'folio',
      surface: 'terminal',
      component: 'ToolResult',
      props: { tool_use_id: 't2', tool: 'Bash', output: { stdout: 'ok', stderr: '', interrupted: false }, isErrored: false },
    })
    expect(await ui.find({ text: /folded/ })).toBeUndefined()
    expect(await ui.find({ text: 'engine drawing' })).toBeDefined()
    await ui.unmount()
  })
})

describe('change cards', () => {
  test('an edit shows a card in place of the diff', async ($, on) => {
    on('tool.call', { tool: 'Edit' }, () => ({
      result: {
        filePath: '/app/Login.swift',
        oldString: 'a',
        newString: 'b',
        originalFile: 'a',
        structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }],
        userModified: false,
        replaceAll: false,
      },
    }))

    await $.tool.call({
      tool: 'Edit',
      tool_use_id: 'edit-1',
      file_path: '/app/Login.swift',
      old_string: 'a',
      new_string: 'b',
    } as never)

    for (const surface of SURFACES) {
      const ui = await $.ui.mount({
        plugin: 'folio',
        surface,
        component: 'ToolResult',
        requestId: 'edit-1',
        props: { tool_use_id: 'edit-1', tool: 'Edit', output: {}, isErrored: false },
      })
      expect(await ui.find({ text: /\+1 −1 lines/ })).toBeDefined()
      await ui.unmount()
    }
  })
})

describe('duplicate-send guard', () => {
  test('drops the same message sent twice in a row, once', async ($, on) => {
    mock.clock(on, { now: 1000 })
    on('prompt.submit', ($, e) => ({ text: e.text }))
    const prompt = { text: 'push it', wait: false, origin: { kind: 'composer' } } as never
    const first = await $.prompt.submit(prompt)
    const second = await $.prompt.submit(prompt)
    const third = await $.prompt.submit(prompt)

    expect(first.drop).toBeUndefined()
    expect(second.drop).toBeDefined()
    expect(third.drop).toBeUndefined()
  })
})

describe('reader page', () => {
  test('typesets paragraphs, lists, code and inline marks', async () => {
    const html = markdownToHtml(`${EM3}One **bold** and \`code\`.\nstill one.\n\n- a\n- b\n\n\`\`\`\nx < y\n\`\`\``)
    expect(html).toBe(
      '<p>One <strong>bold</strong> and <code>code</code>. still one.</p>\n<ul><li>a</li><li>b</li></ul>\n<pre>x &lt; y</pre>',
    )
  })

  test('escapes HTML in replies', async () => {
    expect(markdownToHtml('<script>x</script>')).toBe('<p>&lt;script&gt;x&lt;/script&gt;</p>')
  })

  test('shows the task tray and the reply in a serif page', async () => {
    const page = readerPage({
      reply: 'Hello.',
      tasks: [
        { id: '1', subject: 'Write tests', status: 'completed' },
        { id: '2', subject: 'Ship it', status: 'in_progress', activeForm: 'Shipping it' },
      ],
      stamp: 'Mon 9:00 PM',
    })
    expect(page).toContain('"Times New Roman"')
    expect(page).toContain('Tasks · 1 of 2 done')
    expect(page).toContain('<li class="in_progress"><span>▸</span>Ship it</li>')
    expect(page).toContain('<p>Hello.</p>')
  })

  test('shows a new compaction brief open, and folds it once read', async () => {
    const fresh = readerPage({ reply: '', tasks: [], stamp: '', brief: { text: '**Done.** The reader.', isNew: true } })
    expect(fresh).toContain('<details class="brief" open>')
    expect(fresh).toContain('<p><strong>Done.</strong> The reader.</p>')
    const read = readerPage({ reply: '', tasks: [], stamp: '', brief: { text: 'x', isNew: false } })
    expect(read).toContain('<details class="brief">')
    expect(readerPage({ reply: '', tasks: [], stamp: '' })).not.toContain('<details')
  })

  test('progress names the task in hand', async () => {
    expect(taskProgress([])).toBeUndefined()
    expect(
      taskProgress([
        { id: '1', subject: 'A', status: 'completed' },
        { id: '2', subject: 'B', status: 'in_progress', activeForm: 'Doing B' },
      ]),
    ).toEqual({ done: 1, total: 2, label: 'Doing B' })
  })
})

describe('hook errors', () => {
  const dump = [
    'Compacted (ctrl+o to see full summary)',
    '\u001b[2mPreCompact [$HOME/.claude/hooks/session-state.sh precompact] failed: Hook JSON output validation failed — hookSpecificOutput.hookEventName: expected one of "PreToolUse"\u001b[22m',
    'The hook\'s output was: {',
    '  "hookSpecificOutput": {}',
    '}',
    'PostCompact [$HOME/.claude/hooks/session-state.sh postcompact] failed: Hook JSON output validation failed — more',
    'Expected schema: {}',
  ].join('\n')

  test('folds each failure to one line and keeps the rest', async () => {
    const out = foldHookErrors(dump)
    expect(out.errors.length).toBe(2)
    expect(out.text).toBe(
      [
        'Compacted (ctrl+o to see full summary)',
        '⚠ PreCompact hook (session-state.sh) failed: Hook JSON output validation failed',
        '⚠ PostCompact hook (session-state.sh) failed: Hook JSON output validation failed',
        '"/folio hooks" shows the full error',
      ].join('\n'),
    )
    expect(out.errors[1]).toContain('Expected schema')
    expect(foldHookErrors('all fine').errors.length).toBe(0)
  })

  test('command output is redrawn folded', async ($, on) => {
    on('ui.render', ($, e) => {
      const { Text } = $.ui.resolve(e)
      return h(Text, {}, (e.props as { text: string }).text) as RenderElement
    })
    const ui = await $.ui.mount({
      plugin: 'folio',
      surface: 'terminal',
      component: 'CommandOutput',
      props: { command: 'compact', args: '', text: dump, isErrored: false },
    })
    expect(await ui.find({ text: /PreCompact hook \(session-state.sh\) failed/ })).toBeDefined()
    expect(await ui.find({ text: /Expected schema/ })).toBeUndefined()
    await ui.unmount()
  })
})

describe('since you left', () => {
  const time = (ms: number) => `t${ms}`

  test('says when you left, what Claude did and how its last reply opened', async () => {
    const lines = sinceYouLeft(
      { leftAt: 1, finishedAt: 2, replies: 2, files: ['a.ts', 'b.ts', 'c.ts', 'd.ts'], lastReply: '**Done.** The rest follows.', isShown: true },
      [{ id: '1', subject: 'x', status: 'completed' }, { id: '2', subject: 'y', status: 'pending' }],
      time,
    )
    expect(lines).toEqual([
      'You left at t1. Claude finished at t2 after 2 replies.',
      'Edited a.ts, b.ts, c.ts and 1 more.',
      'Tasks: 1 of 2 done.',
      'Last reply: Done.',
    ])
    expect(readerPage({ reply: '', tasks: [], stamp: 'now', away: lines })).toContain('Since you left')
  })

  test('the band shows only after ten quiet minutes, and goes on the next prompt', async ($, on) => {
    const clock = mock.clock(on, { now: 1000 })
    on('prompt.submit', ($, e) => ({ text: e.text }))
    on('ui.render', ($, e) => {
      const { Text } = $.ui.resolve(e)
      return h(Text, {}, 'engine band') as RenderElement
    })
    const band = { component: 'AbovePrompt', props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 80 } as never } as const

    await $.prompt.submit({ text: 'go', wait: false, origin: { kind: 'composer' } } as never)
    let ui = await $.ui.mount({ plugin: 'folio', surface: 'terminal', ...band })
    expect(await ui.find({ text: /Since you left/ })).toBeUndefined()
    await ui.unmount()

    await clock.advance(10 * 60_000)
    ui = await $.ui.mount({ plugin: 'folio', surface: 'terminal', ...band })
    expect(await ui.find({ text: /Since you left/ })).toBeDefined()
    expect(await ui.find({ text: /still working/ })).toBeDefined()
    await ui.unmount()

    await $.prompt.submit({ text: 'back', wait: false, origin: { kind: 'composer' } } as never)
    ui = await $.ui.mount({ plugin: 'folio', surface: 'terminal', ...band })
    expect(await ui.find({ text: /Since you left/ })).toBeUndefined()
    await ui.unmount()
  })
})

describe('long pastes', () => {
  const paste = ['Here is the log:', ...Array.from({ length: 40 }, (_, i) => `log line ${i}`), 'what broke?'].join('\n')

  test('keeps the first and last lines and counts the rest', async () => {
    expect(foldPaste('short question')).toBeUndefined()
    expect(foldPaste(paste)).toEqual({ head: 'Here is the log:', tail: 'what broke?', folded: 40, chars: paste.length })
    expect(charCount(3500)).toBe('3.5K chars')
    expect(charCount(420)).toBe('420 chars')
  })

  test('a long prompt draws folded, and whole when expanded', async ($, on) => {
    on('ui.render', ($, e) => {
      const { Text } = $.ui.resolve(e)
      return h(Text, {}, 'engine row') as RenderElement
    })
    const row = (isExpanded: boolean) =>
      ({
        plugin: 'folio',
        surface: 'terminal',
        component: 'UserMessage',
        props: { text: paste, origin: { kind: 'composer' }, isExpanded },
      }) as const
    let ui = await $.ui.mount(row(false) as never)
    expect(await ui.find({ text: /40 more lines folded/ })).toBeDefined()
    expect(await ui.find({ text: /what broke\?/ })).toBeDefined()
    await ui.unmount()
    ui = await $.ui.mount(row(true) as never)
    expect(await ui.find({ text: 'engine row' })).toBeDefined()
    await ui.unmount()
  })
})

describe('copy', () => {
  test('finds the code blocks in a reply', async () => {
    expect(codeBlocks('Run:\n\n```bash\nnpm test\n```\n\nthen\n\n~~~\na\nb\n~~~')).toEqual(['npm test', 'a\nb'])
    expect(codeBlocks('no code')).toEqual([])
  })

  test('a reply with code gets copy buttons', async ($, on) => {
    const ui = await $.ui.mount({
      plugin: 'folio',
      surface: 'terminal',
      component: 'AssistantMessage',
      props: { text: 'Run this:\n\n```\nnpm test\n```', isFirstOfReply: true },
    })
    expect(await ui.find({ text: 'copy' })).toBeDefined()
    expect(await ui.find({ text: 'copy code' })).toBeDefined()
    await ui.unmount()
  })

  test('the reader page has copy buttons for the reply and its code', async () => {
    const page = readerPage({ reply: 'Hi\n\n```\nx\n```', tasks: [], stamp: 'now' })
    expect(page).toContain('Copy reply')
    expect(page).toContain("querySelectorAll('#reply pre')")
  })
})

describe('since you left, across restarts', () => {
  const log = (leftAt: number, lastReply: string, finishedAt: number | undefined = leftAt + 1) => ({
    leftAt,
    finishedAt,
    replies: 1,
    files: [],
    lastReply,
    isShown: false,
  })

  test('takes back the newest record whose last reply is this conversation\'s', async () => {
    const now = 10 * 24 * 60 * 60_000
    const saved = [log(1000, 'Other chat.'), log(2000, '\u2003\u2003\u2003Done.  Next.'), log(3000, 'Done. Next.')]
    expect(pickAway(saved, 'Done.\nNext.', now)?.leftAt).toBe(3000)
    expect(pickAway(saved, 'Something else.', now)).toBeUndefined()
    expect(pickAway(saved, '', now)).toBeUndefined()
  })

  test('skips records that never finished or are too old', async () => {
    expect(pickAway([{ ...log(1000, 'Done.'), finishedAt: undefined }], 'Done.', 2000)).toBeUndefined()
    expect(pickAway([log(1000, 'Done.')], 'Done.', 1000 + AWAY_KEEP_MS)).toBeUndefined()
  })

  test('a prompt saves the record to the store', async ($, on) => {
    mock.clock(on, { now: 5000 })
    const saved: Record<string, unknown> = {}
    on('store.set', ($, e) => {
      saved[e.key] = e.value
      return { value: undefined }
    })
    mock.env(on, { HOME: '/home' })
    on('command.register', () => ({ value: { command: 'folio' } }))
    on('session.id', () => ({ value: 's1' }))
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('prompt.submit', ($, e) => ({ text: e.text }))
    await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true } as never)
    await $.prompt.submit({ text: 'go', wait: false, origin: { kind: 'composer' } } as never)
    const keys = Object.keys(saved).filter(key => key.startsWith('away:/proj:'))
    expect(keys).toEqual(['away:/proj:s1'])
    expect((saved[keys[0] ?? ''] as { leftAt: number }).leftAt).toBe(5000)
  })
})

describe('background jobs', () => {
  test('reads how a task ended and sums up the pill', async () => {
    expect(parseTaskNotification('<task-notification><task-id>b7</task-id><status>failed</status></task-notification>')).toEqual({
      id: 'b7',
      status: 'failed',
    })
    expect(parseTaskNotification('no task here')).toBeUndefined()
    expect(jobStatus('killed')).toBe('killed')
    expect(jobStatus('completed')).toBe('completed')
    const job = { id: 'a', label: 'build', kind: 'shell', startedAt: 0 } as const
    expect(jobsPill([{ ...job, status: 'running' }, { ...job, id: 'b', status: 'failed' }])).toBe('Background: 1 running · 1 failed')
    expect(jobsPill([{ ...job, status: 'completed' }])).toBeUndefined()
  })

  test('the reader lists jobs with their marks and times', async () => {
    const page = readerPage({
      reply: '',
      tasks: [],
      stamp: 'now',
      now: 65_000,
      jobs: [
        { id: 'a', label: 'npm run build', kind: 'shell', status: 'running', startedAt: 0 },
        { id: 'b', label: 'review', kind: 'agent', status: 'failed', startedAt: 0, endedAt: 4000 },
      ],
    })
    expect(page).toContain('Background · 1 running')
    expect(page).toContain('npm run build <small>1m 5s so far</small>')
    expect(page).toContain('agent · failed · 4s')
  })

  test('a background command starts a job and its notification ends it', async ($, on) => {
    const ran: string[][] = []
    mock.clock(on, { now: 1000 })
    on('ui.status', () => ({ value: undefined }))
    mock.env(on, { HOME: '/home', CMUX_BUNDLED_CLI_PATH: '/cmux', CMUX_WORKSPACE_ID: 'W' })
    on('command.register', () => ({ value: { command: 'folio' } }))
    on('session.id', () => ({ value: 's1' }))
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('process.run', ($, e) => {
      ran.push([...e.argv])
      return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    })
    on('tool.call', { tool: 'Bash' }, () => ({
      result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1' },
    }))
    on('prompt.submit', ($, e) => ({ text: e.text }))
    await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true } as never)

    await $.tool.call({ tool: 'Bash', tool_use_id: 'x', command: 'npm run build', description: 'Build the app', run_in_background: true } as never)
    await $.prompt.submit({
      text: '<task-notification><task-id>b1</task-id><status>completed</status></task-notification>',
      wait: false,
      origin: { kind: 'task-notification' },
    } as never)

    const pills = ran.filter(argv => argv.includes('folio-jobs')).map(argv => argv.slice(1, 4).join(' '))
    expect(pills).toEqual(['set-status folio-jobs Background: 1 running', 'clear-status folio-jobs --workspace'])
  })
})

describe('sidebar card', () => {
  test('reads the session-state status and builds the line', async () => {
    expect(stateStatus('# Session State\nTask: x\nStatus: ✅ done\n')).toBe('✅ done')
    expect(stateStatus('nothing')).toBeUndefined()
    expect(cardLine('/Users/me/Folio', 'main', '🟢 on track')).toBe('Folio · main · 🟢 on track')
    expect(cardLine('/Users/me/Folio', undefined, undefined)).toBe('Folio')
  })
})

describe('choice prompts', () => {
  const questions = [
    {
      question: 'Which **library** should we use for `dates`?',
      header: 'Library',
      multiSelect: false,
      options: [
        { label: '**date-fns**', description: 'Small,   *tree-shakable*', preview: '```ts\nformat(d)\n```' },
        { label: 'Luxon', description: 'Time zones built in' },
      ],
    },
  ]

  test('takes markdown out of the wording but leaves previews alone', async () => {
    const [q] = cleanQuestions(questions) as typeof questions
    expect(q?.question).toBe('Which library should we use for dates?')
    expect(q?.options[0]).toEqual({ label: 'date-fns', description: 'Small, tree-shakable', preview: '```ts\nformat(d)\n```' })
  })

  test('the reader shows the question and what each option means', async () => {
    const md = questionsMarkdown(cleanQuestions(questions))
    expect(md).toContain('- **Luxon** — Time zones built in')
    expect(readerPage({ reply: '', tasks: [], stamp: 'now', asking: md })).toContain('Claude is asking')
  })

  test('the dialog draws the cleaned wording', async ($, on) => {
    let drawn: unknown[] = []
    on('ui.render', ($, e) => {
      drawn = (e.props as { questions: unknown[] }).questions
      const { Text } = $.ui.resolve(e)
      return h(Text, {}, 'dialog') as RenderElement
    })
    // The engine insists on drawing this dialog itself, so the test only reads what reached it.
    await $.ui
      .mount({ plugin: 'folio', surface: 'terminal', component: 'AskUserQuestion', props: { tool: 'AskUserQuestion', questions } })
      .then(ui => ui.unmount())
      .catch(() => undefined)
    expect((drawn[0] as { question: string }).question).toBe('Which library should we use for dates?')
  })
})

describe('needs you', () => {
  test('a permission question open for 3 seconds badges the workspace, and goes when it is settled', async ($, on) => {
    const ran: string[][] = []
    const clock = mock.clock(on, { now: 1000 })
    on('ui.status', () => ({ value: undefined }))
    mock.env(on, { HOME: '/home', CMUX_BUNDLED_CLI_PATH: '/cmux', CMUX_WORKSPACE_ID: 'W' })
    on('command.register', () => ({ value: { command: 'folio' } }))
    on('session.id', () => ({ value: 's1' }))
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('process.run', ($, e) => {
      ran.push([...e.argv])
      return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    })
    on('tool.check', () => ({ decision: 'ask' }))
    on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: '', stderr: '', interrupted: false } }))
    await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true } as never)

    await $.tool.check({ tool: 'Bash', input: { command: 'rm -rf build' } } as never)
    await clock.advance(1000)
    expect(ran.some(argv => argv[1] === 'notify')).toBe(false)
    await clock.advance(2500)
    expect(ran.find(argv => argv[1] === 'notify')).toContain('allow Bash?')

    await $.tool.call({ tool: 'Bash', tool_use_id: 'y', command: 'rm -rf build' } as never)
    expect(ran.some(argv => argv[1] === 'clear-notifications')).toBe(true)
  })
})
