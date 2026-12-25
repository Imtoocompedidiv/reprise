<#
  Opens workbooks in a hidden Excel, asks for a full recalculation and compares every value with the one
  stored in the file. Says which files Excel refuses or repairs. Needs Excel, so it does not run in CI.
      powershell -File scripts/excel.ps1 folder\*-merged.xlsx
#>
param([Parameter(Mandatory, ValueFromRemainingArguments)][string[]]$Files)
$ErrorActionPreference = 'Stop'
$before = @(Get-Process EXCEL -ErrorAction SilentlyContinue | ForEach-Object Id)
$excel = New-Object -ComObject Excel.Application
$mine = Get-Process EXCEL | Where-Object { $before -notcontains $_.Id } | Select-Object -First 1
$bad = 0
try {
  $excel.Visible = $false
  $excel.DisplayAlerts = $false
  $excel.AutomationSecurity = 3
  Write-Output "Excel $($excel.Version) build $($excel.Build)"
  foreach ($path in Get-Item $Files) {
    $temporary = Join-Path $env:TEMP ("reprise-" + [guid]::NewGuid() + ".xlsx")
    Copy-Item $path $temporary
    $logs = @(Get-ChildItem $env:TEMP -Filter 'error*.xml' | ForEach-Object Name)
    $cells = 0; $empty = 0; $wrong = @(); $state = 'opens'
    try {
      # Excel keeps the stored values until it is told to calculate.
      $excel.Workbooks.Add() | Out-Null
      $excel.Calculation = -4135
      $book = $excel.Workbooks.Open($temporary, 0, $true)
      $stored = @{}
      foreach ($sheet in $book.Worksheets) { foreach ($cell in $sheet.UsedRange.Cells) { if ($cell.HasFormula) { $stored["$($sheet.Name)!$($cell.Address($false, $false))"] = $cell.Text } } }
      $excel.CalculateFullRebuild()
      foreach ($sheet in $book.Worksheets) {
        foreach ($cell in $sheet.UsedRange.Cells) {
          if (-not $cell.HasFormula) { continue }
          $key = "$($sheet.Name)!$($cell.Address($false, $false))"; $cells++
          if ($stored[$key] -eq '' -and $cell.Text -ne '') { $empty++ }
          elseif ($stored[$key] -ne $cell.Text) { $wrong += "$key $($cell.Formula): stored $($stored[$key]), Excel $($cell.Text)" }
        }
      }
      $book.Close($false)
    } catch { $state = "REFUSED: $($_.Exception.Message)" }
    while ($excel.Workbooks.Count) { $excel.Workbooks.Item(1).Close($false) }
    $new = @(Get-ChildItem $env:TEMP -Filter 'error*.xml' | Where-Object { $logs -notcontains $_.Name })
    if ($new) { $state = "REPAIRED: $((Get-Content $new[0].FullName -Raw) -replace '\s+', ' ')"; $new | Remove-Item }
    Remove-Item $temporary
    if ($state -ne 'opens' -or $wrong) { $bad++ }
    Write-Output "$($path.Name): $state, $cells formulas, $empty stored without a value, $($wrong.Count) different"
    $wrong | Select-Object -First 5 | ForEach-Object { Write-Output "    $_" }
  }
} finally {
  $excel.Quit()
  [void][Runtime.InteropServices.Marshal]::ReleaseComObject($excel)
  [GC]::Collect(); [GC]::WaitForPendingFinalizers()
  # Only the Excel started here.
  if ($mine -and -not $mine.WaitForExit(15000)) { Stop-Process -Id $mine.Id -Confirm:$false }
}
exit $bad
