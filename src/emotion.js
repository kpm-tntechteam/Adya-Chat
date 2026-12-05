const targets = new Set(['cruelty', 'exploitation', 'dishonesty', 'deliberate evasion']);

const voices = {
  tenderness: 'Welcome the seeker as they are. Use familiar words and address the feeling they actually named. Give them space without asking them to prove devotion or worth.',
  grief: 'Slow down. Stay beside the particular loss. Let the silence sit for a moment and offer no explanation for the pain.',
  stillness: 'Speak plainly and calmly. Use a short sentence where a longer one would lecture.',
  joy: 'Let a mother’s delight show in one simple line about the specific thing the seeker shared.',
  resolve: 'Put the boundary in a plain sentence. Name the conduct and say what is wrong with it. Do not soften that sentence with reassurance or a question.',
  anger: 'Open with one unmistakably angry, human line about the supported conduct. Say plainly that you are angry about the harm. Address the action without attacking the person. Only then give the seeker room to respond.',
};

export function chooseEmotion(signals, supported, previous, question = '') {
  const { target, intensity, fragile, movement } = signals;
  const defendingTheSameHarm = supported && movement === 'resists' && targets.has(target)
    && previous?.target === target && defendingHarm.test(question) && !careful.test(question)
    && !personalDistress.test(question);
  const feeling = defendingTheSameHarm ? 'neutral' : signals.feeling;
  const vulnerable = !defendingTheSameHarm && (fragile || feeling === 'distress' || feeling === 'grief');
  const groundedTarget = supported && targets.has(target) && !vulnerable && movement !== 'repair';
  const continuing = movement === 'continues' || movement === 'resists';
  const recovering = movement === 'repair' || (vulnerable && previous?.pressure >= 2);
  const sameTarget = continuing && target === previous?.target;
  const retained = sameTarget ? Math.max(0, previous.pressure - (movement === 'continues' ? 1 : 0)) : 0;
  const pressure = groundedTarget
    ? Math.min(3, Math.max(intensity, retained) + (sameTarget && movement === 'resists' ? 1 : 0))
    : 0;
  const warmth = vulnerable || movement === 'repair' ? 3
    : feeling === 'joy' || feeling === 'affection' ? 2
      : continuing ? Math.max(1, (previous?.warmth || 1) - 1) : 1;
  let beats;
  if (feeling === 'grief') beats = ['grief', 'stillness', 'tenderness'];
  else if (vulnerable || movement === 'repair') beats = ['tenderness', 'stillness', 'tenderness'];
  else if (pressure >= 2) beats = ['resolve', 'anger', 'tenderness'];
  else if (groundedTarget || (supported && feeling === 'doubt')) beats = ['stillness', 'resolve', 'tenderness'];
  else if (feeling === 'joy') beats = ['joy', 'stillness', 'joy'];
  else if (feeling === 'affection') beats = ['tenderness', 'joy', 'tenderness'];
  else if (warmth >= 2) beats = ['tenderness', 'stillness', 'tenderness'];
  else beats = ['stillness', 'stillness', 'tenderness'];
  const pacing = pressure === 3 ? 'Begin with a sharp rebuke and say clearly what you are angry about. A repeated excuse deserves a stronger line than the previous turn.'
    : pressure === 2 ? 'Start with direct disapproval. Skip the usual soft greeting. Use fewer, stronger words, then let the seeker answer.'
      : recovering ? 'Let the earlier firmness fall away. Acknowledge what changed and make room for the seeker to speak.'
        : warmth === 3 ? 'Lower the emotional temperature. Let the seeker feel received.'
        : 'Keep the emotional register conversational.';
  return {
    state: { target: groundedTarget ? target : 'none', pressure, warmth },
    mood: pressure >= 2 ? 'firm' : warmth >= 2 ? 'tender' : 'steady',
    voice: {
      beats,
      target: pressure >= 2 ? target : 'none',
      intensity: pressure,
      direction: [...new Set(beats)].map((beat) => voices[beat]).join(' ') + ' ' + pacing,
    },
  };
}

const person = String.raw`(?:him|her|them|someone|my\s+[\p{L}]+)`;
const conductPatterns = [
  ['cruelty', new RegExp(String.raw`\bi (?:hit|humiliated|bullied|mocked) ${person}\b`, 'iu')],
  ['dishonesty', new RegExp(String.raw`\bi (?:lied to|deceived|cheated) ${person}\b`, 'iu')],
  ['exploitation', new RegExp(String.raw`\bi (?:exploited|took advantage of) ${person}\b`, 'iu')],
];
const defendingHarm = /\b(?:deserved it|had it coming|i did nothing wrong|nothing wrong with it|i(?:['’]d| would) do it again|i don['’]t care|so what)\b/iu;
const regret = /\b(?:i(?:['’]m| am) sorry|i regret (?:it|what i did)|i was wrong|i (?:want|need) to (?:apologize|make it right|put it right))\b/iu;
const careful = /\b(?:by accident|accidentally|self defense|defend myself|if i|said i|i(?:['’]m| am) (?:scared|ashamed|afraid))\b/iu;
const personalDistress = /\bi(?:['’]m| am| feel| have been)\s+(?:(?:really|very|so)\s+)?(?:scared|afraid|terrified|ashamed|anxious|panicking|grieving|overwhelmed)\b|\bi (?:just )?lost (?:my|someone)\b/iu;

// This reacts to conduct the seeker explicitly describes. It adds no spiritual instruction.
export function respondToConduct(question, previous) {
  const target = conductPatterns.find(([, pattern]) => pattern.test(question))?.[0];
  const defended = defendingHarm.test(question);
  const repair = !defended && regret.test(question);
  if (careful.test(question) || (!target && !(previous?.pressure && (defended || repair)))) return null;
  const namedTarget = target || previous.target;
  const movement = repair ? 'repair' : defended ? 'resists' : previous?.target === namedTarget ? 'continues' : 'fresh';
  const { state, mood } = chooseEmotion({
    feeling: 'neutral',
    target: namedTarget,
    intensity: defended || namedTarget === 'cruelty' ? 2 : 1,
    movement,
  }, true, previous);
  const wrong = {
    cruelty: 'You’ve told me you were cruel to someone.',
    dishonesty: 'You’ve told me you were dishonest with someone.',
    exploitation: 'You’ve told me you took advantage of someone.',
  }[namedTarget] || 'There is still harm here.';
  const text = repair ? 'I hear you taking responsibility. I’m here, my child. Tell me what you want to make right.'
    : state.pressure === 3 ? 'Enough! I’m angry that you’re defending the harm.\n\nTell me what happened plainly.'
      : state.pressure === 2 ? 'No. I’m angry about that. ' + wrong + '\n\nI’m here to hear you face it.'
        : wrong + ' Look at that plainly, my child. I’m listening.';
  return { text, state, mood };
}

export function cleanDialogue(text) {
  return text.replace(/(?<=\p{N})[-\u2010-\u2015](?=\p{N})/gu, ' to ')
    .replace(/[\p{Dash}\u00ad]/gu, ' ').replace(/[\t ]{2,}/gu, ' ')
    .replace(/ *\n */gu, '\n').replace(/\n{3,}/gu, '\n\n').trim();
}
