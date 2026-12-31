import { createRemoteJWKSet, jwtVerify } from 'jose'
import type { MiddlewareHandler } from 'hono'

export interface AppUser {
  email: string
}

export type AppEnv = { Bindings: Env; Variables: { user: AppUser } }

// One JWKS cache per isolate; jose refetches on unknown key ids (Access rotates keys).
const jwksByTeam = new Map<string, ReturnType<typeof createRemoteJWKSet>>()

function jwksFor(teamDomain: string) {
  let jwks = jwksByTeam.get(teamDomain)
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`https://${teamDomain}/cdn-cgi/access/certs`))
    jwksByTeam.set(teamDomain, jwks)
  }
  return jwks
}

const DEMO_USER = 'visitor@example.com'

/** The public demo is read-only: every request that could change data, upload a file or call a paid service stops here. */
export const blockDemoWrites: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.env.ENVIRONMENT === 'demo' && c.req.method !== 'GET' && c.req.method !== 'HEAD')
    return c.json({ error: 'This is a read-only demo, so changes are turned off.' }, 403)
  return next()
}

/**
 * Verifies the Cloudflare Access JWT on every request.
 * Access sits in front of the Worker; this check stops requests that bypass it (e.g. direct *.workers.dev calls).
 * Local development skips verification only when ENVIRONMENT is "development".
 */
export const requireAccess: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.env.ENVIRONMENT === 'development') {
    c.set('user', { email: c.env.DEV_USER_EMAIL || 'dev@localhost' })
    return next()
  }

  // Public demo: anyone may look, nobody signs in. Writes were already refused by blockDemoWrites.
  if (c.env.ENVIRONMENT === 'demo') {
    c.set('user', { email: DEMO_USER })
    return next()
  }

  const token = c.req.header('Cf-Access-Jwt-Assertion')
  const { ACCESS_TEAM_DOMAIN: team, ACCESS_AUD: aud } = c.env
  if (!token || !team || !aud) return c.json({ error: 'unauthorized' }, 401)

  try {
    const { payload } = await jwtVerify(token, jwksFor(team), {
      issuer: `https://${team}`,
      audience: aud,
    })
    if (typeof payload.email !== 'string') return c.json({ error: 'unauthorized' }, 401)
    c.set('user', { email: payload.email.toLowerCase() })
  } catch {
    return c.json({ error: 'unauthorized' }, 401)
  }
  return next()
}
