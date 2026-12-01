// Closed fact types, 10 typed platform ports, strict anti-bloat quote gates, and distinctive behavior-point sweep.

export const FACT_TYPES = [
  'fact',      // core outside-in behavior or outcome
  'schema',    // public request/response JSON keys, event property names, SDK method signatures, or exported enums
  'guard',     // auth, scope, permission, entitlement, opt-in, OS/SDK version check
  'input',     // payload/param/config shape or validation rule
  'limit',     // numeric bound, max/min, rate limit
  'default',   // default value or fallback
  'error',     // thrown error, HTTP error status, silent no-op
  'branch',    // conditional branch changing behavior or rendering
  'control',   // user-visible UI control (button, switch, input, link)
  'storage',   // DB/cache/localStorage/$set read or write artifact
  'schedule',  // periodic task, timer, cron
  'wiring',    // implicit framework hook, signal, delegate, decorator, mixin
  'port',      // cross-boundary seam (must include valid `port` object)
];

export const PORT_KINDS = [
  'http',
  'event',
  'store',
  'model_hook',
  'task',
  'query',
  'sdk_hook',
  'ui_nav',
  'mcp',
  'external',
];

export const PORT_DIRS = ['emit', 'handle', 'guard', 'write', 'read'];

const PORT_RULES = {
  http: {
    dirs: ['emit', 'handle', 'guard'],
    re: /^(GET|POST|PATCH|PUT|DELETE|OPTIONS|\*)\s+\/\S+$/i,
    hint: 'METHOD /path/{}/... (e.g. "POST /api/projects/{}/surveys" or "* /api/projects/*")',
  },
  event: {
    dirs: ['emit', 'handle'],
    re: /^[\w$ .-]{2,80}$/,
    hint: 'exact event name (e.g. "survey sent") or "*"',
  },
  store: {
    dirs: ['write', 'read'],
    re: /^(model|hypercache|redis|localStorage|sessionStorage|UserDefaults|SharedPreferences|person_prop|cache):[^\s]{2,120}$/,
    hint: '<kind>:<key> (e.g. "model:Survey", "hypercache:surveys", "person_prop:$survey_responded/{}")',
  },
  model_hook: {
    dirs: ['emit', 'handle'],
    re: /^[A-Z][A-Za-z0-9_]+:(pre_save|post_save|pre_delete|post_delete|m2m_changed)$/,
    hint: '<Model>:<signal> (e.g. "Survey:post_save", "Team:post_save")',
  },
  task: {
    dirs: ['emit', 'handle'],
    re: /^(beat:)?[a-zA-Z0-9_.-]{3,100}$/,
    hint: '<task_name> or beat:<schedule_key> (e.g. "update_team_surveys_cache")',
  },
  query: {
    dirs: ['emit', 'handle'],
    re: /^(hogql|clickhouse|sql):[^\s]{2,100}$/,
    hint: 'hogql:<runner_or_table> (e.g. "hogql:events", "hogql:execute_hogql_query")',
  },
  sdk_hook: {
    dirs: ['emit', 'handle'],
    re: /^[a-z0-9_-]+:[^\s]{2,100}$/,
    hint: '<sdk>:<hook_or_channel> (e.g. "posthog-js:onRemoteConfig", "posthog-js:loadExternalDependency")',
  },
  ui_nav: {
    dirs: ['emit', 'handle'],
    re: /^(route|panel|action|modal):[^\s]{2,120}$/,
    hint: 'route:<path>, panel:<name>, modal:<name>, or action:<logic>.<action>',
  },
  mcp: {
    dirs: ['emit', 'handle', 'guard'],
    re: /^(tool:[a-z0-9_-]+|\*)$/,
    hint: 'tool:<tool_name> or "*"',
  },
  external: {
    dirs: ['emit'],
    re: /^[a-z0-9_-]+:[^\s]{2,120}$/,
    hint: '<vendor>:<target> (e.g. "slack:chat.postMessage", "openai:chat.completions")',
  },
};

// Reject 1-token bare JSX tags or generic handler props that match multiple controls and game BP coverage.
const GENERIC_QUOTE_RE = /^(?:<[A-Z][A-Za-z0-9_]*|onChange=\{onChange\}|onClick=\{onClick\}|onSubmit=\{onSubmit\}|value=\{value\}|fullWidth|return|else\s*\{|\}\s*else\s*\{)$/;

function stripTrailingSlashes(str) {
  let end = str.length;
  while (end > 0 && str[end - 1] === '/') end--;
  return str.slice(0, end);
}

export function normalizePortKey(kind, key) {
  let s = String(key ?? '').trim();
  if (kind === 'http') {
    const m = /^(\S+)\s+(\S+)$/.exec(s);
    if (m) {
      const method = m[1].toUpperCase();
      const path = stripTrailingSlashes(
        m[2].replace(/\$?\{[^}]*\}|<[^>]*>|(?<=\/):[a-zA-Z0-9_]+/g, '{}')
      ) || '/';
      return `${method} ${path}`.toLowerCase();
    }
  }
  return stripTrailingSlashes(
    s
      .replace(/\$?\{[^}]*\}|<[^>]*>|(?<=\/):[a-zA-Z0-9_]+/g, '{}')
      .replace(/\s+/g, ' ')
  ).toLowerCase();
}

export function validatePort(p) {
  if (!p || typeof p !== 'object') return 'port object is required';
  const rule = PORT_RULES[p.kind];
  if (!rule) return `port.kind must be one of ${PORT_KINDS.join(', ')}`;
  if (!rule.dirs.includes(p.dir)) return `port.dir for ${p.kind} must be one of ${rule.dirs.join(', ')}`;
  const key = String(p.key ?? '').trim();
  if (!rule.re.test(key)) return `port.key ${JSON.stringify(key)} does not match ${p.kind} format: ${rule.hint}`;
  return null;
}

export function validateFact(f, defText, defLines = null) {
  if (!f || typeof f !== 'object') return 'fact must be an object';
  if (!FACT_TYPES.includes(f.type)) return `type must be one of ${FACT_TYPES.join(', ')}`;
  const claim = String(f.claim ?? '').trim();
  if (claim.length < 18) return 'claim must be at least 18 characters';
  const quote = String(f.quote ?? '');
  const trimmedQ = quote.trim();
  if (trimmedQ.length < 10) return 'quote must be at least 10 characters';
  if (quote.includes('\n')) return 'quote must be a single source line (no newline)';
  if (!defText.includes(quote)) return `quote is not an exact substring of the definition: ${JSON.stringify(quote.slice(0, 80))}`;
  if (GENERIC_QUOTE_RE.test(trimmedQ)) {
    return `quote ${JSON.stringify(trimmedQ)} is a generic 1-token tag/prop; quote a distinctive line (field name, label, handler, or condition)`;
  }
  if (defLines && trimmedQ.length < 24) {
    const matches = defLines.filter(([, text]) => text.includes(quote)).length;
    if (matches >= 3) {
      return `quote ${JSON.stringify(trimmedQ)} matches ${matches} different lines; quote a more distinctive line`;
    }
  }
  const ports = Array.isArray(f.ports) ? f.ports : (f.port ? [f.port] : []);
  if (f.type === 'port' && ports.length === 0) return 'type "port" requires a port object';
  for (const p of ports) {
    const perr = validatePort(p);
    if (perr) return perr;
  }
  return null;
}

// Distinctive behavior-point rules: land on meaningful field/label/guard/error/signal/storage/branch lines,
// never on bare `<LemonInput` or `onChange={onChange}`.
const BP_RULES = [
  { kind: 'schema', re: /\b(export\s+(?:const|enum|interface|type)\s+\w*Survey\w*|SurveyEventName|SurveyEventProperties|SurveyType|SurveyQuestionType|SurveyMatchType|SurveyQuestionBranchingType|getActiveMatchingSurveys|onActiveMatchingSurveysChanged|opt_out_useragent_filter|responseValues|urlMatchType|lowerBoundLabel|upperBoundLabel)\b/ },
  { kind: 'guard', re: /\b(permission|scope_object|assert_feature_flag|entitlement|AvailableFeature|has_feature|is_authenticated|PermissionDenied|Forbidden|Unauthorized|check_access|can_access|surveys_opt_in|require_|@permission|status=40[13]|StatusCode::UNAUTHORIZED|StatusCode::FORBIDDEN|extract_token|disableSurveys|cookielessMode)\b/ },
  { kind: 'error', re: /\b(raise\s+\w+|throw\s+new\s+\w+|ValidationError|Http404|Err\(|StatusCode::BAD_REQUEST|logger\.(?:error|warning|exception)|_handleSurveyLoadError)\b/ },
  { kind: 'limit', re: /\b(LIMIT\s+\{?\w|MAX_|MIN_|len\([^)]+\)\s*[<>]=?|\.length\s*[<>]=?|max_length|responses_limit)\b/ },
  { kind: 'event', re: /\b(capture\(|reportSurvey|SurveyEventName|'survey sent'|"survey sent"|'survey shown'|"survey shown"|'survey dismissed'|"survey dismissed")\b/ },
  { kind: 'wiring', re: /(@receiver\b|@action\b|@shared_task\b|post_save|post_delete|pre_save|pre_delete|\.delay\(|\.apply_async\(|TeamAndOrgViewSetMixin|AccessControlViewSetMixin|useActions\(|useValues\()/ },
  { kind: 'storage', re: /\b(hypercache|update_cache|get_cached_data|localStorage|sessionStorage|\.save\(|\.delete\(|super\(\)\.(?:create|destroy)|\.objects\.(?:create|update|get)|\$set\b)\b/ },
  { kind: 'control', re: /<Field\s+name=|disabledReason=|data-attr=|placeholder=|tooltip=|label="[^"]{2,}"|to=\{urls\./ },
  { kind: 'http', re: /\b(api\.(?:get|create|update|delete|patch|post)|fetch\(|hogFunctions|\/api\/|\/array\/|\/flags\/)\b/ },
  { kind: 'branch', re: /^\s*(if\s*\(|if\s+.+:|elif\s+|else\s+if\b|switch\s*\(|match\s+.+\{)/ },
];

export function sweepBehaviorPoints(defLines) {
  const points = [];
  for (const [line, text] of defLines) {
    const trimmed = text.trim();
    if (!trimmed || /^(import|from\s+\S+\s+import|use\s+)\b/.test(trimmed)) continue;
    // Keep deprecation annotations (@deprecated, #[deprecated], @Deprecated) even inside doc comments (RULE-47)
    if (/@deprecated\b|#\[deprecated|@Deprecated\b|deprecated=/i.test(text)) {
      points.push({ line, kind: 'guard', text: trimmed.slice(0, 140) });
      continue;
    }
    if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*')) continue;
    for (const r of BP_RULES) {
      if (r.re.test(text)) {
        points.push({ line, kind: r.kind, text: trimmed.slice(0, 140) });
        break;
      }
    }
  }
  return points;
}

export function scoreBehaviorPoints(defLines, points, facts) {
  const factLines = new Set();
  for (const f of facts) {
    // Only mark lines where the quote appears (max 2 matches to prevent any generic match inflation)
    const matched = [];
    for (const [line, text] of defLines) {
      if (text.includes(f.quote)) matched.push(line);
    }
    if (matched.length > 3) continue;
    for (const line of matched) {
      for (let d = -2; d <= 2; d++) factLines.add(line + d);
    }
  }
  const covered = [], missed = [];
  for (const p of points) {
    if (factLines.has(p.line)) covered.push(p);
    else missed.push(p);
  }
  return { total: points.length, covered: covered.length, missed, pct: points.length ? (100 * covered.length) / points.length : 100 };
}

/**
 * Audit Fix #1: determine whether a fact is a Stage 3 Connect candidate even if Hydrogen omitted `port`.
 * Any fact with `port`/`ports`, OR any `guard`/`wiring`/`storage`/`input` fact with a cross-boundary cue.
 */
const CONNECT_CUE_RE = /\b(TeamAndOrgViewSetMixin|AccessControlViewSetMixin|ModelViewSet|scope_object|extract_token|auth|Bearer|api_key|hypercache|surveys_hypercache|update_cache|get_cached_data|super\(\)\.destroy|post_save|post_delete|\.delay\(|capture\(|reloadFeatureFlags|\$set\b|execute_hogql_query|hogql|hog_function|hogFunction|slack|discord|webhook|loadExternalDependency|remote_config|remoteConfig|\/api\/|\/array\/|\/flags\/|api\.\w+\.|create_flag|update_flag|usage_report|survey sent|survey shown|survey dismissed)\b/i;

export function isConnectCandidate(f) {
  const ports = [];
  if (f.port) ports.push(f.port);
  if (Array.isArray(f.ports)) ports.push(...f.ports);
  if (ports.length > 0) {
    // Purely internal Kea/UI action/modal/panel wiring doesn't need Platform Port Connect unless it also has a cross-boundary cue
    const hasCrossBoundaryPort = ports.some(p => !(p.kind === 'ui_nav' && /^(action|modal|panel):/i.test(p.key)));
    if (hasCrossBoundaryPort) return true;
    return CONNECT_CUE_RE.test(`${f.claim} ${f.quote}`);
  }
  if (['guard', 'wiring', 'storage', 'input', 'fact', 'branch'].includes(f.type)) {
    return CONNECT_CUE_RE.test(`${f.claim} ${f.quote}`);
  }
  return false;
}

const PORT_ITEM_SCHEMA = {
  type: 'object',
  required: ['kind', 'dir', 'key'],
  properties: {
    kind: { type: 'string', enum: PORT_KINDS },
    dir: { type: 'string', enum: PORT_DIRS },
    key: { type: 'string' },
  },
};

export const BATCH_EXTRACT_JSON_SCHEMA = {
  type: 'object',
  required: ['facts'],
  properties: {
    facts: {
      type: 'array',
      items: {
        type: 'object',
        required: ['def', 'type', 'claim', 'quote'],
        properties: {
          def: { type: 'string' },
          type: { type: 'string', enum: FACT_TYPES },
          claim: { type: 'string' },
          quote: { type: 'string' },
          port: PORT_ITEM_SCHEMA,
          ports: { type: 'array', items: PORT_ITEM_SCHEMA },
        },
      },
    },
    no_behavior: {
      type: 'array',
      items: {
        type: 'object',
        required: ['def', 'why'],
        properties: {
          def: { type: 'string' },
          why: { type: 'string' },
        },
      },
    },
  },
};

export const CONNECT_JSON_SCHEMA = {
  type: 'object',
  required: ['links'],
  properties: {
    links: {
      type: 'array',
      items: {
        type: 'object',
        required: ['fact_id', 'decision', 'reason'],
        properties: {
          fact_id: { type: 'string' },
          decision: { type: 'string', enum: ['platform_port', 'internal_only', 'external', 'no_match'] },
          platform_port_ids: { type: 'array', items: { type: 'string' } },
          proof_quote: { type: 'string' },
          reason: { type: 'string' },
        },
      },
    },
  },
};

export const PROCEDURE_JSON_SCHEMA = {
  type: 'object',
  required: ['procedures'],
  properties: {
    procedures: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'goal', 'actor', 'entry', 'steps'],
        properties: {
          id: { type: 'string' },
          goal: { type: 'string' },
          actor: { type: 'string' },
          entry: { type: 'string' },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              required: ['text', 'facts'],
              properties: {
                text: { type: 'string' },
                facts: { type: 'array', items: { type: 'string' } },
                platform_seam: { type: 'string' },
              },
            },
          },
        },
      },
    },
  },
};
