export function useLegacyChaiKey(configured: string | undefined, pinned: string | undefined): boolean {
  if (!configured || !pinned || !URL.canParse(configured) || !URL.canParse(pinned)) return false
  const endpoint = new URL(configured)
  const target = new URL(pinned)

  const allowed = (url: URL) =>
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    (url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))

  return allowed(endpoint) && allowed(target) && endpoint.href.replace(/\/+$/, "") === target.href.replace(/\/+$/, "")
}
