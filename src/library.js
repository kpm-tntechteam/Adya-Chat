import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';

const extensions = new Set(['.txt', '.text', '.md', '.srt', '.vtt', '.sbv', '.json', '.json3', '.docx', '.pdf']);
const clock = /^(?:\d{1,3}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?/u;
const cleanText = (value) => value.replace(/\s+/gu, ' ').trim();
const onlyName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function decodeTranscript(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function captionText(value) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return cleanText(value.replace(/<[^>]*>/gu, '').replace(/&(amp|lt|gt|quot|apos|nbsp);/gu, (_, name) => entities[name]));
}

function readCaptions(content) {
  const blocks = content.replace(/\r\n?/gu, '\n').split(/\n\s*\n/gu);
  const transcript = [];
  for (const block of blocks) {
    if (/^(?:NOTE|STYLE|REGION)(?:\s|$)/u.test(block.trim())) continue;
    const lines = block.split('\n').map((line) => line.trim());
    const start = lines.findIndex((line) => clock.test(line) && /-->|,\d{1,3}:/u.test(line));
    if (start === -1) continue;
    const text = captionText(lines.slice(start + 1).join(' '));
    if (!text) continue;
    transcript.push({ text, locator: lines[start].match(clock)[0].split(/[.,]/u)[0] });
  }
  return transcript;
}

function formatSeconds(seconds) {
  const rounded = Math.floor(seconds);
  const parts = [Math.floor(rounded / 3600), Math.floor(rounded / 60) % 60, rounded % 60];
  return parts.map((value) => String(value).padStart(2, '0')).join(':');
}

function readJson(content) {
  const data = JSON.parse(content);
  if (Array.isArray(data.events)) {
    return data.events.map((entry) => ({
      text: entry.segs?.map((segment) => segment.utf8 || '').join('') || '',
      locator: Number.isFinite(entry.tStartMs) ? formatSeconds(entry.tStartMs / 1000) : '',
    }));
  }
  const segments = Array.isArray(data) ? data : data.segments ?? data.transcript ?? data.text ?? data.content;
  if (typeof segments === 'string') return readPlain(segments);
  if (!Array.isArray(segments)) return [];
  return segments.map((entry) => ({
    text: typeof entry === 'string' ? entry : entry?.text ?? entry?.content ?? '',
    locator: Number.isFinite(entry?.start) ? formatSeconds(entry.start)
      : typeof entry?.timestamp === 'string' && clock.test(entry.timestamp) ? entry.timestamp.match(clock)[0] : '',
  }));
}

function readPlain(content) {
  const transcript = [];
  let locator = '';
  for (const line of content.replace(/\r\n?/gu, '\n').split('\n')) {
    const marker = line.trim().match(/^\[?((?:\d{1,3}:)?\d{1,2}:\d{2})\]?(?:\s+|$)/u);
    if (marker) locator = marker[1];
    const text = marker ? line.trim().slice(marker[0].length) : line;
    if (text.trim()) transcript.push({ text, locator });
  }
  return transcript;
}

async function readTranscript(path) {
  const extension = extname(path).toLowerCase();
  const bytes = await readFile(path);
  if (extension === '.docx') {
    const { default: mammoth } = await import('mammoth');
    return readPlain((await mammoth.extractRawText({ buffer: bytes })).value);
  }
  if (extension === '.pdf') {
    const { PDFParse } = await import('pdf-parse');
    const pdf = new PDFParse({ data: new Uint8Array(bytes) });
    try {
      const result = await pdf.getText();
      return result.pages.map((page) => ({ text: page.text, locator: 'Page ' + page.num }));
    } finally {
      await pdf.destroy();
    }
  }
  const content = decodeTranscript(bytes);
  if (extension === '.json' || extension === '.json3') return readJson(content);
  if (['.vtt', '.srt', '.sbv'].includes(extension)) return readCaptions(content);
  return readPlain(content);
}

function makePassages(segments, file) {
  const passages = [];
  let words = [];
  let size = 0;
  const store = () => {
    if (!words.length) return;
    const text = words.map((word) => word.text).join(' ');
    if (!/[\p{L}\p{N}]/u.test(text)) return;
    const locator = words[0].locator || 'Passage ' + (passages.length + 1);
    const id = createHash('sha256').update(JSON.stringify([file, locator, text])).digest('hex').slice(0, 24);
    if (!passages.some((passage) => passage.id === id)) passages.push({ id, file, locator, text });
  };
  for (const segment of segments) {
    if (typeof segment.text !== 'string') continue;
    for (const text of cleanText(segment.text).split(' ')) {
      if (!text) continue;
      if (size + text.length > 1120 && words.length) {
        store();
        words = words.slice(-24);
        size = words.reduce((total, word) => total + word.text.length + 1, 0);
      }
      words.push({ text, locator: segment.locator });
      size += text.length + 1;
    }
  }
  store();
  return passages;
}

async function findFiles(directory) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const paths = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name.startsWith('~$')) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) paths.push(...await findFiles(path));
    else if (entry.isFile() && extensions.has(extname(entry.name).toLowerCase())) paths.push(path);
  }
  return paths;
}

export function createLibrary(root) {
  const known = new Map();
  let pending;
  let current;
  async function refresh() {
    const files = [];
    const issues = [];
    const paths = (await findFiles(root)).sort(onlyName.compare);
    const listed = new Set(paths);
    let changed = !current;
    for (const path of known.keys()) {
      if (!listed.has(path)) { known.delete(path); changed = true; }
    }
    for (const path of paths) {
      const file = relative(root, path).split(sep).join('/');
      try {
        const info = await stat(path);
        const signature = info.mtimeMs + ':' + info.size;
        if (known.get(path)?.signature !== signature) {
          changed = true;
          const passages = makePassages(await readTranscript(path), file);
          known.set(path, { signature, passages });
        }
        if (known.get(path).passages.length) files.push(file);
        else issues.push(file);
      } catch {
        if (known.delete(path)) changed = true;
        issues.push(file);
      }
    }
    if (changed || JSON.stringify(issues) !== JSON.stringify(current.issues)) {
      const passages = paths.flatMap((path) => known.get(path)?.passages ?? []);
      current = { files, issues, passages, rank: makeSearch(passages) };
    }
    return current;
  }
  return {
    read() {
      pending ??= refresh().finally(() => { pending = undefined; });
      return pending;
    },
  };
}

const stopWords = new Set('a an and are as at be by can could did do does for from has have how i if in is it its me my of on or our say she so that the them these they this to us was we were what when where which who why will with would you your maa amma guruji'.split(' '));
const terms = new Map(Object.entries({
  bhakthi: 'bhakti', bakthi: 'bhakti', devotion: 'bhakti', devotional: 'bhakti',
  saadhana: 'sadhana', meditation: 'sadhana', upaasana: 'upasana',
  kaalika: 'kali', kaali: 'kali', adyakali: 'kali', kaalabhairava: 'bhairava', bhairav: 'bhairava',
  jap: 'japa', japam: 'japa', fear: 'fear', scared: 'fear', afraid: 'fear', fearful: 'fear',
}));

function tokenize(text) {
  const normalized = text.toLowerCase().normalize('NFKC').normalize('NFD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').normalize('NFC');
  const tokens = normalized.match(/[\p{L}\p{M}\p{N}]+/gu) || [];
  return tokens.filter((term) => term.length > 1 && !stopWords.has(term)).map((term) =>
    terms.get(term) ?? (/^[a-z]{5,}s$/u.test(term) ? term.slice(0, -1) : term));
}

function makeSearch(passages) {
  const documentFrequency = new Map();
  const indexed = passages.map((passage) => {
    const tokens = tokenize(passage.text + ' ' + passage.file);
    const counts = new Map();
    for (const token of tokens) counts.set(token, (counts.get(token) || 0) + 1);
    for (const token of counts.keys()) documentFrequency.set(token, (documentFrequency.get(token) || 0) + 1);
    return { passage, counts, length: tokens.length };
  });
  const average = indexed.reduce((sum, entry) => sum + entry.length, 0) / Math.max(indexed.length, 1) || 1;
  return (question, context = '') => {
    const direct = new Set(tokenize(question));
    const words = new Set([...direct, ...tokenize(context)]);
    return indexed.map(({ counts, passage, length }) => {
      let score = 0;
      for (const term of words) {
        const frequency = counts.get(term);
        if (!frequency) continue;
        const weight = Math.log1p((indexed.length - documentFrequency.get(term) + 0.5) / (documentFrequency.get(term) + 0.5));
        score += (direct.has(term) ? 1 : 0.43) * weight * (frequency * 2.2) / (frequency + 1.2 * (0.25 + 0.75 * length / average));
      }
      return { passage, score };
    }).sort((first, second) => second.score - first.score);
  };
}
