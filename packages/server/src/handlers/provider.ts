import { Plugin } from "@opencode/core/plugin"
import { Provider } from "@opencode/core/provider"
import { ProviderDiagnostic } from "@opencode/core/provider-diagnostic"
import { ProviderNotFoundError } from "@opencode/protocol/errors"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { response } from "../location"

export const ProviderHandler = HttpApiBuilder.group(Api, "server.provider", (handlers) =>
  Effect.gen(function* () {
    return handlers
      .handle(
        "provider.diagnose",
        Effect.fn(function* (ctx) {
          const plugins = yield* Plugin.Service
          yield* plugins.awaitActivation
          const diagnostic = yield* ProviderDiagnostic.Service
          return yield* response(diagnostic.run(ctx.params.providerID, ctx.payload))
        }),
      )
      .handle(
        "provider.list",
        Effect.fnUntraced(function* () {
          const providers = yield* Provider.Service
          return yield* response(providers.available())
        }),
      )
      .handle(
        "provider.get",
        Effect.fnUntraced(function* (ctx) {
          const providers = yield* Provider.Service
          const provider = yield* providers.get(ctx.params.providerID)
          if (!provider)
            return yield* new ProviderNotFoundError({
              providerID: ctx.params.providerID,
              message: `Provider not found: ${ctx.params.providerID}`,
            })
          return yield* response(Effect.succeed(provider))
        }),
      )
  }),
)
