// The band math of context_gauge.py, ported for the Claude Code mod. Pure: no `$`,
// no engine, so every function here is tested directly.
//
// 🔴 context_gauge.py is the reference. tests/test_gauge.py reads the constants below
// out of this file and compares them with the Python module's own, and both sides run
// the cases in parity.ts, so a threshold changed in one place reds the other's suite.
// Change both, or neither. The TEXT is each one's own: the statusLine spells the band
// out, the row here is numbers in the band's colour, each saying which way it counts.

import type { GaugeReading, PlanLimit } from '../types'

// --- Band thresholds: ABSOLUTE WORKING-SET tokens (fill − floor) -------------
export const GREEN_MAX = 40_000
export const YELLOW_MAX = 90_000
export const ORANGE_MAX = 150_000
export const RED_MAX = 250_000

// --- Band thresholds: RATIO of the LIVE window consumed by TOTAL fill -------
export const RATIO_GREEN_MAX = 0.50
export const RATIO_YELLOW_MAX = 0.70
export const RATIO_ORANGE_MAX = 0.85
export const RATIO_RED_MAX = 0.95
// The inject line's "compaction near" mark. The mod never draws it; pinned here so
// the two cannot disagree.
export const COMPACTION_WARN_RATIO = 0.80

export type BandName = 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'BLACK'
export type BandSource = 'working set' | 'window ratio' | 'both'

export const BANDS: readonly BandName[] = ['GREEN', 'YELLOW', 'ORANGE', 'RED', 'BLACK']

/** Band ceilings per axis, five each: the last is Infinity, so every value has a band. */
export type Ceilings = { working: readonly number[]; ratio: readonly number[] }

export const ABSOLUTE_CEILINGS: readonly number[] = [GREEN_MAX, YELLOW_MAX, ORANGE_MAX, RED_MAX, Infinity]
export const RATIO_CEILINGS: readonly number[] = [RATIO_GREEN_MAX, RATIO_YELLOW_MAX, RATIO_ORANGE_MAX, RATIO_RED_MAX, Infinity]
export const DEFAULT_CEILINGS: Ceilings = { working: ABSOLUTE_CEILINGS, ratio: RATIO_CEILINGS }

export function bandIndex(value: number, ceilings: readonly number[]): number {
  for (const [i, ceiling] of ceilings.entries()) {
    if (value < ceiling) {
      return i
    }
  }

  return ceilings.length - 1
}

export type Band = { name: BandName; source: BandSource; frac: number | undefined }

/**
 * Band = the WORSE of the working-set band and the window-ratio band, as
 * resolve_band() has it. `frac` is undefined when the window is unknown, and
 * then the ratio band is skipped and the absolute band stands alone.
 */
export function resolveBand(working: number, total?: number, window?: number, ceilings: Ceilings = DEFAULT_CEILINGS): Band {
  const idxAbs = bandIndex(working, ceilings.working)
  let frac: number | undefined
  let idxRatio: number | undefined

  if (window && total !== undefined && total > 0) {
    frac = total / window
    idxRatio = bandIndex(frac, ceilings.ratio)
  }

  let idx: number
  let source: BandSource

  if (idxRatio === undefined || idxAbs === idxRatio) {
    idx = idxAbs
    source = idxRatio === undefined ? 'working set' : 'both'
  } else if (idxRatio > idxAbs) {
    idx = idxRatio
    source = 'window ratio'
  } else {
    idx = idxAbs
    source = 'working set'
  }

  return { name: BANDS[idx] ?? 'BLACK', source, frac }
}

/**
 * Python's `format(x, f".{digits}f")` for a finite x ≥ 0: correctly rounded,
 * and an exact tie goes to the even digit. `toFixed` sends a tie up instead, so
 * 22.5% would read 23% here and 22% on the statusLine; the tie is found exactly.
 */
export function pyFixed(x: number, digits: number): string {
  const below = halfwayFloor(x, digits)

  if (below === undefined) {
    return x.toFixed(digits)
  }

  const n = below % 2n === 0n ? below : below + 1n
  const s = n.toString().padStart(digits + 1, '0')

  return digits === 0 ? s : `${s.slice(0, -digits)}.${s.slice(-digits)}`
}

/** floor(x·10^digits) when x·10^digits lies exactly halfway between two integers, else undefined. */
function halfwayFloor(x: number, digits: number): bigint | undefined {
  if (!Number.isFinite(x) || x <= 0) {
    return undefined
  }

  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, x)
  const hi = view.getUint32(0)
  const biased = (hi >>> 20) & 0x7ff
  const fraction = (BigInt(hi & 0xfffff) << 32n) | BigInt(view.getUint32(4))
  // x = mantissa · 2^exponent, exactly.
  const mantissa = biased === 0 ? fraction : fraction | (1n << 52n)
  const exponent = (biased === 0 ? 1 : biased) - 1075
  // Halfway ⇔ 2·x·10^digits = mantissa · 10^digits · 2^(exponent+1) is an odd integer.
  const scaled = mantissa * 10n ** BigInt(digits)
  const shift = exponent + 1
  let twice: bigint

  if (shift >= 0) {
    twice = scaled << BigInt(shift)
  } else {
    const divisor = 1n << BigInt(-shift)

    if (scaled % divisor !== 0n) {
      return undefined
    }

    twice = scaled / divisor
  }

  return twice % 2n === 1n ? (twice - 1n) / 2n : undefined
}

export function fmtK(n: number): string {
  return n < 1_000_000 ? `${pyFixed(n / 1000, 0)}K` : `${pyFixed(n / 1_000_000, 2)}M`
}

// ── Fitted thresholds ──────────────────────────────────────────────────────────
// The read side of thresholds.json, validated exactly as _tuned() does: an axis
// is taken only when all four ceilings convert as Python's float() would and are
// positive and strictly increasing. Anything else leaves that axis on the
// shipped defaults; a broken tuning file degrades to the guess, never to no band.

const TUNE_KEYS = ['green_max', 'yellow_max', 'orange_max', 'red_max'] as const
const PY_FLOAT = /^[+-]?(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?$/

/** What Python's float() makes of a JSON value, or undefined where it raises. */
function pyFloat(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return value
  }

  if (typeof value === 'boolean') {
    return value ? 1 : 0
  }

  if (typeof value !== 'string') {
    return undefined
  }

  const s = value.trim()

  if (/^[+-]?(?:inf|infinity)$/i.test(s)) {
    return s.startsWith('-') ? -Infinity : Infinity
  }

  if (/^[+-]?nan$/i.test(s)) {
    return NaN
  }

  return PY_FLOAT.test(s) ? Number(s.replaceAll('_', '')) : undefined
}

export type Fitted = { working?: readonly number[]; ratio?: readonly number[] }

/** The axes a thresholds.json publishes validly, each with Infinity appended. */
export function fittedCeilings(text: string): Fitted {
  let blob: unknown

  try {
    blob = JSON.parse(text)
  } catch {
    return {}
  }

  if (typeof blob !== 'object' || blob === null || Array.isArray(blob)) {
    return {}
  }

  const fitted: { working?: number[]; ratio?: number[] } = {}

  for (const axis of ['working', 'ratio'] as const) {
    const spec: unknown = (blob as Record<string, unknown>)[axis]

    if (typeof spec !== 'object' || spec === null || Array.isArray(spec)) {
      continue
    }

    const vals = TUNE_KEYS.map(key => pyFloat((spec as Record<string, unknown>)[key]))

    if (vals.some(v => v === undefined)) {
      continue
    }

    const nums = vals as number[]
    const isTable = nums.every(v => v > 0) && nums.every((v, i) => i === 0 || nums[i - 1]! < v)

    if (isTable) {
      fitted[axis] = [...nums, Infinity]
    }
  }

  return fitted
}

/** The ceilings in force: fitted per axis where published, else the defaults. */
export function ceilingsOf(fitted: Fitted): Ceilings {
  return { working: fitted.working ?? ABSOLUTE_CEILINGS, ratio: fitted.ratio ?? RATIO_CEILINGS }
}

// ── The floor ──────────────────────────────────────────────────────────────────

/**
 * The working set is measured from this floor: the harness boilerplate the
 * session opened with.
 *
 * 🔑 Policy: the floor is the fill of the session's FIRST response, kept for the
 * session's life and never reset on compaction, which is what the statusLine's
 * transcript scan does for Claude (the Grok path re-seeds after a compaction
 * instead). After a compaction the working set therefore reads near zero until
 * the window grows back past the old floor. This is the one choice here that is
 * policy rather than parity; change it in both places or neither.
 *
 * A fill is the first response's only while the model has answered the user at
 * most once (`replies`, see repliesIn). A session the mod meets later (open when
 * it was installed, resumed from before, its first reply interrupted) gets no
 * floor at all: one seeded deep into the session would read its working set as
 * zero, a false GREEN at any saturation. Nor does one that compacts before it has
 * a floor (replacedTranscript): the fill after a compaction is the summary's. Such
 * a session is not left dark; unfloored() draws what is known of it.
 */
export function resolveFloor(storedFloor: number | undefined, tokens: number | undefined, replies: number): number | undefined {
  if (storedFloor !== undefined && storedFloor > 0) {
    return storedFloor
  }

  return tokens !== undefined && tokens > 0 && replies <= 1 ? tokens : undefined
}

/** One row of `$.session.messages()`, as far as repliesIn reads it. */
export type Row = { role: 'user' | 'assistant'; toolResults?: readonly unknown[] }

/**
 * How many times the model has answered the user: assistant rows straight after
 * a user row that carries no tool result. Not the engine's turn count, which
 * also counts a local command's rows (/effort, /model, `!` bash), so a session
 * opened with one reads 3 turns at its first response.
 */
export function repliesIn(rows: readonly Row[]): number {
  let replies = 0

  for (let i = 1; i < rows.length; i++) {
    const before = rows[i - 1]

    if (rows[i]?.role === 'assistant' && before?.role === 'user' && !before.toolResults?.length) {
      replies++
    }
  }

  return replies
}

/**
 * Whether a `session.compact` dispatch, answered as `result`, replaced the MAIN
 * conversation's transcript with a summary: not a subagent's own compaction, not
 * the `precompute` that installs nothing, not one a hook vetoed.
 */
export function replacedTranscript(e: { trigger: string; agentId?: string }, result: { skip?: string }): boolean {
  return e.agentId === undefined && e.trigger !== 'precompute' && result.skip === undefined
}

export const FLOOR_PREFIX = 'floor:'
/** Floors kept in the store: one per session, the newest this many. */
export const FLOORS_KEPT = 200

/**
 * The floor keys to delete so only the newest FLOORS_KEPT remain. The store
 * lists keys in insertion order and a floor is written once per session, so
 * insertion order is age order and no value has to be read to prune.
 */
export function staleFloorKeys(keys: readonly string[], kept: number = FLOORS_KEPT): string[] {
  const floors = keys.filter(key => key.startsWith(FLOOR_PREFIX))

  return floors.slice(0, Math.max(0, floors.length - kept))
}

// ── The plan's limits ──────────────────────────────────────────────────────────

/**
 * The windows drawn, in this order, and the name each has when its reset time is not
 * known (limitName). A gateway's `spend_limit` is not a plan window.
 */
const LIMIT_LABELS = [['five_hour', '5h'], ['seven_day', 'weekly']] as const

/**
 * The time to a reset as the row words it: the nearest day, then the nearest hour,
 * then minutes under an hour, rounded up so it never reads 0m. Undefined for a time
 * that does not parse.
 */
function resetsIn(resetsAt: string | undefined, now: number): string | undefined {
  const minutes = Math.ceil((Date.parse(resetsAt ?? '') - now) / 60_000)

  if (!Number.isFinite(minutes)) {
    return undefined
  }

  if (minutes < 60) {
    return `${minutes}m`
  }

  const hours = Math.round(minutes / 60)

  return hours < 24 ? `${hours}h` : `${Math.round(minutes / 1440)}d`
}

/**
 * What is left of each plan window the engine reports. A plan without a window
 * has no entry for it, so nothing here needs to know about plans.
 *
 * 🔑 The figures are the session's LAST response's, so a window whose reset has
 * passed (`now`, in ms) is dropped: its figure describes a window that is over,
 * and an idle session would go on reading "3% left" of a full one.
 */
export function planLimits(rateLimits: readonly { kind: string; percentUsed: number; resetsAt?: string }[], now: number): PlanLimit[] {
  return LIMIT_LABELS.flatMap(([kind]) => {
    const found = rateLimits.find(limit => limit.kind === kind)

    if (found === undefined || (found.resetsAt !== undefined && Date.parse(found.resetsAt) <= now)) {
      return []
    }

    const countdown = resetsIn(found.resetsAt, now)

    return [{ kind, left: Math.max(0, 100 - found.percentUsed), ...(countdown !== undefined && { resetsIn: countdown }) }]
  })
}

// ── What the band draws ────────────────────────────────────────────────────────

/** How a run of text is coloured: a band's colour, dim, or the surface's own. */
export type Tone = BandName | 'dim' | 'plain'
export type Span = { text: string; tone: Tone }

// The statusLine's _SEP: a dim dot between plain spaces.
const SEP: readonly Span[] = [{ text: ' ', tone: 'plain' }, { text: '·', tone: 'dim' }, { text: ' ', tone: 'plain' }]

/**
 * The context gauge: the working set and the share of the window filled, in the
 * band's colour. The colour IS the band; the row never spells it.
 *
 * With no floor (resolveFloor) the working set is unknown, so the fill stands in
 * for it, marked `?`, and the colour comes from the window-ratio axis alone. The
 * true band is the WORSE of the two axes, so that is a lower bound on it, and
 * honest from YELLOW up. A ratio GREEN is not: the working set could still be
 * BLACK (400K of a 1M window reads 40%, all of it reasoning context), so there
 * the numbers keep the surface's own colour.
 *
 * Until the live window's first response there is nothing to band: a dim
 * placeholder, as the statusLine has it.
 */
export function fuelSpans({ tokens, floor, window }: GaugeReading, ceilings: Ceilings = DEFAULT_CEILINGS): Span[] {
  if (tokens === undefined || (floor === undefined && !(window > 0))) {
    return [{ text: '⛽ …', tone: 'dim' }]
  }

  const working = floor === undefined ? undefined : Math.max(0, tokens - floor)
  const { name, frac } = resolveBand(working ?? 0, tokens, window, ceilings)
  const tone: Tone = working === undefined && name === 'GREEN' ? 'plain' : name
  const spans: Span[] = [{ text: working === undefined ? `⛽ ${fmtK(tokens)}?` : `⛽ ${fmtK(working)}`, tone }]

  if (frac !== undefined) {
    spans.push(...SEP, { text: `${pyFixed(frac * 100, 0)}% used`, tone })
  }

  return spans
}

/** Whole percents, rounded down so the row never promises more than is left; 0% only when it is gone. */
const fmtLeft = (left: number): string => (left > 0 && left < 1 ? '<1%' : `${Math.floor(left)}%`)

/**
 * What a window goes by: the time to its reset. Only the weekly one is ever days
 * away, so days need no name; in its last day it keeps its name, or `3h` would read
 * as the 5-hour window.
 */
function limitName(limit: PlanLimit, label: string): string {
  if (limit.resetsIn === undefined) {
    return label
  }

  return limit.kind === 'seven_day' && !limit.resetsIn.endsWith('d') ? `${label} ${limit.resetsIn}` : limit.resetsIn
}

/**
 * The plan gauge: what is left of the 5-hour and weekly windows, each coloured on
 * the shipped ratio scale by how much of it is used (a fit is of context windows,
 * so it does not apply). They count down where the fuel counts up, so every
 * percent on the row says which it is. Nothing when the engine reports no window.
 */
export function limitSpans(limits: readonly PlanLimit[]): Span[] {
  if (limits.length === 0) {
    return []
  }

  const windows = LIMIT_LABELS.flatMap(([kind, label]) => {
    const limit = limits.find(each => each.kind === kind)

    return limit === undefined
      ? []
      : [{ text: `${limitName(limit, label)} ${fmtLeft(limit.left)} left`, tone: BANDS[bandIndex((100 - limit.left) / 100, RATIO_CEILINGS)] ?? 'BLACK' }]
  })

  return [
    { text: '⏳ ', tone: 'plain' },
    ...windows.flatMap((span, i) => (i === 0 ? [span] : [...SEP, span])),
  ]
}

/** The whole row: the context gauge, then the plan's where there is one. */
export function rowSpans(reading: GaugeReading, ceilings: Ceilings = DEFAULT_CEILINGS): Span[] {
  const limits = limitSpans(reading.limits ?? [])

  return [...fuelSpans(reading, ceilings), ...(limits.length > 0 ? [{ text: '   ', tone: 'plain' } as const, ...limits] : [])]
}

export const textOf = (spans: readonly Span[]): string => spans.map(span => span.text).join('')

/** A model name made safe to draw: no control or format characters, one line, bounded. */
export function displayModel(model: string): string {
  const line = model.replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim()

  return Array.from(line).slice(0, 64).join('')
}
