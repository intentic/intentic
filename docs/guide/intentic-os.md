# Put Intentic OS on a PC

Use Intentic OS to turn a spare 64-bit Intel or AMD PC with UEFI into a host for your sandboxes.

[See what it is made of](intentic-os-parts.md), from the screen down to the disk. The screen is [Intentic Browser](intentic-browser.md), with websites, sandboxes and apps in the same tabs.

## Install it

**Installing erases the PC's disk.** You need a USB stick of 4 GB or more.

1. **Get the image** from [intentic.dev/os](https://intentic.dev/os/).
2. **Write it to the stick** with Rufus or balenaEtcher, erasing the stick.
3. **Switch Secure Boot off** in the PC's setup, usually F2 or Del.
4. **Start from the stick**, pick the disk and type `ERASE`.
5. **Keep the recovery key**, take the stick out and sign in.

For several PCs, a stick can carry a [key file](../../_hosts/os/README.md#a-stick-that-says-where-the-pc-belongs) that connects each one.

## Work on the PC

The first sign-in creates this PC's sandbox, which **Super+0** opens. It sees Downloads until you invite somebody. [Copy apps and tools](copy-sandbox.md) from another. **System settings ▸ Sandboxes** manages all.

**Send to…** copies a download elsewhere; removing that copy leaves the original.

Five idle minutes, a closed lid or a short power press locks the screen, not the sandboxes. The first person sets a PIN no agent can enter or change. **Sleep** in **System settings** stops everything until you or a planned task wakes the PC.

## Update without losing your work

![An update fills the spare system slot. After restart, checks keep the new slot or return to the old one; your data stays untouched.](intentic-os/updates.svg)

Updates download daily but start after restart. The new system must start the engine, previous sandboxes and screen; otherwise the old version returns. Use **System settings ▸ System ▸ Roll back** to go back yourself.

Your files, sandboxes and settings live apart from both system slots. [Recovery](intentic-os-recovery.md) can put the system back without touching them.

## Good to know

- **PrtSc** takes [screenshots and recordings](screenshots.md); Bluetooth devices pair in **System settings**.
- On a Wi-Fi that asks you to sign in, that page opens by itself and closes once you are online. To notice it, the PC asks `intentic.dev` for a page each time it joins a network.
- **System settings ▸ Usage** shows what uses the PC. The figures stay there.
- A TPM 2.0 chip opens the encrypted disk itself. Without one, choose a passphrase; with neither, the disk is not encrypted. Keep the recovery key elsewhere.
- NVIDIA cards work from the GTX 16 and RTX 20 on, also for [games](intentic-os-games.md). Give one to a sandbox with `ic os trust <sandbox>` and **GPU access** in its Docker capability. It then has the card and no Docker.
