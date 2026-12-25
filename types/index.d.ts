// The state contract of the context-gauge mod: every value it keeps in `$.state`.

/** What is left of one of the plan's rate-limit windows. */
export type PlanLimit = {
  /** The window, as the engine names it. */
  kind: 'five_hour' | 'seven_day'
  /** Percent of it left, 0 to 100, at the session's last response. */
  left: number
  /**
   * How long until it resets, as the row words it (`2h`, `45m`): the 5-hour
   * window's alone, and absent where the engine gives no reset time.
   */
  resetsIn?: string
}

/**
 * One measurement of the live context window, as the band draws it.
 *
 * `tokens` is absent until the live window's first response (a fresh session,
 * or one just compacted), and so is `floor` until the session's first response,
 * and for good in a session the mod first met after it, one that compacted
 * before it had one, or one whose first reply was interrupted. With a `tokens`
 * and no `floor` the band is drawn from the window share alone.
 */
export type GaugeReading = {
  /** Input tokens the last response was answered over: the window's fill. */
  tokens?: number
  /** The context window of the session's model, in tokens. */
  window: number
  /** The fill of the session's first response; the working set is measured from it. */
  floor?: number
  /** The session's model, as the engine names it, made safe to draw: the calibration sample's, not the row's. */
  model?: string
  /**
   * What is left of the plan's windows, the 5-hour one first. Absent where the
   * engine reports none: off a subscription, or before the first reading.
   */
  limits?: PlanLimit[]
}

declare module 'claude-code' {
  interface PluginState {
    'context-gauge': {
      /** The last measurement; null until the first one. */
      reading: GaugeReading | null
    }
  }
}
