import fs from 'node:fs';

const SCAN_EVENTS_WEBHOOK =
  'https://webhooks.us.posthog.com/public/webhooks/019a7a81-7961-0000-d3e3-b5f34cc2a32b';

function headerOf(init, name) {
  return new Headers(init.headers).get(name);
}

function isJsonPost(init) {
  const mediaType = headerOf(init, 'content-type')?.split(';')[0].trim();
  return init.method === 'POST' && mediaType === 'application/json';
}

function recordScanEvent(init) {
  fs.writeFileSync(process.env.WEBHOOK_EVENT_FILE, init.body);
  return new Response(null, { status: 200 });
}

function isMessagesRequest(init) {
  try {
    const { model, max_tokens: maxTokens, messages } = JSON.parse(init.body);
    return (
      typeof model === 'string' &&
      Number.isInteger(maxTokens) &&
      Array.isArray(messages) &&
      messages.length > 0 &&
      messages.every(({ role, content }) => role === 'user' && typeof content === 'string')
    );
  } catch {
    return false;
  }
}

function answerTriage() {
  const verdicts = [
    { index: 0, verdict: process.env.TRIAGE_VERDICT, reason: 'Canned verdict from the test gateway.' },
  ];
  return Response.json({
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-4-5',
    content: [{ type: 'text', text: JSON.stringify(verdicts) }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  });
}

globalThis.fetch = async (input, init = {}) => {
  const url = String(input instanceof Request ? input.url : input);
  if (isJsonPost(init) && url === SCAN_EVENTS_WEBHOOK) {
    return recordScanEvent(init);
  }
  const triageUrl = process.env.ANTHROPIC_BASE_URL && `${process.env.ANTHROPIC_BASE_URL}/v1/messages`;
  if (isJsonPost(init) && url === triageUrl && headerOf(init, 'authorization') === 'Bearer test-token' && isMessagesRequest(init)) {
    return answerTriage();
  }
  throw new Error(`Unexpected fetch: ${init.method ?? 'GET'} ${url}`);
};
