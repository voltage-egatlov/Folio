import { describe, expect, mock, test } from 'claude-code/testing'

import type { RenderElement } from 'claude-code'

import { countChanges, foldHookErrors, indentParagraphs, parseSummary } from '../hooks/prose'
import { markdownToHtml, readerPage, sinceYouLeft, taskProgress } from '../hooks/reader'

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
