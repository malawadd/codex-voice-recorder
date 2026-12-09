param(
    [string] $Destination = 'voice-recorder-portable',
    [string] $NodeExecutable,
    [string] $BrowserDirectory
)

$ErrorActionPreference = 'Stop'
$recorderSource = Split-Path -Parent $PSScriptRoot
$recorderWorkspace = Split-Path -Parent $recorderSource
$recorderDestination = if ([IO.Path]::IsPathRooted($Destination)) { [IO.Path]::GetFullPath($Destination) } else { [IO.Path]::GetFullPath((Join-Path $recorderWorkspace $Destination)) }
if ((Split-Path -Parent $recorderDestination) -ne $recorderWorkspace -or (Test-Path -LiteralPath $recorderDestination)) {
    throw 'Choose a new destination folder next to the source folder.'
}
if (!$NodeExecutable) { $NodeExecutable = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source }
if ((& $NodeExecutable -p 'process.platform + "-" + process.arch') -ne 'win32-x64') { throw 'Use a Windows x64 Node executable.' }
$recorderNodeLicense = Join-Path (Split-Path -Parent $NodeExecutable) 'LICENSE'
$recorderBrowsers = Get-Content (Join-Path $recorderSource 'node_modules/playwright-core/browsers.json') -Raw | ConvertFrom-Json
$recorderRevision = ($recorderBrowsers.browsers | Where-Object name -eq 'chromium-headless-shell').revision
if (!$BrowserDirectory) {
    $recorderCache = if ($env:PLAYWRIGHT_BROWSERS_PATH -and $env:PLAYWRIGHT_BROWSERS_PATH -ne '0') { $env:PLAYWRIGHT_BROWSERS_PATH } else { Join-Path $env:LOCALAPPDATA 'ms-playwright' }
    $BrowserDirectory = Join-Path $recorderCache "chromium_headless_shell-$recorderRevision/chrome-headless-shell-win64"
}
$recorderRequired = @($recorderNodeLicense, (Join-Path $BrowserDirectory 'chrome-headless-shell.exe'), (Join-Path $BrowserDirectory 'LICENSE.headless_shell'), (Join-Path $recorderSource 'build/index.html'))
foreach ($recorderRequiredFile in $recorderRequired) {
    if (!(Test-Path -LiteralPath $recorderRequiredFile -PathType Leaf)) { throw "Required file missing: $recorderRequiredFile" }
}

$recorderRuntime = Join-Path $recorderDestination '.runtime'
$recorderBrowser = Join-Path $recorderDestination 'browser/chrome-headless-shell-win64'
$recorderPackages = Join-Path $recorderDestination 'node_modules'
$null = New-Item -ItemType Directory -Path $recorderRuntime, $recorderBrowser, $recorderPackages
Copy-Item -LiteralPath $NodeExecutable -Destination (Join-Path $recorderRuntime 'node.exe')
Copy-Item -LiteralPath $recorderNodeLicense -Destination (Join-Path $recorderRuntime 'LICENSE')
Get-ChildItem -LiteralPath $BrowserDirectory | Where-Object { $_.Name -notin @('debug.log', 'Crashpad') } | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination $recorderBrowser -Recurse
}
foreach ($recorderDependency in @('playwright', 'playwright-core')) {
    Copy-Item -LiteralPath (Join-Path $recorderSource "node_modules/$recorderDependency") -Destination $recorderPackages -Recurse
}
foreach ($recorderItem in @('build', 'engine', 'agent-skill', 'cli.mjs', 'narration.mjs', 'server.mjs', 'package.json', 'README.md', 'Install Agent Skill.ps1', 'Launch Voice Recorder.cmd', 'Voice Recorder CLI.cmd')) {
    Copy-Item -LiteralPath (Join-Path $recorderSource $recorderItem) -Destination $recorderDestination -Recurse
}
Write-Output "Portable Voice Recorder is ready at $recorderDestination"
