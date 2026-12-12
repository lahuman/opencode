import { posix, win32 } from "node:path"
import { ENTERPRISE_DESKTOP_IDENTITY } from "../enterprise-profile"

export function resolveDesktopUserDataPath(input: {
  platform: NodeJS.Platform
  enterprise: boolean
  appId: string
  localAppData?: string
  appData: () => string
}) {
  if (input.enterprise && input.platform === "win32") {
    if (!input.localAppData) {
      throw new Error(`LOCALAPPDATA is required for ${ENTERPRISE_DESKTOP_IDENTITY.name} on Windows`)
    }

    return win32.join(input.localAppData, ENTERPRISE_DESKTOP_IDENTITY.appId)
  }

  if (input.platform === "win32") return win32.join(input.appData(), input.appId)

  return posix.join(input.appData(), input.appId)
}
