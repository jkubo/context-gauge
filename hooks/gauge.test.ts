import { describe, expect, test } from 'claude-code/testing'

import {
  BANDS,
  ceilingsOf,
  DEFAULT_CEILINGS,
  displayModel,
  fittedCeilings,
  fmtK,
  fuelSpans,
  limitSpans,
  planLimits,
  pyFixed,
  repliesIn,
  replacedTranscript,
  resolveBand,
  resolveFloor,
  rowSpans,
  staleFloorKeys,
  textOf,
} from './gauge'
import { PARITY } from './parity'

type Expected = { working?: number[]; ratio?: number[] }

describe('the band math is context_gauge.py', () => {
  test('every shared band case: the band, and the axis that set it', () => {
    for (const c of PARITY.bands) {
      const window = c.window ?? undefined
      const band = resolveBand(c.working, c.total, window)
      const label = `working=${c.working} total=${c.total} window=${c.window}`

      expect(band.name, label).toBe(c.name)
      expect(band.source, label).toBe(c.source)
    }
  })

  test('every shared thresholds file is accepted or refused axis by axis as _tuned() does', () => {
    for (const c of PARITY.fitted) {
      const fitted = fittedCeilings(c.text)
      const expected = c.expect as Expected

      expect(fitted.working?.slice(0, 4), c.text).toEqual(expected.working)
      expect(fitted.ratio?.slice(0, 4), c.text).toEqual(expected.ratio)
      expect(fitted.working?.[4] ?? Infinity, c.text).toBe(Infinity)
    }
  })

  test('a published fit moves the band; an unpublished axis keeps the defaults', () => {
    const ceilings = ceilingsOf(fittedCeilings(JSON.stringify({
      working: { green_max: 60_000, yellow_max: 120_000, orange_max: 200_000, red_max: 320_000 },
    })))

    expect(resolveBand(150_000).name).toBe('RED')
    expect(resolveBand(150_000, undefined, undefined, ceilings).name).toBe('ORANGE')
    expect(ceilings.ratio).toEqual(DEFAULT_CEILINGS.ratio)
  })

  test('numbers format as Python formats them, an exact tie going to the even digit', () => {
    expect(pyFixed(12.5, 0)).toBe('12')
    expect(pyFixed(13.5, 0)).toBe('14')
    expect(pyFixed(0.5, 0)).toBe('0')
    expect(pyFixed(1.125, 2)).toBe('1.12')
    expect(pyFixed(1.375, 2)).toBe('1.38')
    expect(pyFixed(2.675, 2)).toBe('2.67')
    expect(pyFixed(0.225 * 100, 0)).toBe('22')
    expect(fmtK(999_499)).toBe('999K')
    expect(fmtK(999_500)).toBe('1000K')
    expect(fmtK(1_000_000)).toBe('1.00M')
  })
})

describe('the floor', () => {
  test('is the first reading, and a stored floor outlives every later one', () => {
    expect(resolveFloor(undefined, undefined, 0)).toBeUndefined()
    expect(resolveFloor(undefined, 0, 1)).toBeUndefined()
    expect(resolveFloor(undefined, 61_000, 1)).toBe(61_000)
    expect(resolveFloor(61_000, 240_000, 9)).toBe(61_000)
    // After a compaction the fill drops under the floor; the floor stays.
    expect(resolveFloor(61_000, 30_000, 9)).toBe(61_000)
  })

  test('is never seeded past the first reply: a late fill is not the floor', () => {
    expect(resolveFloor(undefined, 240_000, 2)).toBeUndefined()
    expect(resolveFloor(undefined, 240_000, 40)).toBeUndefined()
  })

  test('a reply answers a prompt, not a tool result or a local command', () => {
    const prompt = { role: 'user', toolResults: undefined } as const
    const reply = { role: 'assistant' } as const
    const result = { role: 'user', toolResults: [{}] } as const

    expect(repliesIn([])).toBe(0)
    expect(repliesIn([prompt])).toBe(0)
    // /effort's two rows, then the prompt and a tool loop: one reply.
    expect(repliesIn([prompt, prompt, prompt, reply, reply, result, reply])).toBe(1)
    expect(repliesIn([prompt, reply, result, reply, prompt, prompt, prompt, reply])).toBe(2)
  })

  test('only a compaction that replaced the main transcript counts', () => {
    for (const trigger of ['manual', 'auto', 'plugin']) {
      expect(replacedTranscript({ trigger }, {}), trigger).toBe(true)
    }

    // precompute installs nothing; a subagent compacts its own transcript; a veto changes nothing.
    expect(replacedTranscript({ trigger: 'precompute' }, {})).toBe(false)
    expect(replacedTranscript({ trigger: 'manual', agentId: 'a1' }, {})).toBe(false)
    expect(replacedTranscript({ trigger: 'manual' }, { skip: 'off' })).toBe(false)
  })

  test('the store keeps the newest floors and drops the oldest', () => {
    const keys = ['other', 'floor:a', 'floor:b', 'floor:c', 'floor:d']

    expect(staleFloorKeys(keys, 2)).toEqual(['floor:a', 'floor:b'])
    expect(staleFloorKeys(keys, 10)).toEqual([])
    expect(staleFloorKeys(['other'], 0)).toEqual([])
  })
})

const tonesOf = (spans: readonly { text: string; tone: string }[]) =>
  [...new Set(spans.filter(span => span.text.trim() !== '' && span.text !== '·').map(span => span.tone))].sort()

describe('the fuel gauge', () => {
  test('before the live window has a response, a dim placeholder', () => {
    expect(fuelSpans({ window: 1_000_000, model: 'Opus 5' })).toEqual([{ text: '⛽ …', tone: 'dim' }])
  })

  test('is the working set (fill less floor, never below zero) and the share of the window, numbers only', () => {
    expect(textOf(fuelSpans({ tokens: 200_000, floor: 60_000, window: 1_000_000, model: 'Opus 5' }))).toBe('⛽ 140K · 20% used')
    expect(textOf(fuelSpans({ tokens: 30_000, floor: 60_000, window: 200_000 }))).toBe('⛽ 0K · 15% used')
  })

  test('its colour is the band, on every number, for every shared case', () => {
    for (const c of PARITY.bands.filter(each => each.window !== null && each.total > 0)) {
      const spans = fuelSpans({ tokens: c.total, floor: c.total - c.working, window: c.window! })

      expect(tonesOf(spans), `working=${c.working} total=${c.total} window=${c.window}`).toEqual([c.name])
      expect(textOf(spans)).not.toMatch(/GREEN|YELLOW|ORANGE|RED|BLACK|⚑/)
    }
  })

  test('a model name cannot carry control characters or run on', () => {
    expect(displayModel('Opus\u001b[2K 5\n')).toBe('Opus[2K 5')
    expect(Array.from(displayModel('x'.repeat(100)))).toHaveLength(64)
  })
})

describe('the fuel gauge of a session whose floor is unknown', () => {
  test('is the fill, marked as not a working set, in the window share\'s colour', () => {
    const spans = fuelSpans({ tokens: 600_000, window: 1_000_000 })

    expect(textOf(spans)).toBe('⛽ 600K? · 60% used')
    expect(tonesOf(spans)).toEqual(['YELLOW'])
  })

  test('takes no band colour at a window-ratio GREEN: the working set could be anything', () => {
    // 400K of 1M reads 40%, GREEN on the ratio axis, and every token of it could be reasoning context.
    const spans = fuelSpans({ tokens: 400_000, window: 1_000_000 })

    expect(textOf(spans)).toBe('⛽ 400K? · 40% used')
    expect(tonesOf(spans)).toEqual(['plain'])
  })

  test('is a lower bound: whatever floor the session really had, its full band is at least this one', () => {
    for (const window of [200_000, 1_000_000, 2_000_000]) {
      for (let tokens = 5_000; tokens <= window; tokens += 5_000) {
        const shown = fuelSpans({ tokens, window })[0]!.tone
        const label = `tokens=${tokens} window=${window}`

        expect(shown, label).not.toBe('GREEN')

        for (const floor of [0, 20_000, 60_000, tokens]) {
          const full = resolveBand(Math.max(0, tokens - floor), tokens, window).name

          if (shown !== 'plain') {
            expect(BANDS.indexOf(full), `${label} floor=${floor}`).toBeGreaterThanOrEqual(BANDS.findIndex(name => name === shown))
          }
        }
      }
    }
  })

  test('follows a fitted ratio axis, and falls back to the placeholder where the window is unknown', () => {
    const ceilings = ceilingsOf(fittedCeilings(JSON.stringify({
      ratio: { green_max: 0.2, yellow_max: 0.4, orange_max: 0.6, red_max: 0.8 },
    })))

    expect(tonesOf(fuelSpans({ tokens: 300_000, window: 1_000_000 }, ceilings))).toEqual(['YELLOW'])
    expect(tonesOf(fuelSpans({ tokens: 300_000, window: 1_000_000 }))).toEqual(['plain'])
    expect(textOf(fuelSpans({ tokens: 100_000, window: 0 }))).toBe('⛽ …')
  })
})

describe('the plan gauge', () => {
  const NOW = Date.parse('2026-01-01T12:00:00Z')
  const FIVE = { kind: 'five_hour', percentUsed: 38, resetsAt: '2026-01-01T14:00:00Z' }
  const WEEK = { kind: 'seven_day', percentUsed: 19, resetsAt: '2026-01-05T00:00:00Z' }
  const drawn = (...limits: Parameters<typeof planLimits>[0][number][]) => textOf(limitSpans(planLimits(limits, NOW)))

  test('is what is left of the 5-hour window, then of the week, whatever order they came in', () => {
    expect(drawn(FIVE, WEEK)).toBe('⏳ 2h 62% left · 4d 81% left')
    expect(drawn(WEEK, FIVE)).toBe('⏳ 2h 62% left · 4d 81% left')
  })

  test('draws only the windows the plan has, and nothing where it has none', () => {
    expect(drawn(WEEK)).toBe('⏳ 4d 81% left')
    expect(drawn(FIVE)).toBe('⏳ 2h 62% left')
    expect(drawn()).toBe('')
    // A gateway's spend limit is not a plan window.
    expect(drawn({ kind: 'spend_limit', percentUsed: 40 })).toBe('')
    expect(textOf(rowSpans({ tokens: 200_000, floor: 60_000, window: 1_000_000 }))).toBe('⛽ 140K · 20% used')
  })

  test('drops a window whose reset has passed: the figure is of a window that is over', () => {
    expect(drawn({ ...FIVE, percentUsed: 97, resetsAt: '2026-01-01T12:00:00Z' }, WEEK)).toBe('⏳ 4d 81% left')
    expect(drawn({ ...FIVE, percentUsed: 97, resetsAt: '2026-01-01T12:00:01Z' }, WEEK)).toBe('⏳ 1m 3% left · 4d 81% left')
    // No reset time, nothing to judge by: the figure stands.
    expect(drawn({ kind: 'five_hour', percentUsed: 38 })).toBe('⏳ 5h 62% left')
  })

  test('the 5-hour window goes by the time to its reset: hours, then minutes, never 0m', () => {
    const at = (minutes: number) => drawn({ ...FIVE, resetsAt: new Date(NOW + minutes * 60_000).toISOString() }).split(' ')[1]

    expect([300, 270, 269, 180, 90, 89, 60, 59, 45, 1, 0.01].map(at)).toEqual(['5h', '5h', '4h', '3h', '2h', '1h', '1h', '59m', '45m', '1m', '1m'])
    // A time that does not parse is no time: the window keeps its name.
    expect(drawn({ ...FIVE, resetsAt: 'soon' })).toBe('⏳ 5h 62% left')
  })

  test('the weekly window goes by days, and keeps its name in its last day, when hours could be the 5-hour one', () => {
    const at = (hours: number) => drawn({ ...WEEK, resetsAt: new Date(NOW + hours * 3_600_000).toISOString() })

    expect([168, 132, 131, 36, 35, 24, 23.5].map(at)).toEqual(['7d', '6d', '5d', '2d', '1d', '1d', '1d'].map(days => `⏳ ${days} 81% left`))
    expect([23.4, 5, 1, 0.75].map(at)).toEqual(['23h', '5h', '1h', '45m'].map(time => `⏳ weekly ${time} 81% left`))
    expect(drawn({ kind: 'seven_day', percentUsed: 19 })).toBe('⏳ weekly 81% left')
  })

  test('rounds down, reads 0% only when nothing is left, and never goes below it', () => {
    expect(drawn({ ...FIVE, percentUsed: 37.1 })).toBe('⏳ 2h 62% left')
    expect(drawn({ ...FIVE, percentUsed: 99.6 })).toBe('⏳ 2h <1% left')
    expect(drawn({ ...FIVE, percentUsed: 100 })).toBe('⏳ 2h 0% left')
    expect(drawn({ ...FIVE, percentUsed: 104 })).toBe('⏳ 2h 0% left')
  })

  test('each window has its own colour, and a context-window fit does not move it', () => {
    const toneAt = (percentUsed: number) => limitSpans(planLimits([{ ...FIVE, percentUsed }], NOW))[1]!.tone

    expect([0, 49, 50, 70, 85, 95, 100].map(toneAt)).toEqual(['GREEN', 'GREEN', 'YELLOW', 'ORANGE', 'RED', 'BLACK', 'BLACK'])

    const limits = planLimits([{ ...FIVE, percentUsed: 90 }, WEEK], NOW)
    const fit = ceilingsOf({ ratio: [0.01, 0.02, 0.03, 0.04, Infinity] })
    const tones = rowSpans({ window: 1_000_000, limits }, fit).filter(span => /^(2h|4d) /.test(span.text)).map(span => span.tone)

    expect(tones).toEqual(['RED', 'GREEN'])
  })

  test('stands beside the fuel gauge, with or without a reading of the window', () => {
    const limits = planLimits([FIVE, WEEK], NOW)

    expect(textOf(rowSpans({ tokens: 200_000, floor: 60_000, window: 1_000_000, limits }))).toBe('⛽ 140K · 20% used   ⏳ 2h 62% left · 4d 81% left')
    expect(textOf(rowSpans({ window: 1_000_000, limits }))).toBe('⛽ …   ⏳ 2h 62% left · 4d 81% left')
  })

  test('every shared plan-limit case matches context_gauge.py on text and band colour', () => {
    for (const c of PARITY.limits) {
      const spans = limitSpans(planLimits(c.rateLimits, Date.parse(c.now)))
      const tones = spans.filter(span => span.tone !== 'plain' && span.tone !== 'dim').map(span => span.tone)

      expect(textOf(spans), c.text).toBe(c.text)
      expect(tones, c.text).toEqual(c.tones)
    }
  })
})
