// Screens whose Worker routes are not built yet: they say "coming soon" instead of asking the server for data that is
// not there. Flip a flag to false when its route lands.

export const COMING_SOON = {
  /** Vendor merge suggestions (/api/vendor-clusters). The plain vendor list is live. */
  vendorMerge: true,
  /** Fleet spend charts: segments, trend, categories, ranking (/api/analytics/fleet). */
  fleetCharts: true,
  /** "Monthly by unit" on Fleet analytics (/api/analytics/fleet-monthly): live since trips are on D1. */
  fleetMonthly: false,
} as const

export type ComingSoonKey = keyof typeof COMING_SOON

export const isComingSoon = (key: ComingSoonKey): boolean => COMING_SOON[key]
