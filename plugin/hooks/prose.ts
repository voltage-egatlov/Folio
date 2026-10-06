// Pure text helpers: no `$`, so tests can call them directly.

/** Widest a reply is drawn, in columns: a comfortable reading measure. */
export const MEASURE = 88

const INDENT = '   '

// Lines that are structure, not prose: lists, headings, quotes, tables, HTML,
// indented code, or already indented with em spaces.
const STRUCTURE = /^(\s|[-*+]\s|\d+[.)]\s|#|>|\||<| )/

/**
 * Gives each prose paragraph a first-line indent, novel style. Code fences,
 * lists, headings, tables and already-indented paragraphs are left alone.
 */
export function indentParagraphs(markdown: string): string {
  let isInFence = false
  let isAfterBlank = true

  return markdown
    .split('\n')
    .map(line => {
      if (/^\s*(```|~~~)/.test(line)) {
        isInFence = !isInFence
        isAfterBlank = false
        return line
      }
      if (isInFence) return line

      const isBlank = line.trim() === ''
      const isParagraphStart = isAfterBlank && !isBlank && !STRUCTURE.test(line)
      isAfterBlank = isBlank

      return isParagraphStart ? INDENT + line : line
    })
    .join('\n')
}

/** Counts added and removed lines in a structured patch's hunks. */
export function countChanges(hunks: ReadonlyArray<{ lines: string[] }>): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith('+')) added += 1
      else if (line.startsWith('-')) removed += 1
    }
  }
  return { added, removed }
}

/** Reads the model's three labelled lines back into a card's fields. */
export function parseSummary(text: string): { purpose?: string; changed?: string; means?: string } {
  const pick = (label: string) =>
    text
      .split('\n')
      .find(line => line.toLowerCase().startsWith(label))
      ?.slice(label.length)
      .trim()

  return { purpose: pick('for:'), changed: pick('changed:'), means: pick('means:') }
}

/** The last path segment, for short status text. */
export function baseName(path: string): string {
  return path.split('/').pop() || path
}

/** Cuts text to `max` characters with an ellipsis. */
export function clip(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max - 1) + '…'
}

// "PreCompact [$HOME/.claude/hooks/session-state.sh precompact] failed: <reason>"
const HOOK_FAILURE = /^(\w+) \[(.+?)\] failed: ?(.*)$/
const ANSI = /\u001b\[[0-9;]*m/g

/**
 * Folds each hook failure in a block of command output — its first line plus
 * the dump that follows, up to the next failure — into one short line.
 * `errors` keeps each failure in full, for `/folio hooks`.
 */
export function foldHookErrors(text: string): { text: string; errors: string[] } {
  const kept: string[] = []
  const errors: string[] = []
  let current: string[] | undefined

  for (const raw of text.split('\n')) {
    const line = raw.replace(ANSI, '')
    const failure = HOOK_FAILURE.exec(line.trim())
    if (failure) {
      if (current) errors.push(current.join('\n'))
      current = [line]
      const script = baseName((failure[2] ?? '').split(' ')[0] ?? '')
      const reason = (failure[3] ?? '').split(/ — |: expected/)[0] ?? ''
      kept.push(`⚠ ${failure[1]} hook (${script}) failed: ${clip(reason, 70)}`)
      continue
    }
    if (current) current.push(line)
    else kept.push(raw)
  }
  if (current) errors.push(current.join('\n'))
  if (errors.length) kept.push('"/folio hooks" shows the full error')
  return { text: kept.join('\n'), errors }
}
