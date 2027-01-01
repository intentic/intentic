# Install an app I downloaded

As someone who has installed programs by downloading them all my life, I want to press an installer and have the app, so that I never need to know what the sandbox runs on or which page adds what.

I download `DiscordSetup.exe`. The message that it arrived has **Install**, and so has the file in **Downloads** and in **Files**. A press opens a small sheet: Discord, from discord.com, and the ways to have it. The Linux version is picked, and the file I downloaded is there too, on my Windows PC or in the sandbox. For an app nobody made for Linux, its own installer opens in a tab and I press Next as always. At the end the app is one press away, and so is getting rid of the installer.

## Acceptance criteria

- [ ] An installer that finishes downloading says so with **Install**, and a file that was there before says nothing
- [ ] Pressing an installer in Downloads opens the sheet, and so do **Install** in a file's menu and on the opened file
- [ ] The sheet names the app, its maker and version as the file says them, and the site it was downloaded from
- [ ] A Windows installer of an app the catalog has for Linux offers that version first, and the file itself beside it
- [ ] A connected Windows PC that is on is offered, and is offered first when I sit at a Windows computer
- [ ] The first Windows app says how much Windows support adds, adds it after one press and goes on to the installer
- [ ] Where that takes a restart the sheet says so before I press, and the install goes on after it
- [ ] A Windows app's own installer opens in a tab as soon as it has a window, and a Linux package shows how far it is
- [ ] The end says the app is installed, with **Open** and **Delete the installer**, also when I closed the sheet
- [ ] An `.rpm`, a Flatpak, a Mac image or a script says why it does not install here and offers the catalog's version or an agent
- [ ] In the sandbox I can find Debian apps after the catalog results. An app in both lists appears once
- [ ] I see how many results are left and can show more without losing the first ones
- [ ] The app page says it comes from Debian, gives its version when available and tells me it hasn't been tried here
- [ ] I can tell when the list is loading, the network failed or the signature didn't check out. If neither list has my app, I can ask an agent
- [ ] A page saved under an installer's name, or a program for another processor, is said to be that before anything runs
- [ ] A reader who may not install apps sees the file as any other
- [ ] Nothing installs without a person's press on **Install**
- [ ] On Intentic OS, an installer pressed in Intentic Browser opens the same sheet, and on Windows it opens in Windows
