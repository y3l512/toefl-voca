// VocaCards Vocabulary Engine: CSV + Firestore Unified Loading, Lemma-Aware Duplicate Check, Search & Batch Registration
const fs = require('fs');
const path = require('path');
const translateHandler = require('../translate');
const firestore = require('./firestore');

const POS_LABELS = {
  noun: '명',
  verb: '동',
  adjective: '형',
  adverb: '부',
  preposition: '전',
  conjunction: '접',
  pronoun: '대',
  interjection: '감',
  phrase: '숙'
};

const IRREGULAR_LEMMAS = {
  // Irregular verbs
  arose: 'arise', arisen: 'arise',
  was: 'be', were: 'be', been: 'be',
  bore: 'bear', borne: 'bear',
  began: 'begin', begun: 'begin',
  bound: 'bind',
  broke: 'break', broken: 'break',
  brought: 'bring',
  built: 'build',
  caught: 'catch',
  chose: 'choose', chosen: 'choose',
  came: 'come',
  dealt: 'deal',
  did: 'do', done: 'do',
  drew: 'draw', drawn: 'draw',
  drank: 'drink', drunk: 'drink',
  drove: 'drive', driven: 'drive',
  ate: 'eat', eaten: 'eat',
  fell: 'fall', fallen: 'fall',
  fed: 'feed',
  felt: 'feel',
  fought: 'fight',
  found: 'find',
  fled: 'flee',
  flew: 'fly', flown: 'fly',
  forbade: 'forbid', forbidden: 'forbid',
  forgot: 'forget', forgotten: 'forget',
  forsook: 'forsake', forsaken: 'forsake',
  froze: 'freeze', frozen: 'freeze',
  got: 'get', gotten: 'get',
  gave: 'give', given: 'give',
  went: 'go', gone: 'go',
  grew: 'grow', grown: 'grow',
  held: 'hold',
  kept: 'keep',
  knew: 'know', known: 'know',
  laid: 'lay',
  led: 'lead',
  left: 'leave',
  lent: 'lend',
  lit: 'light',
  lost: 'lose',
  made: 'make',
  meant: 'mean',
  met: 'meet',
  overcame: 'overcome',
  paid: 'pay',
  ran: 'run',
  said: 'say',
  saw: 'see', seen: 'see',
  sought: 'seek',
  sold: 'sell',
  sent: 'send',
  shook: 'shake', shaken: 'shake',
  shone: 'shine',
  shot: 'shoot',
  showed: 'show', shown: 'show',
  shrank: 'shrink', shrunk: 'shrink',
  sang: 'sing', sung: 'sing',
  sank: 'sink', sunk: 'sink',
  sat: 'sit',
  slept: 'sleep',
  slid: 'slide',
  spoke: 'speak', spoken: 'speak',
  spent: 'spend',
  spun: 'spin',
  stood: 'stand',
  stole: 'steal', stolen: 'steal',
  stuck: 'stick',
  struck: 'strike', stricken: 'strike',
  strove: 'strive', striven: 'strive',
  swore: 'swear', sworn: 'swear',
  swept: 'sweep',
  swam: 'swim', swum: 'swim',
  swung: 'swing',
  took: 'take', taken: 'take',
  taught: 'teach',
  tore: 'tear', torn: 'tear',
  told: 'tell',
  thought: 'think',
  threw: 'throw', thrown: 'throw',
  understood: 'understand',
  undertook: 'undertake', undertaken: 'undertake',
  woke: 'wake', woken: 'wake',
  wore: 'wear', worn: 'wear',
  wove: 'weave', woven: 'weave',
  wept: 'weep',
  won: 'win',
  wound: 'wind',
  withdrew: 'withdraw', withdrawn: 'withdraw',
  withstood: 'withstand',
  wrote: 'write', written: 'write',
  // Irregular / Latin / Greek nouns
  analyses: 'analysis',
  appendices: 'appendix',
  axes: 'axis',
  bacteria: 'bacterium',
  bases: 'basis',
  cacti: 'cactus',
  children: 'child',
  crises: 'crisis',
  criteria: 'criterion',
  curricula: 'curriculum',
  data: 'datum',
  diagnoses: 'diagnosis',
  elves: 'elf',
  feet: 'foot',
  foci: 'focus',
  formulae: 'formula',
  fungi: 'fungus',
  geese: 'goose',
  halves: 'half',
  hypotheses: 'hypothesis',
  indices: 'index',
  knives: 'knife',
  larvae: 'larva',
  leaves: 'leaf',
  lives: 'life',
  loci: 'locus',
  matrices: 'matrix',
  media: 'medium',
  memoranda: 'memorandum',
  men: 'man',
  mice: 'mouse',
  nebulae: 'nebula',
  nuclei: 'nucleus',
  oases: 'oasis',
  ova: 'ovum',
  parentheses: 'parenthesis',
  people: 'person',
  phenomena: 'phenomenon',
  radii: 'radius',
  selves: 'self',
  stimuli: 'stimulus',
  strata: 'stratum',
  syllabi: 'syllabus',
  symposia: 'symposium',
  syntheses: 'synthesis',
  teeth: 'tooth',
  theses: 'thesis',
  vertebrae: 'vertebra',
  vertices: 'vertex',
  wives: 'wife',
  wolves: 'wolf',
  women: 'woman'
};

function parseCSVLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      inQuotes = !inQuotes;
    } else if (char === ',' && !inQuotes) {
      result.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  result.push(current);
  return result;
}

function normalizeWordText(word) {
  return String(word || '')
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u00A0/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function canonicalKey(word) {
  return normalizeWordText(word).toLowerCase();
}

function compactKey(word) {
  return canonicalKey(word).replace(/[-–—\s]+/g, ' ').trim();
}

/**
 * Generate inflectional lemma variants for a single English word token so
 * inflected/plural forms (e.g. tactics/tactic, deviates/deviated/deviating)
 * reliably match their base dictionary headword.
 */
function getSingleTokenLemmaForms(token) {
  const clean = canonicalKey(token);
  const forms = new Set();
  if (!clean) return forms;
  forms.add(clean);

  if (IRREGULAR_LEMMAS[clean]) {
    forms.add(IRREGULAR_LEMMAS[clean]);
  }

  // Plural / 3rd-person singular (-ies, -ves, -es, -s)
  if (clean.endsWith('ies') && clean.length > 4) {
    forms.add(`${clean.slice(0, -3)}y`);
  }
  if (clean.endsWith('ves') && clean.length > 4) {
    forms.add(`${clean.slice(0, -3)}f`);
    forms.add(`${clean.slice(0, -3)}fe`);
  }
  if (/(ches|shes|xes|zes|sses|oes)$/.test(clean) && clean.length > 4) {
    forms.add(clean.slice(0, -2));
  }
  if (clean.endsWith('es') && clean.length > 3) {
    forms.add(clean.slice(0, -1)); // e.g. deviates -> deviate
    forms.add(clean.slice(0, -2));
  }
  if (clean.endsWith('s') && !/(ss|us|is|ous|ics)$/.test(clean) && clean.length > 3) {
    forms.add(clean.slice(0, -1));
  }
  // Special case: plural -ics words like tactics -> tactic
  if (clean.endsWith('ics') && clean.length > 4) {
    forms.add(clean.slice(0, -1));
  }

  // Past tense / past participle (-ied, -ed)
  if (clean.endsWith('ied') && clean.length > 4) {
    forms.add(`${clean.slice(0, -3)}y`);
  }
  if (clean.endsWith('ed') && clean.length > 4) {
    forms.add(clean.slice(0, -1)); // deviated -> deviate
    const stem = clean.slice(0, -2);
    forms.add(stem);
    if (/([bcdfghjklmnpqrstvwxyz])\1$/.test(stem) && stem.length > 3) {
      forms.add(stem.slice(0, -1)); // stopped -> stop
    }
  }

  // Present participle / gerund (-ing)
  if (clean.endsWith('ying') && clean.length > 5) {
    forms.add(`${clean.slice(0, -4)}ie`);
  }
  if (clean.endsWith('ing') && clean.length > 5) {
    const stem = clean.slice(0, -3);
    forms.add(stem);
    forms.add(`${stem}e`); // deviating -> deviate
    if (/([bcdfghjklmnpqrstvwxyz])\1$/.test(stem) && stem.length > 3) {
      forms.add(stem.slice(0, -1)); // stopping -> stop
    }
  }

  return forms;
}

/**
 * Generate comparison keys (exact, hyphen-normalized, and inflectional lemma keys)
 * for single words and multi-word idioms.
 */
function getWordMatchKeys(word) {
  const exact = canonicalKey(word);
  const compact = compactKey(word);
  const keys = new Set([exact, compact]);

  const tokens = compact.split(' ').filter(Boolean);
  if (tokens.length === 1) {
    for (const f of getSingleTokenLemmaForms(tokens[0])) {
      keys.add(f);
    }
  } else if (tokens.length > 1) {
    // For multi-word phrases / phrasal verbs (e.g., "sprang up" / "springing up" vs "spring up")
    const headForms = getSingleTokenLemmaForms(tokens[0]);
    const tail = tokens.slice(1).join(' ');
    for (const hf of headForms) {
      keys.add(`${hf} ${tail}`);
    }
    const lastForms = getSingleTokenLemmaForms(tokens[tokens.length - 1]);
    const prefix = tokens.slice(0, -1).join(' ');
    for (const lf of lastForms) {
      keys.add(`${prefix} ${lf}`);
    }
  }

  return keys;
}

/**
 * Check if two vocabulary strings refer to the same lexical entry (via exact, case, space, or inflectional lemma).
 */
function isLexicalMatch(wordA, wordB) {
  const exactA = canonicalKey(wordA);
  const exactB = canonicalKey(wordB);
  if (!exactA || !exactB) return false;
  if (exactA === exactB || compactKey(exactA) === compactKey(exactB)) return true;

  const keysA = getWordMatchKeys(exactA);
  const keysB = getWordMatchKeys(exactB);
  for (const k of keysA) {
    if (keysB.has(k)) {
      // Prevent false matches when one word is the exact dictionary base of an independent -ing/-ed noun/adj
      // only match if they share an inflectional stem (already validated above)
      return true;
    }
  }
  return false;
}

function resolveCsvPath() {
  const candidates = [
    path.join(__dirname, '..', '..', 'word.csv'),
    path.join(process.cwd(), 'word.csv')
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function loadCsvWords() {
  const csvPath = resolveCsvPath();
  if (!csvPath) return [];
  const csvText = fs.readFileSync(csvPath, 'utf8');
  const lines = csvText.split(/\r?\n/);
  const startIdx = lines[0] && lines[0].includes('영단어') ? 1 : 0;
  const items = [];

  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const parts = parseCSVLine(line);
    if (parts.length >= 2) {
      const wordStr = normalizeWordText(parts[0]);
      const meaningStr = parts.slice(1).join(', ').trim();
      if (wordStr && meaningStr) {
        const id = `csv_${i}_${wordStr.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
        items.push({
          id,
          word: wordStr,
          meaning: meaningStr,
          example_sentence: '',
          example_translation: '',
          source: 'word.csv'
        });
      }
    }
  }
  return items;
}

function extractPosFromMeaning(meaning) {
  const match = String(meaning || '').trim().match(/^\[([^\]]+)\]/);
  if (match) return match[1].trim();
  return '';
}

function formatMeaningWithPos(meaning, partOfSpeech) {
  const cleanMeaning = String(meaning || '').trim();
  if (!cleanMeaning) return '';
  if (/^\[[^\]]+\]/.test(cleanMeaning)) {
    return cleanMeaning;
  }
  const normPos = translateHandler.normalizePosTag(partOfSpeech);
  const label = POS_LABELS[normPos];
  if (label) {
    return `[${label}] ${cleanMeaning}`;
  }
  return cleanMeaning;
}

function validateWordSyntax(word) {
  const clean = normalizeWordText(word);
  if (!clean) {
    return { valid: false, reason: 'Word cannot be empty' };
  }
  if (clean.length > 80) {
    return { valid: false, reason: 'Word or idiom exceeds maximum length (80 characters)' };
  }
  if (!/^[a-zA-Z][a-zA-Z\s'-]*$/.test(clean)) {
    return { valid: false, reason: 'Word must contain valid English letters, spaces, hyphens, or apostrophes' };
  }
  return { valid: true, word: clean };
}

async function verifyEnglishSpelling(word) {
  const clean = canonicalKey(word);
  const tokens = compactKey(clean).split(' ').filter(Boolean);
  if (tokens.length === 0) return false;

  try {
    for (const token of tokens) {
      const data = await translateHandler.fetchJson(
        `https://api.datamuse.com/words?sp=${encodeURIComponent(token)}&max=1`
      );
      const matched = Array.isArray(data) && data.length > 0 && data[0].word.toLowerCase() === token;
      if (!matched) {
        // Double-check against Free Dictionary API for rare academic inflections
        try {
          const dict = await translateHandler.fetchJson(
            `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(token)}`
          );
          if (Array.isArray(dict) && dict.length > 0) continue;
        } catch (e) {}
        return false;
      }
    }
    return true;
  } catch (err) {
    // Allow when external dictionary service is temporarily unreachable
    return true;
  }
}

async function loadAllVocabulary() {
  const [csvWords, syncDoc] = await Promise.all([
    Promise.resolve(loadCsvWords()),
    firestore.fetchSyncDocument()
  ]);

  const customWords = (syncDoc.customWords || []).map(c => ({
    ...c,
    word: normalizeWordText(c.word),
    source: 'custom_words'
  }));

  return {
    csvWords,
    customWords,
    allWords: [...csvWords, ...customWords]
  };
}

function findDuplicateWord(word, wordList) {
  const candidateKeys = getWordMatchKeys(word);
  const exactKey = canonicalKey(word);

  // First pass: exact normalized match
  for (const item of wordList) {
    if (canonicalKey(item.word) === exactKey) {
      return { match: item, matchType: 'exact' };
    }
  }
  // Second pass: compact/hyphen/space match
  const compKey = compactKey(word);
  for (const item of wordList) {
    if (compactKey(item.word) === compKey) {
      return { match: item, matchType: 'whitespace_or_hyphen' };
    }
  }
  // Third pass: lemma/stem overlap match
  for (const item of wordList) {
    const existingKeys = getWordMatchKeys(item.word);
    for (const k of candidateKeys) {
      if (existingKeys.has(k)) {
        return { match: item, matchType: 'lemma', matchedKey: k };
      }
    }
  }
  return null;
}

/**
 * Search words and idioms across word.csv + Firestore custom_words.
 */
async function searchVocabulary(query, limit = 20) {
  const normalizedQuery = normalizeWordText(query);
  if (!normalizedQuery) {
    throw new Error('query parameter is required');
  }

  const maxResults = Math.min(Math.max(Number(limit) || 20, 1), 50);
  const { allWords } = await loadAllVocabulary();
  const qLower = normalizedQuery.toLowerCase();
  const qCompact = compactKey(normalizedQuery);
  const qKeys = getWordMatchKeys(normalizedQuery);

  const scored = [];
  for (const item of allWords) {
    const wLower = canonicalKey(item.word);
    const wCompact = compactKey(item.word);
    const meaningLower = String(item.meaning || '').toLowerCase();

    let score = 0;
    let matchType = '';

    if (wLower === qLower) {
      score = 100;
      matchType = 'exact';
    } else if (wCompact === qCompact) {
      score = 95;
      matchType = 'whitespace_or_hyphen';
    } else {
      const itemKeys = getWordMatchKeys(item.word);
      let lemmaHit = false;
      for (const k of qKeys) {
        if (itemKeys.has(k)) {
          lemmaHit = true;
          break;
        }
      }
      if (lemmaHit) {
        score = 88;
        matchType = 'lemma';
      } else if (wLower.startsWith(qLower)) {
        score = 75;
        matchType = 'prefix';
      } else if (wLower.includes(qLower) || wCompact.includes(qCompact)) {
        score = 65;
        matchType = 'substring';
      } else if (meaningLower.includes(qLower)) {
        score = 55;
        matchType = 'meaning';
      }
    }

    if (score > 0) {
      scored.push({
        score,
        match_type: matchType,
        id: item.id,
        word: item.word,
        part_of_speech: extractPosFromMeaning(item.meaning),
        meaning: item.meaning,
        example_sentence: item.example_sentence || '',
        example_translation: item.example_translation || '',
        source: item.source
      });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.word.localeCompare(b.word));

  return {
    query: normalizedQuery,
    total_matches: scored.length,
    results: scored.slice(0, maxResults)
  };
}

/**
 * Prepare a validated, enriched custom_word entry or detect duplicate/failure.
 */
async function prepareWordEntry(rawItem, existingWords, options = {}) {
  const inputObj = typeof rawItem === 'string' ? { word: rawItem } : (rawItem || {});
  const syntax = validateWordSyntax(inputObj.word);
  if (!syntax.valid) {
    return {
      status: 'failed',
      input_word: String(inputObj.word || ''),
      reason: syntax.reason
    };
  }

  const cleanWord = syntax.word;

  // Duplicate check BEFORE external translation calls (prevents unnecessary API work & protects existing entries)
  const dup = findDuplicateWord(cleanWord, existingWords);
  if (dup) {
    return {
      status: 'duplicate',
      input_word: cleanWord,
      match_type: dup.matchType,
      reason: `Already registered as "${dup.match.word}" (${dup.match.source})`,
      existing_word: {
        id: dup.match.id,
        word: dup.match.word,
        part_of_speech: extractPosFromMeaning(dup.match.meaning),
        meaning: dup.match.meaning,
        example_sentence: dup.match.example_sentence || '',
        example_translation: dup.match.example_translation || '',
        source: dup.match.source
      }
    };
  }

  if (options.validateSpelling !== false) {
    const validEnglish = await verifyEnglishSpelling(cleanWord);
    if (!validEnglish) {
      return {
        status: 'failed',
        input_word: cleanWord,
        reason: `"${cleanWord}" does not appear to be a valid English word or idiom`
      };
    }
  }

  const enriched = await translateHandler.enrichWordData(cleanWord, {
    partOfSpeech: inputObj.part_of_speech || inputObj.partOfSpeech || '',
    meaning: inputObj.meaning || '',
    exampleSentence: inputObj.example_sentence || inputObj.exampleSentence || '',
    exampleTranslation: inputObj.example_translation || inputObj.exampleTranslation || ''
  });

  if (!enriched.translated) {
    return {
      status: 'failed',
      input_word: cleanWord,
      reason: 'Could not determine Korean meaning automatically'
    };
  }

  const effectivePos = enriched.partOfSpeech || (cleanWord.includes(' ') ? 'phrase' : '');
  const formattedMeaning = formatMeaningWithPos(enriched.translated, effectivePos);
  const slug = cleanWord.toLowerCase().replace(/[^a-z0-9]/g, '');
  const id = `user_${Date.now()}_${Math.floor(Math.random() * 1000).toString().padStart(3, '0')}_${slug}`;

  const entry = {
    id,
    word: cleanWord,
    meaning: formattedMeaning,
    example_sentence: enriched.exampleSentence || '',
    example_translation: enriched.exampleTranslation || '',
    created_at: new Date().toISOString()
  };

  return {
    status: 'ready',
    input_word: cleanWord,
    part_of_speech: extractPosFromMeaning(formattedMeaning) || effectivePos,
    entry
  };
}

function formatSavedWordResponse(entry, pos) {
  return {
    id: entry.id,
    word: entry.word,
    part_of_speech: pos || extractPosFromMeaning(entry.meaning),
    meaning: entry.meaning,
    example_sentence: entry.example_sentence,
    example_translation: entry.example_translation,
    created_at: entry.created_at,
    source: 'custom_words'
  };
}

/**
 * Add a single vocabulary word or idiom. Never overwrites duplicates.
 */
async function addVocabularyWord(item, options = {}) {
  const batchResult = await addVocabularyBatch([item], options);
  const first = batchResult.results[0];
  return first;
}

/**
 * Add multiple vocabulary words/idioms in a single Firestore update, preserving existing words & study progress.
 */
async function addVocabularyBatch(items, options = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('items must be a non-empty array');
  }
  if (items.length > 30) {
    throw new Error('Maximum 30 words allowed per batch request');
  }

  const { csvWords, customWords, allWords } = await loadAllVocabulary();
  const workingList = [...allWords];
  const preparedResults = new Array(items.length);
  const readyEntries = [];

  for (let i = 0; i < items.length; i++) {
    try {
      const prep = await prepareWordEntry(items[i], workingList, options);
      preparedResults[i] = prep;
      if (prep.status === 'ready') {
        workingList.push({ ...prep.entry, source: 'pending_batch' });
        readyEntries.push({ index: i, prep });
      }
    } catch (err) {
      preparedResults[i] = {
        status: 'failed',
        input_word: typeof items[i] === 'string' ? items[i] : String(items[i]?.word || ''),
        reason: err.message || 'Unexpected error while preparing entry'
      };
    }
  }

  if (readyEntries.length > 0) {
    const entriesToSave = readyEntries.map(r => r.prep.entry);
    const persistResult = await firestore.appendCustomWordsSafely(
      entriesToSave,
      (word, cloudCustomWords) => {
        const dup = findDuplicateWord(word, [...csvWords, ...cloudCustomWords]);
        return dup ? dup.match : null;
      }
    );

    const savedIds = new Set(persistResult.saved.map(s => s.id));
    const skippedById = new Map(persistResult.skippedDuplicates.map(d => [d.entry.id, d.existing]));

    for (const { index, prep } of readyEntries) {
      if (savedIds.has(prep.entry.id)) {
        preparedResults[index] = {
          status: 'created',
          input_word: prep.input_word,
          saved_word: formatSavedWordResponse(prep.entry, prep.part_of_speech)
        };
      } else if (skippedById.has(prep.entry.id)) {
        const existing = skippedById.get(prep.entry.id);
        preparedResults[index] = {
          status: 'duplicate',
          input_word: prep.input_word,
          match_type: 'concurrent_check',
          reason: `Already registered as "${existing.word}"`,
          existing_word: {
            id: existing.id,
            word: existing.word,
            part_of_speech: extractPosFromMeaning(existing.meaning),
            meaning: existing.meaning,
            example_sentence: existing.example_sentence || '',
            example_translation: existing.example_translation || '',
            source: existing.source || 'custom_words'
          }
        };
      } else {
        preparedResults[index] = {
          status: 'failed',
          input_word: prep.input_word,
          reason: 'Entry was not persisted'
        };
      }
    }
  }

  const summary = {
    total: preparedResults.length,
    created: preparedResults.filter(r => r.status === 'created').length,
    duplicate: preparedResults.filter(r => r.status === 'duplicate').length,
    failed: preparedResults.filter(r => r.status === 'failed').length
  };

  return {
    summary,
    results: preparedResults
  };
}

module.exports = {
  normalizeWordText,
  canonicalKey,
  compactKey,
  getSingleTokenLemmaForms,
  getWordMatchKeys,
  isLexicalMatch,
  loadCsvWords,
  loadAllVocabulary,
  findDuplicateWord,
  searchVocabulary,
  addVocabularyWord,
  addVocabularyBatch,
  extractPosFromMeaning,
  formatMeaningWithPos
};
