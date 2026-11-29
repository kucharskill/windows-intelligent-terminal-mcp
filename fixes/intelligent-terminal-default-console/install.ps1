param()

$ErrorActionPreference = 'Stop'
$directory = Join-Path $env:LOCALAPPDATA 'WindowsIntelligentTerminalFix'
$filename = 'repair-default-terminal.ps1'
$destination = Join-Path $directory $filename
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$sourceUrl = 'https://raw.githubusercontent.com/kucharskill/windows-intelligent-terminal-mcp/main/fixes/intelligent-terminal-default-console/repair-default-terminal.ps1'
$owner = 'IntelligentTerminalProxyRepair'
$proxyPath = 'HKCU:\Software\Classes\CLSID\{BA251D6A-94D2-4523-AAA0-9477EE21766E}'
$runPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'

$package = Get-AppxPackage -Name Microsoft.IntelligentTerminal |
    Where-Object { $_.PackageFamilyName -eq 'Microsoft.IntelligentTerminal_8wekyb3d8bbwe' -and !$_.IsResourcePackage } |
    Sort-Object Version -Descending | Select-Object -First 1
if (!$package) { throw 'Install Microsoft Intelligent Terminal Release before installing this fix.' }

$previousPath = $null
$run = Get-Item -LiteralPath $runPath -ErrorAction SilentlyContinue
$startup = if ($run) { $run.GetValue($owner) }
if ($startup) {
    $prefixes = @(
        ('"{0}" -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "' -f $powershell),
        ('"{0}" -NoProfile -NonInteractive -WindowStyle Hidden -File "' -f $powershell)
    )
    $prefix = $prefixes | Where-Object { $startup.StartsWith($_) } | Select-Object -First 1
    $suffix = '" -Mode Refresh'
    if (!$prefix -or !$startup.EndsWith($suffix)) {
        throw 'The existing startup entry belongs to another command.'
    }
    $previousPath = $startup.Substring($prefix.Length, $startup.Length - $prefix.Length - $suffix.Length)
    $proxy = Get-Item -LiteralPath $proxyPath -ErrorAction SilentlyContinue
    if (!$proxy -or $proxy.GetValue($owner) -ne 1 -or
        [IO.Path]::GetFileName($previousPath) -ne $filename) {
        throw 'The existing startup entry is not owned by this fix.'
    }
}

New-Item -ItemType Directory -Path $directory -Force | Out-Null
$staging = Join-Path $directory ([guid]::NewGuid().ToString() + '.ps1')
$previousBytes = if (Test-Path -LiteralPath $destination) { [IO.File]::ReadAllBytes($destination) }
try {
    $localSource = if ($PSScriptRoot) { Join-Path $PSScriptRoot $filename }
    if ($localSource -and (Test-Path -LiteralPath $localSource)) {
        Copy-Item -LiteralPath $localSource -Destination $staging
    } else {
        $previousProtocol = [Net.ServicePointManager]::SecurityProtocol
        try {
            [Net.ServicePointManager]::SecurityProtocol = $previousProtocol -bor [Net.SecurityProtocolType]::Tls12
            Invoke-WebRequest -UseBasicParsing -Uri $sourceUrl -OutFile $staging
        } finally {
            [Net.ServicePointManager]::SecurityProtocol = $previousProtocol
        }
    }
    $tokens = $null
    $parseErrors = $null
    [void][Management.Automation.Language.Parser]::ParseFile($staging, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors.Count) { throw 'The downloaded fix is not valid PowerShell.' }
    Move-Item -LiteralPath $staging -Destination $destination -Force
    $arguments = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $destination, '-Mode', 'Install')
    if ($previousPath) { $arguments += @('-PreviousScriptPath', $previousPath) }
    & $powershell @arguments
    if ($LASTEXITCODE -ne 0) { throw 'The fix could not be installed.' }
} catch {
    if ($null -ne $previousBytes) {
        [IO.File]::WriteAllBytes($destination, $previousBytes)
    } elseif (Test-Path -LiteralPath $destination) {
        Remove-Item -LiteralPath $destination
    }
    throw
} finally {
    if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath $staging }
}

Write-Output "Installed in $directory"
Write-Output 'Restart Intelligent Terminal before testing a new console.'
Write-Output 'To uninstall:'
Write-Output ('& "{0}" -NoProfile -ExecutionPolicy Bypass -File "{1}" -Mode Remove' -f $powershell, $destination)
