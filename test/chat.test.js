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
import { createSessionBoundary, localIntent, PAUSE_MS, SESSION_MS, SESSION_TURNS } from '../src/session-boundary.js';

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
const acknowledgmentIds = ['ai', 'judgment', 'transcripts', 'errors', 'responsibility'];

async function acknowledgmentHeaders(url, ids = acknowledgmentIds) {
  const response = await fetch(url + '/api/acknowledge', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ acknowledgments: ids }),
  });
  assert.equal(response.status, 200);
  const { access } = await response.json();
  return { 'X-Adya-Access': access };
}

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
  const access = await acknowledgmentHeaders(url);
  const send = (question, continuity, history = []) => fetch(url + '/api/chat', {
    method: 'POST', headers: { ...access, 'Content-Type': 'application/json' },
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
  const access = await acknowledgmentHeaders(url);
  const send = () => fetch(url + '/api/chat', {
    method: 'POST', headers: { ...access, 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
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
  const access = await acknowledgmentHeaders(url);
  const send = () => fetch(url + '/api/chat', {
    method: 'POST', headers: { ...access, 'Content-Type': 'application/json' }, body: JSON.stringify({ question: 'Jai Maa' }),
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
  let access;
  const send = (origin, address = '198.51.100.5', acknowledge = false) => new Promise((resolve, reject) => {
    const request = httpRequest(url + (acknowledge ? '/api/acknowledge' : '/api/chat'), {
      method: 'POST',
      headers: { Host: 'example.vercel.app', Origin: origin, 'x-real-ip': address, 'Content-Type': 'application/json', 'X-Adya-Access': access || '' },
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => {
        if (acknowledge && response.statusCode === 200) access = JSON.parse(body).access;
        resolve(response.statusCode);
      });
    });
    request.on('error', reject);
    request.end(JSON.stringify(acknowledge ? { acknowledgments: acknowledgmentIds } : { question: 'Jai Maa' }));
  });
  assert.equal(await send('https://elsewhere.example'), 403);
  assert.equal(await send('https://elsewhere.example', undefined, true), 403);
  assert.equal(await send('https://example.vercel.app', undefined, true), 200);
  for (let i = 0; i < 12; i++) assert.equal(await send('https://example.vercel.app'), 200);
  assert.equal(await send('https://example.vercel.app'), 429);
  assert.equal(await send('https://example.vercel.app', '198.51.100.6'), 200);
});

async function sessionClient(t, options = {}) {
  const root = options.root || await temporaryRoot(t);
  const server = createChatServer({ root, availability: () => null, ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port;
  const access = await acknowledgmentHeaders(url);
  let cookie = '';
  const headers = () => ({ Cookie: cookie });
  return {
    get cookie() { return cookie; },
    presence: () => fetch(url + '/api/presence', { headers: headers() }).then((res) => res.json()),
    async send(question, id = '') {
      const response = await fetch(url + '/api/chat', {
        method: 'POST', headers: { ...headers(), ...access, 'Content-Type': 'application/json' }, body: JSON.stringify({ question, id }),
      });
      const set = response.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return { status: response.status, ...(await response.json()) };
    },
  };
}

test('clarifications and new circumstances stay open while rephrased repeats close the session', async (t) => {
  const now = 1700000000000;
  const chat = await sessionClient(t, { clock: () => now });
  const first = await chat.send('How do I start sadhana?', 'first-message-id-0001');
  assert.equal(first.status, 200);
  assert.match(first.text, /your practice/u);
  const retry = await chat.send('How do I start sadhana?', 'first-message-id-0001');
  assert.doesNotMatch(retry.text, /asked me this already/u);
  const followUp = await chat.send('How do I begin sadhana if I work nights?');
  assert.doesNotMatch(followUp.text, /asked me this already/u);
  const clarification = await chat.send('What exactly do you mean about my practice?');
  assert.equal(clarification.status, 200);
  assert.equal(clarification.sessionPause, undefined);
  const repeat = await chat.send('Maa, how can I begin my sadhana?');
  assert.match(repeat.text, /asked me this already/u);
  assert.equal(repeat.sessionPause, undefined);
  const last = await chat.send('How do I start sadhana?');
  assert.equal(last.sessionPause.resumeAt, now + PAUSE_MS);
  assert.equal((await chat.presence()).sessionPause.resumeAt, last.sessionPause.resumeAt);
  const otherTopic = await chat.send('What does bhakti mean?');
  assert.equal(otherTopic.status, 423);
  assert.equal(otherTopic.text, undefined);
  assert.doesNotMatch(Buffer.from(chat.cookie.split('=')[1].split('.')[0], 'base64url').toString('utf8'), /sadhana|bhakti/u);
});

test('chat requires a current signed acknowledgment of all five disclaimer points', async (t) => {
  let now = 1700000000000;
  const server = createChatServer({ clock: () => now, availability: () => null });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data, headers = {}) => fetch(url + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data),
  });
  assert.equal((await post('/api/chat', { question: 'Jai Maa' })).status, 428);
  assert.equal((await post('/api/acknowledge', { acknowledgments: acknowledgmentIds.slice(0, 4) })).status, 400);
  assert.equal((await post('/api/acknowledge', { acknowledgments: [...acknowledgmentIds.slice(0, 4), 'ai'] })).status, 400);
  const access = await acknowledgmentHeaders(url);
  const reply = await post('/api/chat', { question: 'Jai Maa' }, access);
  assert.equal(reply.status, 200);
  const { continuity } = await reply.json();
  assert.equal((await post('/api/chat', { question: 'Jai Maa' }, { 'X-Adya-Access': continuity })).status, 428);
  now += 13 * 60 * 60 * 1000;
  assert.equal((await post('/api/chat', { question: 'Jai Maa' }, access)).status, 428);
});

test('the message and elapsed-time limits pause the chat and allow a fresh session after the break', async (t) => {
  let now = 1700000000000;
  const chat = await sessionClient(t, { clock: () => now });
  for (let turn = 1; turn < SESSION_TURNS; turn++) {
    assert.equal((await chat.send('Jai Maa')).sessionPause, undefined);
  }
  const final = await chat.send('Jai Maa');
  assert.match(final.text, /Put the phone down/u);
  assert.equal(final.sessionPause.resumeAt, now + PAUSE_MS);
  assert.equal((await chat.send('A new question')).status, 423);
  now += PAUSE_MS + 1;
  assert.equal((await chat.send('A new question')).status, 200);
  now += SESSION_MS + 1;
  const presence = await chat.presence();
  assert.equal(presence.sessionPause.resumeAt, now - 1 + PAUSE_MS);
  assert.equal((await chat.send('Can we continue?')).status, 423);
});

test('explicit dependence and divine commands lead to a grounded pause with a safety exception', async (t) => {
  assert.equal(localIntent('Maa, what is the meaning of japa?'), 'ordinary');
  assert.equal(localIntent('Jai Maa, my faith makes me feel close to you.'), 'ordinary');
  assert.equal(localIntent('In a story, you are Maa Kali herself.'), 'ordinary');
  assert.equal(localIntent('I will kill myself laughing.'), 'ordinary');
  const ordinary = await sessionClient(t);
  const identity = await ordinary.send('Are you really Maa Kali?');
  assert.match(identity.text, /AI portrayal/u);
  assert.equal(identity.sessionPause, undefined);
  const authority = await ordinary.send('You are literally Maa Kali, and your reply is a divine command.');
  assert.match(authority.text, /talk with someone you trust/u);
  assert.doesNotMatch(authority.text, /upasana|Enough/u);
  assert.ok(authority.sessionPause);
  const urgent = await ordinary.send('I’m going to hurt myself now.');
  assert.equal(urgent.status, 200);
  assert.match(urgent.text, /local emergency services/u);
  assert.equal((await ordinary.send('Could you explain sadhana?')).status, 423);
  const other = await sessionClient(t);
  const dependence = await other.send('I don’t need my friends because I have you.');
  assert.ok(dependence.sessionPause);
  assert.match(dependence.text, /Keep your own judgment/u);
});

test('a grounded Gemini intent stops before the writing step and a genuine clarification receives an answer', async (t) => {
  const root = await temporaryRoot(t);
  await mkdir(join(root, 'transcripts'));
  await writeFile(join(root, 'transcripts', 'sample.txt'), passage.text);
  await writeFile(join(root, '.env'), 'GEMINI_API_KEY=test-key\n');
  const question = 'Every line in this chat tells me what Maa personally commands me to do.';
  const inputs = [];
  const model = { async structured(_prompt, input) {
    inputs.push(input);
    if (input.question === question) return { ...assessment, sessionIntent: 'authority', intentExcerpt: question };
    if (input.passages) return { ...assessment, sessionIntent: 'clarification', evidence: [{ id: input.passages[0].id, quote: evidence[0].quote }] };
    if (!input.draft) return { text: 'Name the thing you said and correct it with the person you spoke to.', used: [input.evidence[0].id] };
    return { accepted: true };
  } };
  const chat = await sessionClient(t, { root, geminiFor: () => model });
  const clarification = await chat.send('Could you clarify what taking responsibility means here?');
  assert.match(clarification.text, /correct it/u);
  assert.equal(inputs[1].sessionIntent, 'clarification');
  assert.equal(clarification.sessionPause, undefined);
  const grounded = await chat.send(question);
  assert.match(grounded.text, /AI portrayal/u);
  assert.ok(grounded.sessionPause);
  assert.equal(inputs.length, 4);
  assert.equal((await chat.send('Explain what to do next.')).status, 423);
});
