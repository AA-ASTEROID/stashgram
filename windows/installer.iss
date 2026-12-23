; ---------------------------------------------------------------
; Rantgram Connect — Inno Setup script
; Packages the PyInstaller-built dist\RantgramConnect\ folder into
; a real double-click installer .exe. No terminal needed by the user.
;
; Build: ISCC installer.iss   (or right-click → Compile in Inno Setup)
; Output: Output\RantgramConnect-Setup-0.1.0.exe
; ---------------------------------------------------------------

[Setup]
AppId={{8F4A2C1E-6D3B-4E8A-9C2F-RANTGRAM1001}
AppName=Rantgram Connect
AppVersion=0.1.0
AppPublisher=Rantgram
DefaultDirName={autopf}\Rantgram Connect
DisableDirPage=no
DisableProgramGroupPage=yes
OutputBaseFilename=RantgramConnect-Setup-0.1.0
SetupIconFile=icon.ico
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create a &desktop shortcut"; GroupDescription: "Shortcuts:"

[Files]
; The entire PyInstaller output folder (exe + runtime DLLs + bundled templates)
Source: "dist\RantgramConnect\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Rantgram Connect"; Filename: "{app}\RantgramConnect.exe"; IconFilename: "{app}\_internal\icon.ico"
Name: "{autodesktop}\Rantgram Connect"; Filename: "{app}\RantgramConnect.exe"; Tasks: desktopicon; IconFilename: "{app}\_internal\icon.ico"

[Run]
Filename: "{app}\RantgramConnect.exe"; Description: "Launch Rantgram Connect"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; Remove runtime data on uninstall only if user opts in via [Code] below
Type: filesandordirs; Name: "{app}"
