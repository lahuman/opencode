import { expect, test } from "bun:test"
import { createEffect, createRoot } from "solid-js"
import { fixture } from "./model-selection-harness"

test("Desktop defaults a new draft to Build without replacing an explicit Plan draft", async () => {
  const f = fixture({ platform: "desktop" })
  f.set("route", "id", undefined)
  const { local } = f.mount()
  await ready(local.session.ready)
  expect(local.agent.current()?.name).toBe("build")
  local.agent.set("plan")
  expect(local.agent.current()?.name).toBe("plan")
  local.session.reset()
  expect(local.agent.current()?.name).toBe("build")
})

function ready(check: () => boolean) {
  return new Promise<void>((resolve) =>
    createRoot((dispose) =>
      createEffect(() => {
        if (!check()) return
        dispose()
        resolve()
      }),
    ),
  )
}
