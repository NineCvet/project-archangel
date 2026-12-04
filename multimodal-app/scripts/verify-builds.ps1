param(
  [string] $MinBuiltAtUtc,
  [ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9-]*$')]
  [string] $OutputBatch,
  [ValidateSet('BASE','B0','L1','L2','L3','V1','V2','V3','V4','C1','A1','A2','O1','S1','D1')]
  [string[]] $Variants = @('BASE','B0','L1','L2','L3','V1','V2','V3','V4','C1','A1','A2','O1','S1','D1')
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Assert-Valid([bool] $Condition, [string] $Message) {
  if (-not $Condition) { throw $Message }
}

function Assert-ModelFiles([object[]] $Files, [string] $Context) {
  foreach ($modelFile in $Files) {
    Assert-Valid ($null -ne $modelFile) "$Context contains a null model file."
    foreach ($field in @('modelId', 'name', 'bytes', 'url', 'sha256')) {
      Assert-Valid ($modelFile.PSObject.Properties.Name -contains $field) "$Context is missing model file field '$field'."
    }
    Assert-Valid (-not [string]::IsNullOrWhiteSpace([string]$modelFile.modelId)) "$Context has a model file without a model ID."
    Assert-Valid (-not [string]::IsNullOrWhiteSpace([string]$modelFile.name)) "$Context has a model file without a name."
    Assert-Valid ([long]$modelFile.bytes -gt 0) "$Context has a model file without a positive byte count."
    Assert-Valid ([string]$modelFile.url -match '^https://') "$Context has a model file without an HTTPS URL."
    Assert-Valid ([string]$modelFile.sha256 -match '^[0-9a-fA-F]{64}$') "$Context has a model file without a SHA-256 hash."
  }
}

function Assert-ApkHasNativeClass([string] $Apk, [string] $ClassName) {
  $archive = [System.IO.Compression.ZipFile]::OpenRead($Apk)
  try {
    $dexEntries = @($archive.Entries | Where-Object { $_.FullName -match '^classes\d*\.dex$' })
    Assert-Valid ($dexEntries.Count -gt 0) "APK has no DEX files: $Apk"
    foreach ($entry in $dexEntries) {
      $stream = $entry.Open()
      $buffer = [System.IO.MemoryStream]::new()
      try {
        $stream.CopyTo($buffer)
        if ([Text.Encoding]::ASCII.GetString($buffer.ToArray()).Contains($ClassName)) { return }
      } finally {
        $buffer.Dispose()
        $stream.Dispose()
      }
    }
    throw "APK is missing native class $ClassName`: $Apk"
  } finally {
    $archive.Dispose()
  }
}

function Read-ApkBuildId([string] $Apk) {
  $archive = [System.IO.Compression.ZipFile]::OpenRead($Apk)
  try {
    $config = $archive.GetEntry('assets/app.config')
    Assert-Valid ($null -ne $config) "APK has no embedded Expo config: $Apk"
    $reader = [System.IO.StreamReader]::new($config.Open())
    try { return ($reader.ReadToEnd() | ConvertFrom-Json).extra.buildId } finally { $reader.Dispose() }
  } finally {
    $archive.Dispose()
  }
}

$sourceRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$outputDir = Join-Path $sourceRoot 'apk_builds'
if ($OutputBatch) { $outputDir = Join-Path $outputDir $OutputBatch }
$manifestPath = Join-Path $outputDir 'build-manifest.json'
$stageRoot = Join-Path (Resolve-Path (Join-Path $sourceRoot '..\..')).Path 'a'
$packageListPath = Join-Path $stageRoot 'android\app\build\generated\autolinking\src\main\java\com\facebook\react\PackageList.java'
$buildTools = Join-Path $sourceRoot '.android-sdk\build-tools\35.0.0'
$apksigner = Join-Path $buildTools 'apksigner.bat'
$aapt = Join-Path $buildTools 'aapt.exe'
$javaHome = if ($env:JAVA_HOME -and (Test-Path -LiteralPath (Join-Path $env:JAVA_HOME 'bin\java.exe'))) {
  $env:JAVA_HOME
} else {
  'C:\Program Files\Android\openjdk\jdk-21.0.8'
}
foreach ($path in @($outputDir, $manifestPath, $apksigner, $aapt, (Join-Path $javaHome 'bin\java.exe'))) {
  Assert-Valid (Test-Path -LiteralPath $path) "Missing verification prerequisite: $path"
}
Assert-Valid (Test-Path -LiteralPath $packageListPath) "Missing generated Android package list: $packageListPath"
$packageList = Get-Content -LiteralPath $packageListPath -Raw
Assert-Valid ($packageList -match 'import\s+com\.drpogodin\.reactnativefs\.ReactNativeFsPackage;' -and
  $packageList -match 'new\s+ReactNativeFsPackage\s*\(') 'ReactNativeFs is absent from Android autolinking; offline speech will crash at startup.'
$env:JAVA_HOME = $javaHome
$env:Path = (Join-Path $javaHome 'bin') + ';' + $env:Path

$minBuilt = $null
if ($PSBoundParameters.ContainsKey('MinBuiltAtUtc')) {
  Assert-Valid ($MinBuiltAtUtc -match '(Z|\+00:00)$') 'MinBuiltAtUtc must include an explicit UTC timezone (Z or +00:00).'
  $minBuilt = [DateTimeOffset]::Parse($MinBuiltAtUtc, [Globalization.CultureInfo]::InvariantCulture)
  Assert-Valid ($minBuilt.Offset -eq [TimeSpan]::Zero) 'MinBuiltAtUtc must be UTC.'
}

$expectedVariants = $Variants
$experimentLog = Get-Content -LiteralPath (Join-Path $sourceRoot 'lib\experimentLog.ts') -Raw
$versionMatch = [regex]::Match($experimentLog, '(?m)^\s*export\s+const\s+EXPERIMENT_EXPORT_VERSION\s*=\s*(\d+)\s*;')
Assert-Valid ($versionMatch.Success) 'Could not read EXPERIMENT_EXPORT_VERSION from lib\experimentLog.ts.'
$expectedExportVersion = [int]$versionMatch.Groups[1].Value
$jsonParameters = @{}
if ((Get-Command ConvertFrom-Json).Parameters.ContainsKey('DateKind')) {
  $jsonParameters.DateKind = 'String'
}
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json @jsonParameters
Assert-Valid ($manifest.Count -eq $expectedVariants.Count) "Expected exactly $($expectedVariants.Count) manifest entries; found $($manifest.Count)."
$actualVariants = @($manifest | ForEach-Object { [string]$_.variant } | Sort-Object)
$expectedSorted = @($expectedVariants | Sort-Object)
Assert-Valid (($actualVariants -join '|') -ceq ($expectedSorted -join '|')) "Manifest variants differ from the expected set: $($actualVariants -join ', ')."

$expectedFiles = @($expectedVariants | ForEach-Object { "Archangel-1.1.1-$_-arm64-test.apk" } | Sort-Object)
$actualFiles = @(Get-ChildItem -LiteralPath $outputDir -Filter 'Archangel-1.1.1-*-arm64-test.apk' -File |
  ForEach-Object { $_.Name } | Sort-Object)
Assert-Valid (($actualFiles -join '|') -ceq ($expectedFiles -join '|')) "APK filenames differ from the expected set: $($actualFiles -join ', ')."

foreach ($entry in $manifest) {
  $variant = [string]$entry.variant
  $context = "Manifest entry $variant"
  foreach ($field in @('packageId', 'version', 'abi', 'bytes', 'sha256', 'file', 'builtAt',
      'name', 'architecture', 'hypothesis', 'minAdvisedRamGb', 'requiredModelFiles',
      'requiredModelDownloadBytes', 'selectableModelIds', 'selectableModelFiles',
      'defaultModelDownloadBytes', 'optionalSpeechDownloads', 'knownLimits',
      'testChecklist', 'exportFormatVersion', 'phoneValidated')) {
    Assert-Valid ($entry.PSObject.Properties.Name -contains $field) "$context is missing '$field' (manifest enrichment incomplete)."
  }

  $expectedPackage = if ($variant -eq 'BASE') { 'com.multimodalapp' } else { "com.multimodalapp.exp.$($variant.ToLowerInvariant())" }
  $expectedVersionName = if ($variant -eq 'BASE') { '1.1.1' } else { "1.1.1-$variant" }
  $expectedLabel = if ($variant -eq 'BASE') { 'Archangel' } else { "Archangel $variant" }
  $expectedFile = "Archangel-1.1.1-$variant-arm64-test.apk"
  Assert-Valid ([string]$entry.packageId -ceq $expectedPackage) "$context has the wrong package ID."
  Assert-Valid ([string]$entry.version -ceq '1.1.1') "$context has the wrong base version."
  Assert-Valid ([string]$entry.abi -ceq 'arm64-v8a') "$context has the wrong ABI."
  Assert-Valid ([string]$entry.file -ceq $expectedFile) "$context has the wrong APK filename."
  Assert-Valid ([string]$entry.name -ceq $expectedLabel) "$context has the wrong app name."
  Assert-Valid ([string]$entry.sha256 -match '^[0-9a-fA-F]{64}$') "$context has an invalid SHA-256 value."
  Assert-Valid ([long]$entry.bytes -gt 0) "$context has no APK byte count."

  Assert-Valid ([string]$entry.builtAt -match '(Z|\+00:00)$') "$context builtAt must include a UTC timezone."
  $builtAt = [DateTimeOffset]::Parse([string]$entry.builtAt, [Globalization.CultureInfo]::InvariantCulture)
  Assert-Valid ($builtAt.Offset -eq [TimeSpan]::Zero) "$context builtAt is not UTC."
  if ($null -ne $minBuilt) {
    Assert-Valid ($builtAt -gt $minBuilt) "$context was built at $builtAt, not after $minBuilt."
  }

  Assert-Valid (-not [string]::IsNullOrWhiteSpace([string]$entry.architecture)) "$context has no architecture."
  Assert-Valid (-not [string]::IsNullOrWhiteSpace([string]$entry.hypothesis)) "$context has no hypothesis."
  Assert-Valid ([int]$entry.minAdvisedRamGb -gt 0) "$context has no minimum advised RAM."
  Assert-Valid ($entry.requiredModelFiles -is [array]) "$context requiredModelFiles must be an array."
  Assert-Valid ($entry.selectableModelFiles -is [array]) "$context selectableModelFiles must be an array."
  Assert-Valid ($entry.selectableModelIds -is [array]) "$context selectableModelIds must be an array."
  Assert-Valid ($entry.optionalSpeechDownloads -is [array] -and $entry.optionalSpeechDownloads.Count -gt 0) "$context has no optional speech download data."
  Assert-Valid ($entry.testChecklist -is [array] -and $entry.testChecklist.Count -gt 0) "$context has no test checklist."
  Assert-ModelFiles $entry.requiredModelFiles "$context requiredModelFiles"
  Assert-ModelFiles $entry.selectableModelFiles "$context selectableModelFiles"
  $requiredBytes = [long]0
  foreach ($modelFile in $entry.requiredModelFiles) {
    $requiredBytes += [long]$modelFile.bytes
    Assert-Valid ($entry.selectableModelIds -contains $modelFile.modelId) "$context requires a model that is not selectable: $($modelFile.modelId)."
  }
  Assert-Valid ([long]$entry.requiredModelDownloadBytes -eq $requiredBytes) "$context has an incorrect required model download size."
  Assert-Valid ([long]$entry.defaultModelDownloadBytes -ge 0) "$context has an invalid default model download size."
  if ($variant -ne 'BASE') {
    Assert-Valid ([long]$entry.defaultModelDownloadBytes -eq $requiredBytes) "$context has an incorrect default model download size."
  }
  foreach ($speechDownload in $entry.optionalSpeechDownloads) {
    Assert-Valid (-not [string]::IsNullOrWhiteSpace([string]$speechDownload.engine)) "$context has an unnamed speech download."
    $size = if ($null -ne $speechDownload.approxBytes) { $speechDownload.approxBytes } else { $speechDownload.approxArchiveBytes }
    Assert-Valid ([long]$size -gt 0) "$context has a speech download without a positive size."
  }
  Assert-Valid (-not [string]::IsNullOrWhiteSpace([string]$entry.knownLimits)) "$context has no known limits."
  foreach ($check in $entry.testChecklist) {
    Assert-Valid (-not [string]::IsNullOrWhiteSpace([string]$check)) "$context has a blank test checklist item."
  }
  Assert-Valid ([int]$entry.exportFormatVersion -eq $expectedExportVersion) "$context export format version differs from the app ($expectedExportVersion)."
  Assert-Valid ($entry.phoneValidated -is [bool] -and -not $entry.phoneValidated) "$context must mark phoneValidated false until phone trials occur."

  $apk = Join-Path $outputDir $expectedFile
  Assert-Valid (Test-Path -LiteralPath $apk -PathType Leaf) "Missing APK: $apk"
  Assert-ApkHasNativeClass $apk 'Lcom/drpogodin/reactnativefs/ReactNativeFsPackage;'
  $actualBytes = (Get-Item -LiteralPath $apk).Length
  Assert-Valid ($actualBytes -eq [long]$entry.bytes) "$context APK byte count differs from manifest: $actualBytes vs $($entry.bytes)."
  $actualHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $apk).Hash
  Assert-Valid ($actualHash -ieq [string]$entry.sha256) "$context APK SHA-256 differs from manifest."

  & $apksigner verify $apk
  Assert-Valid ($LASTEXITCODE -eq 0) "$context APK signature verification failed."
  $manifestDump = & $aapt dump xmltree $apk AndroidManifest.xml
  Assert-Valid ($LASTEXITCODE -eq 0 -and ($manifestDump -match 'android:extractNativeLibs\(0x010104ea\)=\(type 0x12\)0xffffffff')) `
    "$context APK does not extract Android native libraries."
  if ($OutputBatch) {
    $expectedBuildId = "1.1.1-$variant-$OutputBatch"
    Assert-Valid ($entry.buildId -ceq $expectedBuildId -and (Read-ApkBuildId $apk) -ceq $expectedBuildId) `
      "$context APK or manifest has the wrong build revision."
  }
  $badgingLines = @(& $aapt dump badging $apk)
  Assert-Valid ($LASTEXITCODE -eq 0) "$context aapt badging failed."
  $packageLines = @($badgingLines | Where-Object { $_ -match '^package:' })
  $labelLines = @($badgingLines | Where-Object { $_ -match '^application-label:' })
  $nativeLines = @($badgingLines | Where-Object { $_ -match '^native-code:' })
  Assert-Valid ($packageLines.Count -eq 1 -and $labelLines.Count -eq 1 -and $nativeLines.Count -eq 1) "$context has incomplete APK badging."
  Assert-Valid ($packageLines[0] -match "name='$([regex]::Escape($expectedPackage))'" -and
    $packageLines[0] -match "versionName='$([regex]::Escape($expectedVersionName))'") "$context APK package ID or versionName differs from the manifest."
  Assert-Valid ($labelLines[0] -ceq "application-label:'$expectedLabel'") "$context APK launcher label is wrong."
  Assert-Valid ($nativeLines[0] -ceq "native-code: 'arm64-v8a'") "$context APK is not arm64-v8a only: $($nativeLines[0])."
  Write-Host "Verified $variant`: signature, identity, ABI, native filesystem, size, SHA-256, manifest metadata"
}

Write-Host "Verified all $($expectedVariants.Count) Archangel 1.1.1 APKs in $outputDir"
