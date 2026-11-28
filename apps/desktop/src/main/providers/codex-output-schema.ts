import { ProviderFault } from './core.js';

type Schema = Record<string, unknown>;
const record = (value: unknown): value is Schema => value !== null && typeof value === 'object' && !Array.isArray(value);
const unsupported = (): never => { throw new ProviderFault('invalid-input', 'CODEX_OUTPUT_SCHEMA_UNSUPPORTED'); };
function nullable(schema: Schema): boolean {
  if (schema.type !== undefined && schema.type !== 'null' && !(Array.isArray(schema.type) && schema.type.includes('null'))) return false;
  if (Object.hasOwn(schema, 'const') && schema.const !== null || Array.isArray(schema.enum) && !schema.enum.includes(null)) return false;
  if (Array.isArray(schema.anyOf) && !schema.anyOf.some(s => record(s) && nullable(s))) return false;
  return schema.type === 'null' || Array.isArray(schema.type) && schema.type.includes('null')
    || Object.hasOwn(schema, 'const') && schema.const === null
    || Array.isArray(schema.enum) && schema.enum.includes(null)
    || Array.isArray(schema.anyOf) && schema.anyOf.some(s => record(s) && nullable(s));
}

/** Codex strict output schemas require every object property. An optional
 * field may become required only when the host input schema already permits
 * null; the adapter never broadens values or changes a domain validator. */
export function codexOutputSchema(input: Readonly<Schema>): Schema {
  if (input.type !== 'object' || Object.hasOwn(input, 'anyOf') || Object.hasOwn(input, '$ref')) unsupported();
  const walk = (source: unknown): Schema => {
    if (!record(source)) return unsupported();
    if (['allOf', 'oneOf', 'not', 'if', 'then', 'else', 'dependentRequired', 'dependentSchemas'].some(key => Object.hasOwn(source, key))) unsupported();
    const out = structuredClone(source);
    if (source.type === 'object' || Array.isArray(source.type) && source.type.includes('object') || source.properties !== undefined) {
      if (!record(source.properties) || source.additionalProperties !== false) unsupported();
      const properties = source.properties as Schema;
      const required = source.required === undefined ? [] : source.required;
      if (!Array.isArray(required) || required.some(key => typeof key !== 'string' || !Object.hasOwn(properties, key))) return unsupported();
      const keys = Object.keys(properties);
      for (const key of keys) if (!required.includes(key) && (!record(properties[key]) || !nullable(properties[key] as Schema))) unsupported();
      out.properties = Object.fromEntries(keys.map(key => [key, walk(properties[key])]));
      out.required = keys;
    }
    if (source.anyOf !== undefined) {
      if (!Array.isArray(source.anyOf) || source.anyOf.length === 0) unsupported();
      out.anyOf = (source.anyOf as unknown[]).map(walk);
    }
    if (source.items !== undefined) out.items = walk(source.items);
    if (source.$defs !== undefined) {
      if (!record(source.$defs)) unsupported();
      out.$defs = Object.fromEntries(Object.entries(source.$defs as Schema).map(([key, schema]) => [key, walk(schema)]));
    }
    return out;
  };
  return walk(input);
}
