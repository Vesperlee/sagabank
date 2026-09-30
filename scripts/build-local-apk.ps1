[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$JavaHome,

    [Parameter(Mandatory = $true)]
    [string]$AndroidSdk,

    [ValidateSet('armeabi-v7a', 'arm64-v8a', 'x86', 'x86_64')]
    [string[]]$Architectures = @('armeabi-v7a', 'arm64-v8a', 'x86', 'x86_64'),

    [string]$GradleUserHome,
    [string]$OutputPath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Assert-File([string]$Path, [string]$Description) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "$Description was not found: $Path"
    }
}

$projectRoot = Split-Path -Parent $PSScriptRoot
if ($projectRoot.Length -gt 75) {
    Write-Warning 'This project is in a long folder path. Native Android builds can fail with path-length errors. Unpack the source into a short folder such as C:\dev\digi, install dependencies there, and run this script from that copy.'
}
$javaRoot = (Resolve-Path -LiteralPath $JavaHome -ErrorAction Stop).ProviderPath
$sdkRoot = (Resolve-Path -LiteralPath $AndroidSdk -ErrorAction Stop).ProviderPath

Assert-File (Join-Path $javaRoot 'bin/java.exe') 'Java runtime'
Assert-File (Join-Path $javaRoot 'bin/javac.exe') 'Java compiler (use JDK 17)'
Assert-File (Join-Path $sdkRoot 'platforms/android-36/android.jar') 'Android SDK Platform 36'
Assert-File (Join-Path $sdkRoot 'build-tools/36.0.0/aapt2.exe') 'Android Build Tools 36.0.0'
$apkSignerCommand = Join-Path $sdkRoot 'build-tools/36.0.0/apksigner.bat'
Assert-File $apkSignerCommand 'Android APK signature verifier'
Assert-File (Join-Path $sdkRoot 'ndk/27.1.12297006/toolchains/llvm/prebuilt/windows-x86_64/bin/clang++.exe') 'Android NDK 27.1.12297006'
Assert-File (Join-Path $sdkRoot 'cmake/3.22.1/bin/cmake.exe') 'Android SDK CMake 3.22.1'
Assert-File (Join-Path $projectRoot 'node_modules/expo/package.json') 'Project dependencies (run npm ci first)'

$null = Get-Command node.exe -CommandType Application -ErrorAction Stop
$npxCommand = (Get-Command npx.cmd -CommandType Application -ErrorAction Stop).Source

if ([string]::IsNullOrWhiteSpace($GradleUserHome)) {
    $GradleUserHome = Join-Path $projectRoot 'work/gradle-cache'
}
if ([string]::IsNullOrWhiteSpace($OutputPath)) {
    $OutputPath = Join-Path (Split-Path -Parent $projectRoot) 'digibank-demo.apk'
}

$gradleCache = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($GradleUserHome)
if ($gradleCache.Length -gt 65) {
    Write-Warning 'The Gradle cache path is long. Native Android builds can fail when extracted dependency paths exceed Windows tool limits. Use a short cache path, for example -GradleUserHome C:\dev\gradle-cache.'
}
$androidUserDirectory = Join-Path $projectRoot 'work/android-user-home'
$apkDestination = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputPath)
if ([System.IO.Path]::GetExtension($apkDestination) -ne '.apk') {
    throw 'OutputPath must end with .apk.'
}
if ($Architectures.Count -eq 0) {
    throw 'Select at least one Android architecture.'
}

$environmentNames = @('JAVA_HOME', 'ANDROID_HOME', 'ANDROID_SDK_ROOT', 'ANDROID_USER_HOME', 'GRADLE_USER_HOME', 'PATH', 'CI', 'NODE_ENV')
$previousEnvironment = @{}
foreach ($name in $environmentNames) {
    $previousEnvironment[$name] = [System.Environment]::GetEnvironmentVariable($name, 'Process')
}

$locationPushed = $false
try {
    $env:JAVA_HOME = $javaRoot
    $env:ANDROID_HOME = $sdkRoot
    $env:ANDROID_SDK_ROOT = $sdkRoot
    $env:ANDROID_USER_HOME = $androidUserDirectory
    $env:GRADLE_USER_HOME = $gradleCache
    $env:PATH = (Join-Path $javaRoot 'bin') + ';' + (Join-Path $sdkRoot 'platform-tools') + ';' + $previousEnvironment['PATH']
    $env:CI = '1'
    $env:NODE_ENV = 'production'

    $null = New-Item -ItemType Directory -Path $gradleCache -Force
    $null = New-Item -ItemType Directory -Path $androidUserDirectory -Force
    Push-Location -LiteralPath $projectRoot
    $locationPushed = $true

    Write-Host 'Generating the Android project from the Expo configuration...'
    & $npxCommand expo prebuild --platform android --no-install
    if ($LASTEXITCODE -ne 0) {
        throw "Expo prebuild failed with exit code $LASTEXITCODE."
    }

    $androidRoot = Join-Path $projectRoot 'android'
    $gradleCommand = Join-Path $androidRoot 'gradlew.bat'
    Assert-File $gradleCommand 'Generated Gradle wrapper'

    Write-Host 'Building a release APK with bundled JavaScript and the demo signing key...'
    $architectureList = ($Architectures | Select-Object -Unique) -join ','
    & $gradleCommand -p $androidRoot ':app:assembleRelease' "-PreactNativeArchitectures=$architectureList" '-Pandroid.cmakeVersion=3.22.1' '--max-workers=4' '-Dorg.gradle.jvmargs=-Xmx4096m -XX:MaxMetaspaceSize=1024m' '--no-daemon'
    if ($LASTEXITCODE -ne 0) {
        throw "Android build failed with exit code $LASTEXITCODE."
    }

    $apkSource = Join-Path $androidRoot 'app/build/outputs/apk/release/app-release.apk'
    Assert-File $apkSource 'Built APK'
    if ((Get-Item -LiteralPath $apkSource).Length -eq 0) {
        throw 'The Android build produced an empty APK.'
    }

    Write-Host 'Verifying the APK signature...'
    & $apkSignerCommand verify --verbose --print-certs $apkSource
    if ($LASTEXITCODE -ne 0) {
        throw "APK signature verification failed with exit code $LASTEXITCODE."
    }

    if (-not [string]::Equals($apkSource, $apkDestination, [System.StringComparison]::OrdinalIgnoreCase)) {
        $null = New-Item -ItemType Directory -Path (Split-Path -Parent $apkDestination) -Force
        Copy-Item -LiteralPath $apkSource -Destination $apkDestination -Force
    }
    Write-Host "APK ready: $apkDestination"
    Get-Item -LiteralPath $apkDestination
}
finally {
    if ($locationPushed) {
        Pop-Location
    }
    foreach ($name in $environmentNames) {
        [System.Environment]::SetEnvironmentVariable($name, $previousEnvironment[$name], 'Process')
    }
}
