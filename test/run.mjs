// Runs the workflows in a real n8n against a fake CRM and a fake chat.
//   npm test
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFake } from './fake.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = path.join(root, '.test');
const n8n = process.env.N8N_BIN ?? path.join(root, 'node_modules', 'n8n', 'bin', 'n8n');
const KEY = 'test-key';
const LEAD_URL = 'http://127.0.0.1:5898/webhook/lead';

const env = {
  ...process.env,
  N8N_USER_FOLDER: work,
  N8N_PORT: '5898',
  N8N_LISTEN_ADDRESS: '127.0.0.1',
  N8N_RUNNERS_BROKER_PORT: '5896',
  N8N_ENCRYPTION_KEY: 'only-for-the-test',
  N8N_DIAGNOSTICS_ENABLED: 'false',
  N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
  N8N_TEMPLATES_ENABLED: 'false',
  N8N_PERSONALIZATION_ENABLED: 'false',
};
const cli = args => {
  const run = spawnSync(process.execPath, [n8n, ...args], { env, encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`n8n ${args[0]} failed:\n${run.stdout}\n${run.stderr}`);
};

fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(path.join(work, 'workflows'), { recursive: true });

// The test changes two triggers in its own copy: "every 10 minutes" becomes "every 5 seconds",
// and the setup starts from a web address, because nobody is there to click "Execute workflow".
const ids = {};
for (const file of fs.readdirSync(path.join(root, 'workflows'))) {
  const workflow = JSON.parse(fs.readFileSync(path.join(root, 'workflows', file), 'utf8'));
  ids[file[0]] = workflow.id;
  for (const node of workflow.nodes) {
    if (node.type.endsWith('.scheduleTrigger')) node.parameters.rule.interval = [{ field: 'seconds', secondsInterval: 5 }];
    if (node.type.endsWith('.manualTrigger'))
      Object.assign(node, { type: 'n8n-nodes-base.webhook', typeVersion: 2.1, webhookId: 'test-setup', parameters: { path: 'setup', responseMode: 'lastNode', options: {} } });
  }
  fs.writeFileSync(path.join(work, 'workflows', file), JSON.stringify(workflow));
}
fs.writeFileSync(path.join(work, 'credentials.json'), JSON.stringify([
  { id: 'leadFormKey00001', name: 'Lead form key', type: 'httpHeaderAuth', data: { name: 'X-Lead-Key', value: KEY } },
]));

console.log('Preparing n8n (about a minute) ...');
cli(['import:credentials', `--input=${path.join(work, 'credentials.json')}`]);
cli(['import:workflow', '--separate', `--input=${path.join(work, 'workflows')}`]);
for (const n of [3, 2, 5, 1, 4, 6]) cli(['publish:workflow', `--id=${ids[n]}`]);

const { state, close } = await startFake(5899);
const log = fs.openSync(path.join(work, 'n8n.log'), 'w');
const server = spawn(process.execPath, [n8n, 'start'], { env, stdio: ['ignore', log, log] });

const until = async (what, check, seconds = 30) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await new Promise(r => setTimeout(r, 200)))
    if (await check()) return;
  throw new Error(`waited ${seconds} s for: ${what}`);
};
const send = async (lead, key = KEY) => {
  const res = await fetch(LEAD_URL, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Lead-Key': key }, body: JSON.stringify(lead) });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const reset = () => Object.assign(state, { contacts: [], messages: [], crmFailures: 0, crmCalls: 0 });
const inChannel = channel => state.messages.filter(m => m.channel === channel);

const hot = { email: 'Ann@Northwind.example', name: 'Ann', budget: 8000, message: 'Our order import breaks every night and the shop opens at 8. We need this fixed this week, please call.' };
const normal = { email: 'bob@gmail.com', name: 'Bob', budget: 300, message: 'How much is a small website?' };

let failed = 0;
const test = async (name, run) => {
  reset();
  try { await run(); console.log(`ok    ${name}`); }
  catch (error) { failed++; console.log(`FAIL  ${name}\n      ${error.message}`); }
};

try {
  await until('n8n is up', async () => (await fetch('http://127.0.0.1:5898/healthz').catch(() => null))?.ok, 120);
  await until('the form address answers', async () => (await send({}).catch(() => null))?.status === 400, 60);

  await test('CRM down and no table to save in: the sender sees an error and the team gets an alert', async () => {
    state.crmFailures = -1;
    assert.equal((await send(normal)).status, 500);
    await until('an alert', () => inChannel('alerts').some(m => m.text.includes('Save for later')));
  });

  assert.equal((await fetch('http://127.0.0.1:5898/webhook/setup')).status, 200);

  await test('a hot lead is in the CRM and sales gets one message', async () => {
    assert.deepEqual(await send(hot), { status: 200, body: { status: 'received' } });
    assert.equal(state.contacts.length, 1);
    assert.equal(state.contacts[0].email, 'ann@northwind.example');
    assert.equal(state.contacts[0].rating, 'hot');
    assert.equal(inChannel('sales').length, 1);
  });
  await test('a normal lead is in the CRM and nobody is disturbed', async () => {
    assert.equal((await send(normal)).status, 200);
    assert.equal(state.contacts[0].rating, 'normal');
    assert.equal(state.messages.length, 0);
  });
  await test('junk gets a friendly answer and never reaches the CRM', async () => {
    for (const junk of [{ website_url: 'x' }, { email: 'a@mailinator.com' }, { message: 'http://a http://b http://c' }])
      assert.deepEqual(await send({ ...hot, ...junk }), { status: 200, body: { status: 'received' } });
    assert.equal(state.crmCalls, 0);
  });
  await test('a missing name or a broken address gets 400 and the reason', async () => {
    assert.deepEqual(await send({ ...hot, email: 'ann@' }), { status: 400, body: { status: 'invalid', reason: 'email' } });
    assert.deepEqual(await send({ ...hot, name: ' ' }), { status: 400, body: { status: 'invalid', reason: 'name' } });
    assert.equal(state.crmCalls, 0);
  });
  await test('without the right key nothing happens', async () => {
    assert.equal((await send(hot, 'wrong')).status, 403);
    assert.equal(state.crmCalls, 0);
  });
  await test('the same lead twice: one contact, one message', async () => {
    await send(hot);
    assert.equal((await send(hot)).status, 200);
    assert.equal(state.contacts.length, 1);
    assert.equal(inChannel('sales').length, 1);
  });
  await test('a double click (two at the same moment): one contact, one message', async () => {
    const answers = await Promise.all([send(hot), send(hot)]);
    assert.deepEqual(answers.map(a => a.status), [200, 200]);
    assert.equal(state.contacts.length, 1);
    assert.equal(inChannel('sales').length, 1);
  });
  await test('the CRM fails twice: the workflow tries again and the sender notices nothing', async () => {
    state.crmFailures = 2;
    assert.equal((await send(hot)).status, 200);
    assert.equal(state.contacts.length, 1);
  });
  await test('the CRM is down: the lead is saved, the team is told, and it arrives later by itself', async () => {
    state.crmFailures = -1;
    assert.deepEqual(await send(hot), { status: 202, body: { status: 'received' } });
    await until('a warning', () => inChannel('alerts').some(m => m.text.includes('ann@northwind.example')));
    assert.equal(state.contacts.length, 0);
    state.crmFailures = 0;
    await until('the saved lead', () => state.contacts.length === 1);
    await until('the message for sales', () => inChannel('sales').length === 1);
    state.crmCalls = 0;
    await new Promise(r => setTimeout(r, 11_000)); // two more rounds: the lead must be gone from the table
    assert.equal(state.crmCalls, 0);
  });
  await test('text from a stranger cannot ring the whole channel', async () => {
    await send({ ...hot, name: '<!channel>' });
    await until('a message', () => inChannel('sales').length === 1);
    assert.ok(!inChannel('sales')[0].text.includes('<!channel>'));
    assert.ok(inChannel('sales')[0].text.includes('&lt;!channel&gt;'));
  });
} catch (error) {
  failed++;
  console.log(`FAIL  ${error.message}`);
} finally {
  server.kill();
  close();
}
console.log(failed ? `\n${failed} failed. Log: ${path.join(work, 'n8n.log')}` : '\nAll passed.');
process.exit(failed ? 1 : 0);
