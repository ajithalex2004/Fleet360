param(
  [ValidateSet("release", "debug")]
  [string]$BuildType = "release",
  [string]$VersionName = "1.0.0",
  [int]$VersionCode = 1,
  [string]$AppUrl = "https://fleet360-app-production.up.railway.app/customer-portal",
  [string]$AppId = "com.fleet360.customerportal",
  [string]$AppName = "Fleet360 Customer Portal",
  [string]$ShortName = "Customer Portal",
  [string]$OutputSlug = "Fleet360-CustomerPortal",
  [switch]$Bundle
)

$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

# Detect Java 17+ Home (prefer Android Studio JBR 21 over legacy JDK 11)
if (Test-Path "C:\Program Files\Android\Android Studio\jbr") {
  $env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
} elseif (Test-Path "$root\jdk-21.0.12+8") {
  $env:JAVA_HOME = "$root\jdk-21.0.12+8"
}
if ($env:JAVA_HOME) {
  $env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
}

$stringsPath = "$root\android\app\src\main\res\values\strings.xml"
$gradlePath = "$root\android\app\build.gradle"
$capJsonPath = "$root\android\app\src\main\assets\capacitor.config.json"

$origStrings = [System.IO.File]::ReadAllText($stringsPath)
$origGradle = [System.IO.File]::ReadAllText($gradlePath)
$origCapJson = if (Test-Path $capJsonPath) { [System.IO.File]::ReadAllText($capJsonPath) } else { $null }

try {
  Write-Host "=== 1. Configuring Android project for $AppName v$VersionName (code $VersionCode, $BuildType) ===" -ForegroundColor Cyan

  $portalStrings = @"
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">$ShortName</string>
    <string name="title_activity_main">$AppName</string>
    <string name="package_name">$AppId</string>
    <string name="custom_url_scheme">$AppId</string>
</resources>
"@
  [System.IO.File]::WriteAllText($stringsPath, $portalStrings, $utf8NoBom)

  $baseGradle = $origGradle
  if ($BuildType -eq "release" -and $baseGradle -notmatch 'signingConfigs\s*\{') {
    $baseGradle = [System.IO.File]::ReadAllText("$root\scripts\templates\android-app-build.gradle.release.template")
  }

  $portalGradle = $baseGradle `
    -replace 'applicationId "[^"]+"', "applicationId `"$AppId`"" `
    -replace 'versionCode \d+', "versionCode $VersionCode" `
    -replace 'versionName "[^"]+"', "versionName `"$VersionName`""

  # Only apply com.google.gms.google-services when google-services.json has a matching client for $AppId.
  $gmsJsonPath = "$root\android\app\google-services.json"
  $hasMatchingGmsClient = (Test-Path $gmsJsonPath) -and ([System.IO.File]::ReadAllText($gmsJsonPath) -match [regex]::Escape("`"package_name`": `"$AppId`""))
  if (-not $hasMatchingGmsClient) {
    Write-Host "  (Skipping google-services plugin — no client entry for $AppId in google-services.json)" -ForegroundColor Yellow
    $portalGradle = $portalGradle -replace "apply plugin:\s*'com\.google\.gms\.google-services'", "// skipped for white-label appId without google-services client"
  }
  [System.IO.File]::WriteAllText($gradlePath, $portalGradle, $utf8NoBom)

  $portalCapJson = @"
{
  "appId": "$AppId",
  "appName": "$AppName",
  "webDir": "out/driver",
  "backgroundColor": "#0F172A",
  "server": {
    "url": "$AppUrl",
    "androidScheme": "https",
    "cleartext": false,
    "allowNavigation": [
      "fleet360-app-production.up.railway.app",
      "*.fleet360.ae",
      "fleet360.ae"
    ]
  },
  "plugins": {
    "Camera": {},
    "SplashScreen": {
      "launchShowDuration": 600,
      "backgroundColor": "#0F172A",
      "androidSplashResourceName": "splash",
      "showSpinner": true
    },
    "StatusBar": {
      "style": "DARK",
      "backgroundColor": "#2563EB"
    },
    "Keyboard": {
      "resize": "body",
      "resizeOnFullScreen": true
    }
  }
}
"@
  [System.IO.File]::WriteAllText($capJsonPath, $portalCapJson, $utf8NoBom)

  Write-Host "=== 2. Compiling $OutputSlug ($BuildType) with Gradle ===" -ForegroundColor Cyan
  $tasks = if ($BuildType -eq "release") {
    if ($Bundle) { @(":app:assembleRelease", ":app:bundleRelease") } else { @(":app:assembleRelease") }
  } else {
    @(":app:assembleDebug")
  }

  Push-Location "$root\android"
  try {
    & .\gradlew.bat @tasks --no-daemon
    if ($LASTEXITCODE -ne 0) {
      throw "Gradle build failed with exit code $LASTEXITCODE"
    }
  } finally {
    Pop-Location
  }

  $outApk = if ($BuildType -eq "release") {
    "$root\android\app\build\outputs\apk\release\app-release.apk"
  } else {
    "$root\android\app\build\outputs\apk\debug\app-debug.apk"
  }
  Copy-Item $outApk "$root\$OutputSlug.apk" -Force

  if ($BuildType -eq "release") {
    $outDir = "$root\dist-release"
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null
    Copy-Item $outApk "$outDir\$OutputSlug-v$VersionName-release.apk" -Force
    if ($Bundle) {
      Copy-Item "$root\android\app\build\outputs\bundle\release\app-release.aab" "$outDir\$OutputSlug-v$VersionName-release.aab" -Force
    }
  }

  Write-Host "`n=== $AppName ($BuildType) v$VersionName BUILT SUCCESSFULLY ===" -ForegroundColor Green
  Get-Item "$root\$OutputSlug.apk" | Select-Object Name, Length, LastWriteTime
  (Get-FileHash "$root\$OutputSlug.apk" -Algorithm SHA256).Hash
} finally {
  # Always restore Android project defaults (com.fleet360.driver) so workspace stays clean
  [System.IO.File]::WriteAllText($stringsPath, $origStrings, $utf8NoBom)
  [System.IO.File]::WriteAllText($gradlePath, $origGradle, $utf8NoBom)
  if ($null -ne $origCapJson) {
    [System.IO.File]::WriteAllText($capJsonPath, $origCapJson, $utf8NoBom)
  }
}
