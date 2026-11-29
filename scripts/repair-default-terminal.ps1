param(
    [ValidateSet('Install', 'Refresh', 'Status', 'Remove')]
    [string]$Mode = 'Refresh'
)

$ErrorActionPreference = 'Stop'
$installed = Join-Path $env:LOCALAPPDATA 'WindowsIntelligentTerminalFix\repair-default-terminal.ps1'
$repair = if (Test-Path -LiteralPath $installed) { $installed } else {
    Join-Path $PSScriptRoot '..\fixes\intelligent-terminal-default-console\repair-default-terminal.ps1'
}
& $repair -Mode $Mode -PreviousScriptPath $PSCommandPath
