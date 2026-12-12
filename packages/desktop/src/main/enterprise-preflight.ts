import { isObject, isString } from "effect/Predicate"
import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { EnterpriseProfile } from "../enterprise-profile"
import { verifyEnterpriseSkillPacks } from "./enterprise-skill-packs"

const resourceNames = [
  "company-guide.md",
  "models.json",
  "opencode.jsonc",
  "ripgrep/LICENSE-MIT",
  "ripgrep/UNLICENSE",
  "ripgrep/rg.exe",
  "skill-packs.json",
] as const

type ResourceName = (typeof resourceNames)[number]

export type EnterpriseManifestResources = Record<ResourceName, string>

type EnterpriseManifestProfile = {
  models: { id: string; name: string; baseURL: string }[]
  defaultModelID: string
  defaultsVersion: string
  guideVersion: string
  catalogVersion: string
  allowedOrigins: string[]
}

export type EnterpriseManifestV3 = {
  schemaVersion: 3
  appVersion: string
  defaultsVersion: string
  guideVersion: string
  catalogVersion: string
  defaultModelID: string
  modelIDs: string[]
  modelCatalogSHA256: string
  allowedOrigins: string[]
  resources: Record<ResourceName, string>
}

type ManifestInput = {
  appVersion: string
  profile: EnterpriseManifestProfile
  resources: EnterpriseManifestResources
}

export type EnterprisePreflightFailure =
  | "manifest_missing"
  | "manifest_invalid"
  | "profile_mismatch"
  | "resource_missing"
  | "resource_mismatch"

export class EnterprisePreflightError extends Error {
  constructor(
    readonly kind: EnterprisePreflightFailure,
    message: string,
  ) {
    super(message)
    this.name = "EnterprisePreflightError"
  }
}

export async function createEnterpriseManifest(input: ManifestInput): Promise<EnterpriseManifestV3> {
  const catalog = enterpriseModelCatalogIdentity(input.profile.models)

  if (!validEnterpriseModelDefault(catalog.modelIDs, input.profile.defaultModelID)) invalidManifest()

  return {
    schemaVersion: 3,
    appVersion: requireText(input.appVersion),
    defaultsVersion: requireText(input.profile.defaultsVersion),
    guideVersion: requireText(input.profile.guideVersion),
    catalogVersion: requireText(input.profile.catalogVersion),
    defaultModelID: input.profile.defaultModelID,
    modelIDs: catalog.modelIDs,
    modelCatalogSHA256: catalog.sha256,
    allowedOrigins: normalizeOrigins(input.profile.allowedOrigins),
    // SAFETY: Each required resource name contributes one digest to this map.
    resources: Object.fromEntries(
      await Promise.all(
        resourceNames.map(async (name) => [name, hash(await readFile(input.resources[name]))] as const),
      ),
    ) as Record<ResourceName, string>,
  }
}

export async function writeEnterpriseManifest(path: string, manifest: EnterpriseManifestV3) {
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`)
}

export async function verifyEnterpriseManifest(input: ManifestInput & { manifest: string }) {
  const raw = await readFile(input.manifest, "utf8").catch((cause: unknown) => {
    if (isMissing(cause)) {
      throw new EnterprisePreflightError("manifest_missing", "Enterprise package manifest is missing")
    }

    throw new EnterprisePreflightError("manifest_invalid", "Enterprise package manifest could not be read")
  })

  const resources = await Promise.all(
    resourceNames.map(async (name) => {
      const bytes = await readFile(input.resources[name]).catch((cause: unknown) => {
        if (isMissing(cause)) {
          throw new EnterprisePreflightError("resource_missing", "Enterprise package resource is missing")
        }

        throw new EnterprisePreflightError("resource_mismatch", "Enterprise package resource verification failed")
      })

      return [name, bytes] as const
    }),
  )

  if (resources.find(([name]) => name === "ripgrep/rg.exe")?.[1].byteLength === 0) {
    throw new EnterprisePreflightError("resource_mismatch", "Enterprise package resource verification failed")
  }

  const manifest = verifyEnterpriseManifestContents({
    manifest: raw,
    resources: {
      "company-guide.md": resources[0][1],
      "models.json": resources[1][1],
      "opencode.jsonc": resources[2][1],
      "ripgrep/LICENSE-MIT": resources[3][1],
      "ripgrep/UNLICENSE": resources[4][1],
      "ripgrep/rg.exe": resources[5][1],
      "skill-packs.json": resources[6][1],
    },
  })

  const expected = {
    appVersion: input.appVersion,
    defaultsVersion: input.profile.defaultsVersion,
    guideVersion: input.profile.guideVersion,
    catalogVersion: input.profile.catalogVersion,
    defaultModelID: input.profile.defaultModelID,
    ...enterpriseModelCatalogIdentity(input.profile.models),
    allowedOrigins: normalizeOrigins(input.profile.allowedOrigins),
  }

  if (
    manifest.appVersion !== expected.appVersion ||
    manifest.defaultsVersion !== expected.defaultsVersion ||
    manifest.guideVersion !== expected.guideVersion ||
    manifest.catalogVersion !== expected.catalogVersion ||
    manifest.defaultModelID !== expected.defaultModelID ||
    manifest.modelCatalogSHA256 !== expected.sha256 ||
    manifest.modelIDs.length !== expected.modelIDs.length ||
    manifest.modelIDs.some((modelID, index) => modelID !== expected.modelIDs[index]) ||
    manifest.allowedOrigins.length !== expected.allowedOrigins.length ||
    manifest.allowedOrigins.some((origin, index) => origin !== expected.allowedOrigins[index])
  ) {
    throw new EnterprisePreflightError("profile_mismatch", "Enterprise package profile verification failed")
  }

  return manifest
}

export function runEnterprisePreflight(input: {
  profile: EnterpriseProfile
  appVersion: string
  enterpriseDir: string
}) {
  if (!input.profile.enabled) return Promise.resolve(undefined)

  return Promise.all([
    verifyEnterpriseManifest({
      manifest: join(input.enterpriseDir, "enterprise-manifest.json"),
      appVersion: input.appVersion,
      profile: {
        models: input.profile.models,
        defaultModelID: input.profile.defaultModelID,
        defaultsVersion: input.profile.defaultsVersion,
        guideVersion: input.profile.guideVersion,
        catalogVersion: input.profile.catalogVersion,
        allowedOrigins: input.profile.allowedOrigins,
      },
      resources: {
        "opencode.jsonc": join(input.enterpriseDir, "opencode.jsonc"),
        "company-guide.md": join(input.enterpriseDir, "company-guide.md"),
        "models.json": join(input.enterpriseDir, "models.json"),
        "skill-packs.json": join(input.enterpriseDir, "skill-packs.json"),
        "ripgrep/rg.exe": join(input.enterpriseDir, "ripgrep", "rg.exe"),
        "ripgrep/LICENSE-MIT": join(input.enterpriseDir, "ripgrep", "LICENSE-MIT"),
        "ripgrep/UNLICENSE": join(input.enterpriseDir, "ripgrep", "UNLICENSE"),
      },
    }),
    verifyEnterpriseSkillPacks(input.enterpriseDir),
  ]).then(([manifest, skillPacks]) => ({ manifest, skillPacks }))
}

export function verifyEnterpriseManifestContents(input: {
  manifest: string
  resources: Record<ResourceName, Uint8Array>
}) {
  const manifest = decodeManifest(input.manifest)

  if (resourceNames.some((name) => hash(input.resources[name]) !== manifest.resources[name])) {
    throw new EnterprisePreflightError("resource_mismatch", "Enterprise package resource verification failed")
  }

  return manifest
}

function decodeManifest(raw: string): EnterpriseManifestV3 {
  const value: unknown = (() => {
    try {
      return JSON.parse(raw)
    } catch {
      throw new EnterprisePreflightError("manifest_invalid", "Enterprise package manifest is invalid")
    }
  })()

  if (!isObject(value) || !hasExactKeys(Object.keys(value), [...manifestKeys])) invalidManifest()

  if (value.schemaVersion !== 3) invalidManifest()

  if (!Array.isArray(value.allowedOrigins) || !value.allowedOrigins.every(isString))
    invalidManifest()
  const allowedOrigins = value.allowedOrigins

  if (!isObject(value.resources) || !hasExactKeys(Object.keys(value.resources), [...resourceNames])) invalidManifest()
  const resources = value.resources

  if (
    !isText(value.appVersion) ||
    !isText(value.defaultsVersion) ||
    !isText(value.guideVersion) ||
    !isText(value.catalogVersion) ||
    !isString(value.defaultModelID) ||
    value.defaultModelID.trim() !== value.defaultModelID ||
    !Array.isArray(value.modelIDs) ||
    !value.modelIDs.every(isText) ||
    new Set(value.modelIDs).size !== value.modelIDs.length ||
    !isHash(value.modelCatalogSHA256) ||
    resourceNames.some((name) => !isString(resources[name]) || !/^[a-f0-9]{64}$/.test(resources[name]))
  ) {
    invalidManifest()
  }

  const origins = normalizeOrigins(allowedOrigins)

  if (origins.length !== allowedOrigins.length || origins.some((origin, index) => origin !== allowedOrigins[index])) {
    invalidManifest()
  }

  const modelIDs = value.modelIDs

  if (
    !validEnterpriseModelDefault(modelIDs, value.defaultModelID) ||
    modelIDs.some((modelID, index) => modelID !== [...modelIDs].sort()[index])
  ) {
    invalidManifest()
  }

  return {
    schemaVersion: 3,
    appVersion: value.appVersion,
    defaultsVersion: value.defaultsVersion,
    guideVersion: value.guideVersion,
    catalogVersion: value.catalogVersion,
    defaultModelID: value.defaultModelID,
    modelIDs,
    modelCatalogSHA256: value.modelCatalogSHA256,
    allowedOrigins,
    // SAFETY: Exact resource keys and all SHA-256 digests were checked above.
    resources: resources as EnterpriseManifestV3["resources"],
  }
}

const manifestKeys = [
  "allowedOrigins",
  "appVersion",
  "catalogVersion",
  "defaultsVersion",
  "guideVersion",
  "defaultModelID",
  "modelCatalogSHA256",
  "modelIDs",
  "resources",
  "schemaVersion",
] as const

function normalizeOrigins(origins: string[]) {
  const normalized = origins.map((value) => {
    const url = new URL(value)

    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username ||
      url.password ||
      url.href !== `${url.origin}/`
    ) {
      throw new EnterprisePreflightError("manifest_invalid", "Enterprise package manifest is invalid")
    }

    return url.origin
  })

  return Array.from(new Set(normalized)).sort()
}

function requireText(value: string) {
  if (!value || value.trim() !== value) throw new EnterprisePreflightError("manifest_invalid", "Enterprise package manifest is invalid")

  return value
}

export function validEnterpriseModelDefault(modelIDs: string[], defaultModelID: string) {
  if (modelIDs.length === 0) return defaultModelID === ""

  return defaultModelID.length > 0 && defaultModelID.trim() === defaultModelID && modelIDs.includes(defaultModelID)
}

function isText(value: unknown): value is string {
  return isString(value) && value.trim() === value && value.length > 0
}

function hash(value: Uint8Array) {
  return createHash("sha256").update(value).digest("hex")
}

export function enterpriseModelCatalogIdentity(models: { id: string; name: string; baseURL: string }[]) {
  const normalized = models
    .map((model) => ({
      id: requireText(model.id),
      name: requireText(model.name),
      baseURL: requireModelURL(model.baseURL),
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  const modelIDs = normalized.map((model) => model.id)

  if (new Set(modelIDs).size !== modelIDs.length) {
    throw new EnterprisePreflightError("manifest_invalid", "Enterprise package manifest is invalid")
  }

  return { modelIDs, sha256: hash(Buffer.from(JSON.stringify(normalized))) }
}

function requireModelURL(value: string) {
  const text = requireText(value)

  const url = (() => {
    try {
      return new URL(text)
    } catch {
      throw new EnterprisePreflightError("manifest_invalid", "Enterprise package manifest is invalid")
    }
  })()

  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    /[?#]/.test(text)
  ) {
    throw new EnterprisePreflightError("manifest_invalid", "Enterprise package manifest is invalid")
  }

  return url.toString()
}

function isHash(value: unknown): value is string {
  return isString(value) && /^[a-f0-9]{64}$/.test(value)
}


function hasExactKeys(names: string[], keys: string[]) {
  const actual = names.sort()
  const expected = keys.sort()

  return actual.length === expected.length && actual.every((key, index) => key === expected[index])
}

function invalidManifest(): never {
  throw new EnterprisePreflightError("manifest_invalid", "Enterprise package manifest is invalid")
}

function isMissing(cause: unknown) {
  return isObject(cause) && "code" in cause && cause.code === "ENOENT"
}
