// End-to-end smoke test against `wrangler dev` + mock provider.
const BASE = 'http://127.0.0.1:8787';
const H = { Origin: 'http://localhost:4321', 'X-Jobstead-Client': 'smoke' + Date.now(), 'X-Jobstead-Consent': '1', 'Content-Type': 'application/json' };
async function chat(messages, { mode = 'chat', id = crypto.randomUUID(), headers = {} } = {}) {
  const r = await fetch(BASE + '/v1/chat', { method: 'POST', headers: { ...H, ...headers }, body: JSON.stringify({ request_id: id, mode, messages }) });
  if (!r.headers.get('content-type')?.includes('event-stream')) return { http: r.status, json: await r.json() };
  const raw = await r.text();
  const events = raw.split('\n\n').filter(Boolean).map((b) => ({ ev: /event: (\w+)/.exec(b)?.[1], data: JSON.parse(/data: (.*)/.exec(b)?.[1] ?? 'null') }));
  return { http: r.status, text: events.filter((e) => e.ev === 'text').map((e) => e.data.t).join(''), events };
}
const log = (name, x) => console.log('\n##', name, '\n', JSON.stringify(x, null, 1).slice(0, 900));

const m1 = [{ role: 'user', content: 'Should I apply? posting here' }];
const r1 = await chat(m1);
log('apply reply text', r1.text);
log('tags', r1.events.filter((e) => e.ev === 'tag').map((e) => e.data));
log('status', r1.events.find((e) => e.ev === 'status')?.data?.messages);

const asst1 = r1.text + r1.events.filter((e) => e.ev === 'tag').map((e) => e.data.raw).join('\n');
const m2 = [...m1, { role: 'assistant', content: asst1 }, { role: 'user', content: 'Yes, tailor my resume' }];
const id2 = crypto.randomUUID();
const r2 = await chat(m2, { id: id2 });
const tok = r2.events.find((e) => e.ev === 'tag' && e.data.feedback_token)?.data.feedback_token;
log('resume tags has token', !!tok);
log('status after 2', r2.events.find((e) => e.ev === 'status')?.data?.messages);

const r2b = await chat(m2, { id: id2 });
log('resend same id -> messages used unchanged', r2b.events.find((e) => e.ev === 'status')?.data?.messages);

const fb = await fetch(BASE + '/v1/feedback', { method: 'POST', headers: H, body: JSON.stringify({ token: tok, choice: 'applied' }) });
log('feedback', await fb.json());
const fb2 = await fetch(BASE + '/v1/feedback', { method: 'POST', headers: H, body: JSON.stringify({ token: tok, choice: 'skipped' }) });
log('feedback replay', await fb2.json());

const rf = await chat([{ role: 'user', content: 'please fail' }]);
log('provider fail', rf);
const rd = await chat([{ role: 'user', content: 'please drop' }]);
log('dropped', rd.events.map((e) => e.ev + ':' + JSON.stringify(e.data)).join(' | '));

const r3 = await chat([{ role: 'user', content: 'another role, skip it' }]);
log('3rd message status', r3.events.find((e) => e.ev === 'status')?.data?.messages);
const r4 = await chat([{ role: 'user', content: 'one more' }]);
log('4th message (limit 3)', r4);

const ex = await chat(m2, { mode: 'export' });
log('export after limit', { http: ex.http, len: ex.text?.length, last: ex.events?.at(-2) });
const ex2 = await chat(m2, { mode: 'export' });
log('second export after limit', ex2);

const noConsent = await fetch(BASE + '/v1/chat', { method: 'POST', headers: { ...H, 'X-Jobstead-Consent': '' }, body: '{}' });
log('no consent', [noConsent.status, await noConsent.json()]);
const byok = await fetch(BASE + '/v1/models', { method: 'POST', headers: { ...H, 'X-BYOK-Base': 'http://127.0.0.1:8799/v1', 'X-BYOK-Key': 'k' } });
log('byok local base rejected', [byok.status, await byok.json()]);
