import { AgentConfigError } from './model-client.js'
import { IncompleteJob } from './job-types.js'

// Every adapter uses the same floor. An unversioned alias can move between
// deployments and cannot identify the model that produced a saved judgment.
const supported = /^(?:anthropic\/)?claude-(?:sonnet|opus)-(?:4|5)-[0-9]{1,2}(?:-[0-9]{8})?$/

export function selectModel(value: string | undefined) {
    const model = value ?? 'claude-sonnet-4-6'
    if (!supported.test(model)) throw new AgentConfigError('Select a versioned Sonnet or Opus model.')
    return model
}

export function checkModel(raw: unknown, expected: string) {
    const actual = raw && typeof raw === 'object' && 'model' in raw ? raw.model : undefined
    const key = (s: string) => s.replace(/^anthropic\//, '')
    if (typeof actual !== 'string' || !supported.test(actual) || key(actual) !== key(expected))
        throw new IncompleteJob('The provider did not confirm the requested model. No judgment saved.')
    return raw
}
