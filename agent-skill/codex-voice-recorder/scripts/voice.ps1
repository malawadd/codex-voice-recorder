$ErrorActionPreference = 'Stop'
$recorderInstallPath = Join-Path (Split-Path -Parent $PSScriptRoot) 'companion.json'
$recorderInstalledApp = if (Test-Path -LiteralPath $recorderInstallPath) {
    (Get-Content -LiteralPath $recorderInstallPath -Raw | ConvertFrom-Json).appDirectory
}
$recorderAdjacentApp = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
$recorderNode = $null
foreach ($recorderApp in @($env:CODEX_VOICE_RECORDER_HOME, $recorderInstalledApp, $recorderAdjacentApp)) {
    if (!$recorderApp) { continue }
    if (!(Test-Path -LiteralPath (Join-Path $recorderApp 'cli.mjs') -PathType Leaf)) { continue }
    $recorderPackagedNode = Join-Path $recorderApp '.runtime/node.exe'
    if (Test-Path -LiteralPath $recorderPackagedNode -PathType Leaf) {
        $recorderNode = $recorderPackagedNode
        break
    }
}
if (!$recorderNode) { $recorderNode = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source }
& $recorderNode (Join-Path $PSScriptRoot 'voice.mjs') @args
exit $LASTEXITCODE
