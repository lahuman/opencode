import type { Schema } from "effect"
import { isObject } from "effect/Predicate"

export function isJsonObject(value: Schema.Json | undefined): value is Schema.JsonObject {
  return isObject(value)
}
