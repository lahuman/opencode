import { $ } from "bun"

const base = (await $`git merge-base HEAD origin/dev`.text()).trim()
const counts = (await $`git rev-list --left-right --count HEAD...origin/dev`.text()).trim().split(/\s+/)
const incoming = await $`git diff --name-only --no-renames -z ${base} origin/dev`.text()
const paths = incoming.split("\0").filter(Boolean)
const local = new Set((await $`git diff --name-only --no-renames -z ${base}`.text()).split("\0"))
const overlap = paths.filter((path) => local.has(path))

console.log(`CHAI ahead ${counts[0]}, dev ahead ${counts[1]}, incoming files ${paths.length}, shared paths ${overlap.length}`)
for (const path of process.argv.includes("--all") ? overlap : overlap.slice(0, 10)) console.log(path)

const plan = "packages/core/src/plugin/plan.ts"
await $`git ls-files --error-unmatch ${plan}`.quiet()
const diff = await $`git diff --quiet ${base} -- ${plan}`.nothrow()
if (diff.exitCode > 1) throw new Error("Cannot compare Plan with merge base")
const catalog = await Bun.file("packages/desktop/resources/enterprise/skill-packs.json").json()
const empty = Array.isArray(catalog.packs) && catalog.packs.length === 0
console.log(`Plan vs merge base: ${diff.exitCode ? "changed" : "same"}, skill catalog: ${empty ? "empty" : "review"}`)
if (diff.exitCode || !empty) process.exitCode = 1
