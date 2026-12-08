import fs from 'node:fs';

const POSTHOG_WEBHOOKS = 'https://webhooks.us.posthog.com/public/webhooks/';

globalThis.fetch = async (url, init = {}) => {
  if (init.method !== 'POST' || !String(url).startsWith(POSTHOG_WEBHOOKS)) {
    throw new Error(`Unexpected fetch: ${init.method ?? 'GET'} ${url}`);
  }
  fs.writeFileSync(process.env.WEBHOOK_EVENT_FILE, init.body);
  return new Response(null, { status: 200 });
};
