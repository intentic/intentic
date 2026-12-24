# explorer-menu

"Open with Intentic" in Windows 11's own context menu, on folders, the empty space inside one, and the document types the app opens.

Windows 11's menu lists only entries from an app package, so this is one DLL (the menu command) plus a small signed package that gives the app an identity. Explorer loads the DLL into itself.

## Rules

- Windows registers the package only if its signer is trusted on that PC. A release signed with a real certificate registers silently. Otherwise the first interactive install makes a one-off certificate and asks one UAC prompt.
- Silent and background installs never prompt. Without a registration the installer writes the classic menu entry instead.
- The package's file types must match `fileAssociations` in `tauri.conf.json`; a test fails when they drift.
- What Windows calls and answers is C, in [win](win). What to do with it is Blood, and its tests run on Linux.

## Key files

- [src/menu.blood](src/menu.blood): the menu entry.
- [src/register.blood](src/register.blood): registers and removes the package.
- [src/trust.blood](src/trust.blood): whether its signer is trusted, and the one-off certificate.
- [src/manifest.blood](src/manifest.blood) and [AppxManifest.xml](AppxManifest.xml): the package manifest.
- [tests/README.md](tests/README.md): trying it on a Windows PC.

## Commands

```sh
blood test _editor/desktop-app/explorer-menu
_tools/blood/build.sh windows-x64 _editor/desktop-app/explorer-menu intentic_explorer_menu.dll --emit cdylib
```

On a Windows PC, from the install folder:

```powershell
regsvr32 /n /i:interactive intentic_explorer_menu.dll   # register
regsvr32 /u /n /i:quiet intentic_explorer_menu.dll      # remove
Get-Content ~\.intentic\logs\explorer-menu.log -Tail 5
```
