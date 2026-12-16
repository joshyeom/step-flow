import type { Elements } from 'claude-code'

import type { PromptNode, StepNode, StepStatus } from '../types'
import type { Strings } from './i18n'

export type Ui = Pick<Elements['terminal'], 'Box' | 'Text' | 'Button'>
export type Ctx = {
  ui: Ui
  list: StepNode[]
  // Every node, before the size guard hides old ones (summary and bar counts use this).
  all: StepNode[]
  width: number
  t: Strings
  select: (id: string) => unknown
  // The pane's "choose" button on a decision: node and option index.
  decide: (n: StepNode, i: number) => unknown
  // The pane's body is a window over these rows (docked): theme 1 then draws its border row by row.
  pinned: boolean
  // Rows of the pane body above the footer when docked (0 otherwise, or when the footer fills it).
  rows: number
  // Set by withPrompts: 'only' draws just the part of a theme that stands once for the whole list (theme 7 header, theme 4
  // cells, theme 3 bar), 'none' draws the steps without it.
  chrome?: 'only' | 'none'
  // Set by withPrompts: the steps hang under a prompt row (theme 5 draws its branch characters for that).
  rooted?: boolean
}

// One piece of a view with the rows it takes (an estimate), so a window can cut between pieces.
export type El = ReturnType<Ui['Text']>
// `pin`: stays above the scrolling window (the docked pane's fixed header rows).
// `focus`: keys of the focusable elements in it (the window moves to keep the focused row and its neighbours in view).
export type Unit = { rows: number; el: El; pin?: true; focus?: string[] }

const pad2 = (n: number) => String(n).padStart(2, '0')
export const hhmm = (ts: number) => {
  const d = new Date(ts)

  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

// Terminal cells as the engine (string-width) draws them: wide characters (Hangul, CJK, emoji) take two,
// combining marks none, the rest one; a character followed by U+FE0F (emoji presentation) takes two.
const WIDE: [number, number][] = [
  [0x1100, 0x115f], [0x231a, 0x231b], [0x2329, 0x232a], [0x23e9, 0x23ec], [0x23f0, 0x23f0], [0x23f3, 0x23f3],
  [0x25fd, 0x25fe], [0x2614, 0x2615], [0x2648, 0x2653], [0x267f, 0x267f], [0x2693, 0x2693], [0x26a1, 0x26a1],
  [0x26aa, 0x26ab], [0x26bd, 0x26be], [0x26c4, 0x26c5], [0x26ce, 0x26ce], [0x26d4, 0x26d4], [0x26ea, 0x26ea],
  [0x26f2, 0x26f3], [0x26f5, 0x26f5], [0x26fa, 0x26fa], [0x26fd, 0x26fd], [0x2705, 0x2705], [0x270a, 0x270b],
  [0x2728, 0x2728], [0x274c, 0x274c], [0x274e, 0x274e], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797],
  [0x27b0, 0x27b0], [0x27bf, 0x27bf], [0x2b1b, 0x2b1c], [0x2b50, 0x2b50], [0x2b55, 0x2b55], [0x2e80, 0x303e],
  [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf], [0xa960, 0xa97f], [0xac00, 0xd7a3],
  [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x1f004, 0x1f004],
  [0x1f0cf, 0x1f0cf], [0x1f18e, 0x1f18e], [0x1f191, 0x1f19a], [0x1f200, 0x1f2ff], [0x1f300, 0x1f64f],
  [0x1f680, 0x1f6ff], [0x1f7e0, 0x1f7eb], [0x1f90c, 0x1f9ff], [0x1fa70, 0x1faff], [0x20000, 0x3fffd],
]
const ZERO: [number, number][] = [[0x300, 0x36f], [0x200b, 0x200f], [0x20d0, 0x20ff], [0xfe00, 0xfe0f]]
const within = (cp: number, ranges: [number, number][]) => ranges.some(([from, to]) => cp >= from && cp <= to)
export const cells = (s: string) => {
  const chars = [...s]

  return chars.reduce((w, ch, i) => {
    const cp = ch.codePointAt(0) ?? 0
    if (within(cp, ZERO)) return w

    return w + (cp >= 0x300 && within(cp, WIDE) ? 2 : chars[i + 1] === '\uFE0F' ? 2 : 1)
  }, 0)
}

// Rows a text takes when wrapped at spaces in `width` cells (long words split).
export const wrapRows = (s: string, width: number) => {
  const cols = Math.max(1, width)
  let rows = 1
  let used = 0
  for (const word of s.split(' ')) {
    const w = cells(word)
    if (used === 0) used = w
    else if (used + 1 + w <= cols) used += 1 + w
    else {
      rows++
      used = w
    }
    while (used > cols) {
      rows++
      used -= cols
    }
  }

  return rows
}

// The lines wrapRows counts: the same rule (words at spaces, a long word cut at `width` cells).
export const wrapLines = (s: string, width: number) => {
  const cols = Math.max(1, width)
  const lines: string[] = []
  let line = ''
  let used = 0
  for (const word of s.split(' ')) {
    const w = cells(word)
    if (used === 0) {
      line = word
      used = w
    } else if (used + 1 + w <= cols) {
      line += ` ${word}`
      used += 1 + w
    } else {
      lines.push(line)
      line = word
      used = w
    }
    while (used > cols) {
      let take = 0
      let c = 0
      // a character and its variation selector are one cluster, counted as cells() counts them
      for (const ch of line.match(/[\s\S]\uFE0F?/gu) ?? []) {
        const cw = cells(ch)
        if (take > 0 && c + cw > cols) break
        c += cw
        take += ch.length
      }
      lines.push(line.slice(0, take))
      line = line.slice(take)
      used = cells(line)
    }
  }
  lines.push(line)

  return lines
}

// `s` filled with spaces up to `width` cells.
export const padCells = (s: string, width: number) => s + ' '.repeat(Math.max(0, width - cells(s)))

// Look of a step: done and resolved are success; a decision waits (warning) until decided; a blocked step is
// an error, a deferred one is gray, and a failure the user has already chosen for is gray too.
type Look = { color: 'success' | 'error' | 'warning' | 'inactive'; glyph: string }
const OK: Look = { color: 'success', glyph: '✓' }
export const STATUS: Record<StepStatus, Look> = {
  done: OK,
  resolved: OK,
  deferred: { color: 'inactive', glyph: '‖' },
  blocked: { color: 'error', glyph: '✗' },
  decision: { color: 'warning', glyph: '?' },
}
// Nodes kept in state by an earlier version: unresolved is blocked, workaround is resolved.
const LEGACY: Record<string, StepStatus> = { unresolved: 'blocked', workaround: 'resolved' }
export const norm = (n: StepNode): StepNode => {
  const status = LEGACY[n.status as string]

  return status ? { ...n, status } : n
}
export const isFailure = (n: StepNode) => n.status === 'deferred' || n.status === 'blocked'
// An open choice: a pending decision, or a failure with options the user has not picked from yet.
export const isOpen = (n: StepNode) =>
  n.status === 'decision' ? !n.decided : isFailure(n) && (n.options?.length ?? 0) > 0 && !n.chosen
// Never trimmed or hidden: open choices, and failures not resolved and not chosen (`resolve` needs their ids).
export const isKept = (n: StepNode) => isOpen(n) || (isFailure(n) && !n.chosen)
export const look = (n: StepNode): Look =>
  n.status === 'decision' && n.decided ? OK : isFailure(n) && n.chosen ? { ...STATUS[n.status], color: 'inactive' } : STATUS[n.status]
// Color in the theme 3 bar and theme 4 cells: an open choice is yellow wherever it came from.
export const barColor = (n: StepNode): Look['color'] => (isOpen(n) ? 'warning' : look(n).color)
// The status word (detail badge, Q&A log).
export const word = (t: Strings, n: StepNode) =>
  n.status === 'decision'
    ? n.decided
      ? t.decided
      : t.needsDecision
    : n.status === 'blocked'
      ? t.blocked
      : n.status === 'deferred'
        ? t.deferred
        : t.ok
// The list tag: an open choice first, then a chosen failure, else the status word.
export const label = (t: Strings, n: StepNode) =>
  isFailure(n) && isOpen(n) ? t.needsDecision : isFailure(n) && n.chosen ? t.chosen : word(t, n)
export const tagColor = (n: StepNode): Look['color'] => (isFailure(n) && isOpen(n) ? 'warning' : look(n).color)
// Failure and decision steps carry a tag in the list views; success shows none.
const tagged = (n: StepNode) => isFailure(n) || n.status === 'decision'
export const letter = (i: number) => String.fromCharCode(65 + i)

export const THEME_IDS: readonly number[] = [1, 2, 3, 4, 5, 7, 8, 9, 10]


const CUT = 300
// List views cut long texts; the detail view does not use this.
export const cut = (s: string) => (s.length <= CUT ? s : `${s.slice(0, CUT)}…`)

const causeLabel = (t: Strings, n: StepNode) => (isFailure(n) ? t.cause : t.problem)
// The line only a deferred step has: why it is fine to move on.
const noteLine = (t: Strings, n: StepNode): [string, string] | undefined =>
  n.status === 'deferred' ? [t.okReason, n.okReason || '—'] : undefined
const fixLabel = (t: Strings, n: StepNode) => (n.resolvedAt ? t.fixAt(hhmm(n.resolvedAt)) : t.fix)

// Cause, why OK, the work not done, every attempt (action, then its reason below) and fix as blocks, each after a blank line (list views).
export const fields = ({ ui: { Box, Text }, t }: Ctx, n: StepNode) => {
  if (!hasFields(n)) return []
  const dim = (s: string) => <Text color="inactive">{s}</Text>
  const c = cut
  const block = (...rows: ReturnType<typeof Text>[]) => (
    <Box flexDirection="column" marginTop={1}>{rows}</Box>
  )
  const rows = []
  if (n.cause) {
    rows.push(
      block(
        <Text>
          {dim(`${causeLabel(t, n)}: `)}
          {c(n.cause)}
        </Text>,
      ),
    )
  }
  const note = noteLine(t, n)
  if (note) {
    rows.push(
      block(
        <Text>
          {dim(`${note[0]}: `)}
          {c(note[1])}
        </Text>,
      ),
    )
  }
  if (n.notDone?.length) {
    rows.push(block(dim(`${t.notDone}:`), ...n.notDone.map(item => <Text>{`- ${c(item)}`}</Text>)))
  }
  n.attempts?.forEach((a, i) => {
    rows.push(
      block(
        <Text>
          {dim(`${t.attempt(i + 1)}: `)}
          {c(a.action)}
        </Text>,
        dim(t.reason(c(a.reason))),
      ),
    )
  })
  if (n.fix) {
    rows.push(
      block(
        <Text>
          {dim(`${fixLabel(t, n)}: `)}
          {c(n.fix)}
        </Text>,
      ),
    )
  }

  return rows
}

// Detail view below the back button, as units: badge + title, time span, status rows, detail.
// `after`: how many steps were recorded after this one (shown under an open choice).
export const detail = (
  ctx: Ctx,
  n: StepNode,
  span: string,
  after = 0,
): Unit[] => {
  const {
    ui: { Box, Text },
    t,
    width,
    decide,
  } = ctx
  const s = look(n)
  const blocked = n.status === 'blocked'
  const failure = isFailure(n)
  const isDecision = n.status === 'decision'
  const options = n.options ?? []
  const picked = isDecision ? n.decided : n.chosen
  const note = noteLine(t, n)
  const cols = width > 0 ? width : 40
  const rule: Unit = { rows: 1, el: <Text color="subtle" wrap="truncate-end">{'─'.repeat(cols)}</Text> }
  const spacer: Unit = { rows: 1, el: <Box height={1} /> }
  const pickLabel = isDecision ? t.decisionRow : t.chosen
  const labels = [
    ...(n.branch ? [t.branch] : []),
    ...(isDecision ? [t.issue, t.meanwhile] : [...(n.cause ? [causeLabel(t, n)] : []), ...(note ? [note[0]] : []), ...(n.notDone?.length ? [t.notDone] : [])]),
    ...options.map((_, i) => letter(i)),
    ...(picked ? [pickLabel] : []),
    ...(n.attempts ?? []).map((_, i) => t.attempt(i + 1)),
    ...(n.fix ? [t.fix] : []),
    ...(n.resolvedAt ? [t.resolvedRow] : []),
    ...(n.detail ? [t.detail] : []),
  ]
  const lw = Math.max(0, ...labels.map(cells)) + 2
  // A label column, then the lines stacked in the body column; each line is [element, its text].
  const row = (
    label: string,
    body: [El, string][],
    labelColor: 'inactive' | 'error' | 'success' | 'text' = 'inactive',
  ): Unit => ({
    rows: body.reduce((sum, [, text]) => sum + wrapRows(text, cols - lw), 0),
    el: (
      <Box>
        <Box width={lw} flexShrink={0}><Text color={labelColor}>{label}</Text></Box>
        <Box flexDirection="column" flexGrow={1} minWidth={0}>{body.map(([el]) => el)}</Box>
      </Box>
    ),
  })
  // Option rows A, B, ...: the pick is marked and bright (green on a decision), the others dim.
  // An open choice has no pick yet: each option is one Button, so a press anywhere on its lines decides it.
  const optionRows = options.map((o, i) => {
    if (isOpen(n)) {
      // A label column wider than the pane leaves the text two cells at least (one wide character).
      const ow = Math.min(lw, Math.max(0, cols - 2))
      const tw = cols - ow
      const all = [
        ...wrapLines(oneLine(o.option), tw).map(line => ({ line, bold: true })),
        ...wrapLines(oneLine(o.note), tw).map(line => ({ line, bold: false })),
      ]
      // The engine draws up to 100,000 characters of text, so the filled lines of all options share a budget.
      const maxRows = Math.max(1, Math.floor(OPTION_CHARS / options.length / (cols + 1)))
      if (all.length > maxRows) {
        const last = all[maxRows - 1]
        // Drop whole characters (a surrogate pair, or a base with its U+FE0F), never half of one.
        const chars = [...(last?.line ?? '')]
        while (chars.length && cells(chars.join('')) + 1 > tw) if (chars.pop() === '\uFE0F') chars.pop()
        all.length = maxRows
        all[maxRows - 1] = { line: `${chars.join('')}…`, bold: last?.bold ?? false }
      }
      const rows: Part[][] = all.map(({ line, bold }, j): Part[] => [
        j === 0 ? <Text color="inactive">{padCells(letter(i), ow)}</Text> : spaces(ow),
        bold ? <Text weight="bold">{line}</Text> : <Text color="inactive">{line}</Text>,
        spaces(tw - cells(line)),
      ])

      return pressUnit(ctx, `decide-${letter(i)}`, () => decide(n, i), rows)
    }
    const chosen = picked?.choice === i
    const color = picked ? (chosen ? (isDecision ? 'success' : 'text') : 'inactive') : undefined
    const optionText = chosen ? `✓ ${o.option}` : o.option

    return row(
      letter(i),
      [
        [<Text weight="bold" color={color} wrap="wrap">{optionText}</Text>, optionText],
        [<Text color={color ?? 'inactive'} wrap="wrap">{o.note}</Text>, o.note],
      ],
      color ?? 'inactive',
    )
  })
  const pickRow = picked
    ? [
        row(
          pickLabel,
          [[<Text color={isDecision ? 'success' : undefined}>{`${letter(picked.choice)} · ${hhmm(picked.ts)}`}</Text>, 'A · 00:00']],
          isDecision ? 'success' : 'inactive',
        ),
      ]
    : []
  // On an open choice, a line telling how many steps came after it.
  const buttons: Unit[] =
    isOpen(n) && after > 0
      ? [{ rows: wrapRows(t.stepsAfter(after), cols), el: <Text color="inactive" wrap="wrap">{t.stepsAfter(after)}</Text> }]
      : []
  const attemptRows = (n.attempts ?? []).map((a, i) =>
    row(t.attempt(i + 1), [
      [<Text wrap="wrap">{a.action}</Text>, a.action],
      [<Text color="inactive" wrap="wrap">{t.reason(a.reason)}</Text>, t.reason(a.reason)],
    ]),
  )
  const statusGroups: Unit[][] = isDecision
    ? [
        [row(t.issue, [[<Text wrap="wrap">{n.cause ?? ''}</Text>, n.cause ?? '']])],
        optionRows,
        [row(t.meanwhile, [[<Text wrap="wrap">{n.interim ?? ''}</Text>, n.interim ?? '']])],
        pickRow,
        buttons,
      ]
    : [
        n.cause
          ? [row(causeLabel(t, n), [[<Text wrap="wrap">{n.cause}</Text>, n.cause]], blocked ? 'error' : 'inactive')]
          : [],
        note ? [row(note[0], [[<Text wrap="wrap">{note[1]}</Text>, note[1]]])] : [],
        // one unit per item so a long list scrolls; the label stands on the first
        (n.notDone ?? []).map((item, i) =>
          row(i === 0 ? t.notDone : '', [[<Text wrap="wrap">{`- ${item}`}</Text>, `- ${item}`]]),
        ),
        attemptRows,
        n.fix ? [row(t.fix, [[<Text wrap="wrap">{n.fix}</Text>, n.fix]])] : [],
        n.resolvedAt
          ? [row(t.resolvedRow, [[<Text>{hhmm(n.resolvedAt)}</Text>, hhmm(n.resolvedAt)]])]
          : [],
        failure ? optionRows : [],
        pickRow,
        buttons,
      ]
  const groups = statusGroups.filter(g => g.length)
  const badge = ` ${word(t, n)} `
  const units: Unit[] = [
    {
      rows: wrapRows(n.title, cols - cells(badge) - 1),
      el: (
        <Box columnGap={1}>
          <Box flexShrink={0}>
            <Text color={s.color} weight="bold" inverse>{badge}</Text>
          </Box>
          <Text weight="bold" wrap="wrap">{n.title}</Text>
        </Box>
      ),
    },
    { rows: 1, el: <Text color="inactive">{span}</Text> },
    rule,
    ...(n.branch ? [row(t.branch, [[<Text wrap="wrap">{n.branch}</Text>, n.branch]])] : []),
  ]
  groups.forEach((g, i) => {
    if (i > 0) units.push(spacer)
    units.push(...g)
  })
  // A rule only where something sits between it and the one above.
  if (n.detail) {
    if (groups.length > 0) units.push(rule)
    // One row unit per line so the window can reach the end of a long detail.
    // ponytail: a single line taller than the window still cannot be scrolled inside; split by width if it matters.
    n.detail.split('\n').forEach((line, i) => {
      units.push(row(i === 0 ? t.detail : '', [[<Text wrap="wrap">{line || ' '}</Text>, line]]))
    })
  }

  return units
}

// List looks are v0.1's: undocked one tree each, docked the same look as line-level units so the window
// can stop between any two lines. Failed, resolved and workaround steps expand their fields; decisions do not.
const hasFields = (n: StepNode) => n.status !== 'done' && n.status !== 'decision'
const tagW = ({ t }: Ctx, n: StepNode) => (tagged(n) ? 1 + cells(label(t, n)) + 2 : 0)
const col = (ch: string, rows: number) => Array(rows).fill(ch).join('\n')

// A piece left of a title: a string, or [text, color, mono] drawn as a Text.
type Piece = string | [text: string, color: Look['color'] | 'subtle', mono?: true]
type Part = string | El
// Characters all the filled option lines of one open choice may draw together.
const OPTION_CHARS = 60000
const spaces = (n: number) => ' '.repeat(Math.max(0, n))
const oneLine = (s: string) => s.replace(/\s+/g, ' ')

// Rows of parts as a Button's children: a newline between rows, neighbouring strings merged.
const joinRows = (rows: Part[][]) => {
  const out: Part[] = []
  rows.forEach((row, i) => {
    for (const p of i > 0 ? ['\n', ...row] : row) {
      const last = out[out.length - 1]
      if (p === '') continue
      if (typeof p === 'string' && typeof last === 'string') out[out.length - 1] = last + p
      else out.push(p)
    }
  })

  return out
}

// Lines as ONE Button, so a press anywhere on them calls onPress. Every row is padded with
// spaces to the Button's width by the caller; children are only strings and Text.
const pressUnit = ({ ui: { Button } }: Ctx, key: string, onPress: () => void, rows: Part[][]): Unit => ({
  rows: rows.length,
  el: (
    <Button plain key={key} onPress={onPress}>
      {joinRows(rows)}
    </Button>
  ),
  focus: [key],
})

// A step's title lines as one Button that opens the step.
const lineButton = (ctx: Ctx, n: StepNode, rows: Part[][]): Unit => pressUnit(ctx, n.id, () => ctx.select(n.id), rows)

// The prompt row: time, two spaces, ❯, a space; the text starts after them (a second line is aligned to it).
const PROMPT_LEAD = 9
// The lines of a prompt row at `width`: whitespace runs (newlines too) become one space, at most 2 lines, the second cut with …
export const promptLines = (text: string, width: number) => {
  const tw = Math.max(1, width - PROMPT_LEAD)
  const flat = oneLine(text)
  // Only the start shows (2 lines), so a longer text is cut first: a prompt of thousands of characters costs no more to measure.
  const start = [...flat].slice(0, 3 * tw + 8).join('')
  const lines = wrapLines(start, tw)
  if (lines.length <= 2 && start.length === flat.length) return lines
  // Drop whole characters (a surrogate pair, or a base with its U+FE0F), never half of one.
  const chars = [...(lines[1] ?? '')]
  while (chars.length && cells(chars.join('')) + 1 > tw) if (chars.pop() === '\uFE0F') chars.pop()

  return [lines[0] ?? '', `${chars.join('')}…`]
}

// A prompt as one Button over its lines, so a press anywhere on them opens the prompt.
export const promptRow = (ctx: Ctx, p: PromptNode): Unit => {
  const { Text } = ctx.ui
  const tw = Math.max(1, ctx.width - PROMPT_LEAD)

  return pressUnit(
    ctx,
    p.id,
    () => ctx.select(p.id),
    promptLines(p.text, ctx.width).map((line, i): Part[] => [
      ...(i === 0
        ? [<Text color="inactive">{p.at}</Text>, '  ', <Text color="claude">❯</Text>, ' ']
        : [spaces(PROMPT_LEAD)]),
      <Text weight="bold">{line}</Text>,
      spaces(tw - cells(line)),
    ]),
  )
}

// A prompt and the steps recorded after it, up to the next prompt. The group before the first prompt has none.
export type Group = { prompt?: PromptNode; steps: StepNode[] }
// Prompts and steps by time into groups; a prompt comes before a step of the same time, and a prompt without steps is a group.
export const groupSteps = (prompts: PromptNode[], steps: StepNode[]): Group[] => {
  const out: Group[] = []
  let next = 0
  const open = (limit: number) => {
    while (next < prompts.length && (prompts[next] as PromptNode).ts <= limit) out.push({ prompt: prompts[next++] as PromptNode, steps: [] })
  }
  for (const n of steps) {
    open(n.ts)
    const last = out[out.length - 1]
    if (last) last.steps.push(n)
    else out.push({ steps: [n] })
  }
  open(Infinity)

  return out
}

// The detail view of a prompt below the back button: badge and time, a rule, the whole text one unit per line.
export const promptDetail = ({ ui: { Box, Text }, t, width }: Ctx, p: PromptNode): Unit[] => {
  const cols = width > 0 ? width : 40

  return [
    {
      rows: 1,
      el: (
        <Box columnGap={1}>
          <Box flexShrink={0}>
            <Text color="claude" weight="bold" inverse>{` ${t.prompt} `}</Text>
          </Box>
          <Text color="inactive">{p.at}</Text>
        </Box>
      ),
    },
    { rows: 1, el: <Text color="subtle" wrap="truncate-end">{'─'.repeat(cols)}</Text> },
    ...p.text.split(/\r?\n/).map(line => ({ rows: wrapRows(line || ' ', cols), el: <Text wrap="wrap">{line || ' '}</Text> })),
  ]
}

// An unresolved blocked title is red and bold; others are plain text.
const titleText = ({ ui: { Text } }: Ctx, n: StepNode, line: string): Part =>
  n.status === 'blocked' && !n.chosen ? <Text color="error" weight="bold">{line}</Text> : line

// [prefix][title block][space][label tag (failed and decision only)], padded to `width`. The title wraps in what
// is left of `width` after the prefix and the tag; the title block is as wide as its longest line.
// `cont`: what starts the lines after the first, as wide as `prefix` (spaces when left out).
// `tail`: [text, color], drawn bold at the right end of the first line (the title wraps in what is left before it).
const rowButton = (ctx: Ctx, n: StepNode, width: number, prefix: Piece[], cont?: Piece[], tail?: [string, string]): Unit => {
  const { Text } = ctx.ui
  const parts = (ps: Piece[]) =>
    ps.map(p => (typeof p === 'string' ? p : <Text color={p[1]} {...(p[2] ? { mono: true as const } : {})}>{p[0]}</Text>))
  const lead = parts(prefix)
  const pw = prefix.reduce((w, p) => w + cells(typeof p === 'string' ? p : p[0]), 0)
  const tw = tagW(ctx, n)
  const tl = tail ? cells(tail[0]) : 0
  const end = tail ? [<Text color={tail[1]} weight="bold">{tail[0]}</Text>] : []
  // Whitespace runs (newlines too) become one space, so the drawn lines are the ones counted.
  const lines = wrapLines(oneLine(n.title), width - pw - tw - (tail ? tl + 1 : 0))
  const block = Math.max(...lines.map(cells))
  const rows = lines.map((line, i): Part[] => {
    if (i > 0) return [...(cont ? parts(cont) : [spaces(pw)]), titleText(ctx, n, line), spaces(width - pw - cells(line))]
    if (!tagged(n)) return [...lead, titleText(ctx, n, line), spaces(width - pw - cells(line) - tl), ...end]

    return [
      ...lead,
      titleText(ctx, n, line),
      spaces(block - cells(line) + 1),
      <Text color={tagColor(n)} weight="bold" inverse>{` ${label(ctx.t, n)} `}</Text>,
      spaces(width - pw - block - tw - tl),
      ...end,
    ]
  })

  return lineButton(ctx, n, rows)
}

// glyph, time: the prefix of a title in themes 1 to 4
const glyphLead = (n: StepNode, glyph = look(n).glyph): Piece[] => [[glyph, look(n).color], ' ', [n.at, 'inactive'], ' ']

// Docked: the fields of fields() as one unit per line (same blocks, a blank row before each; `tight`: no blank rows).
const fieldUnits = ({ ui: { Box, Text }, t }: Ctx, n: StepNode, avail: number, tight = false): Unit[] => {
  if (!hasFields(n)) return []
  const out: Unit[] = []
  const gap = () => {
    if (!tight) out.push({ rows: 1, el: <Box height={1} /> })
  }
  const dimmed = (s: string) => <Text color="inactive">{s}</Text>
  const line = (label: string, body: string) =>
    out.push({ rows: wrapRows(label + body, avail), el: <Text>{dimmed(label)}{body}</Text> })
  if (n.cause) {
    gap()
    line(`${causeLabel(t, n)}: `, cut(n.cause))
  }
  const note = noteLine(t, n)
  if (note) {
    gap()
    line(`${note[0]}: `, cut(note[1]))
  }
  if (n.notDone?.length) {
    gap()
    out.push({ rows: 1, el: dimmed(`${t.notDone}:`) })
    for (const item of n.notDone) {
      out.push({ rows: wrapRows(`- ${cut(item)}`, avail), el: <Text>{`- ${cut(item)}`}</Text> })
    }
  }
  n.attempts?.forEach((a, i) => {
    gap()
    line(`${t.attempt(i + 1)}: `, cut(a.action))
    out.push({ rows: wrapRows(t.reason(cut(a.reason)), avail), el: dimmed(t.reason(cut(a.reason))) })
  })
  if (n.fix) {
    gap()
    line(`${fixLabel(t, n)}: `, cut(n.fix))
  }

  return out
}

const gapUnit = ({ ui: { Box } }: Ctx): Unit => ({ rows: 1, el: <Box height={1} /> })
const whole = (el: El): Unit[] => [{ rows: 1, el }]

// A card drawn row by row: side borders as tall as the row, edges as their own rows.
const edge = ({ ui: { Text }, width }: Ctx, color: Look['color'], l: string, r: string): Unit => ({
  rows: 1,
  el: <Text color={color} wrap="truncate-end">{`${l}${'─'.repeat(Math.max(0, width - 2))}${r}`}</Text>,
})
const cardRow = ({ ui: { Box, Text } }: Ctx, color: Look['color'], u: Unit): Unit => ({
  rows: u.rows,
  focus: u.focus,
  el: (
    <Box>
      <Box width={1} flexShrink={0}><Text color={color}>{col('│', u.rows)}</Text></Box>
      <Box flexGrow={1} minWidth={0} paddingX={1}>{u.el}</Box>
      <Box width={1} flexShrink={0}><Text color={color}>{col('│', u.rows)}</Text></Box>
    </Box>
  ),
})
const card = (ctx: Ctx, n: StepNode): Unit[] => {
  const color = look(n).color

  return [
    edge(ctx, color, '╭', '╮'),
    ...[rowButton(ctx, n, ctx.width - 4, glyphLead(n)), ...fieldUnits(ctx, n, ctx.width - 4)].map(u => cardRow(ctx, color, u)),
    edge(ctx, color, '╰', '╯'),
  ]
}

const theme1 = (ctx: Ctx): Unit[] => {
  const { Box, Text } = ctx.ui
  if (ctx.pinned) {
    // Its own width: the window wraps every unit in a row Box, which would shrink the centering box to the arrow.
    const arrow: Unit = {
      rows: 1,
      el: <Box width={ctx.width} justifyContent="center"><Text color="inactive">↓</Text></Box>,
    }

    return ctx.list.flatMap((n, i) => [...(i > 0 ? [arrow] : []), ...card(ctx, n)])
  }

  return whole(
    <Box flexDirection="column">
      {ctx.list.map((n, i) => (
        <Box flexDirection="column">
          {i > 0 && (
            <Box justifyContent="center">
              <Text color="inactive">↓</Text>
            </Box>
          )}
          <Box flexDirection="column" borderStyle="round" borderColor={look(n).color} paddingX={1}>
            {rowButton(ctx, n, ctx.width - 4, glyphLead(n)).el}
            {fields(ctx, n)}
          </Box>
        </Box>
      ))}
    </Box>,
  )
}

const theme2 = (ctx: Ctx): Unit[] => {
  const { Box, Text } = ctx.ui
  const dot = (n: StepNode) => (isFailure(n) ? '○' : isOpen(n) ? '◆' : '●')
  if (ctx.pinned) {
    return ctx.list.flatMap((n, i) => {
      const last = i === ctx.list.length - 1
      // Under the dot the rail runs on through the step's rows (fields, spacing) to the next dot.
      const side = (u: Unit): Unit => ({
        rows: u.rows,
        el: (
          <Box columnGap={1}>
            <Box flexShrink={0} width={1}>{!last && <Text color="subtle">{col('│', u.rows)}</Text>}</Box>
            <Box flexGrow={1} minWidth={0} paddingLeft={2}>{u.el}</Box>
          </Box>
        ),
      })
      const first = rowButton(ctx, n, ctx.width, glyphLead(n, dot(n)))

      return [first, ...fieldUnits(ctx, n, ctx.width - 4).map(side), ...(hasFields(n) && !last ? [side(gapUnit(ctx))] : [])]
    })
  }

  return whole(
    <Box flexDirection="column">
      {ctx.list.map((n, i) => {
        const s = look(n)
        const last = i === ctx.list.length - 1

        return (
          <Box columnGap={1}>
            <Box flexDirection="column" flexShrink={0} width={1}>
              <Text color={s.color}>{dot(n)}</Text>
              {!last && (
                // The rail starts under the dot and runs into the next row, where the next dot covers its end.
                <Box position="absolute" top={1} bottom={-1} width={1} overflow="hidden">
                  <Text color="subtle">{'│\n'.repeat(40)}</Text>
                </Box>
              )}
            </Box>
            <Box flexDirection="column" flexGrow={1} minWidth={0} paddingBottom={last || !hasFields(n) ? 0 : 1}>
              {rowButton(ctx, n, ctx.width - 2, [[n.at, 'inactive'], ' ']).el}
              {hasFields(n) && (
                <Box flexDirection="column" paddingLeft={2}>{fields(ctx, n)}</Box>
              )}
            </Box>
          </Box>
        )
      })}
    </Box>,
  )
}

// Block widths for the proportion bar: every present result gets at least one cell.

const split = (counts: number[], width: number) => {
  const total = counts.reduce((a, b) => a + b, 0)
  const out = counts.map(c => (c ? Math.max(1, Math.floor((c * width) / total)) : 0))
  const biggest = out.indexOf(Math.max(...out))
  out[biggest] = (out[biggest] ?? 0) + width - out.reduce((a, b) => a + b, 0)

  return out
}

const theme3 = (ctx: Ctx): Unit[] => {
  const { Box } = ctx.ui
  const colors = ['success', 'warning', 'error', 'inactive'] as const
  const widths = split(colors.map(c => ctx.all.filter(n => barColor(n) === c).length), ctx.width)
  const bar: Unit = {
    rows: 2,
    el: (
      <Box height={1} marginTop={1}>
        {colors.map((color, i) =>
          widths[i] ? <Box width={widths[i]} height={1} backgroundColor={color} /> : null,
        )}
      </Box>
    ),
  }
  if (ctx.pinned) {
    return [
      ...(ctx.chrome === 'only' ? [] : ctx.list.flatMap(n => (hasFields(n) ? card(ctx, n) : [rowButton(ctx, n, ctx.width, glyphLead(n))]))),
      ...(ctx.chrome === 'none' ? [] : [bar]),
    ]
  }

  return [
    {
      rows: 1,
      el: (
        <Box flexDirection="column">
          {ctx.chrome !== 'only' &&
            ctx.list.map(n =>
              !hasFields(n) ? (
                rowButton(ctx, n, ctx.width, glyphLead(n)).el
              ) : (
                <Box flexDirection="column" borderStyle="round" borderColor={look(n).color} paddingX={1}>
                  {rowButton(ctx, n, ctx.width - 4, glyphLead(n)).el}
                  {fields(ctx, n)}
                </Box>
              ),
            )}
          {ctx.chrome !== 'none' && bar.el}
        </Box>
      ),
    },
  ]
}

const theme4 = (ctx: Ctx): Unit[] => {
  const { Box, Text } = ctx.ui
  // Cells are 3 wide with a 1 cell gap; the row wraps, then a blank row.
  const perLine = Math.max(1, Math.floor((ctx.width + 1) / 4))
  const cellRow: Unit = {
    rows: Math.ceil(ctx.all.length / perLine) + 1,
    el: (
      <Box flexWrap="wrap" columnGap={1} marginBottom={1}>
        {ctx.all.map(n => (
          <Box width={3} justifyContent="center" backgroundColor={barColor(n)}>
            <Text color="inverseText" weight="bold">{look(n).glyph}</Text>
          </Box>
        ))}
      </Box>
    ),
  }
  if (ctx.pinned) {
    return [
      ...(ctx.chrome === 'none' ? [] : [cellRow]),
      ...(ctx.chrome === 'only' ? [] : ctx.list).flatMap((n, i) => {
        const indent = (u: Unit): Unit => ({ rows: u.rows, el: <Box paddingLeft={2}>{u.el}</Box> })

        return [
          rowButton(ctx, n, ctx.width, glyphLead(n)),
          ...fieldUnits(ctx, n, ctx.width - 2).map(indent),
          ...(hasFields(n) && i < ctx.list.length - 1 ? [gapUnit(ctx)] : []),
        ]
      }),
    ]
  }

  return [
    {
      rows: 1,
      el: (
        <Box flexDirection="column">
          {ctx.chrome !== 'none' && cellRow.el}
          {(ctx.chrome === 'only' ? [] : ctx.list).map((n, i) => (
            <Box flexDirection="column" paddingBottom={!hasFields(n) || i === ctx.list.length - 1 ? 0 : 1}>
              {rowButton(ctx, n, ctx.width, glyphLead(n)).el}
              {hasFields(n) && (
                <Box flexDirection="column" paddingLeft={2}>{fields(ctx, n)}</Box>
              )}
            </Box>
          ))}
        </Box>
      ),
    },
  ]
}

const theme5 = (ctx: Ctx): Unit[] => {
  const { Box, Text } = ctx.ui
  const { list } = ctx
  // Under a prompt row the first step hangs from it (├─, or ╰─ when it is alone) instead of opening the tree (╭─).
  const branchOf = (i: number) =>
    ctx.rooted
      ? i === list.length - 1 ? '╰─' : '├─'
      : list.length === 1 ? '──' : i === list.length - 1 ? '╰─' : i === 0 ? '╭─' : '├─'
  if (ctx.pinned) {
    return list.flatMap((n, i) => {
      const last = i === list.length - 1
      const s = look(n)
      const row = (left: El, u: Unit): Unit => ({
        rows: u.rows,
        el: (
          <Box columnGap={1}>
            <Box width={9} flexShrink={0}>{left}</Box>
            <Box flexGrow={1} minWidth={0}>{u.el}</Box>
          </Box>
        ),
      })
      // The branch line continues under the `├` through the step's rows.
      const rail = (u: Unit) =>
        row(
          last ? <Box /> : (
            <Box marginLeft={7} width={1}><Text color="subtle">{col('│', u.rows)}</Text></Box>
          ),
          { rows: u.rows, el: <Box paddingLeft={2}>{u.el}</Box> },
        )
      const first = rowButton(ctx, n, ctx.width, [[`${n.at}  ${branchOf(i)}`, 'inactive', true], ' ', [s.glyph, s.color], ' '])

      return [first, ...fieldUnits(ctx, n, ctx.width - 12).map(rail), ...(hasFields(n) && !last ? [rail(gapUnit(ctx))] : [])]
    })
  }

  return whole(
    <Box flexDirection="column">
      {list.map((n, i) => {
        const s = look(n)
        const has = hasFields(n)
        const last = i === list.length - 1

        return (
          <Box columnGap={1}>
            <Box flexDirection="column" flexShrink={0} width={9}>
              <Text color="inactive" mono>{n.at}  {branchOf(i)}</Text>
              {has && !last && (
                <Box marginLeft={7} width={1} flexGrow={1} overflow="hidden">
                  {/* Clip to the border's left edge, as tall as the wrapped details. */}
                  <Box position="absolute" top={-1} bottom={-1} width={3} borderStyle="single" borderColor="subtle" />
                </Box>
              )}
            </Box>
            <Box flexDirection="column" flexGrow={1} minWidth={0} paddingBottom={has && !last ? 1 : 0}>
              {rowButton(ctx, n, ctx.width - 10, [[s.glyph, s.color], ' ']).el}
              {has && (
                <Box flexDirection="column" paddingLeft={2}>{fields(ctx, n)}</Box>
              )}
            </Box>
          </Box>
        )
      })}
    </Box>,
  )
}

const theme7 = (ctx: Ctx): Unit[] => {
  const { Box, Text } = ctx.ui
  const { t } = ctx
  const col1 = { width: 7, flexShrink: 0 } as const
  const labelCells = Math.max(cells(t.ok), cells(t.blocked), cells(t.deferred), cells(t.chosen), cells(t.needsDecision), cells(t.decided), cells(t.result))
  const col3 = { width: Math.max(9, labelCells + 1), flexShrink: 0 } as const
  const header = (
    <Box>
      <Box {...col1}><Text color="inactive">{t.time}</Text></Box>
      <Box flexGrow={1} minWidth={0}><Text color="inactive">{t.step}</Text></Box>
      <Box {...col3}><Text color="inactive">{t.result}</Text></Box>
    </Box>
  )
  const rule = <Text color="subtle" wrap="truncate-end">{'─'.repeat(ctx.width)}</Text>
  const mid = Math.max(1, ctx.width - 7 - col3.width)
  // The title lines as one Button over all three columns: time, title, result.
  const titleRow = (n: StepNode) =>
    lineButton(
      ctx,
      n,
      wrapLines(oneLine(n.title), mid).map((line, i): Part[] => [
        ...(i === 0 ? [<Text color="inactive">{n.at}</Text>, spaces(col1.width - cells(n.at))] : [spaces(col1.width)]),
        titleText(ctx, n, line),
        spaces(mid - cells(line)),
        i === 0 ? <Text color={tagColor(n)} weight="bold">{padCells(label(t, n), col3.width)}</Text> : spaces(col3.width),
      ]),
    )
  if (ctx.pinned) {
    return [
      ...(ctx.chrome === 'none' ? [] : [{ rows: 1, el: header, pin: true as const }, { rows: 1, el: rule, pin: true as const }]),
      ...(ctx.chrome === 'only' ? [] : ctx.list).flatMap((n, i) => {
        const row = (u: Unit): Unit => ({
          rows: u.rows,
          el: (
            <Box>
              <Box {...col1} />
              <Box flexDirection="column" flexGrow={1} minWidth={0}>{u.el}</Box>
              <Box {...col3} />
            </Box>
          ),
        })

        return [titleRow(n), ...fieldUnits(ctx, n, mid).map(row), ...(hasFields(n) && i < ctx.list.length - 1 ? [gapUnit(ctx)] : [])]
      }),
    ]
  }

  return whole(
    <Box flexDirection="column">
      {ctx.chrome !== 'none' && header}
      {ctx.chrome !== 'none' && rule}
      {(ctx.chrome === 'only' ? [] : ctx.list).map((n, i) => (
        <Box flexDirection="column" paddingBottom={!hasFields(n) || i === ctx.list.length - 1 ? 0 : 1}>
          {titleRow(n).el}
          {hasFields(n) && (
            <Box>
              <Box {...col1} />
              <Box flexDirection="column" flexGrow={1} minWidth={0}>{fields(ctx, n)}</Box>
              <Box {...col3} />
            </Box>
          )}
        </Box>
      ))}
    </Box>,
  )
}

// `s` on one line, cut with … to fit `width` cells (never through a character).
const fitCells = (s: string, width: number) => {
  const flat = oneLine(s)
  if (cells(flat) <= width) return flat
  const chars = [...flat]
  while (chars.length && cells(chars.join('')) + 1 > Math.max(1, width)) if (chars.pop() === '\uFE0F') chars.pop()

  return `${chars.join('')}…`
}

// The time column of the tree themes: HH:MM and two spaces.
const TIME_COLS = 7

// `u` beside a left column of `lead` (one copy of it per row of `u`) in the tree color.
const railed = ({ ui: { Box, Text } }: Ctx, lead: string, u: Unit): Unit => ({
  rows: u.rows,
  el: (
    <Box>
      <Box width={cells(lead)} flexShrink={0}><Text color="subtle" mono>{col(lead, u.rows)}</Text></Box>
      <Box flexGrow={1} minWidth={0}>{u.el}</Box>
    </Box>
  ),
})

// A row of the graph theme: the cells are one character each, two per lane (the lane's own character, then a space or
// a connector). A branch row opens a lane; a step row holds its status glyph in its lane's first cell. `rest` is the
// same row for the lines after the first (a wrapped title, the fields): the step's own cell is │ or a space.
export type GraphRow =
  | { kind: 'branch'; branch: string; cols: string[] }
  | { kind: 'step'; node: StepNode; lane: number; cols: string[]; rest: string[] }

// Lanes of a group of steps: no branch is lane 0 (the trunk); a branch takes the smallest free lane from 1 at its first
// step, and gives it up after its last one. Only the layout, no color: the drawing colors the cells.
export const graphRows = (steps: StepNode[]): GraphRow[] => {
  const lastOf = new Map<string, number>()
  steps.forEach((n, i) => {
    if (n.branch) lastOf.set(n.branch, i)
  })
  const held = new Map<string, number>()
  const seq: { node?: StepNode; branch?: string; lane: number }[] = []
  steps.forEach((n, i) => {
    for (const [name] of held) if ((lastOf.get(name) ?? -1) < i) held.delete(name)
    if (n.branch && !held.has(n.branch)) {
      let lane = 1
      while ([...held.values()].includes(lane)) lane++
      held.set(n.branch, lane)
      seq.push({ branch: n.branch, lane })
    }
    seq.push({ node: n, lane: n.branch ? (held.get(n.branch) as number) : 0 })
  })
  // A lane's line runs from its branch row to its branch's last step.
  const spans = seq.flatMap((r, from) =>
    r.branch === undefined ? [] : [{ lane: r.lane, from, to: seq.findLastIndex(x => x.node?.branch === r.branch) }],
  )
  const width = 2 * (Math.max(0, ...seq.map(r => r.lane)) + 1)
  const trunkAfter = (k: number) => seq.slice(k + 1).some(r => r.branch !== undefined || r.lane === 0)
  const passing = (lane: number, k: number) =>
    lane === 0 ? trunkAfter(k) : spans.some(s => s.lane === lane && s.from < k && k < s.to)

  return seq.map((r, k): GraphRow => {
    const cols: string[] = Array(width).fill(' ')
    const lanes = width / 2
    if (r.branch !== undefined) {
      // The trunk ends at its last branch row when nothing of it follows.
      cols[0] = trunkAfter(k) ? '├' : '╰'
      for (let c = 1; c < 2 * r.lane; c++) cols[c] = c % 2 === 0 && passing(c / 2, k) ? '┼' : '─'
      cols[2 * r.lane] = '╮'
      for (let j = r.lane + 1; j < lanes; j++) if (passing(j, k)) cols[2 * j] = '│'

      return { kind: 'branch', branch: r.branch, cols }
    }
    const node = r.node as StepNode
    for (let j = 0; j < lanes; j++) if (passing(j, k)) cols[2 * j] = '│'
    const rest = [...cols]
    cols[2 * r.lane] = look(node).glyph

    return { kind: 'step', node, lane: r.lane, cols, rest }
  })
}

// Cells as pieces of a title's prefix: line characters in the tree color, the status glyph (at `glyphAt`) in its own.
const cellPieces = (cols: string[], glyphAt = -1, color: Look['color'] = 'success'): Piece[] => {
  // One piece for a stretch of cells (its spaces too), so a wide graph costs few elements.
  const run = (cs: string[]): Piece[] => {
    const text = cs.join('')

    return !text ? [] : text.trim() ? [[text, 'subtle', true]] : [text]
  }

  return glyphAt < 0
    ? run(cols)
    : [...run(cols.slice(0, glyphAt)), [cols[glyphAt] as string, color], ...run(cols.slice(glyphAt + 1))]
}

// Theme 8: steps in lanes like a git graph. One line unit per row, docked or not.
const theme8 = (ctx: Ctx): Unit[] => {
  const { Text } = ctx.ui
  const rows = graphRows(ctx.list)
  const pw = TIME_COLS + (rows[0]?.cols.length ?? 0)
  // Too many lanes for the pane: this group is drawn as theme 9 draws it.
  if (2 * pw > ctx.width) return theme9(ctx)

  return rows.flatMap((r, k): Unit[] => {
    if (r.kind === 'branch') {
      return [
        {
          rows: 1,
          el: (
            <Text>
              <Text color="subtle" mono>{spaces(TIME_COLS) + r.cols.join('')}</Text>
              <Text color="inactive">{fitCells(r.branch, ctx.width - pw)}</Text>
            </Text>
          ),
        },
      ]
    }
    const n = r.node
    const rail = (u: Unit) => railed(ctx, spaces(TIME_COLS) + r.rest.join(''), u)
    const first = rowButton(
      ctx,
      n,
      ctx.width,
      [[n.at, 'inactive'], '  ', ...cellPieces(r.cols, 2 * r.lane, look(n).color)],
      [spaces(TIME_COLS), ...cellPieces(r.rest)],
    )

    return [first, ...fieldUnits(ctx, n, ctx.width - pw).map(rail), ...(hasFields(n) && k < rows.length - 1 ? [rail(gapUnit(ctx))] : [])]
  })
}

// A row of the groups theme. `lead` stands after the time column (two spaces after HH:MM): the branch characters of
// the row. `cont` is the same columns up to the title for the lines after the first (a wrapped title, the fields).
export type TreeRow =
  | { kind: 'head'; lead: string; name: string }
  | { kind: 'step'; node: StepNode; lead: string; cont: string }

// The children of a group are its trunk steps and its branches (one per name, at the first step of the name, holding
// every step of that name). `rooted`: the group hangs from a prompt row, so the first child is ├─ and not ╭─.
export const treeRows = (steps: StepNode[], rooted: boolean): TreeRow[] => {
  const children: ({ node: StepNode } | { name: string; steps: StepNode[] })[] = []
  const byName = new Map<string, StepNode[]>()
  for (const n of steps) {
    if (!n.branch) children.push({ node: n })
    else if (byName.has(n.branch)) byName.get(n.branch)?.push(n)
    else {
      const bundle = [n]
      byName.set(n.branch, bundle)
      children.push({ name: n.branch, steps: bundle })
    }
  }
  const mark = (i: number) =>
    i === children.length - 1 ? (rooted || children.length > 1 ? '╰─' : '──') : !rooted && i === 0 ? '╭─' : '├─'

  return children.flatMap((c, i): TreeRow[] => {
    const lead = mark(i)
    // The trunk runs on beside a branch that is not the last child.
    const side = i === children.length - 1 ? ' ' : '│'
    if ('node' in c) return [{ kind: 'step', node: c.node, lead, cont: `${side}    ` }]

    return [
      { kind: 'head', lead, name: c.name },
      ...c.steps.map((node, j): TreeRow => {
        const end = j === c.steps.length - 1

        return { kind: 'step', node, lead: `${side}  ${end ? '╰─' : '├─'}`, cont: `${side}  ${end ? ' ' : '│'}    ` }
      }),
    ]
  })
}

// Theme 9: theme 5's tree with the steps of a branch under a head row of its own. One line unit per row, docked or not.
const theme9 = (ctx: Ctx): Unit[] => {
  const { Text } = ctx.ui
  const rows = treeRows(ctx.list, !!ctx.rooted)

  return rows.flatMap((r, k): Unit[] => {
    if (r.kind === 'head') {
      return [
        {
          rows: 1,
          el: (
            <Text>
              <Text color="inactive" mono>{`${spaces(TIME_COLS)}${r.lead} `}</Text>
              <Text color="inactive">{fitCells(r.name, ctx.width - TIME_COLS - cells(r.lead) - 1)}</Text>
            </Text>
          ),
        },
      ]
    }
    const n = r.node
    const s = look(n)
    const pw = TIME_COLS + r.cont.length
    const rail = (u: Unit) => railed(ctx, spaces(TIME_COLS) + r.cont, u)
    const first = rowButton(
      ctx,
      n,
      ctx.width,
      [[`${n.at}  ${r.lead}`, 'inactive', true], ' ', [s.glyph, s.color], ' '],
      [[spaces(TIME_COLS) + r.cont, 'subtle', true]],
    )

    return [first, ...fieldUnits(ctx, n, ctx.width - pw).map(rail), ...(hasFields(n) && k < rows.length - 1 ? [rail(gapUnit(ctx))] : [])]
  })
}

// ---- Theme 10: a metro map. Every prompt and step is one event, drawn in time order along the map; every branch name is
// a line that runs through the whole session, and a prompt that continues earlier work sits on the lines it continues.

const METRO_COLORS = ['#7aa2f7', '#bb9af7', '#9ece6a', '#e0af68', '#f7768e', '#2ac3de']
const METRO_PLAIN = '#7dcfff'
// Widest branch name in the left column, in cells.
const METRO_NAME = 12
// What stands left of a list row's title: a space, the glyph, a space, HH:MM and a space.
const METRO_LEAD = 9
// The least cells a list row keeps for its title before its branch name gives way.
const METRO_TITLE_MIN = 8

// `lanes`: the line of each prompt: the lines it continues, or the one its first step opens; none while it has no step.
export type MetroEvent = { id: string; prompt?: PromptNode; step?: StepNode; lanes: number[] }
// `lanes`: branch names in order of first appearance ('' = no branch); `first`: the event each line starts at.
export type Metro = { lanes: string[]; first: number[]; events: MetroEvent[] }

export const metroModel = (prompts: PromptNode[], steps: StepNode[]): Metro => {
  const lanes: string[] = []
  const laneOf = (n: StepNode) => {
    const name = n.branch || ''
    const at = lanes.indexOf(name)

    return at < 0 ? lanes.push(name) - 1 : at
  }
  const first: number[] = []
  const events: MetroEvent[] = []
  for (const g of groupSteps(prompts, steps)) {
    const own = g.steps.map(laneOf)
    if (g.prompt) {
      const started = [...new Set(own)].filter(l => first[l] !== undefined).sort((a, b) => a - b)
      const lead = own[0]
      // No line of its steps has started: the prompt opens the line of its first step.
      if (!started.length && lead !== undefined) first[lead] = events.length
      events.push({ id: g.prompt.id, prompt: g.prompt, lanes: started.length ? started : lead === undefined ? [] : [lead] })
    }
    g.steps.forEach((n, i) => {
      const lane = own[i] as number
      first[lane] ??= events.length
      events.push({ id: n.id, step: n, lanes: [lane] })
    })
  }

  return { lanes, first, events }
}

// The color of each line: no branch is light blue, the named ones take the palette in order of appearance.
const metroColors = (lanes: string[]) => {
  let named = 0

  return lanes.map(name => (name ? (METRO_COLORS[named++ % METRO_COLORS.length] as string) : METRO_PLAIN))
}

// One terminal cell of the map; a wide character is its cell and an empty one after it. `key`, `id`: the press on it.
export type MetroCell = { ch: string; color?: string; bold?: true; key?: string; id?: string }

// The map as a grid of cells: the time row, the row of prompts that have no line yet, a row per line. Each event takes
// a slot of 3 cells with its mark in the middle; with more events than slots, the oldest are left out and the first
// slot holds ┄┄┄ on the lines that started before.
export const metroGrid = (m: Metro, width: number, t: Strings): MetroCell[][] => {
  const max = Math.max(1, Math.min(METRO_NAME, width - 4))
  const names = m.lanes.map(l => fitCells(l || t.noBranch, max))
  const lead = Math.max(0, ...names.map(cells)) + 1
  const colors = metroColors(m.lanes)
  const total = m.events.length
  const slots = Math.min(total, Math.max(1, Math.floor((width - lead) / 3)))
  const over = total > slots
  // The first event drawn; with `over`, slot 0 is the ┄┄┄ and the events follow from slot 1.
  const from = over ? total - (slots - 1) : 0
  const end = lead + 3 * slots
  const at = (e: number) => lead + 3 * (e - from + (over ? 1 : 0))
  const rows: MetroCell[][] = Array.from({ length: 2 + m.lanes.length }, () =>
    Array.from({ length: Math.max(width, end) }, (): MetroCell => ({ ch: ' ' })),
  )
  const put = (r: number, x: number, text: string, color?: string, bold?: true) => {
    for (const ch of text) {
      const w = cells(ch)
      ;(rows[r] as MetroCell[])[x] = { ch, ...(color ? { color } : {}), ...(bold ? { bold } : {}) }
      if (w === 2) (rows[r] as MetroCell[])[x + 1] = { ch: '', ...(color ? { color } : {}) }
      x += w
    }
  }
  m.lanes.forEach((_, j) => {
    const color = colors[j] as string
    const start = m.first[j] as number
    const drawn = start >= from
    const x0 = drawn ? at(start) : lead
    put(2 + j, x0, '─'.repeat(end - x0), color)
    if (!drawn) put(2 + j, lead, '┄┄┄', color)
    put(2 + j, 0, names[j] as string, color, true)
    // A line after the first branches off the first one, down to its own row.
    if (j > 0 && drawn) {
      put(2, x0, '┬', color)
      for (let r = 1; r < j; r++) put(2 + r, x0, '┼', color)
      put(2 + j, x0, '╰', color)
    }
  })
  let timeEnd = -1
  m.events.forEach((ev, e) => {
    if (e < from) return
    const x = at(e)
    const press = (r: number) => {
      for (let c = x; c < x + 3; c++) Object.assign(rows[r]?.[c] as MetroCell, { key: `metro:${ev.id}:${r - 2}`, id: ev.id })
    }
    if (ev.step) {
      const r = 2 + (ev.lanes[0] as number)
      put(r, x + 1, look(ev.step).glyph, look(ev.step).color, true)
      press(r)

      return
    }
    const marked = ev.lanes.length ? ev.lanes.map(l => 2 + l) : [1]
    const low = Math.min(...marked)
    const high = Math.max(...marked)
    // A prompt on lines that are not next to each other joins them.
    for (let r = low + 1; r < high; r++) if (!marked.includes(r)) put(r, x + 1, '┼', 'claude')
    for (const r of marked) {
      put(r, x + 1, '❯', 'claude', true)
      press(r)
    }
    // Its time starts one cell before its slot, so the mark is in the middle of it.
    const tx = Math.max(0, x - 1)
    const time = (ev.prompt as PromptNode).at
    if (tx > timeEnd && tx + cells(time) <= width) {
      put(0, tx, time, 'inactive')
      timeEnd = tx + cells(time)
    }
  })

  return rows
}

// One row of the grid as a unit: runs of equal style are one Text, the cells of a press are one Button.
const metroRow = (ctx: Ctx, row: MetroCell[]): Unit => {
  const { Box, Text, Button } = ctx.ui
  let last = row.length
  while (last > 0 && (row[last - 1] as MetroCell).ch === ' ' && !(row[last - 1] as MetroCell).key) last--
  const runs: MetroCell[][] = []
  for (const c of row.slice(0, last)) {
    const run = runs[runs.length - 1]
    if (run && (run[0] as MetroCell).key === c.key) run.push(c)
    else runs.push([c])
  }
  const texts = (run: MetroCell[], plain: boolean) => {
    const out: { text: string; color?: string; bold?: true }[] = []
    for (const c of run) {
      const prev = out[out.length - 1]
      if (prev && prev.color === c.color && prev.bold === c.bold) prev.text += c.ch
      else out.push({ text: c.ch, ...(c.color ? { color: c.color } : {}), ...(c.bold ? { bold: c.bold } : {}) })
    }

    return out.map(r =>
      !plain && !r.color && !r.bold ? (
        r.text
      ) : (
        <Text {...(r.color ? { color: r.color } : {})} {...(r.bold ? { weight: 'bold' as const } : {})}>{r.text}</Text>
      ),
    )
  }
  const keys: string[] = []
  const parts = runs.map(run => {
    const { key, id } = run[0] as MetroCell
    if (key !== undefined) {
      keys.push(key)

      return (
        <Button plain key={key} onPress={() => ctx.select(id as string)}>
          {texts(run, false)}
        </Button>
      )
    }
    const text = run.map(c => c.ch).join('')
    // Spaces alone are a gap of their own, so no Text has to keep them.
    if (!text.trim() && run.every(c => !c.color)) return <Box width={cells(text)} flexShrink={0} />

    return (
      <Box flexShrink={0}>
        <Text>{texts(run, true)}</Text>
      </Box>
    )
  })

  return { rows: 1, el: parts.length ? <Box>{parts}</Box> : <Box height={1} />, ...(keys.length ? { focus: keys } : {}) }
}

// The map, then the steps worth reading under it: the open and failed ones of earlier prompts, and every step of the
// latest prompt that has steps. A row ends with its branch name at the right edge.
const metro = (ctx: Ctx, prompts: PromptNode[]): Unit[] => {
  const { Box } = ctx.ui
  const model = metroModel(prompts, ctx.list)
  if (!model.events.length) return []
  const map = metroGrid(model, ctx.width, ctx.t).map(r => metroRow(ctx, r))
  if (!ctx.list.length && !prompts.length) return map
  const colors = metroColors(model.lanes)
  const colorOf = new Map(model.events.flatMap(e => (e.step ? [[e.id, colors[e.lanes[0] as number] as string] as const] : [])))
  const all = groupSteps(prompts, ctx.list)
  // The last group with steps shows them all; the groups before it only the kept ones.
  const lastWith = all.map(g => g.steps.length > 0).lastIndexOf(true)
  const { Text } = ctx.ui
  const tw = Math.max(1, ctx.width - METRO_LEAD)
  // A prompt row: space, ❯, space, time, space, then the text; a second line is indented by the lead.
  const promptUnit = (p: PromptNode) =>
    pressUnit(
      ctx,
      p.id,
      () => ctx.select(p.id),
      promptLines(p.text, ctx.width).map((line, i): Part[] => [
        ...(i === 0
          ? [' ', <Text color="claude">❯</Text>, ' ', <Text color="inactive">{p.at}</Text>, ' ']
          : [spaces(METRO_LEAD)]),
        <Text weight="bold">{line}</Text>,
        spaces(tw - cells(line)),
      ]),
    )
  const indent = (u: Unit): Unit => ({ rows: u.rows, el: <Box paddingLeft={METRO_LEAD}>{u.el}</Box> })

  const head = [...map, gapUnit(ctx)]
  const pinMap = ctx.pinned && head.length * 2 <= ctx.rows

  return [
    ...(pinMap ? head.map(u => ({ ...u, pin: true as const })) : head),
    ...all.flatMap((g, gi) => [
      ...(g.prompt ? [promptUnit(g.prompt)] : []),
      ...(gi === lastWith ? g.steps : g.steps.filter(isKept)).flatMap(n => {
      // What the title and the branch name share, less the space between them; the name keeps at least the title's minimum.
      const room = ctx.width - METRO_LEAD - tagW(ctx, n) - 1
      const max = Math.min(Math.floor(ctx.width / 3), room - METRO_TITLE_MIN)
      const tail: [string, string] | undefined =
        max < 2 ? undefined : [fitCells(n.branch || ctx.t.noBranch, max), colorOf.get(n.id) ?? METRO_PLAIN]

      return [
        rowButton(ctx, n, ctx.width, [' ', ...glyphLead(n)], undefined, tail),
        ...fieldUnits(ctx, n, ctx.width - METRO_LEAD, true).map(indent),
      ]
      }),
    ]),
  ]
}

export const UNITS: Record<number, (ctx: Ctx) => Unit[]> = {
  1: theme1,
  2: theme2,
  3: theme3,
  4: theme4,
  5: theme5,
  7: theme7,
  8: theme8,
  9: theme9,
  10: ctx => metro(ctx, []),
}

// Where a theme's once-per-list element stands when steps come in groups: above the first group, or below the last.
const CHROME_AT: Record<number, 'head' | 'foot'> = { 3: 'foot', 4: 'head', 7: 'head' }

// The list with prompts: per group a blank row (not before the first), the prompt row, then the theme's own drawing of
// that group's steps. `ctx.list` holds the steps, `prompts` the prompts to draw.
export const withPrompts = (ctx: Ctx, themeId: number, prompts: PromptNode[]): Unit[] => {
  const theme = UNITS[themeId]
  if (!theme) return []
  // The metro map draws all prompts and steps at once, not group by group.
  if (themeId === 10) return metro(ctx, prompts)
  const at = CHROME_AT[themeId]
  // Header, cells and bar belong to the steps: with none, only the prompt rows are drawn.
  const chrome = at && ctx.all.length ? theme({ ...ctx, chrome: 'only' }) : []
  const body = groupSteps(prompts, ctx.list).flatMap((g, i) => [
    ...(g.prompt ? [...(i > 0 ? [gapUnit(ctx)] : []), promptRow(ctx, g.prompt)] : []),
    ...(g.steps.length ? theme({ ...ctx, list: g.steps, chrome: 'none', rooted: !!g.prompt }) : []),
  ])

  return at === 'foot' ? [...body, ...chrome] : [...chrome, ...body]
}
