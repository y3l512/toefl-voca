// Firebase Firestore Cloud Storage Client for VocaCards Remote MCP
// Reads/updates only `custom_words` (+ `updated_at`) on `voca_sync/main` so `favorites` and `known_words` are preserved.
const https = require('https');
const crypto = require('crypto');

const DEFAULT_PROJECT_ID = 'toefl-5be18';
const SYNC_COLLECTION = 'voca_sync';
const SYNC_DOC_ID = 'main';

let cachedServiceToken = null;
let cachedServiceTokenExp = 0;

function getFirebaseConfig() {
  const projectId = process.env.FIREBASE_PROJECT_ID || DEFAULT_PROJECT_ID;
  const apiKey = process.env.FIREBASE_API_KEY || '';
  let serviceAccount = null;

  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    try {
      serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    } catch (e) {
      console.warn('[Firestore] Invalid FIREBASE_SERVICE_ACCOUNT_JSON');
    }
  } else if (process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY) {
    serviceAccount = {
      client_email: process.env.FIREBASE_CLIENT_EMAIL,
      private_key: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n')
    };
  }

  return {
    projectId: serviceAccount?.project_id || projectId,
    apiKey,
    serviceAccount
  };
}

function httpsRequest(method, urlStr, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request({
      method,
      hostname: u.hostname,
      port: u.port || 443,
      path: `${u.pathname}${u.search}`,
      timeout: 8000,
      headers: {
        'Accept': 'application/json',
        ...headers
      }
    }, (res) => {
      let raw = '';
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => {
        let parsed = null;
        try {
          parsed = raw ? JSON.parse(raw) : null;
        } catch (e) {
          parsed = raw;
        }
        resolve({ status: res.statusCode, data: parsed, raw });
      });
    });
    req.on('timeout', () => req.destroy(new Error('Firestore request timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function base64Url(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function getServiceAccountAccessToken(serviceAccount) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedServiceToken && cachedServiceTokenExp > now + 60) {
    return cachedServiceToken;
  }

  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64Url(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  }));

  const signingInput = `${header}.${claim}`;
  const signature = crypto
    .createSign('RSA-SHA256')
    .update(signingInput)
    .sign(serviceAccount.private_key);
  const assertion = `${signingInput}.${base64Url(signature)}`;

  const formBody = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion
  }).toString();

  const res = await httpsRequest(
    'POST',
    'https://oauth2.googleapis.com/token',
    { 'Content-Type': 'application/x-www-form-urlencoded' },
    formBody
  );

  if (res.status < 200 || res.status >= 300 || !res.data?.access_token) {
    throw new Error(`Failed to obtain Firebase Service Account token: HTTP ${res.status}`);
  }

  cachedServiceToken = res.data.access_token;
  cachedServiceTokenExp = now + Number(res.data.expires_in || 3600);
  return cachedServiceToken;
}

async function getFirestoreHeaders(config) {
  const headers = { 'Content-Type': 'application/json' };
  if (config.serviceAccount?.client_email && config.serviceAccount?.private_key) {
    const token = await getServiceAccountAccessToken(config.serviceAccount);
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function getDocBaseUrl(config) {
  const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(config.projectId)}/databases/(default)/documents/${SYNC_COLLECTION}/${SYNC_DOC_ID}`;
  return base;
}

function decodeFirestoreCustomWord(mapVal) {
  const f = mapVal?.mapValue?.fields || {};
  return {
    id: f.id?.stringValue || '',
    word: f.word?.stringValue || '',
    meaning: f.meaning?.stringValue || '',
    example_sentence: f.example_sentence?.stringValue || '',
    example_translation: f.example_translation?.stringValue || '',
    created_at: f.created_at?.stringValue || ''
  };
}

function encodeFirestoreCustomWord(item) {
  return {
    mapValue: {
      fields: {
        id: { stringValue: String(item.id || '') },
        word: { stringValue: String(item.word || '') },
        meaning: { stringValue: String(item.meaning || '') },
        example_sentence: { stringValue: String(item.example_sentence || item.exampleSentence || '') },
        example_translation: { stringValue: String(item.example_translation || item.exampleTranslation || '') },
        created_at: { stringValue: String(item.created_at || new Date().toISOString()) }
      }
    }
  };
}

async function fetchSyncDocument() {
  const config = getFirebaseConfig();
  const headers = await getFirestoreHeaders(config);
  let url = getDocBaseUrl(config);
  if (config.apiKey && !headers.Authorization) {
    url += `?key=${encodeURIComponent(config.apiKey)}`;
  }

  const res = await httpsRequest('GET', url, headers);
  if (res.status === 404) {
    return { exists: false, updateTime: null, customWords: [], rawFields: {} };
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Firestore read failed (HTTP ${res.status}): ${typeof res.data === 'object' ? JSON.stringify(res.data) : res.raw}`);
  }

  const values = res.data?.fields?.custom_words?.arrayValue?.values || [];
  const customWords = values.map(decodeFirestoreCustomWord).filter(w => w.word);

  return {
    exists: true,
    updateTime: res.data?.updateTime || null,
    customWords,
    rawFields: res.data?.fields || {}
  };
}

/**
 * Append new words to Firestore `custom_words` while strictly preserving `favorites`, `known_words`,
 * and existing `custom_words` items. Retries automatically on concurrent `updateTime` conflicts.
 */
async function appendCustomWordsSafely(newWordEntries, verifyNotDuplicateFn = null) {
  if (!Array.isArray(newWordEntries) || newWordEntries.length === 0) {
    return { saved: [], skippedDuplicates: [] };
  }

  const config = getFirebaseConfig();
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const doc = await fetchSyncDocument();
    const existing = doc.customWords || [];
    const toAppend = [];
    const skippedDuplicates = [];

    for (const candidate of newWordEntries) {
      if (typeof verifyNotDuplicateFn === 'function') {
        const dup = verifyNotDuplicateFn(candidate.word, [...existing, ...toAppend]);
        if (dup) {
          skippedDuplicates.push({ entry: candidate, existing: dup });
          continue;
        }
      }
      toAppend.push(candidate);
    }

    if (toAppend.length === 0) {
      return { saved: [], skippedDuplicates };
    }

    const merged = [...existing, ...toAppend];
    const headers = await getFirestoreHeaders(config);
    const params = new URLSearchParams();
    params.append('updateMask.fieldPaths', 'custom_words');
    params.append('updateMask.fieldPaths', 'updated_at');
    if (doc.exists && doc.updateTime) {
      params.append('currentDocument.updateTime', doc.updateTime);
    }
    if (config.apiKey && !headers.Authorization) {
      params.append('key', config.apiKey);
    }

    const url = `${getDocBaseUrl(config)}?${params.toString()}`;
    const body = JSON.stringify({
      fields: {
        custom_words: {
          arrayValue: {
            values: merged.map(encodeFirestoreCustomWord)
          }
        },
        updated_at: {
          timestampValue: new Date().toISOString()
        }
      }
    });

    const patchRes = await httpsRequest('PATCH', url, headers, body);
    if (patchRes.status >= 200 && patchRes.status < 300) {
      return { saved: toAppend, skippedDuplicates };
    }

    // HTTP 400/409/412 precondition failure due to concurrent write -> retry loop
    if ((patchRes.status === 400 || patchRes.status === 409 || patchRes.status === 412) && attempt < maxAttempts) {
      continue;
    }

    throw new Error(`Firestore write failed (HTTP ${patchRes.status}): ${typeof patchRes.data === 'object' ? JSON.stringify(patchRes.data) : patchRes.raw}`);
  }

  throw new Error('Firestore write failed after concurrent retry attempts');
}

module.exports = {
  getFirebaseConfig,
  fetchSyncDocument,
  appendCustomWordsSafely
};
