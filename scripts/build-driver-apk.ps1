param(
  [ValidateSet("release", "debug")]
  [string]$BuildType = "release",
  [string]$VersionName = "1.2.5",
  [int]$VersionCode = 27,
  [switch]$Bundle,
  [switch]$SkipWebBuild
)

$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$env:NODE_OPTIONS = "--max-old-space-size=4096"

# Detect Java 17+ Home (prefer Android Studio JBR 21 over legacy JDK 11)
if (Test-Path "C:\Program Files\Android\Android Studio\jbr") {
  $env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
} elseif (Test-Path "$root\jdk-21.0.12+8") {
  $env:JAVA_HOME = "$root\jdk-21.0.12+8"
}
if ($env:JAVA_HOME) {
  $env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
}

if (-not $SkipWebBuild) {
  Write-Host "=== 1. Building Next.js Static Export for Driver Mobile App ===" -ForegroundColor Cyan
  Push-Location "$root\mobile-app"
  try {
    & npx next build
    if ($LASTEXITCODE -ne 0) { throw "mobile-app next build failed" }
  } finally {
    Pop-Location
  }
}

Write-Host "=== 2. Configuring Android Assets for Fleet360 Driver App v$VersionName (code $VersionCode, $BuildType) ===" -ForegroundColor Green
$stringsDriver = @"
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">Fleet360 Driver</string>
    <string name="title_activity_main">Fleet360 Driver</string>
    <string name="package_name">com.fleet360.driver</string>
    <string name="custom_url_scheme">com.fleet360.driver</string>
</resources>
"@
[System.IO.File]::WriteAllText("$root\android\app\src\main\res\values\strings.xml", $stringsDriver, $utf8NoBom)

# Update build.gradle for driver app
$gradlePath = "$root\android\app\build.gradle"
$gradleContent = [System.IO.File]::ReadAllText($gradlePath)
if ($BuildType -eq "release" -and $gradleContent -notmatch 'signingConfigs\s*\{') {
  Copy-Item "$root\scripts\templates\android-app-build.gradle.release.template" $gradlePath -Force
  $gradleContent = [System.IO.File]::ReadAllText($gradlePath)
}
$gradleDriver = $gradleContent `
  -replace 'applicationId "com\.fleet360\.[a-zA-Z0-9_]+"', 'applicationId "com.fleet360.driver"' `
  -replace 'versionCode \d+', "versionCode $VersionCode" `
  -replace 'versionName "[^"]+"', "versionName `"$VersionName`""
[System.IO.File]::WriteAllText($gradlePath, $gradleDriver, $utf8NoBom)

# Copy web assets into android
Push-Location $root
try {
  & npx cap copy android
  if ($LASTEXITCODE -ne 0) { throw "npx cap copy android failed" }
} finally {
  Pop-Location
}

if (Test-Path "$root\out\driver\driver-app.html") {
  Copy-Item "$root\out\driver\driver-app.html" "$root\android\app\src\main\assets\public\index.html" -Force
} elseif (Test-Path "$root\out\driver\driver-app\index.html") {
  Copy-Item "$root\out\driver\driver-app\index.html" "$root\android\app\src\main\assets\public\index.html" -Force
}

Write-Host "=== 3. Compiling Android $BuildType Build with Gradle ===" -ForegroundColor Cyan
$tasks = if ($BuildType -eq "release") {
  if ($Bundle) { @(":app:assembleRelease", ":app:bundleRelease") } else { @(":app:assembleRelease") }
} else {
  @(":app:assembleDebug")
}

Push-Location "$root\android"
try {
  & .\gradlew.bat @tasks --no-daemon
  if ($LASTEXITCODE -ne 0) { throw "Gradle build failed with exit code $LASTEXITCODE" }
} finally {
  Pop-Location
}

$apkSource = if ($BuildType -eq "release") {
  "$root\android\app\build\outputs\apk\release\app-release.apk"
} else {
  "$root\android\app\build\outputs\apk\debug\app-debug.apk"
}

Copy-Item $apkSource "$root\Fleet360-Driver.apk" -Force
Copy-Item $apkSource "$root\public\Fleet360-Driver.apk" -Force

if ($BuildType -eq "release") {
  $outDir = "$root\dist-release"
  New-Item -ItemType Directory -Force -Path $outDir | Out-Null
  Copy-Item $apkSource "$outDir\Fleet360-Driver-v$VersionName-release.apk" -Force
  if ($Bundle) {
    Copy-Item "$root\android\app\build\outputs\bundle\release\app-release.aab" "$outDir\Fleet360-Driver-v$VersionName-release.aab" -Force
  }
}

Write-Host "`n=== FLEET360 DRIVER APP ($BuildType) BUILD COMPLETE ===" -ForegroundColor Green
Get-Item "$root\Fleet360-Driver.apk" | Select-Object Name, Length, LastWriteTime
(Get-FileHash "$root\Fleet360-Driver.apk" -Algorithm SHA256).Hash
