[CmdletBinding(DefaultParameterSetName = 'Local')]
param(
    [Parameter(Mandatory)] [string] $SuiteDirectory,
    [Parameter(Mandatory)] [string] $AppApk,
    [Parameter(Mandatory)] [string] $TestApk,
    [Parameter(Mandatory)] [string] $EvidenceDirectory,
    [Parameter(Mandatory, ParameterSetName = 'Local')] [string] $Serial,
    [Parameter(ParameterSetName = 'Local')] [string] $Adb = 'adb',
    [Parameter(ParameterSetName = 'Local')] [switch] $ReuseInstalledApks,
    [Parameter(Mandatory, ParameterSetName = 'Firebase')] [string] $ProjectId,
    [Parameter(Mandatory, ParameterSetName = 'Firebase')] [string[]] $DeviceModel,
    [Parameter(Mandatory, ParameterSetName = 'Firebase')]
    [ValidateRange(29, 100)] [int] $DeviceVersion,
    [Parameter(ParameterSetName = 'Firebase')] [string] $Gcloud = 'gcloud',
    [switch] $PlanOnly
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$suitePath = (Resolve-Path -LiteralPath $SuiteDirectory).Path
$plan = Get-Content -Raw -LiteralPath (Join-Path $suitePath 'upload-plan.json') | ConvertFrom-Json
$timeouts = @{ smoke = '5m'; b0 = '40m'; d1 = '10m'; l1 = '40m'; v1 = '40m'; v2 = '40m'; v3 = '40m';
    c1 = '40m'; a1 = '40m'; a2 = '40m' }
$variants = @{ smoke = 'D1'; b0 = 'B0'; d1 = 'D1'; l1 = 'L1'; v1 = 'V1'; v2 = 'V2'; v3 = 'V3';
    c1 = 'C1'; a1 = 'A1'; a2 = 'A2' }
if ($plan.schemaVersion -ne 1 -or $plan.suite -notin $timeouts.Keys -or $plan.variant -ne $variants[$plan.suite]) {
    throw 'Unexpected replay upload plan.'
}

function Get-VerifiedReplayFile($Entry, [string] $LocalPath) {
    $file = Get-Item -LiteralPath $LocalPath
    if ($Entry.file -cne $file.Name -or $file.Name -notmatch '^[A-Za-z0-9_.-]+$' -or
        $file.Length -ne $Entry.bytes -or (Get-FileHash -LiteralPath $file.FullName).Hash -ne $Entry.sha256) {
        throw "Replay fingerprint mismatch for $($Entry.file)."
    }
    return $file.FullName
}

$deviceInput = '/data/local/tmp/archangel-testlab'
$deviceEvidence = '/sdcard/Download/archangel-replay'
$testClass = 'com.multimodalapp.ArchangelReplayTest#runSuite'
$package = 'com.multimodalapp.exp.{0}.replay' -f $plan.variant.ToLowerInvariant()
$app = (Resolve-Path -LiteralPath $AppApk).Path
$test = (Resolve-Path -LiteralPath $TestApk).Path
$archive = Get-VerifiedReplayFile $plan.archive (Join-Path $suitePath 'replay-suite.zip')
$inputs = [ordered]@{ "$deviceInput/replay-suite.zip" = $archive }
foreach ($model in $plan.models) {
    $inputs["$deviceInput/$($model.file)"] = Get-VerifiedReplayFile $model $model.path
}
$runId = '{0}-{1}' -f (Get-Date -Format 'yyyyMMdd-HHmmss'), ([guid]::NewGuid().ToString('N').Substring(0, 8))
$resultsDir = "archangel/$($plan.suite)/$runId"
$firebase = $PSCmdlet.ParameterSetName -eq 'Firebase'
$runRequest = [ordered]@{
    schemaVersion = 1
    suite = $plan.suite
    fixtureSource = $plan.source
    plannedCases = $plan.caseCount
    suiteSha256 = $plan.archive.sha256
    models = @($plan.models | Select-Object id, file, bytes, sha256)
    appApkSha256 = (Get-FileHash -LiteralPath $app).Hash.ToLowerInvariant()
    testApkSha256 = (Get-FileHash -LiteralPath $test).Hash.ToLowerInvariant()
    testTarget = $testClass
}

if ($firebase) {
    if ($DeviceModel.Count -ne @($DeviceModel | Sort-Object -Unique).Count) {
        throw 'List each target model once.'
    }
    $runRequest.target = @{ service = 'Firebase Test Lab'; project = $ProjectId; models = $DeviceModel; api = $DeviceVersion }
    $runRequest.resultsDirectory = $resultsDir
    $files = @($inputs.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" })
    if ($files -match ',') { throw 'A local input file path contains a comma. Use a staging path without commas.' }
    $cloudArguments = @(
        'firebase', 'test', 'android', 'run', "--project=$ProjectId", '--type=instrumentation',
        "--app=$app", "--test=$test",
        "--test-targets=class $testClass", "--environment-variables=archangelSuiteSha256=$($plan.archive.sha256)",
        "--other-files=$($files -join ',')", "--directories-to-pull=$deviceEvidence",
        "--timeout=$($timeouts[$plan.suite])", '--record-video', '--performance-metrics', '--no-auto-google-login',
        '--num-flaky-test-attempts=0', "--results-dir=$resultsDir", "--results-history-name=Archangel $($plan.variant) Replay",
        "--client-details=matrixLabel=Archangel-$($plan.suite)-$runId", '--quiet'
    )
    $cloudArguments += $DeviceModel | ForEach-Object { "--device=model=$_,version=$DeviceVersion,locale=en,orientation=portrait" }
} else {
    $runRequest.target = @{ service = 'ADB'; serial = $Serial }
    if ($ReuseInstalledApks) { $runRequest.reuseInstalledApks = $true }
}

if ($PlanOnly) {
    $runRequest | ConvertTo-Json -Depth 8
    return
}
if (Test-Path -LiteralPath $EvidenceDirectory) {
    throw 'Choose a fresh evidence directory for this run.'
}
$evidencePath = (New-Item -ItemType Directory -Path $EvidenceDirectory).FullName
$requestPath = Join-Path $evidencePath 'request.json'
$runRequest | ConvertTo-Json -Depth 8 | Set-Content -Encoding UTF8 -LiteralPath $requestPath

function Find-CompleteReplayReports([long] $DeviceStart = 0) {
    Get-ChildItem -LiteralPath $evidencePath -Filter report.json -Recurse | Where-Object {
        $report = Get-Content -Raw -LiteralPath $_.FullName | ConvertFrom-Json
        $report.runtime -eq 'android-instrumentation' -and $report.startedAtEpochMs -ge $DeviceStart -and
            $report.manifest.sha256 -eq $plan.archive.sha256 -and $report.app.apkSha256 -eq $runRequest.appApkSha256 -and
            $report.plannedCases -eq $plan.caseCount -and $report.results.Count -eq $plan.caseCount
    } | Sort-Object LastWriteTimeUtc -Descending
}

if ($firebase) {
    $catalog = foreach ($modelId in $DeviceModel) {
        $entry = & $Gcloud firebase test android models describe $modelId "--project=$ProjectId" '--format=json'
        if ($LASTEXITCODE -ne 0) { throw "Firebase model catalog lookup failed with exit code $LASTEXITCODE." }
        $device = $entry | ConvertFrom-Json
        if ($device.form -ne 'PHYSICAL' -or 'arm64-v8a' -notin $device.supportedAbis -or
            [string]$DeviceVersion -notin $device.supportedVersionIds) {
            throw "Firebase model $modelId must be a physical ARM64 handset with the requested Android version."
        }
        $device
    }
    ConvertTo-Json -InputObject @($catalog) -Depth 8 |
        Set-Content -Encoding UTF8 -LiteralPath (Join-Path $evidencePath 'device-models.json')

    $log = @(& $Gcloud @cloudArguments 2>&1 | ForEach-Object { "$_" } |
        Tee-Object -FilePath (Join-Path $evidencePath 'firebase-run.txt') | ForEach-Object { Write-Host $_; $_ })
    $runExitCode = $LASTEXITCODE
    $runRequest.testExitCode = $runExitCode
    $storageTarget = [regex]::Match(($log -join [Environment]::NewLine),
        '(?:gs://|/storage/browser/)([a-z0-9._-]+)/' + [regex]::Escape($resultsDir) + '/?')
    if ($storageTarget.Success) {
        $runRequest.resultsUri = "gs://$($storageTarget.Groups[1].Value)/$resultsDir/"
        $inputNames = @($app, $test) + @($inputs.Values) | ForEach-Object { [regex]::Escape((Split-Path $_ -Leaf)) }
        $excluded = '^(?:' + ($inputNames -join '|') + '|' + [regex]::Escape($deviceInput.TrimStart('/')) + '/.*)$'
        $copyFlags = Join-Path $evidencePath 'artifact-copy-flags.json'
        @{ '--exclude' = $excluded } | ConvertTo-Json | Set-Content -Encoding UTF8 -LiteralPath $copyFlags
        & $Gcloud storage rsync --recursive "--flags-file=$copyFlags" $runRequest.resultsUri (Join-Path $evidencePath 'firebase-artifacts') "--project=$ProjectId" --quiet
        $runRequest.artifactCopyExitCode = $LASTEXITCODE
        $runRequest.reportPaths = @(Find-CompleteReplayReports | ForEach-Object {
            $_.FullName.Substring($evidencePath.Length + 1)
        })
    }
    $runRequest | ConvertTo-Json -Depth 8 | Set-Content -Encoding UTF8 -LiteralPath $requestPath
    if ($runExitCode -ne 0) { throw "Firebase test command exited with code $runExitCode. See firebase-run.txt." }
    if (-not $storageTarget.Success -or $runRequest.artifactCopyExitCode -ne 0) {
        throw 'Firebase returned success, but the evidence download did not complete. See firebase-run.txt.'
    }
    if ($runRequest.reportPaths.Count -ne $DeviceModel.Count) {
        throw 'Firebase completed, but the downloaded evidence lacks a matching report for every requested device.'
    }
    return
}

function Invoke-ReplayAdb([string[]] $Arguments) {
    & $Adb -s $Serial @Arguments
    if ($LASTEXITCODE -ne 0) { throw "ADB $($Arguments[0]) failed with exit code $LASTEXITCODE." }
}

function Get-VerifiedInstalledApkHash([string] $PackageId, [string] $ExpectedHash) {
    $paths = @(Invoke-ReplayAdb -Arguments @('shell', 'pm', 'path', $PackageId))
    if ($paths.Count -ne 1 -or [string]$paths[0] -notmatch '^package:(/data/app/(?:[A-Za-z0-9_.+=~-]+/)+base\.apk)\s*$') {
        throw "Expected exactly one installed base APK for $PackageId on $Serial."
    }
    $apkPath = $Matches[1]
    $hashOutput = @(Invoke-ReplayAdb -Arguments @('shell', 'sha256sum', $apkPath))
    $hashLine = '^([0-9a-fA-F]{64})\s+' + [regex]::Escape($apkPath) + '\s*$'
    if ($hashOutput.Count -ne 1 -or [string]$hashOutput[0] -notmatch $hashLine) {
        throw "Could not verify the installed APK fingerprint for $PackageId on $Serial."
    }
    $installedHash = $Matches[1].ToLowerInvariant()
    if ($installedHash -cne $ExpectedHash) {
        throw "Installed APK fingerprint mismatch for $PackageId on $Serial."
    }
    return $installedHash
}

if ($ReuseInstalledApks) {
    $runRequest.installedAppApkSha256 = Get-VerifiedInstalledApkHash $package $runRequest.appApkSha256
    $runRequest.installedTestApkSha256 = Get-VerifiedInstalledApkHash "$package.test" $runRequest.testApkSha256
    $runRequest | ConvertTo-Json -Depth 8 | Set-Content -Encoding UTF8 -LiteralPath $requestPath
} else {
    Invoke-ReplayAdb -Arguments @('install', '-r', $app)
    Invoke-ReplayAdb -Arguments @('install', '-r', $test)
}
Invoke-ReplayAdb -Arguments @('shell', 'mkdir', '-p', $deviceInput)
foreach ($entry in $inputs.GetEnumerator()) {
    Invoke-ReplayAdb -Arguments @('push', $entry.Value, $entry.Key)
}
$deviceStart = [long](Invoke-ReplayAdb -Arguments @('shell', 'date', '+%s')) * 1000
$instrumentArguments = @('shell', 'am', 'instrument', '-w', '-r', '-e', 'class', $testClass,
    '-e', 'archangelSuiteSha256', $plan.archive.sha256, "$package.test/androidx.test.runner.AndroidJUnitRunner")
$log = @(& $Adb -s $Serial @instrumentArguments 2>&1 | ForEach-Object { "$_" } |
    Tee-Object -FilePath (Join-Path $evidencePath 'instrumentation.txt') | ForEach-Object { Write-Host $_; $_ })
$runExitCode = $LASTEXITCODE
$runRequest.testExitCode = $runExitCode
$runRequest.adbInstrumentationExitCode = $runExitCode
$runRequest.instrumentationPassed = $runExitCode -eq 0 -and [bool]($log -match '^\s*OK \(1 test\)\s*$')
$runRequest.evidenceVerified = $false
$runRequest.replayPassed = $false
try {
    Invoke-ReplayAdb -Arguments @('pull', $deviceEvidence, $evidencePath)
    $matchedReport = Find-CompleteReplayReports $deviceStart | Select-Object -First 1
    if ($matchedReport) {
        $runRequest.reportPath = $matchedReport.FullName.Substring($evidencePath.Length + 1)
        $report = Get-Content -Raw -LiteralPath $matchedReport.FullName | ConvertFrom-Json
        $runRequest.evidenceVerified = $true
        $runRequest.failedCases = @($report.results | Where-Object status -eq 'failed').Count
        $runRequest.replayPassed = $runRequest.instrumentationPassed -and $runRequest.failedCases -eq 0
    }
} finally {
    $runRequest | ConvertTo-Json -Depth 8 | Set-Content -Encoding UTF8 -LiteralPath $requestPath
}
if (-not $runRequest.replayPassed) {
    throw 'The instrumentation pass and matching replay report were not both verified. See instrumentation.txt.'
}
