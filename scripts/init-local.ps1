# Creates a root .env exactly once. Works in Windows PowerShell 5.1 and pwsh 7+.
[CmdletBinding()]
param(
    [string]$Email = 'owner@example.test'
)
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$envPath = Join-Path $repoRoot '.env'
if (Test-Path -LiteralPath $envPath) {
    throw 'An existing root .env was found; it was not changed. Start Compose with it or review it privately.'
}
$Email = $Email.Trim().ToLowerInvariant()
if ($Email.Length -gt 254 -or $Email -notmatch '^[A-Za-z0-9.!#$%&*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$') {
    throw 'Enter a normal email address (without quotes, whitespace or backslashes).'
}
function New-PrivateHex([int]$ByteCount) {
    $bytes = New-Object byte[] $ByteCount
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) }
    finally { $rng.Dispose() }
    return ([System.BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
}
Write-Host "Choose a local superadmin password for $Email."
Write-Host 'Use at least 15 characters. Avoid your email before @.'
Write-Host 'For predictable Compose .env parsing, avoid apostrophes, backslashes and control characters.'
$secure = Read-Host 'Password' -AsSecureString
$secureAgain = Read-Host 'Confirm password' -AsSecureString
$ptr = [IntPtr]::Zero
$ptrAgain = [IntPtr]::Zero
try {
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    $ptrAgain = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureAgain)
    $password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    $confirmation = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptrAgain)
    if ($password -cne $confirmation) { throw 'Passwords did not match; no file was created.' }
    $localPart = $Email.Split('@')[0]
    # Reject UTF-16 surrogate/control chars and dotenv-sensitive quotes/slashes.
    if ($password.Length -lt 15 -or $password.Length -gt 1024 -or
        $password.ToLowerInvariant().Contains($localPart) -or $password -match "['\\\p{C}]") {
        throw 'Password does not meet the local bootstrap requirements; no file was created.'
    }
    $lines = @(
        'PORTAL_DB_ROOT_PASSWORD=' + (New-PrivateHex 32)
        'PORTAL_DB_PASSWORD=' + (New-PrivateHex 32)
        'PORTAL_SECRET_KEY=' + (New-PrivateHex 48)
        "PORTAL_BOOTSTRAP_EMAIL='$Email'"
        "PORTAL_BOOTSTRAP_PASSWORD='$password'"
    )
    $stream = [System.IO.File]::Open($envPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
    try {
        $writer = [System.IO.StreamWriter]::new($stream, [System.Text.UTF8Encoding]::new($false))
        try { foreach ($line in $lines) { $writer.WriteLine($line) } }
        finally { $writer.Dispose() }
    }
    finally { $stream.Dispose() }
    if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT) { & chmod 600 -- $envPath }
    Write-Host 'Created the ignored .env. Keep it private and preserve it with the local database.'
    Write-Host 'Start: docker compose up --build -d'
}
finally {
    if ($ptr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
    if ($ptrAgain -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptrAgain) }
    if ($secure) { $secure.Dispose() }
    if ($secureAgain) { $secureAgain.Dispose() }
    Remove-Variable password, confirmation, lines -ErrorAction SilentlyContinue
}
