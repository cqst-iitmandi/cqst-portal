Add-Type -AssemblyName System.Drawing

$root = (Get-Location).Path
$logoPath = Join-Path $root "public\brand\cqst-logo.png"
$logo = [System.Drawing.Image]::FromFile($logoPath)

$sizes = @{
  "mdpi"    = 48
  "hdpi"    = 72
  "xhdpi"   = 96
  "xxhdpi"  = 144
  "xxxhdpi" = 192
}

$paper = [System.Drawing.ColorTranslator]::FromHtml("#F6F3EA")

foreach ($density in $sizes.Keys) {
  $size = $sizes[$density]
  $dir = Join-Path $root "mobile\android\res\mipmap-$density"
  New-Item -ItemType Directory -Force -Path $dir | Out-Null

  $bmp = New-Object System.Drawing.Bitmap($size, $size)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear($paper)

  # Logo occupies 82% of the width, centred; height follows the aspect ratio.
  $targetW = [int]($size * 0.82)
  $targetH = [int]($logo.Height * $targetW / $logo.Width)
  if ($targetH -gt [int]($size * 0.82)) {
    $targetH = [int]($size * 0.82)
    $targetW = [int]($logo.Width * $targetH / $logo.Height)
  }
  $x = [int](($size - $targetW) / 2)
  $y = [int](($size - $targetH) / 2)
  $g.DrawImage($logo, $x, $y, $targetW, $targetH)
  $g.Dispose()

  $out = Join-Path $dir "ic_launcher.png"
  $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
  Copy-Item $out (Join-Path $dir "ic_launcher_round.png") -Force
  $bmp.Dispose()
  Write-Output "$out ${size}x${size}"
}

# Play Store / documentation copy.
$storeDir = Join-Path $root "mobile\android\store"
New-Item -ItemType Directory -Force -Path $storeDir | Out-Null
$bmp = New-Object System.Drawing.Bitmap(512, 512)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$g.Clear($paper)
$targetW = [int](512 * 0.82)
$targetH = [int]($logo.Height * $targetW / $logo.Width)
$g.DrawImage($logo, [int]((512 - $targetW) / 2), [int]((512 - $targetH) / 2), $targetW, $targetH)
$g.Dispose()
$bmp.Save((Join-Path $storeDir "icon-512.png"), [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()

$logo.Dispose()
Write-Output "done"
