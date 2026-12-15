import { createInterface } from "node:readline"
import { Effect, Schema } from "effect"
import { Enterprise } from "@opencode/core/enterprise"

const Bootstrap = Schema.Struct({
  password: Schema.String.check(Schema.isMinLength(16)),
  catalog: Schema.Unknown,
  credentials: Schema.Unknown,
})

// A dedicated desktop child receives secrets over its private stdin pipe, never argv or env.
export const readEnterpriseBootstrap = Effect.gen(function* () {
  const text = yield* Effect.callback<string, Error>((resume) => {
    const lines = createInterface({ input: process.stdin, terminal: false })
    const done = (text: string) => resume(Effect.succeed(text))
    const closed = () => resume(Effect.fail(new Error("Enterprise bootstrap pipe closed")))
    lines.once("line", done)
    lines.once("close", closed)
    return Effect.sync(() => {
      lines.off("line", done)
      lines.off("close", closed)
      lines.close()
      process.stdin.pause()
    })
  }).pipe(Effect.timeout("30 seconds"))
  const value = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Bootstrap))(text).pipe(
    Effect.mapError(() => new Error("Invalid enterprise desktop bootstrap")),
  )
  yield* Effect.try({
    try: () => Enterprise.update(value.catalog, value.credentials),
    catch: () => new Error("Invalid enterprise desktop policy or credentials"),
  })
  const password = value.password
  const lines = createInterface({ input: process.stdin, terminal: false })
  const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Bootstrap))
  lines.on("line", (line) => {
    const next = decode(line)
    if (next._tag === "None" || next.value.password !== password) return
    // Invalid changes must not replace the last validated policy or expose secrets in logs.
    Effect.runSyncExit(Effect.try(() => Enterprise.update(next.value.catalog, next.value.credentials)))
  })
  return { password }
})
