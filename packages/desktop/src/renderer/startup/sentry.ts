import pkg from "../../../package.json"
import { ENTERPRISE_ENABLED } from "../../enterprise"

export function desktopVersion() {
  return import.meta.env.OPENCODE_VERSION ?? pkg.version
}

export async function initializeSentry(version: string) {
  if (ENTERPRISE_ENABLED || !import.meta.env.VITE_SENTRY_DSN) return
  const { init } = await import("@sentry/solid")
  init({
    dsn: import.meta.env.VITE_SENTRY_DSN,
    environment: import.meta.env.VITE_SENTRY_ENVIRONMENT ?? import.meta.env.MODE,
    release: import.meta.env.VITE_SENTRY_RELEASE ?? `desktop@${version}`,
    initialScope: {
      tags: {
        platform: "desktop",
      },
    },
    integrations: (integrations) =>
      integrations.filter(
        (integration) =>
          integration.name !== "Breadcrumbs" &&
          !(
            import.meta.env.VITE_OPENCODE_CHANNEL === "prod" &&
            (integration.name === "GlobalHandlers" ||
              integration.name === "BrowserApiErrors" ||
              integration.name === "BrowserSession")
          ),
      ),
  })
}
