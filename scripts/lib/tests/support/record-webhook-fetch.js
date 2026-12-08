import fs from 'node:fs';

const SCAN_EVENTS_WEBHOOK =
  'https://webhooks.us.posthog.com/public/webhooks/019a7a81-7961-0000-d3e3-b5f34cc2a32b';

globalThis.fetch = async (url, init = {}) => {
  if (init.method !== 'POST' || String(url) !== SCAN_EVENTS_WEBHOOK) {
    throw new Error(`Unexpected fetch: ${init.method ?? 'GET'} ${url}`);
  }
  fs.writeFileSync(process.env.WEBHOOK_EVENT_FILE, init.body);
  return new Response(null, { status: 200 });
};
