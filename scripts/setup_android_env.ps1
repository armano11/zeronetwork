# ============================================================
# Zero-Network Android Dev Environment Setup Script
# Downloads and installs: JDK 17 + Android Command-Line Tools
# ============================================================

$ErrorActionPreference = "Stop"
[System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12

$INSTALL_DIR = "C:\AndroidDev"
$JAVA_DIR = "$INSTALL_DIR\jdk17"
$ANDROID_SDK_DIR = "$INSTALL_DIR\android-sdk"
$TOOLS_DIR = "$ANDROID_SDK_DIR\cmdline-tools\latest"

Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  Zero-Network Android Dev Setup" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

# 1 — Create install directory
New-Item -ItemType Directory -Force -Path $INSTALL_DIR | Out-Null
New-Item -ItemType Directory -Force -Path $JAVA_DIR | Out-Null
New-Item -ItemType Directory -Force -Path $ANDROID_SDK_DIR | Out-Null
Write-Host "[1/5] Created directories at $INSTALL_DIR" -ForegroundColor Green

# 2 — Download Eclipse Temurin JDK 17 (ZIP, no MSI needed)
$JDK_URL = "https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.10%2B7/OpenJDK17U-jdk_x64_windows_hotspot_17.0.10_7.zip"
$JDK_ZIP = "$INSTALL_DIR\jdk17.zip"

if (-not (Test-Path "$JAVA_DIR\bin\java.exe")) {
    Write-Host "[2/5] Downloading JDK 17 (~180 MB)..." -ForegroundColor Yellow
    Invoke-WebRequest -Uri $JDK_URL -OutFile $JDK_ZIP -UseBasicParsing
    Write-Host "      Extracting JDK..." -ForegroundColor Yellow
    Expand-Archive -Path $JDK_ZIP -DestinationPath $INSTALL_DIR -Force
    # Rename extracted folder to jdk17
    $extracted = Get-ChildItem $INSTALL_DIR -Directory | Where-Object { $_.Name -like "jdk-*" } | Select-Object -First 1
    if ($extracted) {
        Move-Item $extracted.FullName $JAVA_DIR -Force -ErrorAction SilentlyContinue
    }
    Remove-Item $JDK_ZIP -Force -ErrorAction SilentlyContinue
    Write-Host "[2/5] JDK 17 extracted to $JAVA_DIR" -ForegroundColor Green
} else {
    Write-Host "[2/5] JDK 17 already installed, skipping." -ForegroundColor Green
}

# 3 — Download Android Command-Line Tools
$CMDTOOLS_URL = "https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip"
$CMDTOOLS_ZIP = "$INSTALL_DIR\cmdtools.zip"

if (-not (Test-Path "$TOOLS_DIR\bin\sdkmanager.bat")) {
    Write-Host "[3/5] Downloading Android Command-Line Tools (~150 MB)..." -ForegroundColor Yellow
    New-Item -ItemType Directory -Force -Path $TOOLS_DIR | Out-Null
    Invoke-WebRequest -Uri $CMDTOOLS_URL -OutFile $CMDTOOLS_ZIP -UseBasicParsing
    Write-Host "      Extracting Android tools..." -ForegroundColor Yellow
    $TMP = "$INSTALL_DIR\cmdtools_tmp"
    Expand-Archive -Path $CMDTOOLS_ZIP -DestinationPath $TMP -Force
    Copy-Item "$TMP\cmdline-tools\*" $TOOLS_DIR -Recurse -Force
    Remove-Item $TMP -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item $CMDTOOLS_ZIP -Force -ErrorAction SilentlyContinue
    Write-Host "[3/5] Android tools extracted to $TOOLS_DIR" -ForegroundColor Green
} else {
    Write-Host "[3/5] Android Command-Line Tools already installed, skipping." -ForegroundColor Green
}

# 4 — Set environment variables for this session
$env:JAVA_HOME = $JAVA_DIR
$env:ANDROID_HOME = $ANDROID_SDK_DIR
$env:ANDROID_SDK_ROOT = $ANDROID_SDK_DIR
$env:Path = "$JAVA_DIR\bin;$TOOLS_DIR\bin;$ANDROID_SDK_DIR\platform-tools;$ANDROID_SDK_DIR\emulator;$env:Path"

Write-Host "[4/5] Environment variables set for this session" -ForegroundColor Green
Write-Host "      JAVA_HOME = $env:JAVA_HOME"
Write-Host "      ANDROID_HOME = $env:ANDROID_HOME"

# 5 — Persist environment variables for the user
[System.Environment]::SetEnvironmentVariable("JAVA_HOME", $JAVA_DIR, "User")
[System.Environment]::SetEnvironmentVariable("ANDROID_HOME", $ANDROID_SDK_DIR, "User")
[System.Environment]::SetEnvironmentVariable("ANDROID_SDK_ROOT", $ANDROID_SDK_DIR, "User")
$userPath = [System.Environment]::GetEnvironmentVariable("Path", "User")
$addPath = "$JAVA_DIR\bin;$TOOLS_DIR\bin;$ANDROID_SDK_DIR\platform-tools;$ANDROID_SDK_DIR\emulator"
if ($userPath -notlike "*$JAVA_DIR*") {
    [System.Environment]::SetEnvironmentVariable("Path", "$addPath;$userPath", "User")
}

Write-Host "[5/5] Environment variables persisted for future sessions" -ForegroundColor Green

# Verify java
Write-Host ""
Write-Host "Verifying Java..." -ForegroundColor Cyan
& "$JAVA_DIR\bin\java.exe" -version

Write-Host ""
Write-Host "========================================" -ForegroundColor Green
Write-Host "  Setup Complete!" -ForegroundColor Green
Write-Host "========================================" -ForegroundColor Green
Write-Host ""
Write-Host "Next: Accept SDK licenses and install Android platform" -ForegroundColor Yellow
Write-Host "Run: .\scripts\install_android_sdk.ps1" -ForegroundColor Yellow
