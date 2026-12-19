#Requires -RunAsAdministrator
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$WinSWPath,
    [string]$ProjectRoot = (Split-Path -Parent $PSScriptRoot),
    [string]$NodeExe = (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
    [switch]$NoStart
)

$ErrorActionPreference = 'Stop'
$id = 'RISBackend'
$serviceDir = Join-Path $env:ProgramFiles $id
$wrapper = Join-Path $serviceDir "$id.exe"
$xmlFile = Join-Path $serviceDir "$id.xml"
$root = (Resolve-Path -LiteralPath $ProjectRoot).ProviderPath
$backend = Join-Path $root 'backend'
$node = (Resolve-Path -LiteralPath $NodeExe).ProviderPath
$winSW = (Resolve-Path -LiteralPath $WinSWPath).ProviderPath

if (Get-Service -Name $id -ErrorAction SilentlyContinue) {
    throw "$id is already installed. Use the uninstall script before reinstalling."
}
foreach ($file in @($node, $winSW, (Join-Path $backend '.env'), (Join-Path $backend 'dist\index.js'), (Join-Path $root 'frontend\dist\index.html'))) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Required file not found: $file" }
}
if ($node -notlike '*.exe' -or $winSW -notlike '*.exe') { throw 'NodeExe and WinSWPath must be native Windows executables.' }
if (Test-Path -LiteralPath $serviceDir) {
    if ((Get-Item -LiteralPath $serviceDir -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "The service directory cannot be a reparse point: $serviceDir"
    }
    if ((Test-Path -LiteralPath $wrapper) -or (Test-Path -LiteralPath $xmlFile)) {
        throw "Existing wrapper files in $serviceDir; remove the previous service using the uninstall script."
    }
}

$null = New-Item -ItemType Directory -Path $serviceDir -Force
$logDir = Join-Path $serviceDir 'logs'
$null = New-Item -ItemType Directory -Path $logDir -Force
if ((Get-Item -LiteralPath $logDir -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw "The log directory cannot be a reparse point: $logDir"
}
& icacls.exe $logDir /grant '*S-1-5-19:(OI)(CI)M' | Out-Null # LocalService
if ($LASTEXITCODE -ne 0) { throw 'Could not grant LocalService access to the log directory.' }

$exeXml = [Security.SecurityElement]::Escape($node)
$workXml = [Security.SecurityElement]::Escape($backend)
$logXml = [Security.SecurityElement]::Escape($logDir)
$config = @"
<service>
  <id>$id</id>
  <name>RIS Backend</name>
  <description>RIS API and staff/patient web application</description>
  <executable>$exeXml</executable>
  <arguments>dist/index.js</arguments>
  <workingdirectory>$workXml</workingdirectory>
  <env name="NODE_ENV" value="production"/>
  <serviceaccount><username>NT AUTHORITY\LocalService</username></serviceaccount>
  <startmode>Automatic</startmode>
  <delayedAutoStart>true</delayedAutoStart>
  <stoptimeout>30 sec</stoptimeout>
  <onfailure action="restart" delay="10 sec"/>
  <onfailure action="restart" delay="30 sec"/>
  <resetfailure>1 hour</resetfailure>
  <logpath>$logXml</logpath>
  <log mode="roll-by-size"><sizeThreshold>10240</sizeThreshold><keepFiles>5</keepFiles></log>
</service>
"@

Copy-Item -LiteralPath $winSW -Destination $wrapper
[IO.File]::WriteAllText($xmlFile, $config, [Text.UTF8Encoding]::new($false))
& $wrapper install
if ($LASTEXITCODE -ne 0) { throw "WinSW could not register $id. Inspect the logs in $logDir." }
if (-not $NoStart) { Start-Service -Name $id }
Write-Output "Installed $id. Logs: $logDir. Verify backend /health and the Orthanc callback after startup."
