// OAuth 2.1 Authorization Server & Discovery Endpoints for ChatGPT Custom MCP Connector
// Supports RFC 9728 Protected Resource Metadata, RFC 8414 Authorization Server Metadata,
// RFC 7591 Dynamic Client Registration (DCR), CIMD, and PKCE (S256).
const https = require('https');
const auth = require('./_lib/auth');

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(JSON.stringify(payload));
}

function sendHtml(res, statusCode, html) {
  res.writeHead(statusCode, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY'
  });
  res.end(html);
}

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept');
}

function fetchCimdMetadata(clientIdUrl) {
  return new Promise((resolve) => {
    try {
      const u = new URL(clientIdUrl);
      if (u.protocol !== 'https:') {
        resolve(null);
        return;
      }
      const req = https.get(clientIdUrl, { timeout: 4000, headers: { Accept: 'application/json' } }, (res) => {
        let raw = '';
        res.on('data', c => { raw += c; });
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve(JSON.parse(raw));
              return;
            } catch (e) {}
          }
          resolve(null);
        });
      });
      req.on('timeout', () => { req.destroy(); resolve(null); });
      req.on('error', () => resolve(null));
    } catch (e) {
      resolve(null);
    }
  });
}

async function validateClientAndRedirect(clientId, redirectUri) {
  if (!clientId || !auth.isAllowedRedirectUri(redirectUri)) {
    return { valid: false, reason: 'Invalid client_id or redirect_uri' };
  }

  // Case 1: Stateless DCR-issued client_id (`vc.<signed_payload>`)
  if (clientId.startsWith('vc.')) {
    const claims = auth.verifyToken(clientId.slice(3), 'dcr_client');
    if (!claims) {
      return { valid: false, reason: 'Invalid or expired DCR client_id' };
    }
    const allowedUris = Array.isArray(claims.redirect_uris) ? claims.redirect_uris : [];
    if (allowedUris.length > 0 && !allowedUris.includes(redirectUri)) {
      return { valid: false, reason: 'redirect_uri mismatch for registered client' };
    }
    return { valid: true, clientName: claims.client_name || 'Registered MCP Client' };
  }

  // Case 2: Client ID Metadata Document (CIMD - https URL) used by ChatGPT
  if (clientId.startsWith('https://')) {
    const cimd = await fetchCimdMetadata(clientId);
    if (cimd && Array.isArray(cimd.redirect_uris)) {
      if (!cimd.redirect_uris.includes(redirectUri)) {
        return { valid: false, reason: 'redirect_uri is not listed in Client ID Metadata Document' };
      }
      return { valid: true, clientName: cimd.client_name || 'ChatGPT MCP Connector' };
    }
    // Allow known OpenAI/ChatGPT origins if CIMD fetch is unavailable/blocked
    try {
      const cu = new URL(clientId);
      if (cu.hostname.endsWith('openai.com') || cu.hostname.endsWith('chatgpt.com')) {
        return { valid: true, clientName: 'ChatGPT' };
      }
    } catch (e) {}
    return { valid: false, reason: 'Could not verify Client ID Metadata Document' };
  }

  return { valid: false, reason: 'Unrecognized client_id' };
}

function renderAuthorizePage({ origin, clientName, redirectUri, state, resource, scope, signedStateToken, errorMsg = '' }) {
  return `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>VocaCards MCP 인증</title>
  <style>
    * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif; }
    body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #0f172a; padding: 20px; color: #0f172a; }
    .card { width: 100%; max-width: 400px; background: #ffffff; border-radius: 22px; padding: 28px 24px; box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35); }
    .badge { display: inline-block; font-size: 12px; font-weight: 700; color: #0a84ff; background: rgba(10, 132, 255, 0.12); padding: 4px 10px; border-radius: 14px; margin-bottom: 10px; }
    h1 { margin: 0 0 8px; font-size: 20px; font-weight: 700; }
    p { margin: 0 0 18px; font-size: 14px; color: #475569; line-height: 1.5; }
    .meta { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 12px; font-size: 12px; color: #334155; margin-bottom: 18px; line-height: 1.5; }
    label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 6px; color: #334155; }
    input[type="password"] { width: 100%; padding: 12px 14px; border: 1px solid #cbd5e1; border-radius: 12px; font-size: 15px; outline: none; margin-bottom: 14px; }
    input[type="password"]:focus { border-color: #0a84ff; box-shadow: 0 0 0 3px rgba(10, 132, 255, 0.18); }
    .err { background: #fef2f2; color: #dc2626; border: 1px solid #fecaca; border-radius: 10px; padding: 10px 12px; font-size: 13px; margin-bottom: 14px; }
    button { width: 100%; padding: 13px; border: none; border-radius: 12px; background: #0a84ff; color: #ffffff; font-size: 15px; font-weight: 700; cursor: pointer; }
    button:hover { background: #0071e3; }
  </style>
</head>
<body>
  <div class="card">
    <span class="badge">VocaCards TOEFL Remote MCP</span>
    <h1>단어장 연동 승인</h1>
    <p><strong>${auth.escapeHtml(clientName || 'ChatGPT')}</strong>에서 VocaCards 단어장 검색 및 단어 등록 권한을 요청했습니다.</p>
    <div class="meta">
      <div><strong>연결 대상:</strong> ${auth.escapeHtml(origin)}</div>
      <div><strong>허용 권한:</strong> ${auth.escapeHtml(scope || 'mcp:tools')} (검색 / 등록)</div>
      <div><strong>리다이렉트:</strong> ${auth.escapeHtml(redirectUri)}</div>
    </div>
    ${errorMsg ? `<div class="err">${auth.escapeHtml(errorMsg)}</div>` : ''}
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="tx" value="${auth.escapeHtml(signedStateToken)}">
      <label for="password">관리자 비밀번호 (MCP_ADMIN_PASSWORD)</label>
      <input type="password" id="password" name="password" placeholder="비밀번호 입력" required autofocus>
      <button type="submit">승인하고 연결하기</button>
    </form>
  </div>
</body>
</html>`;
}

function getAction(req, urlObj) {
  const qAction = (req.query?.action || urlObj.searchParams.get('action') || '').trim();
  if (qAction) return qAction;
  const p = urlObj.pathname;
  if (p.startsWith('/.well-known/oauth-protected-resource')) return 'protected-resource';
  if (p === '/.well-known/oauth-authorization-server' || p === '/.well-known/openid-configuration') return 'authorization-server';
  if (p === '/oauth/register') return 'register';
  if (p === '/oauth/authorize') return 'authorize';
  if (p === '/oauth/token') return 'token';
  return '';
}

module.exports = async (req, res) => {
  setCorsHeaders(res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const origin = auth.getRequestOrigin(req);
  const urlObj = new URL(req.url, origin);
  const action = getAction(req, urlObj);

  try {
    // 1. RFC 9728 OAuth Protected Resource Metadata
    if (action === 'protected-resource' && req.method === 'GET') {
      return sendJson(res, 200, {
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        scopes_supported: auth.OAUTH_SCOPES,
        bearer_methods_supported: ['header'],
        resource_name: 'VocaCards TOEFL Vocabulary MCP'
      });
    }

    // 2. RFC 8414 OAuth Authorization Server Metadata
    if (action === 'authorization-server' && req.method === 'GET') {
      return sendJson(res, 200, {
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        registration_endpoint: `${origin}/oauth/register`,
        scopes_supported: auth.OAUTH_SCOPES,
        response_types_supported: ['code'],
        response_modes_supported: ['query'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
        code_challenge_methods_supported: ['S256'],
        client_id_metadata_document_supported: true
      });
    }

    // 3. RFC 7591 Dynamic Client Registration (DCR)
    if (action === 'register' && req.method === 'POST') {
      if (!auth.getTokenSecret()) {
        return sendJson(res, 503, {
          error: 'server_misconfigured',
          error_description: 'MCP_TOKEN_SECRET environment variable is not set'
        });
      }

      const body = await auth.readRequestBody(req);
      const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
      if (redirectUris.length === 0 || !redirectUris.every(auth.isAllowedRedirectUri)) {
        return sendJson(res, 400, {
          error: 'invalid_redirect_uri',
          error_description: 'redirect_uris must be non-empty valid HTTPS (or localhost HTTP) URLs'
        });
      }

      const clientName = String(body.client_name || 'ChatGPT MCP Client').slice(0, 120);
      const authMethod = String(body.token_endpoint_auth_method || 'none');
      const clientId = `vc.${auth.signToken({
        token_type: 'dcr_client',
        client_name: clientName,
        redirect_uris: redirectUris,
        token_endpoint_auth_method: authMethod
      }, 365 * 24 * 3600)}`;

      const responseObj = {
        client_id: clientId,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: clientName,
        redirect_uris: redirectUris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: authMethod
      };

      if (authMethod !== 'none') {
        responseObj.client_secret = auth.signToken({ token_type: 'dcr_secret', client_id: clientId }, 365 * 24 * 3600);
        responseObj.client_secret_expires_at = 0;
      }

      return sendJson(res, 201, responseObj);
    }

    // 4. OAuth 2.1 Authorization Endpoint (GET form + POST verify)
    if (action === 'authorize') {
      if (!auth.getTokenSecret() || !auth.getAdminPassword()) {
        return sendHtml(
          res,
          503,
          '<h2>MCP 인증 환경 변수(MCP_TOKEN_SECRET / MCP_ADMIN_PASSWORD)가 아직 설정되지 않았습니다.</h2>'
        );
      }

      if (req.method === 'GET') {
        const responseType = urlObj.searchParams.get('response_type') || '';
        const clientId = urlObj.searchParams.get('client_id') || '';
        const redirectUri = urlObj.searchParams.get('redirect_uri') || '';
        const state = urlObj.searchParams.get('state') || '';
        const codeChallenge = urlObj.searchParams.get('code_challenge') || '';
        const codeChallengeMethod = urlObj.searchParams.get('code_challenge_method') || 'S256';
        const scope = urlObj.searchParams.get('scope') || 'mcp:tools';
        const resource = auth.normalizeResourceUrl(origin, urlObj.searchParams.get('resource'));

        if (responseType !== 'code') {
          return sendJson(res, 400, { error: 'unsupported_response_type' });
        }

        const clientCheck = await validateClientAndRedirect(clientId, redirectUri);
        if (!clientCheck.valid) {
          return sendJson(res, 400, { error: 'invalid_request', error_description: clientCheck.reason });
        }

        const signedStateToken = auth.signToken({
          token_type: 'auth_tx',
          client_id: clientId,
          client_name: clientCheck.clientName,
          redirect_uri: redirectUri,
          state,
          code_challenge: codeChallenge,
          code_challenge_method: codeChallengeMethod,
          scope,
          resource
        }, 600);

        return sendHtml(
          res,
          200,
          renderAuthorizePage({
            origin,
            clientName: clientCheck.clientName,
            redirectUri,
            state,
            resource,
            scope,
            signedStateToken
          })
        );
      }

      if (req.method === 'POST') {
        const body = await auth.readRequestBody(req);
        const txClaims = auth.verifyToken(body.tx, 'auth_tx');
        if (!txClaims) {
          return sendHtml(res, 400, '<h2>인증 세션이 만료되었습니다. ChatGPT에서 연결을 다시 시작해주세요.</h2>');
        }

        if (!auth.safeTimingEqual(body.password || '', auth.getAdminPassword())) {
          return sendHtml(
            res,
            401,
            renderAuthorizePage({
              origin,
              clientName: txClaims.client_name,
              redirectUri: txClaims.redirect_uri,
              state: txClaims.state,
              resource: txClaims.resource,
              scope: txClaims.scope,
              signedStateToken: body.tx,
              errorMsg: '비밀번호가 올바르지 않습니다.'
            })
          );
        }

        const authCode = auth.signToken({
          token_type: 'auth_code',
          client_id: txClaims.client_id,
          redirect_uri: txClaims.redirect_uri,
          code_challenge: txClaims.code_challenge,
          code_challenge_method: txClaims.code_challenge_method,
          scope: txClaims.scope,
          resource: txClaims.resource
        }, 300);

        const redirectTarget = new URL(txClaims.redirect_uri);
        redirectTarget.searchParams.set('code', authCode);
        if (txClaims.state) {
          redirectTarget.searchParams.set('state', txClaims.state);
        }

        res.writeHead(302, {
          Location: redirectTarget.toString(),
          'Cache-Control': 'no-store'
        });
        res.end();
        return;
      }
    }

    // 5. OAuth 2.1 Token Endpoint
    if (action === 'token' && req.method === 'POST') {
      if (!auth.getTokenSecret()) {
        return sendJson(res, 503, { error: 'server_misconfigured' });
      }

      const body = await auth.readRequestBody(req);
      const grantType = body.grant_type || '';
      let clientId = body.client_id || '';

      // Support client_secret_basic header if sent
      const basicHeader = req.headers.authorization || '';
      if (!clientId && String(basicHeader).startsWith('Basic ')) {
        try {
          const decoded = Buffer.from(basicHeader.slice(6).trim(), 'base64').toString('utf8');
          const sep = decoded.indexOf(':');
          if (sep > 0) clientId = decodeURIComponent(decoded.slice(0, sep));
        } catch (e) {}
      }

      if (grantType === 'authorization_code') {
        const codeClaims = auth.verifyToken(body.code, 'auth_code');
        if (!codeClaims) {
          return sendJson(res, 400, { error: 'invalid_grant', error_description: 'Invalid or expired authorization code' });
        }
        if (clientId && codeClaims.client_id && clientId !== codeClaims.client_id) {
          return sendJson(res, 400, { error: 'invalid_grant', error_description: 'client_id mismatch' });
        }
        if (body.redirect_uri && body.redirect_uri !== codeClaims.redirect_uri) {
          return sendJson(res, 400, { error: 'invalid_grant', error_description: 'redirect_uri mismatch' });
        }
        if (!auth.verifyPkce(codeClaims.code_challenge, codeClaims.code_challenge_method, body.code_verifier)) {
          return sendJson(res, 400, { error: 'invalid_grant', error_description: 'PKCE code_verifier verification failed' });
        }

        const accessToken = auth.signToken({
          token_type: 'access',
          sub: 'vocacards-owner',
          client_id: codeClaims.client_id,
          scope: codeClaims.scope || 'mcp:tools',
          aud: codeClaims.resource || `${origin}/mcp`
        }, 86400);

        const refreshToken = auth.signToken({
          token_type: 'refresh',
          sub: 'vocacards-owner',
          client_id: codeClaims.client_id,
          scope: codeClaims.scope || 'mcp:tools',
          aud: codeClaims.resource || `${origin}/mcp`
        }, 30 * 86400);

        return sendJson(res, 200, {
          access_token: accessToken,
          token_type: 'Bearer',
          expires_in: 86400,
          refresh_token: refreshToken,
          scope: codeClaims.scope || 'mcp:tools'
        });
      }

      if (grantType === 'refresh_token') {
        const refreshClaims = auth.verifyToken(body.refresh_token, 'refresh');
        if (!refreshClaims) {
          return sendJson(res, 400, { error: 'invalid_grant', error_description: 'Invalid or expired refresh_token' });
        }
        if (clientId && refreshClaims.client_id && clientId !== refreshClaims.client_id) {
          return sendJson(res, 400, { error: 'invalid_grant', error_description: 'client_id mismatch' });
        }

        const accessToken = auth.signToken({
          token_type: 'access',
          sub: refreshClaims.sub || 'vocacards-owner',
          client_id: refreshClaims.client_id,
          scope: refreshClaims.scope || 'mcp:tools',
          aud: refreshClaims.aud || `${origin}/mcp`
        }, 86400);

        const nextRefreshToken = auth.signToken({
          token_type: 'refresh',
          sub: refreshClaims.sub || 'vocacards-owner',
          client_id: refreshClaims.client_id,
          scope: refreshClaims.scope || 'mcp:tools',
          aud: refreshClaims.aud || `${origin}/mcp`
        }, 30 * 86400);

        return sendJson(res, 200, {
          access_token: accessToken,
          token_type: 'Bearer',
          expires_in: 86400,
          refresh_token: nextRefreshToken,
          scope: refreshClaims.scope || 'mcp:tools'
        });
      }

      return sendJson(res, 400, { error: 'unsupported_grant_type' });
    }

    return sendJson(res, 404, { error: 'not_found' });
  } catch (err) {
    return sendJson(res, 500, { error: 'server_error', error_description: err.message });
  }
};
