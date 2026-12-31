// Automated Tests for VocaCards Remote MCP Server (OAuth 2.1 + PKCE, Auth, Duplicate/Lemma, Search, Batch Add)
const assert = require('assert');
const crypto = require('crypto');
const { EventEmitter } = require('events');

// Ensure isolated test secrets via process.env
process.env.MCP_TOKEN_SECRET = 'test_mcp_token_secret_1234567890';
process.env.MCP_ADMIN_PASSWORD = 'test_admin_password_!@#';
process.env.MCP_BEARER_TOKEN = 'test_static_bearer_token_987';

const auth = require('../api/_lib/auth');
const firestore = require('../api/_lib/firestore');
const translateHandler = require('../api/translate');
const vocab = require('../api/_lib/vocab');
const mcpHandler = require('../api/mcp');
const oauthHandler = require('../api/oauth');

function createMockReq({ method = 'GET', url = '/', headers = {}, body = undefined }) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host: 'voca-cards-ios18.vercel.app', ...headers };
  req.body = body;
  return req;
}

function createMockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    writeHead(status, hdrs = {}) {
      this.statusCode = status;
      for (const [k, v] of Object.entries(hdrs)) {
        this.headers[k.toLowerCase()] = v;
      }
    },
    end(chunk = '') {
      this.body += chunk ? String(chunk) : '';
    }
  };
  return res;
}

async function runTests() {
  let passed = 0;
  async function test(name, fn) {
    try {
      await fn();
      console.log(`PASS: ${name}`);
      passed++;
    } catch (err) {
      console.error(`FAIL: ${name}`);
      console.error(err);
      process.exitCode = 1;
    }
  }

  // 1. Lemma / Case / Whitespace Duplicate Detection Tests
  await test('Duplicate detection normalizes case, whitespace, and inflectional lemmas', () => {
    const csv = vocab.loadCsvWords();
    assert.ok(csv.length >= 360, 'word.csv should load >= 360 entries');

    assert.ok(vocab.findDuplicateWord('deviate', csv), 'exact deviate');
    assert.ok(vocab.findDuplicateWord('  DEVIATES  ', csv), 'inflected deviates + spaces');
    assert.ok(vocab.findDuplicateWord('deviated', csv), 'inflected deviated');
    assert.ok(vocab.findDuplicateWord('deviating', csv), 'inflected deviating');
    assert.ok(vocab.findDuplicateWord('Tactics', csv), 'plural Tactics vs tactic');
    assert.ok(vocab.findDuplicateWord('  in   ACCORDANCE   with ', csv), 'idiom whitespace normalization');
    assert.ok(vocab.findDuplicateWord('query', csv), 'singular query vs queries in word.csv');
    assert.strictEqual(vocab.findDuplicateWord('ubiquitousness', csv), null, 'non-duplicate word returns null');
  });

  // 2. Auth Fail-Closed & Challenge Tests
  await test('Unauthenticated /mcp returns 401 with WWW-Authenticate resource_metadata header', async () => {
    const req = createMockReq({
      method: 'POST',
      url: '/mcp',
      body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }
    });
    const res = createMockRes();
    await mcpHandler(req, res);
    assert.strictEqual(res.statusCode, 401);
    assert.ok(res.headers['www-authenticate'].includes('resource_metadata="https://voca-cards-ios18.vercel.app/.well-known/oauth-protected-resource"'));
  });

  await test('Fail-closed 503 if auth env vars are missing', async () => {
    const prevSecret = process.env.MCP_TOKEN_SECRET;
    const prevBearer = process.env.MCP_BEARER_TOKEN;
    delete process.env.MCP_TOKEN_SECRET;
    delete process.env.MCP_BEARER_TOKEN;

    const req = createMockReq({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: 'Bearer anything' },
      body: { jsonrpc: '2.0', id: 1, method: 'ping' }
    });
    const res = createMockRes();
    await mcpHandler(req, res);
    assert.strictEqual(res.statusCode, 503);

    process.env.MCP_TOKEN_SECRET = prevSecret;
    process.env.MCP_BEARER_TOKEN = prevBearer;
  });

  // 3. OAuth 2.1 Discovery + DCR + PKCE Flow Tests
  await test('OAuth 2.1 Protected Resource & Authorization Server Metadata', async () => {
    const res1 = createMockRes();
    await oauthHandler(createMockReq({ method: 'GET', url: '/.well-known/oauth-protected-resource' }), res1);
    assert.strictEqual(res1.statusCode, 200);
    const meta1 = JSON.parse(res1.body);
    assert.strictEqual(meta1.resource, 'https://voca-cards-ios18.vercel.app/mcp');
    assert.deepStrictEqual(meta1.authorization_servers, ['https://voca-cards-ios18.vercel.app']);

    const res2 = createMockRes();
    await oauthHandler(createMockReq({ method: 'GET', url: '/.well-known/oauth-authorization-server' }), res2);
    assert.strictEqual(res2.statusCode, 200);
    const meta2 = JSON.parse(res2.body);
    assert.strictEqual(meta2.token_endpoint, 'https://voca-cards-ios18.vercel.app/oauth/token');
    assert.strictEqual(meta2.registration_endpoint, 'https://voca-cards-ios18.vercel.app/oauth/register');
    assert.ok(meta2.code_challenge_methods_supported.includes('S256'));
  });

  await test('Full OAuth 2.1 DCR -> Authorize (PKCE S256) -> Token -> Refresh -> MCP access', async () => {
    // a. DCR
    const dcrRes = createMockRes();
    await oauthHandler(createMockReq({
      method: 'POST',
      url: '/oauth/register',
      body: {
        client_name: 'ChatGPT Test',
        redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
        token_endpoint_auth_method: 'none'
      }
    }), dcrRes);
    assert.strictEqual(dcrRes.statusCode, 201);
    const client = JSON.parse(dcrRes.body);
    assert.ok(client.client_id.startsWith('vc.'));

    // b. PKCE values
    const codeVerifier = 'test_verifier_string_with_sufficient_entropy_for_pkce_s256_check';
    const codeChallenge = auth.base64UrlEncode(crypto.createHash('sha256').update(codeVerifier).digest());

    // c. GET /oauth/authorize
    const authGetUrl = `/oauth/authorize?response_type=code&client_id=${encodeURIComponent(client.client_id)}&redirect_uri=${encodeURIComponent(client.redirect_uris[0])}&state=xyz123&code_challenge=${codeChallenge}&code_challenge_method=S256&resource=${encodeURIComponent('https://voca-cards-ios18.vercel.app/mcp')}`;
    const authGetRes = createMockRes();
    await oauthHandler(createMockReq({ method: 'GET', url: authGetUrl }), authGetRes);
    assert.strictEqual(authGetRes.statusCode, 200);
    const txMatch = authGetRes.body.match(/name="tx" value="([^"]+)"/);
    assert.ok(txMatch, 'authorize form should embed signed tx');
    const tx = txMatch[1];

    // d. Wrong password rejected with 401
    const badPostRes = createMockRes();
    await oauthHandler(createMockReq({
      method: 'POST',
      url: '/oauth/authorize',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: { tx, password: 'wrong_password' }
    }), badPostRes);
    assert.strictEqual(badPostRes.statusCode, 401);

    // e. Correct password redirects with auth code
    const goodPostRes = createMockRes();
    await oauthHandler(createMockReq({
      method: 'POST',
      url: '/oauth/authorize',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: { tx, password: process.env.MCP_ADMIN_PASSWORD }
    }), goodPostRes);
    assert.strictEqual(goodPostRes.statusCode, 302);
    const loc = new URL(goodPostRes.headers.location);
    assert.strictEqual(loc.searchParams.get('state'), 'xyz123');
    const authCode = loc.searchParams.get('code');
    assert.ok(authCode);

    // f. Wrong PKCE code_verifier rejected
    const badTokRes = createMockRes();
    await oauthHandler(createMockReq({
      method: 'POST',
      url: '/oauth/token',
      body: {
        grant_type: 'authorization_code',
        code: authCode,
        client_id: client.client_id,
        redirect_uri: client.redirect_uris[0],
        code_verifier: 'wrong_verifier'
      }
    }), badTokRes);
    assert.strictEqual(badTokRes.statusCode, 400);

    // g. Valid PKCE exchange returns Bearer access_token + refresh_token
    const tokRes = createMockRes();
    await oauthHandler(createMockReq({
      method: 'POST',
      url: '/oauth/token',
      body: {
        grant_type: 'authorization_code',
        code: authCode,
        client_id: client.client_id,
        redirect_uri: client.redirect_uris[0],
        code_verifier: codeVerifier
      }
    }), tokRes);
    assert.strictEqual(tokRes.statusCode, 200);
    const tokens = JSON.parse(tokRes.body);
    assert.ok(tokens.access_token);
    assert.ok(tokens.refresh_token);

    // h. Call /mcp initialize + notifications/initialized + tools/list with issued OAuth token
    const initRes = createMockRes();
    await mcpHandler(createMockReq({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${tokens.access_token}` },
      body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }
    }), initRes);
    assert.strictEqual(initRes.statusCode, 200);
    assert.ok(initRes.headers['mcp-session-id']);
    const initJson = JSON.parse(initRes.body);
    assert.strictEqual(initJson.result.serverInfo.name, 'vocacards-toefl-mcp');

    const notifRes = createMockRes();
    await mcpHandler(createMockReq({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${tokens.access_token}`, 'mcp-session-id': initRes.headers['mcp-session-id'] },
      body: { jsonrpc: '2.0', method: 'notifications/initialized' }
    }), notifRes);
    assert.strictEqual(notifRes.statusCode, 202);

    const listRes = createMockRes();
    await mcpHandler(createMockReq({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${tokens.access_token}` },
      body: { jsonrpc: '2.0', id: 2, method: 'tools/list' }
    }), listRes);
    assert.strictEqual(listRes.statusCode, 200);
    const listJson = JSON.parse(listRes.body);
    assert.deepStrictEqual(
      listJson.result.tools.map(t => t.name),
      ['search_vocabulary', 'add_vocabulary', 'add_vocabulary_batch']
    );
  });

  // 4. Mocked Firestore & Enrichment Tests for search_vocabulary, add_vocabulary, add_vocabulary_batch
  const mockCloudWords = [
    {
      id: 'user_1790390545221_cohesion',
      word: 'cohesion',
      meaning: '[명] 응집력',
      example_sentence: 'Social cohesion strengthens community resilience.',
      example_translation: '사회적 응집력은 공동체의 회복력을 강화한다.',
      created_at: '2026-11-10T01:38:47.355Z'
    }
  ];

  const origFetchSync = firestore.fetchSyncDocument;
  const origAppendSafely = firestore.appendCustomWordsSafely;
  const origEnrich = translateHandler.enrichWordData;
  const origFetchJson = translateHandler.fetchJson;

  firestore.fetchSyncDocument = async () => ({
    exists: true,
    updateTime: '2026-12-31T00:00:00Z',
    customWords: [...mockCloudWords]
  });

  firestore.appendCustomWordsSafely = async (entries, verifyFn) => {
    const saved = [];
    const skippedDuplicates = [];
    for (const e of entries) {
      const dup = verifyFn ? verifyFn(e.word, mockCloudWords) : null;
      if (dup) {
        skippedDuplicates.push({ entry: e, existing: dup });
      } else {
        mockCloudWords.push(e);
        saved.push(e);
      }
    }
    return { saved, skippedDuplicates };
  };

  translateHandler.fetchJson = async (url) => {
    if (url.includes('datamuse.com')) {
      const u = new URL(url);
      const sp = u.searchParams.get('sp');
      if (sp === 'zzzzinvalidword') return [];
      return [{ word: sp }];
    }
    return [];
  };

  translateHandler.enrichWordData = async (word, overrides = {}) => ({
    translated: overrides.meaning || (word === 'ameliorate' ? '개선하다' : '완화하다'),
    exampleSentence: overrides.exampleSentence || `Scientific policies aim to ${word} environmental damage.`,
    exampleTranslation: overrides.exampleTranslation || `과학적 정책은 환경 피해를 개선하는 것을 목표로 한다.`,
    partOfSpeech: overrides.partOfSpeech || 'verb'
  });

  await test('MCP search_vocabulary finds words, idioms, and custom words', async () => {
    const res = createMockRes();
    await mcpHandler(createMockReq({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${process.env.MCP_BEARER_TOKEN}` },
      body: {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'search_vocabulary', arguments: { query: 'cohesion' } }
      }
    }), res);
    assert.strictEqual(res.statusCode, 200);
    const rpc = JSON.parse(res.body);
    const payload = rpc.result.structuredContent;
    assert.ok(payload.total_matches >= 1);
    assert.strictEqual(payload.results[0].word, 'cohesion');
    assert.strictEqual(payload.results[0].source, 'custom_words');
  });

  await test('MCP add_vocabulary prevents overwriting duplicate words across word.csv & custom_words', async () => {
    const beforeCount = mockCloudWords.length;
    const res = createMockRes();
    await mcpHandler(createMockReq({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${process.env.MCP_BEARER_TOKEN}` },
      body: {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: {
          name: 'add_vocabulary',
          arguments: { word: '  DEVIATED  ', meaning: '다른 뜻으로 덮어쓰기 시도' }
        }
      }
    }), res);
    const rpc = JSON.parse(res.body);
    const payload = rpc.result.structuredContent;
    assert.strictEqual(payload.status, 'duplicate');
    assert.strictEqual(payload.existing_word.word, 'deviate');
    assert.strictEqual(mockCloudWords.length, beforeCount, 'Duplicate must NOT be written');
  });

  await test('MCP add_vocabulary_batch registers valid words, detects duplicates & intra-batch duplicates, and reports failures', async () => {
    const res = createMockRes();
    await mcpHandler(createMockReq({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${process.env.MCP_BEARER_TOKEN}` },
      body: {
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: {
          name: 'add_vocabulary_batch',
          arguments: {
            items: [
              {
                word: 'proliferative',
                part_of_speech: 'adjective',
                meaning: '증식하는 / 급증하는',
                example_sentence: 'Proliferative marine algae rapidly covered the coastal bay.',
                example_translation: '증식하는 해양 조류가 해안 만을 빠르게 덮었다.'
              },
              { word: '  COHESION ' },
              { word: 'Proliferative' }, // intra-batch duplicate!
              { word: '12345' } // invalid word -> failed!
            ]
          }
        }
      }
    }), res);

    assert.strictEqual(res.statusCode, 200);
    const rpc = JSON.parse(res.body);
    const payload = rpc.result.structuredContent;
    assert.strictEqual(payload.summary.total, 4);
    assert.strictEqual(payload.summary.created, 1);
    assert.strictEqual(payload.summary.duplicate, 2);
    assert.strictEqual(payload.summary.failed, 1);

    assert.strictEqual(payload.results[0].status, 'created');
    assert.strictEqual(payload.results[0].saved_word.meaning, '[형] 증식하는 / 급증하는');
    assert.strictEqual(payload.results[1].status, 'duplicate');
    assert.strictEqual(payload.results[2].status, 'duplicate');
    assert.strictEqual(payload.results[3].status, 'failed');
  });

  firestore.fetchSyncDocument = origFetchSync;
  firestore.appendCustomWordsSafely = origAppendSafely;
  translateHandler.enrichWordData = origEnrich;
  translateHandler.fetchJson = origFetchJson;

  console.log(`\nAll ${passed} test suites finished.`);
}

runTests();
