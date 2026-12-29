#!/usr/bin/env node
/**
 * Generates docs/api/openapi.json from the controller/DTO sources.
 * Deterministic, no DB/network access. Run from apps/api:
 *   node scripts/generate-openapi.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(apiRoot, '..', '..');
const outFile = path.join(repoRoot, 'docs', 'api', 'openapi.json');

function walk(dir) {
  const result = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...walk(full));
    else result.push(full);
  }
  return result;
}

function parseInValues(decoratorText) {
  const m = decoratorText.match(/@IsIn\(\s*\[([\s\S]*?)\]\s*\)/);
  if (!m) return undefined;
  return [...m[1].matchAll(/'([^']*)'|"([^"]*)"/g)].map((x) => x[1] ?? x[2]);
}

function parseNumberArg(decoratorText, name) {
  const m = decoratorText.match(new RegExp(`@${name}\\(\\s*(-?\\d+)`));
  return m ? Number(m[1]) : undefined;
}

function parseLength(decoratorText) {
  const m = decoratorText.match(/@Length\(\s*(-?\d+)\s*,\s*(-?\d+)\s*\)/);
  return m ? { minLength: Number(m[1]), maxLength: Number(m[2]) } : undefined;
}

function parsePropertySchema(propName, rawType, decorators) {
  const isNullable = /\|\s*null\b/.test(rawType);
  const baseType = rawType.replace(/\|\s*null\b/g, '').replace(/\|\s*undefined\b/g, '').trim();
  const isOptional = decorators.includes('@IsOptional()') || /\?$/.test(''); // caller passes required separately
  void isOptional;
  const schema = {};

  if (/\[\]\s*$/.test(baseType)) {
    schema.type = 'array';
    const inner = baseType.replace(/\[\]\s*$/, '').trim();
    if (inner === 'string') {
      schema.items = { type: 'string' };
      if (decorators.includes('@IsUUID')) schema.items.format = 'uuid';
    } else {
      schema.items = { $ref: `#/components/schemas/${inner}` };
    }
  } else if (baseType === 'string') {
    schema.type = 'string';
    if (decorators.includes('@IsUUID')) schema.format = 'uuid';
    const isIn = parseInValues(decorators);
    if (isIn) schema.enum = isIn;
    const maxLength = parseNumberArg(decorators, 'MaxLength');
    if (maxLength !== undefined) schema.maxLength = maxLength;
    const minLength = parseNumberArg(decorators, 'MinLength');
    if (minLength !== undefined) schema.minLength = minLength;
    const length = parseLength(decorators);
    if (length) Object.assign(schema, length);
    const pattern = decorators.match(/@Matches\(\s*\/(.+?)\/\s*\)/s);
    if (pattern) schema.pattern = pattern[1];
  } else if (baseType === 'number') {
    const isInt = decorators.includes('@IsInt()') || decorators.includes('@Type(() => Number)');
    schema.type = isInt ? 'integer' : 'number';
    const min = parseNumberArg(decorators, 'Min');
    if (min !== undefined) schema.minimum = min;
    const max = parseNumberArg(decorators, 'Max');
    if (max !== undefined) schema.maximum = max;
  } else if (baseType === 'boolean') {
    schema.type = 'boolean';
  } else if (/^[A-Z]\w*$/.test(baseType)) {
    schema.$ref = `#/components/schemas/${baseType}`;
  } else if (/^('[^']*'|"[^"]*")(\s*\|\s*('[^']*'|"[^"]*"))+$/.test(baseType)) {
    schema.type = 'string';
    schema.enum = [...baseType.matchAll(/'([^']*)'|"([^"]*)"/g)].map((x) => x[1] ?? x[2]);
  } else {
    schema.type = 'object';
  }

  if (isNullable && !schema.$ref) schema.nullable = true;
  if (propName === 'note') schema.maxLength = schema.maxLength ?? 2000;
  return schema;
}

function parseDtoClasses(file) {
  const src = fs.readFileSync(file, 'utf8');
  const classes = {};
  const classRe = /export class (\w+)[^{]*\{([\s\S]*?)\n\}/g;
  for (const cls of src.matchAll(classRe)) {
    const name = cls[1];
    const body = cls[2];
    const props = {};
    const required = [];
    const lines = body.split(/\r?\n/);
    let decorators = '';
    let parenDepth = 0;

    const flush = (propLine) => {
      const m = propLine.match(/^\s*([A-Za-z_]\w*)([!?]?):\s*(.+?);?\s*$/);
      if (!m) return;
      const [, propName, marker, rawType] = m;
      const isRequired = marker === '!' || (!marker.includes('?') && !decorators.includes('@IsOptional()'));
      props[propName] = parsePropertySchema(propName, rawType.trim(), decorators);
      if (isRequired) required.push(propName);
      decorators = '';
      parenDepth = 0;
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('//') || line.startsWith('/*') || line.startsWith('*')) continue;
      if ((decorators && parenDepth > 0) || line.startsWith('@')) {
        decorators += `${line}\n`;
        for (const ch of line) {
          if (ch === '(') parenDepth += 1;
          else if (ch === ')') parenDepth -= 1;
        }
        if (parenDepth < 0) parenDepth = 0;
        // Single-line style: decorators and property declaration on the same line.
        const inlineProp = line.match(/\)\s+([A-Za-z_]\w*[!?]:\s*.+?)\s*$/);
        if (parenDepth === 0 && inlineProp) {
          flush(inlineProp[1]);
        }
        continue;
      }
      flush(line);
    }

    classes[name] = {
      type: 'object',
      properties: props,
      ...(required.length ? { required } : {}),
      additionalProperties: false,
    };
  }
  return classes;
}

function parseControllerRoutes(file) {
  const src = fs.readFileSync(file, 'utf8');
  const controllerMatch = src.match(/@Controller\(\s*(?:'([^']*)')?\s*\)/);
  if (!controllerMatch) return [];
  const prefix = controllerMatch[1] ?? '';
  const tag = path.basename(file).replace(/\.controller\.ts$/, '');
  const classDecoratorSection = src.slice(0, src.indexOf('export class'));
  const classRequiresAuth = /@UseGuards\([^)]*AuthGuard/.test(classDecoratorSection);

  const routeRe = /@(Get|Post|Put|Patch|Delete)\(([^)]*)\)/g;
  const matches = [...src.matchAll(routeRe)];
  const routes = [];
  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    const method = match[1].toUpperCase();
    const routePath = match[2].trim().replace(/^['"]|['"]$/g, '');
    const start = match.index;
    const end = i + 1 < matches.length ? matches[i + 1].index : src.length;
    const segment = src.slice(start, end);

    const permissions = [];
    for (const pm of segment.matchAll(/@Permissions\(([^)]*)\)/g)) {
      for (const qm of pm[1].matchAll(/'([^']*)'|"([^"]*)"/g)) permissions.push(qm[1] ?? qm[2]);
    }
    const bodyMatch = segment.match(/@Body\(\)\s+\w+\??:\s*([A-Za-z_]\w*)/);
    const queryDtoMatch = segment.match(/@Query\(\)\s+\w+\??:\s*([A-Za-z_]\w*)/);
    const querySingleMatch = segment.match(/@Query\(\s*'([^']+)'\s*\)/);
    const paramMatches = [...segment.matchAll(/@Param\(\s*'([^']+)'\s*\)/g)].map((m) => m[1]);
    const idempotencyRequired = segment.includes('@IdempotencyKey()');
    const httpCodeMatch = segment.match(/@HttpCode\((\d+)\)/);
    const requiresAuth = classRequiresAuth || /@UseGuards\([^)]*AuthGuard/.test(segment);

    routes.push({
      file,
      method,
      prefix,
      tag,
      path: routePath,
      permissions,
      bodyType: bodyMatch?.[1],
      queryDto: queryDtoMatch?.[1],
      querySingle: querySingleMatch?.[1],
      pathParams: paramMatches,
      idempotencyRequired,
      httpCode: httpCodeMatch ? Number(httpCodeMatch[1]) : undefined,
      requiresAuth,
    });
  }
  return routes;
}

const files = walk(path.join(apiRoot, 'src'));
const dtoFiles = files.filter((f) => /\.dto\.ts$/.test(f) || /list-supply-chain\.query\.ts$/.test(f));
const controllerFiles = files.filter((f) => /\.controller\.ts$/.test(f));

const schemas = {};
for (const f of dtoFiles) Object.assign(schemas, parseDtoClasses(f));
// LoginDto is inline in the auth controller and is not class-validator validated.
schemas.LoginDto = {
  type: 'object',
  properties: {
    organizationSlug: { type: 'string' },
    email: { type: 'string' },
    password: { type: 'string' },
  },
  required: ['organizationSlug', 'email', 'password'],
  additionalProperties: true,
};

schemas.ErrorEnvelope = {
  type: 'object',
  properties: {
    error: {
      type: 'object',
      properties: {
        code: { type: 'string' },
        message: { type: 'string' },
        requestId: { type: 'string', format: 'uuid' },
        details: { type: 'object', nullable: true },
      },
      required: ['code', 'message', 'requestId'],
    },
  },
  required: ['error'],
};
schemas.PaginatedEnvelope = {
  type: 'object',
  properties: {
    items: { type: 'array', items: { type: 'object' } },
    nextCursor: { type: 'string', format: 'uuid', nullable: true },
  },
  required: ['items', 'nextCursor'],
};

const paginatedPaths = new Set([
  'inventory/balances', 'inventory/movements', 'inventory/reservations',
  'manufacturing/boms', 'manufacturing/orders',
  'suppliers', 'purchase-orders', 'goods-receipts', 'customers', 'sales-orders',
  'sales-shipments', 'customer-returns', 'supplier-returns', 'quality-inspections',
  'transportation/vehicles', 'transportation/drivers', 'transportation/shipments',
  'supplier-invoices',
]);

const paths = {};
const allRoutes = controllerFiles.flatMap(parseControllerRoutes);
allRoutes.sort((a, b) => {
  const pa = `/api/v1/${[a.prefix, a.path].filter(Boolean).join('/')}`;
  const pb = `/api/v1/${[b.prefix, b.path].filter(Boolean).join('/')}`;
  return pa.localeCompare(pb) || a.method.localeCompare(b.method);
});

for (const r of allRoutes) {
  const fullPath = `/api/v1/${[r.prefix, r.path].filter(Boolean).join('/')}`;
  const op = {
    operationId: `${r.method.toLowerCase()}_${r.tag.replace(/[^A-Za-z0-9]+/g, '_')}_${r.path.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'root'}`,
    tags: [r.tag],
    ...(r.permissions.length ? { 'x-required-permissions': r.permissions } : {}),
    ...(r.idempotencyRequired ? { 'x-idempotency-required': true } : {}),
    parameters: [],
    responses: {},
  };

  for (const p of new Set([...r.pathParams, ...[...r.path.matchAll(/:(\w+)/g)].map((m) => m[1])])) {
    op.parameters.push({ name: p, in: 'path', required: true, schema: { type: 'string' } });
  }
  if (r.idempotencyRequired) {
    op.parameters.push({
      name: 'Idempotency-Key', in: 'header', required: true,
      schema: { type: 'string', maxLength: 128, pattern: '^[A-Za-z0-9:_\\-.]+$' },
      description: 'Required idempotency key for domain command endpoints.',
    });
  }
  if (r.queryDto && schemas[r.queryDto]) {
    const qs = schemas[r.queryDto];
    for (const [name, propSchema] of Object.entries(qs.properties ?? {})) {
      op.parameters.push({
        name, in: 'query',
        required: (qs.required ?? []).includes(name),
        schema: propSchema,
      });
    }
  }
  if (r.querySingle) {
    op.parameters.push({ name: r.querySingle, in: 'query', required: false, schema: { type: 'string' } });
  }
  if (!op.parameters.length) delete op.parameters;

  if (r.bodyType) {
    const schemaName = schemas[r.bodyType] ? r.bodyType : 'object';
    op.requestBody = {
      required: true,
      content: {
        'application/json': {
          schema: schemas[r.bodyType]
            ? { $ref: `#/components/schemas/${r.bodyType}` }
            : { type: 'object' },
        },
      },
    };
    void schemaName;
  }

  const successStatus = String(r.httpCode ?? (r.method === 'POST' ? 201 : 200));
  if (r.httpCode === 204) {
    op.responses[successStatus] = { description: 'No Content' };
  } else {
    const rel = `${r.prefix ? r.prefix + '/' : ''}${r.path}`;
    let schema;
    if (r.method === 'GET' && paginatedPaths.has(rel)) {
      schema = { $ref: '#/components/schemas/PaginatedEnvelope' };
    } else if (r.method === 'GET' && ['units', 'categories', 'products', 'warehouses', 'locations'].includes(rel)) {
      schema = { type: 'array', items: { type: 'object' } };
    } else {
      schema = { type: 'object' };
    }
    op.responses[successStatus] = {
      description: r.method === 'POST' ? 'Created' : 'OK',
      content: { 'application/json': { schema } },
    };
  }
  const errorStatuses = r.requiresAuth ? ['400', '401', '403', '404', '409'] : ['400', '429'];
  for (const status of errorStatuses) {
    op.responses[status] = {
      description: 'Error',
      content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } } },
    };
  }
  if (r.requiresAuth) op.security = [{ bearerAuth: [] }];
  else op.security = [];

  const pathItem = paths[fullPath] ?? {};
  pathItem[r.method.toLowerCase()] = op;
  paths[fullPath] = pathItem;
}

const orderedPaths = Object.fromEntries(Object.entries(paths).sort(([a], [b]) => a.localeCompare(b)));
const orderedSchemas = Object.fromEntries(Object.entries(schemas).sort(([a], [b]) => a.localeCompare(b)));

const doc = {
  openapi: '3.0.3',
  info: {
    title: 'StockFlow 360 API',
    version: '1.0.0',
    description: 'Generated from NestJS controllers and class-validator DTOs. See docs/api/openapi-contract.md for behavioral notes.',
  },
  servers: [{ url: '/', description: 'Same origin (global prefix /api/v1)' }],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    },
    schemas: orderedSchemas,
  },
  paths: orderedPaths,
};

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
console.log(`OpenAPI written: ${outFile} (${allRoutes.length} operations, ${Object.keys(schemas).length - 2} DTO schemas)`);
