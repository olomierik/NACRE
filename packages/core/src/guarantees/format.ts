/**
 * The declared response format: a small JSON Schema subset (type, required, properties,
 * items, enum) that both the seller SDK and monitors check to set `schemaOk`. Enough to
 * catch an API returning the wrong shape, an HTML error page or an empty body.
 */
import { z } from 'zod';

export interface ResponseSchema {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null' | undefined;
  required?: string[] | undefined;
  properties?: Record<string, ResponseSchema> | undefined;
  items?: ResponseSchema | undefined;
  enum?: unknown[] | undefined;
}

export const responseSchemaSchema: z.ZodType<ResponseSchema> = z.lazy(() =>
  z
    .object({
      type: z
        .enum(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])
        .optional(),
      required: z.array(z.string().max(100)).max(100).optional(),
      properties: z.record(z.string().max(100), responseSchemaSchema).optional(),
      items: responseSchemaSchema.optional(),
      enum: z.array(z.unknown()).max(100).optional(),
    })
    .strict(),
);

function typeOk(t: ResponseSchema['type'], v: unknown): boolean {
  switch (t) {
    case undefined:
      return true;
    case 'object':
      return typeof v === 'object' && v !== null && !Array.isArray(v);
    case 'array':
      return Array.isArray(v);
    case 'integer':
      return typeof v === 'number' && Number.isInteger(v);
    case 'null':
      return v === null;
    default:
      return typeof v === t;
  }
}

export function matchesSchema(schema: ResponseSchema, value: unknown, depth = 0): boolean {
  if (depth > 20) return false;
  if (!typeOk(schema.type, value)) return false;
  if (schema.enum && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value)))
    return false;
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    for (const k of schema.required ?? []) if (!(k in obj)) return false;
    for (const [k, s] of Object.entries(schema.properties ?? {})) {
      if (k in obj && !matchesSchema(s, obj[k], depth + 1)) return false;
    }
  }
  if (Array.isArray(value) && schema.items) {
    const items = schema.items;
    return value.every((v) => matchesSchema(items, v, depth + 1));
  }
  return true;
}

/** schemaOk for a response body: no schema means any JSON (or non-empty text) passes. */
export function checkResponseFormat(
  schema: ResponseSchema | null | undefined,
  body: string,
  contentType: string | null,
): boolean {
  if (!schema) return body.length > 0 || contentType === null;
  try {
    return matchesSchema(schema, JSON.parse(body));
  } catch {
    return false;
  }
}
