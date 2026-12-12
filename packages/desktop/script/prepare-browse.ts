import { $ } from "bun"
import { copyFile, cp, mkdir, mkdtemp, rename } from "node:fs/promises"
import path from "node:path"

const revision = "196ff200874e29f9b571d7ccef8b7d2e37bea760"

const integrity = "WJPtt9DzANLfpQ7+jBLsuk4gA8rbzHuH7lAVBG+9o+rmlH33jZ/9mEaMUciEWeHAtYkcWSSCFjszJPkEV6IcdA=="

export async function prepareBrowse() {
  const cache = path.resolve(import.meta.dir, "../../../.cache")
  await mkdir(cache, { recursive: true })
  const repo = path.join(cache, "chai-browse-source")

  if (!(await Bun.file(path.join(repo, ".git/HEAD")).exists())) {
    await $`git init ${repo}`
  }

  if ((await $`git -C ${repo} cat-file -t ${revision}`.quiet().nothrow()).exitCode) {
    await $`git -C ${repo} fetch --depth=1 https://github.com/anomalyco/browse.git ${revision}`
  }

  const work = await mkdtemp(path.join(cache, "browse-build-"))
  const output = path.join(work, "payload")
  await mkdir(output)
  await $`git -C ${repo} archive --format=tar --output=${path.join(work, "source.tar")} ${revision}`
  await $`tar -xf source.tar`.cwd(work)
  const archive = path.join(cache, "opencode-browse-windows-x64-0.4.0.tgz")

  if (!(await Bun.file(archive).exists())) {
    await $`npm pack @opencode/browse-windows-x64@0.4.0 --ignore-scripts --silent`.cwd(cache)
  }

  if (new Bun.CryptoHasher("sha512").update(await Bun.file(archive).bytes()).digest("base64") !== integrity) {
    throw new Error("Browse Windows package integrity mismatch")
  }

  await $`tar -xf ${archive} package/bin/browse.exe package/LICENSE`.cwd(work)
  await rename(path.join(work, "package/bin/browse.exe"), path.join(output, "browse.exe"))
  await copyFile(path.join(work, "LICENSE"), path.join(output, "LICENSE"))
  await copyFile(path.join(work, "package/LICENSE"), path.join(output, "CLI-LICENSE"))
  await cp(path.join(import.meta.dir, "browse"), output, { recursive: true })

  // Replace the web installer before bundling so its commands never ship in the offline extension.
  await copyFile(path.join(output, "guide.html"), path.join(work, "onboarding.html"))
  const status = path.join(work, "src/status")
  await Bun.write(path.join(status, "install.ts"), 'export const installCommand = "pair.cmd"\n')
  const describe = path.join(status, "describe.ts")
  await Bun.write(
    describe,
    (await Bun.file(describe).text())
      .replace(
        /if \(state.status === "incompatible" && state.skew === "update-cli"\)[\s\S]*?(?=if \(state.status === "unpaired"\))/,
        'if (state.status === "incompatible") return "Use the extension and browse.exe from the same approved CHAI ZIP, reload the extension and reconnect."\n  ',
      )
      .replace("Run the install command from the setup page", "Run pair.cmd in CHAI resources/browse"),
  )
  const form = path.join(status, "relay-form.tsx")
  await Bun.write(
    form,
    (await Bun.file(form).text()).replace(
      /On the agent's computer[^"]+/,
      "Use the local relay and the code printed by pair.cmd.",
    ),
  )
  const settings = path.join(work, "src/status/settings.tsx")
  const source = await Bun.file(settings).text()
  await Bun.write(
    settings,
    source
      .replace(
        /The relay runs on this computer[^"]+/,
        "Run pair.cmd in CHAI resources/browse. Keep the local relay address and enter the one-time code here.",
      )
      .replace(/<Show when=\{state\(\)\?\.update\}>[\s\S]*?<\/Show>/, "")
      .replace(/<Show when=\{selfUpdatingInstall[\s\S]*?<\/Show>/, ""),
  )
  const protocol = path.join(work, "src/shared/protocol.ts")
  await Bun.write(
    protocol,
    (await Bun.file(protocol).text()).replace(
      /if \(update\.updateCommand\?\.trim\(\)\)[\s\S]*?\n\}/,
      'return "Contact your CHAI administrator for offline updates"\n}',
    ),
  )
  await $`bun install --frozen-lockfile --ignore-scripts`.cwd(work)
  await $`bun run build`.cwd(work).env({ ...process.env, OPENCODE_BROWSER_TEST_HOOKS: "0" })
  await rename(path.join(work, "dist"), path.join(output, "extension"))

  for await (const file of new Bun.Glob("**/*.{js,html}").scan(output)) {
    const content = await Bun.file(path.join(output, file)).text()

    if (/opencode\.ai\/browse\/install|(?:npx|npm install -g) @opencode\/browse/.test(content)) {
      throw new Error(`Online Browse installer in ${file}`)
    }
  }

  const target = path.resolve(import.meta.dir, "../resources/browse")
  await rename(target, path.join(work, "previous")).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
  })
  await rename(output, target)
}

if (import.meta.main) await prepareBrowse()
