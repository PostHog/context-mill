// Product-agnostic Dewey Decimal + Surface-Coded Permanent Register (v3).
//
// Guarantees:
//   1. Append-only permanent codes (`<PROD>-<SURF>-<KIND>-<ID>`, `<PROD>-<CH>.<SEC>`, `UC-<N>`).
//      Retired codes are NEVER recycled.
//   2. Backward-compatible wider padding (`P:3, PR:3, D:3, F:6, C:6`) while preserving
//      already-minted v2 codes verbatim.
//   3. O(N) reverse Map indexing (no O(N^2) linear scans).
//   4. 2-stage quote-signature relocation across file splits and symbol renames.
//   5. Explicit `retiredLeaves` tombstones + forward `to` pointers for full code-pin audit trails.
import { normalizeQuoteForIdentity } from './fact.mjs';
import { shortSha256 } from './pin.mjs';

export const LEAF_KINDS = new Set(['P', 'F', 'PR', 'D', 'C']);
export const ALLOW_ALL_SURFACE = new Set(['D', 'C']);
export const PAD_WIDTH_V3 = Object.freeze({ P: 3, PR: 3, D: 3, F: 6, C: 6 });

export function padLeafNum(kind, n, padWidthOverride = null) {
  const width = padWidthOverride?.[kind] || PAD_WIDTH_V3[kind] || 6;
  const s = String(n);
  return s.length >= width ? s : s.padStart(width, '0');
}

export function createEmptyRegister({ productCode, surfaces }) {
  return {
    version: 3,
    tool: productCode,
    surfaces: [...surfaces],
    live: {},
    titles: {},
    slugs: {},
    leaves: {},
    leafTitles: {},
    leafQuoteSigs: {},
    retired: [],
    retiredLeaves: [],
  };
}

export function createEmptyUcRegister() {
  return { tool: 'UC', live: {}, titles: {}, retired: [] };
}

/**
 * Mint or update Dewey structural codes (`<PROD>-<CH>.<SEC>`), leaf codes (`<PROD>-<SURF>-<KIND>-<NUM>`),
 * and cross-surface use-case codes (`UC-<N>`).
 */
export function assignDeweyCodesV3({
  productCode,
  surfaces,
  outline = [],
  useCases = [],
  leaves = [],
  register = null,
  ucRegister = null,
  changes = [],
  leafChanges = [],
  autoRetireMissingLeaves = true,
  today = new Date().toISOString().slice(0, 10),
}) {
  if (!productCode) throw new Error('productCode is required (e.g. "SV", "MCPA")');
  if (!Array.isArray(surfaces) || !surfaces.length) throw new Error('surfaces list is required');

  const surfSet = new Set(surfaces);
  const next = register ? structuredClone(register) : createEmptyRegister({ productCode, surfaces });
  const nextUC = ucRegister ? structuredClone(ucRegister) : createEmptyUcRegister();

  next.version = 3;
  next.surfaces = [...new Set([...(next.surfaces || []), ...surfaces])];
  next.live ??= {};
  next.titles ??= {};
  next.slugs ??= {};
  next.leaves ??= {};
  next.leafTitles ??= {};
  next.leafQuoteSigs ??= {};
  next.retired ??= [];
  next.retiredLeaves ??= [];

  const chSecRe = new RegExp(`^${productCode}-(0|[1-9][0-9]*)(?:\\.([1-9][0-9]*))?$`);
  const leafRe = new RegExp(`^${productCode}-(${[...next.surfaces, 'ALL'].join('|')})-(P|F|PR|D|C)-([0-9]+)$`);
  const ucRe = /^UC-([1-9][0-9]*)$/;

  const issuedStruct = new Set([
    ...Object.keys(next.live),
    ...next.retired.filter(r => chSecRe.test(r.code)).map(r => r.code),
  ]);
  const issuedLeaves = new Set([
    ...Object.keys(next.leaves),
    ...next.retiredLeaves.map(r => r.code),
  ]);
  const issuedUC = new Set([
    ...Object.keys(nextUC.live),
    ...nextUC.retired.map(r => r.code),
  ]);

  const parseChSec = code => {
    const m = code.match(chSecRe);
    if (!m) throw new Error(`Invalid chapter/section code: ${code}`);
    return { ch: Number(m[1]), sec: m[2] === undefined ? null : Number(m[2]) };
  };

  const structCodeByKey = new Map(Object.entries(next.live).map(([c, k]) => [k, c]));
  const leafCodeByKey = new Map(Object.entries(next.leaves).map(([c, k]) => [k, c]));
  const leafCodesByQuoteSig = new Map();
  for (const [code, sig] of Object.entries(next.leafQuoteSigs)) {
    if (!next.leaves[code]) continue;
    if (!leafCodesByQuoteSig.has(sig)) leafCodesByQuoteSig.set(sig, []);
    leafCodesByQuoteSig.get(sig).push(code);
  }

  const allocChapter = key => {
    if (key === 'ch-prerequisites') {
      const code = `${productCode}-0`;
      issuedStruct.add(code);
      return code;
    }
    let hi = 0;
    for (const c of issuedStruct) hi = Math.max(hi, parseChSec(c).ch);
    const code = `${productCode}-${hi + 1}`;
    issuedStruct.add(code);
    return code;
  };

  const allocSection = chCode => {
    let hi = 0;
    for (const c of issuedStruct) {
      if (!c.startsWith(`${chCode}.`)) continue;
      const p = parseChSec(c);
      if (p.sec !== null) hi = Math.max(hi, p.sec);
    }
    const code = `${chCode}.${hi + 1}`;
    issuedStruct.add(code);
    return code;
  };

  const allocLeaf = (surface, kind) => {
    const prefix = `${productCode}-${surface}-${kind}-`;
    let hi = 0;
    for (const c of issuedLeaves) {
      if (!c.startsWith(prefix)) continue;
      const num = Number(c.slice(prefix.length));
      if (Number.isFinite(num)) hi = Math.max(hi, num);
    }
    const code = `${prefix}${padLeafNum(kind, hi + 1)}`;
    issuedLeaves.add(code);
    return code;
  };

  const allocUC = () => {
    let hi = 0;
    for (const c of issuedUC) {
      const m = c.match(ucRe);
      if (m) hi = Math.max(hi, Number(m[1]));
    }
    const code = `UC-${hi + 1}`;
    issuedUC.add(code);
    return code;
  };

  const minted = [];
  const relocated = [];
  const retiredNow = [];

  // 1. Explicit structural retirements / renames / splits / merges
  for (const ch of changes) {
    for (const oldCode of ch.retire || []) {
      const oldKey = next.live[oldCode];
      if (!oldKey) continue;
      delete next.live[oldCode];
      structCodeByKey.delete(oldKey);
      next.retired.push({
        code: oldCode,
        key: oldKey,
        title: next.titles[oldCode] || oldKey,
        op: ch.op || 'retire',
        to: ch.to || [],
        date: today,
        reason: ch.reason || '',
        commit: ch.commit || null,
      });
    }
  }

  // 2. Chapters and sections
  const assignedOutline = [];
  for (const chapter of outline) {
    let chCode = structCodeByKey.get(chapter.key);
    if (!chCode) {
      chCode = allocChapter(chapter.key);
      next.live[chCode] = chapter.key;
      structCodeByKey.set(chapter.key, chCode);
      minted.push(chCode);
    }
    if (chapter.title) next.titles[chCode] = chapter.title;
    if (chapter.slug) next.slugs[chCode] = chapter.slug;

    const assignedSections = [];
    for (const sec of chapter.sections || []) {
      let secCode = structCodeByKey.get(sec.key);
      if (!secCode) {
        secCode = allocSection(chCode);
        next.live[secCode] = sec.key;
        structCodeByKey.set(sec.key, secCode);
        minted.push(secCode);
      }
      if (sec.title) next.titles[secCode] = sec.title;
      if (sec.slug) next.slugs[secCode] = sec.slug;
      assignedSections.push({ ...sec, code: secCode });
    }
    assignedOutline.push({ ...chapter, code: chCode, sections: assignedSections });
  }

  // 3. Explicit leaf retirements / forward pointers
  for (const lc of leafChanges) {
    for (const oldCode of lc.retire || []) {
      const oldKey = next.leaves[oldCode];
      if (!oldKey) continue;
      delete next.leaves[oldCode];
      leafCodeByKey.delete(oldKey);
      const entry = {
        code: oldCode,
        key: oldKey,
        title: next.leafTitles[oldCode] || oldKey,
        op: lc.op || 'retire',
        to: lc.to || [],
        date: today,
        reason: lc.reason || '',
        pin: lc.pin || null,
      };
      next.retiredLeaves.push(entry);
      retiredNow.push(entry);
    }
  }

  // 4. Leaf allocation with exact-key match -> legacyKey match -> quote-signature relocation -> fresh mint
  const seenLeafCodes = new Set();
  const assignedLeaves = [];
  for (const leaf of leaves) {
    if (!LEAF_KINDS.has(leaf.kind)) throw new Error(`Invalid leaf kind: ${leaf.kind}`);
    const surf = String(leaf.surface || '').toUpperCase();
    const validSurf = surfSet.has(surf) || (surf === 'ALL' && ALLOW_ALL_SURFACE.has(leaf.kind));
    if (!validSurf) throw new Error(`Invalid surface "${surf}" for leaf kind "${leaf.kind}"`);

    const quoteSig = leaf.quote
      ? `${surf}:${leaf.kind}:${shortSha256(normalizeQuoteForIdentity(leaf.quote))}`
      : null;

    let code = leafCodeByKey.get(leaf.key);
    if (!code && Array.isArray(leaf.legacyKeys)) {
      for (const lk of leaf.legacyKeys) {
        const hit = leafCodeByKey.get(lk);
        if (hit && !seenLeafCodes.has(hit)) {
          code = hit;
          leafCodeByKey.delete(lk);
          next.leaves[code] = leaf.key;
          leafCodeByKey.set(leaf.key, code);
          relocated.push({ code, fromKey: lk, toKey: leaf.key, via: 'legacyKey' });
          break;
        }
      }
    }
    if (!code && quoteSig && leafCodesByQuoteSig.has(quoteSig)) {
      const cand = leafCodesByQuoteSig.get(quoteSig).find(c => !seenLeafCodes.has(c) && leafRe.test(c));
      if (cand) {
        const prevKey = next.leaves[cand];
        code = cand;
        leafCodeByKey.delete(prevKey);
        next.leaves[code] = leaf.key;
        leafCodeByKey.set(leaf.key, code);
        relocated.push({ code, fromKey: prevKey, toKey: leaf.key, via: 'quoteSig' });
      }
    }
    if (!code) {
      code = allocLeaf(surf, leaf.kind);
      next.leaves[code] = leaf.key;
      leafCodeByKey.set(leaf.key, code);
      minted.push(code);
    }

    seenLeafCodes.add(code);
    if (leaf.title) next.leafTitles[code] = leaf.title;
    if (quoteSig) next.leafQuoteSigs[code] = quoteSig;
    assignedLeaves.push({ ...leaf, code });
  }

  // 5. Auto-retire missing leaves into `retiredLeaves` tombstones (never silently dropped)
  if (autoRetireMissingLeaves && register !== null) {
    for (const [code, key] of Object.entries({ ...next.leaves })) {
      if (!seenLeafCodes.has(code)) {
        delete next.leaves[code];
        const entry = {
          code,
          key,
          title: next.leafTitles[code] || key,
          op: 'delete',
          to: [],
          date: today,
          reason: 'Absent from current extraction pass',
          pin: null,
        };
        next.retiredLeaves.push(entry);
        retiredNow.push(entry);
      }
    }
  }

  // 6. Use cases (`UC-*`)
  const ucCodeByKey = new Map(Object.entries(nextUC.live).map(([c, k]) => [k, c]));
  const assignedUseCases = [];
  for (const uc of useCases) {
    let code = ucCodeByKey.get(uc.key);
    if (!code) {
      code = allocUC();
      nextUC.live[code] = uc.key;
      ucCodeByKey.set(uc.key, code);
      minted.push(code);
    }
    if (uc.title) nextUC.titles[code] = uc.title;
    assignedUseCases.push({ ...uc, code });
  }

  return {
    register: next,
    ucRegister: nextUC,
    outline: assignedOutline,
    leaves: assignedLeaves,
    useCases: assignedUseCases,
    stats: {
      minted: minted.length,
      relocated: relocated.length,
      retired: retiredNow.length,
      liveStruct: Object.keys(next.live).length,
      liveLeaves: Object.keys(next.leaves).length,
      retiredLeavesTotal: next.retiredLeaves.length,
    },
    minted,
    relocated,
    retiredNow,
  };
}

/**
 * Follow forward pointers (`to`) and tombstones for any live or retired code.
 * Lets a later agent trace why a doc claim or feature disappeared beyond `git blame`.
 */
export function auditTrailForCode(register, code) {
  if (!register || !code) return { code, status: 'unknown', hops: [] };
  if (register.live?.[code] || register.leaves?.[code]) {
    return {
      code,
      status: 'live',
      key: register.live?.[code] || register.leaves?.[code],
      title: register.titles?.[code] || register.leafTitles?.[code] || null,
      hops: [],
    };
  }
  const allRetired = [...(register.retired || []), ...(register.retiredLeaves || [])];
  const byCode = new Map(allRetired.map(r => [r.code, r]));
  const hops = [];
  const queue = [code];
  const visited = new Set();
  const liveTargets = [];

  while (queue.length) {
    const cur = queue.shift();
    if (visited.has(cur)) continue;
    visited.add(cur);
    if (register.live?.[cur] || register.leaves?.[cur]) {
      liveTargets.push(cur);
      continue;
    }
    const rec = byCode.get(cur);
    if (!rec) continue;
    hops.push(rec);
    for (const target of rec.to || []) queue.push(target);
  }

  return {
    code,
    status: hops.length ? (liveTargets.length ? 'forwarded' : 'tombstoned') : 'unknown',
    liveTargets,
    hops,
  };
}

/**
 * Parse a leaf code `<PRODUCT>-<SURFACE>-<KIND>-<NUM>` without backtracking regexes.
 * Supports hyphenated product prefixes (e.g. `AIO-API-F-004283`, `SELF-DRIVING-API-F-00011`).
 */
export function parseLeafCode(code) {
  const parts = String(code ?? '').split('-');
  if (parts.length < 4) return null;
  const numStr = parts[parts.length - 1];
  const kind = parts[parts.length - 2];
  const surface = parts[parts.length - 3];
  const productCode = parts.slice(0, -3).join('-');
  if (!/^[0-9]+$/.test(numStr)) return null;
  if (!LEAF_KINDS.has(kind)) return null;
  if (!/^[A-Z0-9]+$/.test(surface)) return null;
  if (!/^[A-Z][A-Z0-9-]*$/.test(productCode)) return null;
  return {
    productCode,
    surface,
    kind,
    num: Number(numStr),
    width: numStr.length,
    namespace: `${productCode}-${surface}-${kind}`,
  };
}

/**
 * Compute the highest numeric ID ever issued (live U retired) for `(productCode, surface, kind)`.
 */
export function namespaceHighWater(register, productCode, surface, kind = 'F') {
  const prefix = `${productCode}-${String(surface).toUpperCase()}-${kind}-`;
  let hi = 0;
  for (const c of Object.keys(register?.leaves || {})) {
    if (!c.startsWith(prefix)) continue;
    const num = Number(c.slice(prefix.length));
    if (Number.isInteger(num) && num > hi) hi = num;
  }
  for (const r of register?.retiredLeaves || []) {
    const c = r?.code;
    if (typeof c !== 'string' || !c.startsWith(prefix)) continue;
    const num = Number(c.slice(prefix.length));
    if (Number.isInteger(num) && num > hi) hi = num;
  }
  return hi;
}

/**
 * Mint one monotonic leaf code strictly above `max(live U retired)` for its `(productCode, surface, kind)`.
 * Mutates `register` in place and returns `{ code, highWater, namespace }`.
 */
export function mintFactCode(
  register,
  { productCode, surface, kind = 'F', key, title = '', quote = null }
) {
  if (!register || typeof register !== 'object') throw new Error('register object is required');
  const prod = String(productCode || register.tool || '').trim();
  if (!prod) throw new Error('productCode is required');
  if (!LEAF_KINDS.has(kind)) throw new Error(`Invalid leaf kind: ${kind}`);
  const surf = String(surface || '').toUpperCase();
  const allowedSurfaces = new Set([...(register.surfaces || []).map(s => String(s).toUpperCase())]);
  if (allowedSurfaces.size > 0 && !allowedSurfaces.has(surf) && !(surf === 'ALL' && ALLOW_ALL_SURFACE.has(kind))) {
    throw new Error(`Invalid surface "${surf}" for register ${prod}`);
  }
  if (!key) throw new Error('key is required to mint a leaf code');

  register.leaves ??= {};
  register.leafTitles ??= {};
  register.leafQuoteSigs ??= {};
  register.retiredLeaves ??= [];

  const hi = namespaceHighWater(register, prod, surf, kind);
  const nextNum = hi + 1;
  const code = `${prod}-${surf}-${kind}-${padLeafNum(kind, nextNum, register.padWidth)}`;

  if (Object.prototype.hasOwnProperty.call(register.leaves, code)) {
    throw new Error(`Code collision while minting ${code}`);
  }
  if (register.retiredLeaves.some(r => r?.code === code)) {
    throw new Error(`Refusing to recycle retired code ${code}`);
  }

  register.leaves[code] = String(key);
  if (title) register.leafTitles[code] = String(title);
  if (quote) {
    register.leafQuoteSigs[code] = `${surf}:${kind}:${shortSha256(normalizeQuoteForIdentity(quote))}`;
  }

  return {
    code,
    highWater: nextNum,
    namespace: `${prod}-${surf}-${kind}`,
  };
}

/**
 * Retire one live leaf code into `retiredLeaves` with a permanent tombstone.
 * Mutates `register` in place and returns `{ retiredCode, replacedBy, tombstone }`.
 */
export function retireFactCode(
  register,
  { code, replacedBy = null, reason = '', commit = null, date = new Date().toISOString().slice(0, 10) }
) {
  if (!register || typeof register !== 'object') throw new Error('register object is required');
  const target = String(code || '').trim();
  if (!target) throw new Error('code is required');
  const reasonStr = String(reason || '').trim();
  if (!reasonStr) throw new Error('non-empty reason is required to retire a code');

  register.leaves ??= {};
  register.leafTitles ??= {};
  register.retiredLeaves ??= [];

  if (register.retiredLeaves.some(r => r?.code === target)) {
    throw new Error(`Code ${target} is already retired`);
  }
  if (!Object.prototype.hasOwnProperty.call(register.leaves, target)) {
    throw new Error(`Code ${target} is not live in register.leaves`);
  }

  const replacement = replacedBy ? String(replacedBy).trim() : null;
  if (replacement) {
    if (replacement === target) {
      throw new Error(`replacedBy cannot equal retired code ${target}`);
    }
    if (!Object.prototype.hasOwnProperty.call(register.leaves, replacement)) {
      throw new Error(`replacedBy code ${replacement} is not live in register.leaves`);
    }
  }

  const parsed = parseLeafCode(target);
  const oldKey = register.leaves[target];
  const oldTitle = register.leafTitles[target] || oldKey;
  delete register.leaves[target];

  const tombstone = {
    code: target,
    key: oldKey,
    title: oldTitle,
    surface: parsed?.surface || null,
    kind: parsed?.kind || null,
    op: replacement ? 'replace' : 'retire',
    to: replacement ? [replacement] : [],
    replacedBy: replacement,
    date,
    retiredAt: date,
    reason: reasonStr,
    commit: commit ? String(commit) : null,
  };
  register.retiredLeaves.push(tombstone);

  return {
    retiredCode: target,
    replacedBy: replacement,
    tombstone,
  };
}

/**
 * Verify monotonic `codes.yml` invariants between a `base` register and a `head` register.
 * Checks:
 *   1. No retired structural or leaf tombstones removed or modified in `retiredAt`/`surface`/`kind`.
 *   2. Zero overlap between live codes and retired tombstones.
 *   3. Every dropped live code appears in `retired` / `retiredLeaves` with a non-empty reason
 *      and valid optional `replacedBy` in `head.leaves`.
 *   4. Every newly minted leaf code sits strictly above `max(base.leaves U base.retiredLeaves)`
 *      for its `(productCode, surface, kind)` namespace.
 */
export function verifyCodesMonotonicity(baseRegister, headRegister, { productCode = null } = {}) {
  const errors = [];
  const prod = productCode || headRegister?.tool || baseRegister?.tool || '';

  const baseLive = baseRegister?.live || {};
  const headLive = headRegister?.live || {};
  const baseLeaves = baseRegister?.leaves || {};
  const headLeaves = headRegister?.leaves || {};
  const baseRetired = Array.isArray(baseRegister?.retired) ? baseRegister.retired : [];
  const headRetired = Array.isArray(headRegister?.retired) ? headRegister.retired : [];
  const baseRetiredLeaves = Array.isArray(baseRegister?.retiredLeaves) ? baseRegister.retiredLeaves : [];
  const headRetiredLeaves = Array.isArray(headRegister?.retiredLeaves) ? headRegister.retiredLeaves : [];

  const headRetiredByCode = new Map(headRetired.map(r => [r?.code, r]));
  const headRetiredLeavesByCode = new Map(headRetiredLeaves.map(r => [r?.code, r]));
  const baseRetiredLeavesByCode = new Map(baseRetiredLeaves.map(r => [r?.code, r]));

  // 1. Existing tombstones are permanent (never removed, resurrected, or mutated)
  for (const r of baseRetired) {
    const h = headRetiredByCode.get(r?.code);
    if (!h) {
      errors.push({ code: 'code_resurrected', target: r?.code, message: `Retired structural code ${r?.code} was removed from retired[]` });
    }
  }
  for (const r of baseRetiredLeaves) {
    const h = headRetiredLeavesByCode.get(r?.code);
    if (!h) {
      errors.push({ code: 'code_resurrected', target: r?.code, message: `Retired leaf code ${r?.code} was removed from retiredLeaves[]` });
      continue;
    }
    if ((r.retiredAt || r.date) !== (h.retiredAt || h.date) || r.surface !== h.surface || r.kind !== h.kind) {
      errors.push({
        code: 'code_resurrected',
        target: r?.code,
        message: `Retired leaf tombstone ${r?.code} mutated immutable metadata (retiredAt/surface/kind)`,
      });
    }
  }

  // 2. No overlap between live and retired
  for (const c of Object.keys(headLive)) {
    if (headRetiredByCode.has(c)) {
      errors.push({ code: 'code_resurrected', target: c, message: `Structural code ${c} is both live and retired` });
    }
  }
  for (const c of Object.keys(headLeaves)) {
    if (headRetiredLeavesByCode.has(c) || baseRetiredLeavesByCode.has(c)) {
      errors.push({ code: 'code_resurrected', target: c, message: `Leaf code ${c} is resurrected in live leaves` });
    }
  }

  // 3. Every dropped live code must have a tombstone with non-empty reason
  for (const c of Object.keys(baseLive)) {
    if (!Object.prototype.hasOwnProperty.call(headLive, c)) {
      const tomb = headRetiredByCode.get(c);
      if (!tomb) {
        errors.push({ code: 'silent_code_drop', target: c, message: `Live structural code ${c} was dropped without a tombstone` });
      } else if (!String(tomb.reason || '').trim()) {
        errors.push({ code: 'silent_code_drop', target: c, message: `Retired structural code ${c} is missing a non-empty reason` });
      }
    }
  }
  for (const c of Object.keys(baseLeaves)) {
    if (!Object.prototype.hasOwnProperty.call(headLeaves, c)) {
      const tomb = headRetiredLeavesByCode.get(c);
      if (!tomb) {
        errors.push({ code: 'silent_code_drop', target: c, message: `Live leaf code ${c} was dropped without a tombstone in retiredLeaves` });
      } else {
        if (!String(tomb.reason || '').trim()) {
          errors.push({ code: 'silent_code_drop', target: c, message: `Retired leaf code ${c} is missing a non-empty reason` });
        }
        if (tomb.replacedBy && !Object.prototype.hasOwnProperty.call(headLeaves, tomb.replacedBy)) {
          errors.push({
            code: 'dangling_fact_reference',
            target: c,
            message: `Retired leaf code ${c} points replacedBy=${tomb.replacedBy} which is not live`,
          });
        }
      }
    }
  }

  // 4. Newly minted leaf codes must sit strictly above base high-water mark per namespace
  const baseHighWater = new Map();
  const bumpHighWater = codeStr => {
    const parsed = parseLeafCode(codeStr);
    if (!parsed) return;
    const prev = baseHighWater.get(parsed.namespace) || 0;
    if (parsed.num > prev) baseHighWater.set(parsed.namespace, parsed.num);
  };
  for (const c of Object.keys(baseLeaves)) bumpHighWater(c);
  for (const r of baseRetiredLeaves) bumpHighWater(r?.code);

  const minted = [];
  for (const c of Object.keys(headLeaves)) {
    if (Object.prototype.hasOwnProperty.call(baseLeaves, c)) continue;
    minted.push(c);
    const parsed = parseLeafCode(c);
    if (!parsed) {
      errors.push({ code: 'non_monotonic_code_mint', target: c, message: `Newly minted leaf code ${c} has invalid format` });
      continue;
    }
    if (prod && parsed.productCode !== prod) {
      errors.push({
        code: 'non_monotonic_code_mint',
        target: c,
        message: `Newly minted leaf code ${c} has prefix "${parsed.productCode}", expected "${prod}"`,
      });
      continue;
    }
    const hw = baseHighWater.get(parsed.namespace) || 0;
    if (parsed.num <= hw) {
      errors.push({
        code: 'non_monotonic_code_mint',
        target: c,
        message: `Newly minted leaf code ${c} (${parsed.num}) is not strictly above base high-water mark ${hw} for ${parsed.namespace}`,
      });
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    stats: {
      baseLiveCount: Object.keys(baseLive).length,
      headLiveCount: Object.keys(headLive).length,
      baseLeavesCount: Object.keys(baseLeaves).length,
      headLeavesCount: Object.keys(headLeaves).length,
      mintedCount: minted.length,
      retiredLeavesCount: headRetiredLeaves.length,
    },
  };
}
