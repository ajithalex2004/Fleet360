param(
  [string]$SigningDir = (Join-Path $HOME ".fleet360-signing"),
  [string]$KeystoreFileName = "fleet360-upload-keystore.jks",
  [string]$KeyAlias = "fleet360-release",
  [string]$DName = "CN=Fleet360 Logistics Solutions, OU=Mobile Engineering, O=Fleet360, L=Abu Dhabi, ST=Abu Dhabi, C=AE",
  [int]$ValidityDays = 10000,
  [switch]$Force
)

$ErrorActionPreference = "Stop"
$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

# Locate keytool from Android Studio JBR, JAVA_HOME, or local JDK
$keytoolCandidates = @(
  $(if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME "bin\keytool.exe" }),
  "C:\Program Files\Android\Android Studio\jbr\bin\keytool.exe"
) | Where-Object { $_ -and (Test-Path $_) }

if ($keytoolCandidates.Count -eq 0) {
  throw "Could not find keytool.exe. Install Android Studio / JDK 21 or set JAVA_HOME."
}
$keytool = $keytoolCandidates[0]

# Refuse to place a release keystore inside the git repository
$resolvedSigningDir = [System.IO.Path]::GetFullPath($SigningDir)
$resolvedRepoRoot = [System.IO.Path]::GetFullPath($repoRoot.Path)
if ($resolvedSigningDir.StartsWith($resolvedRepoRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "Refusing to create release keystore inside the git repository ($resolvedRepoRoot). Use an external directory such as $HOME\.fleet360-signing."
}

New-Item -ItemType Directory -Force -Path $resolvedSigningDir | Out-Null
$ksPath = Join-Path $resolvedSigningDir $KeystoreFileName
$propsBackup = Join-Path $resolvedSigningDir "keystore.properties"
$propsLocal = Join-Path $resolvedRepoRoot "android\keystore.properties"

if ((Test-Path $ksPath) -and (-not $Force)) {
  Write-Host "Release keystore already exists at: $ksPath" -ForegroundColor Yellow
  Write-Host "Pass -Force only if you intentionally want to rotate/replace the keystore." -ForegroundColor Yellow
  exit 0
}

if ((Test-Path $ksPath) -and $Force) {
  Remove-Item $ksPath -Force
}

# Generate cryptographically random 32-character password (never printed to stdout)
$alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
$randBytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($randBytes)
$generatedPassword = -join ($randBytes | ForEach-Object { $alphabet[$_ % $alphabet.Length] })

$prevPref = $ErrorActionPreference
$ErrorActionPreference = "Continue"
& $keytool -genkeypair `
  -keystore $ksPath `
  -storetype PKCS12 `
  -keyalg RSA `
  -keysize 2048 `
  -sigalg SHA256withRSA `
  -validity $ValidityDays `
  -alias $KeyAlias `
  -storepass $generatedPassword `
  -keypass $generatedPassword `
  -dname $DName 2>&1 | Out-Null
$exitCode = $LASTEXITCODE
$ErrorActionPreference = $prevPref

if ($exitCode -ne 0) {
  throw "keytool -genkeypair failed with exit code $exitCode"
}

$escapedKsPath = $ksPath.Replace('\', '/')
$propsContent = @"
# Fleet360 Android Release Upload Keystore Configuration (GITIGNORED — NEVER COMMIT)
storeFile=$escapedKsPath
storePassword=$generatedPassword
keyAlias=$KeyAlias
keyPassword=$generatedPassword
"@

[System.IO.File]::WriteAllText($propsBackup, $propsContent, $utf8NoBom)
if (Test-Path (Join-Path $resolvedRepoRoot "android")) {
  [System.IO.File]::WriteAllText($propsLocal, $propsContent, $utf8NoBom)
}

Write-Host "`n=== Fleet360 Release Upload Keystore Created ===" -ForegroundColor Green
Write-Host "Keystore file : $ksPath"
Write-Host "Local config  : $propsLocal (gitignored)"
Write-Host "Backup config : $propsBackup"
Write-Host "IMPORTANT     : Back up both files in your password manager / HSM. Losing this keystore prevents updating existing Google Play / MDM installs." -ForegroundColor Yellow

$ErrorActionPreference = "Continue"
$certOutput = & $keytool -list -v -keystore $ksPath -storepass $generatedPassword -alias $KeyAlias 2>&1
Write-Host "`nPublic Certificate Fingerprints (safe for Google Play App Signing & Firebase Console):" -ForegroundColor Cyan
$certOutput | Select-String -Pattern "Owner:|Valid from:|SHA1:|SHA256:|Signature algorithm name:"
