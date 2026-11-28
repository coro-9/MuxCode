#Requires -Version 5.1
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# clean.ps1 — remove build outputs only (never user projects, distros, data).
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Get-ChildItem "$root" -Include 'dist','out','node_modules' -Recurse -Directory -ErrorAction SilentlyContinue |
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
Write-Host 'clean OK'
