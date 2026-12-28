# Put Intentic OS on a PC

Intentic OS turns a spare PC into a machine for your sandboxes, with Intentic Browser as its screen. It needs an Intel or AMD PC with UEFI.

1. **Get the image** from [intentic.dev/os](https://intentic.dev/os/).
2. **Write it to a USB stick** of 4 GB or more with Rufus or balenaEtcher, which erases it.
3. **Switch Secure Boot off** in the PC's setup, which F2 or Del opens as it starts.
4. **Start the PC from the stick**, pick the disk to erase and type `ERASE`.
5. **Write the recovery key down**, take the stick out and sign in.

**On several PCs**, a stick can carry a [key file](../../_hosts/os/README.md#a-stick-that-says-where-the-pc-belongs) that connects each one.

**In a virtual machine**, run **os** in **Apps** of a sandbox with the intentic repository.

## The sandbox it comes with

A new tab shows this PC's apps and settings. Only agents need an AI plan.

The apps and files are in a sandbox of the PC's own, which the first person who signs in owns. To have your apps here, [copy them from another sandbox](copy-sandbox.md).

- It sees the PC's Downloads until you invite somebody into it, and never those of a private window.
- The box beside a download sends it to any of your sandboxes.
- Once removed it does not come back. Your downloads stay.

## Screen, lid and sleep

After five minutes alone, with the lid closed, or at a short press of the power button, the screen locks and goes dark. Your sandboxes work on.

- The first person chooses a PIN, or goes without. No agent can enter or change it.
- **Sleep**, in **System settings**, stops every sandbox. The PC wakes itself for the next thing one has planned.

## What to expect

- **PrtSc** takes [screenshots and recordings](screenshots.md).
- The browser sees only the files you give a site.
- YouTube plays. Netflix, X, Instagram, Twitch and Spotify do not: they need licensed codecs.
- With a security chip (TPM 2.0) the PC opens its encrypted disk by itself. Without one, set a passphrase.
- Updates start at the next restart. One that does not come up is undone.
- [When it breaks](intentic-os-recovery.md), the system is put back and your files stay.
- NVIDIA cards work from the GTX 16 and RTX 20 on ([licence](https://www.nvidia.com/en-us/drivers/nvidia-license/)). For a sandbox, run `ic os trust <sandbox>` and turn on **GPU access** in its Docker capability.
- Bluetooth devices pair in System settings.
