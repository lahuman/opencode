# Run from packages/desktop with Rust, MSVC, Windows SDK and Bun on PATH.
param(
  [switch]$ReuseBuild,
  [string]$OutputDirectory
)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot/..
$env:OPENCODE_RUNE_WINDOW_TITLE = "CHAI"
$env:OPENCODE_ENTERPRISE = "1"
$env:OPENCODE_VERSION = "2.5.3"
$env:OPENCODE_RUNE_VERSION = $env:OPENCODE_VERSION
$env:OPENCODE_CHANNEL = "latest"
$env:MODELS_DEV_API_JSON = (Resolve-Path resources/enterprise/models.json).Path
$env:CARGO_PROFILE_RELEASE_QUICK_OPT_LEVEL = "1"
$env:CARGO_INCREMENTAL = '0'
if ($ReuseBuild -and !$OutputDirectory) {
  throw 'Use -OutputDirectory for a candidate made with -ReuseBuild (not a release build).'
}
if (!$OutputDirectory) { $OutputDirectory = Join-Path $PWD.Path 'dist' }
$output = (New-Item -ItemType Directory -Path $OutputDirectory -Force).FullName
$zipName = "chai-rune-$env:OPENCODE_VERSION-win-x64.zip"
$zip = Join-Path $output $zipName
if ((Test-Path -LiteralPath $zip) -or (Test-Path -LiteralPath "$zip.sha256")) {
  throw "Archive or sidecar already exists. Pick a new output directory."
}
if (!$ReuseBuild) {
  cargo build --locked --profile release-quick --no-default-features -j 1 -p opencode-desktop --bin opencode-desktop
  if ($LASTEXITCODE) { throw "Rune build failed" }
  bun script/prepare-browse.ts
  if ($LASTEXITCODE) { throw "Browse build failed" }
  bun --cwd ../cli script/build.ts --single --skip-web-ui --skip-install
  if ($LASTEXITCODE) { throw "CLI build failed" }
}
$native = Get-Item -LiteralPath target/release-quick/opencode-desktop.exe
$v = $native.VersionInfo
if ($v.ProductName -cne 'CHAI' -or "$($v.FileMajorPart).$($v.FileMinorPart).$($v.FileBuildPart)" -ne $env:OPENCODE_VERSION) {
  throw "The Rune binary is not the CHAI $env:OPENCODE_VERSION build. Rebuild it before packaging."
}
$stage = (New-Item -ItemType Directory -Path "../../.cache/chai-$([guid]::NewGuid())").FullName
$res = (New-Item -ItemType Directory -Path "$stage/resources").FullName
$compiler="$env:windir/Microsoft.NET/Framework64/v4.0.30319/csc.exe"
& $compiler /nologo /target:winexe /optimize+ /codepage:65001 /reference:System.Security.dll,System.Net.Http.dll,System.Web.Extensions.dll /out:"$res\chai-store.exe" script\chai\Settings.cs
if ($LASTEXITCODE) { throw "CHAI settings build failed" }
bun build --compile --windows-hide-console --windows-icon=script/chai/chai.ico --windows-title=CHAI ../cli/script/chai-launch.ts --outfile "$stage/CHAI.exe"
if ($LASTEXITCODE) { throw "Launcher build failed" }
Copy-Item -LiteralPath $native.FullName -Destination "$res/chai-rune.exe"
Copy-Item ../cli/dist/cli-windows-x64/bin/opencode.exe "$res/opencode-cli.exe"
Copy-Item resources/browse $res -Recurse
New-Item -ItemType Directory -Path "$res/enterprise" | Out-Null
Copy-Item resources/enterprise/opencode.jsonc,resources/enterprise/models.json "$res/enterprise"
'{"schemaVersion":1,"providers":[]}' | Set-Content "$res/enterprise/providers.json" -Encoding utf8NoBOM
Copy-Item resources/enterprise/rune.md "$stage/CHAI.md"
Copy-Item LICENSE,THIRD_PARTY_NOTICES.md $stage
Add-Type -AssemblyName System.IO.Compression.FileSystem
$pending = (New-Item -ItemType Directory -Path (Join-Path $output ".chai-pending-$([guid]::NewGuid())")).FullName
$pendingZip = Join-Path $pending $zipName
[IO.Compression.ZipFile]::CreateFromDirectory($stage,$pendingZip)
$hash = (Get-FileHash -LiteralPath $pendingZip -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  $zipName" | Set-Content -LiteralPath "$pendingZip.sha256" -Encoding ascii
& "$PSScriptRoot/chai-verify.ps1" -Archive $pendingZip
[IO.File]::Move("$pendingZip.sha256", "$zip.sha256")
try { [IO.File]::Move($pendingZip, $zip) } catch {
  [IO.File]::Move("$zip.sha256", "$pendingZip.sha256")
  throw
}
Remove-Item -LiteralPath $pending
Write-Output "$zip $hash"
