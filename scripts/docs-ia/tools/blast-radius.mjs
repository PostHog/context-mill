// Deterministic blast-radius graph walk (`symbol -> F -> PR -> UC -> C -> page`),
// product impact resolver (`facts impact <code...>`), and lookup helpers.
import { normalizePortKey } from '../models/fact.mjs';
import { auditTrailForCode } from '../models/register.mjs';

/**
 * Given a set of changed/deleted symbol IDs (and optional drifted platform contracts),
 * deterministically trace every impacted fact, 1-hop port neighbor, procedure, use case,
 * bound doc claim, and live docs page (0 LLM calls).
 */
export function traceBlastRadius({
  changedDefIds = [],
  driftedContracts = [],
  facts = [],
  portLinks = [],
  procedures = [],
  useCases = [],
  claims = [],
}) {
  const defSet = new Set(changedDefIds);
  const directFacts = facts.filter(f => defSet.has(f.def));
  const affectedFactIds = new Set(directFacts.map(f => f.code || f.id));

  // 1-hop port propagation from changed facts
  const oneHopFactIds = new Set();
  for (const link of portLinks) {
    if (affectedFactIds.has(link.from) && !affectedFactIds.has(link.to)) {
      oneHopFactIds.add(link.to);
    }
    if (affectedFactIds.has(link.to) && !affectedFactIds.has(link.from)) {
      oneHopFactIds.add(link.from);
    }
  }

  const allFactCodes = new Set([...affectedFactIds, ...oneHopFactIds]);

  const affectedProcedures = procedures.filter(pr =>
    (pr.steps || []).some(st => (st.facts || []).some(fid => allFactCodes.has(fid)))
  );
  const affectedProcCodes = new Set(affectedProcedures.map(p => p.code || p.id));

  const affectedUseCases = useCases.filter(uc =>
    (uc.procedures || []).some(pid => affectedProcCodes.has(pid)) ||
    driftedContracts.some(dc => (dc.consumers?.useCases || []).includes(uc.code || uc.id))
  );

  const affectedClaims = claims.filter(cl =>
    (cl.factCodes || cl.facts || []).some(fc => allFactCodes.has(fc))
  );

  const pagesSet = new Set(affectedClaims.map(cl => cl.pagePath || cl.page).filter(Boolean));
  for (const dc of driftedContracts) {
    for (const p of dc.consumers?.docsPages || []) pagesSet.add(p);
  }

  return {
    changedDefIds: [...defSet],
    directFactCodes: [...affectedFactIds],
    oneHopFactCodes: [...oneHopFactIds],
    affectedProcedureCodes: [...affectedProcCodes],
    affectedUseCaseCodes: affectedUseCases.map(u => u.code || u.id),
    affectedClaimCodes: affectedClaims.map(c => c.claimCode || c.code || c.pieceId),
    affectedDocsPages: [...pagesSet].sort(),
  };
}

/**
 * Resolve every affected docs page, bound claim, and adjacent cross-product seam fact
 * for one or more fact codes (`facts impact <code...>`).
 */
export function computeProductImpact({
  codes = [],
  facts = [],
  docsmap = null,
  register = null,
  seamsByProduct = {},
}) {
  const codeSet = new Set(codes.map(c => String(c || '').trim()).filter(Boolean));
  if (codeSet.size === 0) return { pages: [], seams: [] };

  const factByCode = new Map();
  const factsByPort = new Map();
  for (const f of facts || []) {
    const fc = f.code || f.factCode;
    if (fc) factByCode.set(fc, f);
    if (fc && f.port?.kind && f.port?.key) {
      const pk = `${f.port.kind}:${normalizePortKey(f.port.kind, f.port.key)}`;
      if (!factsByPort.has(pk)) factsByPort.set(pk, []);
      factsByPort.get(pk).push(fc);
    }
  }

  const sectionCodeByKey = new Map();
  for (const [secCode, secKey] of Object.entries(register?.live || {})) {
    sectionCodeByKey.set(secKey, secCode);
  }

  // Index seam facts by code and by normalized port key
  const seamByCode = new Map();
  const seamsByPort = new Map();
  for (const [seamProduct, seamList] of Object.entries(seamsByProduct || {})) {
    for (const sf of Array.isArray(seamList) ? seamList : []) {
      const sc = sf.code || sf.factCode;
      if (!sc) continue;
      const entry = {
        product: seamProduct,
        code: sc,
        summary: String(sf.summary ?? sf.claim ?? ''),
      };
      seamByCode.set(sc, entry);
      if (sf.port?.kind && sf.port?.key) {
        const pk = `${sf.port.kind}:${normalizePortKey(sf.port.kind, sf.port.key)}`;
        if (!seamsByPort.has(pk)) seamsByPort.set(pk, []);
        seamsByPort.get(pk).push(entry);
      }
    }
  }

  const discoveredSeamCodes = new Map();
  const addSeamEntry = entry => {
    if (!entry?.code || discoveredSeamCodes.has(entry.code)) return;
    discoveredSeamCodes.set(entry.code, {
      product: entry.product,
      code: entry.code,
      summary: entry.summary,
    });
  };

  const fallbackPortCodes = new Set();
  const fallbackSectionCodes = new Set();

  // Direct seam references or port matches on the queried facts themselves
  for (const qCode of codeSet) {
    if (seamByCode.has(qCode)) {
      addSeamEntry(seamByCode.get(qCode));
    }
    const f = factByCode.get(qCode);
    if (!f) continue;
    if (f.sectionCode) fallbackSectionCodes.add(f.sectionCode);
    if (f.sectionKey && sectionCodeByKey.has(f.sectionKey)) {
      fallbackSectionCodes.add(sectionCodeByKey.get(f.sectionKey));
    }
    for (const explicitSeam of f.seams || []) {
      if (explicitSeam?.code) {
        addSeamEntry({
          product: explicitSeam.product || seamByCode.get(explicitSeam.code)?.product || 'unknown',
          code: explicitSeam.code,
          summary: String(explicitSeam.summary ?? seamByCode.get(explicitSeam.code)?.summary ?? ''),
        });
      }
    }
    for (const cf of f.crossFacts || []) {
      if (seamByCode.has(cf)) addSeamEntry(seamByCode.get(cf));
    }
    if (f.port?.kind && f.port?.key) {
      const pk = `${f.port.kind}:${normalizePortKey(f.port.kind, f.port.key)}`;
      for (const hit of seamsByPort.get(pk) || []) addSeamEntry(hit);
      for (const neighbor of factsByPort.get(pk) || []) fallbackPortCodes.add(neighbor);
    }
  }

  const collectPages = predicate => {
    const outPages = [];
    for (const pg of docsmap?.pages || []) {
      const pagePath = pg.source || pg.page || '';
      const matchedClaims = [];
      const pageCrossCodes = new Set();

      for (const pc of pg.pieces || []) {
        const boundFacts = Array.isArray(pc.codes)
          ? pc.codes
          : [
              ...(Array.isArray(pc.facts) ? pc.facts : []),
              ...(Array.isArray(pc.crossFacts) ? pc.crossFacts : []),
            ];
        const uniqueCodes = [...new Set(boundFacts)];
        if (!predicate(pc, uniqueCodes)) continue;

        const claimId = pc.claimId || pc.claimCodes?.[0] || pc.id || '';
        const line =
          typeof pc.line === 'number'
            ? pc.line
            : Array.isArray(pc.lines) && typeof pc.lines[0] === 'number'
              ? pc.lines[0]
              : typeof pc.startLine === 'number'
                ? pc.startLine
                : 1;

        matchedClaims.push({
          claimId,
          line,
          state: pc.state || 'unbound',
          text: String(pc.text ?? pc.plainText ?? ''),
          codes: uniqueCodes,
        });

        for (const cf of pc.crossFacts || []) pageCrossCodes.add(cf);
        for (const bc of uniqueCodes) {
          if (seamByCode.has(bc)) pageCrossCodes.add(bc);
        }
      }

      if (matchedClaims.length > 0) {
        outPages.push({ page: pagePath, claims: matchedClaims });
        for (const pc of pg.pieces || []) {
          for (const cf of pc.crossFacts || []) pageCrossCodes.add(cf);
        }
        for (const sc of pageCrossCodes) {
          if (seamByCode.has(sc)) addSeamEntry(seamByCode.get(sc));
        }
      }
    }
    return outPages;
  };

  // Pass 1: surgical direct code-bound claims
  let pages = collectPages((_pc, uniqueCodes) => uniqueCodes.some(c => codeSet.has(c)));

  // Pass 2: if zero direct bindings exist, walk 1-hop port neighbors and shared capability section
  if (pages.length === 0 && (fallbackPortCodes.size > 0 || fallbackSectionCodes.size > 0)) {
    pages = collectPages(
      (pc, uniqueCodes) =>
        pc.state !== 'structural' &&
        pc.state !== 'unverified' &&
        (uniqueCodes.some(c => fallbackPortCodes.has(c)) ||
          (Array.isArray(pc.sections) && pc.sections.some(s => fallbackSectionCodes.has(s))))
    );
  }

  return {
    pages,
    seams: [...discoveredSeamCodes.values()],
  };
}

export function queryFact(ia, codeOrId) {
  const facts = ia?.facts || [];
  return facts.find(f => f.code === codeOrId || f.id === codeOrId) || null;
}

export function queryBySymbol(ia, symbolQuery) {
  const q = String(symbolQuery || '').toLowerCase();
  const facts = (ia?.facts || []).filter(f => String(f.def || '').toLowerCase().includes(q));
  const anchors = Object.entries(ia?.anchors || {})
    .filter(([id]) => id.toLowerCase().includes(q))
    .map(([id, a]) => ({ id, ...a }));
  return { query: symbolQuery, anchors, facts };
}

export function queryByPage(coverage, pageQuery) {
  const q = String(pageQuery || '').toLowerCase();
  const claims = (coverage?.claims || []).filter(c =>
    String(c.pagePath || c.page || '').toLowerCase().includes(q)
  );
  return { query: pageQuery, count: claims.length, claims };
}

export function queryAuditTrail(register, code) {
  return auditTrailForCode(register, code);
}
