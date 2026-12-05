import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { answerQuestion } from '../src/answer.js';
import { chooseEmotion, cleanDialogue, respondToConduct } from '../src/emotion.js';
import { createGemini, GeminiError } from '../src/gemini.js';
import { createLibrary } from '../src/library.js';
import { createRetriever } from '../src/retrieval.js';
import { createChatServer } from '../src/server.js';
import { nameIntent } from '../public/name-intent.js';
import { presenceWindow } from '../src/presence.js';

const passage = {
  id: 'fixture',
  file: 'Synthetic example.txt',
  locator: 'Passage 1',
  text: 'When you recognize dishonesty, take responsibility for what you said and correct it.',
};
const evidence = [{ id: passage.id, quote: 'take responsibility for what you said and correct it.' }];
const assessment = {
  coverage: 'direct', feeling: 'neutral', fragile: false, urgent: false,
  target: 'dishonesty', intensity: 1, movement: 'fresh', evidence,
};

async function temporaryRoot(t) {
  const root = await mkdtemp(join(tmpdir(), 'adya-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function answers(sequence) {
  const inputs = [];
  return {
    inputs,
    async structured(_prompt, input) {
      inputs.push(input);
      assert.ok(sequence.length, 'Only expected model calls are made');
      return sequence.shift();
    },
  };
}

function ask(gemini, extra) {
  return answerQuestion({
    question: 'Maa, what do I do about my dishonesty?',
    seekerName: 'Ananya',
    history: [],
    library: {},
    gemini,
    retrieve: async () => [passage],
    ...extra,
  });
}

test('the emotional arc grows firmer when the seeker defends the same wrong and softens at repair', () => {
  const first = chooseEmotion(assessment, true);
  assert.deepEqual(first.voice.beats, ['stillness', 'resolve', 'tenderness']);
  const second = chooseEmotion({ ...assessment, movement: 'resists' }, true, first.state);
  assert.deepEqual(second.voice.beats, ['resolve', 'anger', 'tenderness']);
  const third = chooseEmotion({ ...assessment, movement: 'resists' }, true, second.state);
  assert.equal(third.voice.intensity, 3);
  const repair = chooseEmotion({ ...assessment, movement: 'repair' }, true, third.state);
  assert.equal(repair.voice.intensity, 0);
  assert.equal(repair.state.warmth, 3);
  const grief = chooseEmotion({ ...assessment, feeling: 'grief', intensity: 3 }, true, third.state);
  assert.equal(grief.voice.beats[0], 'grief');
  assert.equal(grief.voice.beats.includes('anger'), false);
  assert.equal(chooseEmotion({ ...assessment, intensity: 3 }, false).voice.beats.includes('anger'), false);
});

test('a related teaching stays private and is expressed directly in ordinary dialogue', async () => {
  const model = answers([
    { ...assessment, coverage: 'related' },
    { text: 'Ananya, I hear you — start by correcting what you said.', used: [passage.id] },
    { accepted: true },
  ]);
  const reply = await ask(model);
  assert.equal(model.inputs[1].seekerName, 'Ananya');
  assert.equal(model.inputs[2].coverage, 'related');
  assert.equal(model.inputs[2].evidence[0].quote, evidence[0].quote);
  assert.doesNotMatch(reply.text, /\p{Dash}/u);
  assert.doesNotMatch(JSON.stringify(reply), /quote|source|fixture/iu);
  assert.equal(cleanDialogue('1–2 days'), '1 to 2 days');
});

test('Maa names explicit harm, grows sharper if it is defended and softens at accountability', () => {
  const firm = respondToConduct('I humiliated him and he deserved it.');
  assert.equal(firm.mood, 'firm');
  assert.match(firm.text, /I’m angry/u);
  const fierce = respondToConduct('He had it coming.', firm.state);
  assert.equal(fierce.state.pressure, 3);
  assert.match(fierce.text, /^Enough!/u);
  const repair = respondToConduct('I was wrong. I want to make it right.', fierce.state);
  assert.equal(repair.mood, 'tender');
  assert.doesNotMatch(repair.text, /angry/u);
  assert.equal(respondToConduct('If I hit him, what would you say?'), null);
});

test('defending harm to someone else stays firm even if the planner mislabels the speaker as distressed', () => {
  const previous = { target: 'dishonesty', pressure: 1, warmth: 1 };
  const signals = { ...assessment, feeling: 'distress', fragile: true, intensity: 2, movement: 'resists' };
  const defense = 'She deserved it. I don’t care that it hurt her.';
  const firm = chooseEmotion(signals, true, previous, defense);
  assert.equal(firm.mood, 'firm');
  assert.equal(firm.state.pressure, 3);
  assert.equal(chooseEmotion(signals, false, previous, defense).mood, 'tender');
  assert.equal(chooseEmotion(signals, true, previous, 'She deserved it, but I feel anxious about going home.').mood, 'tender');
});

test('a grounded but overly soft reply is rewritten once and verified again', async () => {
  const model = answers([
    { ...assessment, intensity: 2 },
    { text: 'I’m here to listen. What are you feeling?', used: [passage.id] },
    { accepted: false, toneTooSoft: true },
    { text: 'I am angry that you defended dishonesty. Take responsibility for what you said.', used: [passage.id] },
    { accepted: true, toneTooSoft: false },
  ]);
  const reply = await ask(model);
  assert.match(reply.text, /I am angry/u);
  assert.equal(reply.mood, 'firm');
  assert.equal(model.inputs.length, 5);
});

test('fake evidence, guru attribution and unverified teachings stay out of replies', async () => {
  const fakeQuote = answers([{ ...assessment, evidence: [{ id: passage.id, quote: 'It is always safe to invent rules.' }] }]);
  const attributed = answers([assessment, { text: 'Guruji said you must correct it.', used: [passage.id] }]);
  const invented = answers([assessment, { text: 'Perform this invented ritual.', used: [passage.id] }, { accepted: false }]);
  for (const model of [fakeQuote, attributed, invented]) {
    const reply = await ask(model);
    assert.match(reply.text, /Tell me a little more/u);
    assert.deepEqual(Object.keys(reply), ['text']);
  }
  assert.equal(fakeQuote.inputs.length, 1);
  assert.equal(attributed.inputs.length, 2);
  assert.equal(invented.inputs.length, 3);
});

test('transcripts keep their names, load from subfolders and refresh when added or removed', async (t) => {
  const root = await temporaryRoot(t);
  const library = createLibrary(root);
  assert.equal((await library.read()).passages.length, 0);
  await mkdir(join(root, 'notes'));
  await writeFile(join(root, 'Video 99 (original).txt'), 'Devotion and honesty belong together.');
  await writeFile(join(root, 'notes', 'Early Talk.srt'), '1\n00:01:00,000 --> 00:01:05,000\nCourage is different from bravado.\n');
  const index = await library.read();
  assert.deepEqual(index.files.sort(), ['Video 99 (original).txt', 'notes/Early Talk.srt']);
  assert.equal(index.rank('What is courage?')[0].passage.locator, '00:01:00');
  await rm(join(root, 'Video 99 (original).txt'));
  assert.equal((await library.read()).files.length, 1);
});

test('the HTTP chat activates without restart and carries emotion state between turns', async (t) => {
  const root = await temporaryRoot(t);
  await mkdir(join(root, 'transcripts'));
  let turn = 0;
  const observed = [];
  const geminiFor = (key) => {
    assert.equal(key, 'test-key');
    return {
      async structured(_prompt, input) {
        if (input.passages) {
          turn++;
          const source = input.passages[0];
          return { ...assessment, movement: ['fresh', 'resists', 'repair'][turn - 1],
            evidence: [{ id: source.id, quote: evidence[0].quote }] };
        }
        if (!input.draft) {
          observed.push(input.emotion);
          return { text: 'Put right what you said, my child.', used: [input.evidence[0].id] };
        }
        return { accepted: true };
      },
    };
  };
  const server = createChatServer({ root, geminiFor, availability: () => null });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port;
  const send = (question, continuity, history = []) => fetch(url + '/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, continuity, history }),
  });
  const listening = await send('Maa, I’m afraid.');
  assert.equal(listening.status, 200);
  assert.match((await listening.json()).text, /frightened you feel/u);
  const prayer = await (await send('Why to pray you', undefined, ['Maa, I’m scared. What do I do?'])).json();
  assert.equal(prayer.mode, 'awaiting-teachings');
  assert.equal(prayer.teachingBlock, 'transcripts');
  assert.match(prayer.text, /why you would pray to me/u);
  const clarification = await (await send('what', undefined, ['Maa, I’m scared. What do I do?', 'Why to pray you'])).json();
  assert.equal(clarification.mode, 'awaiting-teachings');
  assert.match(clarification.text, /your question about prayer/u);
  assert.doesNotMatch(clarification.text, /\?/u);
  await writeFile(join(root, '.env'), 'GEMINI_API_KEY=test-key\n');
  await writeFile(join(root, 'transcripts', 'original filename.txt'), passage.text);
  const first = await (await send('Maa, what can I do about my dishonesty?')).json();
  assert.deepEqual(Object.keys(first).sort(), ['continuity', 'mood', 'text']);
  const second = await (await send('I still think lying is fine.', first.continuity, ['What can I do about my dishonesty?'])).json();
  await send('I see it now. I will put it right.', second.continuity, ['I still think lying is fine.']);
  assert.deepEqual(observed.map(({ intensity }) => intensity), [1, 2, 0]);
  assert.equal((await fetch(url + '/.env')).status, 404);
  assert.equal((await fetch(url + '/transcripts/original%20filename.txt')).status, 404);
});

test('Gemini adapter reads generated output and leaves server side conversation storage off', async () => {
  const model = createGemini('test-key', async (url, request) => {
    assert.match(url, /\/v1beta\/interactions$/u);
    assert.equal(request.headers['x-goog-api-key'], 'test-key');
    const body = JSON.parse(request.body);
    assert.equal(body.store, false);
    assert.equal(body.tools, undefined);
    return Response.json({ status: 'completed', steps: [
      { type: 'thought', content: [{ type: 'text', text: 'ignored' }] },
      { type: 'model_output', content: [{ type: 'text', text: '{"accepted":true}' }] },
    ] });
  });
  assert.deepEqual(await model.structured('review', {}, { type: 'object' }), { accepted: true });
});

test('the semantic index adds relevant passages beyond the first word matches and reuses its cache', async (t) => {
  const root = await temporaryRoot(t);
  const cache = join(root, 'embeddings.jsonl');
  const retrieve = createRetriever(cache);
  const records = Array.from({ length: 23 }, (_, i) => ({ passage: {
    id: 'record-' + i, file: 'original ' + i + '.txt', text: i === 22 ? 'please seek company' : 'some other text',
  } }));
  const vector = (first) => [first, ...Array(767).fill(0)];
  const library = { rank: () => records };
  const embed = async (texts) => texts.map((text) => vector(Number(text.includes('please seek company') || text.startsWith('task: search result'))));
  const first = await retrieve(library, 'I feel isolated', [], { embed }, 'test');
  assert.equal(first[7].id, 'record-22');
  let cached = '';
  for (let attempt = 0; attempt < 25 && !cached.includes('record-22'); attempt++) {
    cached = await readFile(cache, 'utf8').catch(() => '');
    if (!cached.includes('record-22')) await delay(10);
  }
  assert.match(cached, /record-22/u);
  const second = await createRetriever(cache)(library, 'I feel isolated', [], {
    embed: async (texts) => {
      assert.equal(texts.length, 1);
      return [vector(1)];
    },
  }, 'test');
  assert.equal(second[7].id, 'record-22');
});

test('name onboarding recognizes introductions and invites confirmation only for name candidates', () => {
  assert.deepEqual(nameIntent('Maa, my name is Ananya. I’m scared.'), { kind: 'name', name: 'Ananya', message: 'I\u2019m scared.' });
  assert.deepEqual(nameIntent('Arjun'), { kind: 'confirm', name: 'Arjun' });
  assert.deepEqual(nameIntent('Not now'), { kind: 'skip' });
  assert.deepEqual(nameIntent('Maa, call me Lakshmi', { invite: false }), { kind: 'name', name: 'Lakshmi', message: '' });
  for (const text of ['I am very worried', 'I’m afraid', 'hello maa', 'What about bhakti?', 'I do not know', 'मुझे डर लगता है', 'എനിക്ക് പേടി ആണ്']) {
    assert.equal(nameIntent(text).kind, 'message', text);
  }
});

test('an upstream rate limit pauses replies and publishes quiet time without losing delivery', async (t) => {
  const root = await temporaryRoot(t);
  await mkdir(join(root, 'transcripts'));
  await writeFile(join(root, 'transcripts', 'original.txt'), passage.text);
  await writeFile(join(root, '.env'), 'GEMINI_API_KEY=test-key\n');
  let calls = 0;
  const geminiFor = () => ({
    async structured() {
      calls++;
      throw new GeminiError(429, 'RESOURCE_EXHAUSTED', 45000);
    },
  });
  const server = createChatServer({ root, geminiFor, availability: () => null });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port;
  const send = () => fetch(url + '/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
    body: JSON.stringify({ question: 'Tell me the first step.' }),
  });
  const response = await send();
  const events = (await response.text()).trim().split('\n').map(JSON.parse);
  assert.deepEqual(events[0], { type: 'received' });
  assert.equal(events[1].status, 429);
  assert.equal(events[1].mode, 'dhyana');
  const presence = await fetch(url + '/api/presence').then((result) => result.json());
  assert.equal(presence.resumeAt, events[1].resumeAt);
  assert.ok(presence.resumeAt > Date.now());
  assert.equal((await send()).status, 429);
  assert.equal(calls, 1);
});

test('presence reports a real return and defers new messages before they are processed', async (t) => {
  assert.equal(presenceWindow(4000), null);
  assert.deepEqual(presenceWindow(179000), { mode: 'away', lastSeenAt: 166000, resumeAt: 180000 });
  let away = { mode: 'away', lastSeenAt: Date.now() - 100, resumeAt: Date.now() + 1000 };
  const server = createChatServer({ availability: () => away });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port;
  const send = () => fetch(url + '/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: 'Jai Maa' }),
  });
  const deferred = await send();
  assert.equal(deferred.status, 202);
  assert.deepEqual(await deferred.json(), away);
  away = null;
  assert.equal((await send()).status, 200);
});

test('hosted chat requires its own HTTPS origin and limits requests per address', async (t) => {
  const server = createChatServer({ hosted: true, availability: () => null, publicHosts: ['example.vercel.app'] });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port;
  const send = (origin, address = '198.51.100.5') => new Promise((resolve, reject) => {
    const request = httpRequest(url + '/api/chat', {
      method: 'POST',
      headers: { Host: 'example.vercel.app', Origin: origin, 'x-real-ip': address, 'Content-Type': 'application/json' },
    }, (response) => {
      response.resume();
      response.on('end', () => resolve(response.statusCode));
    });
    request.on('error', reject);
    request.end(JSON.stringify({ question: 'Jai Maa' }));
  });
  assert.equal(await send('https://elsewhere.example'), 403);
  for (let i = 0; i < 12; i++) assert.equal(await send('https://example.vercel.app'), 200);
  assert.equal(await send('https://example.vercel.app'), 429);
  assert.equal(await send('https://example.vercel.app', '198.51.100.6'), 200);
});
