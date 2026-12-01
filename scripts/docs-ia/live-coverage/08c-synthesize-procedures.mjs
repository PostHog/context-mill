#!/usr/bin/env node
// Synthesize verified 1-surface `PR-*` procedures + `P-*` prereq codes + section/chapter `prereqs`
// across auto-built product outlines (`out/live-coverage-<slug>/docmap-root/`), matching Surveys' exact schema.
//
// Zero code re-crawling: reads already-cached `outline/<slug>/{tool.yml,*.yml}`,
// `data/<slug>.reach.json`, and `data/<slug>.codes.yml`.
// Caches per-section LLM output in `out/live-coverage-<slug>/cache-procedures/` so re-runs are instant.
// NEVER touches `surveys` (2,473 live `SV-*` codes stay 100% untouched).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

import { pool, runAgy as rawRunAgy, writeSchemas } from './lib/agy.mjs';
import { CONTEXT_MILL_ROOT, resolveOutDir } from './lib/repos.mjs';

const ROOT = CONTEXT_MILL_ROOT;
const OUT_PARENT = resolveOutDir();
export const PROCEDURES_CACHE_VERSION = 'extshape-22945-v3';

export function buildProcedureCacheSig({ toolCode, secKey, earlierKeys, refs, salt = PROCEDURES_CACHE_VERSION }) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        v: salt,
        toolCode,
        secKey,
        earlier: earlierKeys,
        refs: (refs || []).map(r => `${r.code}:${r.surface}:${r.symbol || ''}:${String(r.claim || '').slice(0, 80)}`),
      })
    )
    .digest('hex')
    .slice(0, 12);
}

export const AUTO_BUILT_PRODUCTS = [
  'ai-observability',
  'business-knowledge',
  'endpoints',
  'logs',
  'mcp-analytics',
  'replay-vision',
  'support',
  'tracing',
  'workflows',
];

export const SURFACE_ORDER = [
  'UI',
  'API',
  'MCP',
  'WEB',
  'TS',
  'PY',
  'GO',
  'RB',
  'RS',
  'PHP',
  'CS',
  'RN',
  'IOS',
  'AND',
  'FLT',
  'JAVA',
  'EX',
];

export const CANON_SURFACE = {
  UI: 'ui',
  API: 'api',
  MCP: 'mcp',
  WEB: 'sdk:web',
  TS: 'sdk:typescript',
  PY: 'sdk:python',
  GO: 'sdk:go',
  RB: 'sdk:ruby',
  RS: 'sdk:rust',
  PHP: 'sdk:php',
  CS: 'sdk:dotnet',
  IOS: 'sdk:ios',
  AND: 'sdk:android',
  FLT: 'sdk:flutter',
  RN: 'sdk:react-native',
  JAVA: 'sdk:java',
  EX: 'sdk:elixir',
};

export const SURFACE_DISPLAY = {
  UI: 'PostHog web app',
  API: 'REST API',
  MCP: 'PostHog MCP',
  WEB: 'JavaScript Web SDK',
  TS: 'TypeScript / Node SDK',
  PY: 'Python SDK',
  GO: 'Go SDK',
  RB: 'Ruby SDK',
  RS: 'Rust SDK',
  PHP: 'PHP SDK',
  CS: '.NET SDK',
  IOS: 'iOS SDK',
  AND: 'Android SDK',
  FLT: 'Flutter SDK',
  RN: 'React Native SDK',
  JAVA: 'Java SDK',
  EX: 'Elixir SDK',
};

const HIGH_SIGNAL_CLAIM_TYPES = new Set([
  'control',
  'port',
  'schema',
  'guard',
  'limit',
  'default',
  'input',
  'error',
  'branch',
]);

const PROCEDURES_SCHEMA = {
  type: 'object',
  required: ['prereqs', 'procedures'],
  properties: {
    prereqs: {
      type: 'array',
      items: { type: 'string' },
    },
    procedures: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'surface_code', 'goal', 'entry', 'steps'],
        properties: {
          id: { type: 'string' },
          surface_code: { type: 'string' },
          goal: { type: 'string' },
          entry: { type: 'string' },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              required: ['text', 'facts'],
              properties: {
                text: { type: 'string' },
                facts: { type: 'array', items: { type: 'string' } },
              },
            },
          },
        },
      },
    },
  },
};

async function runAgy(opts, maxRetries = 4) {
  let lastErr;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await rawRunAgy(opts);
    } catch (err) {
      lastErr = err;
      const msg = String(err?.message || err);
      if (attempt < maxRetries && /500|502|503|504|429|ECONNRESET|ETIMEDOUT|fetch|Eligibility|timeout|timed out|overloaded|unavailable/i.test(msg)) {
        const waitMs = 2500 * attempt;
        console.warn(`  [retry ${attempt}/${maxRetries}] transient agy error: ${msg.slice(0, 140)} (waiting ${waitMs}ms)`);
        await new Promise(r => setTimeout(r, waitMs));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function slugify(s, maxLen = 64) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen) || 'procedure';
}

function surfaceRank(surf) {
  const idx = SURFACE_ORDER.indexOf(surf);
  return idx >= 0 ? idx : 999;
}

function sortSurfaces(surfs) {
  return [...new Set(surfs)].sort((a, b) => surfaceRank(a) - surfaceRank(b) || a.localeCompare(b));
}

function padTwo(n) {
  return String(n).padStart(2, '0');
}

function prioritizeRefsForPrompt(refs, docsCoveredByCode, maxCount = 42) {
  if (refs.length <= maxCount) return refs;
  const scored = refs.map((r, idx) => {
    let score = 0;
    if (docsCoveredByCode.get(r.code)) score += 4;
    if (HIGH_SIGNAL_CLAIM_TYPES.has(r.claim_type)) score += 2;
    if (/viewset|scene|tool|endpoint|api|client|config|init|create|query|capture|send|alert|webhook/i.test(`${r.path} ${r.symbol}`)) {
      score += 1;
    }
    return { r, idx, score };
  });
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  // Keep original order among selected refs for determinism
  const chosen = scored.slice(0, maxCount).sort((a, b) => a.idx - b.idx).map(x => x.r);
  return chosen;
}

function formatFactLine(r) {
  const loc = `${r.path || ''}${r.symbol ? `#${r.symbol}` : ''}`;
  const claim = String(r.claim || '').replace(/\s+/g, ' ').trim().slice(0, 220);
  const ctype = r.claim_type || 'fact';
  return `- [${r.code}] (${ctype}) ${loc}: ${claim}`;
}

function buildSectionPrompt({
  toolName,
  toolCode,
  docsPath,
  chapter,
  sec,
  secCode,
  earlierSections,
  refsBySurface,
  requiredSurfaces,
  docsCoveredByCode,
  repairNote = null,
}) {
  const surfaceKeys = sortSurfaces([...refsBySurface.keys()]);
  const requiredSet = new Set(requiredSurfaces);

  const surfaceBlocks = [];
  for (const surf of surfaceKeys) {
    const allSurfRefs = refsBySurface.get(surf) || [];
    const shownRefs = prioritizeRefsForPrompt(allSurfRefs, docsCoveredByCode, 42);
    const reqTag = requiredSet.has(surf) ? 'REQUIRED (must emit >= 1 procedure)' : 'OPTIONAL (emit 1 procedure if actionable)';
    const extraNote = shownRefs.length < allSurfRefs.length ? ` (showing top ${shownRefs.length} of ${allSurfRefs.length})` : '';
    surfaceBlocks.push([
      `### Surface ${surf} — ${SURFACE_DISPLAY[surf] || surf} [${reqTag}]${extraNote}`,
      ...shownRefs.map(formatFactLine),
    ].join('\n'));
  }

  const earlierMenu = earlierSections.length
    ? earlierSections.map(e => `- ${e.key} (${e.code}): ${e.title} [${e.surfaces.join(', ')}]`).join('\n')
    : '(none — this is the first section in the outline; use prereqs: [])';

  const lines = [
    `Synthesize verified 1-surface procedures (\`PR-*\`) and section prerequisites for ONE capability section of PostHog ${toolName} (\`${toolCode}\`, docs: \`${docsPath}\`).`,
    `Return ONLY raw JSON matching the JSON schema. Do NOT call any tools. Do NOT wrap in prose.`,
    ``,
    `## Target Section`,
    `- Chapter: ${chapter.key} — ${chapter.title}`,
    `- Section: ${sec.key} (${secCode}) — ${sec.title} [kind=${sec.kind || 'behavior'}]`,
    `- Summary: ${sec.summary || sec.title}`,
    ``,
    `## Strict Schema & Citation Rules`,
    `1. Every procedure MUST be strictly 1-surface (\`surface_code\` in: ${surfaceKeys.join(', ')}). NEVER mix fact codes from two different surfaces inside one procedure.`,
    `2. You MUST emit at least 1 procedure for EVERY REQUIRED surface (${requiredSurfaces.join(', ')}). If a single surface has >= 24 facts spanning two distinct user workflows (e.g. create/configure vs inspect/manage), emit 2 focused procedures on that surface.`,
    `3. For each procedure:`,
    `   - \`id\`: stable kebab-case slug prefixed with the lowercase surface (e.g. \`ui-configure-alert\`, \`api-create-alert\`, \`mcp-query-logs\`, \`ts-capture-logs\`).`,
    `   - \`surface_code\`: exact uppercase surface code (${surfaceKeys.join(', ')}).`,
    `   - \`goal\`: concise 1-sentence actionable goal describing what the user accomplishes on that surface.`,
    `   - \`entry\`: concrete entry point grounded in the facts (UI route/page/modal, HTTP method + endpoint path, MCP tool name, or SDK class/method/config).`,
    `   - \`steps\`: ordered array of 2 to 5 concrete inline instructions (1 to 2 steps if the surface only has 1 to 2 facts). Every step \`text\` must give real actionable instructions (exact controls, fields, endpoints, flags, limits, or defaults from the facts). Every step \`facts\` MUST cite ONLY the 1 to 6 specific verbatim fact codes from THAT surface's block below that directly back that step. NEVER cite 0 facts, NEVER exceed 6 facts on one step, and NEVER invent or modify any fact code.`,
    `4. \`prereqs\`: array of 0 to 3 exact section keys from the "Earlier sections" list below that a user MUST complete before using this section (such as enabling the product, installing/configuring an SDK, setting up auth/API keys/scopes, or creating the parent resource). Return \`[]\` if none apply. NEVER invent keys or cite the current section.`,
    `5. Surface-layer & executable grounding: keep every step grounded in external-facing user/caller contracts and executable runtime outcomes on \`surface_code\` (UI controls/tabs/routes, HTTP routes/fields/status codes, HogQL exposed tables/columns registered in \`posthog/hogql/database/database.py\`, canonical \`-prepare\`/\`-execute\` MCP tool names/schemas, or public SDK methods/options). Executable control flow (\`throw\`, \`return\`, HTTP status checks, runtime guard checks) ALWAYS overrides stale comments or error copy. NEVER project backend API models onto \`UI\` steps, NEVER cite raw ClickHouse DDL as user-queryable SQL, and NEVER invent rationales not backed by the cited facts.`,
    ``,
    `## Earlier sections in ${toolName} (valid prereqs only)`,
    earlierMenu,
    ``,
    `## Verified Facts by Surface (copy [CODE] verbatim!)`,
    ...surfaceBlocks,
  ];

  if (repairNote) {
    lines.push('', '## Repair Note (previous attempt missed required surfaces or cited invalid codes)', repairNote);
  }

  return lines.join('\n');
}

function buildDeterministicFallbackProcedure(sec, surf, surfRefs) {
  const chosen = surfRefs.slice(0, 12);
  const steps = [];
  for (let i = 0; i < chosen.length; i += 4) {
    const chunk = chosen.slice(i, i + 4);
    const firstClaim = String(chunk[0].claim || '').replace(/\s+/g, ' ').trim();
    const extraClaims = chunk.slice(1).map(r => String(r.claim || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
    const text = extraClaims.length
      ? `${firstClaim} ${extraClaims[0]}`.slice(0, 420)
      : firstClaim.slice(0, 420);
    steps.push({
      text: text || `Use ${sec.title} on ${SURFACE_DISPLAY[surf] || surf}.`,
      facts: chunk.map(r => r.code),
    });
  }
  const first = chosen[0];
  const entry = first ? `${first.path || ''}${first.symbol ? `#${first.symbol}` : ''}` : sec.key;
  const facts = [...new Set(steps.flatMap(st => st.facts))];
  return {
    id: slugify(`${surf.toLowerCase()}-${sec.key.replace(/^sec-/, '')}`),
    surface: CANON_SURFACE[surf],
    surface_code: surf,
    goal: `${sec.title} using ${SURFACE_DISPLAY[surf] || surf}.`,
    entry,
    steps,
    facts,
  };
}

function sanitizeSectionSynthesis({ raw, sec, refsBySurface, earlierKeySet, secOrderIdx }) {
  const rawPrereqs = Array.isArray(raw?.prereqs) ? raw.prereqs : [];
  const prereqs = [...new Set(
    rawPrereqs
      .map(k => String(k || '').trim())
      .filter(k => k && k !== sec.key && earlierKeySet.has(k))
  )]
    .sort((a, b) => (secOrderIdx.get(a) ?? 0) - (secOrderIdx.get(b) ?? 0))
    .slice(0, 4);

  const validCodesBySurf = new Map();
  const refByCode = new Map();
  for (const [surf, refs] of refsBySurface.entries()) {
    validCodesBySurf.set(surf, new Set(refs.map(r => r.code)));
    for (const r of refs) refByCode.set(r.code, r);
  }

  let droppedBadFactCodes = 0;
  let droppedZeroStepProcs = 0;
  const cleaned = [];
  const seenFactSigs = new Set();

  for (const p of Array.isArray(raw?.procedures) ? raw.procedures : []) {
    if (!p || typeof p !== 'object') continue;
    const surf = String(p.surface_code || '').trim().toUpperCase();
    if (!surf || !CANON_SURFACE[surf] || !validCodesBySurf.has(surf)) {
      droppedZeroStepProcs++;
      continue;
    }
    const validSet = validCodesBySurf.get(surf);
    const steps = [];
    for (const st of Array.isArray(p.steps) ? p.steps : []) {
      if (!st || typeof st !== 'object') continue;
      const text = String(st.text || '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const rawFacts = Array.isArray(st.facts) ? st.facts : [];
      const goodFacts = [];
      const seenStepF = new Set();
      for (const fc of rawFacts) {
        const code = String(fc || '').trim();
        if (!code) continue;
        if (!validSet.has(code)) {
          droppedBadFactCodes++;
          continue;
        }
        if (seenStepF.has(code)) continue;
        seenStepF.add(code);
        goodFacts.push(code);
        if (goodFacts.length >= 6) break;
      }
      if (goodFacts.length === 0) continue;
      steps.push({ text, facts: goodFacts });
    }
    if (steps.length === 0) {
      droppedZeroStepProcs++;
      continue;
    }
    const facts = [];
    const seenPF = new Set();
    for (const st of steps) {
      for (const fc of st.facts) {
        if (!seenPF.has(fc)) {
          seenPF.add(fc);
          facts.push(fc);
        }
      }
    }
    if (facts.length === 0) {
      droppedZeroStepProcs++;
      continue;
    }
    const factSig = `${surf}:${[...facts].sort().join(',')}`;
    if (seenFactSigs.has(factSig)) continue;
    seenFactSigs.add(factSig);

    const firstRef = refByCode.get(facts[0]);
    const goal = String(p.goal || '').replace(/\s+/g, ' ').trim() || `${sec.title} using ${SURFACE_DISPLAY[surf] || surf}.`;
    const entry = String(p.entry || '').replace(/\s+/g, ' ').trim()
      || (firstRef ? `${firstRef.path || ''}${firstRef.symbol ? `#${firstRef.symbol}` : ''}` : sec.key);
    const rawId = slugify(p.id || `${surf.toLowerCase()}-${sec.key.replace(/^sec-/, '')}`);
    const id = rawId.startsWith(`${surf.toLowerCase()}-`) ? rawId : slugify(`${surf.toLowerCase()}-${rawId}`);

    cleaned.push({
      id,
      surface: CANON_SURFACE[surf],
      surface_code: surf,
      goal,
      entry,
      steps,
      facts,
    });
  }

  cleaned.sort((a, b) => surfaceRank(a.surface_code) - surfaceRank(b.surface_code));
  return { prereqs, procedures: cleaned, droppedBadFactCodes, droppedZeroStepProcs };
}

function getRequiredSurfaces(refsBySurface) {
  const allSurfs = sortSurfaces([...refsBySurface.keys()]);
  const ge2 = allSurfs.filter(s => (refsBySurface.get(s)?.length || 0) >= 2);
  return ge2.length > 0 ? ge2 : allSurfs;
}

function buildCodesDocument({
  toolCode,
  chapters,
  existingCodes,
  surfacesUsed,
  allProcedures,
  prereqLeavesMeta,
}) {
  const prevLive = (existingCodes && typeof existingCodes.live === 'object' && existingCodes.live) || {};
  const prevLeaves = (existingCodes && typeof existingCodes.leaves === 'object' && existingCodes.leaves) || {};
  const prevLeafTitles = (existingCodes && typeof existingCodes.leafTitles === 'object' && existingCodes.leafTitles) || {};
  const prevTitles = (existingCodes && typeof existingCodes.titles === 'object' && existingCodes.titles) || {};
  const prevSlugs = (existingCodes && typeof existingCodes.slugs === 'object' && existingCodes.slugs) || {};
  const prevRetired = Array.isArray(existingCodes?.retired) ? existingCodes.retired : [];

  const factCodeRe = new RegExp(`^${toolCode}-([A-Z0-9]+)-F-(\\d+)$`);
  const leafCodeRe = new RegExp(`^${toolCode}-([A-Z0-9]+)-(P|PR|F|D|C)-(\\d+)$`);

  // Collect structural codes (`<CODE>-0`, `<CODE>-0.1`) and existing leaf codes from both `live` and `leaves`
  const structLive = {};
  const existingFactLeaves = {};
  const existingNonFactLeaves = {};

  for (const [code, val] of Object.entries(prevLive)) {
    if (factCodeRe.test(code)) {
      existingFactLeaves[code] = val;
    } else if (leafCodeRe.test(code)) {
      existingNonFactLeaves[code] = val;
    } else {
      structLive[code] = val;
    }
  }
  for (const [code, val] of Object.entries(prevLeaves)) {
    if (factCodeRe.test(code)) {
      existingFactLeaves[code] = val;
    } else if (leafCodeRe.test(code)) {
      existingNonFactLeaves[code] = val;
    }
  }

  // Ensure every chapter & section has a structural code in `structLive`, `titles`, `slugs`
  const structKeyToCode = new Map(Object.entries(structLive).map(([c, k]) => [k, c]));
  const titles = { ...prevTitles };
  const slugs = { ...prevSlugs };

  chapters.forEach((ch, ci) => {
    let chCode = structKeyToCode.get(ch.key);
    if (!chCode) {
      chCode = `${toolCode}-${ci}`;
      structLive[chCode] = ch.key;
      structKeyToCode.set(ch.key, chCode);
    }
    titles[chCode] = ch.title || ch.key;
    slugs[chCode] = ch.key.replace(/^ch-/, '');
    (ch.sections || []).forEach((sec, si) => {
      let secCode = structKeyToCode.get(sec.key);
      if (!secCode) {
        secCode = `${chCode}.${si + 1}`;
        structLive[secCode] = sec.key;
        structKeyToCode.set(sec.key, secCode);
      }
      titles[secCode] = sec.title || sec.key;
    });
  });

  // Track highest issued number per (surface, kind) for permanent never-reused P-* and PR-* allocation
  const issuedLeafCodes = new Set([
    ...Object.keys(existingFactLeaves),
    ...Object.keys(existingNonFactLeaves),
    ...prevRetired.map(r => (typeof r === 'string' ? r : r?.code)).filter(Boolean),
  ]);
  const existingKeyToCode = new Map(Object.entries(existingNonFactLeaves).map(([c, k]) => [k, c]));

  const allocLeaf = (surf, kind) => {
    const prefix = `${toolCode}-${surf}-${kind}-`;
    let hi = 0;
    for (const c of issuedLeafCodes) {
      if (!c.startsWith(prefix)) continue;
      const n = Number(c.slice(prefix.length));
      if (Number.isFinite(n)) hi = Math.max(hi, n);
    }
    const code = `${prefix}${padTwo(hi + 1)}`;
    issuedLeafCodes.add(code);
    return code;
  };

  const leaves = {};
  const leafTitles = {};

  // 1. Prereq codes (`<CODE>-<SURF>-P-NN`)
  const prereqCodeByKey = new Map();
  for (const pm of prereqLeavesMeta) {
    const expectedPrefix = `${toolCode}-${pm.surface}-P-`;
    let code = existingKeyToCode.get(pm.key);
    if (!code || !code.startsWith(expectedPrefix)) {
      code = allocLeaf(pm.surface, 'P');
    }
    prereqCodeByKey.set(pm.key, code);
    leaves[code] = pm.key;
    leafTitles[code] = pm.title;
  }

  // 2. Procedure codes (`<CODE>-<SURF>-PR-NN`)
  const procCodeByKey = new Map();
  for (const proc of allProcedures) {
    const leafKey = `pr:${proc.surface_code.toLowerCase()}:${proc.id}`;
    const expectedPrefix = `${toolCode}-${proc.surface_code}-PR-`;
    let code = existingKeyToCode.get(leafKey);
    if (!code || !code.startsWith(expectedPrefix)) {
      code = allocLeaf(proc.surface_code, 'PR');
    }
    procCodeByKey.set(leafKey, code);
    leaves[code] = leafKey;
    leafTitles[code] = proc.goal.slice(0, 120);
  }

  // 3. Preserve ALL existing F-* (and any D-*/C-*) codes verbatim!
  const refClaimByCode = new Map();
  for (const ch of chapters) {
    for (const sec of ch.sections || []) {
      for (const r of sec.refs || []) {
        if (r.code) refClaimByCode.set(r.code, String(r.claim || '').slice(0, 120));
      }
    }
  }
  for (const code of Object.keys(existingFactLeaves).sort()) {
    leaves[code] = existingFactLeaves[code];
    leafTitles[code] = prevLeafTitles[code] || refClaimByCode.get(code) || existingFactLeaves[code];
  }
  for (const [code, val] of Object.entries(existingNonFactLeaves)) {
    const m = leafCodeRe.exec(code);
    if (m && (m[2] === 'D' || m[2] === 'C')) {
      leaves[code] = val;
      leafTitles[code] = prevLeafTitles[code] || val;
    }
  }

  const allSurfs = sortSurfaces([
    ...(Array.isArray(existingCodes?.surfaces) ? existingCodes.surfaces : []),
    ...surfacesUsed,
  ]);

  const doc = {
    version: 2,
    ...(existingCodes?.pipelineVersion ? { pipelineVersion: existingCodes.pipelineVersion } : {}),
    tool: toolCode,
    surfaces: allSurfs,
    live: structLive,
    titles,
    slugs,
    leaves,
    leafTitles,
    retired: prevRetired,
  };

  return { doc, prereqCodeByKey, procCodeByKey };
}

export function verifyProductProcedures({ slug, docmapRoot }) {
  const outlineDir = join(docmapRoot, 'outline', slug);
  const toolYml = yaml.load(readFileSync(join(outlineDir, 'tool.yml'), 'utf8'));
  const chapters = (toolYml.chapters || []).map(ck => yaml.load(readFileSync(join(outlineDir, `${ck}.yml`), 'utf8')));

  const secByKey = new Map();
  const refCodesBySec = new Map();
  const refSurfByCode = new Map();
  const allToolRefCodes = new Set();

  for (const ch of chapters) {
    for (const sec of ch.sections || []) {
      secByKey.set(sec.key, sec);
      const sCodes = new Set();
      for (const r of sec.refs || []) {
        if (r.code) {
          sCodes.add(r.code);
          allToolRefCodes.add(r.code);
          refSurfByCode.set(r.code, String(r.surface || '').toUpperCase());
        }
      }
      refCodesBySec.set(sec.key, sCodes);
    }
  }

  const errors = [];
  let totalProcedures = 0;
  let totalSteps = 0;
  let totalPrereqCodes = 0;
  let zeroProcSections = 0;
  let zeroStepProcs = 0;
  let brokenCitations = 0;
  let crossSurfaceCitations = 0;
  const seenGlobalProcCodes = new Set();

  for (const ch of chapters) {
    for (const sec of ch.sections || []) {
      const procs = Array.isArray(sec.procedures) ? sec.procedures : [];
      if (procs.length === 0) {
        zeroProcSections++;
        errors.push(`Section ${sec.key} has 0 procedures`);
      }
      if (Array.isArray(sec.prereq_codes)) totalPrereqCodes += sec.prereq_codes.length;
      for (const pk of sec.prereqs || []) {
        if (!secByKey.has(pk) || pk === sec.key) {
          errors.push(`Section ${sec.key} has invalid prereq ${pk}`);
        }
      }
      const secRefSet = refCodesBySec.get(sec.key) || new Set();
      for (const pr of procs) {
        totalProcedures++;
        if (!pr.code || !pr.id || !pr.surface || !pr.surface_code || !pr.goal || !pr.entry) {
          errors.push(`Procedure ${pr.code || pr.id} in ${sec.key} missing required metadata fields`);
        }
        if (slug !== 'surveys') {
          if (seenGlobalProcCodes.has(pr.code)) {
            errors.push(`Duplicate PR code ${pr.code} in ${slug}`);
          }
          seenGlobalProcCodes.add(pr.code);
        }
        const steps = Array.isArray(pr.steps) ? pr.steps : [];
        if (steps.length === 0) {
          zeroStepProcs++;
          errors.push(`Procedure ${pr.code} in ${sec.key} has 0 steps`);
        }
        const stepFactUnion = new Set();
        for (const st of steps) {
          totalSteps++;
          if (!String(st.text || '').trim()) {
            errors.push(`Procedure ${pr.code} has empty step text`);
          }
          const stFacts = Array.isArray(st.facts) ? st.facts : [];
          if (stFacts.length === 0) {
            errors.push(`Procedure ${pr.code} has a step with 0 cited facts`);
          }
          for (const fc of stFacts) {
            stepFactUnion.add(fc);
            if (!allToolRefCodes.has(fc) || (slug !== 'surveys' && !secRefSet.has(fc))) {
              brokenCitations++;
              errors.push(`Procedure ${pr.code} step cites unknown/out-of-section fact ${fc}`);
            }
            if (slug !== 'surveys' && refSurfByCode.has(fc) && refSurfByCode.get(fc) !== pr.surface_code) {
              crossSurfaceCitations++;
              errors.push(`Procedure ${pr.code} (${pr.surface_code}) cites cross-surface fact ${fc} (${refSurfByCode.get(fc)})`);
            }
          }
        }
        const prFacts = Array.isArray(pr.facts) ? pr.facts : [];
        if (prFacts.length === 0) {
          errors.push(`Procedure ${pr.code} has empty facts array`);
        }
        for (const fc of prFacts) {
          if (!allToolRefCodes.has(fc)) {
            brokenCitations++;
            errors.push(`Procedure ${pr.code} cites unknown fact ${fc}`);
          }
        }
        if (slug !== 'surveys' && (prFacts.length !== stepFactUnion.size || prFacts.some(fc => !stepFactUnion.has(fc)))) {
          errors.push(`Procedure ${pr.code} facts array does not match deduplicated union of step facts`);
        }
      }
    }
  }

  // Check prereq DAG is acyclic via DFS
  const visitState = new Map(); // 0/undef=unvisited, 1=visiting, 2=done
  const dfs = sk => {
    const st = visitState.get(sk) || 0;
    if (st === 1) {
      errors.push(`Cycle detected in section prereqs at ${sk}`);
      return;
    }
    if (st === 2) return;
    visitState.set(sk, 1);
    const sec = secByKey.get(sk);
    for (const pk of sec?.prereqs || []) {
      if (secByKey.has(pk)) dfs(pk);
    }
    visitState.set(sk, 2);
  };
  for (const sk of secByKey.keys()) dfs(sk);

  // Check every UC-* resolves to >= 2 PR-* procedures (and >= 1 in general)
  const ucStats = [];
  let emptyUcPaths = 0;
  let minPrPerUc = Infinity;
  let maxPrPerUc = 0;
  const minRequiredPerUc = slug === 'surveys' ? 1 : 2;
  for (const uc of toolYml.use_cases || []) {
    const pKeys = Array.isArray(uc.path) ? uc.path : [];
    if (pKeys.length === 0) {
      emptyUcPaths++;
      errors.push(`Use case ${uc.code || uc.key} has empty path`);
    }
    const resolvedPrs = new Set();
    for (const sk of pKeys) {
      if (!secByKey.has(sk)) {
        errors.push(`Use case ${uc.code || uc.key} references unknown section ${sk}`);
        continue;
      }
      for (const pr of secByKey.get(sk).procedures || []) {
        if (pr?.code) resolvedPrs.add(pr.code);
      }
    }
    const cnt = resolvedPrs.size;
    if (cnt < minRequiredPerUc) {
      errors.push(`Use case ${uc.code || uc.key} resolves to ${cnt} PR-* procedures (need >= ${minRequiredPerUc})`);
    }
    minPrPerUc = Math.min(minPrPerUc, cnt);
    maxPrPerUc = Math.max(maxPrPerUc, cnt);
    ucStats.push({ code: uc.code, key: uc.key, pathLen: pKeys.length, resolvedPrs: cnt });
  }
  if (!ucStats.length) minPrPerUc = 0;

  return {
    slug,
    ok: errors.length === 0,
    totalProcedures,
    totalSteps,
    totalPrereqCodes,
    zeroProcSections,
    zeroStepProcs,
    emptyUcPaths,
    brokenCitations,
    crossSurfaceCitations,
    useCases: ucStats.length,
    minPrPerUc,
    maxPrPerUc,
    errors,
  };
}

export async function synthesizeProceduresForProduct(
  slug,
  {
    outRoot = join(OUT_PARENT, `live-coverage-${slug}`),
    model = 'gemini-4-hydrogen',
    effort = 'medium',
    concurrency = 4,
    force = false,
  } = {}
) {
  if (slug === 'surveys') {
    throw new Error('Refusing to synthesize/modify surveys — 2,473 live SV-* codes must stay 100% untouched!');
  }

  const docmapRoot = join(outRoot, 'docmap-root');
  const outlineDir = join(docmapRoot, 'outline', slug);
  const dataDir = join(docmapRoot, 'data');
  const cacheDir = join(outRoot, 'cache-procedures');
  mkdirSync(cacheDir, { recursive: true });

  const toolPath = join(outlineDir, 'tool.yml');
  const reachPath = join(dataDir, `${slug}.reach.json`);
  const codesPath = join(dataDir, `${slug}.codes.yml`);
  if (!existsSync(toolPath)) throw new Error(`Missing ${toolPath}`);
  if (!existsSync(reachPath)) throw new Error(`Missing ${reachPath}`);

  const toolYml = yaml.load(readFileSync(toolPath, 'utf8'));
  const reach = JSON.parse(readFileSync(reachPath, 'utf8'));
  const existingCodes = existsSync(codesPath) ? yaml.load(readFileSync(codesPath, 'utf8')) : {};

  const toolCode = toolYml.tool?.code;
  const toolName = toolYml.tool?.name || slug;
  const docsPath = toolYml.docs_path || `/docs/${slug}`;
  if (!toolCode) throw new Error(`Missing tool.code in ${toolPath}`);

  const chapters = (toolYml.chapters || []).map(chKey => {
    const chPath = join(outlineDir, `${chKey}.yml`);
    if (!existsSync(chPath)) throw new Error(`Missing chapter file ${chPath}`);
    return yaml.load(readFileSync(chPath, 'utf8'));
  });

  // Build deterministic section ordering & metadata
  const docsCoveredByCode = new Map((reach.facts || []).map(f => [f.deweyCode, Boolean(f.docsCovered)]));
  const structKeyToCode = new Map(
    Object.entries(existingCodes?.live || {}).map(([code, key]) => [key, code])
  );

  const flatSections = [];
  const secOrderIdx = new Map();
  const secToChapterKey = new Map();
  const chOrderIdx = new Map();

  chapters.forEach((ch, ci) => {
    chOrderIdx.set(ch.key, ci);
    (ch.sections || []).forEach((sec, si) => {
      const idx = flatSections.length;
      secOrderIdx.set(sec.key, idx);
      secToChapterKey.set(sec.key, ch.key);

      const refsBySurface = new Map();
      for (const r of sec.refs || []) {
        if (!r?.code) continue;
        const sc = String(r.surface || '').trim().toUpperCase();
        if (!CANON_SURFACE[sc]) continue;
        if (!refsBySurface.has(sc)) refsBySurface.set(sc, []);
        refsBySurface.get(sc).push(r);
      }

      const secCode = structKeyToCode.get(sec.key) || `${toolCode}-${ci}.${si + 1}`;
      flatSections.push({
        idx,
        ch,
        sec,
        secCode,
        refsBySurface,
        surfaces: sortSurfaces([...refsBySurface.keys()]),
      });
    });
  });

  const schemaPaths = writeSchemas(outRoot, { procedures: PROCEDURES_SCHEMA });
  const tStart = Date.now();
  let cacheHits = 0;
  let llmCalls = 0;
  let repairCalls = 0;
  let fallbackProcs = 0;
  let droppedBadFactCodesTotal = 0;

  console.log(`[08c:${slug}] Synthesizing 1-surface PR-* procedures across ${flatSections.length} sections (${model}/${effort}, concurrency=${concurrency})...`);

  const sectionResults = new Map();
  await pool(flatSections, concurrency, async item => {
    const { idx, ch, sec, secCode, refsBySurface } = item;
    const requiredSurfaces = getRequiredSurfaces(refsBySurface);
    const earlierSections = flatSections.slice(0, idx).map(e => ({
      key: e.sec.key,
      code: e.secCode,
      title: e.sec.title,
      surfaces: e.surfaces,
    }));
    const earlierKeySet = new Set(earlierSections.map(e => e.key));

    const sig = buildProcedureCacheSig({
      toolCode,
      secKey: sec.key,
      earlierKeys: earlierSections.map(e => e.key),
      refs: sec.refs || [],
      salt: PROCEDURES_CACHE_VERSION,
    });
    const cacheFile = join(cacheDir, `${sec.key}-${sig}.json`);

    if (!force && existsSync(cacheFile)) {
      const cached = JSON.parse(readFileSync(cacheFile, 'utf8'));
      const rechecked = sanitizeSectionSynthesis({
        raw: cached,
        sec,
        refsBySurface,
        earlierKeySet,
        secOrderIdx,
      });
      const coveredSurfs = new Set(rechecked.procedures.map(p => p.surface_code));
      if (rechecked.procedures.length > 0 && requiredSurfaces.every(s => coveredSurfs.has(s))) {
        cacheHits++;
        sectionResults.set(sec.key, rechecked);
        return;
      }
    }

    const prompt = buildSectionPrompt({
      toolName,
      toolCode,
      docsPath,
      chapter: ch,
      sec,
      secCode,
      earlierSections,
      refsBySurface,
      requiredSurfaces,
      docsCoveredByCode,
    });

    let sanitized = { prereqs: [], procedures: [], droppedBadFactCodes: 0, droppedZeroStepProcs: 0 };
    try {
      llmCalls++;
      const res = await runAgy({
        prompt,
        model,
        effort,
        schemaPath: schemaPaths.procedures,
        cwd: ROOT,
        timeoutMs: 180_000,
      });
      sanitized = sanitizeSectionSynthesis({
        raw: res.data,
        sec,
        refsBySurface,
        earlierKeySet,
        secOrderIdx,
      });
      droppedBadFactCodesTotal += sanitized.droppedBadFactCodes;
    } catch (err) {
      console.warn(`  [08c:${slug}] ${sec.key} primary call failed: ${String(err?.message || err).slice(0, 140)}`);
    }

    // Check whether any required surface is missing a valid procedure -> surgical repair via gemini-4-neon
    let coveredSurfs = new Set(sanitized.procedures.map(p => p.surface_code));
    let missingRequired = requiredSurfaces.filter(s => !coveredSurfs.has(s));

    if (missingRequired.length > 0 || sanitized.procedures.length === 0) {
      const repairSurfs = missingRequired.length > 0 ? missingRequired : requiredSurfaces;
      const repairRefsBySurf = new Map();
      for (const s of repairSurfs) {
        if (refsBySurface.has(s)) repairRefsBySurf.set(s, refsBySurface.get(s));
      }
      const repairPrompt = buildSectionPrompt({
        toolName,
        toolCode,
        docsPath,
        chapter: ch,
        sec,
        secCode,
        earlierSections,
        refsBySurface: repairRefsBySurf,
        requiredSurfaces: repairSurfs,
        docsCoveredByCode,
        repairNote: `Missing valid procedures for required surface(s): ${repairSurfs.join(', ')}. Copy EVERY fact code verbatim from the bracketed [CODE] prefixes above, keep 1 to 6 facts per step, and emit at least 1 valid procedure per listed surface.`,
      });
      try {
        repairCalls++;
        const repairRes = await runAgy({
          prompt: repairPrompt,
          model: 'gemini-4-neon',
          effort: 'medium',
          schemaPath: schemaPaths.procedures,
          cwd: ROOT,
          timeoutMs: 210_000,
        });
        const repaired = sanitizeSectionSynthesis({
          raw: repairRes.data,
          sec,
          refsBySurface: repairRefsBySurf,
          earlierKeySet,
          secOrderIdx,
        });
        droppedBadFactCodesTotal += repaired.droppedBadFactCodes;
        if (!sanitized.prereqs.length && repaired.prereqs.length) {
          sanitized.prereqs = repaired.prereqs;
        }
        const merged = [...sanitized.procedures];
        for (const rp of repaired.procedures) {
          if (!coveredSurfs.has(rp.surface_code)) {
            merged.push(rp);
            coveredSurfs.add(rp.surface_code);
          }
        }
        merged.sort((a, b) => surfaceRank(a.surface_code) - surfaceRank(b.surface_code));
        sanitized.procedures = merged;
      } catch (err) {
        console.warn(`  [08c:${slug}] ${sec.key} repair call failed: ${String(err?.message || err).slice(0, 140)}`);
      }
    }

    // Last-resort deterministic verified fallback so zero required surfaces are ever empty
    coveredSurfs = new Set(sanitized.procedures.map(p => p.surface_code));
    missingRequired = requiredSurfaces.filter(s => !coveredSurfs.has(s));
    let usedFallback = false;
    for (const s of missingRequired) {
      const sRefs = refsBySurface.get(s) || [];
      if (sRefs.length === 0) continue;
      sanitized.procedures.push(buildDeterministicFallbackProcedure(sec, s, sRefs));
      fallbackProcs++;
      usedFallback = true;
    }
    sanitized.procedures.sort((a, b) => surfaceRank(a.surface_code) - surfaceRank(b.surface_code));

    if (!usedFallback && sanitized.procedures.length > 0) {
      writeFileSync(cacheFile, JSON.stringify({
        prereqs: sanitized.prereqs,
        procedures: sanitized.procedures,
      }, null, 2));
    }

    sectionResults.set(sec.key, sanitized);
  });

  // Deduplicate procedure IDs globally across the entire product (deterministic in outline order)
  const usedProcIds = new Set();
  const allProcedures = [];
  const surfacesUsed = new Set();

  for (const item of flatSections) {
    const res = sectionResults.get(item.sec.key);
    for (const pr of res.procedures) {
      let id = pr.id;
      if (usedProcIds.has(id)) {
        const withSec = slugify(`${id}-${item.sec.key.replace(/^sec-/, '')}`);
        id = usedProcIds.has(withSec) ? `${withSec}-2` : withSec;
        let n = 2;
        while (usedProcIds.has(id)) {
          n++;
          id = `${withSec}-${n}`;
        }
      }
      usedProcIds.add(id);
      pr.id = id;
      allProcedures.push(pr);
      surfacesUsed.add(pr.surface_code);
    }
    for (const r of item.sec.refs || []) {
      const sc = String(r.surface || '').toUpperCase();
      if (CANON_SURFACE[sc]) surfacesUsed.add(sc);
    }
  }

  // Determine prerequisite sections (sections cited by >= 1 other section's `prereqs`)
  const referencedPrereqKeys = new Set();
  for (const item of flatSections) {
    const res = sectionResults.get(item.sec.key);
    for (const pk of res.prereqs || []) referencedPrereqKeys.add(pk);
  }
  // Ensure every product with >= 2 sections has at least 1 foundational prereq section if Chapter 0 setup exists
  if (referencedPrereqKeys.size === 0 && flatSections.length > 1) {
    const firstKey = flatSections[0].sec.key;
    referencedPrereqKeys.add(firstKey);
    for (let i = 1; i < flatSections.length; i++) {
      const res = sectionResults.get(flatSections[i].sec.key);
      res.prereqs = [firstKey];
    }
  }

  const prereqLeavesMeta = [];
  for (const item of flatSections) {
    if (!referencedPrereqKeys.has(item.sec.key)) continue;
    const res = sectionResults.get(item.sec.key);
    const procSurfs = sortSurfaces(res.procedures.map(p => p.surface_code));
    for (const surf of procSurfs) {
      const key = `p:${surf.toLowerCase()}:${item.sec.key}`;
      prereqLeavesMeta.push({
        key,
        sectionKey: item.sec.key,
        surface: surf,
        title: `${item.sec.title} (${SURFACE_DISPLAY[surf] || surf})`,
      });
    }
  }

  // Allocate permanent Dewey `P-*` and `PR-*` codes & assemble `data/<slug>.codes.yml`
  const { doc: codesDoc, prereqCodeByKey, procCodeByKey } = buildCodesDocument({
    toolCode,
    chapters,
    existingCodes,
    surfacesUsed,
    allProcedures,
    prereqLeavesMeta,
  });

  const prereqCodesBySecKey = new Map();
  for (const pm of prereqLeavesMeta) {
    const pCode = prereqCodeByKey.get(pm.key);
    if (!pCode) continue;
    if (!prereqCodesBySecKey.has(pm.sectionKey)) prereqCodesBySecKey.set(pm.sectionKey, []);
    prereqCodesBySecKey.get(pm.sectionKey).push(pCode);
  }

  // Write updated chapter YAMLs matching Surveys' exact schema & key ordering
  for (const ch of chapters) {
    const myChIdx = chOrderIdx.get(ch.key) ?? 0;
    const chPrereqSet = new Set();

    const updatedSections = (ch.sections || []).map(sec => {
      const res = sectionResults.get(sec.key);
      for (const pk of res.prereqs || []) {
        const depCh = secToChapterKey.get(pk);
        if (depCh && depCh !== ch.key && (chOrderIdx.get(depCh) ?? 999) < myChIdx) {
          chPrereqSet.add(depCh);
        }
      }

      const secProcedures = res.procedures.map(pr => {
        const leafKey = `pr:${pr.surface_code.toLowerCase()}:${pr.id}`;
        const code = procCodeByKey.get(leafKey);
        return {
          code,
          id: pr.id,
          surface: pr.surface,
          surface_code: pr.surface_code,
          goal: pr.goal,
          entry: pr.entry,
          steps: pr.steps.map(st => ({
            text: st.text,
            facts: st.facts,
          })),
          facts: pr.facts,
        };
      });

      const outSec = {
        key: sec.key,
        title: sec.title,
        kind: sec.kind || 'behavior',
        status: sec.status || 'stable',
        prereqs: res.prereqs || [],
      };
      if (prereqCodesBySecKey.has(sec.key)) {
        outSec.prereq_codes = prereqCodesBySecKey.get(sec.key);
      }
      outSec.summary = sec.summary || '';
      outSec.procedures = secProcedures;
      outSec.unsupported_surfaces = Array.isArray(sec.unsupported_surfaces) ? sec.unsupported_surfaces : [];
      outSec.refs = sec.refs || [];
      return outSec;
    });

    const chPrereqs = [...chPrereqSet].sort((a, b) => (chOrderIdx.get(a) ?? 0) - (chOrderIdx.get(b) ?? 0));
    const updatedCh = {
      key: ch.key,
      title: ch.title,
      status: ch.status || 'stable',
      prereqs: chPrereqs,
      intro: ch.intro || '',
      sections: updatedSections,
    };

    writeFileSync(join(outlineDir, `${ch.key}.yml`), yaml.dump(updatedCh, { lineWidth: 120, noRefs: true }));
  }

  writeFileSync(codesPath, yaml.dump(codesDoc, { lineWidth: 120, noRefs: true }));

  // Verify every deterministic invariant on disk!
  const verification = verifyProductProcedures({ slug, docmapRoot });
  const wallSec = ((Date.now() - tStart) / 1000).toFixed(1);
  console.log(
    `[08c:${slug}] DONE in ${wallSec}s | PR=${verification.totalProcedures} steps=${verification.totalSteps} P=${verification.totalPrereqCodes} ` +
    `UC-PR=[${verification.minPrPerUc}..${verification.maxPrPerUc}] cacheHits=${cacheHits} llm=${llmCalls} repairs=${repairCalls} fallbacks=${fallbackProcs} droppedBadFacts=${droppedBadFactCodesTotal}`
  );
  if (!verification.ok) {
    throw new Error(`[08c:${slug}] Verification FAILED (${verification.errors.length} errors):\n${verification.errors.slice(0, 20).join('\n')}`);
  }

  return {
    ...verification,
    wallSec: Number(wallSec),
    cacheHits,
    llmCalls,
    repairCalls,
    fallbackProcs,
    droppedBadFactCodesTotal,
  };
}

function parseArgs(argv) {
  const opts = {
    products: ['all'],
    model: 'gemini-4-hydrogen',
    effort: 'medium',
    concurrency: 4,
    productConcurrency: 3,
    force: false,
    verifyOnly: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--product' && argv[i + 1]) {
      opts.products = argv[++i].split(',').map(s => s.trim()).filter(Boolean);
    } else if (a === '--model' && argv[i + 1]) {
      opts.model = argv[++i];
    } else if (a === '--effort' && argv[i + 1]) {
      opts.effort = argv[++i];
    } else if (a === '--concurrency' && argv[i + 1]) {
      opts.concurrency = Math.max(1, Number(argv[++i]) || 4);
    } else if (a === '--product-concurrency' && argv[i + 1]) {
      opts.productConcurrency = Math.max(1, Number(argv[++i]) || 3);
    } else if (a === '--force') {
      opts.force = true;
    } else if (a === '--verify-only') {
      opts.verifyOnly = true;
    }
  }
  return opts;
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  const targets = opts.products.includes('all') ? [...AUTO_BUILT_PRODUCTS] : opts.products;

  if (targets.includes('surveys')) {
    console.error('Refusing to run on surveys (2,473 live SV-* codes must stay untouched!).');
    process.exit(1);
  }

  if (opts.verifyOnly) {
    let failed = 0;
    for (const slug of targets) {
      const docmapRoot = join(OUT_PARENT, `live-coverage-${slug}`, 'docmap-root');
      const v = verifyProductProcedures({ slug, docmapRoot });
      console.log(
        `${slug.padEnd(20)} ok=${String(v.ok).padEnd(5)} PR=${String(v.totalProcedures).padStart(4)} ` +
        `steps=${String(v.totalSteps).padStart(4)} P=${String(v.totalPrereqCodes).padStart(3)} ` +
        `UC-PR=[${v.minPrPerUc}..${v.maxPrPerUc}] broken=${v.brokenCitations} zeroStep=${v.zeroStepProcs} zeroSec=${v.zeroProcSections}`
      );
      if (!v.ok) {
        failed++;
        console.error('  ERRORS:', v.errors.slice(0, 10));
      }
    }
    process.exit(failed ? 1 : 0);
  }

  const results = [];
  await pool(targets, opts.productConcurrency, async slug => {
    const r = await synthesizeProceduresForProduct(slug, {
      model: opts.model,
      effort: opts.effort,
      concurrency: opts.concurrency,
      force: opts.force,
    });
    results.push(r);
  });

  results.sort((a, b) => a.slug.localeCompare(b.slug));
  console.log('\n=== Procedure Synthesis Summary ===');
  for (const r of results) {
    console.log(
      `${r.slug.padEnd(20)} PR=${String(r.totalProcedures).padStart(4)} steps=${String(r.totalSteps).padStart(4)} ` +
      `P=${String(r.totalPrereqCodes).padStart(3)} UC-PR=[${r.minPrPerUc}..${r.maxPrPerUc}] ` +
      `broken=${r.brokenCitations} fallbacks=${r.fallbackProcs}`
    );
  }
}
