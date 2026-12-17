import { z } from 'zod'
import { FACT_KINDS } from './decisions.js'

// Select structural anchors. Human or agent review still decides whether each is reachable.
const selector = z.array(z.string().trim().min(1).max(200)).min(1).max(200).optional()
// Factories are never executed. Where their outputs follow a finite naming rule, a
// reviewer can describe that rule and bind it to the exact implementation they read.
const DerivedKeys = z.strictObject({
    path: z.string().max(400),
    symbol: z.string().min(1).max(200),
    input: z.string().min(1).max(200),
    from: z.string().max(400).optional(),
    prefix: z.string().max(120).optional(),
    replace: z.tuple([z.string().min(1).max(80), z.string().max(80)]).optional(),
    membersFrom: z
        .string()
        .regex(/^[A-Za-z_]\w*\.[A-Za-z_]\w*\.[A-Za-z_]\w*$/)
        .optional(),
    suffixGraph: z.strictObject({ symbol: z.string().min(1), next: z.string().min(1) }).optional(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
})

export const RootSchema = z.strictObject({
    path: z.string().trim().min(1).max(400),
    kind: z.enum(FACT_KINDS).optional(),
    namespace: z.string().trim().min(1).max(120).optional(),
    symbols: selector,
    contract: z.enum(['grammar', 'schema']).optional(),
    implementations: z
        .strictObject({
            nameFrom: z.string().regex(/^[A-Za-z_][A-Za-z_0-9]*$/),
            member: z.string().regex(/^[A-Za-z_][A-Za-z_0-9]*$/),
        })
        .optional(),
    writes: z
        .strictObject({
            lookup: z.string().regex(/^[A-Za-z_][A-Za-z_0-9]*$/),
            member: z.string().regex(/^[A-Za-z_][A-Za-z_0-9]*$/),
        })
        .optional(),
    members: z
        .array(z.string().regex(/^[A-Za-z_][A-Za-z_0-9]*$/))
        .min(1)
        .max(8)
        .optional(),
    factoryArgs: z.record(z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/), z.boolean()).optional(),
    calls: selector,
    events: selector,
    fields: selector,
    include: selector,
    prefixes: selector,
    derived: z.array(DerivedKeys).min(1).max(20).optional(),
})
const ContextSpan = z
    .strictObject({
        path: z.string().trim().min(1).max(400),
        start_line: z.number().int().min(1),
        end_line: z.number().int().min(1),
    })
    .refine((span) => span.end_line >= span.start_line, { message: 'Context ends before it starts' })

export const ScopeSchema = z.strictObject({
    roots: z.array(RootSchema).min(1).max(100),
    context: z.array(ContextSpan).optional(),
})
export type Root = z.infer<typeof RootSchema>
export type Scope = z.infer<typeof ScopeSchema>
export type FactKind = (typeof FACT_KINDS)[number]
