param(
  [string]$VersionName = "1.1.2",
  [int]$VersionCode = 22,
  [string]$AppUrl = "https://fleet360-app-production.up.railway.app/technician-app"
)

$ErrorActionPreference = "Stop"
$root = "c:\Dev\Fleet360"
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

# Detect Java Home (JDK 21 / Android Studio JBR)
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
  Write-Host "=== 1. Configuring Android project for Fleet360 Technician v$VersionName (code $VersionCode) ===" -ForegroundColor Cyan

  $techStrings = @"
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">Fleet360 Tech</string>
    <string name="title_activity_main">Fleet360 Field Technician</string>
    <string name="package_name">com.fleet360.technician</string>
    <string name="custom_url_scheme">com.fleet360.technician</string>
</resources>
"@
  [System.IO.File]::WriteAllText($stringsPath, $techStrings, $utf8NoBom)

  $techGradle = $origGradle `
    -replace 'applicationId "com\.fleet360\.[a-zA-Z0-9_]+"', 'applicationId "com.fleet360.technician"' `
    -replace 'versionCode \d+', "versionCode $VersionCode" `
    -replace 'versionName "[^"]+"', "versionName `"$VersionName`""
  [System.IO.File]::WriteAllText($gradlePath, $techGradle, $utf8NoBom)

  $techCapJson = @"
{
  "appId": "com.fleet360.technician",
  "appName": "Fleet360 Field Technician",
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
      "backgroundColor": "#059669"
    },
    "Keyboard": {
      "resize": "body",
      "resizeOnFullScreen": true
    }
  }
}
"@
  [System.IO.File]::WriteAllText($capJsonPath, $techCapJson, $utf8NoBom)

  Write-Host "=== 2. Compiling Fleet360-Technician.apk with Gradle ===" -ForegroundColor Cyan
  Push-Location "$root\android"
  try {
    & .\gradlew.bat :app:assembleDebug --no-daemon
    if ($LASTEXITCODE -ne 0) {
      throw "Gradle assembleDebug failed with exit code $LASTEXITCODE"
    }
  } finally {
    Pop-Location
  }

  $outApk = "$root\android\app\build\outputs\apk\debug\app-debug.apk"
  Copy-Item $outApk "$root\Fleet360-Technician.apk" -Force
  Write-Host "`n=== FLEET360 TECHNICIAN APK v$VersionName BUILT SUCCESSFULLY ===" -ForegroundColor Green
  Get-Item "$root\Fleet360-Technician.apk" | Select-Object Name, Length, LastWriteTime
  (Get-FileHash "$root\Fleet360-Technician.apk" -Algorithm SHA256).Hash
} finally {
  # Always restore tracked Android project defaults (com.fleet360.driver) so git stays clean
  [System.IO.File]::WriteAllText($stringsPath, $origStrings, $utf8NoBom)
  [System.IO.File]::WriteAllText($gradlePath, $origGradle, $utf8NoBom)
  if ($null -ne $origCapJson) {
    [System.IO.File]::WriteAllText($capJsonPath, $origCapJson, $utf8NoBom)
  }
}
