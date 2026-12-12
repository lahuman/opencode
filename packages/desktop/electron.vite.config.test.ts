import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import path from "node:path"
import { MainConfigFactory } from "electron-vite"
import { build } from "vite"
import pkg from "./package.json"
import { CLI_BINARIES, nodePtyPackage } from "./script/utils"

const createConfig = await loadPublicConfig()

async function loadPublicConfig() {
  const previous = process.env.OPENCODE_ENTERPRISE
  process.env.OPENCODE_ENTERPRISE = "0"

  try {
    const configuration = await import("./electron.vite.config")

    return configuration.default
  } finally {
    if (previous === undefined) delete process.env.OPENCODE_ENTERPRISE
    else process.env.OPENCODE_ENTERPRISE = previous
  }
}

const load = async (command: "build" | "serve") => ({
  config: await createConfig({ command, mode: command === "build" ? "production" : "development" }),
})

// Bundled into the main process, so the manifest must not also ship them as external packages.
const bundled = ["effect", "@effect/platform-node", "@effect/platform-node-shared", "drizzle-orm"]

test("minifies only builds, previews onboarding only in development, and ships sourcemaps and public assets", async () => {
  const previous = process.env.OPENCODE_TEST_ONBOARDING
  const previousTarget = process.env.OPENCODE_TARGET

  try {
    process.env.OPENCODE_TEST_ONBOARDING = "1"

    for (const command of ["build", "serve"] as const) {
      const result = await load(command)

      for (const target of [result.config.main, result.config.preload, result.config.renderer])
        expect(target?.build?.minify).toBe(command === "build")
      expect(result.config.renderer?.define?.["import.meta.env.OPENCODE_TEST_ONBOARDING"]).toBe(
        JSON.stringify(command === "serve"),
      )
    }

    delete process.env.OPENCODE_TEST_ONBOARDING
    const serve = await load("serve")
    expect(serve.config.renderer?.define?.["import.meta.env.OPENCODE_TEST_ONBOARDING"]).toBe("false")

    for (const item of CLI_BINARIES) {
      process.env.OPENCODE_TARGET = item.target
      const main = (await load("build")).config.main
      expect(main?.build?.externalizeDeps).toEqual({
        exclude: bundled,
        include: [nodePtyPackage(item.target)],
      })
    }
  } finally {
    delete process.env.OPENCODE_TEST_ONBOARDING
    delete process.env.OPENCODE_TARGET

    if (previous !== undefined) process.env.OPENCODE_TEST_ONBOARDING = previous

    if (previousTarget !== undefined) process.env.OPENCODE_TARGET = previousTarget
  }

  const renderer = (await load("build")).config.renderer
  // Sentry uploads the renderer source maps, then deletes them.
  expect(renderer?.build?.sourcemap).toBe(true)

  // Vite resolves publicDir from the renderer root, not from the config file.
  const root = renderer?.root ?? ""
  const publicDir = renderer?.publicDir || ""
  expect(existsSync(path.resolve(import.meta.dirname, root, publicDir, "oc-theme-preload.js"))).toBe(true)
})

test("bundles one Effect runtime and Drizzle while keeping native dependencies external", async () => {
  for (const name of bundled) {
    expect(Object.keys(pkg.dependencies)).not.toContain(name)
    expect(Object.keys(pkg.optionalDependencies)).not.toContain(name)
  }

  expect(Object.keys(pkg.optionalDependencies).filter((name) => name.startsWith("@lydell/node-pty-"))).toEqual([
    "@lydell/node-pty-darwin-arm64",
    "@lydell/node-pty-darwin-x64",
    "@lydell/node-pty-linux-arm64",
    "@lydell/node-pty-linux-x64",
    "@lydell/node-pty-win32-arm64",
    "@lydell/node-pty-win32-x64",
  ])

  const previousTarget = process.env.OPENCODE_TARGET
  // Build against the opposite architecture to prove cross-packaging resolves the target's native package, not the host's.
  const crossTarget = process.arch === "arm64" ? "windows-x64" : "windows-arm64"
  const crossNodePty = nodePtyPackage(crossTarget)

  try {
    process.env.OPENCODE_TARGET = crossTarget
    const result = await load("build")

    if (!result.config.main) throw new Error("Missing main-process build configuration")

    const config = await new MainConfigFactory(
      result.config.main,
      { configFile: false, mode: "production" },
      { root: import.meta.dirname },
    ).build()

    config.build = { ...config.build, minify: false, write: false }
    config.logLevel = "silent"
    const output = await build(config)

    const chunks = (Array.isArray(output) ? output : [output]).flatMap((item) =>
      "output" in item ? item.output.filter((entry) => entry.type === "chunk") : [],
    )

    expect(chunks.length).toBeGreaterThan(0)
    // Resource resolution must not depend on which lazy entry owns DesktopPaths.
    expect(chunks.every((chunk) => !chunk.fileName.includes("/"))).toBe(true)
    const imports = chunks.flatMap((chunk) => [...chunk.imports, ...chunk.dynamicImports])
    const modules = chunks.flatMap((chunk) => Object.keys(chunk.modules))

    for (const name of bundled) {
      expect(imports.filter((id) => id === name || id.startsWith(`${name}/`))).toEqual([])
      expect(modules.some((id) => id.includes(`/node_modules/${name}/`))).toBe(true)
    }

    const effect = modules.filter((id) => id.includes("/node_modules/effect/"))
    expect(new Set(effect.map((id) => id.split("/node_modules/effect/")[0])).size).toBe(1)
    expect(new Set(effect).size).toBe(effect.length)
    expect(imports).toContain("electron")
    expect(imports).toContain("node:sqlite")
    expect(chunks.some((chunk) => chunk.dynamicImports.includes("@zip.js/zip.js"))).toBe(true)
    expect(imports).toContain(crossNodePty)
    expect(imports).not.toContain(`@lydell/node-pty-${process.platform}-${process.arch}`)
    expect(modules.some((id) => id.includes("/node_modules/msgpackr"))).toBe(false)
    expect(chunks.some((chunk) => chunk.code.includes("msgpackr"))).toBe(false)
  } finally {
    delete process.env.OPENCODE_TARGET

    if (previousTarget !== undefined) process.env.OPENCODE_TARGET = previousTarget
  }
}, 30_000)


const enabledProfile = {
  OPENCODE_ENTERPRISE: "1",
  OPENCODE_ENTERPRISE_MODELS: JSON.stringify([
    { id: "company-code", name: "Company Code", baseURL: "https://llm.corp.example/v1" },
    { id: "company-fast", name: "Company Fast", baseURL: "https://fast.corp.example/v1" },
  ]),
  OPENCODE_ENTERPRISE_DEFAULT_MODEL_ID: "company-code",
  OPENCODE_ENTERPRISE_DEFAULTS_VERSION: "pilot-1",
  OPENCODE_ENTERPRISE_GUIDE_VERSION: "chai-1",
  OPENCODE_ENTERPRISE_CATALOG_VERSION: "catalog-1",
}

function evaluateConfig(env: Record<string, string | undefined> = {}) {
  const result = Bun.spawnSync(
    [
      "node",
      "--input-type=module",
      "--eval",
      `
        import { loadConfigFromFile } from "electron-vite"
        const loaded = await loadConfigFromFile(
          { command: "build", mode: "production" },
          "./electron.vite.config.ts",
        )
        process.stdout.write(JSON.stringify({
          main: loaded.config.main?.define,
          renderer: loaded.config.renderer?.define,
        }))
      `,
    ],
    {
      cwd: import.meta.dirname,
      env: {
        ...process.env,
        OPENCODE_ENTERPRISE: "0",
        OPENCODE_ENTERPRISE_MODELS: "",
        OPENCODE_ENTERPRISE_DEFAULT_MODEL_ID: "",
        OPENCODE_ENTERPRISE_DEFAULTS_VERSION: "",
        OPENCODE_ENTERPRISE_GUIDE_VERSION: "",
        OPENCODE_ENTERPRISE_CATALOG_VERSION: "",
        OPENCODE_ENTERPRISE_ALLOWED_ORIGINS: "",
        ...env,
      },
    },
  )

  const stdout = new TextDecoder().decode(result.stdout)
  const output = { exitCode: result.exitCode, stderr: new TextDecoder().decode(result.stderr) }

  if (!stdout) return output
  // SAFETY: The fixture prints only the main and renderer define maps as JSON.
  const defines = JSON.parse(stdout) as Record<"main" | "renderer", Record<string, string>>

  return { ...output, defines }
}

describe("enterprise Vite configuration", () => {
  test("loads ordinary configuration through Electron Vite's Node loader", () => {
    expect(evaluateConfig().exitCode).toBe(0)
  })

  test("defines enterprise versions for main and renderer", () => {
    expect(evaluateConfig(enabledProfile)).toMatchObject({
      exitCode: 0,
      defines: {
        main: {
          "import.meta.env.OPENCODE_ENTERPRISE_DEFAULTS_VERSION": JSON.stringify("pilot-1"),
          "import.meta.env.OPENCODE_ENTERPRISE_GUIDE_VERSION": JSON.stringify("chai-1"),
          "import.meta.env.OPENCODE_ENTERPRISE_CATALOG_VERSION": JSON.stringify("catalog-1"),
        },
        renderer: {
          "import.meta.env.OPENCODE_ENTERPRISE_DEFAULTS_VERSION": JSON.stringify("pilot-1"),
          "import.meta.env.OPENCODE_ENTERPRISE_GUIDE_VERSION": JSON.stringify("chai-1"),
          "import.meta.env.OPENCODE_ENTERPRISE_CATALOG_VERSION": JSON.stringify("catalog-1"),
        },
      },
    })
  })

  test.each([
    ["blank", ""],
    ["omitted", undefined],
  ])("defines an explicit empty Enterprise catalog with %s default for main and renderer", (_name, defaultModelID) => {
    expect(
      evaluateConfig({
        ...enabledProfile,
        OPENCODE_ENTERPRISE_MODELS: "[]",
        OPENCODE_ENTERPRISE_DEFAULT_MODEL_ID: defaultModelID,
      }),
    ).toMatchObject({
      exitCode: 0,
      defines: {
        main: {
          "import.meta.env.OPENCODE_ENTERPRISE_MODELS": JSON.stringify("[]"),
          "import.meta.env.OPENCODE_ENTERPRISE_DEFAULT_MODEL_ID": JSON.stringify(""),
        },
        renderer: {
          "import.meta.env.OPENCODE_ENTERPRISE_MODELS": JSON.stringify("[]"),
          "import.meta.env.OPENCODE_ENTERPRISE_DEFAULT_MODEL_ID": JSON.stringify(""),
        },
      },
    })
  })

  test("rejects a credentialed model URL before producing defines", () => {
    const result = evaluateConfig({
      ...enabledProfile,
      OPENCODE_ENTERPRISE_MODELS: JSON.stringify([
        { id: "company-code", name: "Company Code", baseURL: "https://user:secret@llm.corp.example/v1" },
      ]),
    })

    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain("OPENCODE_ENTERPRISE_MODELS model URLs must not contain credentials")
  })

  test("rejects a credentialed allowed origin before producing defines", () => {
    const result = evaluateConfig({
      ...enabledProfile,
      OPENCODE_ENTERPRISE_ALLOWED_ORIGINS: "https://user:secret@llm-dr.corp.example",
    })

    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain("OPENCODE_ENTERPRISE_ALLOWED_ORIGINS must not contain credentials")
  })
})
