$ErrorActionPreference = 'Stop'
$excel = New-Object -ComObject Excel.Application
$excel.Visible = $false
$excel.DisplayAlerts = 0
try {
  $wb = $excel.Workbooks.Add()
  $ws = $wb.Worksheets.Item(1)
  $ws.Name = 'DANGSHIREN'
  $ws.Cells.Item(1,1) = 'NAME'
  $ws.Cells.Item(1,2) = 'PHONE'
  $ws.Cells.Item(2,1) = 'ZHANGWEI'
  $ws.Cells.Item(2,2) = '13812345678'
  $ws2 = $wb.Worksheets.Add([System.Reflection.Missing]::Value, $wb.Worksheets.Item($wb.Worksheets.Count))
  $ws2.Name = 'BEIYONG'
  $ws2.Cells.Item(1,1) = 'test.user@example.com'
  $wb.SaveAs('C:/Users/being/AppData/Local/Temp/lca-legacy-probe/probe.xls', 56)
  $wb.Close($false)
} finally {
  $excel.Quit()
}
Write-Output ('XLS_OK ' + (Get-Item 'C:/Users/being/AppData/Local/Temp/lca-legacy-probe/probe.xls').Length)
