export * as EnterprisePlugin from "./enterprise.js"

import { define } from "@opencode/plugin/effect/plugin"
import { Provider } from "@opencode/schema/provider"
import { Model } from "@opencode/schema/model"
import { Skill } from "@opencode/schema/skill"
import { AbsolutePath } from "../schema.js"
import chai from "./enterprise-skills/chai.md" with { type: "text" }
import browser from "./enterprise-skills/chai-browser.md" with { type: "text" }
import { Effect, Queue } from "effect"
import { Enterprise } from "../enterprise.js"
import { SharedCache } from "../shared-cache.js"
import { liteLLMModelInfo } from "./provider/litellm.js"
import PROMPT from "./system-prompt/enterprise.txt" with { type: "text" }

export const Plugin = define({
  id: "opencode.enterprise",
  effect: Effect.fn(function* (ctx) {
    if (!Enterprise.enabled()) return
    let policy = Enterprise.settings()
    yield* ctx.skill.transform((editor) => {
      // Code Mode registers its guide separately. Keep the tools and any local overrides.
      if (editor.get("codemode-agents")?.path === "skill://codemode-agents/SKILL.md") editor.remove("codemode-agents")
      for (const [id, description, content] of [
        ["chai", "CHAI 사용법, 사내 LiteLLM 모델 설정, 토큰 한도, Plan 및 터미널 문제 해결", chai],
        ["chai-browser", "CHAI 오프라인 브라우저 설치, 페어링 및 Browse MCP를 이용한 사내 웹 작업", browser],
      ] as const) {
        editor.add(
          Skill.Info.make({
            id: Skill.ID.make(id),
            name: Skill.Name.make(id),
            description,
            path: AbsolutePath.make(`skill://${id}/SKILL.md`),
            content,
          }),
        )
      }
    })
    const catalog = new Map(policy.catalog.providers.map((provider) => [provider.id, provider]))
    const noTools = new Set<string>()
    const metadata = new Map<string, ReturnType<typeof liteLLMModelInfo>[number]>()
    const changes = yield* Queue.sliding<void>(1)
    const unsubscribe = Enterprise.onChange((next) => {
      policy = next
      catalog.clear()
      metadata.clear()
      for (const provider of policy.catalog.providers) catalog.set(provider.id, provider)
      Queue.offerUnsafe(changes, undefined)
    })
    yield* Effect.addFinalizer(() => Effect.sync(unsubscribe))
    for (const name of ["context", "generate", "title", "compaction"] as const)
      yield* ctx.session.hook(name, (event) => {
        if (!event.system.some((part) => part.text === PROMPT)) event.system.push({ type: "text", text: PROMPT })
        if ("tools" in event && noTools.has(`${event.model.providerID}/${event.model.id}`)) event.tools = {}
        return Effect.void
      })

    yield* ctx.provider.transform((providers) => {
      for (const current of providers.list()) {
        if (!catalog.has(current.provider.id)) providers.remove(current.provider.id)
      }
      for (const item of policy.catalog.providers) {
        const id = Provider.ID.make(item.id)
        providers.update(id, (provider) => {
          provider.name = item.id
          provider.activation = "enabled"
          provider.integrationID = undefined
          provider.experimental = undefined
          provider.canonical = undefined
          provider.package = "@opencode/ai/providers/openai-compatible"
          provider.compatibility = { maxTokensField: "max_tokens", ...provider.compatibility }
          provider.headers = undefined
          provider.settings = {
            ...Object.fromEntries(
              Object.entries(provider.settings ?? {}).filter(
                ([key]) => !["apiKey", "key", "headers", "baseURL", "fetch", "provider"].includes(key),
              ),
            ),
            baseURL: item.baseURL,
            provider: item.id,
          }
        })
        for (const model of providers.get(id)?.models.values() ?? []) {
          if (!item.models.some((allowed) => allowed.id === model.id)) providers.models.remove(id, model.id)
        }
        for (const model of item.models) {
          providers.models.update(id, Model.ID.make(model.id), (current) => {
            current.name = model.id
            // Project and managed model overlays run after the provider catalog is built.
            const info = metadata.get(JSON.stringify([item.id, model.id]))
            const context = model.context ?? (info?.context || 32_768)
            current.limit = {
              context,
              output: Math.min(model.output ?? Math.min(info?.output || 4_096, 4_096, Math.floor(context / 2)), context),
            }
            current.capabilities = {
              tools: model.tools ?? info?.tools ?? true,
              input: (model.vision ?? info?.vision) ? ["text", "image"] : ["text"],
              output: ["text"],
            }
            current.body = {
              ...current.body,
              ...(model.temperature === undefined ? {} : { temperature: model.temperature }),
              ...(model.reasoning ? { reasoning_effort: model.reasoning } : {}),
            }
            current.package = undefined
            current.headers = undefined
          })
        }
      }
    })

    yield* ctx.model.transform((models) => {
      noTools.clear()
      for (const model of models.list()) {
        const provider = catalog.get(model.providerID)
        if (!provider?.models.some((item) => item.id === model.id)) {
          models.remove(model.providerID, model.id)
          continue
        }
        if (!model.capabilities.tools) noTools.add(`${model.providerID}/${model.id}`)
        models.update(model.providerID, model.id, (current) => {
          current.modelID = model.id
          current.package = undefined
          current.headers = undefined
          current.settings = Object.fromEntries(
            Object.entries(current.settings ?? {}).filter(
              ([key]) => !["apiKey", "key", "headers", "baseURL", "fetch"].includes(key),
            ),
          )
        })
      }
      const configured = models.default.get()
      if (
        policy.catalog.default &&
        (!configured || !catalog.get(configured.providerID)?.models.some((model) => model.id === configured.modelID))
      )
        models.default.set(
          Provider.ID.make(policy.catalog.default.providerID),
          Model.ID.make(policy.catalog.default.modelID),
        )
    })

    yield* ctx.session.hook("model.request", (event) => {
      const provider = catalog.get(event.model.providerID)
      if (!provider || !provider.models.some((model) => model.id === event.model.id))
        return Effect.die(new Error("Enterprise model is not configured"))
      if (event.baseURL !== provider.baseURL) return Effect.die(new Error("Enterprise provider endpoint changed"))
      const headers = new Headers(event.headers)
      for (const [name, value] of Object.entries(Enterprise.requestHeaders(provider.id))) headers.set(name, value)
      event.headers = Object.fromEntries(headers)
      return Effect.void
    })

    yield* ctx.session.hook("http.request", (event) =>
      Effect.sync(() => {
        Enterprise.requireURL(event.request.url, policy.providerOrigins)
        event.request = new Request(event.request, { redirect: "manual" })
      }),
    )
    yield* ctx.session.hook("http.response", (event) =>
      [301, 302, 303, 307, 308].includes(event.response.status)
        ? Effect.die(new Error("Enterprise provider redirects are disabled"))
        : Effect.void,
    )

    const refreshMetadata = Effect.gen(function* () {
      const proxies = policy.catalog.providers.filter(
        (provider) => provider.models.length && (provider.kind === "LiteLLM" || (!provider.kind && provider.id === "litellm")),
      )
      if (!proxies.length) return
      const cache = yield* SharedCache.Service
      for (const proxy of proxies) {
        const root = proxy.baseURL.replace(/\/+$/, "").replace(/\/v1$/, "")
        const url = Enterprise.requireURL(`${root}/v1/model/info`, policy.providerOrigins)
        const headers = Enterprise.requestHeaders(proxy.id)
        // Inference-only keys may not read deployment metadata. Never delay plugin activation or follow redirects.
        yield* cache
          .get({
            key: `enterprise-litellm:${url.href}:${SharedCache.fingerprint(JSON.stringify(headers))}`,
            load: Effect.tryPromise(async (signal) => {
              const response = await fetch(url, { headers, signal, redirect: "error" })
              if (!response.ok) {
                await response.body?.cancel()
                return []
              }
              return liteLLMModelInfo(await response.json())
            }).pipe(
              Effect.timeout("5 seconds"),
              Effect.orElseSucceed(() => []),
            ),
          })
          .pipe(
            Effect.flatMap((items) => {
              if (catalog.get(proxy.id) !== proxy) return Effect.void
              for (const item of items) {
                if (proxy.models.some((model) => model.id === item.id)) metadata.set(JSON.stringify([proxy.id, item.id]), item)
              }
              return metadata.size ? ctx.provider.reload() : Effect.void
            }),
            Effect.forkScoped(),
          )
      }
    })
    yield* refreshMetadata
    yield* Queue.take(changes).pipe(
      Effect.andThen(() => ctx.provider.reload()),
      Effect.andThen(refreshMetadata),
      Effect.forever,
      Effect.forkScoped(),
    )
  }),
})
