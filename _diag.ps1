$bytes = [System.IO.File]::ReadAllBytes('src/server/auth/gateway.ts')
$text = [System.Text.Encoding]::UTF8.GetString($bytes)
$lines = $text -split "`n"

# Show lines 88-112
for ($i = 87; $i -lt 112; $i++) {
    $line = $lines[$i] -replace "`r", '<CR>'
    Write-Host "Line $($i+1): [$line]"
}
