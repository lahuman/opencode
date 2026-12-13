import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { launchEnterpriseProcess } from "./enterprise-process"

test.each([200, 403])("runs private desktop diagnostics with LiteLLM metadata HTTP %i", async (status) => {
  const denied = status === 403
  const root = await mkdtemp(path.join(tmpdir(), "chai-server-"))
  await Bun.write(
    path.join(root, ".agents/skills/ego-browser/SKILL.md"),
    "---\nname: ego-browser\ndescription: User browser\n---\nExternal",
  )

  const observed: { authorization: string | null; gateway: string | null; stream: boolean; tokens?: number }[] = []
  let mode = "pass"
  let redirected = 0

  const destination = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => {
      redirected++

      return Response.json({})
    },
  })

  const discovery: string[] = []

  const endpoint = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method === "GET") {
        discovery.push(new URL(request.url).pathname)

        if (request.headers.get("authorization") !== "Bearer private-probe-key")
          return new Response(null, { status: 401 })

        if (denied) return new Response(null, { status })

        return Response.json({
          data: [
            {
              model_name: "team/code",
              model_info: { max_input_tokens: 16384, max_output_tokens: 2048, supports_function_calling: true },
            },
            {
              model_name: "team/code",
              model_info: { max_input_tokens: 12288, max_output_tokens: 1536, supports_function_calling: false },
            },
            { model_name: "hidden" },
          ],
        })
      }
      // SAFETY: The local server receives the JSON request sent by the enterprise client in this test.

      const body = (await request.json()) as { stream?: boolean; tools?: unknown[]; max_tokens?: number }
      observed.push({
        authorization: request.headers.get("Authorization"),
        gateway: request.headers.get("X-Gateway"),
        stream: Boolean(body.stream),
        tokens: body.max_tokens,
      })

      if (mode === "redirect") return Response.redirect(destination.url, 302)

      if (mode === "auth")
        return Response.json({ error: { message: "diagnostic-secret", code: "invalid_api_key" } }, { status: 401 })
      const tool = Boolean(body.tools?.length)

      if (body.stream) {
        if (mode === "stream")
          return new Response("not an event stream", { headers: { "content-type": "text/event-stream" } })

        const chunks = [
          {
            id: "chat_probe",
            object: "chat.completion.chunk",
            created: 0,
            model: "company-model",
            choices: [
              {
                index: 0,
                delta: tool
                  ? {
                      role: "assistant",
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_probe",
                          type: "function",
                          function: { name: mode === "tool" ? "wrong_tool" : "enterprise_probe", arguments: "{}" },
                        },
                      ],
                    }
                  : { role: "assistant", content: "OK" },
                finish_reason: null,
              },
            ],
          },
          {
            id: "chat_probe",
            object: "chat.completion.chunk",
            created: 0,
            model: "company-model",
            choices: [{ index: 0, delta: {}, finish_reason: tool ? "tool_calls" : "stop" }],
          },
        ]

        return new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n", {
          headers: { "content-type": "text/event-stream" },
        })
      }

      return Response.json({
        id: "chat_probe",
        object: "chat.completion",
        created: 0,
        model: "company-model",
        choices: [
          {
            index: 0,
            message: tool
              ? {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: "call_probe",
                      type: "function",
                      function: { name: mode === "tool" ? "wrong_tool" : "enterprise_probe", arguments: "{}" },
                    },
                  ],
                }
              : { role: "assistant", content: "OK" },
            finish_reason: tool ? "tool_calls" : "stop",
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })
    },
  })

  try {
    const server = await launchEnterpriseProcess({
      command: [
        process.execPath,
        fileURLToPath(new URL("../../../test/enterprise-server-entrypoint.ts", import.meta.url)),
      ],
      env: {
        SystemRoot: process.env.SystemRoot ?? "C:\\Windows",
        PATH: process.env.PATH ?? "",
        HOME: root,
        USERPROFILE: root,
        XDG_CONFIG_HOME: path.join(root, "config"),
        XDG_DATA_HOME: path.join(root, "data"),
        XDG_CACHE_HOME: path.join(root, "cache"),
        XDG_STATE_HOME: path.join(root, "state"),
        OPENCODE_ENTERPRISE_OFFLINE: "1",
        OPENCODE_ENTERPRISE_DEFAULTS_PATH: fileURLToPath(
          new URL("../../../resources/enterprise/opencode.jsonc", import.meta.url),
        ),
        OPENCODE_CONFIG_CONTENT: JSON.stringify({
          providers: {
            local: {
              models: {
                small: { limit: { context: 8192, output: 1024 }, capabilities: { tools: false } },
              },
            },
          },
          policies: [{ action: "provider.use", resource: "blocked", effect: "deny" }],
        }),
        OPENCODE_ENTERPRISE_ALLOWED_ORIGINS: "",
        OPENCODE_CONFIG_PROJECT_DISABLE: "1",
        OPENCODE_DISABLE_EMBEDDED_WEB_UI: "1",
      },
      bootstrap: {
        password: "private-test-service-password",
        catalog: {
          schemaVersion: 1,
          default: { providerID: "company", modelID: "company-model" },
          providers: [
            {
              id: "company",
              name: "Company",
              baseURL: new URL("/v1", endpoint.url).href,
              models: [{ id: "company-model" }],
            },
            { id: "litellm", baseURL: new URL("/team/v1", endpoint.url).href, models: [{ id: "team/code" }] },
            { id: "local", baseURL: new URL("/v1", endpoint.url).href, models: [{ id: "small" }] },
            { id: "blocked", baseURL: new URL("/v1", endpoint.url).href, models: [{ id: "disabled" }] },
          ],
        },
        credentials: {
          schemaVersion: 3,
          providers: {
            litellm: { apiKey: "private-probe-key", headers: {} },
            company: { apiKey: "private-probe-key", headers: { "X-Gateway": "private-gateway-token" } },
          },
        },
      },
    })

    try {
      const response = await fetch(new URL("/api/info", server.url), {
        headers: { Authorization: `Basic ${Buffer.from(`opencode:${server.password}`).toString("base64")}` },
      })

      expect(response.status).toBe(200)
      const info = await response.json()
      expect(info.urls).toContain(server.url)
      expect(info.pid).toBeGreaterThan(0)
      expect((await fetch(new URL("/api/info", server.url))).status).toBe(401)

      const headers = {
        Authorization: `Basic ${Buffer.from(`opencode:${server.password}`).toString("base64")}`,
        "Content-Type": "application/json",
      }

      const diagnostic = async (providerID = "company", modelID = "company-model") => {
        const response = await fetch(new URL(`/api/provider/${providerID}/diagnose`, server.url), {
          method: "POST",
          headers,
          body: JSON.stringify({ modelID, checkToolCall: true }),
        })

        expect(response.status).toBe(200)

        // SAFETY: The local fixture serves the typed diagnostic result for this request.
        return response.json() as Promise<{
          data: { ok: boolean; checks: Record<string, string>; failure?: { kind: string } }
        }>
      }

      // The HTTP server can be ready before the enterprise plugin publishes its models.
      const deadline = performance.now() + 10_000

      while (true) {
        const response = await fetch(new URL("/api/model", server.url), { headers })
        expect(response.status).toBe(200)

        const catalog = await response.json<{
          data: { providerID: string; id: string; limit: { context: number } }[]
        }>()

        if (discovery.length && catalog.data.some((model) => model.providerID === "litellm" && model.limit.context === (denied ? 32768 : 12288))) {
          expect(discovery).toContain("/team/v1/model/info")
          expect(catalog.data.some((model) => model.id === "hidden")).toBe(false)
          expect(catalog.data.find((model) => model.id === "team/code")).toMatchObject({
            limit: denied ? { context: 32768, output: 4096 } : { context: 12288, output: 1536 },
            capabilities: { tools: denied },
          })
          expect(catalog.data.find((model) => model.id === "company-model")).toMatchObject({
            limit: { context: 32768, output: 4096 },
            capabilities: { input: ["text"], tools: true },
          })
          expect(catalog.data.find((model) => model.id === "small")).toMatchObject({
            limit: { context: 8192, output: 1024 },
            capabilities: { tools: false },
          })
          expect(catalog.data.some((model) => model.providerID === "blocked")).toBe(false)
          break
        }

        if (performance.now() >= deadline) throw new Error("Timed out waiting for LiteLLM metadata")
        await Bun.sleep(100)
      }

      expect((await diagnostic()).data).toEqual({
        ok: true,
        checks: { basic: "pass", streaming: "pass", toolCall: "pass" },
      })
      const skills = await fetch(new URL("/api/skill", server.url), { headers })
      expect(skills.status).toBe(200)

      const list = await skills.json<{ data: { id: string; content: string }[] }>()

      expect(list.data.map((skill) => skill.id).sort()).toEqual(["chai", "chai-browser"])
      expect(list.data.find((skill) => skill.id === "chai")?.content).toContain("litellm")
      expect(list.data.find((skill) => skill.id === "chai-browser")?.content).toContain("resources/browse/extension")

      expect(observed.map((request) => request.stream)).toEqual([false, true, true])
      expect(observed.map((request) => request.tokens)).toEqual([256, 256, 256])
      expect(
        observed.every(
          (request) =>
            request.authorization === "Bearer private-probe-key" && request.gateway === "private-gateway-token",
        ),
      ).toBe(true)
      const providers = await (await fetch(new URL("/api/provider", server.url), { headers })).text()
      expect(providers).not.toMatch(/private-probe-key|private-gateway-token/)

      expect((await diagnostic("local", "small")).data).toEqual({
        ok: true,
        checks: { basic: "pass", streaming: "pass", toolCall: "skipped" },
      })
      expect(observed.slice(3)).toEqual([
        { authorization: null, gateway: null, stream: false, tokens: 256 },
        { authorization: null, gateway: null, stream: true, tokens: 256 },
      ])

      expect((await diagnostic("litellm", "team/code")).data).toEqual({
        ok: true,
        checks: { basic: "pass", streaming: "pass", toolCall: denied ? "pass" : "skipped" },
      })

      const persisted = await fetch(new URL("/api/credential", server.url), {
        method: "POST",
        headers,
        body: JSON.stringify({ integrationID: "company", value: { type: "key", key: "forbidden-plaintext-secret" } }),
      })

      expect(persisted.status).toBe(400)
      expect(await persisted.text()).not.toContain("forbidden-plaintext-secret")
      const credentials = await (await fetch(new URL("/api/credential", server.url), { headers })).json()
      expect(credentials.data).toEqual([])

      for (const failure of ["auth", "stream", "tool", "redirect"]) {
        mode = failure
        const result = (await diagnostic()).data
        expect(result.ok).toBe(false)

        if (failure !== "redirect") expect(result.failure?.kind).toBe(failure === "tool" ? "tool_call" : failure)
        expect(JSON.stringify(result)).not.toContain("diagnostic-secret")
      }

      expect(redirected).toBe(0)
    } finally {
      await server.stop()
    }
  } finally {
    endpoint.stop(true)
    destination.stop(true)
    await rm(root, { recursive: true, force: true })
  }
}, 90_000)
