// Verification work goes through the Samsara Queue: one message per trip. Kept apart from the verifier so that fuel and trip
// code can queue a check without importing the checks themselves.
export interface VerifyTripMessage {
  job: 'verify_trip'
  tripId: string
}

/** Queue one verification per trip (Samsara data settles for ~72 h, so recent trips are also re-checked nightly). */
export async function enqueueTripVerification(queue: Queue | undefined, tripIds: readonly string[]): Promise<void> {
  const ids = [...new Set(tripIds)]
  if (!queue || !ids.length) return
  for (let i = 0; i < ids.length; i += 100) await queue.sendBatch(ids.slice(i, i + 100).map((tripId) => ({ body: { job: 'verify_trip', tripId } satisfies VerifyTripMessage })))
}
