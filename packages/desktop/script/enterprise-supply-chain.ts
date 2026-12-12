import type { Schema } from "effect"
import { isString } from "effect/Predicate"
import { readdir } from "node:fs/promises"
import path from "node:path"
import { ENTERPRISE_RIPGREP_URL, ENTERPRISE_RIPGREP_VERSION } from "./prepare-enterprise-ripgrep"

type Lockfile = { packages?: Record<string, Schema.Json> }

export async function writeEnterpriseSupplyChain(input: {
  archive: string
  appVersion: string
  builtAt: Date
  lockfile?: string
  nodeModules?: string
  ripgrepDir?: string
}) {
  const root = path.resolve(import.meta.dir, "../../..")
  const lockfile: Lockfile = Bun.JSONC.parse(await Bun.file(input.lockfile ?? path.join(root, "bun.lock")).text())

  const dependencies = Object.values(lockfile.packages ?? {})
    .flatMap((entry) => {
      if (!Array.isArray(entry) || !isString(entry[0])) return []
      const separator = entry[0].lastIndexOf("@")

      if (separator <= 0) return []
      const name = entry[0].slice(0, separator)
      const version = entry[0].slice(separator + 1)

      if (!name || !version || name.includes("..")) return []

      return [{ name, version }]
    })
    .filter(
      (dependency, index, all) =>
        all.findIndex((item) => item.name === dependency.name && item.version === dependency.version) === index,
    )
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))

  const modules = input.nodeModules ?? path.join(root, "node_modules")

  const notices = await Promise.all(
    dependencies.map(async (dependency) => {
      const directory = path.join(modules, ...dependency.name.split("/"))

      const metadata = await Bun.file(path.join(directory, "package.json"))
        .json<{ license?: unknown }>()
        .catch(() => undefined)

      const license = isString(metadata?.license) ? metadata.license : "NOASSERTION"
      const names = await readdir(directory).catch(() => [])
      const files = names.filter((name) => /^(licen[cs]e|copying|notice)(\.|$)/i.test(name)).sort()

      const texts = await Promise.all(
        files.map((name) =>
          Bun.file(path.join(directory, name))
            .text()
            .catch(() => ""),
        ),
      )

      return {
        ...dependency,
        license,
        text: texts.filter(Boolean).join("\n\n"),
      }
    }),
  )

  const sbom = input.archive.replace(/\.zip$/, ".sbom.cdx.json")
  const licenses = input.archive.replace(/\.zip$/, ".third-party-licenses.txt")
  const ripgrepDir = input.ripgrepDir ?? path.join(root, "packages", "desktop", "resources", "enterprise", "ripgrep")

  const ripgrepLicenses = await Promise.all(
    ["LICENSE-MIT", "UNLICENSE"].map((name) => Bun.file(path.join(ripgrepDir, name)).text()),
  )

  await Bun.write(
    sbom,
    `${JSON.stringify(
      {
        bomFormat: "CycloneDX",
        specVersion: "1.6",
        version: 1,
        metadata: {
          timestamp: input.builtAt.toISOString(),
          component: { type: "application", name: "CHAI", version: input.appVersion },
        },
        components: [
          ...notices.map((dependency) => {
            const purl = `pkg:npm/${dependency.name.startsWith("@") ? `%40${dependency.name.slice(1)}` : dependency.name}@${dependency.version}`

            const component = {
              type: "library",
              "bom-ref": purl,
              name: dependency.name,
              version: dependency.version,
              purl,
              }

            if (dependency.license === "NOASSERTION") return component

            return { ...component, licenses: [{ expression: dependency.license }] }
          }),
          {
            type: "application",
            "bom-ref": `pkg:generic/ripgrep@${ENTERPRISE_RIPGREP_VERSION}`,
            name: "ripgrep",
            version: ENTERPRISE_RIPGREP_VERSION,
            purl: `pkg:generic/ripgrep@${ENTERPRISE_RIPGREP_VERSION}`,
            licenses: [{ expression: "MIT OR Unlicense" }],
            externalReferences: [{ type: "distribution", url: ENTERPRISE_RIPGREP_URL }],
          },
          {
            type: "application",
            "bom-ref": "pkg:github/anomalyco/browse@0.4.0",
            name: "OpenCode Browse",
            version: "0.4.0",
            licenses: [{ expression: "MIT" }],
            externalReferences: [{ type: "vcs", url: "https://github.com/anomalyco/browse" }],
          },
        ],
      },
      null,
      2,
    )}\n`,
  )
  await Bun.write(
    licenses,
    `CHAI third-party licenses\nGenerated: ${input.builtAt.toISOString()}\n\n${notices
      .map(
        (dependency) =>
          `${dependency.name}@${dependency.version}\nDeclared license: ${dependency.license}\n${dependency.text || "License text unavailable in the local dependency installation."}`,
      )
      .join(
        "\n\n---\n\n",
      )}\n\n---\n\nOpenCode Browse 0.4.0 (extension and Windows x64 CLI)\nMIT License, Copyright (c) 2025 opencode\nSee resources/browse/LICENSE and CLI-LICENSE.\n\n---\n\nripgrep@${ENTERPRISE_RIPGREP_VERSION}\nOfficial source: ${ENTERPRISE_RIPGREP_URL}\nDeclared license: MIT OR Unlicense\n${ripgrepLicenses.join("\n\n")}\n`,
  )

  return { sbom, licenses }
}
