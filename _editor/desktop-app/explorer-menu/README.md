# explorer-menu

"Open with Intentic" in Windows 11's own context menu, on folders, the empty space inside one, and the document types the app opens.

Windows 11's menu lists only entries from an app package, so this is one DLL (the menu command) plus a small signed package that gives the app an identity.

## Rules

- Windows registers the package only if its signer is trusted on that PC. A release signed with a real certificate registers silently. Otherwise the first interactive install makes a one-off certificate and asks one UAC prompt.
- Silent and background installs never prompt. Without a registration the installer writes the classic menu entry instead.
- The package's file types must match `fileAssociations` in `tauri.conf.json`; the build fails when they drift.
- All code is Windows only: on Linux the crate is empty.

## Key files

- [src/com.rs](src/com.rs): the menu entry Explorer loads.
- [src/register.rs](src/register.rs): registers and removes the package.
- [AppxManifest.xml](AppxManifest.xml): the package manifest.
- [build.rs](build.rs): fills in publisher and version, checks file types.

## Commands

On Linux, from this folder:

```sh
cargo xwin build --release --target x86_64-pc-windows-msvc
```

On a Windows PC, from the install folder:

```powershell
regsvr32 /n /i:interactive intentic_explorer_menu.dll   # register
regsvr32 /u /n /i:quiet intentic_explorer_menu.dll      # remove
Get-Content ~\.intentic\logs\explorer-menu.log -Tail 5
```
