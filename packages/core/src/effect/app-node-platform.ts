import { AI } from "@opencode/ai/effect"
import { Context, Effect, Layer, Option } from "effect"
import { FetchHttpClient, HttpClient, HttpClientError } from "effect/http"
import { Socket } from "effect/socket"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { httpClient } from "@opencode/util/effect/app-node-platform"
import { ClientTls } from "#client-tls"
import { WebSocketConstructor } from "./websocket-constructor.js"
import { Enterprise } from "../enterprise.js"

// Bun's fetch ends a request after five quiet minutes, before provider routes' own header and chunk timeouts.
const withoutBunTimeout = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const guarded = Enterprise.enabled()
      ? client.pipe(
          HttpClient.mapRequestEffect((request) =>
            Effect.sync(() => {
              Enterprise.requireURL(request.url, Enterprise.settings().providerOrigins)
              return request
            }),
          ),
          HttpClient.transformResponse((response) =>
            response.pipe(
              Effect.flatMap((value) =>
                [301, 302, 303, 307, 308].includes(value.status)
                  ? Effect.die(new Error("Enterprise provider redirects are disabled"))
                  : Effect.succeed(value),
              ),
            ),
          ),
        )
      : client
    return HttpClient.transformResponse(
      guarded,
      Effect.provideService(FetchHttpClient.RequestInit, {
        timeout: false,
        ...(Enterprise.enabled() ? { redirect: "manual" } : {}),
      } as BunFetchRequestInit),
    )
  }),
)

// Presents the model's client certificate (provider `settings.tls`) on its HTTPS requests, through this runtime's
// certificate-capable fetch. The TLS handshake only sends it to servers that request one.
const withClientCertificate = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    return HttpClient.transform(client, (effect, request) =>
      Effect.gen(function* () {
        const tls = yield* AI.CurrentTls
        if (!tls || !request.url.startsWith("https:")) return yield* effect
        const sender = ClientTls.sender(tls)
        if (!sender)
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              description: "Client certificates aren't supported on this runtime",
            }),
          })
        const init: RequestInit = Option.getOrElse(yield* Effect.serviceOption(FetchHttpClient.RequestInit), () => ({}))
        return yield* HttpClient.execute(request).pipe(
          Effect.provide(FetchHttpClient.layer),
          Effect.provideService(FetchHttpClient.Fetch, sender.fetch),
          Effect.provideService(FetchHttpClient.RequestInit, {
            ...init,
            ...sender.init,
            // A followed redirect keeps the TLS options, so it would present the certificate to whatever host the
            // server names.
            redirect: init.redirect === "manual" ? "manual" : "error",
          }),
        )
      }),
    )
  }),
)

/** The HTTP client behind `AI`: model requests, media downloads and Realtime. */
export class AIHttpClient extends Context.Service<AIHttpClient, HttpClient.HttpClient>()("@opencode/AIHttpClient") {}

export const aiHttpClient = makeGlobalNode({
  service: AIHttpClient,
  layer: Layer.effect(AIHttpClient, Effect.service(HttpClient.HttpClient)).pipe(
    Layer.provide(withoutBunTimeout),
    Layer.provide(withClientCertificate),
  ),
  deps: [httpClient],
})

export const aiClient = makeGlobalNode({
  service: AI.Service,
  layer: AI.layer.pipe(Layer.provide(Layer.effect(HttpClient.HttpClient, Effect.service(AIHttpClient)))),
  deps: [aiHttpClient],
})

export const webSocketConstructor = makeGlobalNode({
  service: Socket.WebSocketConstructor,
  layer: WebSocketConstructor.layer,
  deps: [],
})

export * as LayerNodePlatform from "./app-node-platform.js"
