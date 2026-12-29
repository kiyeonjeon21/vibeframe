/**
 * @module zod-to-json-schema
 * @description Vendored Zod → JSON Schema converter. Supports the subset of
 * Zod the VibeFrame manifest uses (object, string, number, boolean, enum,
 * optional, default, array, record, literal).
 *
 * Why vendored instead of npm `zod-to-json-schema`:
 * - We don't need refs/$ref/nested defs. All manifest schemas are flat.
 * - The MCP SDK's `inputSchema` field expects a specific JSON Schema subset
 *   (`{ type: "object", properties, required }`); the npm package emits
 *   $schema/dialect URLs that some MCP hosts mishandle, and so
 *   does Zod's own `z.toJSONSchema`.
 * - The Agent's `parameters` field is structurally identical to MCP's
 *   `inputSchema` (see `packages/cli/src/agent/types.ts`); one converter
 *   serves both adapters.
 * - 150 lines we can debug.
 *
 * Coverage gaps (intentional):
 * - z.union, z.discriminatedUnion: not used by any current tool.
 * - z.map, z.tuple, z.intersection: not used.
 * - z.nullable: not used (we use .optional() everywhere).
 * - z.transform/preprocess: pre-applied by Zod parse; output schema is the
 *   "input" view, which is what MCP/Agent need.
 *
 * If a manifest entry needs an unsupported feature, this converter throws
 * loudly so the gap is visible at registration time, not at runtime.
 */

import { z } from "zod";

export interface JsonSchema {
  type: "object" | "string" | "number" | "boolean" | "array";
  description?: string;
  enum?: readonly (string | number)[];
  default?: unknown;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  additionalProperties?: JsonSchema | boolean;
}

/** The text of `.describe()`, on the schema itself or on what `.optional()` and `.default()` wrap. */
function getDescription(schema: z.ZodType): string | undefined {
  if (schema.description) return schema.description;
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodDefault) {
    return getDescription(schema.unwrap() as z.ZodType);
  }
  return undefined;
}

function convertLeaf(schema: z.ZodType, description?: string): JsonSchema {
  const isDefault = schema instanceof z.ZodDefault;
  const inner = isDefault ? (schema.unwrap() as z.ZodType) : schema;
  const desc = description ?? getDescription(schema);
  const base: Partial<JsonSchema> = {};
  if (desc) base.description = desc;
  if (isDefault) base.default = schema.def.defaultValue;

  if (inner instanceof z.ZodString) return { type: "string", ...base };
  if (inner instanceof z.ZodNumber) return { type: "number", ...base };
  if (inner instanceof z.ZodBoolean) return { type: "boolean", ...base };
  if (inner instanceof z.ZodEnum) return { type: "string", enum: inner.options, ...base };
  if (inner instanceof z.ZodLiteral) {
    const value = inner.value;
    if (typeof value === "boolean") return { type: "boolean", ...base };
    if (typeof value === "string") return { type: "string", ...base, enum: [value] };
    if (typeof value === "number") return { type: "number", ...base, enum: [value] };
    throw new Error(`zod-to-json-schema: ZodLiteral with unsupported value type`);
  }
  if (inner instanceof z.ZodArray) {
    return { type: "array", items: convertLeaf(inner.element as z.ZodType), ...base };
  }
  if (inner instanceof z.ZodRecord) {
    // Open-keyed record (e.g. z.record(z.string(), z.unknown())). Translate to
    // a free-form object whose values match the value type; z.unknown() becomes
    // `additionalProperties: true` (any JSON value allowed).
    const value = inner.valueType as z.ZodType;
    const open = value instanceof z.ZodUnknown || value instanceof z.ZodAny;
    return { type: "object", additionalProperties: open ? true : convertLeaf(value), ...base };
  }
  if (inner instanceof z.ZodObject) return convertObject(inner, desc);
  throw new Error(
    `zod-to-json-schema: unsupported Zod type "${inner.type}". ` +
      `Add support in packages/cli/src/tools/zod-to-json-schema.ts or use a supported variant ` +
      `(string, number, boolean, enum, literal, optional, default, array, record, object).`,
  );
}

function convertObject(schema: z.ZodObject, description?: string): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];

  for (const [key, value] of Object.entries(schema.shape as Record<string, z.ZodType>)) {
    const optional = value instanceof z.ZodOptional;
    properties[key] = convertLeaf(optional ? (value.unwrap() as z.ZodType) : value, getDescription(value));
    if (!optional) required.push(key);
  }

  const out: JsonSchema = {
    type: "object",
    properties,
    required,
  };
  if (description) out.description = description;
  return out;
}

/**
 * Convert a ZodObject schema to a JSON Schema suitable for MCP `inputSchema`.
 * Throws on unsupported Zod variants.
 */
export function zodToJsonSchema(schema: z.ZodType): JsonSchema {
  if (!(schema instanceof z.ZodObject)) {
    throw new Error(`zodToJsonSchema: top-level schema must be ZodObject; got ${schema.type}`);
  }
  return convertObject(schema);
}

/**
 * The Agent surface uses a `parameters` field that's structurally identical
 * to MCP's `inputSchema`. This is just an alias to make adapter code clearer.
 */
export const zodToAgentParameters = zodToJsonSchema;
