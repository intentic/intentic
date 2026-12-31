# Install an app you downloaded

Press an installer in **Downloads** or in **Files** and it installs, as it would on any computer. When one finishes downloading, the message has **Install** on it.

## Install it

1. Press the file. A sheet shows the app's name, its maker and the site it came from.
2. Pick where it goes, if there is a choice. The best one is picked for you.
3. Press **Install**.

A Windows app opens its own installer in a tab. Go through it as usual. A Linux app shows a progress bar. At the end, **Open** starts the app and **Delete the installer** clears the file away. The app stays in **Apps**.

## What you can install

| File | What happens |
| --- | --- |
| `.exe`, `.msi` | Its own installer opens, here or on a connected Windows PC |
| `.deb`, `.AppImage` | Installs in the sandbox |
| `.rpm`, Flatpak, Snap, `.dmg`, `.msix` | Not for this system. The sheet offers the catalog's version if there is one, or an agent |
| `.sh`, `.run` | A script. Read it first, or have an agent do it |

## Where it goes

- **The Linux version from the catalog**, when the app has one. It starts faster than the Windows one and updates more easily.
- **A Windows PC you connected**, if it is on. The installer opens on that computer's screen, so somebody has to be there.
- **This sandbox**, with Wine.

## The first Windows app

The sandbox needs Windows support for it, about 2.5 GB, and the sheet says so. Press **Install** and it is added first, then the installer opens. On your own computer this takes a few minutes and nothing stops. A hosted sandbox restarts for it, once nobody is working, and the install goes on afterwards.

## On Intentic OS and in Intentic Browser

On Intentic OS, press an installer in the browser's downloads list and the same sheet opens in the PC's own sandbox. On Windows, Intentic Browser hands it to Windows, which asks what it always asks.

## Before you press Install

Nobody checks the file for you. Look at the site on the sheet: it should be the app's own.
