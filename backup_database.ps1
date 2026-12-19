$ErrorActionPreference = 'Stop'
$Base = Split-Path -Parent $MyInvocation.MyCommand.Path
$LogDir = Join-Path $Base 'logs'
$LocalDir = Join-Path $Base 'backups'
New-Item -ItemType Directory -Force -Path $LogDir, $LocalDir | Out-Null
$LogFile = Join-Path $LogDir 'database-backup.log'

function Write-Log([string]$Message) {
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $Message"
    Add-Content -LiteralPath $LogFile -Value $line
    Write-Host $line
}
function Read-DotEnv([string]$Path) {
    $map = @{}
    if (!(Test-Path -LiteralPath $Path)) { throw ".env file not found: $Path" }
    foreach ($line in Get-Content -LiteralPath $Path) {
        $t = $line.Trim()
        if (!$t -or $t.StartsWith('#') -or !$t.Contains('=')) { continue }
        $pair = $t -split '=', 2
        $map[$pair[0].Trim()] = $pair[1].Trim().Trim('"').Trim("'")
    }
    return $map
}
function Copy-And-Verify([string]$Source, [string]$DestinationFolder) {
    if (!(Test-Path -LiteralPath $DestinationFolder)) {
        New-Item -ItemType Directory -Force -Path $DestinationFolder | Out-Null
    }
    $dest = Join-Path $DestinationFolder ([IO.Path]::GetFileName($Source))
    Copy-Item -LiteralPath $Source -Destination $dest -Force
    $a = (Get-FileHash -LiteralPath $Source -Algorithm SHA256).Hash
    $b = (Get-FileHash -LiteralPath $dest -Algorithm SHA256).Hash
    if ($a -ne $b) { throw "Backup verification failed at $DestinationFolder" }
    Write-Log "Verified copy: $dest"
}
function Apply-Retention([string]$Folder, [string]$Pattern, [datetime]$Cutoff) {
    Get-ChildItem -LiteralPath $Folder -File -Filter $Pattern -ErrorAction Stop |
        Where-Object { $_.LastWriteTime -lt $Cutoff } |
        Remove-Item -Force
}

try {
    $cfg = Read-DotEnv (Join-Path $Base '.env')
    $db = $cfg['DB_NAME']; if (!$db) { $db = 'meeting_hub' }
    $retention = 365
    if ($cfg['BACKUP_RETENTION_DAYS']) { $retention = [int]$cfg['BACKUP_RETENTION_DAYS'] }
    if ($retention -lt 1) { throw 'BACKUP_RETENTION_DAYS must be at least 1.' }
    $network = $cfg['BACKUP_NETWORK_PATH']
    $server = $cfg['BACKUP_SERVER_PATH']
    if (!$network -or $network -match 'CHANGE_ME|YOUR_') { throw 'Set BACKUP_NETWORK_PATH in .env to the company network share UNC path.' }
    if (!$server -or $server -match 'CHANGE_ME|YOUR_') { throw 'Set BACKUP_SERVER_PATH in .env to the separate backup server UNC path.' }
    if ($network -notmatch '^\\\\' -or $server -notmatch '^\\\\') { throw 'Use UNC paths (\\server\share\folder), not mapped drive letters.' }
    if ($network.TrimEnd('\').ToLowerInvariant() -eq $server.TrimEnd('\').ToLowerInvariant()) { throw 'Network and backup server destinations must be different paths.' }

    $stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
    $fileName = "${db}_${stamp}.sql"
    $localFile = Join-Path $LocalDir $fileName
    $stderr = Join-Path $LogDir "mysqldump_${stamp}.err"
    $dump = (Get-Command 'mysqldump.exe' -ErrorAction Stop).Source
    Write-Log "Starting database backup for $db"
    $args = @('--login-path=meetinghubbackup','--single-transaction','--triggers','--no-tablespaces',$db)
    $proc = Start-Process -FilePath $dump -ArgumentList $args -NoNewWindow -Wait -PassThru `
        -RedirectStandardOutput $localFile -RedirectStandardError $stderr
    if ($proc.ExitCode -ne 0) {
        $errText = if (Test-Path $stderr) { (Get-Content $stderr -Raw) } else { 'No mysqldump error output.' }
        throw "mysqldump failed (exit $($proc.ExitCode)): $errText"
    }
    if (!(Test-Path $localFile) -or (Get-Item $localFile).Length -lt 100) { throw 'Dump file is missing or unexpectedly small.' }
    Write-Log "Local backup created: $localFile"

    # Both remote copies are mandatory. Keep the local copy even if a remote share is unavailable.
    Copy-And-Verify $localFile $network
    Copy-And-Verify $localFile $server

    $cutoff = (Get-Date).AddDays(-$retention)
    $pattern = "${db}_*.sql"
    foreach ($folder in @($LocalDir, $network, $server)) {
        Apply-Retention $folder $pattern $cutoff
    }
    Write-Log "SUCCESS: backup copied and SHA256-verified in both destinations; retention=$retention days."
    exit 0
}
catch {
    Write-Log "FAILED: $($_.Exception.Message)"
    Write-Log 'Local backup files are retained for recovery if a remote destination failed.'
    exit 1
}
