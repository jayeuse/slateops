# make-icon.ps1 - regenerates app.ico (a placeholder: slate rounded square + "S").
# SVG-free source: System.Drawing draws the PNG, wrapped as a Vista+ PNG-compressed .ico.
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools\make-icon.ps1
# Output: ..\src\SlateOpsApp\app.ico. Windows PowerShell 5.1, ASCII only.
Add-Type -AssemblyName System.Drawing
$edge = 240
$inset = 8
$bmp = New-Object System.Drawing.Bitmap(256, 256)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.Clear([System.Drawing.Color]::Transparent)
$bg = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(37, 99, 235))
$rect = New-Object System.Drawing.Rectangle($inset, $inset, $edge, $edge)
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$r = 56
$d = $r * 2
$path.AddArc($rect.X, $rect.Y, $d, $d, 180, 90)
$path.AddArc($rect.Right - $d, $rect.Y, $d, $d, 270, 90)
$path.AddArc($rect.Right - $d, $rect.Bottom - $d, $d, $d, 0, 90)
$path.AddArc($rect.X, $rect.Bottom - $d, $d, $d, 90, 90)
$path.CloseFigure()
$g.FillPath($bg, $path)
$font = New-Object System.Drawing.Font("Segoe UI", 150, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$brush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
$sf = New-Object System.Drawing.StringFormat
$sf.Alignment = [System.Drawing.StringAlignment]::Center
$sf.LineAlignment = [System.Drawing.StringAlignment]::Center
$cell = New-Object System.Drawing.RectangleF(0, 10, 256, 256)
$g.DrawString("S", $font, $brush, $cell, $sf)
$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
$png = $ms.ToArray()
$ico = New-Object System.Collections.Generic.List[byte]
$ico.AddRange([byte[]](0,0,1,0,1,0))
$ico.AddRange([byte[]](0,0,0,0,1,0,32,0))
$ico.AddRange([System.BitConverter]::GetBytes([int32]$png.Length))
$ico.AddRange([System.BitConverter]::GetBytes([int32]22))
$ico.AddRange($png)
$out = Join-Path (Split-Path -Parent $PSScriptRoot) 'src\SlateOpsApp\app.ico'
[System.IO.File]::WriteAllBytes($out, $ico.ToArray())
"wrote $out"
