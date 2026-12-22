param(
    [string[]]$Targets,
    [switch]$Status,
    [switch]$Doctor,
    [switch]$Backups,
    [string]$Restore,
    [switch]$BackupPrune,
    [switch]$DryRun,
    [string]$Skill,
    [string]$Keep,
    [string]$Ref = "main",
    [string]$Sha256,
    [switch]$MigrateLegacy
)

$ErrorActionPreference = "Stop"
# Explicit parameters win over environment defaults, matching install.sh (--ref/--sha256 override the variables).
$effectiveRef = if ($PSBoundParameters.ContainsKey('Ref')) { $Ref } elseif ($env:DEV_WORKFLOW_SKILLS_REF) { $env:DEV_WORKFLOW_SKILLS_REF } else { $Ref }
$effectiveSha256 = if ($PSBoundParameters.ContainsKey('Sha256')) { $Sha256 } elseif ($env:DEV_WORKFLOW_SKILLS_SHA256) { $env:DEV_WORKFLOW_SKILLS_SHA256 } else { $Sha256 }
$zipUrl = if ($env:DEV_WORKFLOW_SKILLS_ZIP) {
    $env:DEV_WORKFLOW_SKILLS_ZIP
} else {
    "https://github.com/12zhangyan/dev-workflow-skills/archive/$effectiveRef.zip"
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw "Node.js is required for safe shared installation and SKILL.md BOM normalization."
}
if (-not $env:USERPROFILE) {
    throw "USERPROFILE is required."
}

$installerTempParent = (Resolve-Path -LiteralPath $env:TEMP).ProviderPath
$tmpDir = Join-Path $installerTempParent ("dev-workflow-skills-" + [System.Guid]::NewGuid().ToString("N"))
# Capture the created directory identity consistently: Windows TEMP may use 8.3 aliases.
$createdTempDirectory = New-Item -ItemType Directory -Path $tmpDir
$installerTempParent = $createdTempDirectory.Parent.FullName
$tmpDir = $createdTempDirectory.FullName

try {
    if ($env:DEV_WORKFLOW_SKILLS_SOURCE) {
        $srcDir = Get-Item -LiteralPath $env:DEV_WORKFLOW_SKILLS_SOURCE
        $sourceVersion = $null
        if (-not (Test-Path (Join-Path $srcDir.FullName "scripts\install-core.js"))) {
            throw "DEV_WORKFLOW_SKILLS_SOURCE does not contain scripts/install-core.js"
        }
    } else {
        $sourceVersion = $effectiveRef
        $zipPath = Join-Path $tmpDir "repo.zip"
        Invoke-WebRequest -Uri $zipUrl -OutFile $zipPath -UseBasicParsing -TimeoutSec 60
        if ($effectiveSha256) {
            $actualSha256 = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash
            if ($actualSha256 -ne $effectiveSha256) {
                throw "SHA-256 mismatch: expected $effectiveSha256, got $actualSha256"
            }
        }
        Expand-Archive -Path $zipPath -DestinationPath $tmpDir
        $srcDir = Get-ChildItem -Path $tmpDir -Directory |
            Where-Object { Test-Path (Join-Path $_.FullName "scripts\install-core.js") } |
            Select-Object -First 1
    }
    if ($null -eq $srcDir) { throw "repository root not found in downloaded archive" }

    $commands = @($Status, $Doctor, $Backups, [bool]$Restore, $BackupPrune) |
        Where-Object { $_ }
    if ($commands.Count -gt 1) {
        throw "Choose only one of -Status, -Doctor, -Backups, -Restore, or -BackupPrune."
    }
    $command = if ($Doctor) {
        "doctor"
    } elseif ($Status) {
        "status"
    } elseif ($Backups) {
        "backups"
    } elseif ($Restore) {
        "restore"
    } elseif ($BackupPrune) {
        "backup-prune"
    } else {
        "install"
    }
    $arguments = @(
        (Join-Path $srcDir.FullName "scripts\install-core.js"),
        $command,
        "--source", $srcDir.FullName,
        "--home", $env:USERPROFILE
    )
    if ($Targets -and $Targets.Count -gt 0) {
        $arguments += "--targets"
        $arguments += $Targets
    }
    if ($sourceVersion) {
        $arguments += @("--version", $sourceVersion)
    }
    if ($MigrateLegacy) {
        $arguments += "--migrate-legacy"
    }
    if ($DryRun) {
        $arguments += "--dry-run"
    }
    if ($Restore) {
        $arguments += @("--backup", $Restore)
    }
    if ($Skill) {
        $arguments += @("--skill", $Skill)
    }
    # Let the core reject fractional counts. PowerShell integer binding rounds them, even to zero.
    if ($PSBoundParameters.ContainsKey('Keep')) {
        $arguments += @("--keep", $Keep)
    }

    & node @arguments
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }
} finally {
    if (Test-Path -LiteralPath $tmpDir) {
        $cleanupTarget = Get-Item -LiteralPath $tmpDir
        if ($cleanupTarget.Parent.FullName -ne $installerTempParent -or
            $cleanupTarget.Name -notmatch '^dev-workflow-skills-[0-9a-f]{32}$' -or
            ($cleanupTarget.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Refusing cleanup outside the installer temporary directory."
        }
        Remove-Item -LiteralPath $cleanupTarget.FullName -Recurse -Force -ErrorAction SilentlyContinue
    }
}
