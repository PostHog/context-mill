import type { Context, MiddlewareHandler } from 'hono'

export interface AuthConfig {
    nodeEnv?: string
    devEmail?: string
}

const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/

function resolveActor(c: Context, config: AuthConfig = {}): string | null {
    const headerEmail = c.req.header('x-auth-request-email')?.trim().toLowerCase()
    if (config.nodeEnv === 'development' && config.devEmail) {
        const dev = config.devEmail.trim().toLowerCase()
        return EMAIL_RE.test(dev) && (!headerEmail || headerEmail === dev) ? dev : null
    }
    return headerEmail && EMAIL_RE.test(headerEmail) ? headerEmail : null
}

export function requireActor(config: AuthConfig = {}): MiddlewareHandler<{ Variables: { actor: string } }> {
    return async (c, next) => {
        const actor = resolveActor(c, config)
        if (!actor) {
            return c.json({ error: 'Authentication required via HostHog x-auth-request-email' }, 401)
        }
        c.set('actor', actor)
        await next()
    }
}
