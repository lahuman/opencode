# Checks the distributable without running or extracting it.
param(
  [Parameter(Mandatory)][string]$Archive,
  [switch]$PassThru
)
$ErrorActionPreference = 'Stop'
$zipPath = (Resolve-Path -LiteralPath $Archive).Path
$zipName = [IO.Path]::GetFileName($zipPath)
$sidecar = (Get-Content -LiteralPath "$zipPath.sha256" -Raw).TrimEnd()
if ($sidecar -notmatch '^([0-9A-Fa-f]{64}) {2}([^/\\\r\n]+)$' -or $Matches[2] -cne $zipName) {
  throw 'Invalid SHA-256 sidecar or archive name mismatch.'
}
$expected = $Matches[1]
$actual = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($expected -ine $actual) { throw 'CHAI archive SHA-256 does not match.' }

$required = @(
  'CHAI.exe', 'CHAI.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md',
  'resources/chai-rune.exe', 'resources/chai-store.exe', 'resources/opencode-cli.exe',
  'resources/enterprise/models.json', 'resources/enterprise/opencode.jsonc',
  'resources/enterprise/providers.json', 'resources/browse/browse.exe',
  'resources/browse/extension/manifest.json'
)
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($zipPath)
try {
  $entries = [Collections.Generic.Dictionary[string,IO.Compression.ZipArchiveEntry]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach ($entry in $zip.Entries) {
    $name = $entry.FullName.TrimEnd('/')
    if (!$name -or $name -match '[:\\\x00-\x1f]|(^|/)\.{1,2}(/|$)|//|^/' -or
        $name -match '(?i)^data(/|$)') {
      throw "Unexpected archive path: $name"
    }
    if ($entries.ContainsKey($name)) { throw "Duplicate Windows path: $name" }
    $entries.Add($name, $entry)
  }
  foreach ($name in $required) {
    if (!$entries.ContainsKey($name) -or $entries[$name].Length -le 0) { throw "Missing or empty release file: $name" }
  }
  $providers = $entries['resources/enterprise/providers.json']
  if ($providers.Length -gt 1024) { throw 'Unexpected provider seed size.' }
  $reader = [IO.StreamReader]::new($providers.Open())
  try { $seed = $reader.ReadToEnd() | ConvertFrom-Json -AsHashtable } finally { $reader.Dispose() }
  if ($seed -isnot [Collections.IDictionary] -or $seed.Count -ne 2 -or $seed.schemaVersion -ne 1 -or
      $seed.providers -isnot [array] -or $seed.providers.Count -ne 0) {
    throw 'The portable seed must contain only schema version 1 and an empty provider array.'
  }
  $count = $entries.Count
} finally { $zip.Dispose() }

if ($PassThru) {
  [pscustomobject]@{ Archive = $zipPath; Sha256 = $actual; Entries = $count }
} else {
  Write-Output "SHA-256 and $count archive entries verified: $zipName"
}
