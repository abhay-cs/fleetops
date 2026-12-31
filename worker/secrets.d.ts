// Secrets set with `wrangler secret put` (locally: .dev.vars). `wrangler types` only sees the ones present in .dev.vars,
// so they are declared here and survive `npm run cf-typegen`. An unset secret is an empty string or undefined at runtime.
interface __BaseEnv_Env {
  OPENROUTER_API_KEY: string
  /** Optional OpenRouter vision model id; defaults in extraction/openrouter.ts. */
  EXTRACTION_MODEL: string
  /** Optional OpenRouter model id for trip envelopes (two photos per read); defaults to anthropic/claude-sonnet-5.5 in extraction/tripSheet.ts. */
  TRIP_EXTRACTION_MODEL?: string
  /** Optional cap on the month's model spend for photo reads, in US dollars (default 14.50, about 20 CAD). */
  MODEL_BUDGET_USD: string
  TELEGRAM_BOT_TOKEN: string
  TELEGRAM_WEBHOOK_SECRET: string
  /** Comma-separated Telegram user ids allowed to use the capture bot. */
  TELEGRAM_ALLOWED_USERS: string
  /** Google Places API (New) key for dispatch address search. Unset = address search is off. */
  GOOGLE_PLACES_KEY: string
  /** OpenRouteService key: truck routes for dispatch distance + the map line, and the backup pin lookup. Unset = estimate. */
  ORS_API_KEY: string
  /** Geocodio key: first lookup for address pins (US + Canada, results may be kept). Unset = Photon/OSM only. */
  GEOCODIO_API_KEY?: string
}
