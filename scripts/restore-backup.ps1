<#
.SYNOPSIS
  Verified RIS/PACS Backup Restore CLI (Windows PowerShell 5.1+).

.DESCRIPTION
  - Accepts a backup snapshot directory, a backup root (containing snapshots/), or a .tar.gz/.tgz archive.
  - Verifies manifest.json and SHA-256 checksums of every file BEFORE touching DB or disk.
  - Requires explicit -Confirm (or --confirm) to execute the restore.
  - Checks if the RIS backend (RISBackend service or TCP port) is running and aborts unless stopped.
  - Takes a pre-restore safety snapshot (pg_dump -Fc + DATA_DIR copy) before restoring.
  - Restores PostgreSQL with `pg_restore --clean --if-exists` and atomically swaps DATA_DIR.
  - Re-verifies restored DATA_DIR checksums and prints PostgreSQL row counts.
#>
param(
  [Parameter(Position = 0)]
  [string]$Source = "",
  [string]$SnapshotId = "",
  [string]$DatabaseUrl = $env:DATABASE_URL,
  [string]$PgHost = "",
  [string]$PgPort = "",
  [string]$PgUser = "",
  [string]$PgDb = "",
  [string]$PgPassword = $env:PGPASSWORD,
  [string]$DataDir = $env:DATA_DIR,
  [string]$SafetyDir = "",
  [int]$AppPort = 3001,
  [switch]$StopServices,
  [switch]$RestoreOrthanc,
  [switch]$Confirm,
  [switch]$Help,
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$ExtraArgs
)

$ErrorActionPreference = "Stop"

if ($ExtraArgs) {
  foreach ($arg in $ExtraArgs) {
    if ($arg -eq "--confirm") { $Confirm = $true }
    elseif ($arg -eq "--help" -or $arg -eq "-h") { $Help = $true }
    else { throw "Unknown argument: $arg" }
  }
}

if ($Help -or -not $Source) {
  Write-Host @"
Usage: .\scripts\restore-backup.ps1 -Source PATH [options] -Confirm

Options:
  -Source PATH        Backup snapshot directory, backup root (with snapshots/), or .tar.gz/.tgz archive.
  -SnapshotId ID      Specific snapshot ID (YYYY-MM-DD_HHmmss_mmm) when -Source has snapshots/.
  -DatabaseUrl URL    PostgreSQL URL (defaults to env DATABASE_URL or backend\.env).
  -PgHost / -PgPort / -PgUser / -PgDb / -PgPassword   Override PostgreSQL connection fields.
  -DataDir PATH       Target DATA_DIR to restore (defaults to backend\data or backend\.env DATA_DIR).
  -SafetyDir PATH     Directory for pre-restore safety snapshot (default: restore-safety\<timestamp>).
  -AppPort PORT       Backend port to check for a running server (default: 3001).
  -StopServices       Stop Windows service RISBackend before restoring.
  -RestoreOrthanc     Also restore orthanc_index.dump (and orthanc-db\ if present).
  -Confirm            Required to execute restore (also accepts --confirm). Without it, verifies only.
"@
  if (-not $Source -and -not $Help) { exit 1 }
  exit 0
}

function Fail([string]$Message) {
  Write-Error $Message
  exit 1
}

function Get-Sha256HexFromBytes([byte[]]$Bytes) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $hash = $sha.ComputeHash($Bytes)
    return ([System.BitConverter]::ToString($hash)).Replace("-", "").ToLowerInvariant()
  } finally {
    $sha.Dispose()
  }
}

function Get-Sha256HexFromFile([string]$FilePath) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $stream = [System.IO.File]::OpenRead($FilePath)
  try {
    $hash = $sha.ComputeHash($stream)
    return ([System.BitConverter]::ToString($hash)).Replace("-", "").ToLowerInvariant()
  } finally {
    $stream.Dispose()
    $sha.Dispose()
  }
}

function Resolve-PgTool([string]$ToolName) {
  $cmd = Get-Command "$ToolName.exe" -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $pgBase = Join-Path (${env:ProgramFiles} -replace '^$', 'C:\Program Files') "PostgreSQL"
  if (Test-Path $pgBase) {
    $dirs = Get-ChildItem -Path $pgBase -Directory | Where-Object { $_.Name -match '^\d+(\.\d+)*$' } | Sort-Object { [int]($_.Name.Split('.')[0]) } -Descending
    foreach ($d in $dirs) {
      $exe = Join-Path $d.FullName "bin\$ToolName.exe"
      if (Test-Path $exe) { return $exe }
    }
  }
  Fail "$ToolName.exe not found on PATH or under '$pgBase'. Install PostgreSQL client tools."
}

function Read-DotEnvValue([string]$EnvPath, [string]$Key) {
  if (-not (Test-Path $EnvPath)) { return "" }
  foreach ($line in Get-Content -Path $EnvPath -Encoding UTF8) {
    if ($line -match "^\s*$([regex]::Escape($Key))\s*=\s*(.+?)\s*$") {
      $val = $Matches[1].Trim()
      if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
        if ($val.Length -ge 2) { $val = $val.Substring(1, $val.Length - 2) }
      }
      return $val
    }
  }
  return ""
}

if (-not (Test-Path $Source)) { Fail "Backup source does not exist: $Source" }

$pgDumpExe = Resolve-PgTool "pg_dump"
$pgRestoreExe = Resolve-PgTool "pg_restore"
$psqlExe = Resolve-PgTool "psql"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$projectDir = Split-Path -Parent $scriptDir
$envFile = Join-Path $projectDir "backend\.env"

if (-not $DatabaseUrl) { $DatabaseUrl = Read-DotEnvValue $envFile "DATABASE_URL" }
if (-not $DatabaseUrl) { $DatabaseUrl = "postgresql://ris:ris_dev_password@localhost:5432/ris?schema=public" }

if (-not $DataDir) {
  $envData = Read-DotEnvValue $envFile "DATA_DIR"
  if ($envData) {
    if ([System.IO.Path]::IsPathRooted($envData)) { $DataDir = $envData }
    else { $DataDir = Join-Path (Join-Path $projectDir "backend") $envData }
  } else {
    $DataDir = Join-Path $projectDir "backend\data"
  }
}
$DataDir = [System.IO.Path]::GetFullPath($DataDir)

$uri = [System.Uri]$DatabaseUrl
$urlUser = ""
$urlPass = ""
if ($uri.UserInfo) {
  $parts = $uri.UserInfo.Split(":", 2)
  $urlUser = [System.Uri]::UnescapeDataString($parts[0])
  if ($parts.Length -gt 1) { $urlPass = [System.Uri]::UnescapeDataString($parts[1]) }
}
$urlHost = if ($uri.Host) { $uri.Host } else { "localhost" }
$urlPort = if ($uri.Port -gt 0) { [string]$uri.Port } else { "5432" }
$urlDb = [System.Uri]::UnescapeDataString($uri.AbsolutePath.TrimStart("/"))

if (-not $PgHost) { $PgHost = $urlHost }
if (-not $PgPort) { $PgPort = $urlPort }
if (-not $PgUser) { $PgUser = if ($urlUser) { $urlUser } else { "ris" } }
if (-not $PgDb) { $PgDb = if ($urlDb) { $urlDb } else { "ris" } }
if (-not $PgPassword) { $PgPassword = $urlPass }

$tmpExtract = ""
try {
  # ── 1. Resolve snapshot directory ─────────────────────────────────────────────────────────────────
  $backupRoot = ""
  $snapshotDir = ""
  $sourceItem = Get-Item -LiteralPath $Source

  if (-not $sourceItem.PSIsContainer) {
    if ($Source -notmatch '\.(tar\.gz|tgz)$') {
      Fail "Unsupported archive file (expected .tar.gz or .tgz): $Source"
    }
    $tarCmd = Get-Command "tar.exe" -ErrorAction SilentlyContinue
    if (-not $tarCmd) { $tarCmd = Get-Command "tar" -ErrorAction SilentlyContinue }
    if (-not $tarCmd) { Fail "tar is required to extract .tar.gz archives." }

    $tmpExtract = Join-Path ([System.IO.Path]::GetTempPath()) ("ris-restore-extract-" + [guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $tmpExtract -Force | Out-Null
    Write-Host "Extracting archive: $Source"
    & $tarCmd.Source -xzf $sourceItem.FullName -C $tmpExtract
    if ($LASTEXITCODE -ne 0) { Fail "Failed to extract archive (exit $LASTEXITCODE)." }

    if (Test-Path (Join-Path $tmpExtract "manifest.json")) {
      $snapshotDir = $tmpExtract
    } else {
      $found = @(Get-ChildItem -Path $tmpExtract -Directory | Where-Object { Test-Path (Join-Path $_.FullName "manifest.json") })
      if ($found.Count -ne 1) { Fail "Expected 1 manifest.json folder inside archive, found $($found.Count)." }
      $snapshotDir = $found[0].FullName
    }
  } else {
    $resolvedSource = $sourceItem.FullName
    if (Test-Path (Join-Path $resolvedSource "manifest.json")) {
      $snapshotDir = $resolvedSource
    } elseif (Test-Path (Join-Path $resolvedSource "snapshots")) {
      $backupRoot = $resolvedSource
      $snapsRoot = Join-Path $backupRoot "snapshots"
      if ($SnapshotId) {
        $snapshotDir = Join-Path $snapsRoot $SnapshotId
      } else {
        $latest = Get-ChildItem -Path $snapsRoot -Directory |
          Where-Object { $_.Name -match '^\d{4}-\d{2}-\d{2}_\d{6}_\d{3}$' -and (Test-Path (Join-Path $_.FullName "manifest.json")) } |
          Sort-Object Name -Descending |
          Select-Object -First 1
        if (-not $latest) { Fail "No completed snapshots found in $snapsRoot" }
        $snapshotDir = $latest.FullName
      }
    } else {
      Fail "Directory contains neither manifest.json nor snapshots\: $Source"
    }
  }

  $manifestPath = Join-Path $snapshotDir "manifest.json"
  if (-not (Test-Path $manifestPath)) { Fail "Missing manifest.json in $snapshotDir" }

  # ── 2. Verify SHA-256 checksums BEFORE touching anything ──────────────────────────────────────────
  Write-Host "Verifying manifest and SHA-256 checksums in: $snapshotDir"
  $manifest = Get-Content -Path $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($manifest.format -ne "ris-backup-snapshot" -or $manifest.version -ne 1 -or -not $manifest.files) {
    Fail "Invalid manifest.json format or version."
  }

  $sortedFiles = @($manifest.files | Sort-Object { $_.path })
  $sumsBuilder = New-Object System.Text.StringBuilder
  foreach ($f in $sortedFiles) {
    [void]$sumsBuilder.Append("$($f.sha256)  $($f.path)`n")
  }
  $sumsText = $sumsBuilder.ToString()
  $expectedDigest = Get-Sha256HexFromBytes ([System.Text.Encoding]::UTF8.GetBytes($sumsText))
  if ($manifest.digestSha256 -ne $expectedDigest) {
    Fail "Manifest digestSha256 mismatch (expected $expectedDigest, got $($manifest.digestSha256))."
  }

  $sumsPath = Join-Path $snapshotDir "SHA256SUMS"
  if (Test-Path $sumsPath) {
    $actualSumsText = [System.IO.File]::ReadAllText($sumsPath, [System.Text.Encoding]::UTF8)
    if ($actualSumsText -ne $sumsText) {
      Fail "SHA256SUMS does not match manifest.json."
    }
  }

  $snapshotRootFull = [System.IO.Path]::GetFullPath($snapshotDir)
  $risDumpRel = ""
  $orthancDumpRel = ""

  foreach ($entry in $sortedFiles) {
    $rel = [string]$entry.path
    if (-not $rel -or $rel.StartsWith("/") -or $rel.Contains("\") -or ($rel.Split("/") | Where-Object { $_ -eq "" -or $_ -eq "." -or $_ -eq ".." })) {
      Fail "Unsafe path in manifest.json: $rel"
    }
    $targetFile = [System.IO.Path]::GetFullPath((Join-Path $snapshotRootFull ($rel -replace "/", "\")))
    if (-not $targetFile.StartsWith($snapshotRootFull + [System.IO.Path]::DirectorySeparatorChar)) {
      Fail "Path escapes snapshot directory: $rel"
    }
    if (-not (Test-Path -LiteralPath $targetFile -PathType Leaf)) {
      Fail "Missing file listed in manifest: $rel"
    }
    $item = Get-Item -LiteralPath $targetFile -Force
    if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
      Fail "Refusing symlink/reparse point in backup: $rel"
    }
    if ($item.Length -ne [int64]$entry.sizeBytes) {
      Fail "Size mismatch for ${rel}: expected $($entry.sizeBytes), got $($item.Length)"
    }
    $actualHash = Get-Sha256HexFromFile $targetFile
    if ($actualHash -ne $entry.sha256) {
      Fail "SHA-256 mismatch for $rel (expected $($entry.sha256), got $actualHash)"
    }

    if ($rel.StartsWith("db/") -and $rel.EndsWith(".dump")) {
      if ($manifest.database -and $rel -eq "db/$($manifest.database.risDb).dump") {
        $risDumpRel = $rel
      } elseif ($manifest.database -and $manifest.database.orthancIndexDb -and $rel -eq "db/$($manifest.database.orthancIndexDb).dump") {
        $orthancDumpRel = $rel
      } elseif (-not $risDumpRel) {
        $risDumpRel = $rel
      }
    }
  }

  if (-not $risDumpRel) { Fail "No RIS PostgreSQL dump found in manifest.json." }
  $risDumpFile = Join-Path $snapshotRootFull ($risDumpRel -replace "/", "\")

  & $pgRestoreExe --list $risDumpFile | Out-Null
  if ($LASTEXITCODE -ne 0) { Fail "pg_restore --list failed on $risDumpRel" }
  if ($orthancDumpRel) {
    $orthancDumpFile = Join-Path $snapshotRootFull ($orthancDumpRel -replace "/", "\")
    & $pgRestoreExe --list $orthancDumpFile | Out-Null
    if ($LASTEXITCODE -ne 0) { Fail "pg_restore --list failed on $orthancDumpRel" }
  }

  Write-Host "Checksum verification PASSED: $($manifest.totalFiles) files ($($manifest.totalSizeBytes) bytes), digest $($manifest.digestSha256)"
  Write-Host "Restore plan:"
  Write-Host "  Snapshot ID : $($manifest.id) (created $($manifest.createdAt))"
  Write-Host "  RIS DB      : $risDumpRel -> ${PgHost}:${PgPort}/${PgDb} (user $PgUser)"
  Write-Host "  App data    : data\ -> $DataDir"
  if ($orthancDumpRel -and $RestoreOrthanc) {
    $orthancDbName = if ($manifest.database.orthancIndexDb) { $manifest.database.orthancIndexDb } else { "orthanc_index" }
    Write-Host "  Orthanc DB  : $orthancDumpRel -> ${PgHost}:${PgPort}/${orthancDbName}"
  }

  if (-not $Confirm) {
    Write-Host ""
    Write-Host "Verification succeeded. Pass -Confirm (or --confirm) to execute the restore (no changes were made)."
    exit 2
  }

  # ── 3. Check if app / service is running ──────────────────────────────────────────────────────────
  $svc = Get-Service -Name "RISBackend" -ErrorAction SilentlyContinue
  if ($svc -and $svc.Status -eq "Running") {
    if ($StopServices) {
      Write-Host "Stopping RISBackend service..."
      Stop-Service -Name "RISBackend" -Force
      $svc.WaitForStatus("Stopped", [TimeSpan]::FromSeconds(30))
    } else {
      Fail "RISBackend Windows service is running. Stop it first or pass -StopServices."
    }
  }

  $tcpClient = New-Object System.Net.Sockets.TcpClient
  $portOpen = $false
  try {
    $iar = $tcpClient.BeginConnect("127.0.0.1", $AppPort, $null, $null)
    if ($iar.AsyncWaitHandle.WaitOne(500, $false)) {
      $tcpClient.EndConnect($iar)
      $portOpen = $true
    }
  } catch {
    $portOpen = $false
  } finally {
    $tcpClient.Dispose()
  }
  if ($portOpen) {
    Fail "A process is actively listening on port $AppPort. Stop the RIS backend before restoring."
  }

  # ── 4. Pre-restore safety snapshot ────────────────────────────────────────────────────────────────
  $env:PGPASSWORD = $PgPassword
  $env:PGCONNECT_TIMEOUT = "15"
  $pgOpts = @("--host", $PgHost, "--port", $PgPort, "--username", $PgUser)

  if (-not $SafetyDir) {
    $safetyStamp = (Get-Date).ToString("yyyy-MM-dd_HHmmss")
    $SafetyDir = Join-Path $projectDir "restore-safety\$safetyStamp"
  }
  New-Item -ItemType Directory -Path $SafetyDir -Force | Out-Null

  Write-Host "Taking pre-restore safety snapshot in: $SafetyDir"
  & $psqlExe @pgOpts --dbname $PgDb --no-psqlrc --quiet -c "SELECT 1;" 2>$null | Out-Null
  if ($LASTEXITCODE -eq 0) {
    $safetyDump = Join-Path $SafetyDir "pre-restore-$PgDb.dump"
    & $pgDumpExe @pgOpts --dbname $PgDb -Fc --no-password --file $safetyDump
    if ($LASTEXITCODE -ne 0) { Fail "Pre-restore safety pg_dump failed (exit $LASTEXITCODE)." }
    Write-Host "  Saved current DB dump: $safetyDump"
  } else {
    Write-Warning "Target database $PgDb could not be queried for safety dump (will attempt restore anyway)."
  }

  if (Test-Path $DataDir) {
    $safetyData = Join-Path $SafetyDir "pre-restore-data"
    Copy-Item -Path $DataDir -Destination $safetyData -Recurse -Force
    Write-Host "  Saved current DATA_DIR: $safetyData"
  }

  # ── 5. Restore PostgreSQL + DATA_DIR ──────────────────────────────────────────────────────────────
  Write-Host "Restoring PostgreSQL database '$PgDb' using pg_restore --clean --if-exists..."
  & $pgRestoreExe @pgOpts --dbname $PgDb --clean --if-exists --no-owner --no-privileges --exit-on-error $risDumpFile
  if ($LASTEXITCODE -ne 0) { Fail "pg_restore failed (exit $LASTEXITCODE)." }

  if ($RestoreOrthanc -and $orthancDumpRel) {
    $orthancDbName = if ($manifest.database.orthancIndexDb) { $manifest.database.orthancIndexDb } else { "orthanc_index" }
    Write-Host "Restoring Orthanc index database '$orthancDbName'..."
    & $psqlExe @pgOpts --dbname $orthancDbName --no-psqlrc --quiet -c "SELECT 1;" 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) {
      & $pgDumpExe @pgOpts --dbname $orthancDbName -Fc --no-password --file (Join-Path $SafetyDir "pre-restore-$orthancDbName.dump")
    }
    $orthancDumpFile = Join-Path $snapshotRootFull ($orthancDumpRel -replace "/", "\")
    & $pgRestoreExe @pgOpts --dbname $orthancDbName --clean --if-exists --no-owner --no-privileges --exit-on-error $orthancDumpFile
    if ($LASTEXITCODE -ne 0) { Fail "pg_restore of $orthancDbName failed (exit $LASTEXITCODE)." }

    if ($backupRoot -and (Test-Path (Join-Path $backupRoot "orthanc-db"))) {
      $orthancDest = Join-Path $projectDir "orthanc-db"
      if (Test-Path $orthancDest) {
        Copy-Item -Path $orthancDest -Destination (Join-Path $SafetyDir "pre-restore-orthanc-db") -Recurse -Force
      }
      New-Item -ItemType Directory -Path $orthancDest -Force | Out-Null
      & robocopy (Join-Path $backupRoot "orthanc-db") $orthancDest /E /R:2 /W:5 /NP /NFL /NDL | Out-Null
      if ($LASTEXITCODE -ge 8) { Fail "robocopy of orthanc-db failed (exit $LASTEXITCODE)." }
      Write-Host "  Synced orthanc-db\ to $orthancDest"
    }
  }

  Write-Host "Restoring DATA_DIR atomically to: $DataDir"
  $dataParent = Split-Path -Parent $DataDir
  if ($dataParent) { New-Item -ItemType Directory -Path $dataParent -Force | Out-Null }
  $stageDataDir = Join-Path $dataParent (".ris-data-restore-" + [guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Path $stageDataDir -Force | Out-Null
  $srcDataDir = Join-Path $snapshotRootFull "data"
  if (Test-Path $srcDataDir) {
    Get-ChildItem -Path $srcDataDir -Force | ForEach-Object {
      Copy-Item -Path $_.FullName -Destination $stageDataDir -Recurse -Force
    }
  }
  if (Test-Path $DataDir) {
    Remove-Item -Path $DataDir -Recurse -Force
  }
  Move-Item -Path $stageDataDir -Destination $DataDir

  # ── 6. Post-restore verification summary ──────────────────────────────────────────────────────────
  Write-Host "Running post-restore verification..."
  $verifiedFiles = 0
  foreach ($entry in $sortedFiles) {
    $rel = [string]$entry.path
    if (-not $rel.StartsWith("data/")) { continue }
    $subRel = $rel.Substring(5) -replace "/", "\"
    $restoredFile = Join-Path $DataDir $subRel
    if (-not (Test-Path -LiteralPath $restoredFile -PathType Leaf)) {
      Fail "Restored file missing: $restoredFile"
    }
    $item = Get-Item -LiteralPath $restoredFile -Force
    if ($item.Length -ne [int64]$entry.sizeBytes) {
      Fail "Post-restore size mismatch for $rel"
    }
    $actualHash = Get-Sha256HexFromFile $restoredFile
    if ($actualHash -ne $entry.sha256) {
      Fail "Post-restore SHA-256 mismatch for $rel"
    }
    $verifiedFiles += 1
  }

  $countQuery = @'
SELECT
  (SELECT count(*) FROM "User") || '|' ||
  (SELECT count(*) FROM "ExamCatalog") || '|' ||
  (SELECT count(*) FROM "ReportTemplate") || '|' ||
  (SELECT count(*) FROM "Case") || '|' ||
  (SELECT count(*) FROM "CaseAddendum") || '|' ||
  (SELECT count(*) FROM "CaseAttachment") || '|' ||
  (SELECT count(*) FROM "AuditLog");
'@
  $countsRaw = ($countQuery | & $psqlExe @pgOpts --dbname $PgDb --no-psqlrc --quiet --tuples-only --no-align)
  if ($LASTEXITCODE -ne 0 -or -not $countsRaw) { Fail "Post-restore database verification query failed." }
  $c = ([string]($countsRaw -join "")).Trim().Split("|")

  Write-Host ""
  Write-Host "=== RESTORE VERIFICATION SUMMARY ==="
  Write-Host "  Snapshot ID        : $($manifest.id)"
  Write-Host "  Manifest SHA-256   : $($manifest.digestSha256)"
  Write-Host "  Restored DATA_DIR  : $DataDir ($verifiedFiles file(s) SHA-256 verified)"
  Write-Host "  Restored Database  : $PgDb (${PgHost}:${PgPort})"
  Write-Host "    Users            : $($c[0])"
  Write-Host "    ExamCatalog      : $($c[1])"
  Write-Host "    ReportTemplates  : $($c[2])"
  Write-Host "    Cases            : $($c[3])"
  Write-Host "    CaseAddendums    : $($c[4])"
  Write-Host "    CaseAttachments  : $($c[5])"
  Write-Host "    AuditLogs        : $($c[6])"
  Write-Host "  Safety Snapshot    : $SafetyDir"
  Write-Host "===================================="
} finally {
  if ($tmpExtract -and (Test-Path $tmpExtract)) {
    Remove-Item -Path $tmpExtract -Recurse -Force -ErrorAction SilentlyContinue
  }
}
