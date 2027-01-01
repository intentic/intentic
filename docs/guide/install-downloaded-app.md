# Install an app you downloaded

1. Press the installer in **Downloads** or **Files**, or press **Install** in the download notification.
2. Check the app’s name, maker and source. If several destinations are available, the recommended one is selected.
3. Press **Install**.

Follow the Windows installer in its tab or watch the Linux progress bar. When it finishes, **Open** starts the app. **Delete the installer** removes the file. The app stays in **Apps**.

## What you can install

| File | What happens |
| --- | --- |
| `.exe`, `.msi` | Its own installer opens, here or on a connected Windows PC |
| `.deb`, `.AppImage` | Installs in the sandbox |
| `.rpm`, Flatpak, Snap, `.dmg`, `.msix` | Not for this system. The sheet offers the catalog's version if there is one, or an agent |
| `.sh`, `.run` | A script. Read it first, or have an agent do it |

## Debian's other apps

In the sandbox, choose **Apps** → **Get apps** and type at least two characters. The first search downloads Debian’s list and checks its signature. Catalog matches appear first, without duplicates.

**From Debian** shows how many matches you’ve loaded. Press **Show more apps** for the next 40. An app’s page says it’s untested here and shows its version when available. Press **Install**, then **Open**.

## Where it goes

- **The Linux version from the catalog**, when the app has one. It starts faster than the Windows one and updates more easily.
- **A Windows PC you connected**, if it is on. The installer opens on that computer's screen, so somebody has to be there.
- **This sandbox**, with Wine.

## The first Windows app

The sandbox needs Windows support for it, about 2.5 GB, and the sheet says so. Press **Install** and it is added first, then the installer opens. On your own computer this takes a few minutes and nothing stops. A hosted sandbox restarts for it, once nobody is working, and the install goes on afterwards.

## On Intentic OS and in Intentic Browser

On Intentic OS, press an installer in the browser's downloads list and the same sheet opens in the PC's own sandbox. On Windows, Intentic Browser hands it to Windows, which asks what it always asks.

## Before you press Install

Nobody checks the file for you. Make sure it came from the app’s own site.
