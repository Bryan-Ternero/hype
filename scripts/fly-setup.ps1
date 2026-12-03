# Configures the Fly.io app "hype-api" with its private settings.
# Run it yourself in PowerShell (not in the agent chat):
#   cd D:\Desktop\Proyectos\hype
#   powershell -ExecutionPolicy Bypass -File scripts\fly-setup.ps1
#
# It reads GROQ_API_KEY from apps\api\.env.local (the file you edit in VS Code),
# takes the Neon connection string from your Neon account, generates a random
# JWT_SECRET, and stores the three values in Fly (encrypted). Nothing is printed.
# If GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are also in that file, they are stored too
# (see docs\google-login.md); when absent, Google login stays disabled.

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $root "apps\api\.env.local"
$fly = Join-Path $env:USERPROFILE ".fly\bin\flyctl.exe"
$neonProject = "red-cherry-70179044"

if (-not (Test-Path $envFile)) { throw "Missing $envFile. Create it in VS Code with: GROQ_API_KEY=gsk_..." }

$groq = (Get-Content $envFile | Where-Object { $_ -match '^\s*GROQ_API_KEY\s*=' } | Select-Object -First 1) -replace '^\s*GROQ_API_KEY\s*=\s*', ''
$groq = $groq.Trim().Trim('"')
if (-not $groq.StartsWith("gsk_")) { throw "GROQ_API_KEY in $envFile is missing or does not start with gsk_" }

$db = (npx -y neonctl connection-string --project-id $neonProject --pooled).Trim()
if (-not $db.StartsWith("postgres")) { throw "Could not get the Neon connection string (run: npx neonctl auth)" }

$jwt = -join ((1..64) | ForEach-Object { '{0:x}' -f (Get-Random -Maximum 16) })

function Get-EnvValue($name) {
  $line = Get-Content $envFile | Where-Object { $_ -match "^\s*$name\s*=" } | Select-Object -First 1
  if (-not $line) { return "" }
  return (($line -replace "^\s*$name\s*=\s*", "").Trim().Trim('"'))
}

$secrets = @("DATABASE_URL=$db", "JWT_SECRET=$jwt", "GROQ_API_KEY=$groq")
$googleId = Get-EnvValue "GOOGLE_CLIENT_ID"
$googleSecret = Get-EnvValue "GOOGLE_CLIENT_SECRET"
if ($googleId -and $googleSecret) { $secrets += @("GOOGLE_CLIENT_ID=$googleId", "GOOGLE_CLIENT_SECRET=$googleSecret") }

& $fly secrets set --stage -a hype-api @secrets | Out-Null
if ($LASTEXITCODE -ne 0) { throw "flyctl failed (are you logged in? run: $fly auth login)" }

$stored = if ($googleId -and $googleSecret) { "DATABASE_URL, JWT_SECRET, GROQ_API_KEY, GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET" } else { "DATABASE_URL, JWT_SECRET and GROQ_API_KEY (no Google credentials found)" }
Write-Host "Done: $stored are stored in Fly (hype-api). Run 'fly deploy' to apply." -ForegroundColor Green
