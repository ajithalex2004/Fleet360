# Renders the deck with the installed PowerPoint (Windows) for review.
#   powershell -NoProfile -ExecutionPolicy Bypass -File render.ps1 [-Slide 3] [-Video]
# Writes ..\preview\slide-N.png (final frame of each slide) and, with -Video, ..\preview\deck.mp4
param([int]$Slide = 0, [switch]$Video, [string]$Deck = "Fleet360-FSM-Presentation.pptx")

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$deck = Join-Path $root $Deck
$out = Join-Path $root "preview"
New-Item -ItemType Directory -Force -Path $out | Out-Null

# If PowerPoint is already open (the user may be editing the deck), COM attaches to that same
# instance: never quit it, only close the presentation this script opened.
$alreadyRunning = [bool](Get-Process POWERPNT -ErrorAction SilentlyContinue)
$ppt = New-Object -ComObject PowerPoint.Application
try {
    # ReadOnly, Untitled, no window
    $p = $ppt.Presentations.Open($deck, $true, $true, $false)
    $count = $p.Slides.Count
    $range = if ($Slide -gt 0) { @($Slide) } else { 1..$count }
    foreach ($i in $range) {
        $png = Join-Path $out ("slide-{0}.png" -f $i)
        $p.Slides.Item($i).Export($png, "PNG", 1920, 1080)
        Write-Output "Exported $png"
    }
    if ($Video) {
        $mp4 = Join-Path $out "deck.mp4"
        if (Test-Path $mp4) { Remove-Item $mp4 }
        # UseTimingsAndNarrations, 3s per slide, 720p, 24 fps, quality 85
        $p.CreateVideo($mp4, $true, 3, 720, 24, 85)
        while ($p.CreateVideoStatus -eq 1 -or $p.CreateVideoStatus -eq 2) { Start-Sleep -Milliseconds 500 }
        Write-Output "Video status $($p.CreateVideoStatus): $mp4"
    }
    $p.Close()
}
finally {
    if (-not $alreadyRunning) { $ppt.Quit() }
    [System.Runtime.InteropServices.Marshal]::ReleaseComObject($ppt) | Out-Null
}
