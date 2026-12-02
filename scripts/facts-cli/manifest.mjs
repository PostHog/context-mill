// Staged run artifact (`facts-change.json`) serializer and register validator.
import { NotImplementedError } from './contracts.mjs';

/** @returns {import('./contracts.mjs').StagedFactsArtifact} */
export function buildStagedFactsArtifact(_params = {}) {
  throw new NotImplementedError('buildStagedFactsArtifact');
}

/** @returns {import('./contracts.mjs').StagedFactsArtifact} */
export function readStagedFactsArtifact(_filePath, _expected = {}) {
  throw new NotImplementedError('readStagedFactsArtifact');
}

export function validateProductRegister(_params = {}) {
  throw new NotImplementedError('validateProductRegister');
}
