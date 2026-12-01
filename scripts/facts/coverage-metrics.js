import fs from 'node:fs';
import path from 'node:path';

const REACH_TOTAL_FIELDS = ['inScopeLines', 'worthIndexingLines', 'underTheHoodLines', 'unreachedSinkLines'];
const COVERING_CLAIM_STATES = new Set(['fresh', 'stale']);
const DEWEY_FACT_RE = /^[A-Z0-9]+-([A-Z0-9]+)-F-\d+$/;
const DEWEY_DECISION_RE = /^[A-Z0-9]+(?:-[A-Z0-9]+)*-D-[A-Z0-9-]+$/;

export const SURFACE_CODE_ORDER = [
    'UI',
    'API',
    'MCP',
    'WEB',
    'TS',
    'NODE',
    'PY',
    'GO',
    'RS',
    'RB',
    'PHP',
    'CS',
    'RN',
    'IOS',
    'AND',
    'FLT',
    'KMP',
    'JAVA',
    'EX',
    'SQL',
];

const SURFACE_CODE_MAP = {
    ui: 'UI',
    api: 'API',
    mcp: 'MCP',
    web: 'WEB',
    'sdk:web': 'WEB',
    ts: 'TS',
    typescript: 'TS',
    'sdk:typescript': 'TS',
    node: 'NODE',
    'sdk:node': 'NODE',
    py: 'PY',
    python: 'PY',
    'sdk:python': 'PY',
    go: 'GO',
    'sdk:go': 'GO',
    rs: 'RS',
    rust: 'RS',
    'sdk:rust': 'RS',
    rb: 'RB',
    ruby: 'RB',
    'sdk:ruby': 'RB',
    php: 'PHP',
    'sdk:php': 'PHP',
    cs: 'CS',
    dotnet: 'CS',
    'sdk:dotnet': 'CS',
    rn: 'RN',
    'react-native': 'RN',
    'sdk:react-native': 'RN',
    ios: 'IOS',
    'sdk:ios': 'IOS',
    and: 'AND',
    android: 'AND',
    'sdk:android': 'AND',
    flt: 'FLT',
    flutter: 'FLT',
    'sdk:flutter': 'FLT',
    kmp: 'KMP',
    'sdk:kmp': 'KMP',
    java: 'JAVA',
    'sdk:java': 'JAVA',
    ex: 'EX',
    elixir: 'EX',
    'sdk:elixir': 'EX',
    sql: 'SQL',
};

const IGNORED_SURFACES = new Set(['ALL', 'SPEC', 'SERVICE', 'WORKER', 'NONE']);

const PIN_REPO_SURFACE_MAP = {
    'posthog-python': 'PY',
    'posthog-go': 'GO',
    'posthog-rs': 'RS',
    'posthog-ruby': 'RB',
    'posthog-php': 'PHP',
    'posthog-dotnet': 'CS',
    'posthog-ios': 'IOS',
    'posthog-android': 'AND',
    'posthog-flutter': 'FLT',
    'posthog-java': 'JAVA',
    'posthog-elixir': 'EX',
};

export const SURFACE_CATEGORIES = ['API', 'MCP', 'UI', 'SDK'];

export const PUBLIC_SURFACES_HELP =
    'Public surfaces = API endpoints, MCP tools, public SDK methods, and top-level UI scenes/settings';

export const DOCS_ACCURACY_TIP =
    '% of checkable doc claims verified fresh against code (excludes screenshots and 3P guides). Example: "Logs retain data for 30 days" -> fresh or contradicted.';

export const PUBLIC_SURFACES_TIP =
    '% of user-facing entry points covered by at least one live doc claim. Examples: POST /api/projects/:id/surveys/, logs-query MCP tool, capture_ai() SDK method, LogsScene UI page.';

export const UNIT_COVERAGE_TIP =
    '% of indexed code units (functions, classes, ViewSet actions, React components, YAML tools) backed by a doc claim, same-file sibling, or 1-hop import/port link. Examples: SurveyViewSet.create(), PostHogSpanProcessor.';

export const OPEN_FINDINGS_TIP =
    'Checkable doc claims that are contradicted, stale, or unbound. Example: doc names column solo_pct when code uses single_pct.';

const DRF_INTERNAL_METHODS = new Set([
    'get_queryset',
    'safely_get_queryset',
    'get_object',
    'safely_get_object',
    'get_serializer',
    'get_serializer_class',
    'get_serializer_context',
    'get_permissions',
    'dangerously_get_permissions',
    'dangerously_get_required_scopes',
    'get_throttles',
    'get_authenticators',
    'get_renderers',
    'get_parsers',
    'initial',
    'dispatch',
    'handle_exception',
    'finalize_response',
    'check_permissions',
    'check_object_permissions',
    'check_throttles',
    'filter_queryset',
    'paginate_queryset',
    'get_paginated_response',
    'canonical_team_id',
    'user_access_control',
    'perform_authentication',
    'get_view_name',
    'get_view_description',
    'scope_object',
    'scope_object_read_actions',
    'scope_object_write_actions',
    'dangerously_get_object',
    'serializer_class',
    'permission_classes',
    'authentication_classes',
    'throttle_classes',
    'queryset',
    'lookup_field',
    'lookup_url_kwarg',
    'filter_backends',
    'pagination_class',
]);

const UI_INTERNAL_COMPONENT_RE =
    /(Modal|Panel|Picker|Drawer|Form|Tab|Tabs|Editor|Dialog|Popover|Menu|Button|Badge|Banner|Table|Card|Cell|Row|Column|Columns|Chip|Tooltip|Header|Footer|Sidebar|Toolbar|Bar|Filter|Filters|Preview|Skeleton|EmptyState|NoRecordingsState|BlockedState|Icon|Icons|Input|Field|Select|Dropdown|List|Item|Block|Wrapper|Container|Layout|Overlay|Backdrop|ErrorBoundary|Notice|Alert|Trigger|Action|Actions|ActionsMenu|Helper|Summary|Chart|Histogram|Sparkline|Heatmap|Flame|Waterfall|Playlist|Thread|Turn|Canvas|Rail|Viewer)$/;

const SDK_BOILERPLATE_METHODS = new Set([
    'constructor',
    'init',
    '__init__',
    '__new__',
    '__repr__',
    '__str__',
    '__enter__',
    '__exit__',
    '__del__',
    '__getattr__',
    '__setattr__',
    'new',
    'default',
    'fmt',
    'clone',
    'drop',
    'dispose',
    'close',
    'Close',
    'fromDict',
    'toDict',
    'fromMap',
    'toMap',
    'fromJson',
    'toJson',
    'fromJSON',
    'toJSON',
    'toStorageJSON',
    'fromStorageJSON',
    'MarshalJSON',
    'UnmarshalJSON',
    'MarshalText',
    'UnmarshalText',
    'MarshalBinary',
    'UnmarshalBinary',
    'Unwrap',
    'Error',
    'String',
    'NameOf',
    'onMethodCall',
    'hashCode',
    'equals',
    'toString',
    'copyWith',
    'componentDidMount',
    'componentWillUnmount',
    'componentDidUpdate',
    'shouldComponentUpdate',
    'render',
    'build',
    'createState',
    'hasOwn',
    'hasOwnProperty',
    'isPrototypeOf',
    'valueOf',
    'logger',
    'log',
    'debug',
    'warn',
    'error',
]);

const SDK_INTERNAL_OWNER_RE =
    /(^Core$|^SizedProperties$|Internal$|Mutation$|Publisher$|Sink$|Lifecycle$|Matcher$|Receiver$|Accumulator$|Parser$|Formatter$|Scanner$|Buffer$|Queue$|Batcher$|Pool$|Lock$|Limiter$|Counter$|Tracker$|Props$|Options$|Config$|Params$|Args$|Error$|Exception$|Warning$|Status$|Severity$|Type$|Kind$|State$|Metadata$|Header$|Headers$|Model$|Schema$|Appearance$|Question$|Conditions$|Filter$|Record$|Result$|Attachment$|Attachments$)/;

const SDK_HELPER_FN_RE =
    /^(has|is|can|should|parse|format|sanitize|extract|normalize|validate|build|resolve|merge|check|to|from|clone|strip|redact|coerce|ensure|split|join|map|filter|get|set|read|write|make|createInternal|recognize|userDistinct|random|clock|append)[A-Z_]/;

const SDK_INTERNAL_METHOD_RE = /(Internal$|^formatInputFor|^performSwizzle|^ph_swizzled_|^ph_forwarded_)/;

const HTTP_ROUTE_RE =
    /\b(GET|POST|PUT|PATCH|DELETE)\s+(\/(?:api|public|i|e|s|decide|flags|ingest|otlp|v\d+)[^\s`"')\],;]*)/g;

const PUBLIC_CDP_API_METHODS = new Set([
    'CdpApi.handleWebhook',
    'handleWebhook',
    'CdpApi.handleWarehouseSourceWebhook',
    'handleWarehouseSourceWebhook',
    'CdpApi.getEmailTrackingPixel',
    'getEmailTrackingPixel',
    'CdpApi.getEmailTrackingRedirect',
    'getEmailTrackingRedirect',
    'CdpApi.postSesWebhook',
    'postSesWebhook',
    'CdpApi.postSesSandboxWebhook',
    'postSesSandboxWebhook',
]);

const NON_ENTRYPOINT_POSTHOG_EXEC_PATH_RE =
    /^products\/[^/]+\/backend\/(?:services|logic|core|providers|provider_imports|today_highlights|agent_evals|wrapped|ai|learning|emission|scout_harness|reviewer|sandbox|delivery|alerts|utils|tasks|temporal|facade|models)\/|^products\/[^/]+\/backend\/(?:models|tasks|receivers|webhook_consumers|integration_hooks|integration_usages|github_workflow_events|data_freshness|activity_log_config|activity_logging|task_profiles|unlayer|signals)\.py$|^posthog\/(?:temporal|tasks|models|rate_limit\.py)\b|^nodejs\/src\/(?:cdp\/(?:services|consumers|async-functions|intake|rerun|utils)\/|cdp\/(?:config|types|utils|schema|managed-alert-events|read-guarded-internal-events)\.ts$|ingestion\/)|^rust\/logs-ingestion\/|^services\/mcp\/src\/hono\/guidance\//i;

export function isNonEntryInternalExecution({ repo = '', path: fp = '', symbol = '', internalExecution = false, visibility = null } = {}) {
    if (internalExecution === true) return true;
    const p = String(fp || '');
    const sym = String(symbol || '');
    if (repo === 'posthog' || (!repo && /^(?:products|posthog|nodejs|rust|services)\//.test(p))) {
        if (p === 'nodejs/src/cdp/cdp-api.ts' || p.endsWith('/cdp-api.ts')) {
            return !PUBLIC_CDP_API_METHODS.has(sym);
        }
        return NON_ENTRYPOINT_POSTHOG_EXEC_PATH_RE.test(p);
    }
    if (repo && repo !== 'posthog-com') {
        if (visibility && visibility !== 'public') return true;
        return /(?:^|\/)(?:internal|_internal|bounds|sanitization|serialization|transport|utils|helpers|packages\/react-native-plugin)\/|\/_[^/]+\.(?:py|ts|tsx|rb|go|rs|php|cs|swift|kt|dart|ex|exs)$/i.test(
            p
        );
    }
    return false;
}

function camelToKebab(raw) {
    return String(raw)
        .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
        .toLowerCase();
}

function fileBasename(fp, ext = '') {
    const idx = fp.lastIndexOf('/');
    const base = idx >= 0 ? fp.slice(idx + 1) : fp;
    return ext && base.endsWith(ext) ? base.slice(0, -ext.length) : base;
}

function normalizeHttpRouteKey(route) {
    return route
        .replace(/\{[^}]*\}|\$\{[^}]+\}|:[A-Za-z0-9_]+|<[^>]+>|%s/g, '{id}')
        .replace(/\/+$/, '');
}

export function normalizeSurfaceCode(raw) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const lower = trimmed.toLowerCase();
    if (SURFACE_CODE_MAP[lower]) return SURFACE_CODE_MAP[lower];
    const stripped = lower.startsWith('sdk:') ? lower.slice(4) : lower;
    if (SURFACE_CODE_MAP[stripped]) return SURFACE_CODE_MAP[stripped];
    const upper = stripped.toUpperCase();
    return IGNORED_SURFACES.has(upper) ? null : upper;
}

export function sortSurfaceCodes(codes) {
    const rank = new Map(SURFACE_CODE_ORDER.map((c, i) => [c, i]));
    return [...new Set(codes.map(normalizeSurfaceCode).filter(Boolean))].sort((a, b) => {
        const ra = rank.has(a) ? rank.get(a) : 999;
        const rb = rank.has(b) ? rank.get(b) : 999;
        return ra - rb || a.localeCompare(b);
    });
}

export function formatSurfaceCategoryBreakdown(byCategory) {
    if (!byCategory || typeof byCategory !== 'object') return '';
    return SURFACE_CATEGORIES
        .filter(cat => byCategory[cat] && byCategory[cat].total > 0)
        .map(cat => `${cat} ${byCategory[cat].covered}/${byCategory[cat].total}`)
        .join(' · ');
}

export function formatSurfaceCoverageTooltip(sc) {
    if (!sc || typeof sc.total !== 'number') return '';
    const parts = [PUBLIC_SURFACES_HELP];
    const breakdown = formatSurfaceCategoryBreakdown(sc.byCategory);
    if (breakdown) parts.push(breakdown);
    const uncovCount = Math.max(0, sc.total - (sc.covered || 0));
    const sample = Array.isArray(sc.uncoveredSample) && sc.uncoveredSample.length
        ? sc.uncoveredSample
        : (sc.uncoveredSurfaces || []).slice(0, 8);
    if (uncovCount === 0) {
        parts.push(`All ${sc.total} public surfaces covered`);
    } else if (sample.length) {
        const more = uncovCount > sample.length ? ` (+${uncovCount - sample.length} more)` : '';
        parts.push(`Uncovered (${uncovCount}): ${sample.join(', ')}${more}`);
    }
    return parts.join(' · ');
}

function collectCodesDocFacts(codesDoc) {
    const retired = new Set(Object.keys(codesDoc?.retired || {}));
    const factCodes = new Set();
    const surfacesFromCodes = new Set();
    for (const s of codesDoc?.surfaces || []) {
        const norm = normalizeSurfaceCode(s);
        if (norm) surfacesFromCodes.add(norm);
    }
    for (const mapObj of [codesDoc?.live, codesDoc?.leaves]) {
        if (!mapObj || typeof mapObj !== 'object') continue;
        for (const code of Object.keys(mapObj)) {
            if (retired.has(code)) continue;
            const m = DEWEY_FACT_RE.exec(code);
            if (!m) continue;
            factCodes.add(code);
            const norm = normalizeSurfaceCode(m[1]);
            if (norm) surfacesFromCodes.add(norm);
        }
    }
    return { retired, factCodes, surfacesFromCodes };
}

function mapSurfaceCodeToCategory(normCode) {
    if (normCode === 'API' || normCode === 'SQL') return 'API';
    if (normCode === 'UI') return 'UI';
    if (normCode === 'MCP') return 'MCP';
    if (normCode) return 'SDK';
    return null;
}

function canonicalUiSceneKey(fp, rawName) {
    const clean = String(rawName)
        .replace(/^Quill/, '')
        .replace(/^Legacy/, '')
        .replace(/Scene$/, '');
    let lower = clean.toLowerCase();
    const prodMatch = /^products\/([^/]+)\//.exec(fp);
    if (prodMatch) {
        const prodPlain = prodMatch[1].replace(/[^a-z0-9]/gi, '').toLowerCase();
        if (prodPlain && lower.startsWith(prodPlain) && lower.length > prodPlain.length) {
            lower = lower.slice(prodPlain.length);
        }
    }
    return lower;
}

function isUiSceneOneHopCovered(repo, fp, fileOneHopCov) {
    if (fileOneHopCov.has(`${repo}:${fp}`)) return true;
    const slash = fp.lastIndexOf('/');
    const dir = slash >= 0 ? fp.slice(0, slash) : '';
    const ext = fp.endsWith('.tsx') ? '.tsx' : fp.endsWith('.ts') ? '.ts' : '';
    if (!ext) return false;
    const stem = fileBasename(fp, ext);
    if (!stem) return false;
    const lcStem = stem[0].toLowerCase() + stem.slice(1);
    const baseNoScene = lcStem.replace(/Scene$/, '');
    const candidates = [
        `${lcStem}Logic.ts`,
        `${lcStem}Logic.tsx`,
        `${baseNoScene}SceneLogic.ts`,
        `${baseNoScene}SceneLogic.tsx`,
        `${baseNoScene}Logic.ts`,
        `${baseNoScene}Logic.tsx`,
    ];
    for (const c of candidates) {
        const rel = dir ? `${dir}/${c}` : c;
        if (fileOneHopCov.has(`${repo}:${rel}`)) return true;
    }
    return false;
}

/**
 * Deterministic Public Surface coverage (`covered public surfaces / total public surfaces`).
 * Counts ONLY invocable / navigable user-facing entry points (OpenAPI / TypeDoc / MCP prior art):
 *   - API: distinct HTTP endpoints / ViewSet actions (`GET/POST /api/...`, `ViewSet.action`)
 *   - MCP: distinct MCP tools (`yaml_tool`, `mcp:*`)
 *   - SDK: public client methods/hooks (`capture_ai`, `useThumbSurvey`, public SDK entry points)
 *   - UI:  top-level scenes, routes, and settings pages ONLY (`*Scene`, `manifest.tsx`/`sceneLogic` routes, top-level `*Settings` pages)
 */
function collectPublicSurfaceItems({ reach = null, chapters = [], codesDoc = null, docsmapPages = null, docsMapped = true } = {}) {
    if (!docsMapped) return null;
    if (!reach && !docsmapPages && (!chapters || !chapters.length) && !codesDoc) return null;

    // 1. Index every fact -> def (`repo:path#symbol`), file (`repo:path`), and normalized category
    const factInfoByKey = new Map();
    const addFactInfo = (key, info) => {
        if (!key) return;
        if (!factInfoByKey.has(key)) factInfoByKey.set(key, []);
        factInfoByKey.get(key).push(info);
    };

    for (const f of reach?.facts || []) {
        const defKey = f.repo && f.path ? `${f.repo}:${f.path}#${f.symbol || '<module>'}` : null;
        const fileKey = f.repo && f.path ? `${f.repo}:${f.path}` : null;
        const composite = `${f.repo || ''}|${f.path || ''}|${f.symbol ?? ''}`;
        const info = {
            id: f.id || null,
            code: f.deweyCode || f.code || null,
            section: f.section || null,
            repo: f.repo || '',
            path: f.path || '',
            symbol: f.symbol || '',
            defKey,
            fileKey,
            surfaces: (f.surfaces || []).map(normalizeSurfaceCode).filter(Boolean),
        };
        if (f.id) addFactInfo(f.id, info);
        if (f.deweyCode) addFactInfo(f.deweyCode, info);
        if (f.code) addFactInfo(f.code, info);
        addFactInfo(composite, info);
    }

    const routeByDef = new Map();
    const standaloneRoutes = [];
    const unstructuredFactRefs = [];

    for (const ch of chapters || []) {
        for (const sec of ch.sections || []) {
            (sec.refs || []).forEach((r, idx) => {
                if (r.claim_type === 'marketing') return;
                const refId = r.id || `${sec.key}#${idx + 1}`;
                const defKey = r.repo && r.path ? `${r.repo}:${r.path}#${r.symbol || '<module>'}` : null;
                const fileKey = r.repo && r.path ? `${r.repo}:${r.path}` : null;
                const composite = `${r.repo || ''}|${r.path || ''}|${r.symbol ?? ''}`;
                let surfCode = normalizeSurfaceCode(r.surface);
                if (!surfCode && r.code) {
                    const dm = DEWEY_FACT_RE.exec(r.code);
                    if (dm) surfCode = normalizeSurfaceCode(dm[1]);
                }
                const info = {
                    id: refId,
                    code: r.code || null,
                    section: sec.key || null,
                    repo: r.repo || '',
                    path: r.path || '',
                    symbol: r.symbol || '',
                    defKey,
                    fileKey,
                    surfaces: surfCode ? [surfCode] : [],
                };
                addFactInfo(refId, info);
                if (r.code) addFactInfo(r.code, info);
                addFactInfo(composite, info);

                if (!r.path && !r.symbol && (r.code || refId) && surfCode) {
                    unstructuredFactRefs.push({ key: r.code || refId, refId, code: r.code || null, surfCode });
                }

                const refIsInternalExec = isNonEntryInternalExecution({
                    repo: r.repo,
                    path: r.path,
                    symbol: r.symbol,
                    internalExecution: Boolean(r.internal_execution || r.internalExecution),
                });
                if (!refIsInternalExec) {
                    for (const txt of [r.claim || '', r.quote || '']) {
                        if (!txt) continue;
                        HTTP_ROUTE_RE.lastIndex = 0;
                        let m;
                        while ((m = HTTP_ROUTE_RE.exec(txt)) !== null) {
                            const rawPath = m[2].replace(/[.:]+$/, '');
                            const cleanRoute = `${m[1]} ${rawPath}`;
                            if (defKey && !routeByDef.has(defKey)) routeByDef.set(defKey, cleanRoute);
                            const isKnownApiHandlerSym =
                                /(ViewSet|APIView|View)(\.|$)/.test(r.symbol || '') ||
                                PUBLIC_CDP_API_METHODS.has(r.symbol || '') ||
                                (String(r.path || '').startsWith('rust/') &&
                                    !String(r.symbol || '').includes('.') &&
                                    /(^export_[a-z0-9_]+_http$|_endpoint$|_handler$)/.test(r.symbol || ''));
                            if ((surfCode === 'API' || r.claim_type === 'port') && !isKnownApiHandlerSym) {
                                standaloneRoutes.push({ route: cleanRoute, defKey, refId, code: r.code || null });
                            }
                        }
                    }
                }
            });
        }
    }

    // 2. Resolve covered vs contradicted defs/facts/files from live docsmapPages (or reach fallback)
    const coveredFactKeys = new Set();
    const contradictedFactKeys = new Set();
    const coveredDefs = new Set();
    const contradictedDefs = new Set();
    const coveredFiles = new Set();

    if (Array.isArray(docsmapPages)) {
        for (const page of docsmapPages) {
            if (page.live === false) continue;
            const items = page.pieces || page.bindings || [];
            for (const item of items) {
                if (COVERING_CLAIM_STATES.has(item.state)) {
                    for (const fid of item.facts || []) {
                        coveredFactKeys.add(fid);
                        for (const info of factInfoByKey.get(fid) || []) {
                            if (info.id) coveredFactKeys.add(info.id);
                            if (info.code) coveredFactKeys.add(info.code);
                            if (info.defKey) coveredDefs.add(info.defKey);
                            if (info.fileKey) coveredFiles.add(info.fileKey);
                        }
                    }
                } else if (item.state === 'contradicted') {
                    for (const fid of item.facts || []) {
                        contradictedFactKeys.add(fid);
                        for (const info of factInfoByKey.get(fid) || []) {
                            if (info.id) contradictedFactKeys.add(info.id);
                            if (info.code) contradictedFactKeys.add(info.code);
                            if (info.defKey) contradictedDefs.add(info.defKey);
                        }
                    }
                }
            }
        }
    } else if (reach) {
        for (const f of reach.facts || []) {
            if (f.docsCovered === true || f.covered === true) {
                if (f.id) coveredFactKeys.add(f.id);
                if (f.deweyCode) coveredFactKeys.add(f.deweyCode);
                if (f.code) coveredFactKeys.add(f.code);
                if (f.repo && f.path) {
                    coveredDefs.add(`${f.repo}:${f.path}#${f.symbol || '<module>'}`);
                    coveredFiles.add(`${f.repo}:${f.path}`);
                }
            }
        }
    }

    const rawUnits = [
        ...(Array.isArray(reach?.units) ? reach.units : []),
        ...(Array.isArray(reach?.defs) ? reach.defs : []),
    ];
    const unitCovSet = new Set();
    const fileOneHopCov = new Set(coveredFiles);

    for (const u of rawUnits) {
        if (!u || u.outcome === 'excluded' || u.excludedReason) continue;
        const unitIsCovered = u.coverage === 'covered' || u.covered === true;
        if (!unitIsCovered) continue;
        // When docsmapPages is present, never credit a def whose only doc bindings were contradicted
        if (Array.isArray(docsmapPages) && !coveredDefs.has(u.id) && contradictedDefs.has(u.id)) continue;
        unitCovSet.add(u.id);
        const hashIdx = typeof u.id === 'string' ? u.id.indexOf('#') : -1;
        if (hashIdx > 0) fileOneHopCov.add(u.id.slice(0, hashIdx));
    }

    const isDefCovered = defId => Boolean(defId && (coveredDefs.has(defId) || unitCovSet.has(defId)));

    // 3. Extract invocable/navigable public user-facing surfaces across API, MCP, UI, and SDK
    const surfaces = new Map(); // canonicalKey -> { key, label, category, surfCode, covered, featureFlag? }
    const upsert = (key, label, category, cov, surfCode = category, featureFlag = null) => {
        if (!key || !label || !SURFACE_CATEGORIES.includes(category)) return;
        const prev = surfaces.get(key);
        if (!prev) {
            surfaces.set(key, {
                key,
                label,
                category,
                surfCode: surfCode || category,
                covered: Boolean(cov),
                ...(featureFlag ? { featureFlag } : {}),
            });
        } else {
            if (cov) prev.covered = true;
            if (!prev.featureFlag && featureFlag) prev.featureFlag = featureFlag;
            if (/^(GET|POST|PUT|PATCH|DELETE) /.test(label) && !/^(GET|POST|PUT|PATCH|DELETE) /.test(prev.label)) {
                prev.label = label;
            } else if (category === 'UI' && /Scene$/.test(label) && !/Scene$/.test(prev.label) && !/^Legacy/.test(label)) {
                prev.label = label;
            }
        }
    };

    // 3a. Explicit ports (`http:*`, `mcp:*`) if provided on reach.ports
    for (const p of reach?.ports || []) {
        const pid = typeof p === 'string' ? p : p?.id || p?.port;
        if (typeof pid !== 'string') continue;
        const pCov = Boolean(p?.covered || p?.docsCovered || unitCovSet.has(pid));
        const pFlag = p?.featureFlag || p?.feature_flag || null;
        if (pid.startsWith('http:')) {
            const label = pid.slice(5).trim();
            upsert(`api:port:${normalizeHttpRouteKey(label)}`, label, 'API', pCov, 'API', pFlag);
        } else if (pid.startsWith('mcp:')) {
            const label = pid.slice(4).trim();
            upsert(`mcp:${label.toLowerCase()}`, label, 'MCP', pCov, 'MCP', pFlag);
        }
    }

    // 3b. Typed non-AST units (e.g. `api:surveysCreate`, `mcp:survey-create`, `ui:scene:Survey`, `sdk:posthog-js:PostHog.renderSurvey`)
    const hasTypedCategory = { API: false, UI: false, MCP: false, SDK: false };
    const astEntries = [];
    const astEntryByKey = new Map();
    const pushAstEntry = (repo, fp, sym, rawSurf, defId, factCovered = false, featureFlag = null) => {
        if (!repo || !fp) return;
        const surf = String(rawSurf || '').toLowerCase();
        const k = `${defId}|${surf}`;
        const existing = astEntryByKey.get(k);
        if (existing) {
            if (factCovered) existing.factCovered = true;
            if (!existing.featureFlag && featureFlag) existing.featureFlag = featureFlag;
            return;
        }
        const entry = {
            repo,
            path: fp,
            symbol: sym || '<module>',
            surface: surf,
            defId,
            fileKey: `${repo}:${fp}`,
            factCovered,
            featureFlag: featureFlag || null,
        };
        astEntryByKey.set(k, entry);
        astEntries.push(entry);
    };

    for (const u of rawUnits) {
        if (!u || typeof u.id !== 'string') continue;
        const hashIdx = u.id.indexOf('#');
        const colonIdx = u.id.indexOf(':');
        const isExcluded = u.outcome === 'excluded' || Boolean(u.excludedReason);
        const uFlag = u.featureFlag || u.feature_flag || null;
        if (hashIdx > 0 && colonIdx > 0 && colonIdx < hashIdx) {
            const repo = u.id.slice(0, colonIdx);
            const fp = u.id.slice(colonIdx + 1, hashIdx);
            const sym = u.id.slice(hashIdx + 1);
            const allowTypeOnlyScene = sym === 'scene' && u.excludedReason === 'type-only' && /\.tsx$/.test(fp);
            const allowTopSettings =
                /^[A-Z][A-Za-z0-9]*Settings$/.test(sym) &&
                fp.endsWith(`/${sym}.tsx`) &&
                u.excludedReason === 'internal';
            if (isExcluded && !allowTypeOnlyScene && !allowTopSettings) continue;
            if (
                isNonEntryInternalExecution({
                    repo,
                    path: fp,
                    symbol: sym,
                    internalExecution: Boolean(u.internalExecution),
                    visibility: u.visibility || null,
                })
            ) {
                continue;
            }
            pushAstEntry(repo, fp, sym, u.surface, u.id, false, uFlag);
            continue;
        }
        if (isExcluded) continue;
        const kind = (u.kind || u.id.split(':')[0] || '').toLowerCase();
        if (kind === 'field' || u.id.startsWith('field:')) continue;
        const uCov = unitCovSet.has(u.id);
        if (kind === 'api' || u.id.startsWith('api:')) {
            const name = u.id.replace(/^api:/, '');
            hasTypedCategory.API = true;
            if (!/^internal/i.test(name)) {
                upsert(`api:typed:${name}`, name, 'API', uCov, 'API', uFlag);
            }
        } else if (kind === 'mcp' || u.id.startsWith('mcp:')) {
            const name = u.id.replace(/^mcp:/, '');
            hasTypedCategory.MCP = true;
            upsert(`mcp:${name.toLowerCase()}`, name, 'MCP', uCov, 'MCP', uFlag);
        } else if (kind === 'ui' || u.id.startsWith('ui:')) {
            const name = u.id.replace(/^ui:(?:web:)?/, '');
            hasTypedCategory.UI = true;
            const isExplicitTop = /^(scene|scenes|route|routes|nav|nav-tab|setting|settings|page):/i.test(name);
            const isTypedInternal =
                /^(panel|modal|drawer|picker|form|tab|tabs|editor|item|dialog|button|popover|menu|table|card|chip|badge|banner|tooltip):/i.test(name) ||
                (!isExplicitTop && UI_INTERNAL_COMPONENT_RE.test(name));
            if (!isTypedInternal && (isExplicitTop || /(Scene|Settings?)$/.test(name))) {
                upsert(`ui:typed:${name}`, name, 'UI', uCov, 'UI', uFlag);
            }
        } else if (kind === 'event' || u.id.startsWith('event:')) {
            const parts = u.id.split(':');
            const name = parts[parts.length - 1];
            hasTypedCategory.SDK = true;
            upsert(`sdk:event:${u.id}`, name, 'SDK', uCov, normalizeSurfaceCode(u.surface) || 'WEB', uFlag);
        } else if (kind === 'sdk' || u.id.startsWith('sdk:')) {
            const parts = u.id.split(':');
            const sym = parts[parts.length - 1];
            const symLeaf = sym.split('.').pop();
            if (SDK_BOILERPLATE_METHODS.has(symLeaf) || /(Props|Options|Type|Kind|Matching|Internal)$/.test(sym)) continue;
            const sdkNorm = normalizeSurfaceCode(u.surface) || 'SDK';
            hasTypedCategory.SDK = true;
            upsert(`sdk:typed:${sdkNorm}:${sym}`, sym, 'SDK', uCov, sdkNorm, uFlag);
        }
    }

    // Include AST-shaped facts from `reach.facts` and `chapters` (catches YAML MCP tools & fact-only fixtures)
    for (const f of reach?.facts || []) {
        if (!f.repo || !f.path || !f.symbol) continue;
        if (
            isNonEntryInternalExecution({
                repo: f.repo,
                path: f.path,
                symbol: f.symbol,
                internalExecution: Boolean(f.internalExecution),
                visibility: f.visibility || null,
            })
        ) {
            continue;
        }
        const defId = `${f.repo}:${f.path}#${f.symbol}`;
        const fCov = Boolean((f.id && coveredFactKeys.has(f.id)) || (f.deweyCode && coveredFactKeys.has(f.deweyCode)));
        const fFlag = f.featureFlag || f.feature_flag || null;
        for (const s of f.surfaces || []) {
            const norm = normalizeSurfaceCode(s);
            const cat = mapSurfaceCodeToCategory(norm);
            if (cat && hasTypedCategory[cat]) continue;
            const rawSurf = norm === 'API' ? 'api' : norm === 'UI' ? 'ui' : norm === 'MCP' ? 'mcp' : norm ? `sdk:${norm.toLowerCase()}` : s;
            pushAstEntry(f.repo, f.path, f.symbol, rawSurf, defId, fCov, fFlag);
        }
    }
    for (const ch of chapters || []) {
        for (const sec of ch.sections || []) {
            (sec.refs || []).forEach((r, idx) => {
                if (r.claim_type === 'marketing' || !r.repo || !r.path || !r.symbol) return;
                if (
                    isNonEntryInternalExecution({
                        repo: r.repo,
                        path: r.path,
                        symbol: r.symbol,
                        internalExecution: Boolean(r.internal_execution || r.internalExecution),
                        visibility: r.visibility || null,
                    })
                ) {
                    return;
                }
                const refId = r.id || `${sec.key}#${idx + 1}`;
                let norm = normalizeSurfaceCode(r.surface);
                if (!norm && r.code) {
                    const dm = DEWEY_FACT_RE.exec(r.code);
                    if (dm) norm = normalizeSurfaceCode(dm[1]);
                }
                const cat = mapSurfaceCodeToCategory(norm);
                if (cat && hasTypedCategory[cat]) return;
                const defId = `${r.repo}:${r.path}#${r.symbol}`;
                const fCov = Boolean(coveredFactKeys.has(refId) || (r.code && coveredFactKeys.has(r.code)));
                const rFlag = r.feature_flag || r.featureFlag || null;
                const rawSurf = norm === 'API' ? 'api' : norm === 'UI' ? 'ui' : norm === 'MCP' ? 'mcp' : norm ? `sdk:${norm.toLowerCase()}` : (r.surface || '');
                pushAstEntry(r.repo, r.path, r.symbol, rawSurf, defId, fCov, rFlag);
            });
        }
    }

    // 3c. Extract DRF ViewSet / APIView endpoint actions & fallback ViewSet classes (public endpoints only)
    const viewSetMethodsByClass = new Map();
    const viewSetClassEntries = [];
    for (const e of astEntries) {
        if (e.surface !== 'api') continue;
        if (/(admin|models|serializers|test|tests|migrations)\b/i.test(e.path)) continue;
        const m = /^([A-Z][A-Za-z0-9_]*(?:ViewSet|APIView|View))(?:\.([A-Za-z0-9_]+))?$/.exec(e.symbol);
        if (!m) continue;
        const [, cls, meth] = m;
        if (/^(Base|Abstract|Internal)/.test(cls) || /(Mixin|Internal(?:ViewSet|APIView|View))$/.test(cls)) continue;
        const clsKey = `${e.fileKey}#${cls}`;
        if (!meth) {
            viewSetClassEntries.push({ ...e, cls, clsKey });
        } else if (!meth.startsWith('_') && !meth.startsWith('internal_') && !DRF_INTERNAL_METHODS.has(meth)) {
            const normMeth =
                meth === 'perform_create'
                    ? 'create'
                    : meth === 'perform_update'
                      ? 'update'
                      : meth === 'perform_destroy'
                        ? 'destroy'
                        : meth;
            if (!viewSetMethodsByClass.has(clsKey)) viewSetMethodsByClass.set(clsKey, new Set());
            viewSetMethodsByClass.get(clsKey).add(normMeth);
            const routeLabel = routeByDef.get(e.defId);
            upsert(`api:${cls}.${normMeth}`, routeLabel || `${cls}.${normMeth}`, 'API', e.factCovered || isDefCovered(e.defId), 'API', e.featureFlag);
        }
    }
    for (const ce of viewSetClassEntries) {
        if (!viewSetMethodsByClass.has(ce.clsKey) || viewSetMethodsByClass.get(ce.clsKey).size === 0) {
            const routeLabel = routeByDef.get(ce.defId);
            upsert(`api:${ce.cls}`, routeLabel || ce.cls, 'API', ce.factCovered || isDefCovered(ce.defId), 'API', ce.featureFlag);
        }
    }

    // 3d. Extract Rust/Node API handlers, MCP tools, top-level UI scenes/routes/settings, and SDK public methods/hooks/events
    const sdkMethodsByOwner = new Map();
    const sdkClassCandidates = [];

    for (const e of astEntries) {
        const cov = e.factCovered || isDefCovered(e.defId);
        const eFlag = e.featureFlag || null;
        const isFrontendSettingsFile = /^frontend\/src\/scenes\/settings\/.*\.tsx$/.test(e.path);
        if (e.surface === 'ui' || (!hasTypedCategory.UI && isFrontendSettingsFile)) {
            if (/\.(test|stories|spec)\./.test(e.path) || /\/(legacy|emptyState|icons?|skeletons?)\//i.test(e.path)) continue;
            const ext = e.path.endsWith('.tsx') ? '.tsx' : e.path.endsWith('.ts') ? '.ts' : '';
            if (!ext) continue;
            const stem = fileBasename(e.path, ext);
            const sceneCov = cov || isUiSceneOneHopCovered(e.repo, e.path, fileOneHopCov);

            // 1. Explicit PostHog SceneExport (`export const scene: SceneExport`)
            if (e.symbol === 'scene' && ext === '.tsx') {
                const k = canonicalUiSceneKey(e.path, stem);
                upsert(`ui:scene:${k}`, stem, 'UI', sceneCov, 'UI', eFlag);
                continue;
            }
            // 2. Top-level `*Scene` React page component
            if (ext === '.tsx' && /^[A-Z][A-Za-z0-9]*Scene$/.test(e.symbol) && !/^Legacy/.test(e.symbol)) {
                const k = canonicalUiSceneKey(e.path, e.symbol);
                upsert(`ui:scene:${k}`, e.symbol, 'UI', sceneCov, 'UI', eFlag);
                continue;
            }
            // 3. Kea `*SceneLogic` route/scene controller
            if (/^[a-z][A-Za-z0-9]*SceneLogic$/.test(e.symbol)) {
                const pascal = e.symbol[0].toUpperCase() + e.symbol.slice(1).replace(/Logic$/, '');
                const k = canonicalUiSceneKey(e.path, pascal);
                upsert(`ui:scene:${k}`, pascal, 'UI', cov || fileOneHopCov.has(e.fileKey), 'UI', eFlag);
                continue;
            }
            // 4. `manifest.tsx` explicit navigable URL route helpers (`manifest.urls.<route>`)
            if (/manifest\.tsx?$/.test(e.path) && /^manifest\.urls\.[A-Za-z0-9_]+$/.test(e.symbol)) {
                const routeName = e.symbol.split('.').pop();
                const k = canonicalUiSceneKey(e.path, routeName);
                upsert(`ui:scene:${k}`, routeName, 'UI', cov, 'UI', eFlag);
                continue;
            }
            // 5. Top-level `*Settings` / `*Setting` pages (excluding internal sub-components/panels/modals/viewers)
            const isSettingsDir = /(^|\/)(settings|scenes\/settings)\//i.test(e.path);
            if (
                ext === '.tsx' &&
                /^[A-Z][A-Za-z0-9]*Settings?$/.test(e.symbol) &&
                !UI_INTERNAL_COMPONENT_RE.test(e.symbol) &&
                !/\/LogsViewer\//.test(e.path) &&
                (isSettingsDir || e.symbol === stem)
            ) {
                const cleanSym = e.symbol.replace(/^Quill/, '');
                upsert(`ui:settings:${cleanSym.toLowerCase()}`, cleanSym, 'UI', cov || (e.symbol === stem && fileOneHopCov.has(e.fileKey)), 'UI', eFlag);
                continue;
            }
            continue;
        }
        if (e.surface === 'api') {
            if (e.path.startsWith('rust/') && !e.symbol.includes('.') && /(^export_[a-z0-9_]+_http$|_endpoint$|_handler$)/.test(e.symbol)) {
                upsert(`api:rust:${e.symbol}`, routeByDef.get(e.defId) || e.symbol, 'API', cov, 'API', eFlag);
            } else if (e.path.endsWith('cdp-api.ts') && PUBLIC_CDP_API_METHODS.has(e.symbol)) {
                upsert(`api:${e.symbol}`, routeByDef.get(e.defId) || e.symbol, 'API', cov, 'API', eFlag);
            }
        } else if (e.surface === 'mcp') {
            if (/mcp\/[^/]+\.ya?ml$/.test(e.path)) {
                if (e.symbol !== '<module>' && !e.symbol.startsWith('ui_apps.')) {
                    const toolName = e.symbol.replace(/^tools\./, '');
                    if (/^[a-z0-9][a-z0-9_-]*$/i.test(toolName)) {
                        upsert(`mcp:${toolName.toLowerCase()}`, toolName, 'MCP', cov, 'MCP', eFlag);
                    }
                }
            } else if (/services\/mcp\/src\/tools\/generated\/[^/]+\.ts$/.test(e.path)) {
                if (/^[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*$/.test(e.symbol) && !e.symbol.endsWith('Schema')) {
                    const toolName = camelToKebab(e.symbol);
                    upsert(`mcp:${toolName}`, toolName, 'MCP', cov, 'MCP', eFlag);
                }
            } else if (/max_tools\.py$/.test(e.path) && /^[A-Z][A-Za-z0-9]*Tool$/.test(e.symbol)) {
                upsert(`mcp:${e.symbol}`, e.symbol, 'MCP', cov, 'MCP', eFlag);
            }
        } else if (e.surface && e.surface.startsWith('sdk:')) {
            if (/(^|\/)(internal|_internal|bounds|sanitization|serialization|transport|utils|helpers|tests?|__tests__|specs?|examples?|android\/src\/main\/kotlin\/com\/posthog\/flutter|darwin\/|ios\/PosthogReactNativePlugin|packages\/react-native-plugin)/i.test(e.path)) {
                continue;
            }
            const base = fileBasename(e.path);
            if (base.startsWith('_') || /\.(test|spec)\./.test(base)) continue;
            if (/surveys\/(components|widgets)\//.test(e.path) || /external\/components\/(?!ConversationsWidget)/.test(e.path)) continue;
            if (e.symbol === '<release_manifest>' || e.symbol === '__all__') continue;
            const sdkTag = normalizeSurfaceCode(e.surface) || e.surface.replace(/^sdk:/, '').toUpperCase();
            if (e.symbol === '<module>') {
                if (e.path.endsWith('.php') && !/(Error|Warning|Status|Exception|Internal|Result)\.php$/.test(e.path)) {
                    const phpClass = fileBasename(e.path, '.php');
                    upsert(`sdk:${sdkTag}:${phpClass}`, phpClass, 'SDK', cov, sdkTag, eFlag);
                }
                continue;
            }
            if (/^[A-Z0-9_]+$/.test(e.symbol)) {
                if (/_EVENT$/.test(e.symbol)) upsert(`sdk:${sdkTag}:${e.symbol}`, e.symbol, 'SDK', cov, sdkTag, eFlag);
                continue;
            }
            const parts = e.symbol.split('.');
            if (parts.length > 2 && e.repo !== 'posthog-ruby' && e.repo !== 'posthog-elixir' && sdkTag !== 'EX') continue;
            const leaf = parts[parts.length - 1];
            const ownerParts = parts.slice(0, -1);
            const owner = ownerParts.length ? ownerParts.join('.') : null;
            if (leaf.startsWith('_') || ownerParts.some(p => !/^[A-Z]/.test(p))) continue;
            if (SDK_BOILERPLATE_METHODS.has(leaf) || SDK_INTERNAL_METHOD_RE.test(leaf) || (leaf === 'body' && e.path.endsWith('.swift'))) continue;
            const ownerLeaf = ownerParts.length ? ownerParts[ownerParts.length - 1] : null;
            if (ownerLeaf && SDK_INTERNAL_OWNER_RE.test(ownerLeaf) && (!/^PostHog/i.test(owner) || /(Internal|Mutation|Publisher)$/.test(ownerLeaf))) continue;
            if (!owner && SDK_INTERNAL_OWNER_RE.test(leaf)) continue;
            const isEntrypointFile =
                /(^|\/)(index|__init__|otel|captureAiEvent|captureAiGeneration)\.(ts|tsx|py|rb|go|ex)$/i.test(e.path) ||
                /\/entrypoints\//.test(e.path);
            const isHook = /^use[A-Z]/.test(leaf);
            const isClassMethod =
                Boolean(owner) && (e.repo === 'posthog-go' || e.repo === 'posthog-dotnet' ? /^[A-Z]/.test(leaf) : /^[a-z]/.test(leaf));
            const isEntryClass =
                !owner && /(Provider|Widget|Client|Analytics|Logger|Integration|Delegate|Listener|Processor|Appender|Surveys|Logs|Emails)$/.test(leaf);
            const isPublicEntryFn =
                !owner &&
                isEntrypointFile &&
                !SDK_HELPER_FN_RE.test(leaf) &&
                ((e.repo === 'posthog-go' && /^(New|With)[A-Z]/.test(leaf)) ||
                    (e.repo !== 'posthog-go' && /^[a-z][A-Za-z0-9_]*$/.test(leaf) && leaf.length > 3));
            if (isClassMethod) {
                const ownerKey = `${sdkTag}:${owner}`;
                if (!sdkMethodsByOwner.has(ownerKey)) sdkMethodsByOwner.set(ownerKey, new Set());
                sdkMethodsByOwner.get(ownerKey).add(leaf);
                upsert(`sdk:${sdkTag}:${e.symbol}`, e.symbol, 'SDK', cov, sdkTag, eFlag);
            } else if (isEntryClass) {
                sdkClassCandidates.push({ sdkTag, symbol: e.symbol, cov, featureFlag: eFlag });
            } else if (isHook || isPublicEntryFn) {
                upsert(`sdk:${sdkTag}:${e.symbol}`, e.symbol, 'SDK', cov, sdkTag, eFlag);
            }
        }
    }

    for (const c of sdkClassCandidates) {
        const ownerKey = `${c.sdkTag}:${c.symbol}`;
        if (!sdkMethodsByOwner.has(ownerKey) || sdkMethodsByOwner.get(ownerKey).size === 0 || /(Provider|Widget)$/.test(c.symbol)) {
            upsert(`sdk:${c.sdkTag}:${c.symbol}`, c.symbol, 'SDK', c.cov, c.sdkTag, c.featureFlag);
        }
    }

    // 3d-mcp-dedup: Collapse any unexpanded `confirmed_action` MCP tool entry when its canonical `-prepare` or `-execute` entry exists.
    for (const key of [...surfaces.keys()]) {
        if (!key.startsWith('mcp:')) continue;
        const m = /^mcp:(.+)-(?:prepare|execute)$/.exec(key);
        if (!m) continue;
        const baseKey = `mcp:${m[1]}`;
        const baseEntry = surfaces.get(baseKey);
        if (baseEntry) {
            const expandedEntry = surfaces.get(key);
            if (!expandedEntry.featureFlag && baseEntry.featureFlag) expandedEntry.featureFlag = baseEntry.featureFlag;
            surfaces.delete(baseKey);
        }
    }

    // 3e. Standalone HTTP routes mentioned in port / API claims outside DRF ViewSets
    if (!hasTypedCategory.API) {
        for (const sr of standaloneRoutes) {
            const normRoute = normalizeHttpRouteKey(sr.route);
            const cov =
                (sr.defKey && isDefCovered(sr.defKey)) ||
                coveredFactKeys.has(sr.refId) ||
                Boolean(sr.code && coveredFactKeys.has(sr.code));
            upsert(`api:route:${normRoute}`, sr.route, 'API', cov, 'API');
        }
    }

    // 3f. Fallback for minimal synthetic unit tests that omit file/symbol AST defs and only carry fact codes
    if (surfaces.size === 0 && unstructuredFactRefs.length > 0) {
        for (const u of unstructuredFactRefs) {
            const cat = mapSurfaceCodeToCategory(u.surfCode) || 'API';
            const cov = coveredFactKeys.has(u.refId) || Boolean(u.code && coveredFactKeys.has(u.code));
            upsert(`ref:${u.key}`, u.key, cat, cov, u.surfCode || cat);
        }
    }

    return [...surfaces.values()];
}

export function computeSurfaceCoverage(opts = {}) {
    const allItems = collectPublicSurfaceItems(opts);
    if (!allItems) return null;
    // Separate GA public surfaces from flag-gated surfaces so unreleased feature-flagged capabilities
    // stay inspectable in `flagGated` without inflating GA uncovered denominators.
    const gaItems = allItems.filter(s => !s.featureFlag);
    const flaggedItems = allItems.filter(s => Boolean(s.featureFlag));

    const byCategory = {};
    for (const cat of SURFACE_CATEGORIES) {
        const sub = gaItems.filter(s => s.category === cat);
        byCategory[cat] = {
            covered: sub.filter(s => s.covered).length,
            total: sub.length,
        };
    }

    const coveredSurfaces = gaItems.filter(s => s.covered).map(s => s.label);
    const uncoveredAll = gaItems.filter(s => !s.covered);
    // Interleave uncovered real entry points across API, MCP, UI, SDK for a representative hover tooltip sample
    const exampleRank = label => {
        if (/^Legacy/i.test(label)) return 3;
        if (/^[A-Z0-9_]+$/.test(label)) return 2;
        if (/^(GET|POST|PUT|PATCH|DELETE) /.test(label) || label.includes('.') || /(Scene|Settings?)$/.test(label) || /^[a-z0-9]+-[a-z0-9-]+$/.test(label)) return 0;
        return 1;
    };
    const sortUncov = list =>
        [...list].sort((a, b) => {
            const ra = exampleRank(a.label);
            const rb = exampleRank(b.label);
            return ra - rb || a.label.localeCompare(b.label);
        });
    const buckets = SURFACE_CATEGORIES.map(cat => sortUncov(uncoveredAll.filter(s => s.category === cat)));
    const uncoveredSample = [];
    for (let i = 0; uncoveredSample.length < 8; i++) {
        let added = false;
        for (const bucket of buckets) {
            if (i < bucket.length && uncoveredSample.length < 8) {
                uncoveredSample.push(bucket[i].label);
                added = true;
            }
        }
        if (!added) break;
    }

    const uncoveredSurfaces = uncoveredAll.map(s => s.label);
    const covered = coveredSurfaces.length;
    const total = gaItems.length;
    const result = {
        covered,
        total,
        pct: total ? Math.round((covered / total) * 100) : null,
        byCategory,
        uncoveredSample,
        coveredSurfaces,
        uncoveredSurfaces,
    };
    if (flaggedItems.length > 0) {
        const flagCov = flaggedItems.filter(s => s.covered).length;
        result.flagGated = {
            covered: flagCov,
            total: flaggedItems.length,
            pct: Math.round((flagCov / flaggedItems.length) * 100),
            surfaces: flaggedItems.map(s => ({
                label: s.label,
                category: s.category,
                surface: s.surfCode,
                featureFlag: s.featureFlag,
                covered: s.covered,
            })),
        };
    }
    return result;
}

/**
 * Attach per-surface `publicSurfaces` (`covered / total / pct`), `unitCoverage` (`covered / total / pct`
 * over direct + same-file + 1-hop units), and `uncoveredExamples` (3 to 4 concrete uncovered entry points
 * or `allCovered: true` when 100%) to each row of `bySurface`.
 */
export function enrichBySurfaceRows(bySurface, { reach = null, chapters = [], codesDoc = null, docsmapPages = null, docsMapped = true } = {}) {
    if (!Array.isArray(bySurface)) return [];
    if (!docsMapped) {
        return bySurface.map(s => ({ ...s, publicSurfaces: null, unitCoverage: null, uncoveredExamples: null }));
    }
    const items = collectPublicSurfaceItems({ reach, chapters, codesDoc, docsmapPages, docsMapped: true }) || [];
    const reachCodes = new Set(bySurface.map(s => normalizeSurfaceCode(s.surface)).filter(Boolean));
    const resolveCode = code => {
        if (code === 'NODE' && !reachCodes.has('NODE') && reachCodes.has('TS')) return 'TS';
        if (code === 'SQL' && !reachCodes.has('SQL') && reachCodes.has('API')) return 'API';
        return code;
    };
    const exampleRank = label => {
        if (/^Legacy/i.test(label)) return 3;
        if (/^[A-Z0-9_]+$/.test(label)) return 2;
        if (/^(GET|POST|PUT|PATCH|DELETE) /.test(label) || label.includes('.') || /(Scene|Settings?)$/.test(label) || /^[a-z0-9]+-[a-z0-9-]+$/.test(label)) return 0;
        return 1;
    };
    const sortUncov = list =>
        [...list].sort((a, b) => {
            const ra = exampleRank(a.label);
            const rb = exampleRank(b.label);
            return ra - rb || a.label.localeCompare(b.label);
        });

    const uncovUnitSymsBySurf = new Map();
    for (const u of reach?.units || []) {
        if (!u || u.outcome === 'excluded' || u.excludedReason || u.featureFlag || u.feature_flag || u.coverage === 'covered' || u.coverage === 'nearby' || u.covered === true) continue;
        const sc = normalizeSurfaceCode(u.surface);
        if (!sc || typeof u.id !== 'string') continue;
        const hashIdx = u.id.indexOf('#');
        const sym = hashIdx > 0 ? u.id.slice(hashIdx + 1) : u.id.replace(/^[a-z]+:(?:[a-z0-9_-]+:)?/i, '');
        if (!sym || sym === '<module>' || sym === '<release_manifest>') continue;
        if (!uncovUnitSymsBySurf.has(sc)) uncovUnitSymsBySurf.set(sc, []);
        const arr = uncovUnitSymsBySurf.get(sc);
        if (!arr.includes(sym)) arr.push(sym);
    }

    return bySurface.map(s => {
        const normCode = normalizeSurfaceCode(s.surface);
        const allSub = normCode ? items.filter(it => resolveCode(it.surfCode) === normCode) : [];
        const sub = allSub.filter(it => !it.featureFlag);
        const flaggedSub = allSub.filter(it => Boolean(it.featureFlag));
        const psTotal = sub.length;
        const psCovered = sub.filter(it => it.covered).length;
        const publicSurfaces = {
            covered: psCovered,
            total: psTotal,
            pct: psTotal ? Math.round((psCovered / psTotal) * 100) : null,
        };

        const unitTotal = typeof s.units?.total === 'number' ? s.units.total : 0;
        const unitCovered = Math.min(unitTotal, (s.units?.covered || 0) + (s.units?.nearby || 0));
        const unitCoverage = {
            covered: unitCovered,
            total: unitTotal,
            pct: unitTotal ? Math.round((unitCovered / unitTotal) * 100) : null,
        };

        const uncovEntries = sortUncov(sub.filter(it => !it.covered)).map(it => it.label);
        const fallbackUnits = psTotal === 0 && flaggedSub.length === 0 && unitCovered < unitTotal ? (uncovUnitSymsBySurf.get(normCode) || []) : [];
        const uncovAll = psTotal > 0 ? uncovEntries : fallbackUnits;
        const allCovered = psTotal > 0 ? psCovered >= psTotal : unitTotal > 0 && unitCovered >= unitTotal;

        const enrichedRow = {
            ...s,
            publicSurfaces,
            unitCoverage,
            uncoveredExamples: {
                allCovered,
                items: uncovAll.slice(0, 4),
                totalUncovered: uncovAll.length,
                fullSample: uncovAll.slice(0, 12),
            },
        };
        if (flaggedSub.length > 0) {
            enrichedRow.flagGatedSurfaces = {
                covered: flaggedSub.filter(it => it.covered).length,
                total: flaggedSub.length,
                items: flaggedSub.map(it => ({
                    label: it.label,
                    featureFlag: it.featureFlag,
                    covered: it.covered,
                })),
            };
        }
        return enrichedRow;
    });
}

/**
 * Deterministic Fact coverage (`cited facts / total checkable facts`).
 * Counts unique extracted user-facing `F` facts for the tool, and how many unique `F` facts
 * are cited by at least one live doc claim (`fresh` or `stale`) or explicitly covered via an editorial decision `D`.
 */
export function computeFactCoverage({ reach = null, chapters = [], codesDoc = null, docsmapPages = null, decisions = [], docsMapped = true } = {}) {
    if (!docsMapped) return null;

    const { retired, factCodes } = collectCodesDocFacts(codesDoc);
    const hasDeweyRegistry = factCodes.size > 0;
    const allFactKeys = new Set(factCodes);
    const idToFactKey = new Map();
    for (const c of factCodes) idToFactKey.set(c, c);

    const reachFactById = new Map((reach?.facts || []).filter(f => f.id).map(f => [f.id, f]));
    const decisionCoveredKeys = new Set();

    for (const ch of chapters || []) {
        for (const sec of ch.sections || []) {
            (sec.refs || []).forEach((r, idx) => {
                if (r.claim_type === 'marketing') return;
                const refId = r.id || `${sec.key}#${idx + 1}`;
                const composite = `${r.repo || ''}|${r.path || ''}|${r.symbol ?? ''}`;
                const rf = reachFactById.get(refId);
                let factKey = null;
                if (r.code && DEWEY_FACT_RE.test(r.code)) factKey = r.code;
                else if (rf?.deweyCode && DEWEY_FACT_RE.test(rf.deweyCode)) factKey = rf.deweyCode;
                else if (r.code) factKey = r.code;
                else if (!hasDeweyRegistry && (r.claim || rf || !reach?.factBasis)) {
                    factKey = rf?.id || (r.claim ? refId : composite);
                }
                if (!factKey || retired.has(factKey)) return;

                idToFactKey.set(refId, factKey);
                idToFactKey.set(factKey, factKey);
                idToFactKey.set(composite, factKey);
                if (!hasDeweyRegistry || DEWEY_FACT_RE.test(factKey)) {
                    allFactKeys.add(factKey);
                }
                const decCode = r.decision || r.covered_by_decision || r.coveredByDecision;
                if (typeof decCode === 'string' && (DEWEY_DECISION_RE.test(decCode) || decCode.includes('-D-'))) {
                    decisionCoveredKeys.add(factKey);
                }
            });
        }
    }

    for (const rf of reach?.facts || []) {
        const composite = `${rf.repo || ''}|${rf.path || ''}|${rf.symbol ?? ''}`;
        const existing = (rf.id && idToFactKey.get(rf.id)) || idToFactKey.get(composite);
        const factKey = (rf.deweyCode && DEWEY_FACT_RE.test(rf.deweyCode) ? rf.deweyCode : null) || existing || rf.id || composite;
        if (!factKey || retired.has(factKey)) continue;
        if (rf.id) idToFactKey.set(rf.id, factKey);
        if (rf.deweyCode) idToFactKey.set(rf.deweyCode, factKey);
        idToFactKey.set(composite, factKey);
        if (!hasDeweyRegistry || DEWEY_FACT_RE.test(factKey)) {
            allFactKeys.add(factKey);
        }
    }

    if (!allFactKeys.size && !reach && !docsmapPages) return null;

    const citedFactKeys = new Set();
    for (const k of decisionCoveredKeys) {
        if (allFactKeys.has(k)) citedFactKeys.add(k);
    }

    for (const d of decisions || []) {
        if (!d || typeof d !== 'object') continue;
        const coveredList = [...(d.facts || []), ...(d.covered_facts || []), ...(d.coveredFacts || [])];
        for (const fid of coveredList) {
            const fk = idToFactKey.get(fid) || fid;
            if (allFactKeys.has(fk)) {
                decisionCoveredKeys.add(fk);
                citedFactKeys.add(fk);
            }
        }
    }

    if (Array.isArray(docsmapPages)) {
        for (const page of docsmapPages) {
            if (page.live === false) continue;
            const items = page.pieces || page.bindings || [];
            for (const item of items) {
                if (!COVERING_CLAIM_STATES.has(item.state)) continue;
                for (const fid of item.facts || []) {
                    const fk = idToFactKey.get(fid) || fid;
                    if (allFactKeys.has(fk)) citedFactKeys.add(fk);
                }
            }
        }
    } else if (reach) {
        for (const rf of reach.facts || []) {
            if (rf.docsCovered === true || rf.covered === true) {
                const composite = `${rf.repo || ''}|${rf.path || ''}|${rf.symbol ?? ''}`;
                const fk = (rf.id && idToFactKey.get(rf.id)) || rf.deweyCode || idToFactKey.get(composite) || rf.id || composite;
                if (allFactKeys.has(fk)) citedFactKeys.add(fk);
            }
        }
    }

    const covered = citedFactKeys.size;
    const total = allFactKeys.size;
    return {
        covered,
        cited: covered,
        total,
        pct: total ? Math.round((covered / total) * 100) : null,
        decisionCovered: [...decisionCoveredKeys].filter(k => allFactKeys.has(k)).length,
    };
}

function requireField(cond, label, field) {
    if (!cond) throw new Error(`${label} is missing required field "${field}"`);
}

function requireMetric(m, label, field) {
    requireField(m && typeof m === 'object', label, field);
    for (const k of ['covered', 'total', 'pct']) {
        requireField(m[k] !== undefined && (m[k] === null ? k === 'pct' : typeof m[k] === 'number'), label, `${field}.${k}`);
    }
}

/**
 * Read `<docmapRoot>/data/<tool>.reach.json`. Returns null when the file does not exist.
 * Throws a clear error naming the field when the file exists but is malformed or lacks a field this code uses.
 * `coverage` may be null (the reach step wrote it without --bindings); when present it needs byUnit and byLines.
 */
export function readReachReport(tool, docmapRoot) {
    const file = path.join(docmapRoot, 'data', `${tool}.reach.json`);
    if (!fs.existsSync(file)) return null;
    const label = `${tool}.reach.json`;
    let reach;
    try {
        reach = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
        throw new Error(`${label} is not valid JSON: ${err.message}`);
    }
    requireField(reach && typeof reach === 'object' && !Array.isArray(reach), label, '(top-level object)');
    requireField(typeof reach.basis === 'string' && reach.basis, label, 'basis');
    requireField(reach.totals && typeof reach.totals === 'object', label, 'totals');
    for (const f of REACH_TOTAL_FIELDS) requireField(typeof reach.totals[f] === 'number', label, `totals.${f}`);
    requireField(Array.isArray(reach.units), label, 'units');
    reach.units.forEach((u, i) => requireField(u && typeof u === 'object' && 'outcome' in u, label, `units[${i}].outcome`));
    requireField(reach.coverage !== undefined, label, 'coverage');
    if (reach.coverage !== null) {
        requireField(typeof reach.coverage === 'object', label, 'coverage');
        requireMetric(reach.coverage.byUnit, label, 'coverage.byUnit');
        requireMetric(reach.coverage.byLines, label, 'coverage.byLines');
    }
    return reach;
}

/**
 * Map a reach report into the four fields the coverage JSON and the leaderboard carry.
 * A missing report (null) gives null for all four. A report written without --bindings
 * has no coverage, so the two coverage fields are null while the rest are filled.
 */
export function reachMetrics(reach) {
    if (!reach) {
        return { docsCoverageByUnit: null, docsCoverageByLines: null, codeWorthIndexing: null, unitOutcomes: null, reachDetail: null };
    }
    const pick = m => (m ? { covered: m.covered, total: m.total, pct: m.pct } : null);
    const t = reach.totals;
    const unitOutcomes = { mapped: 0, excluded: 0, unconnected: 0, unmapped: 0 };
    for (const u of reach.units) {
        if (u.outcome === 'mapped' || u.outcome === 'excluded' || u.outcome === 'unconnected') unitOutcomes[u.outcome]++;
        else unitOutcomes.unmapped++;
    }
    return {
        docsCoverageByUnit: pick(reach.coverage?.byUnit),
        docsCoverageByLines: pick(reach.coverage?.byLines),
        codeWorthIndexing: {
            lines: t.worthIndexingLines,
            inScopeLines: t.inScopeLines,
            underTheHoodLines: t.underTheHoodLines,
            unreachedSinkLines: t.unreachedSinkLines,
            basis: reach.basis,
        },
        unitOutcomes,
        // Optional fields the reach step adds over time. Each is null when the file does not carry it.
        reachDetail: {
            weaklyReachedLines: t.weaklyReachedLines ?? null,
            boundaryRoots: t.boundaryRoots ?? null,
            bindings: reach.bindings ?? null,
            byLinesBreakdown: reach.coverage?.byLines?.breakdown ?? null,
            byUnitBySymbol: reach.coverage?.byUnit?.bySymbol ?? null,
            byUnitByEdge: reach.coverage?.byUnit?.byEdge ?? null,
        },
    };
}

/**
 * Ranking: Docs accuracy (`fresh / checkable`) pct desc primary, then Public surfaces pct desc,
 * then Unit coverage pct desc.
 * Tools with mapped accuracy rank first; indexed tools whose docs are not mapped yet rank second;
 * unindexed tools with no data rank last. Ties fall back to name.
 */
export function rankTools(rows) {
    const hasAcc = r => typeof r.accuracy?.pct === 'number';
    const tier = r => (!r.hasData ? 2 : hasAcc(r) ? 0 : 1);
    const val = m => (typeof m?.pct === 'number' ? m.pct : -1);
    return [...rows].sort((a, b) => {
        const ta = tier(a);
        const tb = tier(b);
        if (ta !== tb) return ta - tb;
        if (ta < 2) {
            const d =
                val(b.accuracy) - val(a.accuracy) ||
                val(b.surfaceCoverage) - val(a.surfaceCoverage) ||
                val(b.docsCoverageByUnit) - val(a.docsCoverageByUnit);
            if (d) return d;
        }
        return a.name.localeCompare(b.name);
    });
}

/**
 * One leaderboard row per registered tool, ranked. A tool has data only when
 * `metricsBySlug` holds an entry for it; others carry no numbers at all.
 */
export function buildLeaderboard(registryTools, metricsBySlug) {
    const rows = registryTools.map(t => {
        const m = metricsBySlug[t.slug] || null;
        const base = {
            slug: t.slug,
            name: t.name,
            code: t.code || null,
            docs_path: t.docs_path ?? null,
            status: t.status ?? null,
            hasData: Boolean(m),
        };
        return m ? { ...base, ...m } : base;
    });
    return rankTools(rows);
}
