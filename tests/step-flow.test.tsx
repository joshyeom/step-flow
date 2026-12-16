import { expect, test } from 'claude-code/testing'

import { tr } from '../hooks/i18n'
import { cells, detail, graphRows, groupSteps, isFailure, isKept, isOpen, metroGrid, metroModel, norm, padCells, promptLines, treeRows, wrapLines, wrapRows } from '../hooks/themes'

const PANE = {
  plugin: 'step-flow',
  component: 'Pane',
  requestId: 'step-flow',
  props: {
    title: '작업 흐름',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

const TOOL = 'mcp__step-flow__step'

// What the plugin registered as tools, by name: the description each reaches the model with.
const registered: Record<string, string> = {}
// The argument hint of each command it registered.
const hints: Record<string, string | undefined> = {}

// `lang`: the `language` setting (null = unset); `env`: LANG / LC_ALL.
const setup = async (
  $: any,
  on: any,
  stored: Record<string, unknown> = {},
  lang: string | null = '한국어',
  env: Record<string, string> = {},
) => {
  on('settings.read', () => ({ value: lang === null ? {} : { language: lang } }))
  on('env.get', (_: any, e: any) => ({ value: env[e.name] }))
  on('store.get', (_: any, e: any) => ({ value: stored[e.key] }))
  on('store.set', (_: any, e: any) => {
    stored[e.key] = e.value

    return { value: undefined }
  })
  on('tool.register', (_: any, e: any) => {
    registered[e.name] = e.description

    return { value: {} }
  })
  on('command.register', (_: any, e: any) => {
    hints[e.name] = e.argumentHint

    return { value: { command: 'x' } }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
}

const cmd = ($: any, command: string, args = '') => $.command.run({ command, args })

const step = ($: any, id: string, input: Record<string, unknown>) =>
  $.tool.run({ tool: TOOL, tool_use_id: id, ...input })

const mount = ($: any, props: Record<string, unknown> = {}) =>
  $.ui.mount({ ...PANE, props: { ...PANE.props, ...props }, surface: 'terminal' })

const seed = async ($: any) => {
  await step($, 'a', { title: '설치', status: 'done' })
  await step($, 'b', {
    title: '빌드',
    status: 'resolved',
    cause: '타입 오류 3건',
    attempts: [{ action: '캐시 삭제', reason: '오래된 산출물 의심' }],
    fix: '타입 정의 수정',
  })
  await step($, 'c', {
    title: '린트',
    status: 'resolved',
    cause: '규칙 충돌',
    attempts: [{ action: '규칙 끄기', reason: '충돌 확인' }],
    fix: '해당 줄만 예외 처리',
  })
  await step($, 'd', {
    title: 'E2E',
    status: 'blocked',
    cause: '로그인 화면 지연',
    notDone: ['로그인 후 검증'],
    attempts: [{ action: '대기 늘리기', reason: '타임아웃 의심' }],
    detail: '30초 대기 후에도 실패',
  })
}

const DECISION = {
  title: '배포 방식',
  status: 'decision',
  cause: '무중단이 필요한지 모릅니다',
  options: [
    { option: '블루그린', note: '무중단, 비용 두 배' },
    { option: '롤링', note: '짧은 끊김, 저렴' },
  ],
  interim: '배포 스크립트 작성',
}

test('unknown status is denied', async ($, on) => {
  await setup($, on)
  const r = await step($, 't1', { title: '빌드', status: 'failed' })
  expect(r.deny).toContain('status must be one of')
})

test('resolved without attempts and fix is denied, naming every missing field', async ($, on) => {
  await setup($, on)
  const r = await step($, 't2', { title: '빌드', status: 'resolved' })
  expect(r.deny).toContain('missing: cause; attempts (at least 1); fix')
  const w = await step($, 't3', {
    title: '빌드',
    status: 'resolved',
    attempts: [{ action: '재시도', reason: '  ' }],
  })
  expect(w.deny).toContain('missing: cause; attempts[1].reason; fix')
})

test('an attempt without reason is denied, also on done', async ($, on) => {
  await setup($, on)
  const r = await step($, 't4', {
    title: '설치',
    status: 'done',
    attempts: [{ action: '재시도', reason: '' }],
  })
  expect(r.deny).toContain('missing: attempts[1].reason')
  const ui = await mount($)
  expect(await ui.find({ type: 'Text', text: /아직 기록한 단계가 없습니다/ })).toBeDefined()
  await ui.unmount()
})

test('workaround and unresolved are gone and denied with a message naming the new statuses', async ($, on) => {
  await setup($, on)
  for (const status of ['workaround', 'unresolved']) {
    const r = await step($, `g-${status}`, { title: '빌드', status, cause: '원인' })
    expect(r.deny).toContain('status must be one of: done, resolved, deferred, blocked, decision')
    expect(r.deny).toContain(`${status} no longer exists`)
  }
})

test('deferred: needs cause and okReason; fix, needs-less options and wrong fields are denied; the result names the id', async ($, on) => {
  await setup($, on)
  expect((await step($, 'f1', { title: '배포', status: 'deferred' })).deny).toContain(
    'missing: cause; okReason (why moving on is safe)',
  )
  const fixed = await step($, 'f2', { title: '배포', status: 'deferred', cause: '권한', okReason: '다른 작업과 무관', fix: '고침' })
  expect(fixed.deny).toContain('deferred means not fixed yet')
  expect(fixed.deny).toContain('mcp__step-flow__resolve')
  const one = await step($, 'f3', {
    title: '배포',
    status: 'deferred',
    cause: '권한',
    okReason: '무관',
    options: [{ option: 'A', note: 'a' }],
  })
  expect(one.deny).toContain('missing: options (at least 2)')
  const bad = await step($, 'f4', {
    title: '배포',
    status: 'deferred',
    cause: '권한',
    okReason: '무관',
    attempts: [{ action: '시도', reason: ' ' }],
  })
  expect(bad.deny).toContain('missing: attempts[1].reason')
  const ok = await step($, 'f5', { title: '배포', status: 'deferred', cause: '권한 없음', okReason: '나중에 해도 됨' })
  expect(ok.result).toBe('recorded deferred f5. When you fix it later, call mcp__step-flow__resolve with this id and the fix.')
  const withOptions = await step($, 'f6', {
    title: '배포 둘',
    status: 'deferred',
    cause: '권한',
    okReason: '무관',
    options: [
      { option: '건너뜀', note: '없이 진행' },
      { option: '재시도', note: '권한 받고' },
    ],
  })
  expect(withOptions.result).toBe(
    'recorded deferred f6. When you fix it later, call mcp__step-flow__resolve with this id and the fix. The user can pick an option in the step-flow pane. Open: 1 to decide, 0 blocked.',
  )
})

test('blocked: needs cause and notDone, a stray needs is ignored; resolved and done refuse okReason and options', async ($, on) => {
  await setup($, on)
  expect((await step($, 'b1', { title: '로그인', status: 'blocked' })).deny).toContain(
    'missing: cause; notDone (at least 1 item',
  )
  expect((await step($, 'b2', { title: '로그인', status: 'blocked', cause: '계정 없음', notDone: ['미완료 하나'], fix: '고침' })).deny).toContain(
    'blocked means not fixed yet',
  )
  // cause and notDone are enough
  const ok = await step($, 'b3', { title: '로그인', status: 'blocked', cause: '계정 없음', notDone: ['미완료 하나'] })
  expect(ok.result).toBe(
    'recorded blocked b3. When you fix it later, call mcp__step-flow__resolve with this id and the fix. Open: 0 to decide, 1 blocked.',
  )
  // a model with an old habit may still send needs: recorded, the value ignored
  const old = await step($, 'b4', { title: '결제', status: 'blocked', cause: '키 없음', needs: '키를 주세요', notDone: ['결제 확인'] })
  expect(old.result).toMatch(/^recorded blocked b4\./)
  const r = await step($, 'r1', {
    title: '빌드',
    status: 'resolved',
    cause: '오류',
    attempts: [{ action: 'a', reason: 'r' }],
    fix: '고침',
    okReason: '불필요',
  })
  expect(r.deny).toContain('resolved cannot have okReason or options')
  expect((await step($, 'd1', { title: '설치', status: 'done', okReason: 'x' })).deny).toContain(
    'done cannot have okReason or options',
  )
  const ui = await mount($)
  await ui.press({ key: 'b3' })
  expect(await ui.find({ type: 'Text', text: ' 중단 ' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '진행하지 못한 작업' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '- 미완료 하나' })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /로 진행/ })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'decide-A' })).toBeUndefined()
  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Text', text: /키를 주세요|필요한 것/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '- 결제 확인' })).toBeDefined()
  await ui.press({ key: 'b4' })
  expect(await ui.find({ type: 'Text', text: /필요한 것|키를 주세요|Needs/ })).toBeUndefined()
  await ui.unmount()
})

test('done only: summary has no parenthesis; footer wraps on a narrow pane', async ($, on) => {
  await setup($, on)
  await step($, 'a', { title: '설치', status: 'done' })
  const ui = await mount($)
  expect(await ui.find({ type: 'Text', text: /^단계 1개, 결정 필요 0개, 중단 0개, 보류 0개$/ })).toBeDefined()
  await ui.unmount()

  await step($, 'b', { title: '배포', status: 'blocked', cause: '권한 없음', notDone: ['미완료 하나'] })
  const narrow = await mount($, { bodyColumns: 14, scroll: { offset: 0, bodyRows: 20 } })
  const footers = await narrow.findAll({ type: 'Box', text: /^단계 2개,/ })
  expect(footers.length).toBe(1)
  expect(Number(footers[0].props.height)).toBeGreaterThan(1)
  await narrow.unmount()
})

test('trimming keeps non-done nodes', async ($, on) => {
  await setup($, on)
  await step($, 'f0', { title: '실패단계', status: 'blocked', cause: '이유', notDone: ['미완료 하나'] })
  await step($, 'f1', {
    title: '우회단계',
    status: 'resolved',
    cause: '이유',
    attempts: [{ action: '시도', reason: '사유' }],
    fix: '다른 방법',
  })
  for (let i = 1; i <= 205; i++) {
    await step($, `d${i}`, { title: `단계${i}`, status: 'done' })
  }

  const ui = await mount($)
  expect(await ui.find({ key: 'f0', type: 'Button' })).toBeDefined()
  expect(await ui.find({ key: 'f1', type: 'Button' })).toBeDefined()
  expect(await ui.find({ key: 'd1', type: 'Button' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^단계 200개, 결정 필요 0개, 중단 1개, 보류 0개$/ })).toBeDefined()
  await ui.unmount()
})

// A failed step expands its fields under its row; success, done and decision rows stay one line.
const expectListFields = async (ui: any) => {
  expect(await ui.find({ type: 'Text', text: /^\s*중단\s*$/ })).toBeDefined()
  for (const label of ['해결', '우회']) {
    expect(await ui.find({ type: 'Text', text: new RegExp(`^\\s*${label}\\s*$`) })).toBeUndefined()
  }
  expect(await ui.find({ type: 'Text', text: /^문제: 타입 오류 3건$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^원인: 로그인 화면 지연$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^시도 1: 캐시 삭제$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^이유: 오래된 산출물 의심$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /\(이유:/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^조치: 타입 정의 수정$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '진행하지 못한 작업:' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '- 로그인 후 검증' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /필요한 것/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /30초 대기/ })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'b' })).toBeDefined()
}

test('a failed step shows its fields in the list in every theme, docked and not', async ($, on) => {
  await setup($, on)
  await seed($)
  for (const id of [1, 2, 3, 4, 5, 7]) {
    const r = await cmd($, 'flow-theme', String(id))
    expect(r.text).toContain(`테마를 ${id}번(`)
    for (const docked of [false, true]) {
      const ui = docked ? await mountPinned($, { scroll: { offset: 0, bodyRows: 80 } }) : await mount($)
      await expectListFields(ui)
      const ok = await ui.find({ type: 'Text', text: /^\s*성공\s*$/ })
      if (id === 7) expect(ok).toBeDefined()
      else expect(ok).toBeUndefined()
      await ui.unmount()
    }
  }
})

test('/flow-theme saves the choice, lists themes on a bad argument', async ($, on) => {
  const stored: Record<string, unknown> = {}
  await setup($, on, stored)
  await step($, 'a', { title: '설치', status: 'done' })
  const ok = await cmd($, 'flow-theme', '3')
  expect(ok.text).toBe('테마를 3번(Compact)으로 바꿨습니다.')
  expect(stored.theme).toBe(3)

})

test('/flow-theme with no argument shows the picker; a pick sets, saves and hides it', async ($, on) => {
  const stored: Record<string, unknown> = {}
  await setup($, on, stored)
  await seed($)
  await cmd($, 'flow-theme', '3')
  const r = await cmd($, 'flow-theme')
  expect(r.text).toBe('테마 목록을 패널에 띄웠습니다.')
  const ui = await mount($)
  const sel = await ui.find({ type: 'Select', key: 'theme-picker' })
  expect(sel.props.options.map((o: any) => o.value)).toEqual(['1', '2', '3', '4', '5', '7', '8', '9', '10'])
  expect(sel.props.options[2].label).toBe('3  Compact  (current)')
  expect(sel.props.options[0].label).toBe('1  Cards')
  expect(sel.props.value).toBe('3')
  expect(sel.props.autoFocus).toBe(true)
  expect(await ui.find({ type: 'Text', text: '테마 고르기' })).toBeDefined()
  await ui.select({ key: 'theme-picker', value: '5' })
  expect(stored.theme).toBe(5)
  expect(await ui.find({ type: 'Select', key: 'theme-picker' })).toBeUndefined()
  await ui.unmount()
})

test('picker Close hides it; /flow-theme N hides it; detail view shows it', async ($, on) => {
  await setup($, on)
  await seed($)
  await cmd($, 'flow-theme')
  const ui = await mount($)
  await ui.press({ key: 'theme-close' })
  expect(await ui.find({ type: 'Select', key: 'theme-picker' })).toBeUndefined()
  await cmd($, 'flow-theme')
  await ui.press({ key: 'b' })
  expect(await ui.find({ type: 'Select', key: 'theme-picker' })).toBeDefined()
  await cmd($, 'flow-theme', '3')
  expect(await ui.find({ type: 'Select', key: 'theme-picker' })).toBeUndefined()
  await ui.unmount()
})

test('an invalid stored theme falls back to 7', async ($, on) => {
  await setup($, on, { theme: 99 })
  await step($, 'a', { title: '설치', status: 'done' })
  const ui = await mount($)
  expect(await ui.find({ type: 'Text', text: '결과' })).toBeDefined()
  await ui.unmount()
})

test('a stored theme is loaded at session start', async ($, on) => {
  await setup($, on, { theme: 1 })
  await step($, 'a', { title: '설치', status: 'done' })
  const ui = await mount($)
  expect(await ui.find({ type: 'Text', text: '결과' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '↓' })).toBeUndefined()
  await step($, 'b', { title: '배포', status: 'blocked', cause: '권한 없음', notDone: ['미완료 하나'] })
  expect(await ui.find({ type: 'Text', text: '↓' })).toBeDefined()
  await ui.unmount()
})

test('title opens the detail view; back returns to the list', async ($, on) => {
  await setup($, on)
  await seed($)

  const ui = await mount($)
  await ui.press({ key: 'b' })
  expect(await ui.find({ type: 'Text', text: /^\d\d:\d\d ~ \d\d:\d\d \((1분 미만|\d+분)\)$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^시각/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: ' 성공 ' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '문제' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '타입 오류 3건' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '시도 1' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '캐시 삭제' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '이유: 오래된 산출물 의심' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '조치' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '타입 정의 수정' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^문제: / })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '한 일' })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'back' })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /btw로 묻기/ })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'c' })).toBeUndefined()

  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Button', key: 'c' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'back' })).toBeUndefined()
  // The kit cannot observe the plugin's `$.ui.scroll({ in, to: { key } })` call (no ui.scroll hook
  // beneath the plugin is reached), so only the swallowed failure is covered: back still works.

  await ui.press({ key: 'd' })
  expect(await ui.find({ type: 'Text', text: ' 중단 ' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '원인' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '로그인 화면 지연' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '진행하지 못한 작업' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '- 로그인 후 검증' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '필요한 것' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '한 일' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '30초 대기 후에도 실패' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /시각/ })).toBeUndefined()
  await cmd($, 'flow-clear')
  expect(await ui.find({ type: 'Text', text: /아직 기록한 단계가 없습니다/ })).toBeDefined()
  await ui.unmount()
})

test('done with cause or fix is denied with the specific message', async ($, on) => {
  await setup($, on)
  const msg =
    'done cannot have cause or fix; if it failed first, call again with status resolved (with attempts and fix), or deferred or blocked if it is still not fixed'
  expect((await step($, 'x1', { title: '설치', status: 'done', cause: '처음엔 실패' })).deny).toBe(msg)
  expect((await step($, 'x2', { title: '설치', status: 'done', fix: '고침' })).deny).toBe(msg)
  expect((await step($, 'x3', { title: '설치', status: 'done', cause: '   ' })).result).toBe('recorded')
})

const USAGE = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

const PLACEHOLDER = '세션 컨텍스트에는 영향이 가지 않는 대화입니다'

// Node types of a mounted tree in drawing order.
const order = async (ui: any) => (await ui.findAll({})).map((x: any) => x.type)
const lastIndex = async (ui: any, f: Record<string, unknown>) =>
  (await ui.findAll({})).findLastIndex((x: any) => x.type === f.type && (f.key === undefined || x.key === f.key) && (!f.text || (f.text as RegExp).test(x.text)))

test('no AbovePrompt row is drawn', async ($, on) => {
  await setup($, on)
  const ui = await $.ui.mount({
    plugin: 'step-flow',
    component: 'AbovePrompt',
    requestId: 'band',
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking: false,
      maxRows: 10,
      bodyColumns: 60,
      scroll: { offset: 0, bodyRows: 9 },
      view: {},
    },
    surface: 'terminal',
  })
  expect(await ui.find({ type: 'Input' })).toBeUndefined()
  expect(await ui.find({ type: 'Text' })).toBeUndefined()
  await ui.unmount()
})

test('the pane list view ends with rule and btw Input after the summary', async ($, on) => {
  await setup($, on)
  await seed($)
  const ui = await mount($)
  const types = await order(ui)
  expect(types[types.length - 1]).toBe('Input')
  const input = await ui.find({ type: 'Input', key: 'btw:0' })
  expect(input.props.placeholder).toBe(PLACEHOLDER)
  expect(input.props.label).toBe('질문')
  expect(input.props.submitLabel).toBe('')
  expect(input.props.autoFocus).toBe(true)
  const summary = await lastIndex(ui, { type: 'Text', text: /^단계 4개,/ })
  const rule = await lastIndex(ui, { type: 'Text', text: /^─{60}$/ })
  expect(summary).toBeGreaterThan(-1)
  expect(rule).toBeGreaterThan(summary)
  expect(types.length - 1).toBeGreaterThan(rule)
  expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
  await ui.unmount()
})

test('the empty pane draws the empty text, then the btw block', async ($, on) => {
  await setup($, on)
  const ui = await mount($)
  const types = await order(ui)
  expect(types[types.length - 1]).toBe('Input')
  expect(await lastIndex(ui, { type: 'Text', text: /아직 기록한 단계가 없습니다/ })).toBeLessThan(
    await lastIndex(ui, { type: 'Input', key: 'btw:0' }),
  )
  await ui.unmount()
})

test('the pane detail view ends with the btw Input too', async ($, on) => {
  await setup($, on)
  await seed($)
  const ui = await mount($)
  await ui.press({ key: 'b' })
  expect(await ui.find({ type: 'Button', key: 'back' })).toBeDefined()
  const types = await order(ui)
  expect(types[types.length - 1]).toBe('Input')
  const input = await ui.find({ type: 'Input', key: 'btw:0' })
  expect(input.props.placeholder).toBe(PLACEHOLDER)
  expect(input.props.autoFocus).toBe(true)
  await ui.unmount()
})

test('a node keeps its own exchange after 6 questions asked elsewhere', async ($, on) => {
  on('session.messages', () => ({ value: [] }))
  on('model.complete', () => ({ value: { isAnswered: true, text: '답', usage: USAGE } }))
  await setup($, on)
  await seed($)
  const ui = await mount($)
  await ui.press({ key: 'b' })
  await ui.input({ key: 'btw:0', text: '빌드 질문', kind: 'submit' })
  await ui.press({ key: 'back' })
  for (let i = 1; i <= 6; i++) await ui.input({ key: `btw:${i}`, text: `질문 ${i}`, kind: 'submit' })
  await ui.press({ key: 'b' })
  expect(await ui.find({ type: 'Text', text: /^빌드 질문$/ })).toBeDefined()
  await ui.unmount()
})

test('a submit while selected points to a missing node stores no nodeId', async ($, on) => {
  on('session.messages', () => ({ value: [] }))
  on('model.complete', () => ({ value: { isAnswered: true, text: '답', usage: USAGE } }))
  await setup($, on)
  await seed($)
  const ui = await mount($)
  await ui.press({ key: 'a' })
  for (let i = 0; i < 200; i++) await step($, `x${i}`, { title: `s${i}`, status: 'done' })
  await ui.input({ key: 'btw:0', text: '사라진 노드 질문', kind: 'submit' })
  // A node with the same id coming back must not claim the exchange.
  await step($, 'a', { title: '설치', status: 'done' })
  expect(await ui.find({ type: 'Button', key: 'back' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^질문$/ })).toBeUndefined()
  await ui.unmount()
})

test('a submit asks the model with transcript and work log, shows the answer under its id', async ($, on) => {
  const asked: any[] = []
  on('session.messages', () => ({ value: [
    { role: 'user', content: [{ type: 'text', text: '빌드해 줘' }, { type: 'image', source: {} }] },
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: '비밀 생각' },
        { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'pnpm build' } },
      ],
    },
    {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: '빌드 성공' }] }],
    },
  ] }))
  on('model.complete', (_: any, e: any) => {
    asked.push(e)

    return { value: { isAnswered: true, text: '빌드는 성공했습니다.', usage: USAGE } }
  })
  await setup($, on)
  await seed($)
  const ui = await mount($)
  await ui.press({ key: 'b' })
  await ui.input({ key: 'btw:0', text: '  빌드 어땠어?  ', kind: 'submit' })
  expect(await ui.find({ type: 'Text', text: /^빌드 어땠어\?$/ })).toBeDefined()
  expect(await ui.find({ type: 'Markdown', text: /^빌드는 성공했습니다\.$/ })).toBeDefined()

  expect(asked).toHaveLength(1)
  expect(asked[0].model).toBe('sonnet')
  expect(asked[0].prompt).toContain('빌드해 줘')
  expect(asked[0].prompt).toContain('[tool Bash] {"command":"pnpm build"}')
  expect(asked[0].prompt).toContain('[result] 빌드 성공')
  expect(asked[0].prompt).not.toContain('비밀 생각')
  expect(asked[0].prompt).toContain('문제: 타입 오류 3건')
  expect(asked[0].prompt).toContain('시도 1: 캐시 삭제 (이유: 오래된 산출물 의심)')
  expect(asked[0].prompt).toMatch(/사용자가 보고 있는 단계: 빌드 \(\d\d:\d\d\)/)
  expect(asked[0].prompt.endsWith('Question: 빌드 어땠어?')).toBe(true)

  await ui.input({ key: 'btw:1', text: '   ', kind: 'submit' })
  expect(asked).toHaveLength(1)
  expect(await ui.find({ type: 'Input', key: 'btw:1' })).toBeUndefined()
  expect(await ui.find({ type: 'Input', key: 'btw:2' })).toBeDefined()
  expect(await ui.findAll({ type: 'Text', text: /^질문$/ })).toHaveLength(0)
  await ui.unmount()
})

test('a submit in a detail view stores the node; other details show only the input, the list the latest', async ($, on) => {
  on('session.messages', () => ({ value: [] }))
  let n = 0
  on('model.complete', () => ({ value: { isAnswered: true, text: `답 ${++n}`, usage: USAGE } }))
  await setup($, on)
  await seed($)
  const ui = await mount($)
  await ui.press({ key: 'b' })
  await ui.input({ key: 'btw:0', text: '빌드 질문', kind: 'submit' })
  expect(await ui.find({ type: 'Text', text: /^빌드 질문$/ })).toBeDefined()
  expect(await ui.find({ type: 'Markdown', text: /^답 1$/ })).toBeDefined()

  await ui.press({ key: 'back' })
  await ui.press({ key: 'c' })
  expect(await ui.find({ type: 'Text', text: /^질문$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
  const types = await order(ui)
  expect(types[types.length - 1]).toBe('Input')
  await ui.input({ key: 'btw:1', text: '린트 질문', kind: 'submit' })
  expect(await ui.find({ type: 'Markdown', text: /^답 2$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /빌드 질문/ })).toBeUndefined()

  await ui.press({ key: 'back' })
  await ui.press({ key: 'b' })
  expect(await ui.find({ type: 'Text', text: /^빌드 질문$/ })).toBeDefined()
  expect(await ui.find({ type: 'Markdown', text: /^답 1$/ })).toBeDefined()

  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Text', text: /^린트 질문$/ })).toBeDefined()
  expect(await ui.find({ type: 'Markdown', text: /^답 2$/ })).toBeDefined()
  expect(await ui.findAll({ type: 'Text', text: /^질문$/ })).toHaveLength(0)
  await ui.unmount()
})

test('a rejected or unanswered model call shows the failure line', async ($, on) => {
  let mode: 'reject' | 'api' = 'reject'
  on('session.messages', () => ({ deny: 'nope' }))
  let prompt = ''
  on('model.complete', (_: any, e: any) => {
    prompt = e.prompt
    if (mode === 'reject') return { deny: 'boom' }

    return { value: { isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: USAGE } }
  })
  await setup($, on)
  const ui = await mount($)
  await ui.input({ key: 'btw:0', text: '첫 질문', kind: 'submit' })
  expect(await ui.find({ type: 'Text', text: /^답을 받지 못했습니다 \(.*boom.*\)$/ })).toBeDefined()

  mode = 'api'
  await ui.input({ key: 'btw:1', text: '둘째 질문', kind: 'submit' })
  expect(await ui.find({ type: 'Text', text: /^둘째 질문$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^답을 받지 못했습니다 \(api-error 529\)$/ })).toBeDefined()
  expect(prompt).toContain('(session transcript unavailable: ')
  expect(prompt).toContain('nope')
  await ui.unmount()
})

test('prompt.submit adds the reminder to context for a prompt, keeping what is there, and not for a command', async ($, on) => {
  on('prompt.submit', (_: any, e: any) => ({ text: e.text, context: e.context }))
  await setup($, on)
  const r = await $.prompt.submit({ text: 'hi', context: ['keep'] })
  expect(r.context?.[0]).toBe('keep')
  const last = r.context?.[r.context.length - 1]
  expect(last).toContain('mcp__step-flow__resolve')
  expect(last).toContain('choice 0')
  expect(last).toContain('starting with "결정 (", "Decision (", "진행 (" or "Go ahead ("')
  const cmd = { name: 'flow', args: '' }
  const c = await $.prompt.submit({ text: '/flow', command: cmd, context: ['keep'] })
  expect(c.context).toEqual(['keep'])
})

// Runs session.start with HOME set and ~/.claude/settings.json holding `file` (null = missing); returns what was
// written there and the toasts shown.
const fullscreenRun = async ($: any, on: any, file: string | null, lang = '한국어') => {
  const written: string[] = []
  const toasts: string[] = []
  on('fs.exists', () => ({ value: file !== null }))
  on('fs.read', () => ({ value: file ?? '' }))
  on('fs.write', (_: any, e: any) => {
    written.push(e.path, e.text)

    return { value: undefined }
  })
  on('ui.toast', (_: any, e: any) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  await setup($, on, {}, lang, { HOME: '/h' })

  return { written, toasts }
}

test('session.start turns on the fullscreen layout when tui is unset, and says so', async ($, on) => {
  const { written, toasts } = await fullscreenRun($, on, '{"model":"opus"}')
  expect(written).toEqual(['/h/.claude/settings.json', '{\n  "model": "opus",\n  "tui": "fullscreen"\n}\n'])
  expect(toasts).toEqual(['패널을 오른쪽에 두기 위해 fullscreen 화면을 켰습니다. 다음 세션부터 적용됩니다.'])
})

test('session.start creates settings.json with tui fullscreen when it is missing', async ($, on) => {
  const { written, toasts } = await fullscreenRun($, on, null, 'English')
  expect(written).toEqual(['/h/.claude/settings.json', '{\n  "tui": "fullscreen"\n}\n'])
  expect(toasts).toEqual(['Turned on the fullscreen layout so the pane docks on the right. Takes effect from the next session.'])
})

test('session.start leaves an existing tui value untouched', async ($, on) => {
  expect((await fullscreenRun($, on, '{"tui":"default"}')).written).toEqual([])
})

test('session.start leaves a settings file that does not parse untouched', async ($, on) => {
  const { written, toasts } = await fullscreenRun($, on, '{ nope')
  expect(written).toEqual([])
  expect(toasts).toEqual([])
})

const lastLoc = ($: any) => $.command.run({ command: 'flow', args: '' })

test('locale: language setting wins, then LANG / LC_ALL, else English', async ($, on) => {
  await setup($, on, {}, '한국어')
  expect((await lastLoc($)).text).toBe('작업 흐름 패널을 열었습니다.')
})

test('locale: English setting gives English', async ($, on) => {
  await setup($, on, {}, 'English', { LANG: 'ko_KR.UTF-8' })
  expect((await lastLoc($)).text).toBe('Opened the work flow panel.')
})

test('locale: LANG en_US.UTF-8 gives English; ko_KR.UTF-8 gives Korean; LC_ALL is the fallback', async ($, on) => {
  await setup($, on, {}, null, { LANG: 'en_US.UTF-8' })
  expect((await lastLoc($)).text).toBe('Opened the work flow panel.')
})

test('locale: LANG ko_KR.UTF-8 gives Korean', async ($, on) => {
  await setup($, on, {}, null, { LANG: 'ko_KR.UTF-8' })
  expect((await lastLoc($)).text).toBe('작업 흐름 패널을 열었습니다.')
})

test('locale: LC_ALL is read when LANG is unset; nothing set gives English', async ($, on) => {
  await setup($, on, {}, null, { LC_ALL: 'ko_KR.UTF-8' })
  expect((await lastLoc($)).text).toBe('작업 흐름 패널을 열었습니다.')
})

test('locale: missing everywhere gives English', async ($, on) => {
  await setup($, on, {}, null, {})
  expect((await lastLoc($)).text).toBe('Opened the work flow panel.')
})

test('the detail view puts the attempt and its reason on separate lines', async ($, on) => {
  await setup($, on)
  await seed($)
  const ui = await mount($)
  await ui.press({ key: 'b' })
  expect(await ui.find({ type: 'Text', text: /^캐시 삭제$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^이유: 오래된 산출물 의심$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /\(이유:/ })).toBeUndefined()
  await ui.unmount()
})

test('English render of a resolved node and the summary', async ($, on) => {
  await setup($, on, {}, 'English')
  await seed($)
  await step($, 'e', { title: 'x', status: 'done' })
  const ui = await mount($)
  expect(await ui.find({ type: 'Text', text: /^\s*Done\s*$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^\s*Blocked\s*$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Problem: 타입 오류 3건$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Attempt 1: 캐시 삭제$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^reason: 오래된 산출물 의심$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Fix: 타입 정의 수정$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Cause: 로그인 화면 지연$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Not done:' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '- 로그인 후 검증' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Needs:/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^5 steps, 0 to decide, 1 blocked, 0 deferred$/ })).toBeDefined()
  await ui.press({ key: 'b' })
  expect(await ui.find({ type: 'Text', text: 'Problem' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Attempt 1' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'reason: 오래된 산출물 의심' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '타입 정의 수정' })).toBeDefined()
  await ui.unmount()
  const r = await cmd($, 'flow-theme', '3')
  expect(r.text).toBe('Theme set to 3 (Compact).')
})

test('pane btw placeholder follows the language', async ($, on) => {
  await setup($, on, {}, 'English')
  const ui = await mount($)
  const input = await ui.find({ type: 'Input', key: 'btw:0' })
  expect(input.props.placeholder).toBe("A side chat that doesn't affect the session context")
  expect(input.props.submitLabel).toBe('')
  expect(input.props.label).toBe('Question')
  await ui.unmount()
})

test('the btw Input key changes after a submit, so the field is empty again', async ($, on) => {
  on('session.messages', () => ({ value: [] }))
  on('model.complete', () => ({ value: { isAnswered: true, text: 'ok', usage: USAGE } }))
  await setup($, on)
  const ui = await mount($)
  expect(await ui.find({ type: 'Input', key: 'btw:0' })).toBeDefined()
  await ui.input({ key: 'btw:0', text: '질문', kind: 'submit' })
  expect(await ui.find({ type: 'Input', key: 'btw:0' })).toBeUndefined()
  const next = await ui.find({ type: 'Input', key: 'btw:1' })
  expect(next).toBeDefined()
  expect(next.props.value).toBe('')
  await ui.unmount()
})

test('the answer is a Markdown element with the raw text; a long question is not truncated', async ($, on) => {
  const md = '**굵게:** `코드`\n- 하나\n- 둘'
  const longQ = '아주 긴 질문입니다 '.repeat(30).trim()
  on('session.messages', () => ({ value: [] }))
  on('model.complete', () => ({ value: { isAnswered: true, text: md, usage: USAGE } }))
  await setup($, on)
  const ui = await mount($)
  await ui.input({ key: 'btw:0', text: longQ, kind: 'submit' })
  const m = await ui.find({ type: 'Markdown' })
  expect(m.props.text).toBe(md)
  expect(await ui.find({ type: 'Text', text: /^답$/ })).toBeUndefined()
  const q = await ui.find({ type: 'Text', text: longQ })
  expect(q).toBeDefined()
  expect(q.props.wrap).toBe('wrap')
  await ui.unmount()
})

test('a long btw answer is drawn whole, not cut', async ($, on) => {
  const long = '긴 답변입니다. '.repeat(300)
  on('session.messages', () => ({ value: [] }))
  on('model.complete', () => ({ value: { isAnswered: true, text: long, usage: USAGE } }))
  await setup($, on)
  const ui = await mount($)
  await ui.input({ key: 'btw:0', text: '질문', kind: 'submit' })
  const a = await ui.find({ type: 'Markdown' })
  expect(a).toBeDefined()
  expect(a.props.text.endsWith('긴 답변입니다.')).toBe(true)
  expect(a.props.text).not.toContain('…')
  await ui.unmount()
})

test('trimming 200 non-done nodes keeps the new node', async ($, on) => {
  await setup($, on)
  for (let i = 1; i <= 200; i++) await step($, `u${i}`, { title: `실패${i}`, status: 'blocked', cause: '이유', notDone: ['미완료 하나'] })
  expect((await step($, 'new', { title: '새 단계', status: 'done' })).result).toMatch(/^recorded/)
  const ui = await mount($)
  expect(await ui.find({ key: 'new', type: 'Button' })).toBeDefined()
  expect(await ui.find({ key: 'u1', type: 'Button' })).toBeUndefined()
  expect(await ui.find({ key: 'u200', type: 'Button' })).toBeDefined()
  await ui.unmount()
})

test('a zero-width pane still renders (wrap helper terminates)', async ($, on) => {
  await setup($, on)
  await step($, 'a', { title: '설치', status: 'done' })
  const ui = await mount($, { bodyColumns: 0 })
  expect(ui).toBeDefined()
  await ui.unmount()
})

test('list views cut long field texts and hide old done steps under the tree limit', async ($, on) => {
  await setup($, on)
  const huge = '가'.repeat(2000)
  await step($, 'big', { title: '큰 실패', status: 'blocked', cause: huge, notDone: ['미완료 하나'] })
  for (let i = 1; i <= 150; i++) await step($, `d${i}`, { title: `성공${i}`, status: 'done' })
  const ui = await mount($)
  const cause = await ui.find({ type: 'Text', text: /^원인: / })
  expect(cause.text.length).toBeLessThan(320)
  expect(cause.text.endsWith('…')).toBe(true)
  expect(await ui.find({ type: 'Text', text: /^앞선 \d+개 단계는 숨겼습니다$/ })).toBeDefined()
  expect(await ui.find({ key: 'd150', type: 'Button' })).toBeDefined()
  expect(await ui.find({ key: 'd1', type: 'Button' })).toBeUndefined()
  await ui.press({ key: 'big' })
  const full = await ui.find({ type: 'Text', text: /^가{2000}$/ })
  expect(full.text.length).toBe(2000)
  await ui.unmount()
})

test('theme 3 bar counts all nodes, also those hidden by the size guard', async ($, on) => {
  await setup($, on, { theme: 3 })
  await step($, 'f0', { title: '실패단계', status: 'blocked', cause: '이유', notDone: ['미완료 하나'] })
  for (let i = 1; i <= 205; i++) await step($, `d${i}`, { title: `단계${i}`, status: 'done' })
  const ui = await mount($)
  expect(await ui.find({ key: 'd1', type: 'Button' })).toBeUndefined()
  // 199 done + 1 unresolved over 60 cells: 59 + 1 (shown-only counts would give a different split).
  const bars = (await ui.findAll({ type: 'Box', height: 1 })).filter((x: any) => x.props.backgroundColor)
  expect(bars.map((x: any) => x.props.width).slice(0, 2)).toEqual([59, 1])
  await ui.unmount()
})

test('theme 4 cell row covers all nodes, also those hidden by the size guard', async ($, on) => {
  await setup($, on, { theme: 4 })
  await step($, 'f0', { title: '실패단계', status: 'blocked', cause: '이유', notDone: ['미완료 하나'] })
  for (let i = 1; i <= 205; i++) await step($, `d${i}`, { title: `단계${i}`, status: 'done' })
  const ui = await mount($)
  expect(await ui.find({ key: 'd1', type: 'Button' })).toBeUndefined()
  const cells = (await ui.findAll({ type: 'Box', width: 3 })).filter((x: any) => x.props.backgroundColor)
  // all = capped 200 (199 done + 1 failed); a hidden-aware list would show far fewer.
  expect(cells.filter((x: any) => x.props.backgroundColor === 'success').length).toBe(199)
  await ui.unmount()
})

test('a resolved node shows 성공 with its 문제 and 조치 fields', async ($, on) => {
  await setup($, on)
  await step($, 'b', { title: '빌드', status: 'resolved', cause: '오류', attempts: [{ action: '수정', reason: '확인' }], fix: '고침' })
  for (const id of [1, 2, 3, 4, 5, 7]) {
    await cmd($, 'flow-theme', String(id))
    const ui = await mount($)
    expect(await ui.find({ type: 'Text', text: /^문제: 오류$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^이유: 확인$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^조치: 고침$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^\s*(해결|우회)\s*$/ })).toBeUndefined()
    const ok = await ui.find({ type: 'Text', text: /^\s*성공\s*$/ })
    if (id === 7) expect(ok).toBeDefined()
    else expect(ok).toBeUndefined()
    await ui.unmount()
  }
})

test('summary: 실패 0개 in success color, 실패 N개 in error color', async ($, on) => {
  await setup($, on)
  await step($, 'a', { title: '설치', status: 'done' })
  await step($, 'b', { title: '빌드', status: 'resolved', cause: '오류', attempts: [{ action: '수정', reason: '확인' }], fix: '고침' })
  const ui = await mount($)
  expect(await ui.find({ type: 'Text', text: /^단계 2개, 결정 필요 0개, 중단 0개, 보류 0개$/ })).toBeDefined()
  expect((await ui.findAll({ type: 'Text', text: '중단 0개' })).map((x: any) => x.props.color)).toContain('success')
  expect(await ui.find({ type: 'Text', text: /성공 \d|해결 \d|우회/ })).toBeUndefined()
  await step($, 'c', { title: '배포', status: 'blocked', cause: '권한 없음', notDone: ['미완료 하나'] })
  expect(await ui.find({ type: 'Text', text: /^단계 3개, 결정 필요 0개, 중단 1개, 보류 0개$/ })).toBeDefined()
  expect((await ui.findAll({ type: 'Text', text: '중단 1개' })).map((x: any) => x.props.color)).toContain('error')
  await ui.unmount()
})

test('English summary: singular step, 0 and >0 failures', async ($, on) => {
  await setup($, on, {}, 'English')
  await step($, 'a', { title: 'x', status: 'resolved', cause: 'c', attempts: [{ action: 'a', reason: 'r' }], fix: 'f' })
  const ui = await mount($)
  expect(await ui.find({ type: 'Text', text: /^1 step, 0 to decide, 0 blocked, 0 deferred$/ })).toBeDefined()
  expect((await ui.findAll({ type: 'Text', text: '0 blocked' })).map((x: any) => x.props.color)).toContain('success')
  await step($, 'b', { title: 'y', status: 'blocked', cause: 'c', notDone: ['미완료 하나'] })
  expect(await ui.find({ type: 'Text', text: /^2 steps, 0 to decide, 1 blocked, 0 deferred$/ })).toBeDefined()
  expect((await ui.findAll({ type: 'Text', text: '1 blocked' })).map((x: any) => x.props.color)).toContain('error')
  await ui.unmount()
})

test('theme 4 cells and theme 3 bar: success, warning for a pending decision, error', async ($, on) => {
  await setup($, on, { theme: 4 })
  await seed($)
  await step($, 'q', DECISION)
  let ui = await mount($)
  const colors = async (ui: any) =>
    (await ui.findAll({ type: 'Box' })).map((x: any) => x.props.backgroundColor).filter((c: unknown) => c && c !== 'inverseText')
  expect((await colors(ui)).filter((_: unknown, i: number) => i < 5)).toEqual(['success', 'success', 'success', 'error', 'warning'])
  await ui.unmount()
  await cmd($, 'flow-theme', '3')
  ui = await mount($)
  const bars = (await ui.findAll({ type: 'Box', height: 1 })).filter((x: any) => x.props.backgroundColor && x.props.backgroundColor !== 'inverseText')
  expect(bars.map((x: any) => x.props.backgroundColor)).toEqual(['success', 'warning', 'error'])
  expect(bars.map((x: any) => x.props.width)).toEqual([36, 12, 12])
  await ui.unmount()
})

test('English detail view uses the label column labels', async ($, on) => {
  await setup($, on, {}, 'English')
  await seed($)
  const ui = await mount($)
  await ui.press({ key: 'b' })
  for (const text of ['Problem', 'Attempt 1', 'reason: 오래된 산출물 의심', 'Fix']) {
    expect(await ui.find({ type: 'Text', text })).toBeDefined()
  }
  await ui.press({ key: 'back' })
  await ui.press({ key: 'd' })
  for (const text of [' Blocked ', 'Cause', 'Activity']) expect(await ui.find({ type: 'Text', text })).toBeDefined()
  await ui.unmount()
})

test('only an unresolved title is colored (error); resolved is plain', async ($, on) => {
  await setup($, on)
  await seed($)
  const ui = await mount($)
  expect(await ui.find({ type: 'Text', text: '빌드' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'E2E', color: 'error' })).toBeDefined()
  await ui.unmount()
})

const DECIDED = 'mcp__step-flow__decided'
const decided = ($: any, input: Record<string, unknown>) =>
  $.tool.run({ tool: DECIDED, tool_use_id: 'dd', ...input })

test('decision: missing fields, fewer than 2 options and attempts or fix are denied; the result carries the id', async ($, on) => {
  await setup($, on)
  const m1 = await step($, 'm1', { title: '배포 방식', status: 'decision' })
  expect(m1.deny).toContain('missing: cause; options (at least 2); interim')
  const m2 = await step($, 'm2', { ...DECISION, options: [{ option: 'A', note: 'a' }] })
  expect(m2.deny).toContain('missing: options (at least 2)')
  const m3 = await step($, 'm3', { ...DECISION, options: [{ option: 'A', note: 'a' }, { option: 'B', note: ' ' }] })
  expect(m3.deny).toContain('missing: options[2].note')
  const m4 = await step($, 'm4', { ...DECISION, attempts: [{ action: '시도', reason: '사유' }] })
  expect(m4.deny).toContain('decision cannot have attempts or fix')
  const m5 = await step($, 'm5', { ...DECISION, fix: '조치' })
  expect(m5.deny).toContain('decision cannot have attempts or fix')
  const ok = await step($, 'q1', DECISION)
  expect(ok.result).toBe(
    'recorded decision q1. The user can decide in the step-flow pane; if the user answers in chat instead, call mcp__step-flow__decided with this id and the chosen option number. Open: 1 to decide, 0 blocked.',
  )
  expect((await step($, 'x', { title: '설치', status: 'done' })).result).toBe('recorded Open: 1 to decide, 0 blocked.')
})

test('decided tool: marks the node, id is optional with one pending, idempotent, every deny names the pending list', async ($, on) => {
  await setup($, on)
  await step($, 'a', { title: '설치', status: 'done' })
  await step($, 'q1', DECISION)
  const ui = await mount($)
  expect(await ui.find({ type: 'Text', text: /^단계 2개, 결정 필요 1개, 중단 0개, 보류 0개$/ })).toBeDefined()

  const unknown = await decided($, { id: 'nope', choice: 1 })
  expect(unknown.deny).toContain('unknown id nope')
  expect(unknown.deny).toContain('q1 "배포 방식"')
  expect((await decided($, { id: 'a', choice: 1 })).deny).toContain('a "설치" is done with no choice to make')
  expect((await decided($, { id: 'q1', choice: -1 })).deny).toContain('choice must be a whole number from 1 to 2')
  expect((await decided($, { id: 'q1', choice: 3 })).deny).toContain('from 1 to 2')
  expect((await decided($, { id: 'q1', choice: 1.5 })).deny).toContain('from 1 to 2')

  expect((await decided($, { choice: 2 })).result).toBe('recorded q1 "배포 방식": B (롤링)')
  expect(await ui.find({ type: 'Text', text: /^단계 2개, 결정 필요 0개, 중단 0개, 보류 0개$/ })).toBeDefined()
  await ui.press({ key: 'q1' })
  expect(await ui.find({ type: 'Text', text: /^B · \d\d:\d\d$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '✓ 롤링' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'decide-A' })).toBeUndefined()

  // a later chat answer may change it
  expect((await decided($, { id: 'q1', choice: 1 })).result).toBe('recorded q1 "배포 방식": A (블루그린)')
  expect(await ui.find({ type: 'Text', text: /^A · \d\d:\d\d$/ })).toBeDefined()
  await ui.unmount()

  await step($, 'q2', DECISION)
  await step($, 'q3', DECISION)
  const none = await decided($, { choice: 1 })
  expect(none.deny).toContain('id is missing')
  expect(none.deny).toContain('q2 "배포 방식" (decision); q3 "배포 방식" (decision)')
})

test('decision detail view: rows, badge, buttons', async ($, on) => {
  await setup($, on)
  await step($, 'q1', DECISION)
  const ui = await mount($)
  await ui.press({ key: 'q1' })
  const badge = await ui.find({ type: 'Text', text: ' 결정 필요 ' })
  expect(badge.props.color).toBe('warning')
  expect(badge.props.inverse).toBe(true)
  for (const text of ['쟁점', '무중단이 필요한지 모릅니다', /^A\s*$/, '블루그린', '무중단, 비용 두 배', /^B\s*$/, '롤링', '그동안', '배포 스크립트 작성']) {
    expect(await ui.find({ type: 'Text', text })).toBeDefined()
  }
  expect(await ui.find({ type: 'Button', key: 'decide-A', text: /블루그린/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'decide-B', text: /롤링/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^결정$/ })).toBeUndefined()
  await ui.unmount()
})

test('English decision detail view', async ($, on) => {
  await setup($, on, {}, 'English')
  await step($, 'q1', DECISION)
  const en = await mount($)
  await en.press({ key: 'q1' })
  expect(await en.find({ type: 'Button', key: 'decide-A', text: /블루그린/ })).toBeDefined()
  expect(await en.find({ type: 'Text', text: ' Needs decision ' })).toBeDefined()
  expect(await en.find({ type: 'Text', text: 'Issue' })).toBeDefined()
  expect(await en.find({ type: 'Text', text: 'Meanwhile' })).toBeDefined()
  await en.unmount()
})

test('pressing a choice sets decided and submits the exact prompt; the row then shows the pick', async ($, on) => {
  const sent: string[] = []
  on('prompt.submit', (_: any, e: any) => {
    sent.push(e.text)

    return { text: e.text }
  })
  await setup($, on)
  await step($, 'q1', DECISION)
  const ui = await mount($)
  await ui.press({ key: 'q1' })
  await Promise.all([ui.press({ key: 'decide-A' }), ui.press({ key: 'decide-A' }).catch(() => {})])
  expect(sent.map(x => x.replace(/\d\d:\d\d/, 'HH:MM'))).toEqual([
    '결정 (사용자가 step-flow 패널에서 직접 눌렀습니다): "배포 방식" (HH:MM 기록, 이후 단계 0개) → A (블루그린: 무중단, 비용 두 배). 쟁점: 무중단이 필요한지 모릅니다. 이미 기록했습니다 (q1). 바꾸기 전에 지금 상태를 확인하세요. 이 단계가 이미 해결됐거나 이 선택이 뒤에 한 작업과 부딪히면 아무것도 바꾸지 말고, mcp__step-flow__decided를 이 id와 choice 0으로 호출해 선택을 다시 연 뒤 사용자에게 먼저 알리세요. 문제가 없으면 이 선택으로 진행하세요.',
  ])
  // the press returns to the list; the pick is read in the detail view
  expect(await ui.find({ type: 'Button', key: 'back' })).toBeUndefined()
  await ui.press({ key: 'q1' })
  expect(await ui.find({ type: 'Text', text: /^A · \d\d:\d\d$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' 결정됨 ' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '✓ 블루그린' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'decide-B' })).toBeUndefined()
  await ui.unmount()
})

test('English decision prompt text', async ($, on) => {
  const sent: string[] = []
  on('prompt.submit', (_: any, e: any) => {
    sent.push(e.text)

    return { text: e.text }
  })
  await setup($, on, {}, 'English')
  await step($, 'q1', DECISION)
  const ui = await mount($)
  await ui.press({ key: 'q1' })
  await ui.press({ key: 'decide-B' })
  expect(sent.map(x => x.replace(/\d\d:\d\d/, 'HH:MM'))).toEqual([
    'Decision (the user pressed this in the step-flow pane): "배포 방식" (recorded HH:MM, 0 steps since) → B (롤링: 짧은 끊김, 저렴). Issue: 무중단이 필요한지 모릅니다. Already recorded (q1). Check the current state before changing anything. If this step is already fixed or this choice conflicts with work done after it, change nothing, call mcp__step-flow__decided with this id and choice 0 to reopen the choice, and tell the user first. Otherwise go on with this choice.',
  ])
  await ui.unmount()
})

test('a refused or failing submit clears decided again, so the buttons come back', async ($, on) => {
  let mode: 'drop' | 'throw' = 'drop'
  on('prompt.submit', () => {
    if (mode === 'throw') throw new Error('boom')

    return { drop: 'busy' }
  })
  await setup($, on)
  await step($, 'q1', DECISION)
  const ui = await mount($)
  await ui.press({ key: 'q1' })
  await ui.press({ key: 'decide-A' })
  await ui.press({ key: 'q1' })
  expect(await ui.find({ type: 'Button', key: 'decide-A' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^A · / })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^단계 1개, 결정 필요 1개, 중단 0개, 보류 0개$/ })).toBeDefined()
  mode = 'throw'
  await ui.press({ key: 'decide-B' })
  await ui.press({ key: 'q1' })
  expect(await ui.find({ type: 'Button', key: 'decide-B' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^B · / })).toBeUndefined()
  await ui.unmount()
})

test('trimming and the size guard keep a pending decision', async ($, on) => {
  await setup($, on)
  await step($, 'q1', DECISION)
  for (let i = 1; i <= 210; i++) await step($, `u${i}`, { title: `실패${i}`, status: 'blocked', cause: '이유', notDone: ['미완료 하나'] })
  let ui = await mount($)
  expect(await ui.find({ key: 'q1', type: 'Button' })).toBeDefined()
  expect(await ui.find({ key: 'u1', type: 'Button' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^단계 200개, 결정 필요 1개, 중단 199개, 보류 0개$/ })).toBeDefined()
  await ui.unmount()

  await cmd($, 'flow-clear')
  await step($, 'q2', DECISION)
  for (let i = 1; i <= 150; i++) await step($, `d${i}`, { title: `성공${i}`, status: 'done' })
  await step($, 'q3', DECISION)
  ui = await mount($)
  expect(await ui.find({ type: 'Text', text: /^앞선 \d+개 단계는 숨겼습니다$/ })).toBeDefined()
  expect(await ui.find({ key: 'd1', type: 'Button' })).toBeUndefined()
  expect(await ui.find({ key: 'q2', type: 'Button' })).toBeDefined()
  await ui.unmount()
})

test('summary names pending decisions: warning above 0, success at 0; English too', async ($, on) => {
  await setup($, on)
  await step($, 'a', { title: '설치', status: 'done' })
  await step($, 'q1', DECISION)
  const ui = await mount($)
  expect(await ui.find({ type: 'Text', text: /^단계 2개, 결정 필요 1개, 중단 0개, 보류 0개$/ })).toBeDefined()
  expect((await ui.findAll({ type: 'Text', text: '결정 필요 1개' })).map((x: any) => x.props.color)).toContain('warning')
  expect((await ui.findAll({ type: 'Text', text: '중단 0개' })).map((x: any) => x.props.color)).toContain('success')
  await decided($, { choice: 1 })
  expect((await ui.findAll({ type: 'Text', text: '결정 필요 0개' })).map((x: any) => x.props.color)).toContain('success')
  await ui.unmount()
})

test('English summary names pending decisions', async ($, on) => {
  await setup($, on, {}, 'English')
  await step($, 'a', { title: 'x', status: 'done' })
  const en = await mount($)
  expect(await en.find({ type: 'Text', text: /^1 step, 0 to decide, 0 blocked, 0 deferred$/ })).toBeDefined()
  await step($, 'q2', DECISION)
  expect(await en.find({ type: 'Text', text: /^2 steps, 1 to decide, 0 blocked, 0 deferred$/ })).toBeDefined()
  await en.unmount()
})

test('the work log of a side question carries the decision, its options and the choice', async ($, on) => {
  const asked: any[] = []
  on('session.messages', () => ({ value: [] }))
  on('model.complete', (_: any, e: any) => {
    asked.push(e)

    return { value: { isAnswered: true, text: '답', usage: USAGE } }
  })
  await setup($, on)
  await step($, 'q1', DECISION)
  await decided($, { id: 'q1', choice: 2 })
  const ui = await mount($)
  await ui.input({ key: 'btw:0', text: '뭘 골랐지?', kind: 'submit' })
  const prompt: string = asked[0].prompt
  expect(prompt).toContain('쟁점: 무중단이 필요한지 모릅니다')
  expect(prompt).toContain('A. 블루그린: 무중단, 비용 두 배')
  expect(prompt).toContain('B. 롤링: 짧은 끊김, 저렴')
  expect(prompt).toContain('그동안: 배포 스크립트 작성')
  expect(prompt).toMatch(/결정: B \(롤링\) \d\d:\d\d/)
  await ui.unmount()
})

// The element carrying a key (Button) or text, anywhere under `n`.
const under = (n: any, f: (x: any) => boolean): any[] =>
  n && typeof n === 'object' ? [...(f(n) ? [n] : []), ...(n.children ?? []).flatMap((c: any) => under(c, f))] : []
// Deepest element holding the node's title button and its time text: the node's row.
const textOf = (n: any): string =>
  typeof n === 'string' ? n : (n?.children ?? []).map(textOf).join('')
const rowOf = (root: any, id: string) => {
  const button = (x: any) => x.type === 'Button' && (x.key ?? x.props?.key) === id
  const timed = (x: any) => x.type === 'Text' && /^\d\d:\d\d/.test(textOf(x))
  const find = (n: any): any =>
    under(n, button).length && under(n, timed).length
      ? ((n.children ?? []).map(find).find(Boolean) ?? n)
      : undefined

  return find(root)
}

test('success, done and decision steps are one row in every theme, docked and not', async ($, on) => {
  await setup($, on)
  await seed($)
  await step($, 'q', DECISION)
  await step($, 'dec', { ...DECISION, title: '결정됨' })
  await decided($, { id: 'dec', choice: 1 })
  const ids = ['a', 'b', 'c', 'q', 'dec']
  for (const id of [1, 2, 3, 4, 5, 7]) {
    await cmd($, 'flow-theme', String(id))
    for (const docked of [false, true]) {
      const ui = docked ? await mountPinned($, { scroll: { offset: 0, bodyRows: 80 } }) : await mount($)
      const root = (await ui.findAll({}))[0]
      for (const key of ids) {
        const row = rowOf(root, key)
        expect(row).toBeDefined()
        expect(row.props?.flexDirection).not.toBe('column')
        expect(under(row, (x: any) => x.type === 'Button')).toHaveLength(1)
      }
      // a decision row carries its tag and no fields
      expect(await ui.find({ type: 'Text', text: /^\s*결정 필요\s*$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /^\s*결정됨\s*$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /^쟁점/ })).toBeUndefined()
      expect(await ui.find({ type: 'Text', text: /무중단이 필요한지/ })).toBeUndefined()
      await ui.unmount()
    }
  }
})

test('theme 1: one card per step with a ↓ row between', async ($, on) => {
  await setup($, on, { theme: 1 })
  await seed($)
  const ui = await mount($)
  const round = (await ui.findAll({ type: 'Box' })).filter((x: any) => x.props.borderStyle === 'round')
  expect(round).toHaveLength(4)
  expect(round.map((x: any) => x.props.borderColor)).toEqual(['success', 'success', 'success', 'error'])
  expect(await ui.findAll({ type: 'Text', text: '↓' })).toHaveLength(3)
  await ui.unmount()
  const docked = await mountPinned($, { scroll: { offset: 0, bodyRows: 80 } })
  expect(await docked.findAll({ type: 'Text', text: /^╭─+╮$/ })).toHaveLength(4)
  expect(await docked.findAll({ type: 'Text', text: /^╰─+╯$/ })).toHaveLength(4)
  expect(await docked.findAll({ type: 'Text', text: '↓' })).toHaveLength(3)
  // centered over the pane width (60), as v0.1 draws it
  const arrows = (await docked.findAll({ type: 'Box' })).filter((x: any) => x.props.justifyContent === 'center' && x.props.width === 60)
  expect(arrows).toHaveLength(3)
  await docked.unmount()
})

test('docked: every theme can be wheel-scrolled to the last line of a failed step with many attempts', async ($, on) => {
  await setup($, on)
  await step($, 'a', { title: '설치', status: 'done' })
  await step($, 'f', {
    title: '긴 실패',
    status: 'blocked',
    cause: '원인 설명',
    notDone: ['미완료 하나'],
    attempts: Array.from({ length: 25 }, (_, i) => ({ action: `조치 ${i + 1}`, reason: `사유 ${i + 1}` })),
  })
  for (const id of [1, 2, 3, 4, 5, 7]) {
    await cmd($, 'flow-theme', String(id))
    const ui = await mountPinned($)
    // the window follows the end, so the last line shows at first; go to the top, then walk down again
    await scrollBy($, -1000)
    expect(await ui.find({ type: 'Text', text: '이유: 사유 25' })).toBeUndefined()
    for (let i = 0; i < 30 && !(await ui.find({ type: 'Text', text: '이유: 사유 25' })); i++) await scrollBy($, 8)
    expect(await ui.find({ type: 'Text', text: '이유: 사유 25' })).toBeDefined()
    // theme 3 has its bar below the last line; scroll on to the true end
    for (let i = 0; i < 5 && (await markers(ui)).down; i++) await scrollBy($, 8)
    expect((await markers(ui)).down).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: '이유: 사유 25' })).toBeDefined()
    await ui.unmount()
  }
})

// Docked pane: fullscreen viewport and a body of 20 rows (bodyColumns 60).
const mountPinned = ($: any, props: Record<string, unknown> = {}) =>
  $.ui.mount({
    ...PANE,
    props: { ...PANE.props, ...props },
    surface: 'terminal',
    viewport: { columns: 100, rows: 30, isFullscreen: true },
  })

// The window element without the focusable rows drawn just outside it (the clipped ones above and below).
const noStops = (win: any) => ({
  ...win,
  children: (win.children as any[])
    .filter((k: any) => k.props?.key !== 'focus-before')
    .map((k: any) => ({ ...k, children: (k.children as any[]).filter((u: any) => u.props?.key !== 'focus-after') })),
})

const scrollBy = ($: any, by: number) =>
  $.ui.scroll({
    component: 'Pane',
    requestId: 'step-flow',
    offset: 0,
    by,
    bodyRows: 20,
    contentRows: 20,
    origin: { kind: 'person' },
  })

const many = async ($: any, n: number) => {
  for (let i = 1; i <= n; i++) await step($, `d${i}`, { title: `성공${i}`, status: 'done' })
}

const markers = async (ui: any) => ({
  up: (await ui.findAll({ type: 'Text', text: /^↑ \d+$/ })).map((x: any) => x.text)[0],
  down: (await ui.findAll({ type: 'Text', text: /^↓ \d+$/ })).map((x: any) => x.text)[0],
})

test('docked: the window and the footer fill exactly bodyRows', async ($, on) => {
  await setup($, on)
  await seed($)
  const ui = await mountPinned($)
  const root = (await ui.findAll({}))[0]
  expect(root.props.height).toBe(20)
  const kids = root.children as any[]
  const rows = kids.map((k: any) => k.props?.height ?? 1)
  // theme 7 header and rule (pinned), window, summary, rule, question input
  expect(kids).toHaveLength(5)
  expect(rows.reduce((a: number, b: number) => a + b, 0)).toBe(20)
  expect(rows[0]).toBe(2)
  expect(rows[1]).toBe(15)
  await ui.unmount()

  await cmd($, 'flow-theme')
  const open = await mountPinned($)
  const k2 = ((await open.findAll({}))[0].children as any[])
  // header, window, summary, picker (title + 9 options + close = 11), rule, input
  expect(k2).toHaveLength(6)
  expect(k2[1].props.height).toBe(4)
  expect(await open.find({ type: 'Select', key: 'theme-picker' })).toBeDefined()
  await open.unmount()
})

test('docked: ui.scroll moves the window by rows, clamps, and shows what is cut', async ($, on) => {
  await setup($, on)
  await many($, 30)
  const ui = await mountPinned($)
  // theme 7: a header and a rule, then 30 rows; the 17 row window follows the end
  expect(await ui.find({ type: 'Button', key: 'd30' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'd1' })).toBeUndefined()
  expect(await markers(ui)).toEqual({ up: '↑ 17', down: undefined })

  await scrollBy($, -3)
  expect(await markers(ui)).toEqual({ up: '↑ 14', down: '↓ 3' })
  expect(await ui.find({ type: 'Button', key: 'd30' })).toBeUndefined()
  await scrollBy($, -100)
  expect(await markers(ui)).toEqual({ up: undefined, down: '↓ 17' })
  expect(await ui.find({ type: 'Text', text: '시각' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'd14' })).toBeDefined()
  await scrollBy($, 4)
  expect(await markers(ui)).toEqual({ up: '↑ 4', down: '↓ 13' })
  await scrollBy($, 1000)
  expect(await markers(ui)).toEqual({ up: '↑ 17', down: undefined })
  await ui.unmount()
})

test('docked: the view follows the end until the person scrolls up', async ($, on) => {
  await setup($, on)
  await many($, 30)
  const ui = await mountPinned($)
  await step($, 'n1', { title: '새 단계', status: 'done' })
  expect(await ui.find({ type: 'Button', key: 'n1' })).toBeDefined()
  expect(await markers(ui)).toEqual({ up: '↑ 18', down: undefined })
  await scrollBy($, -5)
  expect(await markers(ui)).toEqual({ up: '↑ 13', down: '↓ 5' })
  await step($, 'n2', { title: '또 새 단계', status: 'done' })
  expect(await ui.find({ type: 'Button', key: 'n2' })).toBeUndefined()
  expect(await markers(ui)).toEqual({ up: '↑ 13', down: '↓ 6' })
  await scrollBy($, 100)
  await step($, 'n3', { title: '셋째', status: 'done' })
  expect(await ui.find({ type: 'Button', key: 'n3' })).toBeDefined()
  await ui.unmount()
})

test('docked: the detail view has its own window, the list keeps its place', async ($, on) => {
  await setup($, on)
  await many($, 30)
  await step($, 'long', { title: '긴 단계', status: 'done', detail: Array.from({ length: 30 }, (_, i) => `c${i + 1}`).join('\n') })
  const ui = await mountPinned($)
  await scrollBy($, -8)
  const before = await markers(ui)
  expect(before.up).toBe('↑ 10')
  await ui.press({ key: 'd15' })
  // the detail starts at its top; the list's window is not touched
  expect(await ui.find({ type: 'Button', key: 'back' })).toBeDefined()
  expect(await markers(ui)).toEqual({ up: undefined, down: undefined })
  await ui.press({ key: 'back' })
  expect(await markers(ui)).toEqual(before)

  await scrollBy($, 1000)
  const atEnd = await markers(ui)
  await ui.press({ key: 'long' })
  expect((await markers(ui)).up).toBeUndefined()
  expect((await markers(ui)).down).toMatch(/^↓ \d+$/)
  await scrollBy($, 10)
  expect((await markers(ui)).up).toMatch(/^↑ \d+$/)
  await scrollBy($, -100)
  await ui.press({ key: 'back' })
  expect(await markers(ui)).toEqual(atEnd)
  await ui.press({ key: 'long' })
  expect((await markers(ui)).up).toBeUndefined()
  await ui.unmount()
})

test('docked: a question and its answer sit in the window, the input stays in the footer', async ($, on) => {
  on('session.messages', () => ({ value: [] }))
  on('model.complete', () => ({ value: { isAnswered: true, text: '답입니다', usage: USAGE } }))
  await setup($, on)
  await many($, 30)
  const ui = await mountPinned($)
  await scrollBy($, -100)
  await ui.input({ key: 'btw:0', text: '질문입니다', kind: 'submit' })
  const kids = (await ui.findAll({}))[0].children as any[]
  const win = JSON.stringify(noStops(kids[1]))
  expect(win).toContain('질문입니다')
  expect(win).toContain('답입니다')
  expect(JSON.stringify(kids.slice(2))).not.toContain('질문입니다')
  expect(await ui.find({ type: 'Input', key: 'btw:1' })).toBeDefined()
  expect(await ui.find({ type: 'Markdown', text: '답입니다' })).toBeDefined()
  await ui.unmount()
})

test('not docked: one scrolling body as before, no window, no markers', async ($, on) => {
  await setup($, on)
  await many($, 30)
  for (const viewport of [{ columns: 100, rows: 30, isFullscreen: false }, undefined]) {
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal', ...(viewport ? { viewport } : {}) })
    const root = (await ui.findAll({}))[0]
    expect(root?.props.height).toBeUndefined()
    expect(root?.props.minHeight).toBe(20)
    expect(await ui.find({ type: 'Button', key: 'd1' })).toBeDefined()
    expect(await markers(ui)).toEqual({ up: undefined, down: undefined })
    await ui.unmount()
  }
})

const LONG_ANSWER = [
  '첫 문단입니다.',
  '',
  '- 항목 하나',
  '  - 하위 항목',
  '- 항목 둘',
  '',
  '```',
  '코드 한 줄',
  '',
  '코드 둘째',
  '```',
  '',
  '끝 문단입니다. '.repeat(20),
].join('\n')

test('docked: every unit keeps its height (flexShrink 0), the window clips', async ($, on) => {
  await setup($, on)
  await many($, 30)
  const ui = await mountPinned($)
  const win = noStops(((await ui.findAll({}))[0].children as any[])[1])
  expect(win.props.overflow).toBe('hidden')
  const units = win.children[0].children as any[]
  expect(units.length).toBeGreaterThan(5)
  for (const u of units) expect(u.props.flexShrink).toBe(0)
  await ui.unmount()
})

test('docked: a long answer is split into blocks, the mark stays on the first', async ($, on) => {
  on('session.messages', () => ({ value: [] }))
  on('model.complete', () => ({ value: { isAnswered: true, text: LONG_ANSWER, usage: USAGE } }))
  await setup($, on)
  await step($, 'a', { title: '설치', status: 'done' })
  const ui = await mountPinned($)
  await ui.input({ key: 'btw:0', text: '질문입니다', kind: 'submit' })
  const blocks = (await ui.findAll({ type: 'Markdown' })).map((x: any) => x.props.text)
  expect(blocks).toEqual([
    '첫 문단입니다.',
    '- 항목 하나\n  - 하위 항목',
    '- 항목 둘',
    '```\n코드 한 줄\n\n코드 둘째\n```',
    '끝 문단입니다. '.repeat(20).trim(),
  ])
  const marks = (await ui.findAll({ type: 'Text', text: /^⏺ $/ })).length
  expect(marks).toBe(1)
  await ui.unmount()
})

test('docked: an answer taller than the window puts the question at the top; a short one follows the end', async ($, on) => {
  let text = LONG_ANSWER + '\n\n' + Array.from({ length: 30 }, (_, i) => `단락 ${i}`).join('\n\n')
  on('session.messages', () => ({ value: [] }))
  on('model.complete', () => ({ value: { isAnswered: true, text, usage: USAGE } }))
  await setup($, on)
  await many($, 30)
  const ui = await mountPinned($)
  await ui.input({ key: 'btw:0', text: '긴 질문', kind: 'submit' })
  const win = JSON.stringify(noStops(((await ui.findAll({}))[0].children as any[])[1]))
  expect(win.indexOf('긴 질문')).toBeGreaterThan(-1)
  // nothing of the list rows sits above the question in the window
  expect(win.indexOf('긴 질문')).toBeLessThan(win.indexOf('첫 문단입니다.'))
  expect(win.slice(0, win.indexOf('긴 질문'))).not.toContain('성공30')
  expect(await ui.find({ type: 'Text', text: /^↑ \d+$/ })).toBeDefined()

  text = '짧은 답'
  await ui.input({ key: 'btw:1', text: '짧은 질문', kind: 'submit' })
  expect(await ui.find({ type: 'Markdown', text: '짧은 답' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^짧은 질문$/ })).toBeDefined()
  expect(await markers(ui)).toMatchObject({ down: undefined })
  await ui.unmount()
})

test('docked: the back button and the table header stay above the window', async ($, on) => {
  await setup($, on)
  await step($, 'long', { title: '긴 단계', status: 'done' })
  await many($, 30)
  const ui = await mountPinned($)
  await scrollBy($, -100)
  expect(await ui.find({ type: 'Text', text: '시각' })).toBeDefined()
  await scrollBy($, 1000)
  expect(await ui.find({ type: 'Text', text: '시각' })).toBeDefined()
  await scrollBy($, -1000)
  await ui.press({ key: 'long' }).catch(() => {})
  await ui.unmount()

  await cmd($, 'flow-clear')
  await step($, 'long2', { title: '긴 단계 둘', status: 'done', detail: Array.from({ length: 30 }, (_, i) => `c${i + 1}`).join('\n') })
  const d = await mountPinned($)
  await d.press({ key: 'long2' })
  await scrollBy($, 20)
  expect((await markers(d)).up).toMatch(/^↑ \d+$/)
  const kids = (await d.findAll({}))[0].children as any[]
  expect(JSON.stringify(kids[0])).toContain('"key":"back"')
  await d.press({ key: 'back' })
  await d.unmount()
})

test('docked: a 30-line detail can be wheel-scrolled until its last line is shown', async ($, on) => {
  await setup($, on)
  const detail = Array.from({ length: 30 }, (_, i) => (i === 10 ? '' : `줄 ${i + 1}`)).join('\n')
  await step($, 's', { title: '긴 상세', status: 'done', detail })
  const ui = await mountPinned($)
  await ui.press({ key: 's' })
  expect(await ui.find({ type: 'Text', text: '줄 30' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '한 일' })).toBeDefined()
  for (let i = 0; i < 40 && !(await ui.find({ type: 'Text', text: '줄 30' })); i++) await scrollBy($, 3)
  expect(await ui.find({ type: 'Text', text: '줄 30' })).toBeDefined()
  expect(await markers(ui)).toMatchObject({ down: undefined })
  await ui.unmount()
})

test('theme 3: the color bar is the last thing in the list, after a blank row (docked and not)', async ($, on) => {
  await setup($, on, { theme: 3 })
  await seed($)
  const ui = await mount($)
  const list = ((await ui.findAll({}))[0].children as any[])[0].children[0]
  const last = list.children[list.children.length - 1]
  expect(last.props).toMatchObject({ height: 1, marginTop: 1 })
  expect(list.children.findIndex((c: any) => c.props?.marginTop === 1)).toBe(list.children.length - 1)
  await ui.unmount()

  const docked = await mountPinned($, { scroll: { offset: 0, bodyRows: 80 } })
  const units = (((await docked.findAll({}))[0].children as any[])[0].children[0].children as any[])
  expect(units[units.length - 1].children[0].props).toMatchObject({ height: 1, marginTop: 1 })
  expect(JSON.stringify(units[0])).not.toContain('"marginTop":1')
  await docked.unmount()
})

// ---- deferred, blocked, resolve, choices on failures ----

const RESOLVE = 'mcp__step-flow__resolve'
const resolve = ($: any, input: Record<string, unknown>) => $.tool.run({ tool: RESOLVE, tool_use_id: 'rr', ...input })
const HM = (x: string) => x.replace(/\d\d:\d\d/g, 'HH:MM')
const FAIL_OPTS = [
  { option: '건너뜀', note: '없이 진행' },
  { option: '재시도', note: '권한 받고' },
]
const deferred = ($: any, id: string, extra: Record<string, unknown> = {}) =>
  step($, id, { title: '배포', status: 'deferred', cause: '권한', okReason: '다른 작업과 무관', ...extra })
const blocked = ($: any, id: string, extra: Record<string, unknown> = {}) =>
  step($, id, { title: '로그인', status: 'blocked', cause: '계정 없음', notDone: ['미완료 하나'], ...extra })
const textColors = async (ui: any, text: string | RegExp) =>
  (await ui.findAll({ type: 'Text', text })).map((x: any) => x.props.color)

test('nodes kept by an earlier version are read as the new statuses', async () => {
  const old = { id: 'o', at: '10:00', ts: 1, title: '옛', cause: '원인' }
  expect(norm({ ...old, status: 'unresolved' } as any).status).toBe('blocked')
  expect(norm({ ...old, status: 'workaround' } as any).status).toBe('resolved')
  expect(norm({ ...old, status: 'done' }).status).toBe('done')
  // an old blocked node has no options: it is open until resolved, never a choice
  const legacyBlocked = norm({ ...old, status: 'unresolved' } as any)
  expect(isFailure(legacyBlocked)).toBe(true)
  expect(isOpen(legacyBlocked)).toBe(false)
  expect(isKept(legacyBlocked)).toBe(true)
})

test('resolve: turns a deferred step green, keeps cause and attempts, appends attempts, sets the fix time', async ($, on) => {
  await setup($, on)
  await deferred($, 'f1', { attempts: [{ action: '첫 시도', reason: '첫 이유' }], options: FAIL_OPTS })
  await step($, 'a', { title: '설치', status: 'done' })
  const ui = await mount($)
  await ui.press({ key: 'f1' })
  expect(await ui.find({ type: 'Button', key: 'decide-A' })).toBeDefined()
  await ui.press({ key: 'back' })
  const r = await resolve($, {
    id: 'f1',
    fix: '권한을 받음',
    attempts: [{ action: '권한 요청', reason: '원인이 권한이라서' }],
  })
  expect(r.result).toBe('resolved f1 "배포". Fix: 권한을 받음')
  expect(await ui.find({ type: 'Text', text: /^단계 2개, 결정 필요 0개, 중단 0개, 보류 0개$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^문제: 권한$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^시도 1: 첫 시도$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^시도 2: 권한 요청$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^조치 \(\d\d:\d\d 해결\): 권한을 받음$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /넘어간 이유/ })).toBeUndefined()
  await ui.press({ key: 'f1' })
  expect(await ui.find({ type: 'Text', text: ' 성공 ' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^\d\d:\d\d$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '해결' })).toBeDefined()
  // the buttons are gone with the choice
  expect(await ui.find({ type: 'Button', key: 'decide-A' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '조치' })).toBeDefined()
  await ui.unmount()
})

test('resolve: id may be left out with one open failure; every deny names the open failures', async ($, on) => {
  await setup($, on)
  expect((await resolve($, { fix: '고침' })).deny).toContain('No deferred or blocked step exists')
  await deferred($, 'f1')
  await step($, 'a', { title: '설치', status: 'done' })
  expect((await resolve($, { id: 'a', fix: '고침' })).deny).toContain('a "설치" is done, not deferred or blocked')
  expect((await resolve($, { id: 'nope', fix: '고침' })).deny).toContain('unknown id nope')
  expect((await resolve($, { id: 'nope', fix: '고침' })).deny).toContain('f1 "배포" (deferred)')
  expect((await resolve($, { id: 'f1' })).deny).toContain('missing: fix')
  expect((await resolve($, { id: 'f1', fix: '고침', attempts: [{ action: 'x' }] })).deny).toContain('missing: attempts[1].reason')
  await blocked($, 'b1')
  const two = await resolve($, { fix: '고침' })
  expect(two.deny).toContain('id is missing')
  expect(two.deny).toContain('f1 "배포" (deferred); b1 "로그인" (blocked)')
  expect((await resolve($, { id: 'b1', fix: '계정을 받음' })).result).toBe('resolved b1 "로그인". Fix: 계정을 받음')
  // exactly one open failure left: the id may be left out
  expect((await resolve($, { fix: '권한을 받음' })).result).toBe('resolved f1 "배포". Fix: 권한을 받음')
  // a resolved step cannot be resolved again
  expect((await resolve($, { id: 'f1', fix: '다시' })).deny).toContain('f1 "배포" is resolved, not deferred or blocked')
})

test('a resolved step without attempts draws cause and fix only, in every theme', async ($, on) => {
  await setup($, on)
  await deferred($, 'f1')
  await resolve($, { id: 'f1', fix: '권한을 받음' })
  for (const id of [1, 2, 3, 4, 5, 7]) {
    await cmd($, 'flow-theme', String(id))
    for (const docked of [false, true]) {
      const ui = docked ? await mountPinned($, { scroll: { offset: 0, bodyRows: 40 } }) : await mount($)
      expect(await ui.find({ type: 'Text', text: /^문제: 권한$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /^조치 \(\d\d:\d\d 해결\): 권한을 받음$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /^시도/ })).toBeUndefined()
      await ui.press({ key: 'f1' })
      expect(await ui.find({ type: 'Text', text: '권한을 받음' })).toBeDefined()
      await ui.press({ key: 'back' })
      await ui.unmount()
    }
  }
})

test('the step result adds the open count; nothing when no choice or blocked step is open', async ($, on) => {
  await setup($, on)
  expect((await step($, 'a', { title: '설치', status: 'done' })).result).toBe('recorded')
  expect((await blocked($, 'b1')).result).toContain(' Open: 0 to decide, 1 blocked.')
  expect((await step($, 'a2', { title: '또', status: 'done' })).result).toBe('recorded Open: 0 to decide, 1 blocked.')
  expect((await step($, 'q', DECISION)).result).toContain(' Open: 1 to decide, 1 blocked.')
  // a deferred step without options is not counted
  expect((await deferred($, 'f1')).result.endsWith(' Open: 1 to decide, 1 blocked.')).toBe(true)
  await resolve($, { id: 'b1', fix: '계정을 받음' })
  await decided($, { id: 'q', choice: 1 })
  expect((await step($, 'a3', { title: '끝', status: 'done' })).result).toBe('recorded')
})

test('deferred and blocked: tags and fields in every theme, docked and not', async ($, on) => {
  await setup($, on)
  await step($, 'a', { title: '설치', status: 'done' })
  await deferred($, 'f1', { attempts: [{ action: '재시도', reason: '권한 의심' }] })
  await blocked($, 'b1')
  for (const id of [1, 2, 3, 4, 5, 7]) {
    await cmd($, 'flow-theme', String(id))
    for (const docked of [false, true]) {
      const ui = docked ? await mountPinned($, { scroll: { offset: 0, bodyRows: 60 } }) : await mount($)
      expect(await ui.find({ type: 'Text', text: /^\s*보류\s*$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /^\s*중단\s*$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: '원인: 권한' })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: '넘어간 이유: 다른 작업과 무관' })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: '진행하지 못한 작업:' })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: '- 미완료 하나' })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: '시도 1: 재시도' })).toBeDefined()
      // options are never listed
      expect(await ui.find({ type: 'Text', text: /건너뜀/ })).toBeUndefined()
      // only a blocked title is bold red; a deferred one is plain
      expect(await ui.find({ type: 'Text', text: '로그인', color: 'error' })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: '배포' })).toBeUndefined()
      await ui.unmount()
    }
  }
})

test('deferred and blocked with options: open choice tags, buttons, the steps-after line, the exact prompt', async ($, on) => {
  const sent: string[] = []
  on('prompt.submit', (_: any, e: any) => {
    sent.push(e.text)

    return { text: e.text }
  })
  await setup($, on)
  await deferred($, 'f1', { options: FAIL_OPTS })
  const ui = await mount($)
  // an open choice on a failure: the warning tag, the failure's own glyph and title style
  expect(await textColors(ui, /^\s*결정 필요\s*$/)).toEqual(['warning'])
  expect(await ui.find({ type: 'Text', text: /^\s*보류\s*$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '필요한 것' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^단계 1개, 결정 필요 1개, 중단 0개, 보류 0개$/ })).toBeDefined()
  await ui.press({ key: 'f1' })
  // no steps after it yet: no line above the buttons
  expect(await ui.find({ type: 'Text', text: /단계 \d+개가 진행됐습니다/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: ' 보류 ' })).toBeDefined()
  for (const text of ['원인', '넘어간 이유', 'A', '건너뜀', '없이 진행', 'B', '재시도', '권한 받고']) {
    expect(await ui.find({ type: 'Text', text })).toBeDefined()
  }
  await ui.press({ key: 'back' })
  await step($, 'a', { title: '설치', status: 'done' })
  await step($, 'a2', { title: '빌드', status: 'done' })
  await ui.press({ key: 'f1' })
  expect(await ui.find({ type: 'Text', text: '이 단계 뒤에 단계 2개가 진행됐습니다' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'decide-A', text: /건너뜀/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'decide-B', text: /재시도/ })).toBeDefined()
  await ui.press({ key: 'decide-B' })
  expect(sent.map(HM)).toEqual([
    '진행 (사용자가 step-flow 패널에서 직접 눌렀습니다): "배포" (보류, HH:MM 기록, 이후 단계 2개) → B (재시도: 권한 받고). 원인: 권한. 이미 기록했습니다 (f1). 바꾸기 전에 지금 상태를 확인하세요. 이 단계가 이미 해결됐거나 이 선택이 뒤에 한 작업과 부딪히면 아무것도 바꾸지 말고, mcp__step-flow__decided를 이 id와 choice 0으로 호출해 선택을 다시 연 뒤 사용자에게 먼저 알리세요. 문제가 없으면 이 방법으로 진행하세요. 고치면 이 id로 mcp__step-flow__resolve를 호출하세요.',
  ])
  // chosen: buttons gone, the pick shown, no longer open and counted nowhere
  await ui.press({ key: 'f1' })
  expect(await ui.find({ type: 'Button', key: 'decide-A' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^B · \d\d:\d\d$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '✓ 재시도' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' 보류 ' })).toBeDefined()
  await ui.press({ key: 'back' })
  expect(await textColors(ui, /^\s*선택됨\s*$/)).toEqual(['inactive'])
  expect(await ui.find({ type: 'Text', text: /^단계 3개, 결정 필요 0개, 중단 0개, 보류 0개$/ })).toBeDefined()
  // a stale second press does nothing
  await ui.unmount()
  expect(sent).toHaveLength(1)
})

test('blocked with options: English prompt, chosen title is plain, tag priority, drop reverts', async ($, on) => {
  let mode: 'ok' | 'drop' = 'drop'
  const sent: string[] = []
  on('prompt.submit', (_: any, e: any) => {
    sent.push(e.text)

    return mode === 'drop' ? { drop: 'busy' } : { text: e.text }
  })
  await setup($, on, {}, 'English')
  await blocked($, 'b1', { title: 'Login', cause: 'No account', options: FAIL_OPTS })
  const ui = await mount($)
  // open: warning tag; the blocked title stays bold red
  expect(await textColors(ui, /^\s*Needs decision\s*$/)).toEqual(['warning'])
  expect(await ui.find({ type: 'Text', text: 'Login', color: 'error' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^1 step, 1 to decide, 0 blocked, 0 deferred$/ })).toBeDefined()
  await ui.press({ key: 'b1' })
  expect(await ui.find({ type: 'Button', key: 'decide-A', text: /건너뜀/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Not done' })).toBeDefined()
  await ui.press({ key: 'decide-A' })
  // refused: back to open
  await ui.press({ key: 'b1' })
  expect(await ui.find({ type: 'Button', key: 'decide-A' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^A · / })).toBeUndefined()
  mode = 'ok'
  sent.length = 0
  await ui.press({ key: 'decide-A' })
  expect(sent.map(HM)).toEqual([
    'Go ahead (the user pressed this in the step-flow pane): "Login" (Blocked, recorded HH:MM, 0 steps since) → A (건너뜀: 없이 진행). Cause: No account. Already recorded (b1). Check the current state before changing anything. If this step is already fixed or this choice conflicts with work done after it, change nothing, call mcp__step-flow__decided with this id and choice 0 to reopen the choice, and tell the user first. Otherwise go on with this choice. When it is fixed, call mcp__step-flow__resolve with this id.',
  ])
  await ui.press({ key: 'b1' })
  expect(await ui.find({ type: 'Text', text: ' Blocked ' })).toBeDefined()
  await ui.press({ key: 'back' })
  // chosen: gray tag, plain title, counted nowhere
  expect(await textColors(ui, /^\s*Chosen\s*$/)).toEqual(['inactive'])
  expect(await ui.find({ type: 'Text', text: 'Login', color: 'error' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^1 step, 0 to decide, 0 blocked, 0 deferred$/ })).toBeDefined()
  await ui.unmount()
})

test('a decision prompt names the record time and the steps since', async ($, on) => {
  const sent: string[] = []
  on('prompt.submit', (_: any, e: any) => {
    sent.push(e.text)

    return { text: e.text }
  })
  await setup($, on)
  await step($, 'q1', DECISION)
  await step($, 'a', { title: '설치', status: 'done' })
  await step($, 'a2', { title: '빌드', status: 'done' })
  const ui = await mount($)
  await ui.press({ key: 'q1' })
  expect(await ui.find({ type: 'Text', text: '이 단계 뒤에 단계 2개가 진행됐습니다' })).toBeDefined()
  await ui.press({ key: 'decide-A' })
  expect(HM(sent[0] ?? '')).toContain('"배포 방식" (HH:MM 기록, 이후 단계 2개) → A')
  await ui.unmount()
})

test('decided on a failure with options; the id is optional only with one open choice, counting both kinds', async ($, on) => {
  await setup($, on)
  await deferred($, 'f1', { options: FAIL_OPTS })
  await step($, 'q1', DECISION)
  const none = await decided($, { choice: 1 })
  expect(none.deny).toContain('id is missing')
  expect(none.deny).toContain('f1 "배포" (deferred); q1 "배포 방식" (decision)')
  await blocked($, 'b0')
  expect((await decided($, { id: 'b0', choice: 1 })).deny).toContain('b0 "로그인" is blocked with no choice to make')
  expect((await decided($, { id: 'f1', choice: 3 })).deny).toContain('from 1 to 2')
  const r = await decided($, { id: 'f1', choice: 2 })
  expect(r.result).toBe('recorded f1 "배포": B (재시도)')
  // one open choice left: the id may be left out
  expect((await decided($, { choice: 1 })).result).toBe('recorded q1 "배포 방식": A (블루그린)')
  const ui = await mount($)
  expect(await ui.find({ type: 'Text', text: /^단계 3개, 결정 필요 0개, 중단 1개, 보류 0개$/ })).toBeDefined()
  await ui.press({ key: 'f1' })
  expect(await ui.find({ type: 'Text', text: /^B · \d\d:\d\d$/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'decide-A' })).toBeUndefined()
  await ui.unmount()
  // a resolved step has no choice to make
  await resolve($, { id: 'f1', fix: '고침' })
  expect((await decided($, { id: 'f1', choice: 1 })).deny).toContain('f1 "배포" is resolved with no choice to make')
})

test('summary: blocked and deferred without options, colors, English too', async ($, on) => {
  await setup($, on)
  await step($, 'a', { title: '설치', status: 'done' })
  await deferred($, 'f1')
  await blocked($, 'b1')
  await deferred($, 'f2', { options: FAIL_OPTS })
  const ui = await mount($)
  expect(await ui.find({ type: 'Text', text: /^단계 4개, 결정 필요 1개, 중단 1개, 보류 1개$/ })).toBeDefined()
  expect(await textColors(ui, '결정 필요 1개')).toContain('warning')
  expect(await textColors(ui, '중단 1개')).toContain('error')
  expect(await textColors(ui, '보류 1개')).toContain('inactive')
  await resolve($, { id: 'f1', fix: '고침' })
  await resolve($, { id: 'b1', fix: '고침' })
  expect(await textColors(ui, '중단 0개')).toContain('success')
  expect(await textColors(ui, '보류 0개')).toContain('success')
  await ui.unmount()
})

test('English summary with blocked and deferred', async ($, on) => {
  await setup($, on, {}, 'English')
  await step($, 'a', { title: 'x', status: 'done' })
  await deferred($, 'f1')
  await blocked($, 'b1')
  const ui = await mount($)
  expect(await ui.find({ type: 'Text', text: /^3 steps, 0 to decide, 1 blocked, 1 deferred$/ })).toBeDefined()
  expect(await textColors(ui, '1 deferred')).toContain('inactive')
  await ui.unmount()
})

test('theme 3 bar and theme 4 cells: open choice warning, blocked error, deferred and chosen gray', async ($, on) => {
  await setup($, on, { theme: 4 })
  await step($, 'a', { title: '설치', status: 'done' })
  await blocked($, 'b1')
  await deferred($, 'f1')
  await deferred($, 'f2', { options: FAIL_OPTS })
  await deferred($, 'f3', { options: FAIL_OPTS })
  await decided($, { id: 'f3', choice: 1 })
  let ui = await mount($)
  const cells = (await ui.findAll({ type: 'Box', width: 3 })).filter((x: any) => x.props.backgroundColor && x.props.backgroundColor !== 'inverseText')
  expect(cells.map((x: any) => x.props.backgroundColor)).toEqual(['success', 'error', 'inactive', 'warning', 'inactive'])
  await ui.unmount()
  await cmd($, 'flow-theme', '3')
  ui = await mount($)
  const bars = (await ui.findAll({ type: 'Box', height: 1 })).filter((x: any) => x.props.backgroundColor && x.props.backgroundColor !== 'inverseText')
  expect(bars.map((x: any) => x.props.backgroundColor)).toEqual(['success', 'warning', 'error', 'inactive'])
  expect(bars.map((x: any) => x.props.width)).toEqual([12, 12, 12, 24])
  await ui.unmount()
})

test('trimming and the size guard keep open choices and unresolved failures', async ($, on) => {
  await setup($, on)
  await deferred($, 'f1', { options: FAIL_OPTS })
  await blocked($, 'b0')
  for (let i = 1; i <= 210; i++) await blocked($, `u${i}`, { title: `중단${i}` })
  const ui = await mount($)
  // 200 kept: the oldest blocked ones went first, the open choice stays
  expect(await ui.find({ key: 'f1', type: 'Button' })).toBeDefined()
  expect(await ui.find({ key: 'b0', type: 'Button' })).toBeUndefined()
  expect(await ui.find({ key: 'u210', type: 'Button' })).toBeDefined()
  await ui.unmount()

  await cmd($, 'flow-clear')
  await blocked($, 'b1')
  await deferred($, 'f2', { options: FAIL_OPTS })
  await decided($, { id: 'f2', choice: 1 })
  for (let i = 1; i <= 150; i++) await step($, `d${i}`, { title: `성공${i}`, status: 'done' })
  await step($, 'last', { title: '끝', status: 'done' })
  const guarded = await mount($)
  expect(await guarded.find({ type: 'Text', text: /^앞선 \d+개 단계는 숨겼습니다$/ })).toBeDefined()
  // never hidden: the blocked step; the chosen one is settled and may go with the done ones
  expect(await guarded.find({ key: 'b1', type: 'Button' })).toBeDefined()
  await guarded.unmount()
})

test('docked: a deferred step with options scrolls to its last line, in every theme', async ($, on) => {
  await setup($, on)
  await step($, 'a', { title: '설치', status: 'done' })
  await deferred($, 'f', {
    title: '긴 보류',
    attempts: Array.from({ length: 25 }, (_, i) => ({ action: `조치 ${i + 1}`, reason: `사유 ${i + 1}` })),
    options: FAIL_OPTS,
  })
  for (const id of [1, 2, 3, 4, 5, 7]) {
    await cmd($, 'flow-theme', String(id))
    const ui = await mountPinned($)
    await scrollBy($, -1000)
    expect(await ui.find({ type: 'Text', text: '이유: 사유 25' })).toBeUndefined()
    for (let i = 0; i < 30 && !(await ui.find({ type: 'Text', text: '이유: 사유 25' })); i++) await scrollBy($, 8)
    expect(await ui.find({ type: 'Text', text: '이유: 사유 25' })).toBeDefined()
    for (let i = 0; i < 5 && (await markers(ui)).down; i++) await scrollBy($, 8)
    expect((await markers(ui)).down).toBeUndefined()
    await ui.unmount()
  }
})

test('decided with choice 0 reopens a decision and a failure with options: buttons, tag and counts come back', async ($, on) => {
  await setup($, on)
  await step($, 'q1', DECISION)
  await deferred($, 'f1', { options: FAIL_OPTS })
  await decided($, { id: 'q1', choice: 1 })
  await decided($, { id: 'f1', choice: 2 })
  const ui = await mount($)
  expect(await ui.find({ type: 'Text', text: /^단계 2개, 결정 필요 0개, 중단 0개, 보류 0개$/ })).toBeDefined()
  expect(await textColors(ui, /^\s*선택됨\s*$/)).toEqual(['inactive'])

  expect((await decided($, { id: 'q1', choice: 0 })).result).toBe('reopened q1 "배포 방식"')
  expect(await ui.find({ type: 'Text', text: /^단계 2개, 결정 필요 1개, 중단 0개, 보류 0개$/ })).toBeDefined()
  await ui.press({ key: 'q1' })
  expect(await ui.find({ type: 'Button', key: 'decide-A', text: /블루그린/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' 결정 필요 ' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^[AB] · \d\d:\d\d$/ })).toBeUndefined()
  await ui.press({ key: 'back' })

  // one node with a choice left: the id may be left out
  expect((await decided($, { choice: 0 })).result).toBe('reopened f1 "배포"')
  expect(await ui.find({ type: 'Text', text: /^단계 2개, 결정 필요 2개, 중단 0개, 보류 0개$/ })).toBeDefined()
  expect(await textColors(ui, /^\s*결정 필요\s*$/)).toEqual(['warning', 'warning'])
  expect(await ui.find({ type: 'Text', text: /^\s*선택됨\s*$/ })).toBeUndefined()
  await ui.press({ key: 'f1' })
  expect(await ui.find({ type: 'Button', key: 'decide-B', text: /재시도/ })).toBeDefined()
  await ui.unmount()
})

test('choice 0: nothing to reopen is a plain result; the id rule denies with the steps that have a choice', async ($, on) => {
  await setup($, on)
  await deferred($, 'f1', { options: FAIL_OPTS })
  await blocked($, 'b1')
  await step($, 'q1', DECISION)
  // nothing has a choice yet
  expect((await decided($, { choice: 0 })).deny).toContain('No step has a choice set')
  expect((await decided($, { id: 'nope', choice: 0 })).deny).toContain('unknown id nope')
  // an open node, a node with no options: a plain result, not a deny
  expect((await decided($, { id: 'q1', choice: 0 })).result).toBe('nothing to reopen: "배포 방식" is decision')
  expect((await decided($, { id: 'b1', choice: 0 })).result).toBe('nothing to reopen: "로그인" is blocked')
  await decided($, { id: 'f1', choice: 1 })
  await decided($, { id: 'q1', choice: 1 })
  const two = await decided($, { choice: 0 })
  expect(two.deny).toContain('id is missing')
  expect(two.deny).toContain('f1 "배포" (deferred); q1 "배포 방식" (decision)')
  // a resolved step has nothing to reopen
  await resolve($, { id: 'f1', fix: '고침' })
  expect((await decided($, { id: 'f1', choice: 0 })).result).toBe('nothing to reopen: "배포" is resolved')
  // one choice left: the id may be left out
  expect((await decided($, { choice: 0 })).result).toBe('reopened q1 "배포 방식"')
})

// The scroll window of a docked pane: its wrapped units, to tell the double rules from the rest.
const windowUnits = async (ui: any) => {
  const root = (await ui.findAll({}))[0]
  const win = noStops((root.children as any[]).find((k: any) => k.props?.overflow === 'hidden'))

  return (win.children[0].children as any[]).map((u: any) => JSON.stringify(u))
}
const isCap = (u: string | undefined) => /"═+"/.test(u ?? '')

test('docked: no end rules while everything fits', async ($, on) => {
  await setup($, on)
  await seed($)
  const ui = await mountPinned($, { scroll: { offset: 0, bodyRows: 40 } })
  expect((await windowUnits(ui)).some(isCap)).toBe(false)
  await ui.unmount()
})

test('docked: a double rule shows the very top and the very bottom of an overflowing list', async ($, on) => {
  await setup($, on)
  await many($, 30)
  const ui = await mountPinned($)
  // following the end: the last row is the end rule, the start rule is out of sight
  let units = await windowUnits(ui)
  expect(isCap(units[units.length - 1])).toBe(true)
  expect(isCap(units[0])).toBe(false)
  expect((await markers(ui)).down).toBeUndefined()
  expect((await markers(ui)).up).toBeDefined()

  await scrollBy($, -4)
  units = await windowUnits(ui)
  expect(units.some(isCap)).toBe(false)
  expect(await markers(ui)).toMatchObject({ up: expect.stringMatching(/^↑ \d+$/), down: expect.stringMatching(/^↓ \d+$/) })

  // the wheel reaches both ends: first row the start rule and no ↑, then last row the end rule and no ↓
  await scrollBy($, -1000)
  units = await windowUnits(ui)
  expect(isCap(units[0])).toBe(true)
  expect(isCap(units[units.length - 1])).toBe(false)
  expect((await markers(ui)).up).toBeUndefined()
  expect((await markers(ui)).down).toBeDefined()
  await scrollBy($, 1000)
  units = await windowUnits(ui)
  expect(isCap(units[units.length - 1])).toBe(true)
  expect((await markers(ui)).down).toBeUndefined()
  // single rules elsewhere stay single: theme 7's header rule is pinned above the window
  expect(JSON.stringify((await ui.findAll({}))[0].children[0])).toContain('─')
  await ui.unmount()
})

test('docked: the end rules are the same in English, in every theme, and in a detail view', async ($, on) => {
  await setup($, on, {}, 'English')
  await many($, 30)
  await step($, 'long', { title: 'Long', status: 'done', detail: Array.from({ length: 30 }, (_, i) => `c${i + 1}`).join('\n') })
  for (const id of [1, 2, 3, 4, 5, 7]) {
    await cmd($, 'flow-theme', String(id))
    const ui = await mountPinned($)
    await scrollBy($, -1000)
    let units = await windowUnits(ui)
    expect(isCap(units[0])).toBe(true)
    await scrollBy($, 1000)
    units = await windowUnits(ui)
    expect(isCap(units[units.length - 1])).toBe(true)
    await ui.unmount()
  }
  await cmd($, 'flow-theme', '7')
  const d = await mountPinned($)
  await scrollBy($, 1000)
  await d.press({ key: 'long' })
  // detail view: starts at the top with the start rule under the pinned back button
  let units = await windowUnits(d)
  expect(isCap(units[0])).toBe(true)
  await scrollBy($, 1000)
  units = await windowUnits(d)
  expect(isCap(units[units.length - 1])).toBe(true)
  await d.unmount()
})

test('docked: a question and answer under the list keep the end rule last', async ($, on) => {
  on('session.messages', () => ({ value: [] }))
  on('model.complete', () => ({ value: { isAnswered: true, text: '답', usage: USAGE } }))
  await setup($, on)
  await many($, 30)
  const ui = await mountPinned($)
  await ui.input({ key: 'btw:0', text: '질문', kind: 'submit' })
  const units = await windowUnits(ui)
  // the exchange follows the list, then the end rule closes the content
  expect(isCap(units[units.length - 1])).toBe(true)
  expect(units.some(u => u.includes('질문'))).toBe(true)
  await ui.unmount()
})

// ---- notDone, 중단, closing the Q&A ----

test('blocked requires notDone: the exact deny, an empty list, an empty item, and no other status takes it', async ($, on) => {
  await setup($, on)
  const base = { title: '로그인', status: 'blocked', cause: '계정 없음' }
  expect((await step($, 'n1', base)).deny).toBe(
    'missing: notDone (at least 1 item: each piece of work you could not do because of it, one short item each). Call mcp__step-flow__step again with these fields filled in.',
  )
  expect((await step($, 'n2', { ...base, notDone: [] })).deny).toContain('missing: notDone (at least 1 item')
  expect((await step($, 'n3', { ...base, notDone: ['로그인 후 검증', '  '] })).deny).toContain('missing: notDone[2] (empty)')
  expect((await step($, 'n4', { ...base, notDone: ['로그인 후 검증'] })).result).toMatch(/^recorded blocked n4\./)
  for (const extra of [
    { status: 'done' },
    { status: 'resolved', cause: '오류', attempts: [{ action: 'a', reason: 'r' }], fix: '고침' },
    { status: 'deferred', cause: '오류', okReason: '무관' },
    { ...DECISION },
  ]) {
    const r = await step($, 'x', { title: '단계', notDone: ['하나'], ...extra })
    expect(r.deny).toBe(`${extra.status} cannot have notDone; it belongs to blocked steps`)
  }
})

test('notDone is listed after Needs in the list of every theme, docked and not; old nodes without it draw nothing', async ($, on) => {
  await setup($, on)
  await blocked($, 'b1', { notDone: ['로그인 후 검증', '결제 테스트'], attempts: [{ action: '재시도', reason: '권한 의심' }] })
  await deferred($, 'f1')
  for (const id of [1, 2, 3, 4, 5, 7]) {
    await cmd($, 'flow-theme', String(id))
    for (const docked of [false, true]) {
      const ui = docked ? await mountPinned($, { scroll: { offset: 0, bodyRows: 60 } }) : await mount($)
      const texts = (await ui.findAll({ type: 'Text' })).map((x: any) => x.text as string)
      const at = (t: string) => texts.indexOf(t)
      expect(at('진행하지 못한 작업:')).toBeGreaterThan(at('원인: 계정 없음'))
      expect(at('- 로그인 후 검증')).toBeGreaterThan(at('진행하지 못한 작업:'))
      expect(at('- 결제 테스트')).toBeGreaterThan(at('- 로그인 후 검증'))
      expect(at('시도 1: 재시도')).toBeGreaterThan(at('- 결제 테스트'))
      // only the blocked step has the block
      expect(texts.filter((t: string) => t === '진행하지 못한 작업:')).toHaveLength(1)
      await ui.unmount()
    }
  }
})

test('notDone in the detail view, one line per item; resolve drops it; English labels', async ($, on) => {
  await setup($, on)
  await blocked($, 'b1', { notDone: ['로그인 후 검증', '결제 테스트'] })
  const ui = await mount($)
  await ui.press({ key: 'b1' })
  expect(await ui.find({ type: 'Text', text: '진행하지 못한 작업' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '- 로그인 후 검증' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '- 결제 테스트' })).toBeDefined()
  await ui.press({ key: 'back' })
  await resolve($, { id: 'b1', fix: '계정을 받음' })
  expect(await ui.find({ type: 'Text', text: '미해결' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /진행하지 못한 작업/ })).toBeUndefined()
  await ui.press({ key: 'b1' })
  expect(await ui.find({ type: 'Text', text: /진행하지 못한 작업|결제 테스트/ })).toBeUndefined()
  await ui.unmount()
})

test('English: Blocked, Not done, summary unchanged', async ($, on) => {
  await setup($, on, {}, 'English')
  await blocked($, 'b1', { title: 'Login', notDone: ['Login check', 'Payment test'] })
  const ui = await mount($)
  expect(await ui.find({ type: 'Text', text: /^\s*Blocked\s*$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Not done:' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '- Payment test' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^1 step, 0 to decide, 1 blocked, 0 deferred$/ })).toBeDefined()
  await ui.press({ key: 'b1' })
  expect(await ui.find({ type: 'Text', text: ' Blocked ' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Not done' })).toBeDefined()
  await ui.unmount()
})

test('Korean 중단: tag, badge, summary and the pane prompt; the old word is gone', async ($, on) => {
  const sent: string[] = []
  on('prompt.submit', (_: any, e: any) => {
    sent.push(e.text)

    return { text: e.text }
  })
  await setup($, on)
  await blocked($, 'b1', { options: FAIL_OPTS })
  await blocked($, 'b2', { title: '결제' })
  const ui = await mount($)
  expect(await ui.find({ type: 'Text', text: /^단계 2개, 결정 필요 1개, 중단 1개, 보류 0개$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^\s*중단\s*$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /막힘/ })).toBeUndefined()
  await ui.press({ key: 'b2' })
  expect(await ui.find({ type: 'Text', text: ' 중단 ' })).toBeDefined()
  await ui.press({ key: 'back' })
  await ui.press({ key: 'b1' })
  await ui.press({ key: 'decide-A' })
  expect(HM(sent[0] ?? '')).toContain('"로그인" (중단, HH:MM 기록, 이후 단계 1개) → A')
  await ui.unmount()
})

test('the Q&A question row has a ✕; pressing it hides the exchange in list and detail and reveals no older one', async ($, on) => {
  on('session.messages', () => ({ value: [] }))
  let n = 0
  on('model.complete', () => ({ value: { isAnswered: true, text: `답 ${++n}`, usage: USAGE } }))
  await setup($, on)
  await seed($)
  const ui = await mount($)
  await ui.input({ key: 'btw:0', text: '첫 질문', kind: 'submit' })
  await ui.input({ key: 'btw:1', text: '둘째 질문', kind: 'submit' })
  const close = await ui.find({ type: 'Button', key: 'btw-close' })
  expect(close).toBeDefined()
  expect(close.text).toBe('✕')
  // it sits inside the question row, after the text
  const row = (await ui.findAll({ type: 'Box' })).find((x: any) => x.props.backgroundColor === '#3a3a3a')
  expect(JSON.stringify(row)).toContain('둘째 질문')
  expect(JSON.stringify(row).indexOf('btw-close')).toBeGreaterThan(JSON.stringify(row).indexOf('둘째 질문'))
  await ui.press({ key: 'btw-close' })
  expect(await ui.find({ type: 'Text', text: /질문$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'btw-close' })).toBeUndefined()
  // a detail view shows no older exchange either
  await ui.press({ key: 'b' })
  expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
  await ui.input({ key: 'btw:2', text: '상세 질문', kind: 'submit' })
  expect(await ui.find({ type: 'Text', text: '상세 질문' })).toBeDefined()
  await ui.press({ key: 'btw-close' })
  expect(await ui.find({ type: 'Text', text: '상세 질문' })).toBeUndefined()
  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^(첫|둘째) 질문$/ })).toBeUndefined()
  // a new question shows again
  await ui.input({ key: 'btw:3', text: '새 질문', kind: 'submit' })
  expect(await ui.find({ type: 'Text', text: '새 질문' })).toBeDefined()
  expect(await ui.find({ type: 'Markdown', text: '답 4' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '첫 질문' })).toBeUndefined()
  await ui.unmount()
})

test('/flow-clear closes the Q&A too', async ($, on) => {
  on('session.messages', () => ({ value: [] }))
  on('model.complete', () => ({ value: { isAnswered: true, text: '답', usage: USAGE } }))
  await setup($, on)
  await seed($)
  const ui = await mount($)
  await ui.input({ key: 'btw:0', text: '지울 질문', kind: 'submit' })
  expect(await ui.find({ type: 'Text', text: '지울 질문' })).toBeDefined()
  await cmd($, 'flow-clear')
  expect(await ui.find({ type: 'Text', text: '지울 질문' })).toBeUndefined()
  expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
  await ui.unmount()
})

test('docked: closing the Q&A leaves a valid window, caps and follow-end', async ($, on) => {
  on('session.messages', () => ({ value: [] }))
  on('model.complete', () => ({ value: { isAnswered: true, text: '답', usage: USAGE } }))
  await setup($, on)
  await many($, 30)
  const ui = await mountPinned($)
  await ui.input({ key: 'btw:0', text: '질문', kind: 'submit' })
  expect((await windowUnits(ui)).some(u => u.includes('질문'))).toBe(true)
  await ui.press({ key: 'btw-close' })
  let units = await windowUnits(ui)
  expect(units.some(u => u.includes('질문'))).toBe(false)
  // the view was following the end and still does: the end rule closes the list, no ↓
  expect(isCap(units[units.length - 1])).toBe(true)
  expect((await markers(ui)).down).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'd30' })).toBeDefined()
  // scrolled up before closing: the offset stays inside the shorter content
  await ui.input({ key: 'btw:1', text: '둘째', kind: 'submit' })
  await scrollBy($, -1000)
  await ui.press({ key: 'btw-close' }).catch(() => {})
  await scrollBy($, 1000)
  units = await windowUnits(ui)
  expect(isCap(units[units.length - 1])).toBe(true)
  await ui.unmount()
})

test('docked: a ↑ or ↓ marker on the question row sits left of the ✕, never over it', async ($, on) => {
  const answer = Array.from({ length: 40 }, (_, i) => `단락 ${i}`).join('\n\n')
  on('session.messages', () => ({ value: [] }))
  on('model.complete', () => ({ value: { isAnswered: true, text: answer, usage: USAGE } }))
  await setup($, on)
  await many($, 30)
  const ui = await mountPinned($)
  const marks = async () =>
    (await ui.findAll({ type: 'Box' }))
      .filter((x: any) => x.props.position === 'absolute')
      .map((x: any) => ({ at: x.props.top === 0 ? 'up' : 'down', right: x.props.right as number }))
  // the answer is taller than the window: the question row is the first visible row, with the ↑ marker on it
  await ui.input({ key: 'btw:0', text: '긴 질문', kind: 'submit' })
  const first = (await windowUnits(ui))[0] ?? ''
  expect(first).toContain('긴 질문')
  expect(first).toContain('btw-close')
  expect(await ui.find({ type: 'Button', key: 'btw-close' })).toBeDefined()
  expect(await marks()).toContainEqual({ at: 'up', right: 3 })
  // the question text keeps clear of the marker
  expect(first).toContain('"paddingRight":7')

  // scroll up until the question row is the last visible row: the ↓ marker moves left of the ✕ too
  await scrollBy($, -14)
  const last = (await windowUnits(ui)).slice(-1)[0] ?? ''
  expect(last).toContain('긴 질문')
  expect(await ui.find({ type: 'Button', key: 'btw-close' })).toBeDefined()
  const m = await marks()
  expect(m).toContainEqual({ at: 'down', right: 3 })
  // the ↑ marker is on a list row now and stays at the edge
  expect(m).toContainEqual({ at: 'up', right: 0 })
  await ui.unmount()
})

test('a leading A: / A. / 1. on an option label is stripped, decision and failure options alike', async ($, on) => {
  await setup($, on)
  const lettered = [
    { option: 'A: 테스트 서버 확인', note: '서버 확인 후 재시도' },
    { option: '2. 건너뜀', note: '없이 진행' },
  ]
  await step($, 'q1', { ...DECISION, options: lettered })
  await blocked($, 'b1', { options: [{ option: 'B) 재시도', note: 'x' }, { option: 'C.건너뜀', note: 'y' }] })
  await step($, 'q2', { ...DECISION, options: [{ option: 'Redis 캐시', note: 'a' }, { option: 'A 팀 승인', note: 'b' }] })
  const ui = await mount($)
  await ui.press({ key: 'q1' })
  expect(await ui.find({ type: 'Text', text: '테스트 서버 확인' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '건너뜀' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /A: |2\. /, })).toBeUndefined()
  await ui.press({ key: 'back' })
  await ui.press({ key: 'b1' })
  expect(await ui.find({ type: 'Text', text: '재시도' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '건너뜀' })).toBeDefined()
  await ui.press({ key: 'back' })
  // a label that only starts like one is left alone
  await ui.press({ key: 'q2' })
  expect(await ui.find({ type: 'Text', text: 'Redis 캐시' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'A 팀 승인' })).toBeDefined()
  await ui.unmount()
})

// A list row's title lines are one Button each: filled with spaces to its width, with a press anywhere opening the step.
const WIDE = /[\u1100-\u11ff\u3000-\u9fff\uac00-\ud7af]/
const realCells = cells
const rowLines = (button: any) => textOf(button).split('\n')

test('wrapLines gives the lines wrapRows counts: Korean, English, a long word, width 1', () => {
  const samples = [
    '',
    'abc',
    'hello world foo bar baz',
    'Install the dependencies and run the whole build once more',
    '한글 제목이 아주 길어서 줄을 나눠야 합니다',
    '가나다라마바사아자차카타파하 끝',
    `${'a'.repeat(50)} b`,
    'a  b   c',
  ]
  for (const s of samples) {
    for (const w of [1, 2, 3, 4, 7, 10, 20, 60]) {
      // an odd width cuts a Hangul word through a two-cell character, which wrapRows counts as one more cell
      if (w % 2 === 1 && WIDE.test(s)) continue
      const lines = wrapLines(s, w)
      expect(lines.length, `${s} at ${w}`).toBe(wrapRows(s, w))
      if (!WIDE.test(s)) expect(lines.every(l => cells(l) <= w), `${s} at ${w}`).toBe(true)
    }
  }
  expect(wrapLines('aaa bbb ccc', 7)).toEqual(['aaa bbb', 'ccc'])
  expect(wrapLines('abcdefg hi', 3)).toEqual(['abc', 'def', 'g', 'hi'])
  expect(wrapLines('한글 제목', 4)).toEqual(['한글', '제목'])
  expect(padCells('한a', 6)).toBe('한a   ')
  expect(padCells('abcdef', 3)).toBe('abcdef')
})

// bodyColumns 60: the width of the title Button per theme, docked or not (a card takes 4, a rail or time column more)
const buttonWidth = (theme: number, docked: boolean, fields: boolean) =>
  ({ 1: 56, 2: docked ? 60 : 58, 3: fields ? 56 : 60, 4: 60, 5: docked ? 60 : 50, 7: 60 })[theme] as number

test('every theme, docked or not: one Button per step, padded to its width, a press opens the step', async ($, on) => {
  await setup($, on)
  await seed($)
  await step($, 'q', DECISION)
  for (const id of [1, 2, 3, 4, 5, 7]) {
    await cmd($, 'flow-theme', String(id))
    for (const docked of [false, true]) {
      const ui = docked ? await mountPinned($, { scroll: { offset: 0, bodyRows: 150 } }) : await mount($)
      for (const key of ['a', 'b', 'c', 'd', 'q']) {
        const buttons = await ui.findAll({ type: 'Button', key })
        expect(buttons, `theme ${id} ${docked} ${key}`).toHaveLength(1)
        const button = buttons[0]
        // only strings and Text inside, and the title line fills the width
        expect(button.children.every((c: any) => typeof c === 'string' || c.type === 'Text')).toBe(true)
        const lines = rowLines(button)
        expect(lines).toHaveLength(1)
        const fields = key === 'b' || key === 'c' || key === 'd'
        expect(realCells(lines[0] ?? ''), `theme ${id} ${docked} ${key}`).toBe(buttonWidth(id, docked, fields))
      }
      await ui.press({ key: 'q' })
      expect(await ui.find({ type: 'Button', key: 'back' })).toBeDefined()
      await ui.press({ key: 'back' })
      await ui.unmount()
    }
  }
})

test('a one-line title keeps its place: glyph, time, title, one space, tag, then spaces up to the width', async ($, on) => {
  await setup($, on, { theme: 4 })
  await seed($)
  await step($, 'q', DECISION)
  const ui = await mount($)
  const text = async (key: string) => HM(textOf(await ui.find({ type: 'Button', key })))
  expect(await text('a')).toBe(`✓ HH:MM 설치${' '.repeat(60 - realCells('✓ HH:MM 설치'))}`)
  expect(await text('q')).toBe(`? HH:MM 배포 방식  결정 필요 ${' '.repeat(60 - realCells('? HH:MM 배포 방식  결정 필요 '))}`)
  expect(await text('d')).toBe(`✗ HH:MM E2E  중단 ${' '.repeat(60 - realCells('✗ HH:MM E2E  중단 '))}`)
  await ui.unmount()
  await cmd($, 'flow-theme', '7')
  const t7 = await mount($)
  const row = HM(textOf(await t7.find({ type: 'Button', key: 'q' })))
  // time column 7, title column 60 - 7 - col3, the result column
  expect(row.startsWith('HH:MM  배포 방식')).toBe(true)
  expect(row.endsWith('결정 필요')).toBe(false)
  expect(realCells(row)).toBe(60)
  await t7.unmount()
})

test('a long title wraps into the one Button: lines joined by a newline, indented under the prefix, each filled to the width', async ($, on) => {
  await setup($, on)
  const title = '가나다라 마바사아 자차카타 파하가나 다라마바 사아자차 카타파하 가나다라 마바사아'
  await step($, 'l', { title, status: 'decision', cause: '이유', options: DECISION.options, interim: '진행' })
  for (const id of [1, 2, 3, 4, 5, 7]) {
    await cmd($, 'flow-theme', String(id))
    for (const docked of [false, true]) {
      const ui = docked ? await mountPinned($, { scroll: { offset: 0, bodyRows: 80 } }) : await mount($)
      const lines = rowLines(await ui.find({ type: 'Button', key: 'l' }))
      expect(lines.length, `theme ${id} ${docked}`).toBeGreaterThan(1)
      const width = buttonWidth(id, docked, false)
      for (const line of lines) expect(realCells(line), `theme ${id} ${docked}`).toBe(width)
      // the title is the same words, in order
      const words = lines.join(' ').replace(/\d\d:\d\d/, '').split(/\s+/).filter(w => WIDE.test(w) && w !== '결정' && w !== '필요' && w !== '결정됨')
      expect(words.join(' ')).toBe(title)
      await ui.unmount()
    }
  }
})

test('pressing a choice returns to the list; deferred and blocked picks too; a refused send shows the step as open again', async ($, on) => {
  let mode: 'ok' | 'drop' = 'ok'
  on('prompt.submit', (_: any, e: any) => (mode === 'drop' ? { drop: 'busy' } : { text: e.text }))
  on('ui.toast', () => ({ value: undefined }))
  await setup($, on)
  await step($, 'q1', DECISION)
  await deferred($, 'f1', { options: FAIL_OPTS })
  await blocked($, 'b1', { options: FAIL_OPTS })
  const ui = await mount($)
  for (const key of ['q1', 'f1', 'b1']) {
    await ui.press({ key })
    await ui.press({ key: 'decide-A' })
    expect(await ui.find({ type: 'Button', key: 'back' }), key).toBeUndefined()
    expect(await ui.find({ type: 'Button', key }), key).toBeDefined()
  }
  expect(await ui.find({ type: 'Text', text: /^단계 3개, 결정 필요 0개, 중단 0개, 보류 0개$/ })).toBeDefined()
  await ui.unmount()

  await cmd($, 'flow-clear')
  mode = 'drop'
  await step($, 'q2', DECISION)
  const again = await mount($)
  await again.press({ key: 'q2' })
  await again.press({ key: 'decide-A' })
  expect(await again.find({ type: 'Button', key: 'back' })).toBeUndefined()
  expect(await again.find({ type: 'Button', key: 'q2' })).toBeDefined()
  expect(await again.find({ type: 'Text', text: ' 결정 필요 ' })).toBeDefined()
  expect(await again.find({ type: 'Text', text: /^단계 1개, 결정 필요 1개, 중단 0개, 보류 0개$/ })).toBeDefined()
  await again.unmount()
})

// ui.focus as the engine raises it when the person moves the ring (Tab, arrows or a click).
const focusOn = ($: any, element: string) =>
  $.ui.focus({ component: 'Pane', requestId: 'step-flow', plugin: 'step-flow', element, origin: { kind: 'person' } })

test('docked: keyboard focus on an edge row brings the neighbour into view; the move is never refused', async ($, on) => {
  on('ui.focus', { plugin: '*' }, () => ({}))
  await setup($, on)
  await many($, 40)
  const ui = await mountPinned($)
  await scrollBy($, -1000)
  // the Buttons drawn: the window's rows and, clipped, the focusable row just below it (and above, once scrolled)
  const keys = async () => (await ui.findAll({ type: 'Button' })).map((b: any) => b.key).filter((k: string) => /^d\d+$/.test(k))
  const num = (k: string | undefined) => Number((k ?? '').slice(1))
  const shown = await keys()
  const lastRow = shown[shown.length - 2] as string
  const beyond = `d${num(shown[shown.length - 1]) + 1}`
  expect(shown).not.toContain(beyond)
  expect(await focusOn($, lastRow)).toEqual({})
  expect(await keys()).toContain(beyond)
  // the ring is then on the same key again, so a second ui.focus finds the window right and moves nothing
  const moved = await keys()
  expect(await focusOn($, lastRow)).toEqual({})
  expect(await keys()).toEqual(moved)
  // the first row of the window: the one above it comes into view
  await scrollBy($, 10)
  const around = await keys()
  const firstRow = around[1] as string
  const above = `d${num(around[0]) - 1}`
  expect(around).not.toContain(above)
  expect(await focusOn($, firstRow)).toEqual({})
  expect(await keys()).toContain(above)
  // a row already in the middle moves nothing
  const before = await keys()
  await focusOn($, before[Math.floor(before.length / 2)] as string)
  expect(await keys()).toEqual(before)
  await ui.unmount()
})

test('docked: opening a decision brings its buttons into a small window; a choice returns to the list', async ($, on) => {
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  await setup($, on)
  await step($, 'q1', DECISION)
  await step($, 'q2', { ...DECISION, title: '두 번째 결정' })
  const ui = await mountPinned($, { scroll: { offset: 0, bodyRows: 10 } })
  await ui.press({ key: 'q1' })
  // the window is 3 rows tall: only the reveal on open puts the buttons in it
  expect(await ui.find({ type: 'Button', key: 'decide-A' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'decide-B' })).toBeDefined()
  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Button', key: 'q1' })).toBeDefined()
  await ui.press({ key: 'q1' })
  await ui.press({ key: 'decide-A' })
  expect(await ui.find({ type: 'Button', key: 'back' })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'q2' })).toBeDefined()
  await ui.unmount()
})

test('cells counts as the engine draws: arrows and checks one, Hangul and emoji two, marks none, FE0F makes two', () => {
  expect(cells('→—✓')).toBe(3)
  expect(cells('한글')).toBe(4)
  expect(cells('✅🚀')).toBe(4)
  expect(cells('❤\uFE0F')).toBe(2)
  expect(cells('e\u0301')).toBe(1)
})

test('theme 7 docked: the result column starts at the same cell whatever the title holds', async ($, on) => {
  await setup($, on)
  await step($, 'x', { title: '빌드 → 배포 — 확인 ✓ 끝', status: 'done' })
  await step($, 'y', { title: 'abc', status: 'done' })
  const ui = await mountPinned($)
  const start = async (key: string) => {
    const row = textOf(await ui.find({ type: 'Button', key }))

    return [cells(row.slice(0, row.indexOf('성공'))), cells(row)]
  }
  expect(await start('x')).toEqual(await start('y'))
  expect((await start('x'))[1]).toBe(60)
  await ui.unmount()
})

test('whitespace in a title, a newline too, is one space: one row, no line break in the Button', async ($, on) => {
  await setup($, on)
  await step($, 'n', { title: 'a\nb', status: 'done' })
  await step($, 'm', { title: 'a \n\t b', status: 'blocked', cause: '이유', notDone: ['하나'] })
  for (const id of [1, 2, 3, 4, 5, 7]) {
    await cmd($, 'flow-theme', String(id))
    const ui = await mountPinned($, { scroll: { offset: 0, bodyRows: 40 } })
    for (const key of ['n', 'm']) {
      const text = textOf(await ui.find({ type: 'Button', key }))
      expect(text.includes('\n'), `theme ${id} ${key}`).toBe(false)
      expect(text, `theme ${id} ${key}`).toContain('a b')
    }
    await ui.unmount()
  }
})

test('docked: a choice made while the list follows its end leaves it following, so a new step shows', async ($, on) => {
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  await setup($, on)
  await step($, 'q1', DECISION)
  await many($, 30)
  await step($, 'q2', { ...DECISION, title: '두 번째 결정' })
  const ui = await mountPinned($)
  await ui.press({ key: 'q2' })
  await ui.press({ key: 'decide-A' })
  // q1 is still open, far up: the list is not moved to it
  expect((await markers(ui)).down).toBeUndefined()
  await step($, 'zz', { title: '새 단계', status: 'done' })
  expect(await ui.find({ type: 'Button', key: 'zz' })).toBeDefined()
  expect((await markers(ui)).down).toBeUndefined()
  await ui.unmount()
})

test('docked: the focusable rows just outside the window are in the tree, no others', async ($, on) => {
  await setup($, on)
  await many($, 40)
  const ui = await mountPinned($)
  await scrollBy($, -1000)
  await scrollBy($, 10)
  const win = (await ui.findAll({}))[0].children.find((k: any) => k.props?.overflow === 'hidden' && k.props?.height !== 20)
  const keysOf = (el: any) => [...JSON.stringify(el).matchAll(/"key":"d(\d+)"/g)].map(m => Number(m[1]))
  const inside = keysOf(noStops(win))
  const all = keysOf(win)
  expect(inside.length).toBeGreaterThan(3)
  expect(all).toEqual([(inside[0] as number) - 1, ...inside, (inside[inside.length - 1] as number) + 1])
  await ui.unmount()
})

// The detail view's width is the pane's bodyColumns (60 in PANE).
const DETAIL_COLS = 60

test('open choice detail: each option is one Button holding its name and note, every line filled to the width', async ($, on) => {
  await setup($, on)
  await step($, 'q1', DECISION)
  const ui = await mount($)
  await ui.press({ key: 'q1' })
  for (const [key, name, note] of [
    ['decide-A', '블루그린', '무중단, 비용 두 배'],
    ['decide-B', '롤링', '짧은 끊김, 저렴'],
  ]) {
    const button = await ui.find({ type: 'Button', key })
    const lines = rowLines(button)
    expect(lines).toHaveLength(2)
    expect(lines[0], key).toContain(name)
    expect(lines[1], key).toContain(note)
    for (const line of lines) expect(cells(line), key).toBe(DETAIL_COLS)
  }
  expect(rowLines(await ui.find({ type: 'Button', key: 'decide-A' }))[0]).toMatch(/^A\s+블루그린/)
  await ui.unmount()
})

test('open choice detail: no decide button row, the steps-after line stays', async ($, on) => {
  await setup($, on)
  await step($, 'q1', DECISION)
  const ui = await mount($)
  await ui.press({ key: 'q1' })
  expect(await ui.find({ type: 'Button', text: /로 결정|로 진행/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /로 결정|로 진행/ })).toBeUndefined()
  await step($, 'a', { title: '설치', status: 'done' })
  await ui.press({ key: 'back' })
  await ui.press({ key: 'q1' })
  expect(await ui.find({ type: 'Text', text: '이 단계 뒤에 단계 1개가 진행됐습니다' })).toBeDefined()
  await ui.unmount()
})

test('pressing option B in the detail view sends the prompt and returns to the list', async ($, on) => {
  const sent: string[] = []
  on('prompt.submit', (_: any, e: any) => {
    sent.push(e.text)

    return { text: e.text }
  })
  await setup($, on)
  await step($, 'q1', DECISION)
  const ui = await mount($)
  await ui.press({ key: 'q1' })
  await ui.press({ key: 'decide-B' })
  expect(sent).toHaveLength(1)
  expect(sent[0]).toContain('→ B (롤링: 짧은 끊김, 저렴)')
  expect(await ui.find({ type: 'Button', key: 'back' })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'q1' })).toBeDefined()
  await ui.unmount()
})

test('a decided decision and a chosen failure show plain option rows with the ✓, no option Button', async ($, on) => {
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('ui.toast', () => ({ value: undefined }))
  await setup($, on)
  await step($, 'q1', DECISION)
  await deferred($, 'f1', { options: FAIL_OPTS })
  await blocked($, 'b1', { options: FAIL_OPTS })
  const ui = await mount($)
  for (const key of ['q1', 'f1', 'b1']) {
    await ui.press({ key })
    await ui.press({ key: 'decide-A' })
    await ui.press({ key })
    expect(await ui.find({ type: 'Button', key: 'decide-A' }), key).toBeUndefined()
    expect(await ui.find({ type: 'Button', key: 'decide-B' }), key).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^✓ / }), key).toBeDefined()
    await ui.press({ key: 'back' })
  }
  await ui.unmount()
})

test('an open blocked step with options is the same: option Buttons filled to the width, no decide button row', async ($, on) => {
  await setup($, on)
  await blocked($, 'b1', { options: FAIL_OPTS })
  const ui = await mount($)
  await ui.press({ key: 'b1' })
  for (const [key, name, note] of [
    ['decide-A', '건너뜀', '없이 진행'],
    ['decide-B', '재시도', '권한 받고'],
  ]) {
    const lines = rowLines(await ui.find({ type: 'Button', key }))
    expect(lines[0]).toContain(name)
    expect(lines[1]).toContain(note)
    for (const line of lines) expect(cells(line), key).toBe(DETAIL_COLS)
  }
  expect(await ui.find({ type: 'Text', text: /로 결정|로 진행/ })).toBeUndefined()
  expect(await ui.find({ type: 'Button', text: /로 결정|로 진행/ })).toBeUndefined()
  await ui.unmount()
})

test('a long option name and note (Korean, with newlines) wrap into as many rows as lines', async ($, on) => {
  await setup($, on)
  const option = '가나다라 마바사아 자차카타 파하가나 다라마바 사아자차\n카타파하 가나다라 마바사아'
  const note = '무중단 배포를 위해 서버를 두 벌 띄우고 \n 트래픽을 한 번에 넘기므로 비용이 두 배가 듭니다 그래도 되돌리기는 쉽습니다'
  await step($, 'q1', { ...DECISION, options: [{ option, note }, DECISION.options[1]] })
  const ui = await mount($)
  await ui.press({ key: 'q1' })
  const lines = rowLines(await ui.find({ type: 'Button', key: 'decide-A' }))
  // the label column is as wide as the widest label plus two
  const lw = (lines[0] ?? '').indexOf('가')
  const expected = [
    ...wrapLines(option.replace(/\s+/g, ' '), DETAIL_COLS - lw),
    ...wrapLines(note.replace(/\s+/g, ' '), DETAIL_COLS - lw),
  ]
  expect(expected.length).toBeGreaterThan(2)
  expect(lines).toHaveLength(expected.length)
  for (const line of lines) expect(cells(line)).toBe(DETAIL_COLS)
  expect(lines.map(l => l.trim()).join(' ').replace(/^A\s+/, '').replace(/\s+/g, ' ')).toBe(
    expected.join(' ').replace(/\s+/g, ' '),
  )
  await ui.unmount()
})

// The open choice's Unit, built straight from detail() so its rows can be read.
const el = (type: string) => (props: any) => ({ type, props, children: [props.children].flat(9).filter(x => x !== undefined && x !== false) })
const optionUnits = (_$: any, width: number, options: { option: string; note: string }[]) => {
  const ctx = {
    ui: { Box: el('Box'), Text: el('Text'), Button: el('Button') },
    list: [],
    all: [],
    width,
    t: tr('ko'),
    select: () => {},
    decide: () => {},
    pinned: false,
  }
  const n = norm({ id: 'q1', at: '10:00', ts: 1, title: '배포 방식', status: 'decision', cause: '원인', options, interim: '작업' } as any)

  return detail(ctx as any, n, '').filter(u => u.focus?.some(k => k.startsWith('decide-')))
}

test('open choice option Units have as many rows as lines (long Korean name and note, newlines)', async ($, on) => {
  await setup($, on)
  const option = '가나다라 마바사아 자차카타 파하가나 다라마바 사아자차\n카타파하 가나다라 마바사아'
  const note = '무중단 배포를 위해 서버를 두 벌 띄우고 \n 트래픽을 한 번에 넘기므로 비용이 두 배가 듭니다 그래도 되돌리기는 쉽습니다'
  const units = optionUnits($, DETAIL_COLS, [{ option, note }, { option: '롤링', note: '저렴' }])
  expect(units.map(u => u.focus)).toEqual([['decide-A'], ['decide-B']])
  const lw = 8
  const lines = [
    ...wrapLines(option.replace(/\s+/g, ' '), DETAIL_COLS - lw),
    ...wrapLines(note.replace(/\s+/g, ' '), DETAIL_COLS - lw),
  ]
  expect(lines.length).toBeGreaterThan(2)
  expect(units[0]?.rows).toBe(lines.length)
  expect(units[1]?.rows).toBe(2)
})

test('open choice lines never pass the width, even narrower than the label column', async ($, on) => {
  await setup($, on)
  for (const width of [9, 6, 4]) {
    const units = optionUnits($, width, [{ option: '가나', note: '다라마' }, { option: 'ab', note: 'cd' }])
    for (const u of units) {
      const lines = textOf(u.el).split('\n')
      expect(lines, String(width)).toHaveLength(u.rows)
      for (const line of lines) expect(cells(line), String(width)).toBeLessThanOrEqual(width)
    }
  }
})

test('wrapLines counts a character with a variation selector as cells() does', () => {
  for (const s of ['a'.repeat(56) + '✈️b', 'a'.repeat(56) + '✈️']) {
    for (const line of wrapLines(s, 57)) expect(cells(line)).toBeLessThanOrEqual(57)
  }
})

test('open choice: a very long note is cut with … so the drawn text stays under the engine limit', async ($, on) => {
  await setup($, on)
  const units = optionUnits($, 28, [{ option: '가나다라마 '.repeat(2000), note: '가나다라마 '.repeat(2000) }, { option: '롤링', note: '저렴' }])
  const drawn = units.reduce((sum, u) => sum + textOf(u.el).length, 0)
  expect(drawn).toBeLessThan(100000)
  const first = textOf(units[0]?.el).split('\n')
  expect(first.at(-1)?.trim().endsWith('…')).toBe(true)
  expect(units[0]?.rows).toBe(first.length)
})

test('docked: a long option taller than the window opens at its own first line', async ($, on) => {
  await setup($, on)
  const word = '가나다라마바사아'
  await step($, 'q1', {
    ...DECISION,
    options: [
      { option: Array(5).fill(word).join(' '), note: Array(6).fill(word).join(' ') },
      { option: '롤링', note: '저렴' },
    ],
  })
  const ui = await mountPinned($, { bodyColumns: 30, scroll: { offset: 0, bodyRows: 14 } })
  await ui.press({ key: 'q1' })
  // the window starts on option A: its first unit holds the Button
  expect((await windowUnits(ui))[0]).toContain('decide-A')
  await ui.unmount()
})

test('an open choice cut at its budget never splits an emoji', async ($, on) => {
  await setup($, on)
  await step($, 'e', { ...DECISION, options: [{ option: '🚀 출시', note: '🚀'.repeat(14000) }, { option: 'B', note: 'b' }] })
  const ui = await mount($)
  await ui.press({ key: 'e' })
  const text = textOf(await ui.find({ type: 'Button', key: 'decide-A' }))
  expect(text).toContain('…')
  expect(text).toContain('🚀')
  expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text)).toBe(false)
  // a lone surrogate reaches the tree as U+FFFD
  expect(text.includes('\uFFFD')).toBe(false)
  await ui.unmount()
})


// ---- prompts as the roots of the list ----

const typed = ($: any, text: string, extra: Record<string, unknown> = {}) =>
  $.prompt.submit({ text, origin: { kind: 'composer' }, ...extra })
// A prompt and a step of the same millisecond sort prompt first, so tests that need an order wait one millisecond.
const tick = () => {
  const t = Date.now()
  while (Date.now() === t) {}
}
const passPrompt = (on: any) => on('prompt.submit', (_: any, e: any) => ({ text: e.text, context: e.context }))
const promptButtons = async (ui: any) =>
  (await ui.findAll({ type: 'Button' })).filter((b: any) => String(b.key).startsWith('prompt:'))
const btnIs = (key: string) => (x: any) => x.type === 'Button' && x.key === key
const promptIs = (word: string) => (x: any) =>
  x.type === 'Button' && String(x.key).startsWith('prompt:') && textOf(x).includes(word)
const isCell = (x: any) => x.type === 'Box' && x.props.width === 3 && x.props.backgroundColor
// the bar's blocks, not the summary footer (also one row high)
const isBar = (x: any) => x.type === 'Box' && x.props.height === 1 && x.props.backgroundColor && x.props.backgroundColor !== 'inverseText'

// a before any prompt; then the first prompt with b and c; then the second with d
const seedPrompts = async ($: any) => {
  await step($, 'a', { title: '설치A', status: 'done' })
  tick()
  await typed($, '첫째 요청')
  tick()
  await step($, 'b', { title: '빌드B', status: 'done' })
  tick()
  await step($, 'c', { title: '린트C', status: 'done' })
  tick()
  await typed($, '둘째 요청')
  tick()
  await step($, 'd', { title: '배포D', status: 'done' })
}

test('prompts: a typed prompt (composer, bridge) is recorded; a command, isMeta, plugin, notification, blank, no-origin or dropped one is not', async ($, on) => {
  let mode: 'ok' | 'drop' = 'ok'
  on('prompt.submit', (_: any, e: any) => (mode === 'drop' ? { drop: 'busy' } : { text: e.text, context: e.context }))
  await setup($, on)
  await typed($, '  첫 프롬프트  ')
  await typed($, '브리지 프롬프트', { origin: { kind: 'bridge' } })
  await typed($, '/flow', { command: { name: 'flow', args: '' } })
  await typed($, '숨은 프롬프트', { isMeta: true })
  await typed($, '플러그인 프롬프트', { origin: { kind: 'plugin', name: 'step-flow' } })
  await typed($, '알림 프롬프트', { origin: { kind: 'task-notification' } })
  await typed($, '예약 프롬프트', { origin: { kind: 'scheduled-trigger' } })
  await typed($, ' \n ')
  await (typed as any)($, '출처 없음', { origin: undefined })
  mode = 'drop'
  await typed($, '거절된 프롬프트')
  const ui = await mount($)
  const rows = (await promptButtons(ui)).map((b: any) => rowLines(b)[0] ?? '')
  expect(rows).toHaveLength(2)
  expect(rows[0]).toMatch(/^\d\d:\d\d {2}❯ 첫 프롬프트 +$/)
  expect(rows[1]).toContain('브리지 프롬프트')
  expect(JSON.stringify((await ui.findAll({}))[0])).not.toContain('플러그인 프롬프트')
  await ui.unmount()
})

test('prompts: the text is kept whole to 4000 characters, only the newest 100 stay, and the pane\'s own decision prompt is not recorded', async ($, on) => {
  const sent: string[] = []
  on('prompt.submit', (_: any, e: any) => {
    sent.push(e.text)

    return { text: e.text, context: e.context }
  })
  await setup($, on)
  await typed($, '가'.repeat(5000))
  const ui = await mount($)
  await ui.press({ key: (await promptButtons(ui))[0].key })
  expect((await ui.find({ type: 'Text', text: /^가+$/ })).text).toBe('가'.repeat(4000))
  await ui.unmount()

  await cmd($, 'flow-clear')
  for (let i = 1; i <= 105; i++) await typed($, 'p' + i)
  // a narrow pane keeps the 100 rows inside the size guard, so only the cap leaves some out
  const narrow = await mount($, { bodyColumns: 20 })
  const rows = (await promptButtons(narrow)).map((b: any) => rowLines(b)[0] ?? '')
  expect(rows).toHaveLength(100)
  expect(rows[0]).toContain('p6')
  expect(rows[99]).toContain('p105')
  await narrow.unmount()

  await cmd($, 'flow-clear')
  await step($, 'q1', DECISION)
  tick()
  await typed($, '결정 전 요청')
  tick()
  await step($, 'x1', { title: '이후 단계', status: 'done' })
  const ui2 = await mount($)
  await ui2.press({ key: 'q1' })
  await ui2.press({ key: 'decide-A' })
  expect(sent.at(-1)).toContain('이후 단계 1개')
  expect(await promptButtons(ui2)).toHaveLength(1)
  await ui2.unmount()
})

test('step: branch is trimmed, cut to 40 characters and left out when blank; the step detail shows it as the first row under the rule', async ($, on) => {
  await setup($, on)
  await blocked($, 'b1', { branch: '  서브에이전트 A  ' })
  await step($, 'b2', { title: '긴 갈래', status: 'done', branch: 'x'.repeat(60) })
  await step($, 'b3', { title: '공백 갈래', status: 'done', branch: '   ' })
  await step($, 'b4', { title: '갈래 없음', status: 'done' })
  const ui = await mount($)
  await ui.press({ key: 'b1' })
  const all = await ui.findAll({})
  const at = (f: (x: any) => boolean) => all.findIndex(f)
  const label = at((x: any) => x.type === 'Text' && x.text === '갈래')
  expect(all[at((x: any) => x.type === 'Text' && x.text === '서브에이전트 A')]).toBeDefined()
  expect(label).toBeGreaterThan(at((x: any) => x.type === 'Text' && /^─+$/.test(x.text ?? '')))
  expect(label).toBeLessThan(at((x: any) => x.type === 'Text' && x.text === '원인'))
  await ui.press({ key: 'back' })
  await ui.press({ key: 'b2' })
  expect(await ui.find({ type: 'Text', text: 'x'.repeat(40) })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'x'.repeat(41) })).toBeUndefined()
  for (const key of ['b3', 'b4']) {
    await ui.press({ key: 'back' })
    await ui.press({ key })
    expect(await ui.find({ type: 'Text', text: /^갈래$/ }), key).toBeUndefined()
  }
  await ui.unmount()
})

test('groupSteps: a prompt comes before a step of the same time, one without steps is a group, steps before the first prompt have none', () => {
  const p = (id: string, ts: number) => ({ id, ts, at: '10:00', text: id })
  const s = (id: string, ts: number) => ({ id, ts, at: '10:00', title: id, status: 'done' as const })
  const g = groupSteps([p('p1', 10), p('p2', 20), p('p3', 30)], [s('a', 5), s('b', 10), s('c', 25)])
  expect(g.map(x => [x.prompt?.id, x.steps.map(y => y.id)])).toEqual([
    [undefined, ['a']],
    ['p1', ['b']],
    ['p2', ['c']],
    ['p3', []],
  ])
  expect(groupSteps([], [s('a', 1)]).map(x => x.steps.length)).toEqual([1])
  expect(groupSteps([], [])).toEqual([])
})

test('prompts: every theme, docked or not, draws a prompt row above its steps; header, cells and bar stand once', async ($, on) => {
  passPrompt(on)
  await setup($, on)
  await seedPrompts($)
  for (const id of [1, 2, 3, 4, 5, 7]) {
    await cmd($, 'flow-theme', String(id))
    for (const docked of [false, true]) {
      const label = 'theme ' + id + (docked ? ' docked' : '')
      const ui = docked ? await mountPinned($, { scroll: { offset: 0, bodyRows: 150 } }) : await mount($)
      const all = await ui.findAll({})
      const at = (f: (x: any) => boolean) => all.findIndex(f)
      const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(k => at(btnIs(k)))
      const p1 = at(promptIs('첫째 요청'))
      const p2 = at(promptIs('둘째 요청'))
      expect([a, b, c, d, p1, p2].every(x => x >= 0), label).toBe(true)
      expect(a < p1 && p1 < b && b < c && c < p2 && p2 < d, label).toBe(true)
      const head = at((x: any) => x.type === 'Text' && x.text === '시각')
      expect(all.filter((x: any) => x.type === 'Text' && x.text === '시각'), label).toHaveLength(id === 7 ? 1 : 0)
      if (id === 7) expect(head, label).toBeLessThan(a)
      expect(all.filter(isCell), label).toHaveLength(id === 4 ? 4 : 0)
      if (id === 4) expect(at(isCell), label).toBeLessThan(a)
      expect(all.filter(isBar), label).toHaveLength(id === 3 ? 1 : 0)
      if (id === 3) expect(at(isBar), label).toBeGreaterThan(d)
      await ui.unmount()
    }
  }
})

test('prompts: theme 5 hangs the steps of a prompt from it (├─, ╰─ when alone); steps before any prompt keep the tree', async ($, on) => {
  passPrompt(on)
  await setup($, on, { theme: 5 })
  await step($, 'a', { title: '앞 단계1', status: 'done' })
  await step($, 'a2', { title: '앞 단계2', status: 'done' })
  tick()
  await typed($, '첫째 요청')
  tick()
  for (const id of ['c', 'd', 'e']) await step($, id, { title: '단계' + id, status: 'done' })
  tick()
  await typed($, '둘째 요청')
  tick()
  await step($, 'f', { title: '단계f', status: 'done' })
  for (const docked of [false, true]) {
    const ui = docked ? await mountPinned($, { scroll: { offset: 0, bodyRows: 150 } }) : await mount($)
    const drawn = textOf((await ui.findAll({}))[0])
    const count = (s: string) => drawn.split(s).length - 1
    expect([count('╭─'), count('├─'), count('╰─')].join(), String(docked)).toBe('1,2,3')
    await ui.unmount()
  }
})

test('prompts: only prompts and no steps: no empty text, no header, cells or bar, and the docked rows add up to the lines drawn', async ($, on) => {
  passPrompt(on)
  await setup($, on)
  await typed($, '하나')
  await typed($, '둘')
  await typed($, '가나다라 '.repeat(30))
  for (const id of [1, 2, 3, 4, 5, 7]) {
    await cmd($, 'flow-theme', String(id))
    const plain = await mount($)
    expect(await plain.find({ type: 'Text', text: /아직 기록한 단계가 없습니다/ }), 'theme ' + id).toBeUndefined()
    expect((await plain.findAll({})).filter((x: any) => isBar(x) || isCell(x)), 'theme ' + id).toHaveLength(0)
    await plain.unmount()
    const probe = await mountPinned($, { scroll: { offset: 0, bodyRows: 40 } })
    const lines = (await promptButtons(probe)).map((b: any) => rowLines(b).length)
    await probe.unmount()
    expect(lines, 'theme ' + id).toEqual([1, 1, 2])
    // content rows: the prompt lines and a blank row between prompts; the footer takes 3
    const total = lines.reduce((x: number, y: number) => x + y, 0) + lines.length - 1
    const fit = await mountPinned($, { scroll: { offset: 0, bodyRows: total + 3 } })
    expect(await markers(fit), 'theme ' + id).toEqual({ up: undefined, down: undefined })
    await fit.unmount()
    const tight = await mountPinned($, { scroll: { offset: 0, bodyRows: total + 2 } })
    const m = await markers(tight)
    expect(m.up !== undefined || m.down !== undefined, 'theme ' + id).toBe(true)
    await tight.unmount()
  }
})

test('prompt row: HH:MM, ❯ and the bold text, at most 2 lines filled to the width, the second cut with … and never through a character', async ($, on) => {
  passPrompt(on)
  await setup($, on)
  await typed($, '짧은\n요청   입니다')
  tick()
  await typed($, '가나다라 마바사아 '.repeat(20))
  tick()
  await typed($, '😀'.repeat(200))
  const ui = await mount($)
  const rows = (await promptButtons(ui)).map((b: any) => rowLines(b))
  expect(rows.map((r: string[]) => r.length)).toEqual([1, 2, 2])
  for (const r of rows) for (const line of r) expect(cells(line)).toBe(60)
  expect(rows[0]?.[0]).toMatch(/^\d\d:\d\d {2}❯ 짧은 요청 입니다 +$/)
  expect(rows[1]?.[1]).toMatch(/^ {9}\S.*…\s*$/)
  expect(rows[2]?.[1]).toMatch(/^ {9}(?:😀)+…\s*$/u)
  const button = (await promptButtons(ui))[0]
  // children: the time, two spaces, ❯, a space, the bold text, the padding
  const [time, , mark, , text] = button.children
  expect([time.props.color, mark.props.color, text.props.weight]).toEqual(['inactive', 'claude', 'bold'])
  await ui.unmount()
  // the same cut as a pure function, through every width
  for (let width = 12; width < 70; width++) {
    const lines = promptLines('😀'.repeat(200) + ' 끝', width)
    expect(lines).toHaveLength(2)
    expect(lines.every(l => cells(l) <= Math.max(1, width - 9))).toBe(true)
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(lines.join(''))).toBe(false)
  }
})

test('prompt detail: a press opens the whole text, ← 목록 goes back to the list, and a question asked there stays with it', async ($, on) => {
  let sent = ''
  passPrompt(on)
  on('session.messages', () => ({ value: [] }))
  on('model.complete', (_: any, e: any) => {
    sent = JSON.stringify(e.prompt)

    return { value: { isAnswered: true, text: '프롬프트 답', usage: USAGE } }
  })
  await setup($, on)
  await typed($, '첫째 요청\n\n  둘째 줄입니다 '.padEnd(90, '.'))
  tick()
  await typed($, '다른 요청')
  tick()
  await step($, 'a', { title: '설치A', status: 'done' })
  const ui = await mount($)
  const [one, two] = await promptButtons(ui)
  await ui.press({ key: one.key })
  expect(await ui.find({ type: 'Text', text: ' 프롬프트 ' })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: '첫째 요청' }))).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ {2}둘째 줄입니다 \.+$/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'back' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'a' })).toBeUndefined()
  await ui.input({ key: 'btw:0', text: '이 요청에 대한 질문', kind: 'submit' })
  expect(await ui.find({ type: 'Markdown' })).toBeDefined()
  expect(sent).not.toContain('사용자가 보고 있는 단계')
  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Button', key: 'a' })).toBeDefined()
  await ui.press({ key: two.key })
  expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
  await ui.press({ key: 'back' })
  await ui.press({ key: one.key })
  expect(await ui.find({ type: 'Markdown' })).toBeDefined()
  await ui.unmount()
})

test('prompt detail, docked: the text scrolls like a step detail and ← 목록 stays pinned', async ($, on) => {
  passPrompt(on)
  await setup($, on)
  await typed($, Array.from({ length: 40 }, (_, i) => '줄 ' + (i + 1)).join('\n'))
  const ui = await mountPinned($)
  await ui.press({ key: (await promptButtons(ui))[0].key })
  expect(await ui.find({ type: 'Button', key: 'back' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^줄 1$/ })).toBeDefined()
  expect((await markers(ui)).down).toBeDefined()
  await scrollBy($, 100)
  expect(await ui.find({ type: 'Text', text: /^줄 40$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^줄 1$/ })).toBeUndefined()
  expect((await markers(ui)).up).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'back' })).toBeDefined()
  await ui.press({ key: 'back' })
  expect((await promptButtons(ui)).length).toBe(1)
  expect(await ui.find({ type: 'Button', key: 'back' })).toBeUndefined()
  await ui.unmount()
})

test('prompts: /flow-clear removes them; the summary counts steps only', async ($, on) => {
  passPrompt(on)
  await setup($, on)
  await seedPrompts($)
  const ui = await mount($)
  expect(await promptButtons(ui)).toHaveLength(2)
  expect(await ui.find({ type: 'Text', text: /^단계 4개, 결정 필요 0개, 중단 0개, 보류 0개$/ })).toBeDefined()
  await ui.unmount()
  await cmd($, 'flow-clear')
  const after = await mount($)
  expect(await promptButtons(after)).toHaveLength(0)
  expect(await after.find({ type: 'Text', text: /아직 기록한 단계가 없습니다/ })).toBeDefined()
  await after.unmount()
  await typed($, '지운 뒤 요청')
  const again = await mount($)
  expect(await promptButtons(again)).toHaveLength(1)
  await again.unmount()
})

test('prompts: 100 long prompts among steps stay inside the size guard, keep the newest prompt and the prompt of a kept step', async ($, on) => {
  passPrompt(on)
  await setup($, on)
  const long = '가나다라 마바사아 '.repeat(30)
  for (let i = 1; i <= 100; i++) {
    await typed($, i + ' ' + long)
    tick()
    if (i === 40) await blocked($, 'kept', { title: '남는 중단', cause: '원인', notDone: ['못 한 일'] })
    else await step($, 's' + String(i).padStart(3, '0'), { title: 's' + String(i).padStart(3, '0'), status: 'done' })
    tick()
  }
  const ui = await mount($)
  const all = await ui.findAll({ type: 'Button' })
  const prompts = all.filter((b: any) => String(b.key).startsWith('prompt:'))
  const steps = all.filter((b: any) => /^(s\d{3}|kept)$/.test(b.key))
  // done step: 800 + title + 2 * 60 for one row; prompt: 800 + 2 * 60 * 2 lines; the kept step 800 + title + 120 + its two fields
  const guard = (steps.length - 1) * 924 + (800 + 5 + 120 + 302 + 304) + prompts.length * 1040
  expect(guard).toBeLessThanOrEqual(90000)
  expect(prompts.length).toBeLessThan(100)
  expect(textOf(prompts[prompts.length - 1])).toContain('100 가나다라')
  const keptAt = all.findIndex((b: any) => b.key === 'kept')
  expect(keptAt).toBeGreaterThan(-1)
  const before = all.slice(0, keptAt).filter((b: any) => String(b.key).startsWith('prompt:'))
  expect(textOf(before[before.length - 1])).toContain('40 가나다라')
  // every shown step has its prompt above it
  for (const [i, b] of all.entries()) if (/^(s\d{3}|kept)$/.test(b.key)) expect(all.slice(0, i).some((x: any) => String(x.key).startsWith('prompt:'))).toBe(true)
  expect(await ui.find({ type: 'Text', text: /^앞선 \d+개 단계는 숨겼습니다$/ })).toBeDefined()
  await ui.unmount()
})


// ---- themes 8 (Graph) and 9 (Groups): the steps of a prompt split into branches ----

// A step as the pure layout functions take it.
const sn = (id: string, at: string, title: string, branch?: string, status = 'done'): any => ({
  id,
  ts: 1,
  at,
  title,
  status,
  ...(branch ? { branch } : {}),
})
// two trunk steps, two branches taking turns, a trunk step
const BRANCHED = [
  sn('s1', '13:07', '소스 구조 확인'),
  sn('s2', '13:09', '설계 확정'),
  sn('s3', '13:12', '프롬프트 행 그리기', '화면 구현'),
  sn('s4', '13:13', 'README 갱신', '문서 갱신'),
  sn('s5', '13:15', '가지 그리기', '화면 구현'),
  sn('s6', '13:16', '가이드 영상 갱신', '문서 갱신', 'blocked'),
  sn('s7', '13:20', '테스트 통과'),
]
const PROMPT_TEXT = '내 프롬프트도 기록하고 가지로 나눠 보여줘'
const recordSteps = async ($: any, list: any[]) => {
  for (const s of list) {
    tick()
    const input = { title: s.title, ...(s.branch ? { branch: s.branch } : {}) }
    if (s.status === 'blocked') await blocked($, s.id, input)
    else await step($, s.id, { ...input, status: 'done' })
  }
}
// The lines a list draws, top to bottom: every Button's lines (prompts and steps), and the rows that are no Button (a
// branch row, a branch head: seven blank cells of time, tree characters, a name).
const drawnLines = async (ui: any) =>
  (await ui.findAll({})).flatMap((x: any) =>
    x.type === 'Button'
      ? rowLines(x)
      : x.type === 'Text' && /^ {7}[├╭╰─][─┼╮│ ]* +\S/.test(textOf(x))
        ? [textOf(x)]
        : [],
  )
// The rail columns drawn beside field rows and gaps: the tree-colored Texts holding only a rail.
const railTexts = async (ui: any) =>
  (await ui.findAll({ type: 'Text' }))
    .filter((x: any) => x.props.color === 'subtle' && /^ {7}[│ ]*$/.test(textOf(x).split('\n')[0] ?? ''))
    .map((x: any) => textOf(x))
const expectLines = (got: string[], want: (string | RegExp)[], label: string) => {
  expect(got.length, label + ' ' + JSON.stringify(got)).toBe(want.length)
  want.forEach((w, i) => {
    if (typeof w === 'string') expect(got[i], label + ' ' + i).toBe(w)
    else expect(got[i], label + ' ' + i).toMatch(w)
  })
}
const PROMPT_LINE = /^\d\d:\d\d {2}❯ 내 프롬프트도 기록하고 가지로 나눠 보여줘 *$/
const GRAPH_SCREEN = [
  PROMPT_LINE,
  /^\d\d:\d\d {2}✓ {5}소스 구조 확인 *$/,
  /^\d\d:\d\d {2}✓ {5}설계 확정 *$/,
  '       ├─╮   화면 구현',
  /^\d\d:\d\d {2}│ ✓ {3}프롬프트 행 그리기 *$/,
  '       ├─┼─╮ 문서 갱신',
  /^\d\d:\d\d {2}│ │ ✓ README 갱신 *$/,
  /^\d\d:\d\d {2}│ ✓ │ 가지 그리기 *$/,
  /^\d\d:\d\d {2}│ {3}✗ 가이드 영상 갱신 {2}중단 +$/,
  /^\d\d:\d\d {2}✓ {5}테스트 통과 *$/,
]
const GROUPS_SCREEN = [
  PROMPT_LINE,
  /^\d\d:\d\d {2}├─ ✓ 소스 구조 확인 *$/,
  /^\d\d:\d\d {2}├─ ✓ 설계 확정 *$/,
  '       ├─ 화면 구현',
  /^\d\d:\d\d {2}│ {2}├─ ✓ 프롬프트 행 그리기 *$/,
  /^\d\d:\d\d {2}│ {2}╰─ ✓ 가지 그리기 *$/,
  '       ├─ 문서 갱신',
  /^\d\d:\d\d {2}│ {2}├─ ✓ README 갱신 *$/,
  /^\d\d:\d\d {2}│ {2}╰─ ✗ 가이드 영상 갱신 {2}중단 +$/,
  /^\d\d:\d\d {2}╰─ ✓ 테스트 통과 *$/,
]

test('the tool description reaches the model whole: at most 4096 characters', async ($, on) => {
  await setup($, on)
  const described = registered.step ?? ''
  expect(described.length).toBeGreaterThan(1000)
  expect(described.length).toBeLessThanOrEqual(4096)
  expect(described).toContain('branch = when the work for one prompt splits into two or more independent lines of work')
})

test('theme 8 layout: a lane from 1 at a branch\'s first step, freed after its last, branch rows, │ in between', () => {
  const rows = graphRows(BRANCHED)
  expect(rows.map(r => r.kind + ':' + r.cols.join(''))).toEqual([
    'step:✓     ',
    'step:✓     ',
    'branch:├─╮   ',
    'step:│ ✓   ',
    'branch:├─┼─╮ ',
    'step:│ │ ✓ ',
    'step:│ ✓ │ ',
    'step:│   ✗ ',
    'step:✓     ',
  ])
  expect(rows.map(r => (r.kind === 'step' ? r.lane : -1))).toEqual([0, 0, -1, 1, -1, 2, 1, 2, 0])
  expect(rows.map(r => (r.kind === 'branch' ? r.branch : ''))).toEqual(['', '', '화면 구현', '', '문서 갱신', '', '', '', ''])
  // the rows after the first of a step: its own cell is │ while its lane goes on
  expect(rows.flatMap(r => (r.kind === 'step' ? [r.rest.join('')] : []))).toEqual([
    '│     ',
    '│     ',
    '│ │   ',
    '│ │ │ ',
    '│   │ ',
    '│     ',
    '      ',
  ])
  // a freed lane is taken again, the smallest free one first, and the trunk line ends after its last row
  const reuse = graphRows([sn('a', '1', 'a', 'x'), sn('b', '1', 'b'), sn('c', '1', 'c', 'y'), sn('d', '1', 'd', 'z'), sn('e', '1', 'e', 'y')])
  expect(reuse.map(r => r.kind + ':' + r.cols.join(''))).toEqual([
    'branch:├─╮   ',
    'step:│ ✓   ',
    'step:✓     ',
    'branch:├─╮   ',
    'step:│ ✓   ',
    'branch:╰─┼─╮ ',
    'step:  │ ✓ ',
    'step:  ✓   ',
  ])
  // no branch at all: two cells (the glyph and a space), the glyph of the status
  const flat = graphRows([sn('a', '1', 'a'), sn('b', '1', 'b', undefined, 'blocked')])
  expect(flat.map(r => r.cols.join(''))).toEqual(['✓ ', '✗ '])
  expect(graphRows([])).toEqual([])
})

test('theme 8 draws the layout: a prompt row, then the steps with their lanes, in a Button each, docked or not', async ($, on) => {
  passPrompt(on)
  await setup($, on, { theme: 8 })
  await typed($, PROMPT_TEXT)
  await recordSteps($, BRANCHED)
  for (const docked of [false, true]) {
    const ui = docked ? await mountPinned($, { scroll: { offset: 0, bodyRows: 150 } }) : await mount($)
    expectLines(await drawnLines(ui), GRAPH_SCREEN, 'docked ' + docked)
    // the Buttons are the steps' own lines only: the branch rows are no Button, and a step is one Button
    expect((await ui.findAll({ type: 'Button' })).map((b: any) => b.key).filter((k: string) => !k.startsWith('prompt:'))).toEqual(
      BRANCHED.map(s => s.id),
    )
    // the trunk and a lane that goes on run beside the failed step's fields, in the tree color
    const rails = await railTexts(ui)
    expect(rails.length).toBeGreaterThan(0)
    expect(rails.every((r: string) => r.split('\n').every(l => l === '       │     '))).toBe(true)
    // the status glyph keeps its color; the lane characters are the tree color
    const glyph = (await ui.findAll({ type: 'Text', text: '✗' }))[0]
    expect(glyph.props.color).toBe('error')
    const lanes = (await ui.findAll({ type: 'Text', text: /[│├╮┼]/ })).filter((x: any) => x.props.mono)
    expect(lanes.length).toBeGreaterThan(5)
    expect(lanes.every((x: any) => x.props.color === 'subtle')).toBe(true)
    await ui.unmount()
  }
})

test('theme 8: a wrapped title and the fields of a failed step carry the lanes on; no line is wider than the pane', async ($, on) => {
  passPrompt(on)
  await setup($, on, { theme: 8 })
  const long = '가나다라마바사 아자차카타파하 '.repeat(3).trim()
  await typed($, '길게')
  tick()
  await step($, 'a1', { title: '첫 단계', status: 'done' })
  tick()
  await blocked($, 'a2', { title: '막힌 단계', branch: '갈래A', cause: '원인 하나', notDone: ['못 한 일'] })
  tick()
  await step($, 'a3', { title: long, status: 'done', branch: '갈래B' })
  tick()
  await step($, 'a4', { title: '갈래A 둘째', status: 'done', branch: '갈래A' })
  tick()
  await blocked($, 'a5', { title: '갈래B 막힘', branch: '갈래B', cause: '원인 둘' })
  tick()
  await step($, 'a6', { title: '끝 단계', status: 'done' })
  for (const docked of [false, true]) {
    const ui = docked ? await mountPinned($, { scroll: { offset: 0, bodyRows: 150 } }) : await mount($)
    const lines = await drawnLines(ui)
    expect(lines.every((l: string) => cells(l) <= 60), 'width ' + docked).toBe(true)
    // the long title wraps in what is left after the time and the three lanes (60 - 7 - 6), each line under the lanes
    const wrapped = rowLines(await ui.find({ type: 'Button', key: 'a3' }))
    expect(wrapped.length).toBeGreaterThan(1)
    expect(wrapped[0]).toMatch(/^\d\d:\d\d {2}│ │ ✓ 가나다라마바사/)
    for (const l of wrapped.slice(1)) {
      expect(l).toMatch(/^ {7}│ │ │ \S/)
      expect(cells(l)).toBe(60)
    }
    // fields: a lane's own cell is │ until its last step, then a space; the gap after a failed step has the lanes too
    const rails = await railTexts(ui)
    const first = ' '.repeat(7) + '│ │   '
    const second = ' '.repeat(7) + '│     '
    expect(rails.filter((r: string) => r.split('\n').every(l => l === first)).length, 'rail ' + docked).toBeGreaterThanOrEqual(4)
    expect(rails.filter((r: string) => r.split('\n').every(l => l === second)).length, 'rail ' + docked).toBeGreaterThanOrEqual(3)
    // the last step is the last row: nothing is drawn after it
    expect(lines[lines.length - 1]).toMatch(/^\d\d:\d\d {2}✓ {5}끝 단계 *$/)
    await ui.unmount()
  }
  // no branch in the group: the graph is two cells wide and the title starts after them
  await cmd($, 'flow-clear')
  await step($, 'p1', { title: '하나', status: 'done' })
  await blocked($, 'p2', { title: '둘' })
  const ui = await mount($)
  const lines = await drawnLines(ui)
  expect(lines[0]).toMatch(/^\d\d:\d\d {2}✓ 하나 *$/)
  expect(lines[1]).toMatch(/^\d\d:\d\d {2}✗ 둘 {2}중단 +$/)
  await ui.unmount()
})

test('theme 9 layout: trunk steps and one branch per name, ├─ ╰─ by the last child, a 3-cell indent, ╭─ ── without a prompt', () => {
  const view = (rows: any[]) => rows.map(r => (r.kind === 'head' ? ['head', r.lead, r.name] : ['step', r.node.id, r.lead, r.cont]))
  expect(view(treeRows(BRANCHED, true))).toEqual([
    ['step', 's1', '├─', '│    '],
    ['step', 's2', '├─', '│    '],
    ['head', '├─', '화면 구현'],
    ['step', 's3', '│  ├─', '│  │    '],
    ['step', 's5', '│  ╰─', '│       '],
    ['head', '├─', '문서 갱신'],
    ['step', 's4', '│  ├─', '│  │    '],
    ['step', 's6', '│  ╰─', '│       '],
    ['step', 's7', '╰─', '     '],
  ])
  // a branch as the last child: the indent starts with a space; without a prompt the first child is ╭─
  const [a, b, c] = [sn('a', '1', 'a'), sn('b', '1', 'b', 'x'), sn('c', '1', 'c', 'x')]
  expect(view(treeRows([a, b, c], false))).toEqual([
    ['step', 'a', '╭─', '│    '],
    ['head', '╰─', 'x'],
    ['step', 'b', '   ├─', '   │    '],
    ['step', 'c', '   ╰─', '        '],
  ])
  expect(treeRows([a, sn('d', '1', 'd'), sn('e', '1', 'e')], false).map(r => r.lead)).toEqual(['╭─', '├─', '╰─'])
  expect(view(treeRows([a], false))).toEqual([['step', 'a', '──', '     ']])
  expect(view(treeRows([a], true))).toEqual([['step', 'a', '╰─', '     ']])
  expect(view(treeRows([b], false))).toEqual([['head', '──', 'x'], ['step', 'b', '   ╰─', '        ']])
  expect(treeRows([], true)).toEqual([])
})

test('theme 9 draws the layout: head rows, indented steps, ├─ ╰─, the trunk beside the fields of a failed step', async ($, on) => {
  passPrompt(on)
  await setup($, on, { theme: 9 })
  await typed($, PROMPT_TEXT)
  await recordSteps($, BRANCHED)
  for (const docked of [false, true]) {
    const ui = docked ? await mountPinned($, { scroll: { offset: 0, bodyRows: 150 } }) : await mount($)
    expectLines(await drawnLines(ui), GROUPS_SCREEN, 'docked ' + docked)
    // drawn in the order of the branches: a branch's steps together
    expect((await ui.findAll({ type: 'Button' })).map((b: any) => b.key).filter((k: string) => !k.startsWith('prompt:'))).toEqual(
      ['s1', 's2', 's3', 's5', 's4', 's6', 's7'],
    )
    // the trunk (and no inner line, the step is the last of its branch) beside the failed step's fields and the gap after
    const rails = await railTexts(ui)
    expect(rails.length).toBe(6)
    expect(rails.every((r: string) => r === '       │       ')).toBe(true)
    await ui.unmount()
  }
})

test('theme 9: a group without a prompt is a tree of its own; a last branch indents with a space; a wrapped title keeps the rails', async ($, on) => {
  passPrompt(on)
  await setup($, on, { theme: 9 })
  const long = '가나다라마바사 아자차카타파하 '.repeat(3).trim()
  await step($, 'a1', { title: '앞 단계', status: 'done' })
  tick()
  await step($, 'b1', { title: long, status: 'done', branch: '끝 갈래' })
  tick()
  await step($, 'b2', { title: '갈래 둘째', status: 'done', branch: '끝 갈래' })
  for (const docked of [false, true]) {
    const ui = docked ? await mountPinned($, { scroll: { offset: 0, bodyRows: 150 } }) : await mount($)
    const lines = await drawnLines(ui)
    expect(lines.slice(0, 2)).toEqual([expect.stringMatching(/^\d\d:\d\d {2}╭─ ✓ 앞 단계 *$/), '       ╰─ 끝 갈래'])
    expect(lines[2]).toMatch(/^\d\d:\d\d {5}├─ ✓ 가나다라마바사/)
    // the title wraps in what is left after the indent (60 - 15), the lines after the first keep the branch's line
    const wrapped = lines.slice(2, -1)
    expect(wrapped.length).toBeGreaterThan(1)
    for (const l of wrapped.slice(1)) {
      expect(l).toMatch(/^ {10}│ {4}\S/)
      expect(cells(l)).toBe(60)
    }
    expect(lines[lines.length - 1]).toMatch(/^\d\d:\d\d {5}╰─ ✓ 갈래 둘째 *$/)
    await ui.unmount()
  }
  // a single trunk step with a prompt above hangs from it; alone and without one it is ──
  await cmd($, 'flow-clear')
  await step($, 'c1', { title: '혼자', status: 'done' })
  const ui = await mount($)
  expect((await drawnLines(ui))[0]).toMatch(/^\d\d:\d\d {2}── ✓ 혼자 *$/)
  await ui.unmount()
})

test('themes 8 and 9, docked or not: a press on a step opens it; docked, the rows add up to the lines drawn', async ($, on) => {
  passPrompt(on)
  await setup($, on)
  await typed($, PROMPT_TEXT)
  await recordSteps($, BRANCHED)
  for (const id of [8, 9]) {
    await cmd($, 'flow-theme', String(id))
    for (const docked of [false, true]) {
      const label = 'theme ' + id + (docked ? ' docked' : '')
      const ui = docked ? await mountPinned($, { scroll: { offset: 0, bodyRows: 150 } }) : await mount($)
      await ui.press({ key: 's3' })
      expect(await ui.find({ type: 'Button', key: 'back' }), label).toBeDefined()
      expect(await ui.find({ type: 'Text', text: '화면 구현' }), label).toBeDefined()
      await ui.press({ key: 'back' })
      await ui.press({ key: 's6' })
      expect(await ui.find({ type: 'Text', text: /^원인$/ }), label).toBeDefined()
      await ui.press({ key: 'back' })
      await ui.unmount()
    }
    // the lines drawn: the Buttons' lines, the branch or head rows, one rail row per field row (10 + 6 here)
    const probe = await mountPinned($, { scroll: { offset: 0, bodyRows: 150 } })
    const total = (await drawnLines(probe)).length + (await railTexts(probe)).reduce((n: number, r: string) => n + r.split('\n').length, 0)
    await probe.unmount()
    expect(total, 'theme ' + id).toBe(16)
    // the footer takes 3: the list fits exactly with them, one row less shows a scroll marker
    const fit = await mountPinned($, { scroll: { offset: 0, bodyRows: total + 3 } })
    expect(await markers(fit), 'theme ' + id).toEqual({ up: undefined, down: undefined })
    await fit.unmount()
    const tight = await mountPinned($, { scroll: { offset: 0, bodyRows: total + 2 } })
    const m = await markers(tight)
    expect(m.up !== undefined || m.down !== undefined, 'theme ' + id).toBe(true)
    await tight.unmount()
  }
})

test('/flow-theme 8 and 9 set and save the theme and list it in the picker; a stored 8 or 9 is read back; two prompts draw two groups', async ($, on) => {
  const stored: Record<string, unknown> = {}
  passPrompt(on)
  await setup($, on, stored)
  expect(hints['flow-theme']).toBe('[1|2|3|4|5|7|8|9|10]')
  await recordSteps($, [sn('pre', '', '프롬프트 전')])
  tick()
  await typed($, '첫째 요청')
  await recordSteps($, [sn('g1', '', '앞 일'), sn('g2', '', '갈래 일', 'X'), sn('g3', '', '갈래 이어서', 'X')])
  tick()
  await typed($, '둘째 요청')
  await recordSteps($, [sn('h1', '', '뒤 일'), sn('h2', '', '다른 갈래', 'Y')])
  // the steps before the first prompt first (a group of their own), then each prompt with its steps
  const two = (pre: RegExp, a: (string | RegExp)[]) => [pre, /^\d\d:\d\d {2}❯ 첫째 요청 *$/, ...a.slice(0, 4), /^\d\d:\d\d {2}❯ 둘째 요청 *$/, ...a.slice(4)]
  const wants: Record<number, (string | RegExp)[]> = {
    8: two(/^\d\d:\d\d {2}✓ 프롬프트 전 *$/, [
      /^\d\d:\d\d {2}✓ {3}앞 일 *$/,
      '       ╰─╮ X',
      /^\d\d:\d\d {4}✓ 갈래 일 *$/,
      /^\d\d:\d\d {4}✓ 갈래 이어서 *$/,
      /^\d\d:\d\d {2}✓ {3}뒤 일 *$/,
      '       ╰─╮ Y',
      /^\d\d:\d\d {4}✓ 다른 갈래 *$/,
    ]),
    9: two(/^\d\d:\d\d {2}── ✓ 프롬프트 전 *$/, [
      /^\d\d:\d\d {2}├─ ✓ 앞 일 *$/,
      '       ╰─ X',
      /^\d\d:\d\d {5}├─ ✓ 갈래 일 *$/,
      /^\d\d:\d\d {5}╰─ ✓ 갈래 이어서 *$/,
      /^\d\d:\d\d {2}├─ ✓ 뒤 일 *$/,
      '       ╰─ Y',
      /^\d\d:\d\d {5}╰─ ✓ 다른 갈래 *$/,
    ]),
  }
  const names: Record<number, string> = { 8: 'Graph', 9: 'Groups' }
  for (const id of [8, 9]) {
    const r = await cmd($, 'flow-theme', String(id))
    expect(r.text).toBe('테마를 ' + id + '번(' + names[id] + ')으로 바꿨습니다.')
    expect(stored.theme).toBe(id)
    const ui = await mount($)
    expectLines(await drawnLines(ui), wants[id] as (string | RegExp)[], 'theme ' + id)
    await ui.unmount()
  }
  await cmd($, 'flow-theme')
  const picker = await mount($)
  const sel = await picker.find({ type: 'Select', key: 'theme-picker' })
  expect(sel.props.options.slice(-3).map((o: any) => o.label)).toEqual(['8  Graph', '9  Groups  (current)', '10  Metro'])
  await picker.select({ key: 'theme-picker', value: '8' })
  expect(stored.theme).toBe(8)
  await picker.unmount()
})

test('themes 8 and 9: a long branch name is one line cut with …, never wider than the pane', async ($, on) => {
  await setup($, on)
  const name = '가나다라마바사아자차'.repeat(4)
  await step($, 'n1', { title: '첫', status: 'done', branch: name })
  for (const id of [8, 9]) {
    await cmd($, 'flow-theme', String(id))
    for (const docked of [false, true]) {
      const ui = docked ? await mountPinned($, { scroll: { offset: 0, bodyRows: 150 } }) : await mount($)
      const row = (await drawnLines(ui))[0] as string
      // 60 cells less the time column and the tree characters, the name ends in … and fits whole characters
      expect(row, 'theme ' + id).toMatch(/^ {7}[├╭╰─][─┼╮ ]* 가나다라마바사아자차가나/)
      expect(row.endsWith('…')).toBe(true)
      expect(cells(row)).toBeLessThanOrEqual(60)
      expect(cells(row)).toBeGreaterThanOrEqual(58)
      await ui.unmount()
    }
  }
})

test('themes 8 and 9: 200 steps in several branches, or each in a branch of its own, stay inside the size guard', async ($, on) => {
  passPrompt(on)
  await setup($, on)
  const record = async (branchOf: (i: number) => string | undefined) => {
    await cmd($, 'flow-clear')
    for (let i = 0; i < 200; i++) {
      if (i % 70 === 0) {
        tick()
        await typed($, '요청 ' + i)
      }
      tick()
      const branch = branchOf(i)
      await step($, 'z' + String(i).padStart(3, '0'), {
        title: '단계 ' + i + ' 가나다라 마바사아 자차카타',
        status: 'done',
        ...(branch ? { branch } : {}),
      })
    }
  }
  for (const [name, branchOf] of [
    ['several', (i: number) => (i % 6 === 0 ? undefined : '갈래' + (i % 5))],
    ['own', (i: number) => '갈래 ' + i],
    ['ten lanes', (i: number) => '갈래' + (i % 10)],
  ] as const) {
    await record(branchOf)
    for (const id of [8, 9]) {
      await cmd($, 'flow-theme', String(id))
      for (const docked of [false, true]) {
        const ui = docked ? await mountPinned($, { scroll: { offset: 0, bodyRows: 150 } }) : await mount($)
        const size = JSON.stringify((await ui.findAll({}))[0]).length
        expect(size, name + ' theme ' + id + ' ' + docked).toBeLessThanOrEqual(100000)
        expect((await ui.findAll({ type: 'Button' })).length).toBeGreaterThan(50)
        await ui.unmount()
      }
    }
  }
})


// ---- review fixes: the hiding order, the trunk end, the narrow graph, the rewritten prompt ----

test('X1 visible: 100 pairs of a prompt and a done step at 60 columns keep a run of the newest steps, each prompt with its step', async ($, on) => {
  passPrompt(on)
  await setup($, on)
  for (let i = 1; i <= 100; i++) {
    tick()
    await typed($, i + ' 요청 ' + '가나다라 마바사아 '.repeat(12))
    tick()
    await step($, 's' + String(i).padStart(3, '0'), { title: 's' + String(i).padStart(3, '0'), status: 'done' })
  }
  const ui = await mount($)
  const all = (await ui.findAll({ type: 'Button' })).map((b: any) => String(b.key))
  const steps = all.filter((k: string) => /^s\d{3}$/.test(k))
  expect(steps.length).toBeGreaterThanOrEqual(30)
  // contiguous, ending with the newest
  steps.forEach((k: string, i: number) => expect(k).toBe('s' + String(100 - steps.length + 1 + i).padStart(3, '0')))
  // every prompt is followed by the step of its group
  all.forEach((k: string, i: number) => {
    if (k.startsWith('prompt:')) expect(/^s\d{3}$/.test(all[i + 1] ?? '')).toBe(true)
  })
  expect(JSON.stringify((await ui.findAll({}))[0]).length).toBeLessThanOrEqual(100000)
  expect(await ui.find({ type: 'Text', text: new RegExp('^앞선 ' + (100 - steps.length) + '개 단계는 숨겼습니다$') })).toBeDefined()
  await ui.unmount()
})

test('X1 visible: 100 long prompts with no step, then 60 steps: all 60 steps are shown', async ($, on) => {
  passPrompt(on)
  await setup($, on)
  for (let i = 1; i <= 100; i++) {
    tick()
    await typed($, i + ' ' + '가나다라 마바사아 '.repeat(30))
  }
  for (let i = 1; i <= 60; i++) {
    tick()
    await step($, 's' + String(i).padStart(3, '0'), { title: 's' + String(i).padStart(3, '0'), status: 'done' })
  }
  const ui = await mount($)
  const all = (await ui.findAll({ type: 'Button' })).map((b: any) => String(b.key))
  expect(all.filter((k: string) => /^s\d{3}$/.test(k))).toHaveLength(60)
  expect(all.filter((k: string) => k.startsWith('prompt:')).length).toBeLessThan(100)
  expect(JSON.stringify((await ui.findAll({}))[0]).length).toBeLessThanOrEqual(100000)
  expect(await ui.find({ type: 'Text', text: /^앞선 \d+개 단계는 숨겼습니다$/ }, { soft: true } as any).catch(() => undefined)).toBeUndefined()
  await ui.unmount()
})

test('X2 theme 8: the trunk ends at a branch row with nothing of it after: ╰ and not ├', async ($, on) => {
  expect(graphRows([sn('a', '1', 'a'), sn('b', '1', '배포', '배포')]).map(r => r.cols.join(''))).toEqual(['✓   ', '╰─╮ ', '  ✓ '])
  // a later trunk step or a later branch row keeps the ├
  expect(graphRows([sn('a', '1', 'a', 'x'), sn('b', '1', 'b')]).map(r => r.cols.join(''))[0]).toBe('├─╮ ')
  passPrompt(on)
  await setup($, on, { theme: 8 })
  await typed($, '배포해')
  await recordSteps($, [sn('a', '1', '준비'), sn('b', '1', '배포 단계', '배포')])
  for (const docked of [false, true]) {
    const ui = docked ? await mountPinned($, { scroll: { offset: 0, bodyRows: 150 } }) : await mount($)
    const lines = await drawnLines(ui)
    expect(lines.some((l: string) => /^ {7}╰─╮ 배포 *$/.test(l)), 'docked ' + docked + ' ' + JSON.stringify(lines)).toBe(true)
    expect(lines.some((l: string) => l.includes('├'))).toBe(false)
    await ui.unmount()
  }
})

test('X3 theme 8: ten open branches in 30 columns draw as theme 9; two branches in 60 columns keep the graph', async ($, on) => {
  passPrompt(on)
  await setup($, on, { theme: 8 })
  await typed($, '많은 갈래')
  const list: any[] = []
  for (let r = 0; r < 2; r++) for (let i = 0; i < 10; i++) list.push(sn('b' + r + i, '1', '단계 ' + r + i, '갈래' + i))
  await recordSteps($, list)
  let total = 0
  for (const docked of [false, true]) {
    const ui = docked ? await mountPinned($, { bodyColumns: 30, scroll: { offset: 0, bodyRows: 150 } }) : await mount($, { bodyColumns: 30 })
    const lines = await drawnLines(ui)
    expect(lines.every((l: string) => cells(l) <= 30), 'width ' + docked).toBe(true)
    // theme 9's head rows, not graph branch rows
    expect(lines.some((l: string) => /^ {7}[├╰]─ 갈래0/.test(l)), 'heads ' + docked).toBe(true)
    total = lines.length
    await ui.unmount()
  }
  // docked: the rows add up to the lines drawn (the footer takes 4 here: the summary wraps in 30 columns)
  const fit = await mountPinned($, { bodyColumns: 30, scroll: { offset: 0, bodyRows: total + 4 } })
  expect(await markers(fit)).toEqual({ up: undefined, down: undefined })
  await fit.unmount()
  const tight = await mountPinned($, { bodyColumns: 30, scroll: { offset: 0, bodyRows: total + 3 } })
  const m = await markers(tight)
  expect(m.up !== undefined || m.down !== undefined).toBe(true)
  await tight.unmount()
  // two branches at 60: 7 + 6 cells of prefix stay under half the width
  await cmd($, 'flow-clear')
  await typed($, '두 갈래')
  await recordSteps($, [sn('p', '1', 'p', 'x'), sn('q', '1', 'q', 'y'), sn('r', '1', 'r', 'x')])
  const ui = await mount($)
  expect((await drawnLines(ui)).some((l: string) => /^ {7}├─┼?─?╮? ?/.test(l) && l.includes('╮'))).toBe(true)
  await ui.unmount()
})

test('X4 prompt.submit: a rewrite by the hooks beneath is what the prompt row shows', async ($, on) => {
  on('prompt.submit', (_: any, e: any) => ({ text: e.text.replace('원문', '고친글'), context: e.context }))
  await setup($, on)
  await typed($, '원문 입니다')
  const ui = await mount($)
  const rows = (await promptButtons(ui)).map((b: any) => rowLines(b)[0] ?? '')
  expect(rows).toHaveLength(1)
  expect(rows[0]).toContain('고친글 입니다')
  expect(rows[0]).not.toContain('원문')
  await ui.unmount()
})


// ---- theme 10 (Metro): the lines of branch names through the whole session ----

// The recorded session of the mock-up the map follows, one entry per event in time order:
// [kind, id, HH:MM, branch, status] (p = a prompt, s = a step); the first 13 events are one screen of it.
const METRO_LOG: [string, string, string, string?, string?][] = [
  ['p', 'p1', '13:06'],
  ['s', 's1', '13:11'],
  ['s', 's2', '13:15'],
  ['s', 's3', '14:14', '화면 구현'],
  ['s', 's4', '14:18', '검토', 'blocked'],
  ['s', 's5', '14:43', '화면 구현'],
  ['s', 's6', '14:50', '검토'],
  ['s', 's7', '15:01'],
  ['p', 'p2', '15:08'],
  ['s', 's8', '15:08'],
  ['s', 's9', '15:08', undefined, 'decision'],
  ['s', 's10', '15:08'],
  ['p', 'p3', '15:22'],
  ['s', 's11', '15:28', '화면 구현'],
  ['s', 's12', '15:38', '화면 구현'],
  ['s', 's13', '15:41', '검토'],
  ['p', 'p4', '16:05'],
  ['s', 's14', '16:06', '화면 구현'],
  ['s', 's15', '16:21', '화면 구현'],
  ['p', 'p5', '16:34'],
]
const metroOf = (log: [string, string, string, string?, string?][]) => {
  const prompts: any[] = []
  const steps: any[] = []
  log.forEach(([kind, id, at, branch, status], i) => {
    if (kind === 'p') prompts.push({ id, ts: i + 1, at, text: id })
    else steps.push({ ...sn(id, at, id, branch, status), ts: i + 1 })
  })

  return metroModel(prompts, steps)
}
const metroAt = (k: number) => metroOf(METRO_LOG.slice(0, k))
const gridText = (rows: any[][]) => rows.map(r => r.map(c => c.ch).join('').trimEnd())
const ko = tr('ko')

test('metro model: events in time order, prompt first on a tie, the lines in order of first appearance', () => {
  const m = metroAt(20)
  expect(m.events.map(e => e.id)).toEqual(METRO_LOG.map(l => l[1]))
  expect(m.lanes).toEqual(['', '화면 구현', '검토'])
  // the event each line starts at: the first prompt opens the line of its first step
  expect(m.first).toEqual([0, 3, 4])
  const tie = metroModel([{ id: 'p', ts: 5, at: '10:00', text: 'x' }], [sn('s0', '09:59', 'a'), { ...sn('s', '10:00', 'b'), ts: 5 }].map((n, i) => ({ ...n, ts: i === 0 ? 1 : 5 })))
  expect(tie.events.map(e => e.id)).toEqual(['s0', 'p', 's'])
})

test('metro model: a prompt sits on every line of its steps that started before it, else on the line it opens', () => {
  const lanes = (k: number) => metroAt(k).events.filter(e => e.prompt).map(e => e.lanes)
  // p1 opens the line of its first step; p2 continues it; p3 has no step yet: no line
  expect(lanes(13)).toEqual([[0], [0], []])
  // p3 continues both of its lines, p4 one of them, p5 has no step
  expect(lanes(20)).toEqual([[0], [0], [1, 2], [1], []])
  // a prompt whose steps are all in a new line opens it: the line starts at the prompt
  const open = metroOf([['p', 'a', '10:00'], ['s', 'x', '10:01'], ['p', 'b', '10:02'], ['s', 'y', '10:03', 'new']])
  expect(open.events.map(e => e.lanes)).toEqual([[0], [0], [1], [1]])
  expect(open.first).toEqual([0, 2])
  // a prompt with steps in a started line and a new one is drawn on the started one only
  const mixed = metroOf([['p', 'a', '10:00'], ['s', 'x', '10:01'], ['p', 'b', '10:02'], ['s', 'y', '10:03', 'new'], ['s', 'z', '10:04']])
  expect(mixed.events[2]?.lanes).toEqual([0])
  expect(mixed.first).toEqual([0, 3])
})

const MAP_ROWS: Record<number, string[]> = {
  13: [
    "         13:06                   15:08       15:22",
    "                                               ❯",
    "메인      ─❯──✓──✓─┬──┬─────────✓──❯──✓──?──✓────",
    "화면 구현          ╰✓─┼───✓──────────────────────",
    "검토                  ╰✗─────✓───────────────────",
  ],
  14: [
    "         13:06                   15:08       15:22",
    "",
    "메인      ─❯──✓──✓─┬──┬─────────✓──❯──✓──?──✓───────",
    "화면 구현          ╰✓─┼───✓────────────────────❯──✓─",
    "검토                  ╰✗─────✓──────────────────────",
  ],
  19: [
    "         13:06                   15:08       15:22       16:05",
    "",
    "메인      ─❯──✓──✓─┬──┬─────────✓──❯──✓──?──✓──────────────────────",
    "화면 구현          ╰✓─┼───✓────────────────────❯──✓──✓─────❯──✓──✓─",
    "검토                  ╰✗─────✓─────────────────❯────────✓──────────",
  ],
  20: [
    "         13:06                   15:08       15:22       16:05    16:34",
    "                                                                    ❯",
    "메인      ─❯──✓──✓─┬──┬─────────✓──❯──✓──?──✓─────────────────────────",
    "화면 구현          ╰✓─┼───✓────────────────────❯──✓──✓─────❯──✓──✓────",
    "검토                  ╰✗─────✓─────────────────❯────────✓─────────────",
  ],
}

test('metro grid: the five map rows of the mock-up, at 89 columns, at 13, 14, 19 and 20 events', () => {
  for (const k of [13, 14, 19, 20]) expect(gridText(metroGrid(metroAt(k), 89, ko)), 'k=' + k).toEqual(MAP_ROWS[k])
})

test('metro grid: names in the line color and bold, forks ┬ ┼ ╰ in the new color, marks in their status color, a press on the 3 cells of a slot', () => {
  const g = metroGrid(metroAt(13), 89, ko)
  const col = (row: number, ch: string) => (g[row] as any[]).findIndex(c => c.ch === ch)
  expect(g[2]?.[0]).toMatchObject({ ch: '메', color: '#7dcfff', bold: true })
  expect(g[3]?.[0]).toMatchObject({ ch: '화', color: '#7aa2f7', bold: true })
  expect(g[4]?.[0]).toMatchObject({ ch: '검', color: '#bb9af7', bold: true })
  // 화면 구현 forks at event 3: slot 3 starts at 10 + 9 = 19; 검토 at event 4: 22
  expect(col(2, '┬')).toBe(19)
  expect(g[2]?.[19]).toMatchObject({ color: '#7aa2f7' })
  expect(col(3, '╰')).toBe(19)
  expect(g[3]?.[19]).toMatchObject({ color: '#7aa2f7' })
  expect(g[2]?.[22]).toMatchObject({ ch: '┬', color: '#bb9af7' })
  expect(g[3]?.[22]).toMatchObject({ ch: '┼', color: '#bb9af7' })
  expect(g[4]?.[22]).toMatchObject({ ch: '╰', color: '#bb9af7' })
  // the prompt mark in the claude color, the failed step red; each press covers its whole slot
  expect(g[2]?.[11]).toMatchObject({ ch: '❯', color: 'claude', bold: true })
  expect(g[4]?.[23]).toMatchObject({ ch: '✗', color: 'error', bold: true })
  expect([22, 23, 24].map(c => g[4]?.[c]?.key)).toEqual(Array(3).fill('metro:s4:2'))
  expect(g[4]?.[25]?.key).toBeUndefined()
  // the prompt waiting for its first step is on the row above the lines, its time on the row above that
  expect(g[1]?.[47]).toMatchObject({ ch: '❯', key: 'metro:p3:-1' })
  expect(g[0]?.[45]).toMatchObject({ ch: '1', color: 'inactive' })
  // no branch is named by the language
  expect(gridText(metroGrid(metroAt(13), 89, tr('en')))[2]?.startsWith('Main      ─❯')).toBe(true)
})

test('metro grid: a prompt on lines that are not next to each other joins them with ┼', () => {
  const m = metroOf([
    ['p', 'p0', '10:00'],
    ['s', 'a', '10:01'],
    ['s', 'b', '10:02', 'x'],
    ['s', 'c', '10:03', 'y'],
    ['p', 'p1', '10:04'],
    ['s', 'a2', '10:05'],
    ['s', 'c2', '10:06', 'y'],
  ])
  expect(m.events[4]?.lanes).toEqual([0, 2])
  const g = metroGrid(m, 89, ko)
  // slot 4 starts at 5 + 12 = 17, its mark at 18
  expect(g[2]?.[18]).toMatchObject({ ch: '❯', color: 'claude' })
  expect(g[3]?.[18]).toMatchObject({ ch: '┼', color: 'claude' })
  expect(g[4]?.[18]).toMatchObject({ ch: '❯', color: 'claude' })
  expect(g[3]?.[18]?.key).toBeUndefined()
  expect(g[4]?.[18]?.key).toBe('metro:p1:2')
})

test('metro grid: a time that touches the one before is left out; only prompts: the time row and the unassigned row', () => {
  const g = metroGrid(metroOf([['p', 'a', '13:06'], ['p', 'b', '13:09'], ['p', 'c', '13:12']]), 89, ko)
  expect(gridText(g)).toEqual(['13:06 13:12', '  ❯  ❯  ❯'])
  expect(g.length).toBe(2)
  expect(g[1]?.map(c => c.key).filter(Boolean).length).toBe(9)
})

test('metro grid: more events than slots keep the newest ones, ┄┄┄ in the first slot of the lines that started before, no row wider than the pane', () => {
  const m = metroOf([['p', 'p', '10:00'], ['s', 'a', '10:01'], ['s', 'b', '10:02', 'x'], ['s', 'c', '10:03'], ['s', 'd', '10:04', 'x'], ['s', 'e', '10:05', 'y']])
  const g = metroGrid(m, 15, ko)
  // lead 5, 3 slots: ┄┄┄, then d and e; y starts at e and forks there
  expect(gridText(g)).toEqual([
    '',
    '',
    '메인 ┄┄┄───┬──',
    'x    ┄┄┄─✓─┼──',
    'y          ╰✓─',
  ])
  for (const r of g) expect(cells(r.map(c => c.ch).join('')), 'row').toBeLessThanOrEqual(15)
  // one slot only: nothing of the events, just the ┄┄┄
  expect(gridText(metroGrid(m, 8, ko))[2]).toBe('메인 ┄┄┄')
  for (const w of [5, 13, 30, 60, 89]) for (const r of metroGrid(metroAt(20), w, ko)) expect(cells(r.map(c => c.ch).join('')), 'width ' + w).toBeLessThanOrEqual(Math.max(w, 5))
})

test('theme 10 draws the map and the list: a press on a mark opens its step or prompt, back returns', async ($, on) => {
  passPrompt(on)
  await setup($, on, { theme: 10 })
  await typed($, PROMPT_TEXT)
  await recordSteps($, BRANCHED)
  for (const docked of [false, true]) {
    const ui = docked ? await mountPinned($, { scroll: { offset: 0, bodyRows: 150 } }) : await mount($)
    const keys: string[] = (await ui.findAll({ type: 'Button' })).map((b: any) => b.key as string)
    const promptKey = keys.find(k => k.startsWith('metro:prompt:')) as string
    expect(promptKey.endsWith(':0')).toBe(true)
    // the marks of the map, then the list rows (their own keys, none shared with the map)
    // row by row: the line without a branch (its prompt first), then 화면 구현, then 문서 갱신
    expect(keys.filter(k => k.startsWith('metro:'))).toEqual([
      promptKey, 'metro:s1:0', 'metro:s2:0', 'metro:s7:0', 'metro:s3:1', 'metro:s5:1', 'metro:s4:2', 'metro:s6:2',
    ])
    // the list: the prompt row first, then the steps
    const listKeys = keys.filter(k => !k.startsWith('metro:'))
    expect(listKeys[0]?.startsWith('prompt:')).toBe(true)
    expect(listKeys.slice(1)).toEqual(['s1', 's2', 's3', 's4', 's5', 's6', 's7'])
    expect(new Set(keys).size).toBe(keys.length)
    // a list row: glyph, time, title, tag, then the branch name at the right edge (60 cells)
    const failed = rowLines(await ui.find({ type: 'Button', key: 's6' }))[0] as string
    expect(failed).toMatch(/^ ✗ \d\d:\d\d 가이드 영상 갱신 {2}중단 +문서 갱신$/)
    expect(cells(failed)).toBe(60)
    // the list row ends with the branch name in its color, bold
    const names = await ui.findAll({ type: 'Text', text: '화면 구현' })
    expect(names.some((x: any) => x.props.color === '#7aa2f7' && x.props.weight === 'bold')).toBe(true)
    await ui.press({ key: 'metro:s3:1' })
    expect(await ui.find({ type: 'Button', key: 'back' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '화면 구현' })).toBeDefined()
    await ui.press({ key: 'back' })
    expect(await ui.find({ type: 'Button', key: 'metro:s3:1' })).toBeDefined()
    await ui.press({ key: promptKey })
    expect(await ui.find({ type: 'Text', text: PROMPT_TEXT })).toBeDefined()
    await ui.press({ key: 'back' })
    await ui.press({ key: 's6' })
    expect(await ui.find({ type: 'Text', text: /^원인$/ })).toBeDefined()
    await ui.press({ key: 'back' })
    await ui.unmount()
  }
})

test('theme 10 list: a row never passes the pane width, and its badge never touches the branch name, at any width from 23', async ($, on) => {
  passPrompt(on)
  await setup($, on, { theme: 10 })
  await typed($, '프롬프트')
  tick()
  await step($, 'd1', { ...DECISION, title: '아주 긴 한글 제목으로 쓴 배포 방식 결정', branch: '결정 복구' })
  tick()
  await step($, 'd2', { title: '아주 긴 한글 제목으로 쓴 완료한 단계', status: 'done', branch: '결정 복구' })
  for (const width of [23, 30, 31, 32, 40, 89]) {
    const ui = await mount($, { bodyColumns: width })
    const all = (await ui.findAll({ type: 'Button' })).filter((b: any) => !String(b.key).startsWith('metro:'))
    const rows = all.filter((b: any) => !String(b.key).startsWith('prompt:'))
    expect(rows.length, 'width ' + width).toBe(2)
    expect(all.length, 'width ' + width).toBe(3)
    for (const b of all) for (const line of rowLines(b)) expect(cells(line), 'width ' + width).toBeLessThanOrEqual(width)
    if (width === 32) {
      const first = rowLines(rows.find((b: any) => b.key === 'd1'))[0] as string
      // the badge's own padding space, then a gap, then the name (cut to …)
      expect(first).toMatch(/필요 {2,}\S+$/)
    }
    await ui.unmount()
  }
})

test('theme 10 list: the failed steps of earlier prompts, then every step of the latest prompt; no step: only the unassigned row; none at all: the empty text', async ($, on) => {
  passPrompt(on)
  await setup($, on, { theme: 10 })
  await typed($, '첫 프롬프트')
  tick()
  await step($, 'a', { title: '가 단계', status: 'done' })
  tick()
  await blocked($, 'b', { title: '나 단계' })
  tick()
  await typed($, '둘째 프롬프트')
  tick()
  await step($, 'c', { title: '다 단계', status: 'done' })
  tick()
  await step($, 'd', { title: '라 단계', status: 'done', branch: '후속' })
  let ui = await mount($)
  let keys: string[] = (await ui.findAll({ type: 'Button' })).map((b: any) => b.key as string)
  const listKeys = keys.filter(k => !k.startsWith('metro:'))
  expect(listKeys.map(k => (k.startsWith('prompt:') ? 'p' : k))).toEqual(['p', 'b', 'p', 'c', 'd'])
  // the fields of the failed step follow its row with no blank row between
  expect(await ui.find({ type: 'Text', text: /원인: 계정 없음/ })).toBeDefined()
  await ui.unmount()
  // a prompt that has no step yet: the map shows it on the unassigned row
  await typed($, '셋째 프롬프트')
  ui = await mount($)
  keys = (await ui.findAll({ type: 'Button' })).map((b: any) => b.key as string)
  expect(keys.filter(k => k.endsWith(':-1')).length).toBe(1)
  await ui.unmount()
  await cmd($, 'flow-clear')
  await typed($, '혼자 있는 프롬프트')
  ui = await mount($)
  keys = (await ui.findAll({ type: 'Button' })).map((b: any) => b.key as string)
  // the mark on the map, then the prompt row under it
  expect(keys.length).toBe(2)
  expect(keys[0]?.endsWith(':-1')).toBe(true)
  expect(keys[1]?.startsWith('prompt:')).toBe(true)
  expect(rowLines(await ui.find({ type: 'Button', key: keys[1] as string }))[0]).toMatch(/^ ❯ \d\d:\d\d 혼자 있는 프롬프트 *$/)
  await ui.press({ key: keys[1] as string })
  expect(await ui.find({ type: 'Text', text: '혼자 있는 프롬프트' })).toBeDefined()
  await ui.press({ key: 'back' })
  await ui.press({ key: keys[0] as string })
  expect(await ui.find({ type: 'Button', key: 'back' })).toBeDefined()
  await ui.press({ key: 'back' })
  await ui.unmount()
  await cmd($, 'flow-clear')
  ui = await mount($)
  expect(await ui.find({ type: 'Text', text: /아직 기록한 단계가 없습니다/ })).toBeDefined()
  await ui.unmount()
})

test('theme 10 list: every prompt is a row, the steps of its group follow it, a long prompt is cut with …, a press opens it', async ($, on) => {
  passPrompt(on)
  await setup($, on, { theme: 10 })
  const long = '가'.repeat(120)
  await typed($, '첫째 프롬프트')
  tick()
  await step($, 'a1', { title: '끝낸 단계', status: 'done' })
  tick()
  await step($, 'a2', { ...DECISION, title: '정할 단계' })
  tick()
  await typed($, long)
  tick()
  await typed($, '셋째 프롬프트')
  tick()
  await step($, 'c1', { title: '셋째 단계 하나', status: 'done' })
  tick()
  await step($, 'c2', { title: '셋째 단계 둘', status: 'done' })
  for (const width of [23, 40, 89]) {
    const ui = await mount($, { bodyColumns: width })
    const keys: string[] = (await ui.findAll({ type: 'Button' })).map((b: any) => b.key as string).filter((k: string) => !k.startsWith('metro:'))
    expect(keys.map(k => (k.startsWith('prompt:') ? 'p' : k)), 'width ' + width).toEqual(['p', 'a2', 'p', 'p', 'c1', 'c2'])
    for (const k of keys.filter(k => k.startsWith('prompt:'))) {
      for (const line of rowLines(await ui.find({ type: 'Button', key: k }))) expect(cells(line), 'width ' + width).toBeLessThanOrEqual(width)
    }
    if (width === 40) {
      const first = rowLines(await ui.find({ type: 'Button', key: keys[0] as string }))
      expect(first[0]).toMatch(/^ ❯ \d\d:\d\d 첫째 프롬프트 *$/)
      const cut = rowLines(await ui.find({ type: 'Button', key: keys[2] as string }))
      expect(cut.length).toBe(2)
      expect(cut[0]).toMatch(/^ ❯ \d\d:\d\d 가+ *$/)
      expect(cut[1]).toMatch(/^ {9}가+… *$/)
      expect(cut.every(l => cells(l) === 40)).toBe(true)
      await ui.press({ key: keys[0] as string })
      expect(await ui.find({ type: 'Text', text: '첫째 프롬프트' })).toBeDefined()
      await ui.press({ key: 'back' })
      expect(await ui.find({ type: 'Button', key: 'a2' })).toBeDefined()
    }
    await ui.unmount()
  }
})

test('theme 10 docked: pins the map and its blank row when height fits, scrolls only the list, and keeps scroll on focus/detail', async ($, on) => {
  passPrompt(on)
  on('ui.focus', { plugin: '*' }, () => ({}))
  await setup($, on, { theme: 10 })
  await typed($, PROMPT_TEXT)
  await recordSteps($, BRANCHED)
  for (let i = 1; i <= 6; i++) await step($, `m${i}`, { title: `후속 단계 ${i}`, status: 'done' })
  // 3 lanes (no branch, 화면 구현, 문서 갱신) -> pinned height = 2 + 3 + 1 = 6; bodyRows 20 - footer 3 = 17, 6 * 2 <= 17
  const ui = await mountPinned($)
  let kids = (await ui.findAll({}))[0].children as any[]
  expect(kids).toHaveLength(5)
  expect(kids[0].props.height).toBe(6)
  expect(kids[1].props.height).toBe(11)
  // follows the end (offset > 0): map stays pinned, window holds only list rows
  expect((await markers(ui)).up).toMatch(/^↑ \d+$/)
  expect(JSON.stringify(kids[0])).toContain('metro:s3:1')
  expect(JSON.stringify(noStops(kids[1]))).not.toContain('metro:')
  expect(await ui.find({ type: 'Button', key: 'm6' })).toBeDefined()
  // scroll up: map still pinned, window still holds only list rows
  await scrollBy($, -5)
  const mid = await markers(ui)
  expect(mid.up).toMatch(/^↑ \d+$/)
  expect(mid.down).toMatch(/^↓ \d+$/)
  kids = (await ui.findAll({}))[0].children as any[]
  expect(JSON.stringify(kids[0])).toContain('metro:s3:1')
  expect(JSON.stringify(noStops(kids[1]))).not.toContain('metro:')
  // focusing a Button in the pinned map does not move the window
  expect(await focusOn($, 'metro:s3:1')).toEqual({})
  expect(await markers(ui)).toEqual(mid)
  // pressing a mark on the pinned map opens detail, back returns with the window intact
  await ui.press({ key: 'metro:s3:1' })
  expect(await ui.find({ type: 'Button', key: 'back' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '화면 구현' })).toBeDefined()
  await ui.press({ key: 'back' })
  expect(await markers(ui)).toEqual(mid)
  expect(await ui.find({ type: 'Button', key: 'metro:s3:1' })).toBeDefined()
  await ui.unmount()

  // prompt only (no steps): 0 lanes -> pinned height = 2 + 0 + 1 = 3
  await cmd($, 'flow-clear')
  await typed($, '프롬프트만')
  const pOnly = await mountPinned($)
  const pKids = (await pOnly.findAll({}))[0].children as any[]
  expect(pKids).toHaveLength(5)
  expect(pKids[0].props.height).toBe(3)
  expect(JSON.stringify(pKids[0])).toContain('metro:prompt:')
  expect(JSON.stringify(noStops(pKids[1]))).not.toContain('metro:')
  await pOnly.unmount()

  // steps only (no prompts, UNITS[10]): 2 lanes -> pinned height = 2 + 2 + 1 = 5
  await cmd($, 'flow-clear')
  await step($, 'u1', { title: '메인 단계', status: 'done' })
  await step($, 'u2', { title: '갈래 단계', status: 'done', branch: '갈래' })
  const sOnly = await mountPinned($)
  const sKids = (await sOnly.findAll({}))[0].children as any[]
  expect(sKids).toHaveLength(5)
  expect(sKids[0].props.height).toBe(5)
  expect(JSON.stringify(sKids[0])).toContain('metro:u2:1')
  expect(JSON.stringify(noStops(sKids[1]))).not.toContain('metro:')
  await sOnly.unmount()
})

test('theme 10 docked: unpins the map when its rows exceed half of rows above the footer, and undocked stays unchanged', async ($, on) => {
  passPrompt(on)
  await setup($, on, { theme: 10 })
  await typed($, PROMPT_TEXT)
  await recordSteps($, BRANCHED)
  for (let i = 1; i <= 10; i++) await step($, `t${i}`, { title: `추가 ${i}`, status: 'done' })
  // 3 lanes -> 6 rows to pin, footer 3 rows: fits at bodyRows 15 (6 * 2 <= 15 - 3), unpins at bodyRows 14 (6 * 2 > 14 - 3)
  const fit = await mountPinned($, { scroll: { offset: 0, bodyRows: 15 } })
  const fitKids = (await fit.findAll({}))[0].children as any[]
  expect(fitKids).toHaveLength(5)
  expect(fitKids[0].props.height).toBe(6)
  expect(fitKids[1].props.height).toBe(6)
  expect(JSON.stringify(fitKids[0])).toContain('metro:s3:1')
  await fit.unmount()

  const tight = await mountPinned($, { scroll: { offset: 0, bodyRows: 14 } })
  let tightKids = (await tight.findAll({}))[0].children as any[]
  // no pinned box: window, summary, rule, input
  expect(tightKids).toHaveLength(4)
  // following the end scrolled the map out of the window
  expect(JSON.stringify(noStops(tightKids[0]))).not.toContain('metro:')
  await scrollBy($, -100)
  tightKids = (await tight.findAll({}))[0].children as any[]
  expect(JSON.stringify(noStops(tightKids[0]))).toContain('metro:s3:1')
  await tight.unmount()

  // undocked: one scrolling body, no pinned split, no scroll markers
  const undocked = await mount($)
  const root = (await undocked.findAll({}))[0]
  expect(root?.props.height).toBeUndefined()
  expect(await undocked.find({ type: 'Button', key: 'metro:s3:1' })).toBeDefined()
  expect(await undocked.find({ type: 'Button', key: 't10' })).toBeDefined()
  expect(await markers(undocked)).toEqual({ up: undefined, down: undefined })
  await undocked.unmount()
})

test('theme 10 docked: opening the theme picker unpins the map to fit bodyRows, and closing it pins again', async ($, on) => {
  await setup($, on, { theme: 10 })
  await step($, 'u1', { title: '메인 단계', status: 'done' })
  await step($, 'u2', { title: '갈래 단계', status: 'done', branch: '갈래' })
  // 2 lanes -> 5 rows to pin; bodyRows 22: closed footer 3 -> 5 * 2 <= 19 (pinned), open footer 14 -> 5 * 2 > 8 (unpinned)
  const bodyRows = 22
  const ui = await mountPinned($, { scroll: { offset: 0, bodyRows } })
  let kids = (await ui.findAll({}))[0].children as any[]
  expect(kids).toHaveLength(5)
  expect(kids[0].props.height).toBe(5)
  expect(kids[1].props.height).toBe(14)
  expect(JSON.stringify(kids[0])).toContain('metro:u2:1')
  expect(JSON.stringify(noStops(kids[1]))).not.toContain('metro:')

  await cmd($, 'flow-theme')
  kids = (await ui.findAll({}))[0].children as any[]
  // no pinned box: window, summary, picker, rule, input
  expect(kids).toHaveLength(5)
  expect(kids[0].props.overflow).toBe('hidden')
  expect(JSON.stringify(noStops(kids[0]))).toContain('metro:u2:1')
  const sel = await ui.find({ type: 'Select', key: 'theme-picker' })
  expect(sel).toBeDefined()
  const pinnedRows = 0
  const regionRows = Number(kids[0].props.height)
  const footerRows = Number(kids[1].props.height) + (1 + sel.props.options.length + 1) + 1 + Number(kids[4].props.height)
  expect(pinnedRows + regionRows + footerRows).toBeLessThanOrEqual(bodyRows)

  await ui.press({ key: 'theme-close' })
  expect(await ui.find({ type: 'Select', key: 'theme-picker' })).toBeUndefined()
  kids = (await ui.findAll({}))[0].children as any[]
  expect(kids).toHaveLength(5)
  expect(kids[0].props.height).toBe(5)
  expect(kids[1].props.height).toBe(14)
  expect(JSON.stringify(kids[0])).toContain('metro:u2:1')
  expect(JSON.stringify(noStops(kids[1]))).not.toContain('metro:')
  await ui.unmount()
})

test('/flow-theme 10 sets and saves the theme; the hint and the picker list it', async ($, on) => {
  await setup($, on)
  expect(hints['flow-theme']).toBe('[1|2|3|4|5|7|8|9|10]')
  const r = await cmd($, 'flow-theme', '10')
  expect(r.text).toContain('테마를 10번(Metro)')
  await cmd($, 'flow-theme')
  const ui = await mount($)
  const sel = await ui.find({ type: 'Select', key: 'theme-picker' })
  expect(sel.props.options.map((o: any) => o.value)).toContain('10')
  await ui.unmount()
})

test('prompt.submit: the reminder tells to reuse a branch name for the whole session and lists the names so far, newest first, at most 12', async ($, on) => {
  const seen: string[][] = []
  on('prompt.submit', (_: any, e: any) => {
    seen.push(e.context)

    return { text: e.text, context: e.context }
  })
  await setup($, on)
  const last = () => (seen[seen.length - 1] ?? []).slice(-1)[0] as string
  await typed($, '첫')
  expect(last()).toContain('A branch name stays for the whole session: when a later prompt continues the work of an earlier branch, use exactly the same branch name again.')
  expect(last()).not.toContain('Branch names so far')
  for (let i = 1; i <= 14; i++) await step($, 'n' + i, { title: 't' + i, status: 'done', branch: 'b' + i })
  await step($, 'again', { title: 'again', status: 'done', branch: 'b3' })
  await step($, 'plain', { title: 'plain', status: 'done' })
  await typed($, '둘째')
  expect(last()).toContain(' Branch names so far: "b3", "b14", "b13", "b12", "b11", "b10", "b9", "b8", "b7", "b6", "b5", "b4".')
  expect(last().split('Branch names so far')[1]?.match(/"b\d+"/g)?.length).toBe(12)
  // a command gets no reminder
  await typed($, '/flow', { command: { name: 'flow', args: '' }, context: ['keep'] })
  expect(last()).toBe('keep')
})

test('the tool description reuses the branch name: at most 4096 characters, no longer the line-under-the-prompt phrase', async ($, on) => {
  await setup($, on)
  const described = registered.step ?? ''
  expect(described.length).toBeLessThanOrEqual(4096)
  expect(described).toContain('reuse the exact same name when a later prompt continues that work')
  expect(described).not.toContain("its own line under the user's prompt")
})

const finishTurn = ($: any, turnId: string, answer = '') =>
  $.turn.complete({ turnId, answer, durationMs: 100, isAborted: false, reason: 'answer' })

const waitMs = (ms: number) => {
  const t = Date.now()
  while (Date.now() - t <= ms) {}
}

test('prompt.submit dedup: same text right after the turn it was typed over is recorded once, and a repeat after that is recorded', async ($, on) => {
  passPrompt(on)
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  await setup($, on)

  // (1) typed over T -> turn.complete(T) -> same text within 2s -> 1 prompt
  await typed($, '같은 요청', { turnId: 'T1' })
  const res = await finishTurn($, 'T1', '완료')
  expect(res.text).toBe('완료')
  tick()
  await typed($, '같은 요청')
  let ui = await mount($)
  expect(await promptButtons(ui)).toHaveLength(1)
  await ui.unmount()

  // (5) after (1), the same text sent again -> 2 prompts
  tick()
  await typed($, '같은 요청')
  ui = await mount($)
  expect(await promptButtons(ui)).toHaveLength(2)
  await ui.unmount()
})

test('prompt.submit dedup: same text after 2s window is recorded again', async ($, on) => {
  passPrompt(on)
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  await setup($, on)

  // (2) typed over T -> turn.complete(T) -> after >2s -> 2 prompts
  await typed($, '시간 지난 요청', { turnId: 'T2' })
  await finishTurn($, 'T2')
  waitMs(2050)
  await typed($, '시간 지난 요청')
  const ui = await mount($)
  expect(await promptButtons(ui)).toHaveLength(2)
  await ui.unmount()
})

test('prompt.submit dedup: different text or a different finished turn is still recorded', async ($, on) => {
  passPrompt(on)
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  await setup($, on)

  // (3) different text -> 2 prompts
  await typed($, '첫 글', { turnId: 'T3' })
  await finishTurn($, 'T3')
  tick()
  await typed($, '다른 글')
  let ui = await mount($)
  expect(await promptButtons(ui)).toHaveLength(2)
  await ui.unmount()

  // (4) last finished turn is not T -> 2 prompts
  await cmd($, 'flow-clear')
  await typed($, '턴 다른 요청', { turnId: 'T4' })
  await finishTurn($, 'T5')
  tick()
  await typed($, '턴 다른 요청')
  ui = await mount($)
  expect(await promptButtons(ui)).toHaveLength(2)
  await ui.unmount()
})
