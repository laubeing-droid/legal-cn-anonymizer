param([string]$EvidenceRoot)
$ErrorActionPreference='Stop'
$taskProbeTool=Join-Path $PSScriptRoot 'run-isolated-clipboard.ps1'
$taskProbeId='LcaSyntheticClipboard_'+[Guid]::NewGuid().ToString('N')
$taskProbeResult=Join-Path $EvidenceRoot ($taskProbeId+'.json')
$taskParentProof=& powershell.exe -NoProfile -NonInteractive -File $taskProbeTool -QueryStation|ConvertFrom-Json
$taskScheduler=New-Object -ComObject 'Schedule.Service'
$taskScheduler.Connect()
$taskFolder=$taskScheduler.GetFolder('\')
$taskRegistered=$null
try {
  $taskDefinition=$taskScheduler.NewTask(0)
  $taskAccount=[Security.Principal.WindowsIdentity]::GetCurrent().Name
  $taskDefinition.Principal.UserId=$taskAccount
  $taskDefinition.Principal.LogonType=2
  $taskDefinition.Principal.RunLevel=0
  $taskDefinition.Settings.ExecutionTimeLimit='PT2M'
  $taskDefinition.Settings.DisallowStartIfOnBatteries=$false
  $taskDefinition.Settings.StopIfGoingOnBatteries=$false
  $taskDefinition.Settings.Hidden=$true
  $taskAction=$taskDefinition.Actions.Create(0)
  $taskAction.Path=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $taskAction.Arguments='-NoProfile -NonInteractive -STA -File "'+$taskProbeTool+'" -SessionProbe -ResultPath "'+$taskProbeResult+'"'
  $taskAction.WorkingDirectory=(Get-Location).Path
  $taskRegistered=$taskFolder.RegisterTaskDefinition($taskProbeId,$taskDefinition,2,$taskAccount,$null,2,$null)
  $taskRunning=$taskRegistered.Run($null)
  $taskDeadline=[DateTime]::UtcNow.AddSeconds(30)
  while(-not(Test-Path -LiteralPath $taskProbeResult)){
    if([DateTime]::UtcNow -gt $taskDeadline){throw 's4u_probe_deadline'}
    Start-Sleep -Milliseconds 100
  }
  $taskChildProof=Get-Content -Raw -LiteralPath $taskProbeResult|ConvertFrom-Json
  $taskParentAfter=& powershell.exe -NoProfile -NonInteractive -File $taskProbeTool -QueryStation|ConvertFrom-Json
  [ordered]@{sameAccountLeastPrivilege=$true;passwordStored=$false;taskLogonType=2;parentStation=$taskParentProof.station;parentSequenceBefore=$taskParentProof.sequence;parentSequenceAfter=$taskParentAfter.sequence;winSta0Unchanged=($taskParentProof.sequence -eq $taskParentAfter.sequence);privateStation=$taskChildProof.isolatedStation;syntheticRoundtrip=$taskChildProof.syntheticRoundtrip;childPrivateSequenceBefore=$taskChildProof.privateSequenceBefore;childPrivateSequenceAfter=$taskChildProof.privateSequenceAfter;resultPath=$taskProbeResult}|ConvertTo-Json -Compress
}catch {
  $taskProbeError=$_.Exception
  while($null -ne $taskProbeError.InnerException){$taskProbeError=$taskProbeError.InnerException}
  [ordered]@{error='s4u_isolation_probe_failed';type=$taskProbeError.GetType().Name;hresult=$taskProbeError.HResult;operation=$taskProbeError.Message}|ConvertTo-Json -Compress
  exit 1
}finally{
  if($null -ne $taskRegistered){$taskRegistered.Stop(0);$taskFolder.DeleteTask($taskProbeId,0)}
}
