import { enterpriseEnvironment, parseEnterpriseProfile, type EnterpriseProfile } from "./enterprise-profile"

export { enterpriseEnvironment, parseEnterpriseProfile }

export type { EnterpriseProfile } from "./enterprise-profile"

export const ENTERPRISE_PROFILE = parseEnterpriseProfile({
  OPENCODE_ENTERPRISE: import.meta.env.OPENCODE_ENTERPRISE,
  OPENCODE_ENTERPRISE_MODELS: import.meta.env.OPENCODE_ENTERPRISE_MODELS,
  OPENCODE_ENTERPRISE_DEFAULT_MODEL_ID: import.meta.env.OPENCODE_ENTERPRISE_DEFAULT_MODEL_ID,
  OPENCODE_ENTERPRISE_DEFAULTS_VERSION: import.meta.env.OPENCODE_ENTERPRISE_DEFAULTS_VERSION,
  OPENCODE_ENTERPRISE_GUIDE_VERSION: import.meta.env.OPENCODE_ENTERPRISE_GUIDE_VERSION,
  OPENCODE_ENTERPRISE_CATALOG_VERSION: import.meta.env.OPENCODE_ENTERPRISE_CATALOG_VERSION,
  OPENCODE_ENTERPRISE_ALLOWED_ORIGINS: import.meta.env.OPENCODE_ENTERPRISE_ALLOWED_ORIGINS,
})

export const ENTERPRISE_ENABLED = ENTERPRISE_PROFILE.enabled

export function enterpriseTelemetryEnabled(profile: { enabled: boolean }, dsn?: string) {
  return !profile.enabled && Boolean(dsn)
}

export function enterpriseURLAllowed(profile: EnterpriseProfile, input: string | URL) {
  if (!profile.enabled) return true
  const url = parseURL(input)

  if (!url) return false

  if (url.username || url.password) return false

  if (url.protocol !== "http:" && url.protocol !== "https:") return false

  if (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]") return true

  return profile.allowedOrigins.includes(url.origin)
}

export function enterpriseRendererRequestAllowed(
  profile: EnterpriseProfile,
  input: string | URL,
  devRendererURL?: string | URL,
) {
  if (!profile.enabled) return true
  const url = parseURL(input)

  if (!url) return false

  if (url.username || url.password) return false

  if (url.protocol === "ws:" || url.protocol === "wss:") {
    if (url.protocol === "ws:" && isLoopback(url) && isAuthenticatedPtyWebSocket(url)) return true
    const renderer = devRendererURL ? parseURL(devRendererURL) : undefined

    if (!renderer || renderer.username || renderer.password) return false

    if (renderer.protocol !== (url.protocol === "ws:" ? "http:" : "https:")) return false

    if (!isLoopback(url)) return false

    return url.hostname === renderer.hostname && url.port === renderer.port
  }

  if (url.protocol === "opencode:") return url.host === "app"

  if (url.protocol === "oc:") return url.host === "renderer" || url.host === "extensions"

  if (url.protocol === "data:" || url.protocol === "blob:") return true

  return enterpriseURLAllowed(profile, url)
}

export function enterpriseURLOrigin(input: string | URL) {
  return parseURL(input)?.origin ?? "<invalid>"
}

export function createEnterpriseURLHandler<T>(profile: EnterpriseProfile, handler: (url: string) => T) {
  return (url: string) => {
    if (!enterpriseURLAllowed(profile, url)) return undefined

    return handler(url)
  }
}

export function createEnterpriseRendererNetwork(
  profile: EnterpriseProfile,
  input: { openLink: (url: string) => void; fetch: typeof fetch },
) {
  // Call browser fetch without making the options object its receiver.
  const fetch = input.fetch

  const fetcher: typeof fetch = (request, init) => {
    const url = request instanceof Request ? request.url : request

    if (!enterpriseURLAllowed(profile, url)) {
      return Promise.reject(new Error(`Enterprise offline policy blocked ${enterpriseURLOrigin(url)}`))
    }

    if (request instanceof Request) return fetch(request)

    return fetch(request, init)
  }

  return {
    openLink: createEnterpriseURLHandler(profile, input.openLink),
    fetch: fetcher,
  }
}

export function desktopNotificationOptions(profile: EnterpriseProfile, body: string, rendererURL: string) {
  if (profile.enabled) return { body }

  return {
    body,
    icon: new URL("./favicon-96x96-v3.png", rendererURL).toString(),
  }
}

function parseURL(input: string | URL) {
  try {
    return new URL(input)
  } catch {
    return undefined
  }
}

export function enterpriseContentSecurityPolicy(profile: EnterpriseProfile) {
  if (!profile.enabled) return undefined
  const loopback = ["localhost", "127.0.0.1", "[::1]"]

  return [
    ["default-src", "'none'"],
    ["script-src", "'self'", "'wasm-unsafe-eval'"],
    ["style-src", "'self'", "'unsafe-inline'"],
    ["font-src", "'self'", "data:"],
    ["img-src", "'self'", "data:", "blob:"],
    ["media-src", "'self'", "data:", "blob:"],
    ["worker-src", "'self'", "blob:"],
    ["manifest-src", "'none'"],
    [
      "connect-src",
      "'self'",
      "data:",
      "blob:",
      ...["http", "https", "ws", "wss"].flatMap((scheme) => loopback.map((host) => `${scheme}://${host}:*`)),
      ...profile.allowedOrigins.filter((origin) => !new URL(origin).hostname.includes("*")),
    ],
    ["object-src", "'none'"],
    ["base-uri", "'none'"],
    ["frame-src", "'none'"],
    ["frame-ancestors", "'none'"],
    ["form-action", "'none'"],
  ]
    .map((directive) => directive.join(" "))
    .join("; ")
}

function isLoopback(url: URL) {
  return url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]"
}

function isAuthenticatedPtyWebSocket(url: URL) {
  if (/^\/api\/experimental\/persistent-pty\/pty[\w-]+\/connect$/.test(url.pathname)) {
    return Boolean(url.searchParams.get("ticket")?.trim())
  }

  if (!/^\/pty\/pty[^/]*\/connect$/.test(url.pathname)) return false

  return Boolean(url.searchParams.get("ticket") || url.searchParams.get("auth_token"))
}
