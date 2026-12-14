# Run from packages/desktop with Rust, MSVC, Windows SDK and Bun on PATH.
param([switch]$ReuseBuild)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot/..
$env:OPENCODE_RUNE_WINDOW_TITLE = "CHAI"
$env:OPENCODE_ENTERPRISE = "1"
$env:OPENCODE_VERSION = "2.5.2"
$env:OPENCODE_CHANNEL = "latest"
$env:MODELS_DEV_API_JSON = (Resolve-Path resources/enterprise/models.json).Path
$env:CARGO_PROFILE_DEV_DEBUG = '0'
$env:CARGO_INCREMENTAL = '0'
if (!$ReuseBuild) {
  cargo build --locked -j 4 -p opencode-desktop --bin opencode-desktop
  if ($LASTEXITCODE) { throw "Rune build failed" }
  bun script/prepare-browse.ts
  if ($LASTEXITCODE) { throw "Browse build failed" }
  bun --cwd ../cli script/build.ts --single --skip-web-ui --skip-install
  if ($LASTEXITCODE) { throw "CLI build failed" }
}
$stage = (New-Item -ItemType Directory -Path "../../.cache/chai-$([guid]::NewGuid())").FullName
$res = (New-Item -ItemType Directory -Path "$stage/resources").FullName
bun build --compile --windows-hide-console ../cli/script/chai-launch.ts --outfile "$stage/CHAI.exe"
if ($LASTEXITCODE) { throw "Launcher build failed" }
Copy-Item target/debug/opencode-desktop.exe "$res/chai-rune.exe"
Copy-Item ../cli/dist/cli-windows-x64/bin/opencode.exe "$res/opencode-cli.exe"
Copy-Item resources/browse $res -Recurse
New-Item -ItemType Directory -Path "$res/enterprise" | Out-Null
Copy-Item resources/enterprise/opencode.jsonc,resources/enterprise/models.json "$res/enterprise"
'{"schemaVersion":1,"providers":[]}' | Set-Content "$res/enterprise/providers.json" -Encoding utf8NoBOM
Copy-Item resources/enterprise/rune.md "$stage/CHAI.md"
Copy-Item LICENSE,THIRD_PARTY_NOTICES.md $stage
New-Item -ItemType Directory -Path dist -Force | Out-Null
$zip = "$PWD/dist/chai-rune-$env:OPENCODE_VERSION-win-x64.zip"
if (Test-Path $zip) { throw "Archive already exists. Back it up first." }
[IO.Compression.ZipFile]::CreateFromDirectory($stage,$zip)
$hash = (Get-FileHash $zip).Hash.ToLowerInvariant()
"$hash  $([IO.Path]::GetFileName($zip))" | Set-Content "$zip.sha256" -Encoding ascii
Write-Output "$zip $hash"
