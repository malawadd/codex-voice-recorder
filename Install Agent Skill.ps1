$ErrorActionPreference = 'Stop'
$recorderSkillName = 'codex-voice-recorder'
$recorderSkillSource = Join-Path $PSScriptRoot "agent-skill/$recorderSkillName"
$recorderCodexRoot = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path ([Environment]::GetFolderPath('UserProfile')) '.codex' }
$recorderSkillDestination = Join-Path $recorderCodexRoot "skills/$recorderSkillName"
$recorderSkillFiles = @('SKILL.md', 'agents/openai.yaml', 'scripts/voice.mjs', 'scripts/voice.ps1')

foreach ($recorderSkillFile in $recorderSkillFiles) {
    $recorderFileSource = Join-Path $recorderSkillSource $recorderSkillFile
    $recorderFileDestination = Join-Path $recorderSkillDestination $recorderSkillFile
    $null = New-Item -ItemType Directory -Path (Split-Path -Parent $recorderFileDestination) -Force
    Copy-Item -LiteralPath $recorderFileSource -Destination $recorderFileDestination -Force
}
$recorderInstall = @{ appDirectory = $PSScriptRoot } | ConvertTo-Json -Compress
[IO.File]::WriteAllText((Join-Path $recorderSkillDestination 'companion.json'), $recorderInstall, [Text.UTF8Encoding]::new($false))
Write-Output "Installed the Codex Voice Recorder skill in $recorderSkillDestination"
