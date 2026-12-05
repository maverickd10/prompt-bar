import { expect, test } from 'claude-code/testing'

const BAR = {
  plugin: 'prompt-bar',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const USAGE = {
  startedAt: 0,
  context: { window: 200_000, tokens: 18_000, percent: 9 },
  rateLimits: [
    { kind: 'five_hour', percentUsed: 5 },
    { kind: 'seven_day', percentUsed: 42 },
  ],
}

test('the bar shows context, 5h and 7d usage on every surface', async ($, on) => {
  on('command.register', () => ({ value: { command: 'prompt-bar' } }))
  on('session.usage', () => ({ value: USAGE }))
  on('clock.now', () => ({ value: 1_000 }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAR, surface })
    expect((await ui.find({ type: 'Text', text: /context/ }))?.text).toBe('context 9%')
    expect((await ui.find({ type: 'Text', text: /^5h/ }))?.text).toBe('5h 5%')
    expect((await ui.find({ type: 'Text', text: /^7d/ }))?.text).toBe('7d 42%')
    expect((await ui.find({ type: 'Text', text: /cache/ }))?.text).toBe('cache –')
    await ui.unmount()
  }
})

test('Master prompt rewrites the draft, and Undo puts it back', async ($, on) => {
  const filled: string[] = []
  on('prompt.read', () => ({ value: { text: 'add a pricing page', cursor: 18 } }))
  on('model.complete', () => ({
    value: {
      isAnswered: true,
      text: 'Add a pricing page with three plans. First read the site...',
      usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
  }))
  on('prompt.fill', (_, e) => {
    filled.push(e.text)
    return { isFilled: true, text: e.text, cursor: e.text.length }
  })
  on('ui.toast', () => ({ value: undefined }))

  const ui = await $.ui.mount({ ...BAR, surface: 'desktop' })
  await ui.press({ key: 'master' })
  expect(filled[0]).toBe('Add a pricing page with three plans. First read the site...')
  await ui.press({ key: 'undo' })
  expect(filled[1]).toBe('add a pricing page')
  await ui.unmount()
})

test('/prompt-bar cache hides the cache part', async ($, on) => {
  const ran = await $.command.run({
    command: 'prompt-bar',
    args: 'cache',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 100 },
  })
  expect(JSON.stringify(ran)).toContain('cache is now off')
  const ui = await $.ui.mount({ ...BAR, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /cache/ })).toBeUndefined()
  await ui.unmount()
})

const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } } as const

test('/prompt-bar prints the live numbers where no bar is drawn', async ($, on) => {
  on('session.usage', () => ({ value: USAGE }))
  on('session.surfaces', () => ({ value: [] }))
  on('clock.now', () => ({ value: 1_000 }))
  const ran = await $.command.run({ command: 'prompt-bar', args: '', ...RUN })
  expect(JSON.stringify(ran)).toContain('ctx 9% · 5h 5% · 7d 42%')
})

test('/prompt-bar rewrite hands the text back when the box cannot be filled', async ($, on) => {
  on('model.complete', () => ({
    value: {
      isAnswered: true,
      text: 'A much better prompt',
      usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
  }))
  on('prompt.fill', () => ({ isFilled: false, text: '', cursor: 0 }))
  const ran = await $.command.run({ command: 'prompt-bar', args: 'rewrite add pricing', ...RUN })
  expect(JSON.stringify(ran)).toContain('A much better prompt')
})
