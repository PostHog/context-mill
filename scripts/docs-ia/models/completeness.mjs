// Deterministic IA completeness gates for derived product knowledge.
//
// Prevents half-built tools with empty procedures, stubbed steps, dangling fact citations,
// or empty/unresolved use-case paths from silently passing `build-ia` or downstream rendering.

export const COMPLETENESS_GATES = Object.freeze({
  MISSING_PROCEDURES: 'missing-procedures',
  INVALID_PROCEDURE: 'invalid-procedure',
  UNKNOWN_FACT_CITATION: 'unknown-fact-citation',
  EMPTY_USE_CASE: 'empty-use-case',
});

const PR_CODE_RE = /(?:^|-)PR-[A-Za-z0-9_-]+$/i;

const trimStr = v => (typeof v === 'string' ? v.trim() : '');

/**
 * Validate that a built tool IA passes all 4 deterministic completeness invariants:
 *   1. Tool has >= 1 PR-* procedure across its sections / procedures list.
 *   2. Every procedure has a valid PR-* code, surface/surface_code, goal, and >= 1 ordered step with non-empty text.
 *   3. Every fact code cited by any procedure step (or top-level procedure facts, or dropped during assembly)
 *      exists in the tool's verified facts.
 *   4. Every Use Case (UC-*) has a non-empty section path (or procedure list) resolving to >= 1 procedure
 *      (and the tool has >= 1 use case unless `allowEmptyUseCases` is explicitly enabled for minimal fixtures).
 */
export function validateToolCompleteness(
  {
    slug = 'tool',
    chapters = null,
    outline = null,
    facts = [],
    procedures = [],
    useCases = null,
    use_cases = null,
    droppedProcedureFactRefs = [],
  } = {},
  { allowEmptyUseCases = false } = {}
) {
  const violations = [];
  const chapterList = Array.isArray(chapters) ? chapters : Array.isArray(outline) ? outline : [];
  const ucList = Array.isArray(useCases) ? useCases : Array.isArray(use_cases) ? use_cases : [];

  const sectionByKey = new Map();
  const sectionByCode = new Map();
  const validFactCodes = new Set();
  const distinctFactKeys = new Set();
  const allProcs = [];
  const seenProcIds = new Set();

  for (const f of Array.isArray(facts) ? facts : []) {
    const code = trimStr(f?.code);
    const id = trimStr(f?.id);
    if (code) validFactCodes.add(code);
    if (id) validFactCodes.add(id);
    if (code || id) distinctFactKeys.add(code || id);
  }

  for (const ch of chapterList) {
    for (const sec of ch?.sections || []) {
      if (sec?.key) sectionByKey.set(sec.key, sec);
      if (sec?.code) sectionByCode.set(sec.code, sec);
      (sec?.refs || []).forEach((ref, idx) => {
        const code = trimStr(ref?.code);
        const id = trimStr(ref?.id);
        const fallbackId = sec?.key ? `${sec.key}#${idx + 1}` : '';
        if (code) validFactCodes.add(code);
        if (id) validFactCodes.add(id);
        else if (fallbackId) validFactCodes.add(fallbackId);
        const canonical = code || id || fallbackId;
        if (canonical) distinctFactKeys.add(canonical);
      });
      for (const [idx, pr] of (Array.isArray(sec?.procedures) ? sec.procedures : []).entries()) {
        const dedupeKey = trimStr(pr?.code) || trimStr(pr?.id);
        if (dedupeKey) seenProcIds.add(dedupeKey);
        allProcs.push({ pr, sectionKey: sec?.key || null, chapterKey: ch?.key || null, idx });
      }
    }
  }

  for (const [idx, pr] of (Array.isArray(procedures) ? procedures : []).entries()) {
    const dedupeKey = trimStr(pr?.code) || trimStr(pr?.id);
    if (dedupeKey && seenProcIds.has(dedupeKey)) continue;
    if (dedupeKey) seenProcIds.add(dedupeKey);
    allProcs.push({ pr, sectionKey: trimStr(pr?.section) || null, chapterKey: null, idx });
  }

  const procByCode = new Map();
  for (const { pr } of allProcs) {
    const code = trimStr(pr?.code);
    const id = trimStr(pr?.id);
    if (code) procByCode.set(code, pr);
    if (id && !procByCode.has(id)) procByCode.set(id, pr);
  }

  // Gate 1: tool must have >= 1 PR-* procedure.
  if (allProcs.length === 0) {
    violations.push({
      gate: COMPLETENESS_GATES.MISSING_PROCEDURES,
      target: slug,
      message: `Tool "${slug}" has 0 PR-* procedures`,
    });
  }

  // Gate 2 & Gate 3: validate procedure metadata, ordered steps, and cited fact codes.
  for (const { pr, sectionKey, idx } of allProcs) {
    const code = trimStr(pr?.code);
    const surface = trimStr(pr?.surface_code) || trimStr(pr?.surface);
    const goal = trimStr(pr?.goal);
    const steps = Array.isArray(pr?.steps) ? pr.steps : [];
    const label = code || trimStr(pr?.id) || `${sectionKey || slug}.procedures[${idx}]`;

    const missing = [];
    if (!code) missing.push('code');
    else if (!PR_CODE_RE.test(code)) missing.push(`PR-* code format (got "${code}")`);
    if (!surface) missing.push('surface/surface_code');
    if (!goal) missing.push('goal');
    if (steps.length === 0) missing.push('steps (0 ordered steps)');
    else if (steps.some(st => !st || typeof st !== 'object' || !trimStr(st.text))) {
      missing.push('step text');
    }

    if (missing.length > 0) {
      violations.push({
        gate: COMPLETENESS_GATES.INVALID_PROCEDURE,
        target: label,
        message: `Procedure "${label}" is missing ${missing.join(', ')}`,
      });
    }

    const stepBadCodes = new Set();
    steps.forEach((st, stepIdx) => {
      const cited = Array.isArray(st?.facts) ? st.facts : [];
      const bad = cited
        .map(fc => (typeof fc === 'string' ? fc.trim() : String(fc ?? '')))
        .filter(fc => !fc || !validFactCodes.has(fc));
      if (bad.length > 0) {
        for (const fc of bad) stepBadCodes.add(fc);
        violations.push({
          gate: COMPLETENESS_GATES.UNKNOWN_FACT_CITATION,
          target: label,
          step: stepIdx + 1,
          factCodes: bad,
          message: `Procedure "${label}" step ${stepIdx + 1} cites unknown fact code(s): ${bad.join(', ')}`,
        });
      }
    });

    const topCited = Array.isArray(pr?.facts) ? pr.facts : [];
    const badTop = topCited
      .map(fc => (typeof fc === 'string' ? fc.trim() : String(fc ?? '')))
      .filter(fc => (!fc || !validFactCodes.has(fc)) && !stepBadCodes.has(fc));
    if (badTop.length > 0) {
      violations.push({
        gate: COMPLETENESS_GATES.UNKNOWN_FACT_CITATION,
        target: label,
        factCodes: badTop,
        message: `Procedure "${label}" cites unknown fact code(s): ${badTop.join(', ')}`,
      });
    }
  }

  // Also flag any unknown fact citations that were dropped during `assemble-procedures`.
  const droppedByProc = new Map();
  for (const drop of Array.isArray(droppedProcedureFactRefs) ? droppedProcedureFactRefs : []) {
    const procKey = trimStr(drop?.procedure) || '(unknown procedure)';
    const factKey = trimStr(drop?.fact) || String(drop?.fact ?? '');
    if (!droppedByProc.has(procKey)) droppedByProc.set(procKey, []);
    droppedByProc.get(procKey).push(factKey);
  }
  for (const [procKey, badCodes] of droppedByProc.entries()) {
    violations.push({
      gate: COMPLETENESS_GATES.UNKNOWN_FACT_CITATION,
      target: procKey,
      factCodes: badCodes,
      message: `Procedure "${procKey}" cited unknown fact code(s) dropped during assembly: ${badCodes.join(', ')}`,
    });
  }

  // Gate 4: every Use Case must have a non-empty path (or procedure refs) resolving to >= 1 procedure.
  if (!allowEmptyUseCases && ucList.length === 0) {
    violations.push({
      gate: COMPLETENESS_GATES.EMPTY_USE_CASE,
      target: slug,
      message: `Tool "${slug}" has 0 use cases`,
    });
  }

  for (const uc of ucList) {
    const ucLabel = trimStr(uc?.code) || trimStr(uc?.key) || '(unnamed use case)';
    const hasPathField = uc && typeof uc === 'object' && ('path' in uc || chapterList.length > 0);
    if (hasPathField && (!Array.isArray(uc?.procedures) || 'path' in uc)) {
      const ucPath = Array.isArray(uc?.path) ? uc.path.map(trimStr).filter(Boolean) : [];
      if (ucPath.length === 0) {
        violations.push({
          gate: COMPLETENESS_GATES.EMPTY_USE_CASE,
          target: ucLabel,
          message: `Use case "${ucLabel}" has an empty path (0 sections)`,
        });
        continue;
      }
      let resolvedCount = 0;
      for (const pKey of ucPath) {
        const sec = sectionByKey.get(pKey) || sectionByCode.get(pKey);
        if (!sec) continue;
        resolvedCount += (Array.isArray(sec.procedures) ? sec.procedures : []).filter(pr => pr && typeof pr === 'object').length;
      }
      for (const pid of Array.isArray(uc?.procedures) ? uc.procedures : []) {
        if (procByCode.has(trimStr(pid))) resolvedCount++;
      }
      if (resolvedCount === 0) {
        violations.push({
          gate: COMPLETENESS_GATES.EMPTY_USE_CASE,
          target: ucLabel,
          message: `Use case "${ucLabel}" resolves to 0 PR-* procedures across path [${ucPath.join(', ')}]`,
        });
      }
    } else {
      const procRefs = Array.isArray(uc?.procedures) ? uc.procedures.map(trimStr).filter(Boolean) : [];
      if (procRefs.length === 0) {
        violations.push({
          gate: COMPLETENESS_GATES.EMPTY_USE_CASE,
          target: ucLabel,
          message: `Use case "${ucLabel}" has an empty path and 0 procedures`,
        });
        continue;
      }
      const resolvedCount = procRefs.filter(pid => procByCode.has(pid)).length;
      if (resolvedCount === 0) {
        violations.push({
          gate: COMPLETENESS_GATES.EMPTY_USE_CASE,
          target: ucLabel,
          message: `Use case "${ucLabel}" resolves to 0 PR-* procedures`,
        });
      }
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    stats: {
      procedures: allProcs.length,
      facts: distinctFactKeys.size,
      useCases: ucList.length,
    },
  };
}
