import { PostHog } from 'posthog-node'

// Bun loads .env into process.env when the app starts, so no dotenv import is needed.
// Return null when POSTHOG_PROJECT_TOKEN is unset rather than passing an empty or
// placeholder key, and warn once outside production.
function initializePosthog() {
    const projectToken = process.env.POSTHOG_PROJECT_TOKEN?.trim()

    if (!projectToken) {
        if (process.env.NODE_ENV !== 'production') {
            console.warn(
                'POSTHOG_PROJECT_TOKEN variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once POSTHOG_PROJECT_TOKEN is configured'
            )
        }
        return null
    }

    // enableExceptionAutocapture captures uncaught exceptions, unhandled rejections,
    // and errors that Bun.serve handlers throw (posthog-node 6.9.0 or later).
    const client = new PostHog(projectToken, {
        host: process.env.POSTHOG_HOST || 'https://us.i.posthog.com',
        enableExceptionAutocapture: true,
    })

    if (process.env.POSTHOG_DEBUG === 'true') {
        client.debug()
    }

    return client
}

export const posthog = initializePosthog()

// Never fall back to a shared literal like anonymous. When user_id is missing on
// a request, skip identify and capture so unrelated callers are never merged into
// one fake person profile.
export function normalizeUserId(value: unknown) {
    return typeof value === 'string' && value.trim() ? value.trim() : null
}

export function trackEvent(distinctId: unknown, event: string, properties: Record<string, unknown> = {}) {
    const id = normalizeUserId(distinctId)
    if (!posthog || !id) return
    posthog.capture({ distinctId: id, event, properties })
}
