import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { dimensions } from './gemini.js';

const windowSize = 20;
const validVector = (vector) => Array.isArray(vector) && vector.length === dimensions && vector.every(Number.isFinite);
const dot = (left, right) => left.reduce((total, value, i) => total + value * right[i], 0);

export function createRetriever(cacheFile) {
  const vectors = new Map();
  let loaded;
  let indexing;
  let firstBatch;
  let pausedUntil = 0;
  let lastKeyTag;

  async function loadCache() {
    const contents = await readFile(cacheFile, 'utf8').catch(() => '');
    for (const row of contents.split('\n')) {
      if (!row.trim()) continue;
      try {
        const [id, vector] = JSON.parse(row);
        if (typeof id === 'string' && validVector(vector)) vectors.set(id, vector);
      } catch { /* A partial line can be rebuilt from its source. */ }
    }
  }

  function buildIndex(ranked, gemini, keyTag) {
    if (keyTag !== lastKeyTag) {
      pausedUntil = 0;
      lastKeyTag = keyTag;
    }
    if (indexing || Date.now() < pausedUntil) return;
    const missing = ranked.map(({ passage }) => passage).filter(({ id }) => !vectors.has(id));
    if (!missing.length) return;
    let firstDone;
    firstBatch = new Promise((resolve) => { firstDone = resolve; });
    indexing = (async () => {
      for (let offset = 0; offset < missing.length; offset += 24) {
        const batch = missing.slice(offset, offset + 24);
        const values = await gemini.embed(batch.map((passage) => 'title: ' + passage.file + ' | text: ' + passage.text));
        if (values.length !== batch.length || !values.every(validVector)) throw new Error('Incomplete embeddings');
        const records = batch.map(({ id }, i) => [id, values[i]]);
        for (const [id, value] of records) vectors.set(id, value);
        firstDone();
        await mkdir(dirname(cacheFile), { recursive: true });
        await appendFile(cacheFile, '\n' + records.map((record) => JSON.stringify(record)).join('\n') + '\n');
        if (offset + 24 < missing.length) await delay(150);
      }
    })().catch(() => {
      pausedUntil = Date.now() + 60000;
    }).finally(() => {
      firstDone();
      firstBatch = undefined;
      indexing = undefined;
    });
  }

  return async (library, question, history, gemini, keyTag) => {
    const last = history.at(-1) || '';
    const ranked = library.rank(question, last.slice(0, 450));
    if (ranked.length <= windowSize) return ranked.map(({ passage }) => passage);
    loaded ??= loadCache();
    await loaded;
    buildIndex(ranked, gemini, keyTag);
    if (!ranked.some(({ passage }) => vectors.has(passage.id)) && firstBatch) {
      await Promise.race([firstBatch, delay(3300)]);
    }
    const indexed = ranked.filter(({ passage }) => vectors.has(passage.id));
    let semantic = [];
    if (indexed.length) {
      try {
        const prefix = 'task: search result | query: ';
        const context = last && question.length < 220 ? '\nPrevious question: ' + last.slice(0, 400) : '';
        const [query] = await gemini.embed([prefix + question + context]);
        if (validVector(query)) {
          semantic = indexed.map(({ passage }) => ({ passage, score: dot(query, vectors.get(passage.id)) }))
            .sort((left, right) => right.score - left.score);
        }
      } catch { /* Exact word matching remains available under embedding quota. */ }
    }
    const selected = new Map();
    for (const { passage } of [...ranked.slice(0, 7), ...semantic.slice(0, 13), ...ranked]) {
      selected.set(passage.id, passage);
      if (selected.size === windowSize) break;
    }
    return [...selected.values()];
  };
}
