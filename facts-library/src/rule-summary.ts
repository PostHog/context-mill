import type { DecisionRow } from './decisions.js'
import { escapeHtml as h } from './layout.js'

function conditions({ triggers }: DecisionRow) {
    if (triggers.always) return '<strong>All facts</strong>'
    const groups = [
        ['Path', triggers.paths],
        ['Kind', triggers.kinds],
        ['Label', triggers.labels],
        ['Code', triggers.id_patterns],
        ['Key', triggers.key_patterns],
    ] as const
    const criteria = groups.flatMap(([field, values]) =>
        values?.length ? [field + ' ' + values.map(h).join(', ')] : []
    )
    if (!criteria.length) return 'No matching conditions'
    return (triggers.match === 'all' ? 'Match all' : 'Match any') + ' · ' + criteria.join(' · ')
}

export function ruleSummary(d: DecisionRow): string {
    const { add_labels, label_tier, set_exposure, set_release_stage } = d.apply
    const effects = [
        add_labels?.length && 'Labels ' + h(label_tier ?? 'product') + ' / ' + add_labels.map(h).join(', '),
        set_exposure && 'Access ' + h(set_exposure),
        set_release_stage && 'Stage ' + h(set_release_stage),
    ].filter(Boolean)
    return `<div>${conditions(d)}</div><strong>${effects.join(' · ') || 'Guidance only'}</strong>`
}
