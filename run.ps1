$ErrorActionPreference = 'Stop'

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw 'Install Node.js 22.19 or newer, then reopen PowerShell.'
}

if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'node_modules/@earendil-works/pi-coding-agent/package.json') -PathType Leaf)) {
    throw 'Pi dependencies are missing. From the repository root, run: npm.cmd ci --ignore-scripts'
}

if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'packages/ai/src/providers/data/.manifest.json') -PathType Leaf)) {
    throw 'Pi model data is missing. From the repository root, run: npm.cmd run hydrate:model-data'
}

# Use the upstream source launcher and keep the caller's working directory.
& (Join-Path $PSScriptRoot 'pi-test.ps1') @args
exit $LASTEXITCODE
