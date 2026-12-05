import { execFile } from 'node:child_process';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { answerQuestion, listenWithoutTeachings, localGreeting } from './answer.js';
import { createGemini, GeminiError } from './gemini.js';
import { createLibrary } from './library.js';
import { createRetriever } from './retrieval.js';
import { presenceWindow } from './presence.js';
import { boundaryMessage, createSessionBoundary, localIntent, observedIntent } from './session-boundary.js';
import { normalizeName } from '../public/name-intent.js';

const project = dirname(dirname(fileURLToPath(import.meta.url)));
const publicRoutes = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/disclaimer', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/chat.js', ['chat.js', 'text/javascript; charset=utf-8']],
  ['/disclaimer.js', ['disclaimer.js', 'text/javascript; charset=utf-8']],
  ['/name-intent.js', ['name-intent.js', 'text/javascript; charset=utf-8']],
  ...['mission-logo.webp', 'maa-adya-kali.webp', 'inter-normal.woff2', 'cormorant-normal.woff2', 'cormorant-italic.woff2']
    .map((name) => ['/assets/' + name, ['assets/' + name, name.endsWith('.webp') ? 'image/webp' : 'font/woff2']]),
]);
const baseHeaders = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

async function readKey(root, hosted) {
  if (hosted) return (process.env.GEMINI_API_KEY || '').trim();
  const env = await readFile(join(root, '.env'), 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  return (parseEnv(env).GEMINI_API_KEY || process.env.GEMINI_API_KEY || '').trim();
}

function json(response, status, body) {
  response.writeHead(status, { ...baseHeaders, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

const acknowledgments = ['ai', 'judgment', 'transcripts', 'errors', 'responsibility'];
const acknowledgmentVersion = 1;
const ACCESS_MS = 12 * 60 * 60 * 1000;

async function readJson(request, maxBytes) {
  if (!/^application\/json(?:;|$)/iu.test(request.headers['content-type'] || '')) return null;
  if (Number(request.headers['content-length']) > maxBytes) { request.resume(); return null; }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) { request.resume(); return null; }
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { return null; }
}

async function readMessage(request) {
  const data = await readJson(request, 49152);
  const question = typeof data?.question === 'string' ? data.question.trim() : '';
  if (!question || question.length > 3000) return null;
  const history = Array.isArray(data.history) ? data.history.slice(-4)
    .filter((item) => typeof item === 'string').map((item) => item.trim().slice(0, 700)).filter(Boolean) : [];
  const name = typeof data.seekerName === 'string' ? data.seekerName.trim() : '';
  const seekerName = normalizeName(name);
  const dialogue = Array.isArray(data.dialogue) ? data.dialogue.slice(-8)
    .filter((turn) => ['user', 'maa'].includes(turn?.role) && typeof turn?.text === 'string')
    .map(({ role, text }) => ({ role, text: text.slice(0, 800) })) : [];
  const id = typeof data.id === 'string' && /^[a-z0-9-]{16,80}$/iu.test(data.id) ? data.id : '';
  return { question, history, dialogue, seekerName, continuity: data.continuity, id };
}

function signedTokens(secret = randomBytes(32), purpose = '') {
  const sign = (value) => createHmac('sha256', secret).update(purpose).update(value).digest();
  return {
    sign(state) {
      const payload = Buffer.from(JSON.stringify(state)).toString('base64url');
      return payload + '.' + sign(payload).toString('base64url');
    },
    read(token) {
      if (typeof token !== 'string' || token.length > 350) return undefined;
      const [payload, checksum, extra] = token.split('.');
      if (!payload || !checksum || extra !== undefined) return undefined;
      const received = Buffer.from(checksum, 'base64url');
      const expected = sign(payload);
      if (received.length !== expected.length || !timingSafeEqual(received, expected)) return undefined;
      try { return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); }
      catch { return undefined; }
    },
  };
}

function perAddressLimit() {
  let minute = -1;
  const counts = new Map();
  return (request, now) => {
    const current = Math.floor(now / 60000);
    if (minute !== current) { counts.clear(); minute = current; }
    const address = request.headers['x-real-ip'];
    const key = typeof address === 'string' && isIP(address) ? address : 'unknown';
    const count = counts.get(key) || 0;
    if (count >= 12 || (!count && counts.size >= 2048)) return (current + 1) * 60000;
    counts.set(key, count + 1);
    return 0;
  };
}

export function createChatServer({
  root = project, geminiFor = createGemini, availability = presenceWindow, hosted = false, clock = Date.now,
  publicHosts = [process.env.VERCEL_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL, ...(process.env.ADYA_PUBLIC_HOSTS || '').split(',')],
} = {}) {
  const library = createLibrary(join(root, 'transcripts'));
  const cache = hosted ? join(tmpdir(), 'adya-chat-cache') : join(root, '.adya-cache');
  const retrieve = createRetriever(join(cache, 'embedding-2-768.jsonl'));
  const secret = hosted ? process.env.ADYA_SESSION_SECRET : undefined;
  const tokens = signedTokens(secret);
  const accessTokens = signedTokens(secret, 'adya-acknowledgment\u0000');
  const boundary = createSessionBoundary(secret, hosted);
  const knownHosts = new Set(publicHosts.filter(Boolean).map((name) => name.trim().toLowerCase()));
  const exceeded = perAddressLimit();
  let active = 0;
  let restingUntil = 0;
  let quietMode = 'dhyana';
  const quietTime = (resumeAt = restingUntil, mode = quietMode) => ({ mode, resumeAt });
  return createServer(async (request, response) => {
    let reply = (status, body) => json(response, status, body);
    let streamStarted = false;
    function startStream() {
      if (streamStarted || !request.headers.accept?.includes('application/x-ndjson')) return;
      streamStarted = true;
      response.writeHead(200, { ...baseHeaders, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
      response.write(JSON.stringify({ type: 'received' }) + '\n');
      reply = (status, body) => response.end(JSON.stringify({ type: 'reply', status, ...body }) + '\n');
    }
    try {
      const host = (request.headers.host || '').toLowerCase();
      const addressAllowed = hosted ? knownHosts.has(host) : /^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/u.test(host);
      if (!addressAllowed) {
        return json(response, 403, { message: 'Open the chat on its assigned address.' });
      }
      const origin = (hosted ? 'https://' : 'http://') + host;
      const path = new URL(request.url, origin).pathname;
      if (path === '/api/presence' && request.method === 'GET') {
        const now = clock();
        const resumeAt = boundary.cutoff(boundary.read(request, now), now);
        return json(response, 200, {
          online: true, ...(restingUntil > Date.now() ? quietTime() : availability()),
          ...(resumeAt ? { sessionPause: { resumeAt } } : {}),
        });
      }
      if (path === '/api/status' && request.method === 'GET') {
        const [key, { files, issues }] = await Promise.all([readKey(root, hosted), library.read()]);
        return json(response, 200, { app: 'adya-kali-chat', hasKey: Boolean(key), transcripts: files.length, unreadable: issues.length });
      }
      if ((path === '/api/acknowledge' || path === '/api/chat') && request.method === 'POST') {
        if ((hosted || request.headers.origin) && request.headers.origin !== origin) {
          return json(response, 403, { message: 'Open the chat on its assigned address.' });
        }
      }
      if (path === '/api/acknowledge' && request.method === 'POST') {
        const data = await readJson(request, 1024);
        const checked = data?.acknowledgments;
        if (!Array.isArray(checked) || checked.length !== acknowledgments.length
          || !acknowledgments.every((item) => checked.includes(item))) {
          return json(response, 400, { message: 'Acknowledge all five points to continue.' });
        }
        return json(response, 200, {
          access: accessTokens.sign({ version: acknowledgmentVersion, origin, expires: clock() + ACCESS_MS, nonce: randomBytes(12).toString('base64url') }),
        });
      }
      if (path === '/api/chat' && request.method === 'POST') {
        const access = accessTokens.read(request.headers['x-adya-access']);
        if (access?.version !== acknowledgmentVersion || access.origin !== origin || access.expires <= clock()) {
          request.resume();
          return json(response, 428, { message: 'Acknowledge the disclaimer before chatting.' });
        }
        const message = await readMessage(request);
        if (!message) return json(response, 400, { message: 'Write a message of up to 3,000 characters.' });
        const { question, history, dialogue, continuity, seekerName, id } = message;
        const now = clock();
        const session = boundary.read(request, now);
        const intent = localIntent(question);
        if (intent === 'urgent') {
          startStream();
          return reply(200, { text: boundaryMessage(intent, question), mood: 'tender' });
        }
        const pausedUntil = boundary.cutoff(session, now);
        if (pausedUntil) return reply(423, { sessionPause: { resumeAt: pausedUntil } });

        function endOrRedirect(reason, state, closes = true) {
          const next = closes && !state.until ? boundary.park(state, now) : state;
          boundary.setCookie(response, next);
          startStream();
          return reply(200, {
            text: boundaryMessage(reason, question),
            mood: reason === 'repeat' ? 'firm' : 'steady',
            ...(next.until ? { sessionPause: { resumeAt: next.until } } : {}),
          });
        }

        if (intent === 'identity') {
          startStream();
          return reply(200, { text: boundaryMessage(intent, question), mood: 'steady' });
        }
        if (intent === 'authority' || intent === 'dependence' || intent === 'leave') {
          return endOrRedirect(intent, session);
        }
        if (restingUntil > Date.now()) return reply(429, quietTime());
        const away = availability();
        if (away) return reply(202, away);
        const limitedUntil = hosted ? exceeded(request, Date.now()) : 0;
        if (limitedUntil) return reply(429, quietTime(limitedUntil, 'dhyana'));
        const decision = boundary.evaluate(session, question, id, now);
        if (decision.kind === 'repeat') return endOrRedirect('repeat', decision.state, false);

        let started = false;
        function beginReply() {
          if (started) return;
          started = true;
          boundary.setCookie(response, decision.state);
          startStream();
        }
        function accepted(body) {
          beginReply();
          if (!decision.state.until) return reply(200, body);
          return reply(200, {
            ...body, text: body.text + '\n\n' + boundaryMessage('limit', question),
            sessionPause: { resumeAt: decision.state.until },
          });
        }

        const greeting = localGreeting(question);
        if (greeting) return accepted({ ...greeting, continuity: tokens.sign({ target: 'none', pressure: 0, warmth: 2 }) });
        const previous = tokens.read(continuity);
        const [key, source] = await Promise.all([readKey(root, hosted), library.read()]);
        if (!key || !source.passages.length) {
          const { state, ...listening } = listenWithoutTeachings(question, history, previous);
          return accepted({
            mode: 'listening',
            ...listening,
            teachingBlock: source.passages.length ? 'connection' : 'transcripts',
            continuity: tokens.sign(state ?? { target: 'none', pressure: 0, warmth: 2 }),
          });
        }
        if (active >= 3) return reply(429, quietTime(Date.now() + 12000, 'dhyana'));
        active++;
        try {
          let plannedIntent = 'ordinary';
          const { state, mood = 'steady', ...answer } = await answerQuestion({
            question, history, dialogue, seekerName, library: source, gemini: geminiFor(key), retrieve,
            keyTag: createHash('sha256').update(key).digest('hex').slice(0, 12),
            previous,
            onPlan(plan) {
              plannedIntent = observedIntent(plan, question, session.turns.length);
              if (plannedIntent !== 'ordinary') return { text: boundaryMessage(plannedIntent, question) };
              beginReply();
            },
          });
          if (plannedIntent !== 'ordinary') return endOrRedirect(plannedIntent, session);
          if (answer.text === boundaryMessage('urgent', question)) {
            startStream();
            return reply(200, { ...answer, mood: 'tender' });
          }
          return accepted({ ...answer, mood, continuity: tokens.sign(state ?? { target: 'none', pressure: 0, warmth: 2 }) });
        } finally {
          active--;
        }
      }
      const asset = publicRoutes.get(path);
      if (!hosted && asset && (request.method === 'GET' || request.method === 'HEAD')) {
        const [file, type] = asset;
        const bytes = await readFile(join(project, 'public', file));
        response.writeHead(200, {
          ...baseHeaders, 'Content-Type': type, 'Content-Length': bytes.length,
          'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=3600' : 'no-cache',
        });
        return response.end(request.method === 'HEAD' ? undefined : bytes);
      }
      return json(response, 404, { message: 'This page could not be found.' });
    } catch (error) {
      if (error instanceof GeminiError && error.status === 429) {
        const delay = Math.max(15000, error.retryAfterMs || 60000);
        if (Date.now() + delay > restingUntil) {
          restingUntil = Date.now() + delay;
          quietMode = delay > 120000 ? 'rest' : 'dhyana';
        }
        startStream();
        return reply(429, quietTime());
      }
      if (error instanceof GeminiError && [503, 504].includes(error.status)) {
        if (Date.now() + 18000 > restingUntil) {
          restingUntil = Date.now() + 18000;
          quietMode = 'rest';
        }
        startStream();
        return reply(429, quietTime());
      }
      if (error instanceof GeminiError && [400, 401, 403].includes(error.status)) {
        console.error('Gemini request:', error.status, error.message);
        return reply(503, { message: 'The reply was interrupted. Your message is still here.' });
      }
      console.error('Chat request:', error.name, error instanceof GeminiError ? error.status : error.code || '');
      return reply(502, { message: 'The reply was interrupted. Your question is still here.' });
    }
  });
}

async function start() {
  const host = '127.0.0.1';
  const port = Number(process.env.ADYA_CHAT_PORT || 4317);
  const address = 'http://' + host + ':' + port;
  const shouldOpen = process.argv.includes('--open');
  function openBrowser() {
    if (shouldOpen && process.platform === 'win32') execFile('rundll32.exe', ['url.dll,FileProtocolHandler', address]);
  }
  const server = createChatServer();
  server.once('error', async (error) => {
    if (error.code === 'EADDRINUSE') {
      try {
        const existing = await fetch(address + '/api/status', { signal: AbortSignal.timeout(2500) }).then((result) => result.json());
        if (existing.app === 'adya-kali-chat') {
          console.log('Adya Chat is already open at ' + address);
          openBrowser();
          return;
        }
      } catch { /* The port belongs to another application. */ }
    }
    console.error('Adya Chat could not open:', error.message);
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    console.log('Adya Chat is ready at ' + address);
    openBrowser();
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await start();
