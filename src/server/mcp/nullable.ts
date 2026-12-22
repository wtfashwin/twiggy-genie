import * as z from "zod";

/**
 * Some models fill the optional tool fields they leave unused with null (gpt-oss does), and Groq
 * rejects a tool call whose arguments do not match the advertised schema. So every optional input
 * field also accepts null, and null means "not given": withoutNulls drops it before the tool runs.
 * Required fields still reject null; bounds and descriptions are unchanged.
 */
export function acceptNullForOptional(input: z.ZodObject): z.ZodObject {
  const relaxed: Record<string, z.ZodType> = {};
  for (const [key, field] of Object.entries(input.shape)) {
    if (!(field instanceof z.ZodOptional)) continue;
    const loose = z.nullable(field.unwrap()).optional();
    relaxed[key] = field.description ? loose.describe(field.description) : loose;
  }
  return input.extend(relaxed);
}

/** Drops null-valued keys, so a tool sees "not given" wherever the caller sent null. */
export function withoutNulls<T extends object>(args: T): T {
  return Object.fromEntries(Object.entries(args).filter(([, value]) => value !== null)) as T;
}
