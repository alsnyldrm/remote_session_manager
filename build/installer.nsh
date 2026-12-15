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
  LangString RsmStillOpen 1033 "Remote Session Manager is still open. The update could not finish."
  LangString RsmStillOpen 1055 "Remote Session Manager hâlâ açık. Güncelleme tamamlanamadı."
  LangString RsmPending 1033 "Will update"
  LangString RsmPending 1055 "Güncellenecek"
  LangString RsmInstalling 1033 "Installing update ${VERSION}"
  LangString RsmInstalling 1055 "${VERSION} güncellemesi yükleniyor"
  LangString RsmRestart 1033 "The app will reopen when installation finishes."
  LangString RsmRestart 1055 "Kurulum tamamlandığında uygulama yeniden açılacak."
  LangString RsmPreparing 1033 "Preparing installation files…"
  LangString RsmPreparing 1055 "Kurulum dosyaları hazırlanıyor…"
  LangString RsmInstalled 1033 "Remote Session Manager has been installed."
  LangString RsmInstalled 1055 "Remote Session Manager kuruldu."
  LangString RsmCompleted 1033 "Update ${VERSION} complete."
  LangString RsmCompleted 1055 "${VERSION} güncellemesi tamamlandı."
  LangString RsmUpdating 1033 "Updating"
  LangString RsmUpdating 1055 "Güncelleniyor"
  LangString RsmLaunchFailed 1033 "Update installed. Remote Session Manager could not restart automatically."
  LangString RsmLaunchFailed 1055 "Güncelleme yüklendi. Remote Session Manager otomatik olarak açılamadı."
  LangString RsmUpdated 1033 "Updated"
  LangString RsmUpdated 1055 "Güncellendi"

  !macro preInit
    StrCpy $LANGUAGE 1033
    ${IfNot} ${Silent}
    ${AndIfNot} ${UAC_IsInnerInstance}
      !insertmacro MUI_LANGDLL_DISPLAY
    ${EndIf}
  !macroend

  Var rsmFinishText
  Var rsmAutomaticUpdate
  Var rsmUpgradeDirectory
  !define MUI_CUSTOMFUNCTION_GUIINIT InitUpgradeLabel
  !define MUI_CUSTOMFUNCTION_ABORT PreventUpgradeCancel
  !define MUI_FINISHPAGE_TEXT "$rsmFinishText"
  !define MUI_FINISHPAGE_TEXT_LARGE

  !macro customInit
    ${If} ${Silent}
    ${AndIf} ${isUpdated}
      FileOpen $0 "$APPDATA\Remote Session Manager\language.txt" r
      ${If} ${Errors}
        ClearErrors
        FileOpen $0 "$INSTDIR\resources\language.txt" r
      ${EndIf}
      ${IfNot} ${Errors}
        FileRead $0 $1
        FileClose $0
        ${If} $1 == "tr"
          StrCpy $LANGUAGE 1055
        ${EndIf}
      ${EndIf}
      ClearErrors
    ${EndIf}
    # RsmUpdate also passes these flags in already installed versions.
    ${If} ${Silent}
    ${AndIf} ${isUpdated}
    ${AndIf} ${isForceRun}
      StrCpy $rsmAutomaticUpdate "1"
      StrCpy $rsmUpgradeDirectory $INSTDIR
      SetSilent normal
      SetAutoClose true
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
        MessageBox MB_OK|MB_ICONEXCLAMATION "$(RsmStillOpen)"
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
      System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "$(RsmPending)", i 0x40000002, i r4, i r1, i r2, i r3, p $HWNDPARENT, p 0, p 0, p 0) p.s'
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
        !insertmacro MUI_HEADER_TEXT "$(RsmInstalling)" "$(RsmRestart)"
        SendMessage $mui.InstFilesPage.Text ${WM_SETTEXT} 0 "STR:$(RsmPreparing)"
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
      StrCpy $rsmFinishText "$(RsmInstalled)"
      ${If} $replacingInstall == 1
        StrCpy $rsmFinishText "$(RsmCompleted)"
      ${EndIf}
      ${If} $upgradeLabel P<> 0
        ${If} $replacingInstall == 1
          SendMessage $upgradeLabel ${WM_SETTEXT} 0 "STR:$(RsmUpdating)"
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
          MessageBox MB_OK|MB_ICONEXCLAMATION "$(RsmLaunchFailed)"
        ${EndIf}
      ${EndIf}
    FunctionEnd
  !macroend

  !macro customInstall
    FileOpen $0 "$INSTDIR\resources\language.txt" w
    ${If} $LANGUAGE == 1055
      FileWrite $0 "tr"
    ${Else}
      FileWrite $0 "en"
    ${EndIf}
    FileClose $0
    ${If} $upgradeLabel P<> 0
    ${AndIf} $replacingInstall == 1
      SendMessage $upgradeLabel ${WM_SETTEXT} 0 "STR:$(RsmUpdated)"
    ${EndIf}
  !macroend
!endif
