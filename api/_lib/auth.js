// Stateless OAuth 2.1 + PKCE + Bearer Authentication Helpers for VocaCards Remote MCP
const crypto = require('crypto');

const OAUTH_SCOPES = ['mcp:tools'];

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(str) {
  let b64 = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  return Buffer.from(b64, 'base64');
}

function safeTimingEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getTokenSecret() {
  return process.env.MCP_TOKEN_SECRET || '';
}

function getAdminPassword() {
  return process.env.MCP_ADMIN_PASSWORD || '';
}

function getStaticBearerToken() {
  return process.env.MCP_BEARER_TOKEN || '';
}

function isAuthConfigured() {
  return Boolean(getTokenSecret() || getStaticBearerToken());
}

/**
 * Derive request origin safely behind Vercel / reverse proxies.
 */
function getRequestOrigin(req) {
  const protoHeader = req.headers['x-forwarded-proto'] || req.headers['x-forwarded-protocol'];
  const proto = protoHeader ? String(protoHeader).split(',')[0].trim() : 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost:8099';
  const cleanHost = String(host).split(',')[0].trim();
  const effectiveProto = cleanHost.startsWith('localhost') || cleanHost.startsWith('127.0.0.1') ? 'http' : proto;
  return `${effectiveProto}://${cleanHost}`;
}

/**
 * Sign a JSON payload as a compact HMAC-SHA256 token.
 */
function signToken(payload, ttlSeconds = 3600) {
  const secret = getTokenSecret();
  if (!secret) {
    throw new Error('MCP_TOKEN_SECRET is not configured');
  }
  const now = Math.floor(Date.now() / 1000);
  const fullPayload = {
    ...payload,
    iat: now,
    exp: now + ttlSeconds
  };
  const headerB64 = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payloadB64 = base64UrlEncode(JSON.stringify(fullPayload));
  const signingInput = `${headerB64}.${payloadB64}`;
  const sig = crypto.createHmac('sha256', secret).update(signingInput).digest();
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

/**
 * Verify and decode an HMAC-SHA256 signed token.
 */
function verifyToken(token, expectedType = null) {
  const secret = getTokenSecret();
  if (!secret || !token || typeof token !== 'string') return null;

  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, sigB64] = parts;
  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSig = base64UrlEncode(crypto.createHmac('sha256', secret).update(signingInput).digest());
  if (!safeTimingEqual(sigB64, expectedSig)) {
    return null;
  }

  try {
    const payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8'));
    const now = Math.floor(Date.now() / 1000);
    if (!payload || typeof payload.exp !== 'number' || payload.exp < now) {
      return null;
    }
    if (expectedType && payload.token_type !== expectedType) {
      return null;
    }
    return payload;
  } catch (e) {
    return null;
  }
}

/**
 * Verify PKCE S256 or plain code challenge against code_verifier.
 */
function verifyPkce(codeChallenge, codeChallengeMethod, codeVerifier) {
  if (!codeChallenge) return true;
  if (!codeVerifier) return false;
  const method = (codeChallengeMethod || 'S256').toUpperCase();
  if (method === 'S256') {
    const digest = base64UrlEncode(crypto.createHash('sha256').update(String(codeVerifier)).digest());
    return safeTimingEqual(digest, codeChallenge);
  }
  if (method === 'PLAIN') {
    return safeTimingEqual(codeVerifier, codeChallenge);
  }
  return false;
}

/**
 * Authenticate an incoming MCP request via Authorization: Bearer <token>.
 */
function authenticateMcpRequest(req) {
  if (!isAuthConfigured()) {
    return {
      authenticated: false,
      misconfigured: true,
      error: 'Server authentication environment variables are not configured'
    };
  }

  const authHeader = req.headers.authorization || req.headers.Authorization || '';
  const match = String(authHeader).match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return { authenticated: false, error: 'Missing Bearer token' };
  }

  const token = match[1].trim();
  if (!token) {
    return { authenticated: false, error: 'Empty Bearer token' };
  }

  const staticToken = getStaticBearerToken();
  if (staticToken && safeTimingEqual(token, staticToken)) {
    return {
      authenticated: true,
      subject: 'static-bearer-owner',
      scope: 'mcp:tools'
    };
  }

  const claims = verifyToken(token, 'access');
  if (!claims) {
    return { authenticated: false, error: 'Invalid or expired access token' };
  }

  return {
    authenticated: true,
    subject: claims.sub || 'vocacards-owner',
    clientId: claims.client_id || '',
    scope: claims.scope || 'mcp:tools'
  };
}

function isAllowedRedirectUri(uriStr) {
  if (!uriStr) return false;
  try {
    const u = new URL(uriStr);
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) return true;
    return false;
  } catch (e) {
    return false;
  }
}

function normalizeResourceUrl(origin, resourceParam) {
  const defaultResource = `${origin}/mcp`;
  if (!resourceParam) return defaultResource;
  try {
    const u = new URL(resourceParam);
    const o = new URL(origin);
    if (u.origin === o.origin) return u.toString();
  } catch (e) {}
  return defaultResource;
}

/**
 * Parse raw HTTP request body cleanly for JSON and application/x-www-form-urlencoded.
 */
async function readRequestBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
      return req.body;
    }
    const rawStr = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
    return parseRawBody(rawStr, req.headers['content-type']);
  }

  const raw = await new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => {
      data += chunk.toString('utf8');
      if (data.length > 2 * 1024 * 1024) {
        reject(new Error('Request body too large'));
      }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });

  return parseRawBody(raw, req.headers['content-type']);
}

function parseRawBody(raw, contentType = '') {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return {};
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(trimmed).entries());
  }
  if (ct.includes('application/json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return JSON.parse(trimmed);
  }
  return Object.fromEntries(new URLSearchParams(trimmed).entries());
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

module.exports = {
  OAUTH_SCOPES,
  base64UrlEncode,
  base64UrlDecode,
  safeTimingEqual,
  getTokenSecret,
  getAdminPassword,
  getStaticBearerToken,
  isAuthConfigured,
  getRequestOrigin,
  signToken,
  verifyToken,
  verifyPkce,
  authenticateMcpRequest,
  isAllowedRedirectUri,
  normalizeResourceUrl,
  readRequestBody,
  escapeHtml
};
