// VocaCards Remote MCP Server (Streamable HTTP Transport, MCP 2025-03-26 / 2025-06-18)
const crypto = require('crypto');
const auth = require('./_lib/auth');
const vocab = require('./_lib/vocab');

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const TOOLS = [
  {
    name: 'search_vocabulary',
    description:
      'Search TOEFL English words, multi-word idioms, or Korean meanings stored in VocaCards (both base word.csv and Firestore custom_words). Useful before adding words to inspect existing meanings and avoid duplicates.',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'English word, idiom, inflected form, or Korean meaning keyword to search.'
        },
        limit: {
          type: 'integer',
          description: 'Maximum number of matching entries to return (1-50, default 20).',
          minimum: 1,
          maximum: 50,
          default: 20
        }
      },
      required: ['query'],
      additionalProperties: false
    }
  },
  {
    name: 'add_vocabulary',
    description:
      'Add a single English word or idiom to VocaCards Firestore custom_words. Checks duplicates across word.csv and custom_words using base/lemma, case, and whitespace normalization. Never modifies or overwrites existing duplicate entries. Automatically fills missing Korean meaning, part of speech, TOEFL example sentence, and Korean translation.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true
    },
    inputSchema: {
      type: 'object',
      properties: {
        word: {
          type: 'string',
          description: 'English word or idiom (use base dictionary form when appropriate, e.g. "deviate", "in accordance with").'
        },
        part_of_speech: {
          type: 'string',
          description: 'Optional part of speech: "noun", "verb", "adjective", "adverb", or "phrase".'
        },
        meaning: {
          type: 'string',
          description: 'Optional Korean meaning (if omitted, automatically generated with POS accuracy). Format "[품사] 뜻" is applied automatically.'
        },
        example_sentence: {
          type: 'string',
          description: 'Optional academic TOEFL English example sentence (automatically generated if omitted).'
        },
        example_translation: {
          type: 'string',
          description: 'Optional Korean translation of the example sentence (automatically translated if omitted).'
        }
      },
      required: ['word'],
      additionalProperties: false
    }
  },
  {
    name: 'add_vocabulary_batch',
    description:
      'Batch-register multiple TOEFL English words or idioms (up to 30) into VocaCards Firestore custom_words in one call. Performs lemma/case/whitespace duplicate checking against both existing vocabulary and other items in the batch, never modifies duplicates, and returns per-word status (created/duplicate/failed) with saved details.',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true
    },
    inputSchema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          description: 'List of words or word objects to register.',
          minItems: 1,
          maxItems: 30,
          items: {
            type: 'object',
            properties: {
              word: { type: 'string', description: 'English word or idiom.' },
              part_of_speech: { type: 'string', description: 'Optional POS (noun/verb/adjective/adverb/phrase).' },
              meaning: { type: 'string', description: 'Optional Korean meaning.' },
              example_sentence: { type: 'string', description: 'Optional TOEFL English example sentence.' },
              example_translation: { type: 'string', description: 'Optional Korean translation of the example sentence.' }
            },
            required: ['word'],
            additionalProperties: false
          }
        }
      },
      required: ['items'],
      additionalProperties: false
    }
  }
];

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID'
  );
  res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id, WWW-Authenticate');
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(JSON.stringify(payload));
}

function jsonRpcSuccess(id, result) {
  return {
    jsonrpc: '2.0',
    id,
    result
  };
}

function jsonRpcError(id, code, message, data = undefined) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return {
    jsonrpc: '2.0',
    id: id !== undefined ? id : null,
    error: err
  };
}

async function handleToolCall(name, args = {}) {
  if (name === 'search_vocabulary') {
    const data = await vocab.searchVocabulary(args.query, args.limit);
    return {
      content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      structuredContent: data
    };
  }

  if (name === 'add_vocabulary') {
    if (!args.word || typeof args.word !== 'string') {
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ status: 'failed', reason: 'word parameter is required' }) }]
      };
    }
    const result = await vocab.addVocabularyWord(args);
    return {
      isError: result.status === 'failed',
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result
    };
  }

  if (name === 'add_vocabulary_batch') {
    if (!Array.isArray(args.items) || args.items.length === 0) {
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ status: 'failed', reason: 'items must be a non-empty array' }) }]
      };
    }
    const result = await vocab.addVocabularyBatch(args.items);
    return {
      isError: false,
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result
    };
  }

  throw { code: -32601, message: `Unknown tool: ${name}` };
}

async function processRpcMessage(msg) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return jsonRpcError(msg?.id ?? null, -32600, 'Invalid JSON-RPC 2.0 request');
  }

  const isNotification = msg.id === undefined || msg.id === null;
  const method = msg.method;
  const params = msg.params || {};

  // Notifications require no JSON-RPC response
  if (isNotification) {
    return null;
  }

  if (method === 'initialize') {
    const requestedVersion = params.protocolVersion;
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
      ? requestedVersion
      : '2025-03-26';

    return jsonRpcSuccess(msg.id, {
      protocolVersion,
      capabilities: {
        tools: {
          listChanged: false
        }
      },
      serverInfo: {
        name: 'vocacards-toefl-mcp',
        version: '1.0.0'
      },
      instructions:
        'Use search_vocabulary to check existing TOEFL words/idioms and add_vocabulary or add_vocabulary_batch to register new words into VocaCards. Duplicates (matching base lemma, case, or whitespace) are never overwritten.'
    });
  }

  if (method === 'ping') {
    return jsonRpcSuccess(msg.id, {});
  }

  if (method === 'tools/list') {
    return jsonRpcSuccess(msg.id, { tools: TOOLS });
  }

  if (method === 'tools/call') {
    const toolName = params.name;
    const toolArgs = params.arguments || {};
    if (!toolName) {
      return jsonRpcError(msg.id, -32602, 'Missing tool name');
    }
    try {
      const toolResult = await handleToolCall(toolName, toolArgs);
      return jsonRpcSuccess(msg.id, toolResult);
    } catch (err) {
      if (err && typeof err.code === 'number') {
        return jsonRpcError(msg.id, err.code, err.message);
      }
      return jsonRpcSuccess(msg.id, {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ error: err?.message || 'Tool execution error' }) }]
      });
    }
  }

  return jsonRpcError(msg.id, -32601, `Method not found: ${method}`);
}

module.exports = async (req, res) => {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const origin = auth.getRequestOrigin(req);
  const authResult = auth.authenticateMcpRequest(req);

  if (!authResult.authenticated) {
    if (authResult.misconfigured) {
      return sendJson(res, 503, {
        error: 'server_misconfigured',
        message: authResult.error
      });
    }
    const resourceMetaUrl = `${origin}/.well-known/oauth-protected-resource`;
    return sendJson(
      res,
      401,
      {
        error: 'unauthorized',
        message: authResult.error || 'Authentication required'
      },
      {
        'WWW-Authenticate': `Bearer resource_metadata="${resourceMetaUrl}", scope="mcp:tools"`
      }
    );
  }

  // Streamable HTTP spec: GET /mcp returns 405 if server doesn't offer standalone SSE stream
  if (req.method === 'GET') {
    res.writeHead(405, { Allow: 'POST, DELETE, OPTIONS' });
    res.end('Method Not Allowed');
    return;
  }

  if (req.method === 'DELETE') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method !== 'POST') {
    res.writeHead(405, { Allow: 'POST, GET, DELETE, OPTIONS' });
    res.end('Method Not Allowed');
    return;
  }

  let body;
  try {
    body = await auth.readRequestBody(req);
  } catch (err) {
    return sendJson(res, 400, jsonRpcError(null, -32700, 'Parse error: invalid JSON payload'));
  }

  const incomingSessionId = req.headers['mcp-session-id'] || req.headers['Mcp-Session-Id'];
  const sessionId = incomingSessionId || crypto.randomUUID();
  const extraHeaders = { 'Mcp-Session-Id': sessionId };

  if (Array.isArray(body)) {
    if (body.length === 0) {
      return sendJson(res, 400, jsonRpcError(null, -32600, 'Empty JSON-RPC batch'), extraHeaders);
    }
    const responses = [];
    for (const item of body) {
      const r = await processRpcMessage(item);
      if (r !== null) responses.push(r);
    }
    if (responses.length === 0) {
      res.writeHead(202, extraHeaders);
      res.end();
      return;
    }
    return sendJson(res, 200, responses, extraHeaders);
  }

  const responsePayload = await processRpcMessage(body);
  if (responsePayload === null) {
    res.writeHead(202, extraHeaders);
    res.end();
    return;
  }

  return sendJson(res, 200, responsePayload, extraHeaders);
};
