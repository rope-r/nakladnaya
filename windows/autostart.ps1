param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$startup = [Environment]::GetFolderPath('Startup')
$linkPath = Join-Path $startup 'JAAN Print.lnk'
if ($Remove) {
    if (Test-Path -LiteralPath $linkPath) { Remove-Item -LiteralPath $linkPath }
    Write-Host 'JAAN autostart removed.'
} else {
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($linkPath)
    $shortcut.TargetPath = Join-Path $PSScriptRoot 'JAAN Print Server.bat'
    $shortcut.WorkingDirectory = $PSScriptRoot
    $shortcut.WindowStyle = 1
    $shortcut.Description = 'JAAN Print - start after Windows sign-in'
    $shortcut.Save()
    Write-Host 'JAAN autostart installed for the current Windows user.'
    Write-Host 'Keep this folder in its current location.'
}
