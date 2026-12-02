// Canonical Addendum 07 Fact & Claim lifecycle state machines (pure transitions).
//
// Fact states:  proposed | fresh | recheck | stale | gone | updating | retired
// Claim states: unbound | prose-backed | fresh | stale | unverified_human | contradicted
//               (plus structural & unverified outside the checkable loop)

export const CLAIM_STATES = Object.freeze([
  'unbound',          // checkable doc statement with no matching code fact yet
  'prose-backed',     // backed by spec prose instead of code (never reported as fresh)
  'fresh',            // bound to code-pinned facts and verified accurate
  'stale',            // backing fact drifted (recheck, stale, or gone)
  'unverified_human', // human edited live MDX prose directly
  'contradicted',     // confirmed doc sentence contradicts pinned code
  'structural',       // heading, frontmatter, import, or framing (outside loop)
  'unverified',       // screenshot, video, or external vendor media (outside loop)
]);

export const CHECKABLE_CLAIM_STATES = Object.freeze([
  'unbound',
  'prose-backed',
  'fresh',
  'stale',
  'unverified_human',
  'contradicted',
]);

export const FACT_STATES = Object.freeze([
  'proposed', // net-new code fact staged with a supporting docs PR
  'fresh',    // pin commit & MD5 match source
  'recheck',  // function MD5 changed, verbatim quote still present
  'stale',    // code changed and quote missing (or updating PR closed unmerged)
  'gone',     // pinned symbol or file deleted
  'updating', // fact edit staged with a supporting docs PR
  'retired',  // permanent tombstone in register (never reused)
]);

export const CLAIM_TRANSITIONS = Object.freeze({
  unbound: Object.freeze({
    bind_prose: 'prose-backed',
    bind_codes_fresh: 'fresh',
    bind_codes_pending: 'unbound',
    bind_code: 'fresh',
    settle_merged: 'fresh',
    settle_closed: 'unbound',
    mark_structural: 'structural',
    mark_unverified: 'unverified',
  }),
  'prose-backed': Object.freeze({
    bind_prose: 'prose-backed',
    bind_codes_fresh: 'fresh',
    bind_codes_pending: 'prose-backed',
    bind_code: 'fresh',
    pin_changed: 'stale',
    fact_drifted: 'stale',
    human_edit: 'unverified_human',
    judge_contradicted: 'contradicted',
    contradict: 'contradicted',
    settle_merged: 'fresh',
    settle_closed: 'prose-backed',
  }),
  fresh: Object.freeze({
    pin_changed: 'stale',
    fact_drifted: 'stale',
    human_edit: 'unverified_human',
    judge_contradicted: 'contradicted',
    contradict: 'contradicted',
    bind_codes_fresh: 'fresh',
    bind_codes_pending: 'fresh',
    rebind_code: 'fresh',
    fact_retired: 'unbound',
    settle_merged: 'fresh',
  }),
  stale: Object.freeze({
    judge_clear: 'fresh',
    judge_ok: 'fresh',
    judge_contradicted: 'contradicted',
    fact_retired: 'unbound',
    unbind: 'unbound',
    bind_codes_fresh: 'fresh',
    bind_codes_pending: 'stale',
    rebind_code: 'fresh',
    settle_merged: 'fresh',
    settle_closed: 'stale',
  }),
  unverified_human: Object.freeze({
    groom_clear: 'fresh',
    groom_ok: 'fresh',
    groom_contradicted: 'contradicted',
    human_edit: 'unverified_human',
  }),
  contradicted: Object.freeze({
    bind_codes_pending: 'contradicted',
    judge_contradicted: 'contradicted',
    settle_merged: 'fresh',
    fix_docs: 'fresh',
    settle_closed_to_stale: 'stale',
    settle_closed_keep: 'contradicted',
    fact_retired: 'unbound',
  }),
  structural: Object.freeze({}),
  unverified: Object.freeze({}),
});

export const FACT_TRANSITIONS = Object.freeze({
  proposed: Object.freeze({
    settle_merged: 'fresh',
    settle_closed: 'retired',
    retire: 'retired',
  }),
  fresh: Object.freeze({
    hash_match: 'fresh',
    check_fresh: 'fresh',
    hash_changed_quote_present: 'recheck',
    check_recheck: 'recheck',
    hash_changed_quote_missing: 'stale',
    check_stale: 'stale',
    symbol_deleted: 'gone',
    check_gone: 'gone',
    retire: 'retired',
  }),
  recheck: Object.freeze({
    edit: 'updating',
    judge_clear: 'fresh',
    hash_match: 'fresh',
    check_fresh: 'fresh',
    hash_changed_quote_present: 'recheck',
    check_recheck: 'recheck',
    hash_changed_quote_missing: 'stale',
    check_stale: 'stale',
    symbol_deleted: 'gone',
    check_gone: 'gone',
    retire: 'retired',
  }),
  stale: Object.freeze({
    edit: 'updating',
    hash_match: 'fresh',
    check_fresh: 'fresh',
    hash_changed_quote_present: 'recheck',
    check_recheck: 'recheck',
    hash_changed_quote_missing: 'stale',
    check_stale: 'stale',
    symbol_deleted: 'gone',
    check_gone: 'gone',
    retire: 'retired',
  }),
  gone: Object.freeze({
    relocate: 'fresh',
    check_relocated: 'fresh',
    symbol_deleted: 'gone',
    check_gone: 'gone',
    retire: 'retired',
  }),
  updating: Object.freeze({
    settle_merged: 'fresh',
    settle_closed: 'stale',
    retire: 'retired',
  }),
  retired: Object.freeze({}),
});

export function nextClaimState(current, event) {
  if (!CLAIM_STATES.includes(current)) {
    throw new Error(`Unknown claim state: ${current}`);
  }
  const next = CLAIM_TRANSITIONS[current]?.[event];
  if (!next) {
    throw new Error(`Illegal claim transition: ${current} --(${event})--> ?`);
  }
  return next;
}

export function nextFactState(current, event) {
  if (!FACT_STATES.includes(current)) {
    throw new Error(`Unknown fact state: ${current}`);
  }
  const next = FACT_TRANSITIONS[current]?.[event];
  if (!next) {
    throw new Error(`Illegal fact transition: ${current} --(${event})--> ?`);
  }
  return next;
}
