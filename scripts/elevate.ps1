param(
    [Parameter(Mandatory)][string]$NodeExe,
    [Parameter(Mandatory)][string]$ScriptPath,
    [Parameter(Mandatory)][string]$PipeName,
    [Parameter(Mandatory)][string]$Token,
    [ValidateSet('serve', 'list', 'doctor')][string]$Operation = 'serve'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
try {
    $launchArguments = '"{0}" --elevated-pipe "{1}" --token {2} --operation {3}' -f $ScriptPath, $PipeName, $Token, $Operation
    $elevatedProcess = Start-Process -FilePath $NodeExe -Verb RunAs -WindowStyle Hidden -ArgumentList $launchArguments -Wait -PassThru
    exit $elevatedProcess.ExitCode
} catch {
    [Console]::Error.WriteLine('UAC launch failed or was cancelled: ' + $_.Exception.Message)
    exit 1
}
