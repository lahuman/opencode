import { expect, test } from "bun:test"
import { mkdir, mkdtemp, rename, rm, symlink } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"

import {
  createEnterpriseSkillPackController,
  openEnterpriseSkillPackSource,
  resolveEnterpriseSkillPackState,
  skillPackTreeHash,
  verifyEnterpriseSkillPacks,
} from "./enterprise-skill-packs"

test("verifies deterministic pack trees and resolves persisted defaults", async () => {
  await using fixture = await skillPackFixture()
  const verified = await verifyEnterpriseSkillPacks(fixture.root)

  expect(verified.packs.map((pack) => [pack.id, pack.members, pack.root])).toEqual([
    [
      "analyze-codebase",
      ["analyze-codebase"],
      join(fixture.root, "skill-packs/analyze-codebase/skills"),
    ],
    [
      "debug-problems",
      ["debug-problems"],
      join(fixture.root, "skill-packs/debug-problems/skills"),
    ],
  ])
  expect(
    resolveEnterpriseSkillPackState(verified.packs, { "analyze-codebase": false, removed: true }),
  ).toEqual({
    "analyze-codebase": false,
    "debug-problems": false,
  })
})

test("rejects tampered trees, added files, missing licenses, and duplicate member names", async () => {
  await using fixture = await skillPackFixture()
  await Bun.write(
    join(fixture.root, "skill-packs/analyze-codebase/skills/analyze-codebase/SKILL.md"),
    skill("analyze-codebase", "changed"),
  )
  await expect(verifyEnterpriseSkillPacks(fixture.root)).rejects.toThrow("Enterprise skill pack verification failed")

  await using added = await skillPackFixture()
  await Bun.write(join(added.root, "skill-packs/analyze-codebase/unlisted.txt"), "extra")
  await expect(verifyEnterpriseSkillPacks(added.root)).rejects.toThrow("Enterprise skill pack verification failed")

  await using missing = await skillPackFixture()
  await rm(join(missing.root, "skill-packs/debug-problems/LICENSE"))
  await expect(verifyEnterpriseSkillPacks(missing.root)).rejects.toThrow("Enterprise skill pack verification failed")

  await using duplicate = await skillPackFixture({ debugMember: "analyze-codebase" })
  await expect(verifyEnterpriseSkillPacks(duplicate.root)).rejects.toThrow("Enterprise skill pack verification failed")
})

test("rejects a pack directory linked outside the enterprise resources", async () => {
  await using fixture = await skillPackFixture()
  await using outside = await temporaryDirectory("enterprise-skill-packs-outside-")
  const pack = join(fixture.root, "skill-packs/analyze-codebase")
  const target = join(outside.root, "analyze-codebase")
  await rename(pack, target)
  await symlink(target, pack, process.platform === "win32" ? "junction" : "dir")

  await expect(verifyEnterpriseSkillPacks(fixture.root)).rejects.toThrow("Enterprise skill pack verification failed")
})

test("persists a toggle, restarts the sidecar, and rolls back state when restart fails", async () => {
  await using fixture = await skillPackFixture()
  const verified = await verifyEnterpriseSkillPacks(fixture.root)
  let stored: Record<string, boolean> | undefined
  const writes: Record<string, boolean>[] = []
  const restarts: string[][] = []

  const controller = createEnterpriseSkillPackController({
    packs: verified.packs,
    read: () => stored,
    write: (value) => {
      stored = value
      writes.push(value)
    },
    restart: async (paths) => {
      restarts.push(paths)
    },
  })

  await controller.setEnabled("debug-problems", true)
  expect(stored).toEqual({ "analyze-codebase": true, "debug-problems": true })
  // SAFETY: Deliberately send a malformed IPC value to exercise the runtime rejection.
    await expect(controller.setEnabled("debug-problems", "enabled" as never)).rejects.toThrow(
    "Enterprise skill pack update is invalid",
  )
  expect(restarts).toEqual([
    [
      join(fixture.root, "skill-packs/analyze-codebase/skills"),
      join(fixture.root, "skill-packs/debug-problems/skills"),
    ],
  ])

  const failing = createEnterpriseSkillPackController({
    packs: verified.packs,
    read: () => stored,
    write: (value) => {
      stored = value
      writes.push(value)
    },
    restart: async () => {
      if (writes.length === 2) throw new Error("new state failed")
    },
  })

  await expect(failing.setEnabled("analyze-codebase", false)).rejects.toMatchObject({
    code: "restart_failed_rolled_back",
  })
  expect(stored).toEqual({ "analyze-codebase": true, "debug-problems": true })
})

test("reports recovery failure when both the changed and restored sidecar fail", async () => {
  await using fixture = await skillPackFixture()
  const verified = await verifyEnterpriseSkillPacks(fixture.root)
  let stored = { "analyze-codebase": true, "debug-problems": false }

  const controller = createEnterpriseSkillPackController({
    packs: verified.packs,
    read: () => stored,
    write: (value) => {
      stored = value
    },
    restart: async () => {
      throw new Error("restart failed")
    },
  })

  await expect(controller.setEnabled("analyze-codebase", false)).rejects.toMatchObject({
    code: "restart_failed_recovery_failed",
  })
  expect(stored).toEqual({ "analyze-codebase": true, "debug-problems": false })
})

test("opens only the repository belonging to a verified pack ID", async () => {
  await using fixture = await skillPackFixture()
  const verified = await verifyEnterpriseSkillPacks(fixture.root)
  const opened: string[] = []

  await openEnterpriseSkillPackSource(verified.packs, "analyze-codebase", (repository) =>
    opened.push(repository),
  )
  await expect(openEnterpriseSkillPackSource(verified.packs, "unknown", () => undefined)).rejects.toThrow(
    "Enterprise skill pack is unavailable",
  )
  expect(opened).toEqual(["https://github.com/anomalyco/opencode"])
})

test("ships an empty skill catalog without bundled skill files", async () => {
  const enterprise = join(import.meta.dir, "../../resources/enterprise")
  const verified = await verifyEnterpriseSkillPacks(enterprise)

  expect(verified.packs).toEqual([])
  expect(await Array.fromAsync(new Bun.Glob("skill-packs/**/*").scan({ cwd: enterprise, onlyFiles: true }))).toEqual([])
})

async function skillPackFixture(input: { debugMember?: string } = {}) {
  const root = await mkdtemp(join(tmpdir(), "enterprise-skill-packs-"))

  const packs = [
    {
      id: "analyze-codebase",
      displayName: "Codebase Analysis",
      description: "Use company context.",
      version: "1.0.0",
      repository: "https://github.com/anomalyco/opencode",
      defaultEnabled: true,
      member: "analyze-codebase",
    },
    {
      id: "debug-problems",
      displayName: "Problem Debugging",
      description: "Use offline sources.",
      version: "1.0.0",
      repository: "https://github.com/anomalyco/opencode",
      defaultEnabled: false,
      member: input.debugMember ?? "debug-problems",
    },
  ]

  for (const pack of packs) {
    await mkdir(join(root, `skill-packs/${pack.id}/skills/${pack.member}`), { recursive: true })
    await Bun.write(join(root, `skill-packs/${pack.id}/skills/${pack.member}/SKILL.md`), skill(pack.member))
    await Bun.write(join(root, `skill-packs/${pack.id}/LICENSE`), "MIT License\n")
  }

  const catalog = {
    schemaVersion: 1,
    packs: await Promise.all(
      packs.map(async (pack) => ({
        id: pack.id,
        displayName: pack.displayName,
        description: pack.description,
        version: pack.version,
        repository: pack.repository,
        defaultEnabled: pack.defaultEnabled,
        root: `skill-packs/${pack.id}/skills`,
        members: [pack.member],
        license: `skill-packs/${pack.id}/LICENSE`,
        treeSHA256: await skillPackTreeHash(join(root, `skill-packs/${pack.id}`)),
      })),
    ),
  }

  await Bun.write(join(root, "skill-packs.json"), `${JSON.stringify(catalog, null, 2)}\n`)

  return {
    root,
    [Symbol.asyncDispose]: () => rm(root, { recursive: true, force: true }),
  }
}

async function temporaryDirectory(prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix))

  return {
    root,
    [Symbol.asyncDispose]: () => rm(root, { recursive: true, force: true }),
  }
}

function skill(name: string, body = "Instructions") {
  return `---\nname: ${name}\ndescription: Test skill.\n---\n\n# ${name}\n\n${body}\n`
}
