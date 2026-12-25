# Install Intentic OS on a spare PC

Turn a spare Intel or AMD PC into a machine that only runs your sandboxes, updates itself and rolls back an update that fails to start.

You need a 64-bit Intel or AMD PC that boots with UEFI, a disk of 40 GB or more, a USB stick, and a screen and keyboard for the first start. The download has no desktop.

**The installer erases the first internal disk.** Unplug any other disk you want to keep.

1. Download the ISO from https://intentic.dev/os/ and compare its SHA-256 with the one shown there.
2. Write it to the USB stick with Fedora Media Writer, balenaEtcher, or Rufus in DD mode.
3. Start the PC from the stick. The menu waits five seconds, then installs.
4. If it asks for a disk passphrase, type at least 12 characters and keep a copy somewhere else.
5. If the PC unlocks its disk by itself (TPM 2.0 with Secure Boot), save the recovery key first: on the PC's screen type `/recovery`, then `show`. Copy the key and the boot menu password off the machine.
6. In the app, add a sandbox. Under **Where it runs**, open **More ways** and pick **A command for a server**.
7. On the PC's screen, type the setup code or paste the whole command. The code lasts 30 minutes.

The PC connects and starts its first sandbox. It now shows as one of your computers, where you can run more sandboxes.

## Good to know

- A new release downloads daily and starts at the next restart. To restart into it, ask the agent in the first sandbox. It asks you first.
- After three failed starts the PC goes back to the previous release. You can also ask that agent to roll back.
- A lost passphrase cannot be recovered.
- Another signed boot stick could unlock a disk that unlocks by itself. Keep the PC where you control it.
- There are no drivers for NVIDIA cards in the download, and no ARM version.
