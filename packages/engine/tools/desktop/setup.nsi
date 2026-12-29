Unicode true
RequestExecutionLevel user
ManifestDPIAware true
SetCompressor zlib
CRCCheck force
Name "法律文书脱敏"
OutFile "desktop-installer.exe"
InstallDir "$LOCALAPPDATA\Programs\LegalCNAnonymizer"
ShowInstDetails nevershow
ShowUninstDetails nevershow

!include "MUI2.nsh"
!include "x64.nsh"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\LegalCNAnonymizer"
!define MUI_ICON "desktop.ico"
!define MUI_UNICON "desktop.ico"
!define MUI_WELCOMEPAGE_TITLE "安装法律文书脱敏"
!define MUI_WELCOMEPAGE_TEXT "仅为当前用户安装。升级前请关闭工作台，并单独备份私有库。$\r$\n$\r$\n程序在本机处理材料。请先安装 .NET Framework 4.8 和 Microsoft Edge WebView2 运行时。安装程序不会联网下载组件。$\r$\n$\r$\n安装位置$\r$\n$INSTDIR"
!define MUI_FINISHPAGE_RUN "$INSTDIR\LCA.exe"
!define MUI_FINISHPAGE_RUN_TEXT "打开法律文书脱敏"
!define MUI_UNCONFIRMPAGE_TEXT_TOP "卸载将移除程序和快捷方式，保留本机私有库、原件及已导出的文件。请自行保管私有库和备份。"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Var Guard

!macro Acquire
  SetShellVarContext current
  SetRegView 64
  ; A fixed, non-configurable per-user directory also bounds uninstall paths.
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\LegalCNAnonymizer"
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\LegalCNAnonymizer.Desktop") p.r1 ?e'
  Pop $0
  StrCpy $Guard $1
  ${If} $Guard == 0
  ${OrIf} $0 == 183
    MessageBox MB_OK|MB_ICONSTOP "请先关闭法律文书脱敏或等待安装完成。" /SD IDOK
    SetErrorLevel 3
    Abort
  ${EndIf}
!macroend

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "需要 64 位 Windows 系统。" /SD IDOK
    SetErrorLevel 4
    Abort
  ${EndIf}
  !insertmacro Acquire
  ReadRegDWORD $0 HKLM "SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full" "Release"
  ${If} $0 < 528040
    MessageBox MB_OK|MB_ICONSTOP "请先安装 Microsoft .NET Framework 4.8 或更新版本。" /SD IDOK
    SetErrorLevel 5
    Abort
  ${EndIf}
  ; An interrupted install may be resumed. Never replace a foreign program.
  ReadRegStr $0 HKCU "${KEY}" "InstallLocation"
  ${If} $0 != $INSTDIR
    ${If} ${FileExists} "$INSTDIR\LCA.exe"
    ${OrIf} ${FileExists} "$INSTDIR\node.exe"
      MessageBox MB_OK|MB_ICONSTOP "安装目录中已有其他程序。请先备份并移走已有程序。" /SD IDOK
      SetErrorLevel 6
      Abort
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.onInit
  !insertmacro Acquire
  ReadRegStr $0 HKCU "${KEY}" "InstallLocation"
  ${If} $0 != $INSTDIR
    SetErrorLevel 7
    Abort
  ${EndIf}
FunctionEnd

Section "安装工作台"
  SetOutPath "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  SetOverwrite on
  File /r "${PAYLOAD}\*"
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateDirectory "$DESKTOP"
  CreateDirectory "$SMPROGRAMS"
  ClearErrors
  CreateShortcut "$DESKTOP\法律文书脱敏.lnk" "$INSTDIR\LCA.exe"
  CreateShortcut "$SMPROGRAMS\法律文书脱敏.lnk" "$INSTDIR\LCA.exe"
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONEXCLAMATION "未能创建全部快捷方式。可从 $INSTDIR\LCA.exe 打开工作台。" /SD IDOK
    SetErrorLevel 8
  ${EndIf}
  WriteRegStr HKCU "${KEY}" "DisplayName" "法律文书脱敏"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${REVISION}"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\LCA.exe"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  System::Call 'kernel32::CloseHandle(p $Guard)'
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\法律文书脱敏.lnk"
  Delete "$SMPROGRAMS\法律文书脱敏.lnk"
  SetOutPath "$TEMP"
  !include "remove.nsh"
  DeleteRegKey HKCU "${KEY}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
