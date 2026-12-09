; Removes the right-click "Send to phone" item the app adds for the current user.
!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\*\shell\OneDevice"
!macroend
