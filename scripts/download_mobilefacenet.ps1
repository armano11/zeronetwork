# Download MobileFaceNet TFLite (pre-converted, ~4.4MB, 192-D output).
#
# This is a FALLBACK for users who can't run the full PyTorch -> ONNX -> TFLite
# conversion pipeline. MobileFaceNet is a publicly available face recognition
# model with similar accuracy to EdgeFace-XS, just at 192-D instead of 512-D.
#
# IMPORTANT: if you use this, update src/ai/modelManifest.ts to:
#   - EMBEDDING_DIM = 192  (or zero-pad 192->512 if you want to keep 512)
#   - output shape = [1, 192]
#
# Run from PowerShell:  .\scripts\download_mobilefacenet.ps1
[CmdletBinding()]
param(
  [string]$OutDir = "$PSScriptRoot\..\assets\models",
  [string]$Url     = "https://github.com/syaringan357/Android-MobileFaceNet-MTCNN-FaceAntiSpoofing/raw/master/app/src/main/assets/MobileFaceNet.tflite"
)

$ErrorActionPreference = "Stop"
$dest = Join-Path $OutDir "mobilefacenet.tflite"

if (-not (Test-Path -LiteralPath $OutDir)) {
  New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
}

if (Test-Path -LiteralPath $dest) {
  Write-Host "  + Already present: $dest"
} else {
  Write-Host "  + Downloading $Url"
  Write-Host "               -> $dest"
  try {
    Invoke-WebRequest -Uri $Url -OutFile $dest -UseBasicParsing
  } catch {
    Write-Error "Download failed: $_"
    exit 1
  }
}

# SHA-256 + legacy-hash check
$bytes = [System.IO.File]::ReadAllBytes($dest)
$sha   = [System.Security.Cryptography.SHA256]::Create().ComputeHash($bytes)
$hex   = -join ($sha | ForEach-Object { $_.ToString("x2") })
Write-Host "  + Size: $($bytes.Length) bytes"
Write-Host "  + SHA-256: $hex"

$legacyBad = "c4149e63f56056d9a564ceed1d96a84d7a50d90b0ff1da01f72afabe752ef097"
if ($hex -eq $legacyBad -or $bytes.Length -eq 4276100) {
  Write-Host "  X This is the LEGACY ImageNet MobileNet file. Aborting." -ForegroundColor Red
  exit 1
}

if ([System.Text.Encoding]::ASCII.GetString($bytes[0..9]) -notmatch "TFL3") {
  Write-Host "  X File does not start with the TFLite magic. Not a valid TFLite model." -ForegroundColor Red
  exit 1
}

Write-Host "  + Valid TFLite model. Drop it in assets/models/ and update modelManifest.ts" -ForegroundColor Green
Write-Host "  + (192-D output -> set EMBEDDING_DIM = 192 OR zero-pad 192->512)"
