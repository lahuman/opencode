import { isObject, isString } from "effect/Predicate"

export function readPartText(accum: Record<string, string> | undefined, part: { id: string; text?: string }): string {
  return (accum?.[part.id] ?? part.text ?? "").trim()
}

export function planExitDisplay(input: { plan?: unknown } | undefined, status?: string, output?: string) {
  const plan =
    input && isObject(input) && "plan" in input && isString(input.plan) ? input.plan.trim() : ""

  return {
    plan,
    subtitle: status === "completed" ? output : undefined,
  }
}
