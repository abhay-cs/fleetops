/**
 * Cron and Queue dispatch. Extraction runs from its Queue (one message per document); the per-minute cron only sweeps
 * up lost or stuck documents. Samsara syncs run on their own crons and a backfill Queue.
 */
import { extractDocument, MAX_ATTEMPTS, sweepExtraction, type ExtractionMessage } from '../extraction/run'
import { syncRecentDeadMiles } from '../dispatch/deadMiles'
import { pruneChanges } from '../lib/changes'
import { syncFxRates } from './fx'
import { pruneTelegramUpdates } from '../routes/telegram'
import { addDays, localDay } from '../lib/time'
import { samsaraFromEnv, type SamsaraClient } from '../samsara/client'
import { logged, runBackfillMonth, runDaily, syncSnapshot, type BackfillMessage } from '../samsara/sync'
import { samsaraEvidence } from '../verify/evidence'
import { verifyRecent } from '../verify/run'
import { enqueueTripVerification, type VerifyTripMessage } from '../verify/queue'
import { verifyTripAndFuel } from '../verify/trips'
import { notifyExtraction } from '../telegram/notify'

export const CRON_EXTRACTION_POLL = '* * * * *'
export const CRON_SAMSARA_SNAPSHOT = '*/5 * * * *'
export const CRON_DAILY = '0 7 * * *'
export const CRON_FX_SYNC = '0 21 * * 1-5'

export const EXTRACTION_QUEUE_NAME = 'fleet-ops-extraction'

export type QueueMessage = BackfillMessage | ExtractionMessage | VerifyTripMessage

export interface JobRunner {
  /** Re-send documents whose extraction message was lost or whose run got stuck. Returns how many were re-sent. */
  sweepExtraction(env: Env): Promise<number>
}

export const queueRunner: JobRunner = { sweepExtraction }



/** Samsara client, or null (logged once per invocation) when the token/base URL aren't set yet. */
function samsaraOrNull(env: Env): SamsaraClient | null {
  try {
    return samsaraFromEnv(env)
  } catch {
    console.warn(JSON.stringify({ job: 'samsara', skipped: 'not configured' }))
    return null
  }
}

export async function handleScheduled(controller: ScheduledController, env: Env, runner: JobRunner = queueRunner): Promise<void> {
  switch (controller.cron) {
    case CRON_EXTRACTION_POLL: {
      const resent = await runner.sweepExtraction(env)
      if (resent) console.log(JSON.stringify({ job: 'extraction_sweep', resent }))
      return
    }
    case CRON_SAMSARA_SNAPSHOT: {
      const samsara = samsaraOrNull(env)
      if (samsara) await logged(env.DB, 'snapshot', {}, () => syncSnapshot(env.DB, samsara))
      return
    }
    case CRON_DAILY: {
      await pruneChanges(env.DB)
      await pruneTelegramUpdates(env.DB)
      console.log(JSON.stringify({ job: 'dead_miles', trucks: await syncRecentDeadMiles(env) }))
      const samsara = samsaraOrNull(env)
      if (!samsara) return
      await runDaily(env, samsara)
      // Re-verify records still inside Samsara's ~72 h settling window.
      const since = addDays(localDay(Date.now()), -7)
      const n = await verifyRecent(env.DB, samsaraEvidence(env.DB, samsara), since)
      console.log(JSON.stringify({ job: 'verify_recent', records: n }))
      const { results: recentTrips } = await env.DB.prepare(`SELECT id FROM trips WHERE end_date >= ? LIMIT 400`).bind(since).all<{ id: string }>()
      await enqueueTripVerification(env.SAMSARA_QUEUE, recentTrips.map((t) => t.id))
      return
    }
    case CRON_FX_SYNC: {
      try {
        const stored = await syncFxRates(env.DB)
        console.log(JSON.stringify({ job: 'fx_sync', stored }))
      } catch (err) {
        // A missed day is caught up by the next run (it fetches everything after the latest stored rate).
        console.error(JSON.stringify({ job: 'fx_sync', error: err instanceof Error ? err.message : String(err) }))
      }
      return
    }
    default:
      console.warn(JSON.stringify({ job: 'unknown_cron', cron: controller.cron }))
  }
}

/** One document per message. Retryable model errors back off and try again; the last attempt marks it failed. */
export async function handleExtractionQueue(batch: MessageBatch<ExtractionMessage>, env: Env, fetcher?: typeof fetch): Promise<void> {
  for (const msg of batch.messages) {
    const id = msg.body.documentId
    try {
      const outcome = await extractDocument(env, id, { lastAttempt: msg.attempts >= MAX_ATTEMPTS }, fetcher)
      if (outcome === 'retry') {
        msg.retry({ delaySeconds: 30 * msg.attempts })
        continue
      }
      msg.ack()
      await notifyExtraction(env, id, outcome)
    } catch (err) {
      // D1/R2 trouble: let the Queue retry; the sweeper resets the document if it stays stuck in `extracting`.
      console.error(JSON.stringify({ job: 'extraction', documentId: id, error: String(err).slice(0, 300) }))
      msg.retry({ delaySeconds: 60 })
    }
  }
}

export async function handleQueue(batch: MessageBatch<QueueMessage>, env: Env): Promise<void> {
  if (batch.queue === EXTRACTION_QUEUE_NAME) return handleExtractionQueue(batch as MessageBatch<ExtractionMessage>, env)
  return handleBackfillQueue(batch as MessageBatch<BackfillMessage | VerifyTripMessage>, env)
}

async function handleBackfillQueue(batch: MessageBatch<BackfillMessage | VerifyTripMessage>, env: Env): Promise<void> {
  const samsara = samsaraOrNull(env)
  for (const msg of batch.messages) {
    if (!samsara) {
      msg.retry({ delaySeconds: 600 })
      continue
    }
    const body = msg.body
    try {
      if (body.job === 'verify_trip') await verifyTripAndFuel(env, samsaraEvidence(env.DB, samsara), body.tripId)
      else await runBackfillMonth(env, samsara, body.month)
      msg.ack()
    } catch (err) {
      console.error(JSON.stringify({ job: body.job, ...(body.job === 'verify_trip' ? { tripId: body.tripId } : { month: body.month }), error: String(err).slice(0, 300) }))
      msg.retry({ delaySeconds: 120 })
    }
  }
}
