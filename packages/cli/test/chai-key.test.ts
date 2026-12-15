import { expect, test } from "bun:test"
import { useLegacyChaiKey } from "../script/chai-key"

test("passes the legacy key only to the explicitly pinned API root", () => {
  const original = "https://gateway.example.test/v1"
  expect(useLegacyChaiKey(original, original + "/")).toBe(true)
  expect(useLegacyChaiKey(original, undefined)).toBe(false)
  expect(useLegacyChaiKey(undefined, original)).toBe(false)
  expect(useLegacyChaiKey("https://other.example.test/v1", original)).toBe(false)
  expect(useLegacyChaiKey("https://gateway.example.test:8443/v1", original)).toBe(false)
  expect(useLegacyChaiKey("https://gateway.example.test/v2", original)).toBe(false)
})

test("does not send the legacy key to plaintext or URL-embedded credentials", () => {
  for (const url of [
    "http://gateway.example.test/v1",
    "https://user:pass@gateway.example.test/v1",
    "https://gateway.example.test/v1?query=y",
    "https://gateway.example.test/v1#part",
  ]) {
    expect(useLegacyChaiKey(url, url)).toBe(false)
  }
  const local = "http://127.0.0.1:17501/v1"
  expect(useLegacyChaiKey(local, local)).toBe(true)
})
