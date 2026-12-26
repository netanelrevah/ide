; The `ide` command (ide-cli, built by tauri.windows.conf.json's beforeBundleCommand), bin\ide.exe on the user's PATH.

; Defined here: inside a macro, __FILEDIR__ is the folder of the script that inserts it.
!define BUILT_COMMAND "${__FILEDIR__}\..\target\cli\release\ide.exe"

!macro TELL_PROGRAMS_PATH_CHANGED
  SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=5000
!macroend

!macro NSIS_HOOK_POSTINSTALL
  CreateDirectory "$INSTDIR\bin"
  ; A running `ide server run` locks its file: renamed, it runs on, and a later install deletes it.
  Delete "$INSTDIR\bin\*.old"
  GetTempFileName $0 "$INSTDIR\bin"
  Delete $0
  Rename "$INSTDIR\bin\ide.exe" "$0.old"
  File "/oname=bin\ide.exe" "${BUILT_COMMAND}"
  Delete "$0.old"
  nsExec::Exec '"$INSTDIR\bin\ide.exe" self add-to-path'
  Pop $0
  !insertmacro TELL_PROGRAMS_PATH_CHANGED
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    nsExec::Exec '"$INSTDIR\bin\ide.exe" self remove-from-path'
    Pop $0
    !insertmacro TELL_PROGRAMS_PATH_CHANGED
  ${EndIf}
  Delete "$INSTDIR\bin\ide.exe"
  Delete "$INSTDIR\bin\*.old"
  RMDir "$INSTDIR\bin"
  RMDir "$INSTDIR"
!macroend
