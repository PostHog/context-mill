// Stateful UTF-8 JSONL + codes.yml + docsmap.json + ephemeral FTS5 SQLite store for `facts` CLI.
import { NotImplementedError } from './contracts.mjs';

export class FactsStore {
  /**
   * @param {{
   *   factsRepoDir: string,
   *   product: string,
   *   docsRepoDir?: string|null,
   *   sourceRepoDir?: string|null,
   *   sqlitePath?: string|null
   * }} options
   */
  constructor(options) {
    this.options = options;
  }

  /** @returns {Promise<import('./contracts.mjs').CheckResult>} */
  async check(_params = {}) {
    throw new NotImplementedError('FactsStore.check');
  }

  /** @returns {Promise<import('./contracts.mjs').QueryResult>} */
  async query(_params = {}) {
    throw new NotImplementedError('FactsStore.query');
  }

  /** @returns {Promise<import('./contracts.mjs').ImpactResult>} */
  async impact(_params = {}) {
    throw new NotImplementedError('FactsStore.impact');
  }

  /** @returns {Promise<import('./contracts.mjs').JudgeResult>} */
  async judge(_params = {}) {
    throw new NotImplementedError('FactsStore.judge');
  }

  /** @returns {Promise<import('./contracts.mjs').GroomResult | { verdicts: import('./contracts.mjs').GroomResult[] }>} */
  async groom(_params = {}) {
    throw new NotImplementedError('FactsStore.groom');
  }

  /** @returns {Promise<import('./contracts.mjs').ProposeResult | { runId: string, facts: import('./contracts.mjs').ProposeResult[] }>} */
  async propose(_params = {}) {
    throw new NotImplementedError('FactsStore.propose');
  }

  /** @returns {Promise<import('./contracts.mjs').EditResult | { runId: string, edits: import('./contracts.mjs').EditResult[] }>} */
  async edit(_params = {}) {
    throw new NotImplementedError('FactsStore.edit');
  }

  /** @returns {Promise<import('./contracts.mjs').RetireResult>} */
  async retire(_params = {}) {
    throw new NotImplementedError('FactsStore.retire');
  }

  /** @returns {Promise<import('./contracts.mjs').BindResult | { page: string, pendingRunId: string|null, bindings: import('./contracts.mjs').BindResult[] }>} */
  async bind(_params = {}) {
    throw new NotImplementedError('FactsStore.bind');
  }

  /** @returns {Promise<import('./contracts.mjs').ExportResult>} */
  async exportRun(_params = {}) {
    throw new NotImplementedError('FactsStore.exportRun');
  }

  /** @returns {Promise<import('./contracts.mjs').SettleResult>} */
  async settle(_params = {}) {
    throw new NotImplementedError('FactsStore.settle');
  }
}
