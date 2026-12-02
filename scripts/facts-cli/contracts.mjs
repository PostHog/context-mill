// Addendum 7: Canonical `facts` CLI contracts, role boundaries, error types, and JSON schemas.
//
// Separation of duties:
//   - Judge (`MergeCheckWorkflow`):   check, query, impact, judge, groom
//   - Writer (`ProcessTaskWorkflow`): query, impact, propose, edit, retire, bind, export
//   - Server (`PublishWorkflow`):     settle

import { CHECKABLE_CLAIM_STATES, CLAIM_STATES, FACT_STATES } from '../docs-ia/models/claim.mjs';

export { CHECKABLE_CLAIM_STATES, CLAIM_STATES, FACT_STATES };

export const EXIT_CODES = Object.freeze({
  OK: 0,
  VALIDATION: 1,
  USAGE: 2,
});

export const FACTS_COMMANDS = Object.freeze([
  'check',
  'query',
  'impact',
  'judge',
  'groom',
  'propose',
  'edit',
  'retire',
  'bind',
  'export',
  'settle',
]);

export const FACTS_ROLES = Object.freeze(['judge', 'writer', 'server']);

export const ROLE_ALLOWED_COMMANDS = Object.freeze({
  judge: Object.freeze(['check', 'query', 'impact', 'judge', 'groom']),
  writer: Object.freeze(['query', 'impact', 'propose', 'edit', 'retire', 'bind', 'export']),
  server: Object.freeze(['settle']),
});

export const CHECK_ACTIONS = Object.freeze(['noop', 'tip_bump_only', 'triage']);
export const SETTLE_OUTCOMES = Object.freeze(['merged', 'closed']);

export class NotImplementedError extends Error {
  constructor(feature) {
    super(`NotImplementedError: ${feature} is not implemented yet`);
    this.name = 'NotImplementedError';
  }
}

export class FactsUsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FactsUsageError';
    this.exitCode = EXIT_CODES.USAGE;
  }
}

export class FactsValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FactsValidationError';
    this.exitCode = EXIT_CODES.VALIDATION;
  }
}

/**
 * @typedef {Object} PinRecord
 * @property {string} repo
 * @property {string} path
 * @property {string} symbol
 * @property {string} commit
 * @property {string} [md5]
 * @property {string} quote
 */

/**
 * @typedef {Object} CheckResult
 * @property {'noop'|'tip_bump_only'|'triage'} action
 * @property {number} tipBumped
 * @property {{
 *   recheck: Array<{code: string, repo: string, path: string, symbol: string}>,
 *   stale: Array<{code: string, repo: string, path: string, symbol: string}>,
 *   gone: Array<{code: string, repo: string, path: string, symbol: string}>,
 *   relocated: Array<{code: string, repo: string, fromPath?: string, path: string, symbol: string}>
 * }} facts
 * @property {{ stale: string[], unverifiedHuman: string[] }} claims
 * @property {string[]} unmappedFiles
 */

/**
 * @typedef {Object} QueryResult
 * @property {Array<{
 *   code: string,
 *   state: string,
 *   surface: string,
 *   summary: string,
 *   flag: string|null,
 *   pins: PinRecord[]
 * }>} matches
 */

/**
 * @typedef {Object} ImpactResult
 * @property {Array<{
 *   page: string,
 *   claims: Array<{claimId: string, line: number, state: string, text: string, codes: string[]}>
 * }>} pages
 * @property {Array<{product: string, code: string, summary: string}>} seams
 */

/**
 * @typedef {Object} JudgeResult
 * @property {string} claimId
 * @property {string} page
 * @property {string} prevState
 * @property {'fresh'|'contradicted'} state
 * @property {string[]} refreshedFacts
 * @property {string} reason
 */

/**
 * @typedef {Object} GroomResult
 * @property {string} claimId
 * @property {string} page
 * @property {string} prevState
 * @property {'fresh'|'contradicted'} state
 * @property {string} reason
 */

/**
 * @typedef {Object} ProposeResult
 * @property {string} code
 * @property {'proposed'} state
 * @property {string} runId
 * @property {PinRecord[]} pins
 */

/**
 * @typedef {Object} EditResult
 * @property {string} code
 * @property {'recheck'|'stale'} prevState
 * @property {'updating'} state
 * @property {string} runId
 * @property {PinRecord[]} pins
 * @property {string[]} affectedClaims
 */

/**
 * @typedef {Object} RetireResult
 * @property {string} code
 * @property {string} prevState
 * @property {'retired'} state
 * @property {string|null} replacedBy
 * @property {string[]} unboundClaims
 */

/**
 * @typedef {Object} BindResult
 * @property {string} claimId
 * @property {string} page
 * @property {number} line
 * @property {string} state
 * @property {string|null} pendingRunId
 * @property {string[]} codes
 */

/**
 * @typedef {Object} ExportResult
 * @property {string} runId
 * @property {string} out
 * @property {string[]} proposed
 * @property {string[]} updating
 * @property {string[]} retired
 * @property {string[]} bindings
 */

/**
 * @typedef {Object} SettleResult
 * @property {string} runId
 * @property {number} pr
 * @property {'merged'|'closed'} outcome
 * @property {Array<{code: string, from: string, to: string}>} facts
 * @property {Array<{claimId: string, from: string, to: string}>} claims
 * @property {string|null} codeReferencedHash
 */

/**
 * @typedef {Object} StagedFactsArtifact
 * @property {number} version
 * @property {string} product
 * @property {string} runId
 * @property {string[]} proposed
 * @property {string[]} updating
 * @property {string[]} retired
 * @property {string[]} bindings
 * @property {Object[]} proposedFacts
 * @property {Object[]} updatingFacts
 * @property {Object[]} retiredFacts
 * @property {Object[]} claimBindings
 */

export function validateProductSlug(slug) {
  const s = String(slug ?? '').trim();
  if (!s) throw new FactsUsageError('Missing required --product <slug> (or FACTS_PRODUCT).');
  if (!/^[a-z0-9][a-z0-9-]*$/.test(s)) {
    throw new FactsUsageError(`Invalid product slug: ${s}`);
  }
  return s;
}

export function assertRoleAllowsCommand(role, command) {
  if (!role) return;
  const norm = String(role).trim().toLowerCase();
  if (!FACTS_ROLES.includes(norm)) {
    throw new FactsUsageError(`Invalid role "${role}". Expected one of: ${FACTS_ROLES.join(', ')}`);
  }
  const allowed = ROLE_ALLOWED_COMMANDS[norm];
  if (!allowed.includes(command)) {
    throw new FactsValidationError(
      `Role "${norm}" is not permitted to run "facts ${command}" (allowed: ${allowed.join(', ')}).`
    );
  }
}

export function parsePinSpec(spec) {
  const raw = String(spec ?? '').trim();
  const colonIdx = raw.indexOf(':');
  const hashIdx = raw.indexOf('#');
  if (colonIdx <= 0 || hashIdx <= colonIdx + 1 || hashIdx >= raw.length - 1) {
    throw new FactsUsageError(`Invalid --pin "${raw}". Expected format <repo:path#symbol>.`);
  }
  const repo = raw.slice(0, colonIdx).trim();
  const path = raw.slice(colonIdx + 1, hashIdx).trim();
  const symbol = raw.slice(hashIdx + 1).trim();
  if (!repo || !path || !symbol || path.includes('..') || path.startsWith('/')) {
    throw new FactsUsageError(`Invalid --pin "${raw}". Expected safe relative path in <repo:path#symbol>.`);
  }
  return { repo, path, symbol };
}
