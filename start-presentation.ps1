$ErrorActionPreference = 'Stop'
$server = Join-Path $PSScriptRoot 'server.mjs'
$settings = Join-Path $PSScriptRoot '.env'

if ((Test-Path -LiteralPath $settings -PathType Leaf) -or -not [string]::IsNullOrWhiteSpace($env:OPENAI_API_KEY)) {
    node $server
    exit $LASTEXITCODE
}

$secret = Read-Host 'OpenAI API key for this presentation' -AsSecureString
if ($secret.Length -eq 0) {
    $secret.Dispose()
    throw 'An API key is required for live Q&A.'
}

try {
    $env:OPENAI_API_KEY = [System.Net.NetworkCredential]::new('', $secret).Password
    node $server
    $serverExit = $LASTEXITCODE
} finally {
    Remove-Item Env:OPENAI_API_KEY -ErrorAction SilentlyContinue
    $secret.Dispose()
}
exit $serverExit
