param(
  [ValidateSet("driver", "technician", "both")]
  [string]$App = "both",
  [string]$DriverVersionName = "1.2.6",
  [int]$DriverVersionCode = 28,
  [string]$TechnicianVersionName = "1.2.4",
  [int]$TechnicianVersionCode = 25,
  [string]$TechnicianAppUrl = "https://fleet360-app-production.up.railway.app/technician-app",
  [switch]$SkipWebBuild,
  [switch]$ApkOnly,
  [switch]$BundleOnly
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$env:NODE_OPTIONS = "--max-old-space-size=4096"

# Detect Java 17+ Home (AGP 8.9+ requires JDK 17+; prefer Android Studio JBR 21 over legacy JDK 11)
if (Test-Path "C:\Program Files\Android\Android Studio\jbr") {
  $env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
} elseif (Test-Path "$repoRoot\jdk-21.0.12+8") {
  $env:JAVA_HOME = "$repoRoot\jdk-21.0.12+8"
} elseif (-not $env:JAVA_HOME) {
  throw "JDK 17+ not found. Install Android Studio JBR or JDK 21 and set JAVA_HOME."
}
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"

$jarsigner = Join-Path $env:JAVA_HOME "bin\jarsigner.exe"
$apksigner = $null
$sdkBuildTools = Join-Path $env:LOCALAPPDATA "Android\Sdk\build-tools"
if (Test-Path $sdkBuildTools) {
  $latestTool = Get-ChildItem -Path $sdkBuildTools -Directory | Sort-Object Name -Descending | Select-Object -First 1
  if ($latestTool) {
    $candidate = Join-Path $latestTool.FullName "apksigner.bat"
    if (Test-Path $candidate) { $apksigner = $candidate }
  }
}

# Verify signing configuration exists (either env vars or gitignored android/keystore.properties)
$propsFile = Join-Path $repoRoot "android\keystore.properties"
$hasEnvSigning = (
  -not [string]::IsNullOrWhiteSpace($env:FLEET360_RELEASE_STORE_FILE) -and
  -not [string]::IsNullOrWhiteSpace($env:FLEET360_RELEASE_STORE_PASSWORD) -and
  -not [string]::IsNullOrWhiteSpace($env:FLEET360_RELEASE_KEY_ALIAS) -and
  -not [string]::IsNullOrWhiteSpace($env:FLEET360_RELEASE_KEY_PASSWORD)
)
if (-not $hasEnvSigning -and -not (Test-Path $propsFile)) {
  throw "Release signing credentials not found. Run scripts\generate-android-keystore.ps1 or set FLEET360_RELEASE_* environment variables."
}

# Ensure android/app/build.gradle has signingConfigs.release wired (restore from template if needed)
$gradlePath = Join-Path $repoRoot "android\app\build.gradle"
$templatePath = Join-Path $repoRoot "scripts\templates\android-app-build.gradle.release.template"
$currentGradle = [System.IO.File]::ReadAllText($gradlePath)
if ($currentGradle -notmatch 'signingConfigs\s*\{') {
  Write-Host "Applying release signing template to android/app/build.gradle..." -ForegroundColor Yellow
  Copy-Item $templatePath $gradlePath -Force
}

$gradleTasks = @()
if (-not $BundleOnly) { $gradleTasks += ":app:assembleRelease" }
if (-not $ApkOnly) { $gradleTasks += ":app:bundleRelease" }
if ($gradleTasks.Count -eq 0) {
  throw "Cannot specify both -ApkOnly and -BundleOnly."
}

$outDir = Join-Path $repoRoot "dist-release"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$stringsPath = Join-Path $repoRoot "android\app\src\main\res\values\strings.xml"
$capJsonPath = Join-Path $repoRoot "android\app\src\main\assets\capacitor.config.json"

$origStrings = [System.IO.File]::ReadAllText($stringsPath)
$origGradle = [System.IO.File]::ReadAllText($gradlePath)
$origCapJson = if (Test-Path $capJsonPath) { [System.IO.File]::ReadAllText($capJsonPath) } else { $null }

function Assert-ReleaseSignature {
  param(
    [string]$ApkPath,
    [string]$AabPath
  )

  if ($ApkPath -and (Test-Path $ApkPath) -and $apksigner) {
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $verifyOut = & $apksigner verify --verbose --print-certs $ApkPath 2>&1
    $exitCode = $LASTEXITCODE
    $ErrorActionPreference = $prevPref
    if ($exitCode -ne 0) {
      throw "apksigner verification FAILED for $ApkPath"
    }
    $verifyText = ($verifyOut -join "`n")
    if ($verifyText -match "CN=Android Debug") {
      throw "SECURITY BLOCK: $ApkPath is signed with the Android Debug certificate instead of a release keystore!"
    }
    Write-Host "  [OK] apksigner verified release APK (v1/v2/v3):" -ForegroundColor Green
    $verifyOut | Select-String -Pattern "Verified using v[123] scheme|Signer #1 certificate (DN|SHA-256)" | ForEach-Object {
      Write-Host "       $_"
    }
  }

  if ($AabPath -and (Test-Path $AabPath) -and (Test-Path $jarsigner)) {
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $jsOut = & $jarsigner -verify -certs $AabPath 2>&1
    $exitCode = $LASTEXITCODE
    $ErrorActionPreference = $prevPref
    if ($exitCode -ne 0) {
      throw "jarsigner verification FAILED for $AabPath"
    }
    $jsText = ($jsOut -join "`n")
    if ($jsText -match "CN=Android Debug") {
      throw "SECURITY BLOCK: $AabPath is signed with the Android Debug certificate instead of a release keystore!"
    }
    Write-Host "  [OK] jarsigner verified Play Store AAB: $AabPath" -ForegroundColor Green

    # Google Play 16 KB memory page-size guard: verify no 4 KB-aligned 64-bit native .so files remain
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::OpenRead($AabPath)
    try {
      $native64 = $zip.Entries | Where-Object { $_.FullName -match 'base/lib/(arm64-v8a|x86_64)/.+\.so$' }
      if ($native64.Count -eq 0) {
        Write-Host "  [OK] 16 KB page-size compliant (0 native 64-bit .so libraries in AAB)" -ForegroundColor Green
      } else {
        throw "PLAY STORE 16 KB GUARD: Found $($native64.Count) native 64-bit .so library(ies) in $($AabPath): $(($native64 | ForEach-Object { $_.FullName }) -join ', '). Verify 16 KB ELF alignment before upload."
      }
    } finally {
      $zip.Dispose()
    }
  }
}

try {
  if ($App -eq "driver" -or $App -eq "both") {
    Write-Host "`n=== Building Signed Fleet360 Driver v$DriverVersionName (code $DriverVersionCode) ===" -ForegroundColor Cyan

    if (-not $SkipWebBuild) {
      Push-Location (Join-Path $repoRoot "mobile-app")
      try {
        & npx next build
        if ($LASTEXITCODE -ne 0) { throw "mobile-app next build failed" }
      } finally {
        Pop-Location
      }
      Push-Location $repoRoot
      try {
        & npx cap copy android
        if ($LASTEXITCODE -ne 0) { throw "cap copy android failed" }
      } finally {
        Pop-Location
      }
    }

    $driverStrings = @"
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">Fleet360 Driver</string>
    <string name="title_activity_main">Fleet360 Driver</string>
    <string name="package_name">com.fleet360.driver</string>
    <string name="custom_url_scheme">com.fleet360.driver</string>
</resources>
"@
    [System.IO.File]::WriteAllText($stringsPath, $driverStrings, $utf8NoBom)

    $driverGradle = $origGradle `
      -replace 'applicationId "com\.fleet360\.[a-zA-Z0-9_]+"', 'applicationId "com.fleet360.driver"' `
      -replace 'versionCode \d+', "versionCode $DriverVersionCode" `
      -replace 'versionName "[^"]+"', "versionName `"$DriverVersionName`""
    [System.IO.File]::WriteAllText($gradlePath, $driverGradle, $utf8NoBom)

    Push-Location (Join-Path $repoRoot "android")
    try {
      & .\gradlew.bat @gradleTasks --no-daemon
      if ($LASTEXITCODE -ne 0) { throw "Gradle Driver release build failed with exit code $LASTEXITCODE" }
    } finally {
      Pop-Location
    }

    $driverApkDest = $null
    $driverAabDest = $null
    if (-not $BundleOnly) {
      $driverApkDest = Join-Path $outDir "Fleet360-Driver-v$DriverVersionName-release.apk"
      Copy-Item (Join-Path $repoRoot "android\app\build\outputs\apk\release\app-release.apk") $driverApkDest -Force
    }
    if (-not $ApkOnly) {
      $driverAabDest = Join-Path $outDir "Fleet360-Driver-v$DriverVersionName-release.aab"
      Copy-Item (Join-Path $repoRoot "android\app\build\outputs\bundle\release\app-release.aab") $driverAabDest -Force
    }
    Assert-ReleaseSignature -ApkPath $driverApkDest -AabPath $driverAabDest
  }

  if ($App -eq "technician" -or $App -eq "both") {
    Write-Host "`n=== Building Signed Fleet360 Technician v$TechnicianVersionName (code $TechnicianVersionCode) ===" -ForegroundColor Cyan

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
      -replace 'versionCode \d+', "versionCode $TechnicianVersionCode" `
      -replace 'versionName "[^"]+"', "versionName `"$TechnicianVersionName`""
    [System.IO.File]::WriteAllText($gradlePath, $techGradle, $utf8NoBom)

    $techCapJson = @"
{
  "appId": "com.fleet360.technician",
  "appName": "Fleet360 Field Technician",
  "webDir": "out/driver",
  "backgroundColor": "#0F172A",
  "server": {
    "url": "$TechnicianAppUrl",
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

    Push-Location (Join-Path $repoRoot "android")
    try {
      & .\gradlew.bat @gradleTasks --no-daemon
      if ($LASTEXITCODE -ne 0) { throw "Gradle Technician release build failed with exit code $LASTEXITCODE" }
    } finally {
      Pop-Location
    }

    $techApkDest = $null
    $techAabDest = $null
    if (-not $BundleOnly) {
      $techApkDest = Join-Path $outDir "Fleet360-Technician-v$TechnicianVersionName-release.apk"
      Copy-Item (Join-Path $repoRoot "android\app\build\outputs\apk\release\app-release.apk") $techApkDest -Force
    }
    if (-not $ApkOnly) {
      $techAabDest = Join-Path $outDir "Fleet360-Technician-v$TechnicianVersionName-release.aab"
      Copy-Item (Join-Path $repoRoot "android\app\build\outputs\bundle\release\app-release.aab") $techAabDest -Force
    }
    Assert-ReleaseSignature -ApkPath $techApkDest -AabPath $techAabDest
  }

  Write-Host "`n=== Release Artifacts Ready in $outDir ===" -ForegroundColor Green
  Get-ChildItem -Path $outDir -File | ForEach-Object {
    $sha = (Get-FileHash $_.FullName -Algorithm SHA256).Hash
    Write-Host ("{0,-42} {1,10:N0} bytes  SHA256={2}" -f $_.Name, $_.Length, $sha)
  }
} finally {
  # Restore default Driver project configuration
  [System.IO.File]::WriteAllText($stringsPath, $origStrings, $utf8NoBom)
  [System.IO.File]::WriteAllText($gradlePath, $origGradle, $utf8NoBom)
  if ($null -ne $origCapJson) {
    [System.IO.File]::WriteAllText($capJsonPath, $origCapJson, $utf8NoBom)
  }
}
