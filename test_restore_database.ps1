$ErrorActionPreference = 'Stop'
$Base = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackupDir = Join-Path $Base 'backups'
$LogDir = Join-Path $Base 'logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$Log = Join-Path $LogDir 'restore-test.log'
function Log([string]$m) { $line="$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $m"; Add-Content -LiteralPath $Log -Value $line; Write-Host $line }
$testDb = 'meetinghub_restore_test_' + (Get-Date -Format 'yyyyMMddHHmmss')
$mysql = (Get-Command 'mysql.exe' -ErrorAction Stop).Source
$backup = Get-ChildItem -LiteralPath $BackupDir -Filter 'meeting_hub_*.sql' -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (!$backup) { throw 'No local SQL backup found.' }
try {
  Log "Starting isolated restore test from $($backup.Name) into $testDb"
  & $mysql '--login-path=meetinghubrestore' '-e' "CREATE DATABASE ``$testDb`` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
  if ($LASTEXITCODE -ne 0) { throw 'Could not create isolated restore-test database. Check meetinghubrestore login-path privileges.' }
  # Import the backup into a disposable test database. Production DB is never selected.
  $cmd = '"' + $mysql + '" --login-path=meetinghubrestore ' + $testDb + ' < "' + $backup.FullName + '"'
  & cmd.exe /d /c $cmd
  if ($LASTEXITCODE -ne 0) { throw 'SQL import into isolated test database failed.' }
  $count = & $mysql '--login-path=meetinghubrestore' '-N' '-B' '-e' "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$testDb' AND table_name='meetings';"
  if ($LASTEXITCODE -ne 0 -or "$count".Trim() -ne '1') { throw 'Restore validation failed: meetings table not found.' }
  $rows = & $mysql '--login-path=meetinghubrestore' '-N' '-B' '-e' "SELECT COUNT(*) FROM ``$testDb``.meetings;"
  if ($LASTEXITCODE -ne 0) { throw 'Restore validation failed: could not query meetings.' }
  Log "SUCCESS: isolated restore passed; meetings rows=$($rows.Trim()); backup=$($backup.Name)"
}
catch { Log "FAILED: $($_.Exception.Message)"; exit 1 }
finally {
  & $mysql '--login-path=meetinghubrestore' '-e' "DROP DATABASE IF EXISTS ``$testDb``;" 2>$null
}
exit 0
