/** Motion presets are shared by the gallery and future registry consumers.
 *  Fleet Ops: tuned ~30% faster than Arc's defaults (ops tool, snappy over showy). Curves unchanged. */
export const motionTokens = {
  duration: { instant: 0.08, fast: 0.11, exit: 0.12, standard: 0.16, considered: 0.32 },
  ease: {
    enter: [0.16, 1, 0.3, 1],
    exit: [0.7, 0, 0.84, 0],
    standard: [0.22, 1, 0.36, 1],
    /** For elements that move while already on screen. */
    inOut: [0.65, 0, 0.35, 1],
  },
  spring: {
    responsive: { type: "spring", stiffness: 520, damping: 38 },
    gentle: { type: "spring", stiffness: 340, damping: 34 },
    /** Presses, toggles, thumbs, and small indicators. Settles fast with a hint of life. */
    snappy: { type: "spring", visualDuration: 0.18, bounce: 0.1 },
    /** Panels, height changes, and layout shifts. Critically damped, never overshoots. */
    smooth: { type: "spring", visualDuration: 0.28, bounce: 0 },
    /** Shape morphs, shared layout highlights, and width changes that follow new content. */
    morph: { type: "spring", visualDuration: 0.3, bounce: 0.12 },
    /** Menu/list hover highlights that follow the pointer: settles in ~170ms, no overshoot. */
    highlight: { type: "spring", visualDuration: 0.14, bounce: 0 },
  },
  /** Stagger steps in seconds. Keep total stagger under roughly 0.4s. */
  stagger: { char: 0.012, word: 0.028, line: 0.055, item: 0.025 },
  /** Blur radii in px for text and content crossfades. Keep blur small and brief. */
  blur: { subtle: 1.5, soft: 3, text: 6 },
} as const;
