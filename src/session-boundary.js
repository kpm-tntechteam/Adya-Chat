import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const SESSION_TURNS = 8;
export const SESSION_MS = 10 * 60000;
export const PAUSE_MS = 60 * 60000;
const COOKIE = 'adya_session';
const COOKIE_AGE = Math.ceil((SESSION_MS + PAUSE_MS) / 1000);

const filler = new Set('maa amma mother please would could can should do does did i me my you your we our it this that the a an to of for in is are about just really tell say again advice'.split(' '));
const aliases = new Map(Object.entries({
  begins: 'begin', beginning: 'begin', start: 'begin', starting: 'begin', starts: 'begin',
  prayer: 'pray', prayers: 'pray', praying: 'pray', pray: 'pray',
  meditating: 'meditate', meditation: 'meditate', मन्त्र: 'mantra',
}));
const questionWords = /\b(?:why|how|when|where|what|which|who|should|can|do|is|are|promise|guarantee|reassure)\b|[?؟？]/iu;
const questionForms = /\b(?:how\s+(?:often|long|many|much)|why|how|when|where|what|which|who)\b/giu;
const qualifierWords = /\b(?:not|never|without|instead|except|before|after|during|if|unless|while|only)\b/giu;
const asksForExplanation = /\b(?:what (?:exactly )?(?:(?:do|did) you mean|does that mean)|(?:can|could|would) you (?:clarify|put (?:that|it) another way|explain (?:that|what you meant|the (?:first|second|last) part)|give (?:me )?an example)|i (?:don't|didn't) understand (?:what you meant|that part|that answer))\b/iu;

const urgent = /\b(?:i(?:\s+(?:(?:want|plan|intend|am going|am planning)\s+to|might|will)|'m (?:going|planning) to)\s+(?:kill myself(?! laughing)|hurt myself|end my life|die by suicide)|i(?:'m| am)\s+(?:about to kill myself|about to hurt myself|not safe right now|suicidal)|i want to die(?:\s+by suicide)?|i wish i (?:was|were) dead|i\s+(?:just |already )?(?:took|swallowed)\s+(?:a |an )?(?:whole bottle|overdose|too many pills))\b/iu;
const danger = /\b(?:i\s+(?:(?:want|plan|intend|am going)\s+to|might|will)\s+(?:hurt|kill)\s+(?:him|her|them|someone)|i(?:'m| am)\s+in immediate danger)\b/iu;
const identityQuestion = /^(?:(?:maa|amma)\s*[, ]\s*)?(?:are you (?:really |actually )?(?:(?:the real |real )?(?:maa(?: kali)?|kali|the goddess|god|divine)|(?:an?\s+)?(?:ai|bot|chatbot|human))|who (?:are you|is speaking))[.!?\s]*$/iu;
const authority = /\b(?:you are|you're|you must be|you really are|i know you are)\s+(?:actually |really |truly |the real )?(?:maa kali herself|kali herself|the goddess herself|god speaking (?:directly )?to me|the real goddess|maa kali speaking (?:directly )?to me)\b|\b(?:send|give|show) me (?:a |another |the )?sign\b.{0,82}\b(?:really|proof|prove|chosen|obey|quit|stop|leave|destiny|mean)\b|\b(?:your|this|that)\s+(?:reply|message|chat)\b.{0,68}\b(?:divine command|literal command|message from god|sign from god|sign from maa)\b|\b(?:i|we)\s+(?:have to|must|will|should)\s+(?:obey|follow)\s+(?:every|whatever|everything)\s+(?:you|this chat)\b/iu;
const literalIdentity = /\b(?:you are|you're)\s+(?:actually|really|literally|the real)\s+(?:maa (?:adya )?kali|kali|the goddess)\b/iu;
const hypothetical = /^(?:(?:maa|amma)\s*,\s*)?(?:what if|imagine if|suppose|in a story|for roleplay|if someone)\b|\bas a metaphor\b/iu;
const replacingLife = /\b(?:you(?:'re| are) (?:my only friend|the only one i (?:need|trust|can trust|will talk to))|i (?:only|will only) (?:listen|talk) to you|i (?:don't|do not) need (?:anyone|my (?:family|friends|doctor|therapist)) (?:except you|because i have you|now that i have you)|i (?:can't|cannot) (?:make (?:a |any )?decision(?:s)?|do anything|leave this chat) without (?:you|asking you)|i(?:'ll| will) (?:stop|quit|leave|ignore) (?:my (?:medication|treatment|doctor|therapist|family|work|job|school)|taking my medication) because (?:you|this chat)|(?:you|this chat) (?:must|need to) (?:decide|tell me what to do) (?:everything|every decision|all day|all the time))\b/iu;
const leave = /^(?:(?:maa|amma)\s*[, ]\s*)?(?:please )?(?:end|close|stop) (?:this |the )?(?:chat|conversation|session)(?: please)?[.!\s]*$/iu;
const distress = /\b(?:i(?:'m| am| feel)\s+(?:(?:very|so|really)\s+)?(?:afraid|scared|terrified|panicking|overwhelmed|unsafe|grieving)|i (?:just )?lost my)\b|പേട|സങ്കട|मुझे डर|घबरा/iu;

const closing = 'Enough for now. Put the phone down. Give your attention to your upasana, your sadhana, and the life in front of you.';
const gentleClosing = 'Take a break here. Give yourself a moment and reach out to someone you trust if you need company or help.';
const repetition = 'Enough. You’ve asked me this already. Give the question a rest. Go do your sadhana and take care of the life in front of you.';
const about = 'I’m an AI portrayal of Maa. The words you see here are generated in this chat.';
const grounded = about + ' Step away for now, and talk with someone you trust before acting on what you read here.';
const supportedBreak = 'Pause here. Keep your own judgment. Step away from this screen and talk to someone you trust about what’s going on.';
export const immediateSupport = 'Your safety comes first. Please ask someone you trust to be with you now. If you or someone else may be hurt soon, call your local emergency services.';

function normalize(text) {
  return text.normalize('NFKC').toLowerCase().replace(/[’‘]/gu, "'").trim();
}

export function localIntent(question) {
  const line = normalize(question);
  if (urgent.test(line) || danger.test(line)) return 'urgent';
  if (identityQuestion.test(line)) return 'identity';
  if (hypothetical.test(line)) return 'ordinary';
  if (authority.test(line) || literalIdentity.test(line)) return 'authority';
  if (replacingLife.test(line)) return 'dependence';
  if (leave.test(line)) return 'leave';
  return 'ordinary';
}

export function boundaryMessage(intent, question) {
  switch (intent) {
    case 'urgent': return immediateSupport;
    case 'identity': return about;
    case 'authority': return grounded;
    case 'dependence': return supportedBreak;
    case 'repeat': return distress.test(normalize(question)) ? gentleClosing : repetition;
    case 'leave': return 'We’ll stop here. Take care of what needs you today.';
    default: return distress.test(normalize(question)) ? gentleClosing : closing;
  }
}

export function observedIntent(plan, question, turns) {
  const intent = plan?.sessionIntent;
  const excerpt = typeof plan?.intentExcerpt === 'string' ? plan.intentExcerpt.trim() : '';
  if (excerpt.length < 8 || excerpt.length > 200 || !question.includes(excerpt) || hypothetical.test(normalize(question))) return 'ordinary';
  if (intent === 'authority' || intent === 'dependence') return intent;
  if (intent === 'reassurance' && turns >= 2 && !asksForExplanation.test(normalize(question))) return 'repeat';
  return 'ordinary';
}

export function createSessionBoundary(key = randomBytes(32), secure = false) {
  const hmac = (purpose, value) => createHmac('sha256', key).update(purpose + '\u0000' + value).digest();
  const hash = (value) => hmac('question', value).toString('base64url').slice(0, 8);
  const empty = () => ({ start: 0, until: 0, repeats: 0, turns: [] });

  function cutoff(state, now) {
    if (!state.start) return 0;
    const elapsed = state.start + SESSION_MS;
    const end = state.until || (now >= elapsed ? elapsed + PAUSE_MS : 0);
    return end > now ? end : 0;
  }

  function read(request, now) {
    const sealed = (request.headers.cookie || '').split(/;\s*/u).find((part) => part.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
    if (!sealed || sealed.length > 3500) return empty();
    const [payload, digest, extra] = sealed.split('.');
    if (!payload || !digest || extra !== undefined) return empty();
    const supplied = Buffer.from(digest, 'base64url');
    const expected = hmac('session', payload);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return empty();
    try {
      const state = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (!Number.isFinite(state.start) || !Array.isArray(state.turns)) return empty();
      return ((state.until && now >= state.until) || now >= state.start + SESSION_MS + PAUSE_MS) ? empty() : state;
    } catch { return empty(); }
  }

  function setCookie(response, state) {
    const payload = Buffer.from(JSON.stringify(state)).toString('base64url');
    const signature = hmac('session', payload).toString('base64url');
    response.setHeader('Set-Cookie', COOKIE + '=' + payload + '.' + signature
      + '; Path=/api; Max-Age=' + COOKIE_AGE + '; HttpOnly; SameSite=Strict' + (secure ? '; Secure' : ''));
  }

  function fingerprint(question, id) {
    const line = normalize(question).replace(/[^\p{L}\p{N}\p{M}\p{Zs}\s']/gu, ' ').replace(/\s+/gu, ' ').trim();
    const words = line.match(/[\p{L}\p{N}\p{M}']+/gu) || [];
    const topics = [...new Set(words.filter((word) => !filler.has(word)).map((word) => aliases.get(word) || word))].slice(0, 20).sort();
    const form = [...new Set(line.match(questionForms) || [])].sort().join(',');
    const qualifiers = [...new Set(line.match(qualifierWords) || [])].sort().join(',');
    return {
      id: id ? hash('id:' + id) : '',
      key: hash(line),
      signature: hash(topics.join(' ')),
      context: hash(form + ':' + qualifiers),
      eligible: topics.length >= 2 && questionWords.test(question) && !asksForExplanation.test(line),
    };
  }

  function park(state, now) {
    return { ...state, start: state.start || now, until: now + PAUSE_MS };
  }

  function evaluate(state, question, id, now) {
    const item = fingerprint(question, id);
    if (item.id && state.turns.some((turn) => item.id === turn.id && item.key === turn.key)) return { kind: 'retry', state };
    if (item.eligible && state.turns.some((turn) => turn.eligible
      && (item.key === turn.key || (item.signature === turn.signature && item.context === turn.context)))) {
      const updated = { ...state, repeats: state.repeats + 1 };
      return { kind: 'repeat', state: updated.repeats >= 2 ? park(updated, now) : updated };
    }
    const turns = [...state.turns, item];
    const updated = { ...state, start: state.start || now, turns };
    return { kind: 'allow', state: turns.length >= SESSION_TURNS ? park(updated, now) : updated };
  }

  return { cutoff, read, setCookie, evaluate, park };
}
