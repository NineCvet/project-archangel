param(
  [ValidateSet('BASE','B0','L1','L2','L3','V1','V2','V3','V4','C1','A1','A2','O1','S1','D1')]
  [string[]] $Variants = @('BASE','B0','L1','L2','L3','V1','V2','V3','V4','C1','A1','A2','O1','S1','D1'),
  [ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9-]*$')]
  [string] $OutputBatch,
  [switch] $SkipChecks,
  [switch] $UseExistingStage,
  [switch] $StageOnly
)

$ErrorActionPreference = 'Stop'
$sourceRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$workspaceRoot = (Resolve-Path (Join-Path $sourceRoot '..\..')).Path
$stageRoot = [System.IO.Path]::GetFullPath((Join-Path $workspaceRoot 'a'))
$workspacePrefix = $workspaceRoot.TrimEnd('\') + '\'
if (-not $stageRoot.StartsWith($workspacePrefix, [System.StringComparison]::OrdinalIgnoreCase) -or
    [System.IO.Path]::GetFileName($stageRoot) -ne 'a') {
  throw "Refusing to mirror project outside the intended short-path staging folder: $stageRoot"
}

$javaHome = 'C:\Program Files\Android\openjdk\jdk-21.0.8'
$sdkRoot = Join-Path $sourceRoot '.android-sdk'
$env:JAVA_HOME = $javaHome
$env:ANDROID_HOME = $sdkRoot
$env:ANDROID_SDK_ROOT = $sdkRoot
$env:NODE_ENV = 'production'
$env:ARCHANGEL_BUILD_REVISION = $OutputBatch
$env:Path = (Join-Path $javaHome 'bin') + ';' + $env:Path
$buildTools = Join-Path $sdkRoot 'build-tools\35.0.0'
$zipalign = Join-Path $buildTools 'zipalign.exe'
$apksigner = Join-Path $buildTools 'apksigner.bat'
$aapt = Join-Path $buildTools 'aapt.exe'
foreach ($path in @($javaHome, $sdkRoot, $zipalign, $apksigner, $aapt)) {
  if (-not (Test-Path -LiteralPath $path)) { throw "Missing Android build prerequisite: $path" }
}

if (-not $SkipChecks) {
  Push-Location $sourceRoot
  try {
    & npm run typecheck
    if ($LASTEXITCODE -ne 0) { throw 'TypeScript check failed.' }
    & npm run lint
    if ($LASTEXITCODE -ne 0) { throw 'Lint failed.' }
    & npm run test:ci
    if ($LASTEXITCODE -ne 0) { throw 'Unit tests failed.' }
    & npm run test:node
    if ($LASTEXITCODE -ne 0) { throw 'Node tests failed.' }
  } finally { Pop-Location }
}

if (-not $UseExistingStage) {
  Write-Host "Mirroring source to short Android build path: $stageRoot"
  $excluded = @(
    (Join-Path $sourceRoot '.android-sdk'), (Join-Path $sourceRoot '.expo'),
    (Join-Path $sourceRoot '.jest-cache'), (Join-Path $sourceRoot '.npm-cache'),
    (Join-Path $sourceRoot 'apk_builds'),
    (Join-Path $sourceRoot 'android\app\build'), (Join-Path $sourceRoot 'android\build'),
    (Join-Path $sourceRoot 'android\.gradle'), (Join-Path $sourceRoot 'node_modules\.cache')
  )
  & robocopy $sourceRoot $stageRoot /MIR /XX /MT:16 /R:1 /W:1 /NFL /NDL /NJH /NJS /NP /NS /NC /XD $excluded | Out-Null
  if ($LASTEXITCODE -gt 7) { throw "Source mirror failed with Robocopy exit code $LASTEXITCODE" }
} elseif (-not (Test-Path -LiteralPath (Join-Path $stageRoot 'android\gradlew.bat'))) {
  throw "The staged project is missing at $stageRoot"
}
if ($StageOnly) { Write-Host 'Staging complete.'; return }

$sdkForProperties = $sdkRoot.Replace('\', '/')
Set-Content -LiteralPath (Join-Path $stageRoot 'android\local.properties') -Value "sdk.dir=$sdkForProperties" -NoNewline
$gradlew = Join-Path $stageRoot 'android\gradlew.bat'
$unsigned = Join-Path $stageRoot 'android\app\build\outputs\apk\release\app-release-unsigned.apk'
$keystore = Join-Path $stageRoot 'android\app\debug.keystore'
$outputDir = Join-Path $sourceRoot 'apk_builds'
if ($OutputBatch) { $outputDir = Join-Path $outputDir $OutputBatch }
New-Item -ItemType Directory -Path $outputDir -Force | Out-Null
$manifestPath = Join-Path $outputDir 'build-manifest.json'
$manifest = if (Test-Path -LiteralPath $manifestPath) {
  @(Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json)
} else { @() }

foreach ($variant in $Variants) {
  $env:EXPO_PUBLIC_ARCHANGEL_VARIANT = $variant
  Write-Host "Building Archangel $variant for arm64-v8a..."
  Push-Location (Join-Path $stageRoot 'android')
  try {
    & $gradlew :app:assembleRelease '-PreactNativeArchitectures=arm64-v8a' '-Pexpo.useLegacyPackaging=true' `
      "-ParchangelVariant=$variant" '--max-workers=2' '-Dorg.gradle.jvmargs=-Xmx4096m -XX:MaxMetaspaceSize=768m -Dfile.encoding=UTF-8' `
      --offline --quiet
    if ($LASTEXITCODE -ne 0) { throw "Gradle failed for $variant" }
  } finally { Pop-Location }
  if (-not (Test-Path -LiteralPath $unsigned)) { throw "Unsigned APK missing for $variant" }
  $manifestDump = & $aapt dump xmltree $unsigned AndroidManifest.xml
  if ($LASTEXITCODE -ne 0 -or -not ($manifestDump -match 'android:extractNativeLibs\(0x010104ea\)=\(type 0x12\)0xffffffff')) {
    throw "APK does not extract Android native libraries for $variant."
  }

  $fileName = "Archangel-1.1.1-$variant-arm64-test.apk"
  $buildId = (@('1.1.1', $variant, $OutputBatch) | Where-Object { $_ }) -join '-'
  $aligned = Join-Path $outputDir "Archangel-1.1.1-$variant-arm64-aligned.apk"
  $signed = Join-Path $outputDir $fileName
  & $zipalign -f 4 $unsigned $aligned
  if ($LASTEXITCODE -ne 0) { throw "zipalign failed for $variant" }
  & $apksigner sign --ks $keystore --ks-pass pass:android --key-pass pass:android --ks-key-alias androiddebugkey --out $signed $aligned
  if ($LASTEXITCODE -ne 0) { throw "APK signing failed for $variant" }
  Remove-Item -LiteralPath $aligned
  & $apksigner verify $signed
  if ($LASTEXITCODE -ne 0) { throw "APK signature verification failed for $variant" }
  $badgingLines = & $aapt dump badging $signed
  $badging = ($badgingLines | Select-String -Pattern '^package:' | Select-Object -First 1).Line
  $labelLine = ($badgingLines | Select-String -Pattern '^application-label:' | Select-Object -First 1).Line
  $expectedPackage = if ($variant -eq 'BASE') { 'com.multimodalapp' } else { "com.multimodalapp.exp.$($variant.ToLowerInvariant())" }
  if ($badging -notmatch "name='$([regex]::Escape($expectedPackage))'") {
    throw "APK package ID mismatch for $variant`: $badging"
  }
  $expectedVersion = if ($variant -eq 'BASE') { '1.1.1' } else { "1.1.1-$variant" }
  $expectedLabel = if ($variant -eq 'BASE') { 'Archangel' } else { "Archangel $variant" }
  if ($badging -notmatch "versionName='$([regex]::Escape($expectedVersion))'" -or
      $labelLine -ne "application-label:'$expectedLabel'") {
    throw "APK version or label mismatch for $variant`: $badging; $labelLine"
  }
  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $signed).Hash.ToLowerInvariant()
  $bytes = (Get-Item -LiteralPath $signed).Length
  $manifest = @($manifest | Where-Object { $_.variant -ne $variant })
  $manifest += [pscustomobject]@{ variant = $variant; packageId = $expectedPackage; version = '1.1.1';
    buildId = $buildId; abi = 'arm64-v8a'; bytes = $bytes; sha256 = $hash; file = $fileName; builtAt = (Get-Date).ToUniversalTime().ToString('o') }
  $manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $manifestPath
  Write-Host "Verified $fileName ($bytes bytes, SHA-256 $hash)"
}

& node (Join-Path $sourceRoot 'scripts\enrich-build-manifest.mjs') $manifestPath
if ($LASTEXITCODE -ne 0) { throw 'Could not enrich the signed APK manifest.' }
Write-Host "Finished $($Variants.Count) signed APKs in $outputDir"
