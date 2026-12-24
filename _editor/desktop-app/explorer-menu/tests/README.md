# Testing the DLL

`blood test _editor/desktop-app/explorer-menu` covers what the DLL decides, on any system. This folder covers the DLL itself, and says how to check what only a real Windows 11 can show.

## Under Wine

```sh
_tools/blood/build.sh windows-x64 _editor/desktop-app/explorer-menu /tmp/intentic_explorer_menu.dll --emit cdylib
_editor/desktop-app/explorer-menu/tests/run.sh /tmp/intentic_explorer_menu.dll
```

- `surrogate.c` does what Explorer's surrogate does. It loads the DLL, asks for its class, walks the interfaces and counts, asks for the title, icon and state, invokes the entry with several paths, one, none and broken ones, works it from eight threads, and unloads it while a thread it ran on is still there. `app.c` stands in for the app and says how it was started.
- `install.c` does what regsvr32 does. Wine has no packaging API, no deployment service and no stored keys, so `stand_ins.c` puts its own in their place and prints each call with everything it was given. The certificate store, rundll32 and regsvr32 are Wine's.

What they print is compared with `surrogate.txt` and `install.txt`, line for line. After a deliberate change, `run.sh <dll> _editor/desktop-app/explorer-menu/tests` writes both again.

So Wine shows that the calls are the intended ones. It does not show that Windows accepts them: that the package opens, that its signature holds, that it registers, that the UAC prompt appears, or that Explorer lists the entry and hosts the DLL.

## On Windows 11

Needed once for each change to `win/*.c` or to `AppxManifest.xml`. Use a PC or VM with the app installed, signed in as a standard user, best one that never had the Visual C++ runtime installed. With a standard user, the prompt asks for another account's password, and the line `certificate trusted` is in that account's `explorer-menu.log`. Run this in PowerShell, not as an administrator, from the app's install folder:

```powershell
$dll = 'intentic_explorer_menu.dll'
function Register($words) { (Start-Process regsvr32 "/s $words `"$PWD\$dll`"" -Wait -PassThru).ExitCode }
function Log($n) { Get-Content ~\.intentic\logs\explorer-menu.log -Tail $n }
function Keys { certutil -user -csp "Microsoft Software Key Storage Provider" -key | Select-String Intentic-ExplorerMenu }
function Certificates { Get-ChildItem Cert:\LocalMachine\TrustedPeople | ? Subject -eq 'CN=Intentic Explorer Menu' }
```

1. **An update of the DLL alone.** With the installed DLL registered, rename it, put the new one in its place and run `Register '/n /i:quiet'`. It answers 0 with no prompt, and `Log 1` says `already registered`. The entry still works in Explorer.
2. **From nothing.** Run `Register '/u /n /i:quiet'`, which answers 0. As an administrator, delete what `Certificates` lists. `Register '/n /i:quiet'` then answers 5, shows no prompt, and `Log 1` says `signing here needs one admin prompt`.
3. **The prompt declined.** `Register '/n /i:interactive'` and No. It answers 5, and `Log 1` says `the admin prompt was declined`. `Get-AppxPackage Intentic.ExplorerMenu` and `Keys` list nothing.
4. **The prompt accepted.** The same and Yes. It answers 0, and `Log 2` says `certificate trusted` and `signed on this PC and registered`. `Get-AppxPackage Intentic.ExplorerMenu` lists one package with the version the log named and Status `Ok`. `Certificates` lists one with the friendly name that says what it is, and `Keys` lists nothing. No `intentic-explorer-menu-*` file is left in `$env:TEMP`.
5. **The entry.** Right-click a folder, the empty space inside one, a `.md` file, and three files at once, one with an emoji in its name. Windows shows the entry on a file type only when some program is registered for it. The app's installer registers its types, so on a PC without the app a `.md` file has no entry. Each time "Open with Intentic" is in the new menu with the app's icon and opens every item picked. It is not on a `.exe`, and "Show more options" does not list it a second time.
6. **A long selection.** Put `app.exe` from `run.sh`'s folder in the place of `intentic-desktop.exe`. Pick 300 `.txt` files whose paths are over 200 characters each and open them. `started.txt` names all 300, over three launches or so. Put the app back.
7. **The surrogate.** Right after step 5, `Get-Process dllhost | ? { $_.Modules.ModuleName -contains $dll }` lists one process, and a few minutes later none. `Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Id = 1000, 1001; StartTime = (Get-Date).AddHours(-1) }` names no dllhost, regsvr32 or rundll32.
8. **Changed contents.** Register a DLL built from a manifest with one file type more: `/i:quiet` keeps the old registration and says so, `/i:interactive` asks once, and `Get-AppxPackage` then lists the new version alone. `Certificates` still lists one.
9. **Removal.** `Register '/u /n /i:quiet'` answers 0, `Log 1` says `1 package(s) removed`, and the entry is gone.
10. **The installer.** Build the setup program with this DLL. Install it and decline the prompt: "Open with Intentic" is then under "Show more options" only. Install again and accept: it is in the new menu, and no longer under "Show more options". Open the app, use the menu, and run a newer setup program: it closes the app without asking, and the entry still works. Uninstall: the entry and the package are gone.
11. **A signed release.** With an `intentic-explorer-menu.msix` that a release signed in the folder, `Register '/n /i:quiet'` answers 0 with no prompt, and `Log 1` says `the release's signed package registered`.
