!define RSM_PROCESS_NOT_FOUND 603

!macro CheckInstalledAppRunning
  ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $0
  # Keep the path-aware check for a running instance or a process lookup error.
  ${If} $0 != ${RSM_PROCESS_NOT_FOUND}
    !insertmacro IS_POWERSHELL_AVAILABLE
    !insertmacro _CHECK_APP_RUNNING
  ${EndIf}
!macroend

!ifdef BUILD_UNINSTALLER
  !macro customHeader
    !include getProcessInfo.nsh
    Var pid
  !macroend

  !macro customCheckAppRunning
    !insertmacro CheckInstalledAppRunning
  !macroend
!else
  Var rsmFinishText
  Var rsmAutomaticUpdate
  Var rsmUpgradeDirectory
  !define MUI_CUSTOMFUNCTION_GUIINIT InitUpgradeLabel
  !define MUI_CUSTOMFUNCTION_ABORT PreventUpgradeCancel
  !define MUI_FINISHPAGE_TEXT "$rsmFinishText"
  !define MUI_FINISHPAGE_TEXT_LARGE

  !macro customInit
    # RsmUpdate also passes these flags in already installed versions.
    ${If} ${Silent}
    ${AndIf} ${isUpdated}
    ${AndIf} ${isForceRun}
      StrCpy $rsmAutomaticUpdate "1"
      StrCpy $rsmUpgradeDirectory $INSTDIR
      SetSilent normal
      SetAutoClose true
      StrCpy $LANGUAGE ${LANG_TURKISH}
    ${EndIf}
  !macroend

  !macro customInstallMode
    ${If} $rsmAutomaticUpdate == "1"
      # initMultiUser has selected the registered installation and its scope.
      ${If} $installMode == "all"
        StrCpy $isForceMachineInstall "1"
      ${Else}
        StrCpy $isForceCurrentInstall "1"
      ${EndIf}
    ${ElseIf} ${isUpdated}
      ${If} $hasPerUserInstallation == "1"
      ${AndIf} $hasPerMachineInstallation == "0"
        StrCpy $isForceCurrentInstall "1"
      ${ElseIf} $hasPerMachineInstallation == "1"
      ${AndIf} $hasPerUserInstallation == "0"
        StrCpy $isForceMachineInstall "1"
      ${EndIf}
    ${EndIf}
  !macroend

  !macro customPageAfterChangeDir
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW ShowUpgradeProgress
    !define MUI_PAGE_CUSTOMFUNCTION_LEAVE RestoreUpgradeErrorButton
  !macroend

  !macro customCheckAppRunning
    ${If} $rsmAutomaticUpdate == "1"
      # The update helper itself stays alive in the install directory while NSIS runs.
      StrCpy $1 0
      ${Do}
        ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $0
        ${If} $0 != 0
          ${Break}
        ${EndIf}
        Sleep 200
        IntOp $1 $1 + 1
      ${LoopUntil} $1 >= 25
      ${If} $0 == 0
        MessageBox MB_OK|MB_ICONEXCLAMATION "Remote Session Manager hâlâ açık. Güncelleme tamamlanamadı."
        SetErrorLevel 2
        Quit
      ${EndIf}
    ${Else}
      !insertmacro CheckInstalledAppRunning
    ${EndIf}
  !macroend

  !macro customFinishPage
    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION StartInstalledApp
    !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipUpgradeFinish
    !insertmacro MUI_PAGE_FINISH
  !macroend

  !macro customHeader
    !include getProcessInfo.nsh
    Var pid
    Var upgradeLabel
    Var replacingInstall

    Function CheckUpgradeTarget
      StrCpy $replacingInstall 0
      ${If} ${isUpdated}
      ${OrIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
        StrCpy $replacingInstall 1
      ${EndIf}
    FunctionEnd

    Function InitUpgradeLabel
      ${If} $rsmAutomaticUpdate == "1"
        Return
      ${EndIf}
      # Work in dialog units so the right margin scales with Windows DPI.
      System::Call '*(i 0, i 1, i 76, i 12) p.r0'
      System::Call 'user32::MapDialogRect(p $HWNDPARENT, p r0)'
      System::Call '*$0(i, i.r1, i.r2, i.r3)'
      IntOp $3 $3 - $1
      System::Call 'user32::GetClientRect(p $HWNDPARENT, p r0)'
      System::Call '*$0(i, i, i.r4, i)'
      System::Free $0
      IntOp $4 $4 - $2
      IntOp $2 $2 - 8
      # WS_CHILD | SS_RIGHT. Fresh installations leave the control hidden.
      System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "Güncellenecek", i 0x40000002, i r4, i r1, i r2, i r3, p $HWNDPARENT, p 0, p 0, p 0) p.s'
      Pop $upgradeLabel
      ${If} $upgradeLabel P<> 0
        GetDlgItem $0 $HWNDPARENT 1038
        SendMessage $0 ${WM_GETFONT} 0 0 $1
        SendMessage $upgradeLabel ${WM_SETFONT} $1 0
        SetCtlColors $upgradeLabel "174C86" "FFFFFF"
        System::Call 'user32::SetWindowPos(p $upgradeLabel, p 0, i 0, i 0, i 0, i 0, i 0x13)'
        Call CheckUpgradeTarget
        ${If} $replacingInstall == 1
          ShowWindow $upgradeLabel ${SW_SHOW}
        ${EndIf}
      ${EndIf}
    FunctionEnd

    Function ShowUpgradeProgress
      ${If} $rsmAutomaticUpdate == "1"
        # The assisted view's directory callback can otherwise append another folder.
        StrCpy $INSTDIR $rsmUpgradeDirectory
        !insertmacro MUI_HEADER_TEXT "${VERSION} güncellemesi yükleniyor" "Kurulum tamamlandığında uygulama yeniden açılacak."
        SendMessage $mui.InstFilesPage.Text ${WM_SETTEXT} 0 "STR:Kurulum dosyaları hazırlanıyor…"
        GetDlgItem $0 $HWNDPARENT 1  # Next / Close
        ShowWindow $0 ${SW_HIDE}
        GetDlgItem $0 $HWNDPARENT 2  # Cancel
        EnableWindow $0 0
        ShowWindow $0 ${SW_HIDE}
        GetDlgItem $0 $HWNDPARENT 3  # Back
        ShowWindow $0 ${SW_HIDE}
        BringToFront
        Return
      ${EndIf}
      Call CheckUpgradeTarget
      StrCpy $rsmFinishText "Remote Session Manager kuruldu."
      ${If} $replacingInstall == 1
        StrCpy $rsmFinishText "${VERSION} güncellemesi tamamlandı."
      ${EndIf}
      ${If} $upgradeLabel P<> 0
        ${If} $replacingInstall == 1
          SendMessage $upgradeLabel ${WM_SETTEXT} 0 "STR:Güncelleniyor"
          ShowWindow $upgradeLabel ${SW_SHOW}
        ${Else}
          ShowWindow $upgradeLabel ${SW_HIDE}
        ${EndIf}
      ${EndIf}
    FunctionEnd

    Function PreventUpgradeCancel
      ${If} $rsmAutomaticUpdate == "1"
        Abort
      ${EndIf}
    FunctionEnd

    Function RestoreUpgradeErrorButton
      ${If} $rsmAutomaticUpdate == "1"
        IfAbort 0 +3
          GetDlgItem $0 $HWNDPARENT 2
          ShowWindow $0 ${SW_SHOW}
      ${EndIf}
    FunctionEnd

    Function SkipUpgradeFinish
      ${If} $rsmAutomaticUpdate == "1"
        Abort
      ${EndIf}
    FunctionEnd

    Function StartInstalledApp
      ${If} ${isUpdated}
        StrCpy $1 "--updated"
      ${Else}
        StrCpy $1 ""
      ${EndIf}
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
    FunctionEnd

    Function .onInstSuccess
      ${If} $rsmAutomaticUpdate == "1"
        HideWindow
        ${StdUtils.ExecShellAsUser} $0 "$appExe" "open" "--updated"
        ${If} $0 != "ok"
        ${AndIf} $0 != "fallback"
          MessageBox MB_OK|MB_ICONEXCLAMATION "Güncelleme yüklendi. Remote Session Manager otomatik olarak açılamadı."
        ${EndIf}
      ${EndIf}
    FunctionEnd
  !macroend

  !macro customInstall
    ${If} $upgradeLabel P<> 0
    ${AndIf} $replacingInstall == 1
      SendMessage $upgradeLabel ${WM_SETTEXT} 0 "STR:Güncellendi"
    ${EndIf}
  !macroend
!endif
