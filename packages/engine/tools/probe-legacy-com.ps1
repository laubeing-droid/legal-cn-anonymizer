# Dev probe (ticket 12): create REAL Word97 .doc / Excel97 .xls samples with
# synthetic text via local Office COM, so the TS binary parsers can be
# validated against genuine (locally produced) legacy files before relying on
# hand-built synthetic fixtures. Synthetic material only - no real case data.
param(
  [Parameter(Mandatory = $true)][string]$OutDir
)
$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$docPath = Join-Path $OutDir "probe.doc"
$xlsPath = Join-Path $OutDir "probe.xls"

# --- Word 97-2003 binary .doc ---
$word = New-Object -ComObject Word.Application
$word.Visible = $false
$word.DisplayAlerts = 0
try {
  $doc = $word.Documents.Add()
  $sel = $word.Selection
  $sel.TypeText("原告张伟，联系电话13812345678，证件号110105199003074210。")
  $sel.TypeParagraph()
  $sel.TypeText("被告李四，电子邮箱test.user@example.com。")
  $doc.SaveAs2($docPath, 0)  # wdFormatDocument = Word 97-2003 binary
  $doc.Close($false)
} finally {
  $word.Quit()
  [System.Runtime.Interopservices.Marshal]::ReleaseComObject($word) | Out-Null
}
Write-Output ("DOC_OK " + (Get-Item $docPath).Length)

# --- Excel 97-2003 binary .xls (BIFF8) ---
$excel = New-Object -ComObject Excel.Application
$excel.Visible = $false
$excel.DisplayAlerts = 0
try {
  $wb = $excel.Workbooks.Add()
  $ws = $wb.Worksheets.Item(1)
  $ws.Name = "当事人"
  $ws.Cells.Item(1, 1) = "姓名"
  $ws.Cells.Item(1, 2) = "电话"
  $ws.Cells.Item(2, 1) = "张伟"
  $ws.Cells.Item(2, 2) = "13812345678"
  $ws2 = $wb.Worksheets.Add([System.Reflection.Missing]::Value, $wb.Worksheets.Item($wb.Worksheets.Count))
  $ws2.Name = "备用"
  $ws2.Cells.Item(1, 1) = "test.user@example.com"
  $wb.SaveAs($xlsPath, 56)  # xlExcel8 = BIFF8 .xls
  $wb.Close($false)
} finally {
  $excel.Quit()
  [System.Runtime.Interopservices.Marshal]::ReleaseComObject($excel) | Out-Null
}
Write-Output ("XLS_OK " + (Get-Item $xlsPath).Length)
