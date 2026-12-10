$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

Write-Host "Building Rust WASM core..."
cargo build --target wasm32-unknown-unknown --release
Copy-Item "target\wasm32-unknown-unknown\release\hand_pong_core.wasm" ".\hand_pong_core.wasm" -Force

$files = @("index.html", "game.js", "audio.js", "platform.js", "hand_pong_core.wasm")
$targets = @("dist\telegram", "platforms\reddit-devvit\webroot")

foreach ($t in $targets) {
    New-Item -ItemType Directory -Path $t -Force | Out-Null
    foreach ($f in $files) {
        Copy-Item $f (Join-Path $t $f) -Force
    }
    Write-Host "Packaged -> $t"
}
