import { Hono } from 'hono'

/** `email` is the signed-in person, on every route but the health check. */
export type AppEnv = { Variables: { email: string } }

/**
 * HostHog signs people in and puts their email in `x-auth-request-email`. It drops any copy a caller sends, so the
 * header can be trusted there. `devEmail` stands in for it on a laptop, where nothing sets the header.
 */
export function createApp({ devEmail }: { devEmail?: string } = {}): Hono<AppEnv> {
    const app = new Hono<AppEnv>()

    // Says the process answers. It leaves the database out, since a restart doesn't fix the database.
    app.get('/healthz', (c) => c.text('ok'))

    app.use(async (c, next) => {
        const email = (c.req.header('x-auth-request-email') ?? devEmail)?.trim().toLowerCase()
        if (!email) return c.json({ error: 'Sign in through HostHog to use this app' }, 401)
        c.set('email', email)
        await next()
    })

    return app
}
