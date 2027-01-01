# Put Intentic OS on a PC

Turn a spare 64-bit Intel or AMD PC with UEFI into a host for sandboxes. [Its parts](intentic-os-parts.md).

## Install it

**Installing erases the PC's disk.** You need a 4 GB USB stick.

1. **Get the image** from [intentic.dev/os](https://intentic.dev/os/).
2. **Write it to the stick** with Rufus or balenaEtcher.
3. **Start from the stick** (F12, F9 or Esc). If a blue screen comes, [confirm our key](#with-secure-boot-on).
4. **Pick a language and disk**, and type `ERASE`.
5. **Keep the recovery key**, take the stick out and sign in.

A [key file](../../_hosts/os/README.md#a-stick-that-says-where-the-pc-belongs) connects several PCs or turns on [SSH](intentic-os-ssh.md).

## With Secure Boot on

The first start stops at **Security Violation**. Confirm ours once, with arrows and Enter:

1. **OK**, then any key within ten seconds
2. **Enroll key from disk ▸ INTENTIC ▸ intentic-key.cer** (one of two INTENTICs has it)
3. **Continue ▸ Yes ▸ Reboot**

If the PC refuses the stick, allow Microsoft's **third-party CA** in its setup (F2 or Del), or turn Secure Boot off.

## Work on the PC

The first sign-in creates its sandbox. Write to it by **Super+Space**; **Super+0** opens it. It sees Downloads until you invite somebody, and can [file them](downloads.md). [Copy apps and tools](copy-sandbox.md) from another.

With two screens, drag a tab past the edge, or press **Super+Shift+←** or **→**. [USB docks](intentic-os-docks.md) may need a program. **Ctrl+P** [prints](intentic-os-printers.md). It [scans](intentic-os-scanners.md).

Apps [ask first](intentic-os-microphone.md) to use the microphone or camera.

**Passwords** saves your sign-ins, fills them in and lends them to sandboxes. **Secure**, in its settings, asks first.

Idle, only the screen locks. The first person sets a PIN no agent can enter or change. **⏻** restarts, stops or sleeps it.

## Update without losing your work

![An update fills the spare slot. Checks keep it or go back; your data stays.](intentic-os/updates.svg)

Updates download daily and start with the next restart. If one fails, the old version returns. **System settings ▸ System ▸ Revert** does it too. [Help](intentic-os-recovery.md).

## Good to know

- On each network the PC asks `intentic.dev` for a page, to open a Wi-Fi's sign-in.
- **System settings ▸ Usage** stays on the PC.
- **System settings ▸ Sound** has effects for thin speakers, quiet speech and surround.
- A TPM 2.0 chip opens the encrypted disk. Without one, only a passphrase does.
- NVIDIA cards work from GTX 16 and RTX 20 on, [games](intentic-os-games.md) too; [older](intentic-os-nvidia.md) may. `ic os trust <sandbox>` and **GPU access** in its Docker capability give a sandbox the card instead of Docker.
