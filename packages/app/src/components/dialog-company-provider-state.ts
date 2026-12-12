import { isObject, isString } from "effect/Predicate"
import type {
  CredentialReplacement,
  EnterpriseProvider,
  EnterpriseProviderCatalogView,
  EnterpriseProviderModel,
} from "@/runtime/platform/platform"

export type CompanyProviderDiagnosticResult = {
  ok: boolean
  checks: {
    basic: "pass" | "fail" | "skipped"
    streaming: "pass" | "fail" | "skipped"
    toolCall: "pass" | "fail" | "skipped"
  }
  failure?: { kind: string; message: string }
}

export type CompanyProviderAction = "save" | "clear" | "diagnose" | "delete" | "default" | undefined

export type EnterpriseProviderFormMode = { type: "create" } | { type: "edit"; providerID: string }

export type EnterpriseProviderFormInput = {
  mode: EnterpriseProviderFormMode
  providerID: string
  baseURL: string
  models: EnterpriseProviderModel[]
  existingProviderIDs: Set<string>
}

export type EnterpriseProviderFormResult = {
  providerID: string
  baseURL: string
  models: EnterpriseProviderModel[]
  error?: string
}

export type ProviderCredentialMode = "preserve" | "replace" | "clear"

export type ProviderCredentialIntent =
  | { mode: "preserve" }
  | { mode: "clear" }
  | { mode: "replace"; credentials: CredentialReplacement; error?: undefined }
  | { mode: "replace"; error: string; credentials?: undefined }

export type EnterpriseDeleteConfirmation =
  | { type: "provider"; providerID: string }
  | { type: "model"; providerID: string; modelID: string }

export const COMPANY_PROVIDER_FAILURE_MESSAGE =
  "Enterprise provider connection test failed. Check the server and try again."

export function validateEnterpriseProviderForm(input: EnterpriseProviderFormInput): EnterpriseProviderFormResult {
  const providerID = (input.mode.type === "edit" ? input.mode.providerID : input.providerID).trim()
  const baseURL = input.baseURL.trim()
  const models = input.models.map((model) => ({ id: model.id.trim() }))
  const value = { providerID, baseURL, models }

  if (!providerID) return { ...value, error: "Provider ID is required" }

  if (!baseURL) return { ...value, error: "Base URL is required" }

  if (
    input.mode.type === "create" &&
    [...input.existingProviderIDs].some((id) => id.toLowerCase() === providerID.toLowerCase())
  )
    return { ...value, error: "Provider ID already exists" }

  const url = URL.parse(baseURL)

  if (!url || (url.protocol !== "http:" && url.protocol !== "https:"))
    return { ...value, error: "Base URL must use http or https" }

  if (url.username || url.password || url.search || url.hash)
    return { ...value, error: "Base URL cannot include credentials, query parameters, or fragments" }

  if (models.some((model) => !model.id)) return { ...value, error: "Model ID is required" }

  if (new Set(models.map((model) => model.id.toLowerCase())).size !== models.length)
    return { ...value, error: "Model IDs must be unique" }

  return value
}

export function providerCredentialIntent(
  mode: ProviderCredentialMode,
  apiKey: string,
  headers: { key: string; value: string }[],
): ProviderCredentialIntent {
  if (mode === "preserve") return { mode }

  if (mode === "clear") return { mode }

  const complete = headers.filter((header) => header.key.trim() || header.value.trim())

  if (complete.some((header) => !header.key.trim() || !header.value.trim()))
    return { mode, error: "Secret headers require a name and value" }
  const keys = complete.map((header) => header.key.trim().toLowerCase())

  if (new Set(keys).size !== keys.length) return { mode, error: "Secret header names must be unique" }
  const secret = apiKey.trim()
  const headersByName = Object.fromEntries(complete.map((header) => [header.key.trim(), header.value.trim()]))

  return { mode, credentials: secret ? { apiKey: secret, headers: headersByName } : { headers: headersByName } }
}

export async function applyEnterpriseProviderUpdate<T>(input: {
  providerID: string
  baseURL: string
  credentials: { mode: "preserve" } | { mode: "clear" } | { mode: "replace"; credentials: CredentialReplacement }
  updateProvider: (value: {
    providerID: string
    baseURL: string
    credentials?: CredentialReplacement
    clearCredentials?: true
  }) => Promise<T>
  mutate: (value: T) => void
}) {
  const request = { providerID: input.providerID, baseURL: input.baseURL }

  const update = () => {
    if (input.credentials.mode === "replace") return input.updateProvider({ ...request, credentials: input.credentials.credentials })

    if (input.credentials.mode === "clear") return input.updateProvider({ ...request, clearCredentials: true })

    return input.updateProvider(request)
  }

  const updated = await update()
  input.mutate(updated)

  return updated
}

export function enterpriseProviderFailureKey(cause: unknown) {
  const code =
    isObject(cause) && isString(cause.code)
      ? cause.code
      : cause instanceof Error
        ? cause.message
        : String(cause)

  if (code.includes("restart_failed_recovery_failed")) return "settings.skills.error.recoveryFailed" as const

  if (code.includes("restart_failed_rolled_back")) return "settings.skills.error.rolledBack" as const

  return "common.requestFailed" as const
}

export function enterpriseProviderPresentation(
  catalog: EnterpriseProviderCatalogView,
  provider: EnterpriseProviderCatalogView["providers"][number],
) {
  const model = provider.models.find(
    (item) => catalog.default?.providerID === provider.id && item.id === catalog.default.modelID,
  )

  return {
    modelCount: `${provider.models.length} ${provider.models.length === 1 ? "model" : "models"}`,
    credentials: provider.credentials.errorCode
      ? "Credentials must be re-entered"
      : provider.credentials.configured
        ? "Credentials configured"
        : "Credentials not configured",
    defaultModel: model?.id,
    isDefaultProvider: Boolean(model),
  }
}

export function enterpriseDeleteConfirmation(type: "provider", providerID: string): EnterpriseDeleteConfirmation
export function enterpriseDeleteConfirmation(
  type: "model",
  providerID: string,
  modelID: string,
): EnterpriseDeleteConfirmation
export function enterpriseDeleteConfirmation(type: "provider" | "model", providerID: string, modelID?: string) {
  if (type === "provider") return { type, providerID }

  return { type, providerID, modelID: modelID ?? "" }
}

export function companyProviderCanStart(action: CompanyProviderAction, ready: boolean) {
  return action === undefined && ready
}

export async function diagnoseCompanyProvider<T>(
  list: (signal: AbortSignal) => Promise<{ data: readonly { providerID: string; id: string }[] }>,
  diagnose: (input: { providerID: string; modelID: string; checkToolCall: boolean }) => Promise<T>,
  providerID: string,
  modelID: string,
) {
  // A restarted sidecar can answer requests before its enterprise plugin publishes the catalog.
  const controller = new AbortController()
  const deadline = Promise.withResolvers<void>()

  const timeout = setTimeout(() => {
    deadline.resolve()
    controller.abort()
  }, 10_000)

  try {
    for (let delay = 100; !controller.signal.aborted; delay = Math.min(1_000, delay * 2)) {
      const catalog = await Promise.race([list(controller.signal), deadline.promise]).catch(() => undefined)

      if (!catalog || catalog.data.some((model) => model.providerID === providerID && model.id === modelID)) break
      const next = Promise.withResolvers<void>()
      const timer = setTimeout(next.resolve, delay)
      await Promise.race([next.promise, deadline.promise])
      clearTimeout(timer)
    }
  } finally {
    clearTimeout(timeout)
  }

  // Only the diagnostic can report the actual failure, including an unavailable model.
  return diagnose({ providerID, modelID, checkToolCall: true })
}

export function companyProviderDiagnosticResult(
  result: CompanyProviderDiagnosticResult | undefined,
  failureMessage: string,
) {
  return (
    result ?? {
      ok: false,
      checks: { basic: "fail", streaming: "skipped", toolCall: "skipped" },
      failure: { kind: "connection", message: failureMessage },
    }
  )
}

export function providerFormFromCatalog(provider: EnterpriseProvider): EnterpriseProviderFormResult {
  return {
    providerID: provider.id,
    baseURL: provider.baseURL,
    models: provider.models.map((model) => ({ ...model })),
  }
}

const providerMessageKeys = {
  "Enterprise provider connection test failed. Check the server and try again.": "enterprise.provider.message.enterpriseProviderConnectionTestFailedCheckTheServerAndTryAgain",
  "Provider ID is required": "enterprise.provider.message.providerIDIsRequired",
  "Provider name is required": "enterprise.provider.message.providerNameIsRequired",
  "Base URL is required": "enterprise.provider.message.baseURLIsRequired",
  "Provider ID already exists": "enterprise.provider.message.providerIDAlreadyExists",
  "Base URL must use http or https": "enterprise.provider.message.baseURLMustUseHttpOrHttps",
  "Base URL cannot include credentials, query parameters, or fragments": "enterprise.provider.message.baseURLCannotIncludeCredentialsQueryParametersOrFragments",
  "Model ID is required": "enterprise.provider.message.modelIDIsRequired",
  "Model name is required": "enterprise.provider.message.modelNameIsRequired",
  "Model IDs must be unique": "enterprise.provider.message.modelIDsMustBeUnique",
  "Secret headers require a name and value": "enterprise.provider.message.secretHeadersRequireANameAndValue",
  "Secret header names must be unique": "enterprise.provider.message.secretHeaderNamesMustBeUnique",
  "Credentials must be re-entered": "enterprise.provider.message.credentialsMustBeReentered",
  "Credentials configured": "enterprise.provider.message.credentialsConfigured",
  "Credentials not configured": "enterprise.provider.message.credentialsNotConfigured"
} as const

export function enterpriseProviderMessageKey(message: string) {
  // SAFETY: Unmapped provider messages fall back to the generic failure key.
  return providerMessageKeys[message as keyof typeof providerMessageKeys] ?? "common.requestFailed"
}
