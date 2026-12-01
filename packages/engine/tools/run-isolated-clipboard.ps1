param(
  [string]$NodePath = 'C:\Program Files\nodejs\node.exe',
  [string]$TestPath,
  [string]$LogPath,
  [string]$NamePattern = '',
  [switch]$QueryStation,
  [switch]$ProbeOnly,
  [switch]$SessionProbe,
  [string]$ResultPath
)
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public static class LcaClipboardStation {
  [DllImport("user32.dll")] static extern IntPtr GetProcessWindowStation();
  [DllImport("user32.dll", SetLastError=true)] static extern bool SetProcessWindowStation(IntPtr station);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateWindowStation(string name, uint flags, uint access, IntPtr security);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, uint flags, uint access, IntPtr security);
  [DllImport("user32.dll", SetLastError=true)] static extern bool SetThreadDesktop(IntPtr desktop);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("user32.dll")] static extern bool CloseWindowStation(IntPtr station);
  [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder value, int bytes, out int needed);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateFile(string file, uint access, uint share, ref SecurityAttributes security, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcess(string application, StringBuilder command, IntPtr processSecurity, IntPtr threadSecurity, bool inherit, uint flags, IntPtr environment, string directory, ref StartupInfo startup, out ProcessInformation info);
  [DllImport("kernel32.dll", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr security, string name);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref JobLimits limits, int size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern bool TerminateJobObject(IntPtr job, uint exitCode);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process, uint exitCode);
  [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr job, int kind, out JobAccounting accounting, int size, IntPtr returned);

  [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes { public int length; public IntPtr security; [MarshalAs(UnmanagedType.Bool)] public bool inherit; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct StartupInfo {
    public int size; public string reserved, desktop, title; public uint x,y,width,height,xChars,yChars,fill,flags; public short show,reservedBytes; public IntPtr reservedPointer,input,output,error;
  }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInformation { public IntPtr process,thread; public uint processId,threadId; }
  [StructLayout(LayoutKind.Sequential)] struct BasicLimits { public long processTime,jobTime; public uint flags; public UIntPtr minimumWorkingSet,maximumWorkingSet; public uint activeLimit; public UIntPtr affinity; public uint priority,scheduling; }
  [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong reads,writes,others,readBytes,writeBytes,otherBytes; }
  [StructLayout(LayoutKind.Sequential)] struct JobLimits { public BasicLimits basic; public IoCounters io; public UIntPtr processMemory,jobMemory,peakProcessMemory,peakJobMemory; }
  [StructLayout(LayoutKind.Sequential)] struct JobAccounting { public long user,kernel,periodUser,periodKernel; public uint faults,total,active,terminated; }
  public sealed class Evidence {
    public string parentStation,isolatedStation; public uint winSta0SequenceBefore,winSta0SequenceAfterProbe,privateSequenceBefore,privateSequenceAfter;
    public bool syntheticRoundtrip,winSta0UnchangedByProbe; public uint childPid,exitCode,activeProcessesAfterExit; public bool timedOut;
  }
  static void Require(bool condition,string operation) { if(!condition) throw new Win32Exception(Marshal.GetLastWin32Error(),operation); }
  public static string StationName() {
    StringBuilder name=new StringBuilder(256);int needed;
    Require(GetUserObjectInformation(GetProcessWindowStation(),2,name,name.Capacity*2,out needed),"station_name_query_failed");return name.ToString();
  }
  public static uint SequenceNumber() { return GetClipboardSequenceNumber(); }
  public static Evidence ProbeNoninteractiveSession() {
    Evidence result=new Evidence();result.isolatedStation=StationName();
    if(result.isolatedStation=="WinSta0")throw new InvalidOperationException("interactive_station_forbidden");
    result.privateSequenceBefore=GetClipboardSequenceNumber();
    Clipboard.SetText("synthetic isolated S4U clipboard probe",TextDataFormat.UnicodeText);
    result.syntheticRoundtrip=Clipboard.GetText(TextDataFormat.UnicodeText)=="synthetic isolated S4U clipboard probe";
    result.privateSequenceAfter=GetClipboardSequenceNumber();return result;
  }
  static string Quote(string value) { return "\""+value.Replace("\"","\\\"")+"\""; }
  public static Evidence Run(string node,string test,string log,string pattern,bool probeOnly) {
    Evidence result=new Evidence();result.parentStation=StationName();
    if(result.parentStation!="WinSta0") throw new InvalidOperationException("launcher_requires_WinSta0_metadata_context");
    result.winSta0SequenceBefore=GetClipboardSequenceNumber();
    IntPtr original=GetProcessWindowStation(),station=IntPtr.Zero,desktop=IntPtr.Zero,job=IntPtr.Zero,logHandle=new IntPtr(-1),inputHandle=new IntPtr(-1);
    string priorStationEnvironment=Environment.GetEnvironmentVariable("LCA_ISOLATED_TEST_STATION");
    ProcessInformation process=new ProcessInformation();string stationName="LcaSynthetic_"+Guid.NewGuid().ToString("N");
    try {
      // GENERIC_ALL maps the supported noninteractive rights; CREATE_ONLY never opens an existing station.
      station=CreateWindowStation(stationName,1,0x10000000,IntPtr.Zero);Require(station!=IntPtr.Zero,"create_window_station_failed");
      Require(SetProcessWindowStation(station),"set_private_window_station_failed");
      desktop=CreateDesktop("Synthetic",IntPtr.Zero,IntPtr.Zero,0,0x000F01FF,IntPtr.Zero);Require(desktop!=IntPtr.Zero,"create_private_desktop_failed");
      result.isolatedStation=StationName();stationName=result.isolatedStation;if(result.isolatedStation==result.parentStation) throw new InvalidOperationException("station_isolation_missing");
      Exception probeError=null;
      Thread probe=new Thread(delegate() {
        try {
          Require(SetThreadDesktop(desktop),"set_probe_desktop_failed");
          result.privateSequenceBefore=GetClipboardSequenceNumber();
          Clipboard.SetText("synthetic isolated clipboard probe",TextDataFormat.UnicodeText);
          result.syntheticRoundtrip=Clipboard.GetText(TextDataFormat.UnicodeText)=="synthetic isolated clipboard probe";
          result.privateSequenceAfter=GetClipboardSequenceNumber();
        } catch(Exception error) { probeError=error; }
      });
      probe.SetApartmentState(ApartmentState.STA);probe.Start();
      if(!probe.Join(10000)) throw new TimeoutException("isolated_probe_timeout");
      if(probeError!=null) throw new InvalidOperationException("isolated_probe_failed",probeError);
      Require(SetProcessWindowStation(original),"restore_launcher_window_station_failed");
      result.winSta0SequenceAfterProbe=GetClipboardSequenceNumber();
      result.winSta0UnchangedByProbe=result.winSta0SequenceBefore==result.winSta0SequenceAfterProbe;
      if(!result.syntheticRoundtrip||!result.winSta0UnchangedByProbe) throw new InvalidOperationException("isolation_probe_not_proven");
      if(probeOnly)return result;
      SecurityAttributes security=new SecurityAttributes();security.length=Marshal.SizeOf(typeof(SecurityAttributes));security.inherit=true;
      logHandle=CreateFile(log,0x40000000,3,ref security,1,0x80,IntPtr.Zero);Require(logHandle!=new IntPtr(-1),"create_new_child_log_failed");
      inputHandle=CreateFile("NUL",0x80000000,3,ref security,3,0,IntPtr.Zero);Require(inputHandle!=new IntPtr(-1),"open_child_null_input_failed");
      job=CreateJobObject(IntPtr.Zero,null);Require(job!=IntPtr.Zero,"create_private_test_job_failed");
      JobLimits limits=new JobLimits();limits.basic.flags=0x2000;
      Require(SetInformationJobObject(job,9,ref limits,Marshal.SizeOf(typeof(JobLimits))),"set_test_job_cleanup_failed");
      StartupInfo startup=new StartupInfo();startup.size=Marshal.SizeOf(typeof(StartupInfo));startup.desktop=stationName+"\\Synthetic";startup.flags=0x101;startup.input=inputHandle;startup.output=logHandle;startup.error=logHandle;
      string command=Quote(node)+" --test --test-concurrency=1 --test-reporter=spec "+(String.IsNullOrEmpty(pattern)?"":"--test-name-pattern="+Quote(pattern)+" ")+Quote(test);
      Environment.SetEnvironmentVariable("LCA_ISOLATED_TEST_STATION",stationName);
      Require(CreateProcess(node,new StringBuilder(command),IntPtr.Zero,IntPtr.Zero,true,0x08000004,IntPtr.Zero,Directory.GetCurrentDirectory(),ref startup,out process),"create_isolated_node_failed");
      result.childPid=process.processId;
      Require(AssignProcessToJobObject(job,process.process),"assign_isolated_test_job_failed");Require(ResumeThread(process.thread)!=0xFFFFFFFF,"resume_isolated_node_failed");
      if(WaitForSingleObject(process.process,600000)!=0) { result.timedOut=true;TerminateJobObject(job,124);WaitForSingleObject(process.process,5000); }
      uint code;Require(GetExitCodeProcess(process.process,out code),"query_child_exit_failed");result.exitCode=code;
      JobAccounting accounting;if(QueryInformationJobObject(job,1,out accounting,Marshal.SizeOf(typeof(JobAccounting)),IntPtr.Zero))result.activeProcessesAfterExit=accounting.active;
      return result;
    } finally {
      SetProcessWindowStation(original);
      Environment.SetEnvironmentVariable("LCA_ISOLATED_TEST_STATION",priorStationEnvironment);
      if(job!=IntPtr.Zero)CloseHandle(job);
      else if(process.process!=IntPtr.Zero)TerminateProcess(process.process,125);
      if(process.thread!=IntPtr.Zero)CloseHandle(process.thread);if(process.process!=IntPtr.Zero)CloseHandle(process.process);
      if(logHandle!=new IntPtr(-1))CloseHandle(logHandle);if(inputHandle!=new IntPtr(-1))CloseHandle(inputHandle);
      if(desktop!=IntPtr.Zero)CloseDesktop(desktop);if(station!=IntPtr.Zero)CloseWindowStation(station);
    }
  }
}
'@
if($QueryStation){[ordered]@{station=[LcaClipboardStation]::StationName();sequence=[LcaClipboardStation]::SequenceNumber()}|ConvertTo-Json -Compress;exit 0}
if($SessionProbe){[LcaClipboardStation]::ProbeNoninteractiveSession()|ConvertTo-Json -Compress|Set-Content -Encoding utf8 -LiteralPath $ResultPath;exit 0}
try {
  $taskStationResult=[LcaClipboardStation]::Run($NodePath,$TestPath,$LogPath,$NamePattern,$ProbeOnly.IsPresent)
  $taskStationResult|ConvertTo-Json -Compress
  if($taskStationResult.exitCode -ne 0 -or $taskStationResult.timedOut -or $taskStationResult.activeProcessesAfterExit -ne 0){exit 1}
} catch {
  $taskStationError=$_.Exception
  while($null -ne $taskStationError.InnerException){$taskStationError=$taskStationError.InnerException}
  [ordered]@{error='isolated_clipboard_launcher_failed';type=$taskStationError.GetType().Name;operation=$taskStationError.Message;nativeCode=$taskStationError.NativeErrorCode}|ConvertTo-Json -Compress
  exit 1
}
