import { PostHog } from 'posthog-node'

// Bun loads .env, so the token needs no dotenv.
const posthog = new PostHog(process.env.POSTHOG_PROJECT_TOKEN!, {
    host: process.env.POSTHOG_HOST,
    // Captures uncaught errors and errors that Bun.serve handlers throw.
    enableExceptionAutocapture: true,
})

const server = Bun.serve({
    port: Number(process.env.PORT ?? 3000),
    routes: {
        '/orders/:id': (req) => {
            // posthog-js sends the visitor's ID in this header; skip the event without one.
            const userId = req.headers.get('x-posthog-distinct-id')
            if (userId) posthog.capture({ distinctId: userId, event: 'order_viewed', properties: { order_id: req.params.id } })
            if (req.params.id === 'broken') throw new Error('Order lookup failed')
            return Response.json({ id: req.params.id })
        },
    },
    // No captureException here: autocapture already sent the error with the request.
    error() {
        return Response.json({ error: 'Internal server error' }, { status: 500 })
    },
})

console.log(`Listening on ${server.url}`)

process.on('SIGTERM', async () => {
    await posthog.shutdown()
    process.exit(0)
})
