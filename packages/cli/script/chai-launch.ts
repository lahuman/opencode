import path from "node:path"
import { mkdir } from "node:fs/promises"
import { launchEnterpriseProcess } from "./chai-process"

const root = path.dirname(process.execPath)
const data = path.join(root, "data")
const resources = path.join(root, "resources")
const enterprise = path.join(resources, "enterprise")
await mkdir(data, { recursive: true })
const catalog = await Bun.file(path.join(enterprise, "providers.json")).json()
const { CHAI_LITELLM_KEY, ...base } = process.env
const env = {
  ...base,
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
  bootstrap: {
    password: crypto.randomUUID(),
    catalog,
    credentials: {
      schemaVersion: 3,
      providers: CHAI_LITELLM_KEY ? { litellm: { apiKey: CHAI_LITELLM_KEY, headers: {} } } : {},
    },
  },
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
  await server.stop()
}
