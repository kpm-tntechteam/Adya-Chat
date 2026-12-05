const nameToken = "[\\p{L}][\\p{L}\\p{M}\\u200c\\u200d]*(?:[’'\\-][\\p{L}][\\p{L}\\p{M}\\u200c\\u200d]*)*\\.?";
const nameShape = new RegExp('^' + nameToken + '(?: ' + nameToken + '){0,3}$', 'u');
const nonNames = new Set((
  'i im am my mine me you your yours we us our the a an is are was were so very too still feel feeling just really somewhat not okay ok fine thanks thank yes no nope nothing nobody someone something only please need want help can cant could couldnt will wont would should do dont does did isnt tell talk speak say give ask show call how why what when where who whose which about and or but today yesterday tomorrow hi hello hey goodbye bye maa amma mata mother jai namaste kali bhakti sadhana mantra japa puja adhya adya meditation prayer devotion sad happy good bad afraid scared anxious anxiety angry mad tired hurt broken worried alone lonely stressed lost confused fear peace grief scared sleepy ready grateful bored curious upset hopeless overwhelmed depressed nervous excited frustrated numb alive well sick'
).split(' '));
const otherLanguages = /(?:डर|दुख|दुःख|उदास|परेशान|नमस्ते|धन्यवाद|कैसे|क्या|क्यों|ठीक|मदद|भक्ति|साधना|नहीं|माँ|मां|എങ്ങനെ|എന്ത്|പേട|ഭയം|സങ്കട|ദുഃഖ|എനിക്ക്|വേണ്ട|അമ്മ|സാധന)/u;

export function normalizeName(text) {
  const name = text.trim().replace(/[\p{Dash}\u00ad]/gu, ' ').replace(/\s+/gu, ' ').replace(/[.!,।]+$/u, '');
  if (name.length > 48 || !nameShape.test(name)) return '';
  return name;
}

function probableName(text) {
  const candidate = normalizeName(text);
  if (!candidate || otherLanguages.test(candidate)) return '';
  const words = candidate.toLowerCase().replace(/[.’']/gu, '').split(' ');
  return words.some((word) => nonNames.has(word)) ? '' : candidate;
}

export function nameIntent(text, { invite = true } = {}) {
  const line = text.trim().replace(/^(?:maa|amma|माँ|मां|അമ്മ)[,\s]+/iu, '');
  const explicit = line.match(/^(?:my name is|the name is|please call me|you can call me|call me|i go by|mera naam|मेरा नाम|എന്റെ പേര്)\s+(.+)/iu);
  if (explicit) {
    const [, introduction, remainder] = explicit[1].match(/^(.*?)(?:[,.!?।]\s+|\s+and\s+(?=i\b|can\b|what\b|how\b))(.+)$/iu) || ['', explicit[1], ''];
    const name = probableName(introduction.replace(/\s+(?:hai|है|ആണ്)[.!।]*$/iu, ''));
    if (name) return { kind: 'name', name, message: remainder || '' };
  }
  if (!invite) return { kind: 'message' };
  if (/^(?:skip|skip (?:it|for now)|no thanks|not now|maybe later|rather not|i(?:['’]d| would) rather not (?:say|share)(?: my name)?|i don['’]?t want to (?:say|share)(?: my name)?)[.!]?$/iu.test(line)) {
    return { kind: 'skip' };
  }
  const possible = line.replace(/^(?:i am|i['’]m|this is|main|मैं|ഞാൻ)\s+/iu, '');
  const candidate = probableName(possible);
  if (candidate && candidate.split(' ').length <= 2) return { kind: 'confirm', name: candidate };
  return { kind: 'message' };
}
