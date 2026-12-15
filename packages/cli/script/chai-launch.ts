import { watchFile, unwatchFile } from "node:fs"
import path from "node:path"
import { mkdir } from "node:fs/promises"
import { useLegacyChaiKey } from "./chai-key"
import { launchEnterpriseProcess } from "./chai-process"

const root = path.dirname(process.execPath)
const data = path.join(root, "data")
const resources = path.join(root, "resources")
const enterprise = path.join(resources, "enterprise")
await mkdir(data, { recursive: true })

const { CHAI_LITELLM_KEY, CHAI_LITELLM_KEY_URL, ...base } = process.env
async function readSettings() {
  const helper = Bun.spawn([path.join(resources, "chai-store.exe"), "--bootstrap"], {
    env: base,
    stdin: new TextEncoder().encode("CHAI-IPC\n"),
    stdout: "pipe",
    stderr: "ignore",
  })
  const content = await new Response(helper.stdout).text()
  if ((await helper.exited) !== 0) throw new Error("Cannot read CHAI settings")
  const settings = JSON.parse(content, (_, value) => (value === null ? undefined : value))
  const legacyEndpoint = settings.catalog.providers.find((provider: { id: string }) => provider.id === "litellm")?.baseURL
  const legacyKey = useLegacyChaiKey(legacyEndpoint, CHAI_LITELLM_KEY_URL) ? CHAI_LITELLM_KEY : undefined
  return {
    browse: settings.browse,
    catalog: settings.catalog,
    credentials: {
      schemaVersion: 3,
      providers: {
        ...settings.providers,
        ...(legacyKey ? { litellm: { apiKey: legacyKey, headers: settings.providers.litellm?.headers ?? {} } } : {}),
      },
    },
  }
}
// Keep the native settings pages reachable even if the portable catalog is unavailable.
const settings = await readSettings().catch(() => ({
  catalog: { schemaVersion: 1, providers: [] },
  credentials: { schemaVersion: 3, providers: {} },
  browse: false,
}))
const browse = {
  type: "local",
  command: [path.join(resources, "browse", "browse.exe"), "mcp"],
  environment: { OPENCODE_BROWSER_AUTO_UPDATE: "off", OPENCODE_BROWSER_UPDATE_CHECK: "0" },
}
const env = {
  ...base,
  OPENCODE_CONFIG_CONTENT: settings.browse ? JSON.stringify({ mcp: { servers: { browse } } }) : "{}",
  OPENCODE_RUNE_UPDATE_FEED: "",
  OPENCODE_RUNE_RELEASE_URL: "",
  OPENCODE_RUNE_ALLOW_HARNESS_UPDATES: "0",
  RUNE_DIRS_ROOT: path.join(data, "rune"),
  OPENCODE_ENTERPRISE_OFFLINE: "1",
  OPENCODE_ENTERPRISE_DEFAULTS_PATH: path.join(enterprise, "opencode.jsonc"),
  OPENCODE_MODELS_PATH: path.join(enterprise, "models.json"),
  OPENCODE_CONFIG_PROJECT_DISABLE: "1",
  OPENCODE_DISABLE_EMBEDDED_WEB_UI: "1",
  OPENCODE_DISABLE_MODELS_FETCH: "1",
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_BROWSER_AUTO_UPDATE: "off",
  OPENCODE_BROWSER_UPDATE_CHECK: "0",
  XDG_CONFIG_HOME: path.join(data, "config"),
  XDG_DATA_HOME: path.join(data, "share"),
  XDG_CACHE_HOME: path.join(data, "cache"),
  XDG_STATE_HOME: path.join(data, "state"),
}
const server = await launchEnterpriseProcess({
  command: [path.join(resources, "opencode-cli.exe")],
  env,
  bootstrap: { password: crypto.randomUUID(), catalog: settings.catalog, credentials: settings.credentials },
})
const file = path.join(enterprise, "providers.json")
let revision = 0
watchFile(file, { interval: 300 }, async () => {
  const current = ++revision
  const next = await readSettings().catch(() => undefined)
  if (next && current === revision) server.reload(next.catalog, next.credentials)
})
try {
  const gui = Bun.spawn([path.join(resources, "chai-rune.exe"), "--server", server.url], {
    cwd: root,
    env: {
      ...env,
      CHAI_LOCAL_SERVER: server.url,
      OPENCODE_SERVER_PASSWORD: server.password,
      OPENCODE_NO_LOCAL_SERVER: "1",
    },
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  })
  process.exitCode = await gui.exited
} finally {
  unwatchFile(file)
  await server.stop()
}
