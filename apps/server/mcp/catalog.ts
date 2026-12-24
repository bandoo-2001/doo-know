import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Operation } from './operations.js';
import type { Principal } from './contracts.js';
import type { McpToolProfile } from '../../../shared/feature-config.js';
import { budgets } from './budgets.js';
import { BridgeError, bridgeErrorSchema } from './errors.js';

// Keep common reads and the receipt paths for writes close together. This is
// presentation only: even cached calls must go through the live registry.
const core = [
  'get_mcp_context',
  'search',
  'fetch',
  'search_notes',
  'read_note',
  'get_note_info',
  'get_note_outline',
  'list_notes',
  'list_directories',
  'operation_status',
  'query_to_doos',
  'get_to_doo_context',
  'list_blog_posts',
  'get_blog_status',
  'list_note_collection',
  'get_note_backlinks',
  'create_note',
  'patch_note',
  'update_note',
  'create_to_doo_task',
  'update_to_doo_task',
  'set_to_doo_status',
];

export function catalogFor(operations: Operation[], principal: Principal, profile: McpToolProfile) {
  if (profile === 'full') return { tools: operations, prefix: 'tools-v1:', compact: false };
  const scopes = new Set(principal.scopes);
  const eligible = operations.filter(
    (op) =>
      (!op.scope || scopes.has(op.scope)) &&
      (op.additionalScopes ?? []).every((scope) => scopes.has(scope)),
  );
  const named = new Map(eligible.map((op) => [op.name, op]));
  const tools =
    profile === 'core'
      ? core.flatMap((name) => (named.has(name) ? [named.get(name)!] : []))
      : eligible;
  // Never interpret an offset from a different catalogue after a scope change.
  const fingerprint = createHash('sha256')
    .update(JSON.stringify(tools.map((t) => t.name)))
    .digest('hex')
    .slice(0, 24);
  return {
    tools,
    prefix: 'tools-v2:' + profile + ':' + fingerprint + ':',
    compact: profile === 'core',
  };
}

const error = bridgeErrorSchema.properties.error;
const errorEnvelope = {
  type: bridgeErrorSchema.type,
  additionalProperties: bridgeErrorSchema.additionalProperties,
  required: bridgeErrorSchema.required,
  properties: {
    error: {
      type: error.type,
      required: error.required,
      properties: {
        code: error.properties.code,
        message: error.properties.message,
        retryable: error.properties.retryable,
      },
      additionalProperties: true,
    },
  },
};

function outputSchema(op: Operation) {
  const { $schema, ...success } = z.toJSONSchema(op.output, { target: 'draft-07', io: 'output' });
  return { $schema, type: 'object' as const, anyOf: [success, errorEnvelope] };
}
function describe(op: Operation, compact: boolean) {
  const tool = {
    name: op.name,
    description: op.description,
    inputSchema: z.toJSONSchema(op.input, { target: 'draft-07', io: 'input' }) as {
      type: 'object';
    },
    // MCP outputSchema is optional. The registry still validates every result.
    ...(compact ? {} : { outputSchema: outputSchema(op) }),
    annotations: {
      readOnlyHint: op.readOnly,
      destructiveHint: !!op.destructive,
      idempotentHint: op.name !== 'cancel_operation',
      openWorldHint: false,
    },
  };
  return { tool, bytes: Buffer.byteLength(JSON.stringify(tool)) };
}

// Only static, public tool contracts are reusable. No principals, cursors,
// task results, or authorization decisions are stored here.
const fullDescriptors = new WeakMap<Operation, ReturnType<typeof describe>>();
const compactDescriptors = new WeakMap<Operation, ReturnType<typeof describe>>();
const maxId = '\0'.repeat(128);
const frameBytes = (nextCursor?: string) =>
  Buffer.byteLength(
    JSON.stringify({
      jsonrpc: '2.0',
      id: maxId,
      result: { tools: [], nextCursor },
    }),
  );

export function toolPage(catalog: ReturnType<typeof catalogFor>, cursor?: string) {
  const { tools: available, prefix } = catalog;
  const descriptors = catalog.compact ? compactDescriptors : fullDescriptors;
  if (
    cursor &&
    (!cursor.startsWith(prefix) || !/^(?:0|[1-9]\d{0,5})$/.test(cursor.slice(prefix.length)))
  )
    throw new BridgeError('INVALID_INPUT');
  const start = cursor ? Number(cursor.slice(prefix.length)) : 0;
  if (start > available.length) throw new BridgeError('INVALID_INPUT');
  const tools: ReturnType<typeof describe>['tool'][] = [];
  const end =
    start === 0 && prefix === 'tools-v1:' ? Math.min(18, available.length) : available.length;
  let bytes = 0;
  for (let i = start; i < end; i++) {
    const operation = available[i];
    let entry = descriptors.get(operation);
    if (!entry) {
      entry = describe(operation, catalog.compact);
      descriptors.set(operation, entry);
    }
    const next = i + 1 < available.length ? prefix + (i + 1) : undefined;
    const candidate = bytes + entry.bytes + (tools.length ? 1 : 0);
    if (candidate + frameBytes(next) > budgets.response) {
      if (!tools.length) throw new BridgeError('RESPONSE_TOO_LARGE', 413);
      break;
    }
    tools.push(entry.tool);
    bytes = candidate;
  }
  const next = start + tools.length;
  return { tools, ...(next < available.length ? { nextCursor: prefix + next } : {}) };
}
