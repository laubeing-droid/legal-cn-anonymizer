# Dev verification (ticket 12): open ONE sanitized legacy output in the local
# office suite via COM and print the visible text incrementally (Word COM on
# this host is unstable on Quit — ticket-4 known behavior; post-taskkill
# cleanup handles process teardown, so no graceful Quit here). One file per
# invocation. Synthetic material only.
param(
  [Parameter(Mandatory = $true)][ValidateSet("doc", "xls")][string]$Kind
)
$path = 'C:/Users/being/AppData/Local/Temp/lca-legacy-probe/sanitized.' + $Kind
if ($Kind -eq 'doc') {
  $word = New-Object -ComObject Word.Application
  $word.Visible = $false
  $word.DisplayAlerts = 0
  $doc = $word.Documents.Open($path, $false, $true)
  $text = $doc.Content.Text
  Write-Output ('DOC_OPEN_OK len=' + $text.Length)
  Write-Output ('DOC_HAS_MASK=' + $text.Contains([string][char]0x624B + [string][char]0x673A))  # 手机
  Write-Output ('DOC_TEXT=' + (($text -replace "`r", '\r').Substring(0, [Math]::Min(140, $text.Length))))
} else {
  $excel = New-Object -ComObject Excel.Application
  $excel.Visible = $false
  $excel.DisplayAlerts = 0
  $wb = $excel.Workbooks.Open($path, 0, $true)
  $ws2 = $wb.Worksheets.Item(2)
  Write-Output ('XLS_OPEN_OK sheets=' + $wb.Worksheets.Count)
  Write-Output ('XLS_SHEET2NAME=' + $ws2.Name)
  Write-Output ('XLS_CELL=' + $ws2.Cells.Item(1, 1).Text)
}
