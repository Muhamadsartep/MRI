#Requires -RunAsAdministrator
[CmdletBinding(SupportsShouldProcess)]
param()

$ErrorActionPreference = 'Stop'
$id = 'RISBackend'
$serviceDir = Join-Path $env:ProgramFiles $id
$wrapper = Join-Path $serviceDir "$id.exe"
$xmlFile = Join-Path $serviceDir "$id.xml"
$service = Get-Service -Name $id -ErrorAction SilentlyContinue

if (($service -or (Test-Path -LiteralPath $serviceDir)) -and
    $PSCmdlet.ShouldProcess($id, 'Stop and remove the backend service registration and wrapper')) {
    if ((Test-Path -LiteralPath $serviceDir) -and
        ((Get-Item -LiteralPath $serviceDir -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "The service directory cannot be a reparse point: $serviceDir"
    }
    if ($service) {
        if ($service.Status -ne 'Stopped') {
            # Ask WinSW/SCM to stop it cleanly; do not force-kill the backend.
            if ($service.Status -ne 'StopPending') { Stop-Service -Name $id }
            $service.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(45))
        }
        $service.Dispose()
        if (-not (Test-Path -LiteralPath $wrapper -PathType Leaf)) {
            throw "Service wrapper missing: $wrapper. Restore it before uninstalling."
        }
        & $wrapper uninstall
        if ($LASTEXITCODE -ne 0) { throw "WinSW could not unregister $id." }
    }
    foreach ($file in @($wrapper, $xmlFile)) {
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
    Write-Output "Removed $id. Logs, application files, databases and imaging data were kept."
}
