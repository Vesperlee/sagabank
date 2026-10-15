[CmdletBinding()]
param(
    [string]$ApkPath = (Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'sagabank-demo.apk'),
    [Parameter(Mandatory = $true)][string]$JavaHome,
    [Parameter(Mandatory = $true)][string]$AndroidSdk,
    [string]$ExpectedOrigin,
    [string[]]$SecretEnvPath = @((Join-Path (Split-Path -Parent $PSScriptRoot) '.env.local')),
    [string]$DemoAccessCodeFile,
    [string[]]$RequiredAbis = @('armeabi-v7a', 'arm64-v8a', 'x86', 'x86_64')
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$config = Get-Content -LiteralPath (Join-Path $projectRoot 'app.json') -Raw | ConvertFrom-Json
$expectedPackage = $config.expo.android.package
if ([string]::IsNullOrWhiteSpace($ExpectedOrigin)) {
    foreach ($plugin in $config.expo.plugins) {
        if ($plugin -is [array] -and $plugin[0] -eq 'expo-router') {
            $ExpectedOrigin = $plugin[1].origin
        }
    }
}
if ([string]::IsNullOrWhiteSpace($ExpectedOrigin) -or -not $ExpectedOrigin.StartsWith('https://')) {
    throw 'An HTTPS backend origin is required for this verification.'
}

$apk = (Resolve-Path -LiteralPath $ApkPath).ProviderPath
$signer = Join-Path $AndroidSdk 'build-tools/36.0.0/apksigner.bat'
$aapt = Join-Path $AndroidSdk 'build-tools/36.0.0/aapt.exe'
foreach ($tool in @($signer, $aapt, (Join-Path $JavaHome 'bin/java.exe'))) {
    if (-not (Test-Path -LiteralPath $tool -PathType Leaf)) { throw "Required verification tool missing: $tool" }
}

# Read secret values privately. Never echo values or pass them to native commands.
$secretValues = @{}
foreach ($secretName in @('NANOGPT_API_KEY', 'DEMO_ACCESS_CODE')) {
    $value = [Environment]::GetEnvironmentVariable($secretName, 'Process')
    if (-not [string]::IsNullOrWhiteSpace($value)) { $secretValues[$secretName] = $value }
}
foreach ($envFile in $SecretEnvPath) {
    if (-not (Test-Path -LiteralPath $envFile -PathType Leaf)) { continue }
    foreach ($line in [IO.File]::ReadAllLines((Resolve-Path -LiteralPath $envFile).ProviderPath)) {
        if ($line -match '^\s*(?:export\s+)?(NANOGPT_API_KEY|DEMO_ACCESS_CODE)\s*=\s*(.*?)\s*$') {
            $name = $Matches[1]
            $value = $Matches[2]
            if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) {
                $value = $value.Substring(1, $value.Length - 2)
            }
            if (-not [string]::IsNullOrWhiteSpace($value)) { $secretValues[$name] = $value }
        }
    }
}
if (-not [string]::IsNullOrWhiteSpace($DemoAccessCodeFile)) {
    $codeLines = [IO.File]::ReadAllLines((Resolve-Path -LiteralPath $DemoAccessCodeFile).ProviderPath)
    # Accept either a one-line secret file or the generated demo-access.local.txt note.
    if ($codeLines.Length -eq 1) { $secretValues['DEMO_ACCESS_CODE'] = $codeLines[0].Trim() }
    elseif ($codeLines.Length -ge 3) { $secretValues['DEMO_ACCESS_CODE'] = $codeLines[2].Trim() }
    else { throw 'The demo access-code file must contain one line or the generated installation note.' }
}
foreach ($name in @('NANOGPT_API_KEY', 'DEMO_ACCESS_CODE')) {
    if (-not $secretValues.ContainsKey($name) -or $secretValues[$name].Length -lt 5) {
        throw "A local $name value is needed to verify its absence. Supply its environment file with -SecretEnvPath; never pass the secret itself on the command line."
    }
}

$previousJavaHome = [Environment]::GetEnvironmentVariable('JAVA_HOME', 'Process')
try {
    $env:JAVA_HOME = (Resolve-Path -LiteralPath $JavaHome).ProviderPath
    $signatureOutput = @(& $signer verify --verbose --print-certs $apk 2>&1)
    if ($LASTEXITCODE -ne 0) { throw 'APK signature verification failed.' }
    $metadata = (@(& $aapt dump badging $apk 2>&1)) -join "`n"
    if ($LASTEXITCODE -ne 0) { throw 'Android package metadata could not be read.' }
} finally {
    [Environment]::SetEnvironmentVariable('JAVA_HOME', $previousJavaHome, 'Process')
}
if ($metadata -notmatch "(?m)^package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'") {
    throw 'APK package metadata is incomplete.'
}
$package = $Matches[1]
$versionCode = $Matches[2]
$versionName = $Matches[3]
if ($package -ne $expectedPackage) { throw "Unexpected Android package: $package" }
if ($metadata -match '(?m)^application-debuggable') { throw 'The APK is debuggable; a release APK was expected.' }

if (-not ('SagaApkVerification.ByteScanner' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Collections.Generic;
namespace SagaApkVerification {
    public static class ByteScanner {
        // KMP retains partial matches across read boundaries, including in binary entries.
        public static string[] Find(Stream input, byte[][] patterns, string[] labels) {
            int[][] prefix = new int[patterns.Length][];
            int[] state = new int[patterns.Length];
            bool[] found = new bool[patterns.Length];
            var result = new HashSet<string>();
            for (int p = 0; p < patterns.Length; p++) {
                prefix[p] = new int[patterns[p].Length];
                for (int i = 1, j = 0; i < patterns[p].Length; i++) {
                    while (j > 0 && patterns[p][i] != patterns[p][j]) j = prefix[p][j - 1];
                    if (patterns[p][i] == patterns[p][j]) j++;
                    prefix[p][i] = j;
                }
            }
            byte[] buffer = new byte[65536];
            int count;
            while ((count = input.Read(buffer, 0, buffer.Length)) > 0) {
                for (int p = 0; p < patterns.Length; p++) {
                    if (found[p]) continue;
                    for (int i = 0; i < count; i++) {
                        while (state[p] > 0 && buffer[i] != patterns[p][state[p]]) state[p] = prefix[p][state[p] - 1];
                        if (buffer[i] == patterns[p][state[p]]) state[p]++;
                        if (state[p] == patterns[p].Length) {
                            found[p] = true;
                            result.Add(labels[p]);
                            break;
                        }
                    }
                }
            }
            var matches = new string[result.Count];
            result.CopyTo(matches);
            return matches;
        }
    }
}
'@
}

$patterns = [Collections.Generic.List[byte[]]]::new()
$labels = [Collections.Generic.List[string]]::new()
$valuesToCheck = @{ 'BACKEND_ORIGIN' = $ExpectedOrigin }
foreach ($name in $secretValues.Keys) { $valuesToCheck[$name] = $secretValues[$name] }
foreach ($name in $valuesToCheck.Keys) {
    foreach ($encoding in @([Text.Encoding]::UTF8, [Text.Encoding]::Unicode)) {
        $patterns.Add($encoding.GetBytes($valuesToCheck[$name]))
        $labels.Add($name)
    }
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead($apk)
$foundOrigin = $false
$secretHits = [Collections.Generic.HashSet[string]]::new()
$abis = [Collections.Generic.HashSet[string]]::new()
$entriesScanned = 0
$hasBundle = $false
try {
    foreach ($entry in $archive.Entries) {
        if ($entry.FullName -match '^lib/([^/]+)/[^/]+\.so$') { $null = $abis.Add($Matches[1]) }
        if ($entry.FullName -eq 'assets/index.android.bundle') { $hasBundle = $true }
        if ($entry.Length -eq 0) { continue }
        $stream = $entry.Open()
        try {
            $hits = [SagaApkVerification.ByteScanner]::Find($stream, $patterns.ToArray(), $labels.ToArray())
            foreach ($hit in $hits) {
                if ($hit -eq 'BACKEND_ORIGIN') { $foundOrigin = $true }
                else { $null = $secretHits.Add($hit) }
            }
        } finally { $stream.Dispose() }
        $entriesScanned++
    }
} finally { $archive.Dispose() }
if ($secretHits.Count -gt 0) { throw ('Secret values found in the APK: ' + (($secretHits | Sort-Object) -join ', ') + '. Do not distribute this APK.') }
if (-not $foundOrigin) { throw 'The configured HTTPS backend URL was not found in the unpacked APK entries.' }
if (-not $hasBundle) { throw 'The standalone JavaScript bundle is missing from the APK.' }
foreach ($abi in $RequiredAbis) {
    if (-not $abis.Contains($abi)) { throw "Expected Android architecture missing: $abi" }
}

[PSCustomObject]@{
    Apk = $apk
    Signature = 'Verified'
    Package = $package
    Version = $versionName
    VersionCode = $versionCode
    Architectures = (($abis | Sort-Object) -join ', ')
    BackendOrigin = $ExpectedOrigin
    StandaloneBundle = 'Present'
    ExactLocalSecrets = 'Absent (NANOGPT_API_KEY and DEMO_ACCESS_CODE, UTF-8 and UTF-16LE)'
    UncompressedEntriesScanned = $entriesScanned
    SHA256 = (Get-FileHash -LiteralPath $apk -Algorithm SHA256).Hash
    Bytes = (Get-Item -LiteralPath $apk).Length
}
