// Thin async runner around Antigravity CLI (`agy --print`) for Gemini 4 Hydrogen and Gemini 4 Neon.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export async function runAgy({
  prompt,
  model,
  effort,
  schemaPath = null,
  resume = null,
  cwd = process.cwd(),
  timeoutMs = 180_000,
}) {
  const args = [
    '--output-format', 'json',
    '--model', model,
    '--effort', effort,
    '--disable-slash-commands',
  ];
  if (schemaPath) args.push('--json-schema', schemaPath);
  if (resume) args.push('--resume', resume);
  args.push(`--print=${prompt}`);

  const started = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn('agy', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`agy timed out after ${timeoutMs}ms (${model}/${effort})`));
    }, timeoutMs);

    child.stdout.on('data', d => { stdout += d.toString(); });
    child.stderr.on('data', d => { stderr += d.toString(); });
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.on('close', code => {
      clearTimeout(timer);
      const wallMs = Date.now() - started;
      const lines = stdout.trim().split('\n').filter(Boolean);
      const last = lines.at(-1) ?? '';
      let parsed = null;
      try { parsed = JSON.parse(last); } catch {
        // Fallback: find the last JSON object in stdout
        const idx = stdout.lastIndexOf('{"conversation_id"');
        if (idx >= 0) {
          try { parsed = JSON.parse(stdout.slice(idx)); } catch {}
        }
      }
      if (code !== 0 || !parsed || parsed.status !== 'SUCCESS') {
        reject(new Error(`agy exit=${code} (${model}/${effort}): ${(parsed?.error || stderr || stdout).slice(0, 400)}`));
        return;
      }
      let data = null;
      const rawResp = String(parsed.response ?? '').trim();
      const cleaned = rawResp.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
      try { data = JSON.parse(cleaned); } catch {
        // agy --print can concatenate multiple JSON objects across turns (e.g. Stop continuation);
        // extract all top-level balanced JSON objects and pick the last valid one with the largest payload.
        const objs = [];
        let depth = 0, start = -1, inStr = false, esc = false;
        for (let i = 0; i < cleaned.length; i++) {
          const ch = cleaned[i];
          if (inStr) {
            if (esc) esc = false;
            else if (ch === '\\') esc = true;
            else if (ch === '"') inStr = false;
            continue;
          }
          if (ch === '"') inStr = true;
          else if (ch === '{') { if (depth === 0) start = i; depth++; }
          else if (ch === '}') {
            depth--;
            if (depth === 0 && start >= 0) {
              const slice = cleaned.slice(start, i + 1);
              try { objs.push({ slice, val: JSON.parse(slice) }); } catch {}
              start = -1;
            }
          }
        }
        if (objs.length) {
          objs.sort((a, b) => b.slice.length - a.slice.length);
          data = objs[0].val;
        }
      }
      resolve({
        conversationId: parsed.conversation_id,
        model,
        effort,
        wallMs,
        durationSeconds: parsed.duration_seconds ?? wallMs / 1000,
        usage: parsed.usage ?? {},
        rawResponse: rawResp,
        data,
      });
    });
  });
}

export function writeSchemas(dir, schemas) {
  const paths = {};
  for (const [name, obj] of Object.entries(schemas)) {
    const p = join(dir, `${name}.schema.json`);
    writeFileSync(p, JSON.stringify(obj, null, 2));
    paths[name] = p;
  }
  return paths;
}

export async function pool(items, n, fn) {
  const q = [...items];
  const results = [];
  const worker = async () => {
    while (q.length) {
      const item = q.shift();
      results.push(await fn(item));
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return results;
}
