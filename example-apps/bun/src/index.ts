/**
 * Simple Todo API with PostHog Analytics
 *
 * A minimal Bun.serve server demonstrating PostHog integration on Bun.
 */

import { normalizeUserId, posthog, trackEvent } from './posthog'

type Todo = { id: number; text: string; completed: boolean; created_at: string; completed_at?: string }

// In-memory stores, replaced with a database in production
const todos: Todo[] = []
const users = new Map<string, { id: string; username: string }>()
let nextId = 1

async function readJson(req: Request): Promise<Record<string, unknown>> {
    try {
        return (await req.json()) as Record<string, unknown>
    } catch {
        return {}
    }
}

const server = Bun.serve({
    port: Number(process.env.PORT ?? 3000),
    routes: {
        // Log in and identify once with a stable UUID primary key
        '/login': {
            POST: async (req) => {
                const body = await readJson(req)
                const username = typeof body.username === 'string' ? body.username.trim() : ''
                if (!username) return Response.json({ error: 'username is required' }, { status: 400 })

                let user = users.get(username)
                const isNewUser = !user
                if (!user) {
                    user = { id: crypto.randomUUID(), username }
                    users.set(username, user)
                }

                posthog?.identify({ distinctId: user.id, properties: { username: user.username } })
                trackEvent(user.id, 'user_logged_in', { login_method: 'username', is_new_user: isNewUser })

                return Response.json({ user_id: user.id, username: user.username })
            },
        },
        '/todos': {
            GET: (req) => {
                const userId = normalizeUserId(new URL(req.url).searchParams.get('user_id'))
                trackEvent(userId, 'todos_viewed', {
                    total_todos: todos.length,
                    completed_todos: todos.filter((t) => t.completed).length,
                })
                return Response.json(todos)
            },
            POST: async (req) => {
                const body = await readJson(req)
                if (typeof body.text !== 'string' || !body.text) {
                    return Response.json({ error: 'text is required' }, { status: 400 })
                }
                const todo: Todo = { id: nextId++, text: body.text, completed: false, created_at: new Date().toISOString() }
                todos.push(todo)
                trackEvent(body.user_id, 'todo_added', {
                    todo_id: todo.id,
                    todo_length: todo.text.length,
                    total_todos: todos.length,
                })
                return Response.json(todo, { status: 201 })
            },
        },
        '/todos/:id/complete': {
            PATCH: async (req) => {
                const todo = todos.find((t) => t.id === Number(req.params.id))
                if (!todo) return Response.json({ error: 'Todo not found' }, { status: 404 })
                if (todo.completed) return Response.json({ error: 'Todo already completed' }, { status: 400 })

                todo.completed = true
                todo.completed_at = new Date().toISOString()
                const body = await readJson(req)
                trackEvent(body.user_id, 'todo_completed', {
                    todo_id: todo.id,
                    time_to_complete_hours: (Date.parse(todo.completed_at) - Date.parse(todo.created_at)) / 3600000,
                })
                return Response.json(todo)
            },
        },
        // Stats, uses a feature flag to gate the detailed response when user_id is provided
        '/stats': async (req) => {
            const completed = todos.filter((t) => t.completed).length
            const stats: Record<string, unknown> = {
                total: todos.length,
                completed,
                pending: todos.length - completed,
            }

            const userId = normalizeUserId(new URL(req.url).searchParams.get('user_id'))
            if (posthog && userId) {
                try {
                    const flags = await posthog.evaluateFlags(userId)
                    if (flags.isEnabled('detailed-analytics')) {
                        stats.todos = todos.map((t) => ({ id: t.id, completed: t.completed }))
                    }
                } catch (error) {
                    console.warn('Feature flag evaluation failed:', error)
                }
                trackEvent(userId, 'stats_viewed', stats)
            }

            return Response.json(stats)
        },
    },
    fetch() {
        return Response.json({ error: 'Not found' }, { status: 404 })
    },
    // Errors a handler throws are captured by posthog-node's Bun.serve autocapture,
    // with the request's method and user agent, before this handler answers.
    error(error) {
        console.error('Request failed:', error)
        return Response.json({ error: 'Internal server error' }, { status: 500 })
    },
})

console.log(`Todo API running at ${server.url}`)

// Flush pending events before the process exits
async function shutdown() {
    await server.stop()
    await posthog?.shutdown(3000)
    process.exit(0)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
