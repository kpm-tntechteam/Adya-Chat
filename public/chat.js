import { nameIntent, normalizeName } from './name-intent.js';
import { chatAccess, showDisclaimer } from './disclaimer.js';

const byId = (id) => document.getElementById(id);
const chat = byId('maa-chat');
const messages = byId('messages');
const thread = byId('thread');
const composer = byId('message');
const sendButton = byId('send');
const suggestions = byId('suggestions');
const jumpButton = byId('jump-latest');
const menu = byId('chat-menu');
const menuButton = byId('toggle-chat-menu');
const resetDialog = byId('reset-dialog');
const aboutDialog = byId('about-dialog');
const wallpaper = thread.closest('.chat-wallpaper');
const pointerMotion = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
const storageKey = 'adya.chat.v1';
const boundaryKey = 'adya.chat.pauseUntil';
const started = Date.now();
const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const messageTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

let entries = [];
let profile = { name: '', asked: false };
let greetingName = '';
let candidate = null;
let motionPaused = false;
let phase = 'idle';
let connection = 'connecting';
let lastSeen = 0;
let quiet = null;
let quietTimer;
let sessionPause = null;
let sessionTimer;
let deliveryPending = false;
let presenceRequest = 0;
let teachingBlock = '';
let profileTrigger;

function load() {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) || '{}');
    if (Array.isArray(stored.entries)) {
      for (const entry of stored.entries.slice(-100)) {
        if (entry?.role === 'notice') {
          const previous = entries.at(-1);
          if (previous?.role === 'user' && previous.text === entry.question) previous.state = 'unsent';
          continue;
        }
        if (!['user', 'maa'].includes(entry?.role) || typeof entry.text !== 'string' || !Number.isFinite(entry.time)) continue;
        if (entry.role === 'user') {
          if (entry.state === 'held') entry.state = 'held';
          else if (entry.state === 'read' || entry.delivered === true) entry.state = 'read';
          else if (['queued', 'resting', 'sending', 'delivered'].includes(entry.state)) entry.state = 'queued';
          else entry.state = 'unsent';
        }
        entries.push(entry);
      }
    }
    if (stored.profile) profile = { name: normalizeName(stored.profile.name || ''), asked: stored.profile.asked === true };
    else profile.asked = stored.nameReady === true && !stored.seekerName;
    greetingName = normalizeName(stored.greetingName || '');
    if (stored.candidate?.name && typeof stored.candidate.text === 'string' && entries.at(-2)?.text === stored.candidate.text) {
      candidate = { name: normalizeName(stored.candidate.name), text: stored.candidate.text };
      if (!candidate.name) candidate = null;
    }
    composer.value = typeof stored.draft === 'string' ? stored.draft : '';
    motionPaused = stored.motionPaused === true;
    lastSeen = Number.isFinite(stored.lastSeen) ? stored.lastSeen : 0;
    quiet = stored.quiet?.resumeAt > Date.now() ? stored.quiet : null;
    const pauseUntil = Number(localStorage.getItem(boundaryKey));
    sessionPause = pauseUntil > Date.now() ? { resumeAt: pauseUntil } : null;
    teachingBlock = entries.findLast((entry) => entry.mode === 'awaiting-teachings')?.teachingBlock || '';
  } catch { /* A fresh conversation is available when browser storage is unavailable. */ }
}

function save() {
  try {
    localStorage.setItem(storageKey, JSON.stringify({
      entries: entries.slice(-100), draft: composer.value, motionPaused, profile, greetingName, candidate, lastSeen, quiet,
    }));
  } catch { /* The open conversation remains usable. */ }
}

function elem(tag, classes, value) {
  const element = document.createElement(tag);
  if (classes) element.className = classes;
  if (value !== undefined) element.textContent = value;
  return element;
}

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}

function avatar() {
  const img = elem('img', 'avatar');
  img.src = '/assets/maa-adya-kali.webp';
  img.alt = '';
  img.width = 32;
  img.height = 32;
  return img;
}

function dayLabel(date) {
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return 'Today';
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  return date.toDateString() === yesterday.toDateString() ? 'Yesterday' : fullDate.format(date);
}

function awayLabel(timestamp = lastSeen) {
  if (!timestamp) return 'Reconnecting…';
  const seen = new Date(timestamp);
  return 'last seen ' + dayLabel(seen).toLowerCase() + ' at ' + messageTime.format(seen);
}

function isQuiet() {
  return quiet?.resumeAt > Date.now();
}

function isSessionPaused() {
  return sessionPause?.resumeAt > Date.now();
}

function waitingCard() {
  const notice = elem('div', 'waiting-card is-waiting');
  const motif = elem('div', 'waiting-motif');
  motif.setAttribute('aria-hidden', 'true');
  motif.append(icon('lotus'));
  const copy = elem('div', 'waiting-copy');
  const title = { dhyana: 'Maa is in dhyana', rest: 'Maa is taking rest', away: 'Maa is away for a little while' }[quiet?.mode];
  copy.append(
    elem('strong', '', title || 'Message saved'),
    elem('p', '', title ? 'Messages send when Maa returns.' : 'Messages send when you reconnect.'),
  );
  notice.append(motif, copy);
  return notice;
}

function messageReceipt(entry) {
  const status = {
    sending: ['clock', 'Sending'],
    delivered: ['check', 'Delivered'],
    read: ['checks', 'Read'],
    queued: ['clock', 'Waiting for Maa'],
    held: ['clock', 'Held when the session paused'],
  }[entry.state];
  if (status) {
    const receipt = elem('span', 'receipt receipt-' + entry.state);
    receipt.title = status[1];
    receipt.append(icon(status[0]), elem('span', 'sr-only', status[1]));
    return receipt;
  }
  const resend = elem('button', 'resend-button');
  resend.type = 'button';
  resend.disabled = isSessionPaused();
  resend.title = 'Send again';
  resend.setAttribute('aria-label', 'Send this message again');
  resend.append(icon('refresh'));
  resend.addEventListener('click', () => sendMessage(entry.text, entry));
  return resend;
}

function bubbleFor(entry, animatedEntry, previous, next) {
  const mine = entry.role === 'user';
  const groupedWith = (neighbor) => neighbor?.role === entry.role && Math.abs(neighbor.time - entry.time) < 60000
    && new Date(neighbor.time).toDateString() === new Date(entry.time).toDateString();
  const row = elem('div', 'row');
  row.classList.toggle('mine', mine);
  row.classList.toggle('welcome', Boolean(entry.welcome));
  row.classList.toggle('group-prev', groupedWith(previous));
  row.classList.toggle('group-next', groupedWith(next));
  row.classList.toggle('bubble-in', entry === animatedEntry);
  const bubble = elem('div', 'bubble');
  if (!mine) row.append(avatar());
  bubble.append(elem('span', 'sr-only', mine ? 'You' : 'Maa'));
  for (const paragraph of entry.text.split(/\n\s*\n/u)) {
    if (paragraph) bubble.append(elem('p', 'message-text', paragraph));
  }
  const time = new Date(entry.time);
  const clock = elem('time', '', messageTime.format(time));
  clock.dateTime = time.toISOString();
  const meta = elem('div', 'message-meta');
  meta.append(clock);
  if (mine) meta.append(messageReceipt(entry));
  bubble.append(meta);
  row.append(bubble);
  return row;
}

function renderPresence() {
  const typing = phase === 'typing';
  const presence = isSessionPaused() ? 'paused' : isQuiet() ? quiet.mode : typing ? 'typing' : connection;
  const status = {
    connecting: 'Connecting…',
    online: 'online',
    offline: awayLabel(),
    typing: 'typing…',
    away: awayLabel(quiet?.lastSeenAt),
    dhyana: 'in dhyana',
    rest: 'resting',
    paused: 'session paused',
  }[presence];
  chat.dataset.presence = presence;
  if (byId('contact-status').textContent !== status) byId('contact-status').textContent = status;
  byId('typing').hidden = !typing;
}

function checkScroll() {
  jumpButton.hidden = thread.scrollHeight - thread.clientHeight - thread.scrollTop < 90;
}

function showTeachingAvailability(block) {
  teachingBlock = block;
  const notice = byId('teaching-availability');
  const text = {
    transcripts: 'Teaching replies are waiting for Guruji’s transcripts.',
    connection: 'Teaching replies are waiting for the Gemini connection.',
  }[block] || '';
  if (notice.textContent !== text) notice.textContent = text;
  notice.hidden = !text;
}

async function checkTeachingAvailability() {
  try {
    const response = await fetch('/api/status', { signal: AbortSignal.timeout(5000), cache: 'no-store' });
    if (!response.ok) return;
    const { hasKey, transcripts } = await response.json();
    showTeachingAvailability(!transcripts ? 'transcripts' : hasKey ? '' : 'connection');
  } catch { /* Leave the last confirmed availability visible while reconnecting. */ }
}

function drawThread(forceBottom = false, animatedEntry = null) {
  const stayAtBottom = forceBottom || thread.scrollHeight - thread.clientHeight - thread.scrollTop < 72;
  const list = document.createDocumentFragment();
  const time = entries[0]?.time || started;
  const welcome = [
    { role: 'maa', welcome: true, text: greetingName ? 'Come sit with me, ' + greetingName + '.' : 'Come sit with me, my child.', time },
    { role: 'maa', welcome: true, text: greetingName ? 'Tell me the question you came with.' : 'What shall I call you? You can also ask the question you came with.', time },
  ];
  let dateKey = '';
  const conversation = [...welcome, ...entries];
  for (const [index, entry] of conversation.entries()) {
    const date = new Date(entry.time);
    if (date.toDateString() !== dateKey) {
      dateKey = date.toDateString();
      list.append(elem('div', 'day', dayLabel(date)));
    }
    list.append(bubbleFor(entry, animatedEntry, conversation[index - 1], conversation[index + 1]));
  }
  if ((isQuiet() || connection === 'offline') && entries.some((entry) => entry.state === 'queued')) list.append(waitingCard());
  messages.replaceChildren(list);
  chat.dataset.mood = entries.findLast((entry) => entry.role === 'maa' && entry.mood)?.mood || 'steady';
  messages.classList.toggle('is-welcome', entries.length === 0);
  suggestions.hidden = entries.length > 0 || isSessionPaused();
  byId('name-choice').hidden = !candidate || phase !== 'idle' || isSessionPaused();
  renderPresence();
  if (stayAtBottom) thread.scrollTop = thread.scrollHeight;
  checkScroll();
}

function updateComposer() {
  const paused = isSessionPaused();
  const pauseNotice = byId('session-pause');
  pauseNotice.hidden = !paused;
  byId('compose').hidden = paused;
  composer.disabled = paused;
  if (paused) {
    const time = new Date(sessionPause.resumeAt);
    const label = time.toDateString() === new Date().toDateString() ? ' at ' + messageTime.format(time) : ' on ' + fullDate.format(time) + ' at ' + messageTime.format(time);
    const summary = 'Chat reopens' + label + '. Until then, take care of your day.';
    if (byId('session-pause-time').textContent !== summary) byId('session-pause-time').textContent = summary;
  }
  composer.style.height = 'auto';
  composer.style.height = Math.min(composer.scrollHeight, 118) + 'px';
  sendButton.disabled = paused || !composer.value.trim();
  byId('compose').setAttribute('aria-busy', String(phase !== 'idle'));
}

function noteConnection(state) {
  connection = state;
  if (state === 'online') lastSeen = Date.now();
  renderPresence();
}

function setQuiet(mode, resumeAt, lastSeenAt) {
  if (!['rest', 'dhyana', 'away'].includes(mode) || !Number.isFinite(resumeAt)) return;
  if (quietTimer && quiet?.mode === mode && quiet.resumeAt === resumeAt) return;
  quiet = { mode, resumeAt, lastSeenAt };
  clearTimeout(quietTimer);
  quietTimer = setTimeout(() => {
    quiet = null;
    drawThread();
    updateComposer();
    save();
    checkPresence();
  }, Math.max(0, resumeAt - Date.now()));
  save();
}

function setSessionPause(resumeAt) {
  if (!Number.isFinite(resumeAt) || resumeAt <= Date.now()) return;
  let held = false;
  for (const entry of entries) {
    if (entry.state === 'queued') { entry.state = 'held'; held = true; }
  }
  if (sessionPause?.resumeAt === resumeAt && sessionTimer) return;
  sessionPause = { resumeAt };
  candidate = null;
  try { localStorage.setItem(boundaryKey, String(resumeAt)); } catch { /* The server still holds the pause. */ }
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => {
    sessionPause = null;
    drawThread();
    updateComposer();
    checkPresence();
  }, resumeAt - Date.now());
  drawThread();
  updateComposer();
  if (held) save();
}

async function checkPresence() {
  if (!chatAccess) return;
  const version = ++presenceRequest;
  if (navigator.onLine === false) { noteConnection('offline'); drawThread(); return; }
  try {
    const response = await fetch('/api/presence', { signal: AbortSignal.timeout(3500), cache: 'no-store' });
    if (!response.ok) throw new Error('Unavailable');
    const state = await response.json();
    if (version !== presenceRequest) return;
    const previousMode = quiet?.mode;
    if (state.sessionPause) setSessionPause(state.sessionPause.resumeAt);
    if (!isSessionPaused() && state.resumeAt > Date.now()) setQuiet(state.mode, state.resumeAt, state.lastSeenAt);
    noteConnection('online');
    if (previousMode !== quiet?.mode || entries.some((entry) => entry.state === 'queued')) drawThread();
    updateComposer();
    drainQueue();
  } catch {
    if (version === presenceRequest) { noteConnection('offline'); drawThread(); }
  }
}

function animateReply(entry) {
  entries.push(entry);
  byId('reply-announcement').textContent = 'Maa: ' + entry.text;
  drawThread(false, entry);
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

async function showReplyMessages(result, outgoing, typingSince) {
  const sections = result.text.split(/\n\s*\n/u).map((text) => text.trim()).filter(Boolean);
  const maxBubbles = result.sessionPause ? 4 : 3;
  const replies = sections.length > maxBubbles ? [...sections.slice(0, maxBubbles - 1), sections.slice(maxBubbles - 1).join('\n')] : sections;
  const cadence = result.mood === 'firm' ? 820 : 1050;
  await pause(cadence - (Date.now() - typingSince));
  outgoing.state = 'read';
  if (result.mode === 'awaiting-teachings') showTeachingAvailability(result.teachingBlock);
  else if (teachingBlock && !result.teachingBlock) checkTeachingAvailability();
  for (let index = 0; index < replies.length; index++) {
    const isLast = index === replies.length - 1;
    if (index > 0) await pause(Math.min(1150, 375 + replies[index].length * 7));
    if (isLast) {
      phase = 'idle';
      if (result.sessionPause) setSessionPause(result.sessionPause.resumeAt);
    }
    animateReply({
      role: 'maa', time: Date.now(), text: replies[index], continuity: result.continuity,
      mood: result.mood, mode: result.mode, teachingBlock: result.teachingBlock,
    });
    save();
  }
}

async function readReply(response, onReceipt) {
  if (!response.headers.get('content-type')?.includes('application/x-ndjson')) {
    const body = await response.json();
    if (response.ok) onReceipt();
    return { status: response.status, ...body };
  }
  let buffer = '';
  for await (const part of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += part;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line) continue;
      const event = JSON.parse(line);
      if (event.type === 'received') onReceipt();
      if (event.type === 'reply') return event;
    }
  }
  throw new Error('Reply stream ended early');
}

function sendMessage(text, outgoing = null) {
  if (isSessionPaused()) return;
  candidate = null;
  profile.asked = true;
  if (outgoing) {
    entries.splice(entries.indexOf(outgoing), 1);
    outgoing.time = Date.now();
    outgoing.kind = undefined;
  } else {
    outgoing = { role: 'user', text, time: Date.now() };
    composer.value = '';
  }
  outgoing.state = 'queued';
  outgoing.id ||= crypto.randomUUID();
  entries.push(outgoing);
  drawThread(true, outgoing);
  updateComposer();
  save();
  drainQueue();
}

async function drainQueue() {
  if (!chatAccess || deliveryPending || phase !== 'idle' || isQuiet() || isSessionPaused() || connection !== 'online') return;
  const outgoing = entries.find((entry) => entry.state === 'queued');
  if (!outgoing) return;
  deliveryPending = true;
  const deliver = async () => {
    if (chatAccess && outgoing.state === 'queued' && !isSessionPaused() && !isQuiet() && connection === 'online') {
      await deliverMessage(outgoing);
    }
  };
  try {
    // A second tab must wait until the browser has the preceding reply's session cookie.
    if (navigator.locks) await navigator.locks.request('adya-chat-delivery', deliver);
    else await deliver();
  } catch {
    outgoing.state = 'unsent';
    drawThread();
    save();
  } finally {
    deliveryPending = false;
    drainQueue();
  }
}

async function deliverMessage(outgoing) {
  outgoing.id ||= crypto.randomUUID();
  outgoing.state = 'sending';
  const previous = entries.filter((entry) => !entry.kind && (entry.role === 'maa' || entry.state === 'read'));
  const history = previous.filter((entry) => entry.role === 'user').slice(-4).map((entry) => entry.text.slice(0, 700));
  const dialogue = previous.slice(-8).map(({ role, text: words }) => ({ role, text: words.slice(0, 800) }));
  const continuity = previous.findLast((entry) => entry.continuity)?.continuity;
  phase = 'sending';
  let typingSince = 0;
  function receipt() {
    if (typingSince) return;
    typingSince = Date.now();
    outgoing.state = 'delivered';
    phase = 'typing';
    presenceRequest++;
    noteConnection('online');
    drawThread();
    save();
  }
  drawThread();
  updateComposer();
  save();
  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson', 'X-Adya-Access': chatAccess },
      body: JSON.stringify({ question: outgoing.text, history, dialogue, continuity, seekerName: profile.name, id: outgoing.id }),
      signal: AbortSignal.timeout(85000),
    });
    const result = await readReply(response, receipt);
    if (result.status === 428) {
      outgoing.state = 'queued';
      showDisclaimer();
    } else if (result.status === 423 && result.sessionPause) {
      outgoing.state = 'held';
      setSessionPause(result.sessionPause.resumeAt);
    } else if ((result.status === 202 || result.status === 429) && result.resumeAt) {
      setQuiet(result.mode, result.resumeAt, result.lastSeenAt);
      outgoing.state = isSessionPaused() ? 'held' : 'queued';
    } else if (result.status === 200 && typeof result.text === 'string' && result.text.trim()) {
      receipt();
      await showReplyMessages(result, outgoing, typingSince);
    } else {
      outgoing.state = 'unsent';
    }
  } catch {
    outgoing.state = navigator.onLine === false ? 'queued' : 'unsent';
    checkPresence();
  } finally {
    if (phase !== 'idle') {
      phase = 'idle';
      drawThread();
    }
    updateComposer();
    save();
  }
}

function localExchange(text, replyText) {
  composer.value = '';
  entries.push({ role: 'user', text, time: Date.now(), state: 'read', kind: 'name' });
  phase = 'typing';
  drawThread(true, entries.at(-1));
  updateComposer();
  save();
  window.setTimeout(() => {
    phase = 'idle';
    animateReply({ role: 'maa', text: replyText, time: Date.now(), kind: 'name' });
    updateComposer();
    save();
    drainQueue();
  }, 650);
}

function useName(name) {
  profile = { name, asked: true };
  candidate = null;
}

function submit() {
  const text = composer.value.trim();
  if (!text || isSessionPaused()) return;
  const intent = nameIntent(text, { invite: !profile.asked });
  candidate = null;
  if (phase !== 'idle' || isQuiet() || connection !== 'online') {
    if (intent.kind === 'name') useName(intent.name);
    sendMessage(text);
    return;
  }
  if (intent.kind === 'name') {
    useName(intent.name);
    if (intent.message) sendMessage(text);
    else localExchange(text, 'Come, ' + profile.name + '. I’m listening.');
  } else if (intent.kind === 'confirm') {
    candidate = { name: intent.name, text };
    localExchange(text, 'Shall I call you ' + candidate.name + '?');
  } else if (intent.kind === 'skip') {
    profile.asked = true;
    localExchange(text, 'Of course. Tell me what’s on your mind.');
  } else {
    sendMessage(text);
  }
}

function confirmCandidate(asName) {
  if (!candidate || phase !== 'idle' || isSessionPaused()) return;
  const { name, text } = candidate;
  candidate = null;
  if (asName) {
    useName(name);
    localExchange('Yes, Maa.', 'Come, ' + name + '. I’m listening.');
  } else {
    const original = entries.at(-2);
    if (original?.text === text && entries.at(-1)?.kind === 'name') entries.pop();
    sendMessage(text, original?.text === text && original.role === 'user' ? original : null);
  }
  composer.focus();
}

function setMenu(open) {
  menu.hidden = !open;
  menuButton.setAttribute('aria-expanded', String(open));
}

function updateMotion() {
  document.body.classList.toggle('motion-paused', motionPaused);
  byId('motion-label').textContent = motionPaused ? 'Resume background' : 'Pause background';
  if (motionPaused) resetWallpaper();
}

function resetWallpaper() {
  wallpaper.style.removeProperty('--yantra-shift-x');
  wallpaper.style.removeProperty('--yantra-shift-y');
}

load();
showTeachingAvailability(teachingBlock);
if (entries.some((entry) => entry.mode === 'listening' || entry.mode === 'awaiting-teachings')) checkTeachingAvailability();
updateMotion();
if (quiet) setQuiet(quiet.mode, quiet.resumeAt, quiet.lastSeenAt);
if (sessionPause) setSessionPause(sessionPause.resumeAt);
drawThread(true);
updateComposer();
document.addEventListener('adya-chat-entered', checkPresence);
window.setInterval(() => { if (!document.hidden) checkPresence(); }, 18000);
window.addEventListener('online', checkPresence);
window.addEventListener('storage', (event) => {
  if (event.key === boundaryKey) setSessionPause(Number(event.newValue));
});
window.addEventListener('offline', () => {
  presenceRequest++;
  noteConnection('offline');
  drawThread();
  save();
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkPresence(); });

composer.addEventListener('input', () => { updateComposer(); save(); });
composer.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  if (matchMedia('(pointer: coarse)').matches) return;
  event.preventDefault();
  submit();
});
byId('compose').addEventListener('submit', (event) => { event.preventDefault(); submit(); });
byId('confirm-name').addEventListener('click', () => confirmCandidate(true));
byId('send-as-message').addEventListener('click', () => confirmCandidate(false));
suggestions.querySelectorAll('button').forEach((button) => button.addEventListener('click', () => {
  composer.value = button.dataset.question;
  composer.focus();
  updateComposer();
  save();
}));
thread.addEventListener('scroll', checkScroll, { passive: true });
wallpaper.addEventListener('pointermove', (event) => {
  if (motionPaused || !pointerMotion.matches || event.pointerType !== 'mouse') return;
  const area = wallpaper.getBoundingClientRect();
  wallpaper.style.setProperty('--yantra-shift-x', ((event.clientX - area.left) / area.width * 16 - 8).toFixed(1) + 'px');
  wallpaper.style.setProperty('--yantra-shift-y', ((event.clientY - area.top) / area.height * 12 - 6).toFixed(1) + 'px');
}, { passive: true });
wallpaper.addEventListener('pointerleave', resetWallpaper);
pointerMotion.addEventListener('change', resetWallpaper);
jumpButton.addEventListener('click', () => {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) thread.scrollTop = thread.scrollHeight;
  else thread.scrollTo({ top: thread.scrollHeight, behavior: 'smooth' });
  thread.focus({ preventScroll: true });
});
byId('toggle-motion').addEventListener('click', () => {
  motionPaused = !motionPaused;
  updateMotion();
  save();
  setMenu(false);
  menuButton.focus();
});
menuButton.addEventListener('click', () => {
  byId('new-chat').disabled = phase !== 'idle' || isSessionPaused();
  byId('change-name').disabled = phase !== 'idle' || isSessionPaused();
  setMenu(menu.hidden);
});
byId('change-name').addEventListener('click', () => {
  if (phase !== 'idle' || isSessionPaused()) return;
  setMenu(false);
  profile.asked = false;
  composer.value = 'Call me ';
  updateComposer();
  save();
  composer.focus();
});
async function openProfile(event) {
  profileTrigger = event.currentTarget === byId('about-chat') ? menuButton : event.currentTarget;
  setMenu(false);
  const status = byId('teaching-status');
  status.textContent = 'Checking teaching availability…';
  aboutDialog.showModal();
  try {
    const { hasKey, transcripts } = await fetch('/api/status', { signal: AbortSignal.timeout(6000) }).then((response) => response.json());
    const availability = hasKey && transcripts ? 'Teaching replies are available.'
      : hasKey ? 'Teaching replies will be available once Guruji’s transcripts are added.'
        : 'Teaching replies need the Gemini connection and Guruji’s transcripts.';
    status.textContent = 'Maa’s voice here is an AI portrayal for brief reflection. ' + availability;
  } catch {
    status.textContent = 'The chat is reconnecting.';
  }
}
byId('about-chat').addEventListener('click', openProfile);
byId('contact-profile').addEventListener('click', openProfile);
aboutDialog.addEventListener('close', () => profileTrigger?.focus());
document.addEventListener('click', (event) => { if (!event.target.closest('.chat-tools')) setMenu(false); });
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !menu.hidden) { setMenu(false); menuButton.focus(); }
});
byId('new-chat').addEventListener('click', () => {
  if (phase !== 'idle' || isSessionPaused()) return;
  setMenu(false);
  resetDialog.returnValue = 'cancel';
  resetDialog.showModal();
});
resetDialog.addEventListener('close', () => {
  if (resetDialog.returnValue !== 'reset') { menuButton.focus(); return; }
  entries = [];
  candidate = null;
  showTeachingAvailability('');
  greetingName = profile.name;
  composer.value = '';
  updateComposer();
  drawThread(true);
  save();
  composer.focus();
});
