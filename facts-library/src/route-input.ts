import type { Hono, Context } from 'hono'
import { z } from 'zod'

export type FactsApp = Hono<{ Variables: { actor: string } }>
type Form = Record<string, unknown>
export const field = (value: unknown) => (typeof value === 'string' ? value.trim() || undefined : undefined)

export function contentType(c: Context) {
    const type = c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase()
    if (type === 'application/x-www-form-urlencoded') return 'form'
    if (type === 'application/json') return 'json'
    return null
}

export function localRedirect(target: string | undefined, fallback: string) {
    if (!target || !target.startsWith('/') || target.startsWith('//') || /[\\\r\n\t]/.test(target)) return fallback
    return target
}

export function unsupported(c: Context) {
    return c.json({ error: 'Content-Type must be application/json or application/x-www-form-urlencoded' }, 415)
}

// Browser and JSON submissions share the exact same validation. Only forms redirect.
export async function readAction<T extends z.ZodType>(
    c: Context,
    schema: T,
    error: string,
    fromForm: (form: Form) => unknown
) {
    const type = contentType(c)
    if (!type) return unsupported(c)
    let redirectTo: string | undefined
    let body: unknown
    if (type === 'form') {
        const form = await c.req.parseBody()
        redirectTo = field(form.redirect_to)
        body = fromForm(form)
    } else {
        try {
            body = await c.req.json()
        } catch {
            return c.json({ error: 'Malformed JSON body' }, 400)
        }
    }
    const parsed = z.safeParse(schema, body)
    if (!parsed.success) return c.json({ error, issues: parsed.error.issues }, 400)
    return { data: parsed.data, isForm: type === 'form', redirectTo }
}
