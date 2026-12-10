; NKPS Local Agent: one-file Windows setup program (Inno Setup 6.3 or later).
; Built by .github/workflows/release-agent.yml on a Windows runner. Compile by hand with:
;   iscc /DAppVersion=1.0.0 /DSupabaseUrl=https://xxxx.supabase.co /DAnonKey=<public anon key>
;        /DReleaseBaseUrl=https://releases.example.com/agent /DPayloadDir=C:\path\to\unpacked\NKPS-Agent installer.iss
; The payload folder is the unpacked install bundle (runtime\, releases\, launcher.cjs, install.ps1, ...).
;
; The person installing only types the pairing code. The portal address and its public key are built in.
; Silent install:  NKPS-Agent-Setup-1.0.0.exe /VERYSILENT /CODE=ABCDE-FGH23
; The setup program does no work of its own: it runs install.ps1, which puts the program in Program Files, keeps
; the settings and the encrypted credential in ProgramData, and installs a Windows service that starts with Windows.

#ifndef AppVersion
  #error AppVersion is not set. See the compile line at the top of this file.
#endif
#ifndef SupabaseUrl
  #error SupabaseUrl is not set. See the compile line at the top of this file.
#endif
#ifndef AnonKey
  #error AnonKey is not set. See the compile line at the top of this file.
#endif
#ifndef ReleaseBaseUrl
  #define ReleaseBaseUrl ""
#endif
#ifndef PayloadDir
  #define PayloadDir "payload"
#endif

[Setup]
AppId={{B6D3F1A2-7C4E-4F5A-9E21-3A8C5D0E7F14}
AppName=NKPS Local Agent
AppVersion={#AppVersion}
AppPublisher=N K Public School
DefaultDirName={commonpf64}\NKPS-Agent
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir=output
OutputBaseFilename=NKPS-Agent-Setup-{#AppVersion}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
SetupLogging=yes
CloseApplications=no
RestartApplications=no
UninstallDisplayName=NKPS Local Agent
UninstallDisplayIcon={app}\runtime\node.exe

[Files]
; The whole bundle is unpacked to a temporary folder, used by install.ps1, then deleted.
Source: "{#PayloadDir}\*"; DestDir: "{tmp}\nkps-payload"; Flags: recursesubdirs createallsubdirs deleteafterinstall
; Kept in the program folder so the uninstaller can remove the service.
Source: "{#PayloadDir}\uninstall.ps1"; DestDir: "{app}"; Flags: ignoreversion

[UninstallRun]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\uninstall.ps1"" -ServiceOnly -InstallDir ""{app}"""; Flags: runhidden waituntilterminated; RunOnceId: "RemoveAgentService"; Check: not WantsDataRemoved
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\uninstall.ps1"" -ServiceOnly -RemoveData -InstallDir ""{app}"""; Flags: runhidden waituntilterminated; RunOnceId: "RemoveAgentServiceAndData"; Check: WantsDataRemoved

[UninstallDelete]
Type: filesandordirs; Name: "{app}"

[Code]
var
  CodePage: TInputQueryWizardPage;
  RemoveDataChosen: Boolean;

function DataDir: String;
begin
  Result := ExpandConstant('{commonappdata}\NKPS-Agent');
end;

function AlreadyPaired: Boolean;
begin
  Result := FileExists(DataDir + '\credential.json');
end;

{ Upper case, letters and digits only: "k7mq2-x9rtb" becomes "K7MQ2X9RTB". }
function NormalizeCode(const S: String): String;
var
  I: Integer;
  Ch: String;
begin
  Result := '';
  for I := 1 to Length(S) do
  begin
    Ch := Copy(UpperCase(S), I, 1);
    if (Pos(Ch, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') > 0) then
      Result := Result + Ch;
  end;
end;

{ 10 characters from the portal's alphabet (no 0, O, 1 or I). }
function IsValidCode(const S: String): Boolean;
var
  N: String;
  I: Integer;
begin
  N := NormalizeCode(S);
  Result := (Length(N) = 10);
  if Result then
    for I := 1 to 10 do
      if Pos(Copy(N, I, 1), 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789') = 0 then
        Result := False;
end;

function CodeFromCommandLine: String;
begin
  Result := ExpandConstant('{param:CODE|}');
end;

function InitializeSetup: Boolean;
begin
  Result := True;
  { A silent install has nobody to ask, so it needs /CODE=... unless this computer is already paired. }
  if WizardSilent and (CodeFromCommandLine = '') and (not AlreadyPaired) then
  begin
    SuppressibleMsgBox('A silent install needs the pairing code: NKPS-Agent-Setup.exe /VERYSILENT /CODE=ABCDE-FGH23', mbError, MB_OK, IDOK);
    Result := False;
  end;
end;

procedure InitializeWizard;
begin
  CodePage := CreateInputQueryPage(wpWelcome, 'Pair this computer',
    'Type the pairing code from the portal',
    'In the portal open Administration, Local agents, Add agent. Choose the branch, name this computer, and type the code it shows here. ' +
    'The code works once and for about 15 minutes. Afterwards the agent runs by itself in the background, even when nobody is signed in.');
  CodePage.Add('Pairing code:', False);
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := False;
  if (CodePage <> nil) and (PageID = CodePage.ID) then
    Result := (CodeFromCommandLine <> '') or AlreadyPaired;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if (CodePage <> nil) and (CurPageID = CodePage.ID) then
    if not IsValidCode(CodePage.Values[0]) then
    begin
      MsgBox('That does not look like a pairing code. It has 10 letters and digits, for example K7MQ2-X9RTB.', mbError, MB_OK);
      Result := False;
    end;
end;

function GetPairingCode: String;
begin
  Result := CodeFromCommandLine;
  if (Result = '') and (CodePage <> nil) then
    Result := CodePage.Values[0];
  Result := NormalizeCode(Result);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
  Args, Code, LogPath: String;
begin
  if CurStep = ssPostInstall then
  begin
    LogPath := DataDir + '\install.log';
    Code := GetPairingCode;
    Args := '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{tmp}\nkps-payload\install.ps1') + '"' +
            ' -SupabaseUrl "{#SupabaseUrl}" -AnonKey "{#AnonKey}"' +
            ' -InstallDir "' + ExpandConstant('{app}') + '" -NoPrompt -LogFile "' + LogPath + '"';
    if '{#ReleaseBaseUrl}' <> '' then
      Args := Args + ' -ReleaseBaseUrl "{#ReleaseBaseUrl}"';
    if Code <> '' then
      Args := Args + ' -PairingCode "' + Code + '"';

    WizardForm.StatusLabel.Caption := 'Installing and pairing the agent. This can take a minute or two...';
    if not Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), Args, '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
      RaiseException('Setup could not start Windows PowerShell.');
    if ResultCode = 2 then
      { Installed, but no sign of the portal within 90 seconds. Not fatal: the service keeps trying. }
      SuppressibleMsgBox('The agent is installed and running, but has not reported to the portal yet. ' +
        'Check the computer has internet access. Details: ' + LogPath, mbInformation, MB_OK, IDOK)
    else if ResultCode <> 0 then
      RaiseException('The agent could not be installed or paired. Check the pairing code (it works once, for about 15 minutes). Details: ' + LogPath);
  end;
end;

function InitializeUninstall: Boolean;
begin
  Result := True;
  if UninstallSilent then
    RemoveDataChosen := (ExpandConstant('{param:REMOVEDATA|0}') = '1')
  else
    RemoveDataChosen := (MsgBox('Also delete the agent''s settings, logs and saved credential?' + #13#10 +
      'Choose No to keep them (for example if you will reinstall).', mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES);
end;

function WantsDataRemoved: Boolean;
begin
  Result := RemoveDataChosen;
end;
