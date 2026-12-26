# Try Intentic OS before it is out

Intentic OS turns a spare PC into a machine that only runs your sandboxes. It is still being tested and has no download, but you can build it from the source and look at it.

**In a window.** In a sandbox that holds the intentic repository, open **Apps** and run **os**. It builds the system from your checkout and starts it in a virtual machine on your computer, which needs Docker and `/dev/kvm`. The first run takes about an hour, later ones a few minutes. Its screen appears under that computer in **Devices**.

**On a PC you can erase.** Follow [the test kit](../../_hosts/os/README.md). It installs over the network, and a USB stick with a rescue system brings the PC back when an image does not start.

**On several PCs.** An install stick can carry a key file you save in the editor. Each PC then connects to your sandbox by itself, or joins your organisation with a sandbox of its own. It can also join the Wi-Fi and install with nobody at the screen. [The details](../../_hosts/os/README.md#a-stick-that-says-where-the-pc-belongs).

## What to expect

- **Installing erases the disk you pick.** Unplug any other disk you want to keep.
- With a security chip (TPM 2.0) the PC encrypts its disk and opens it by itself. Save the recovery key it shows. Without a chip the disk is only encrypted if you set a passphrase.
- An update is fetched daily and starts at the next restart. One whose sandboxes do not come up is left again by itself.
- There are no drivers for NVIDIA cards or Bluetooth, and no ARM version.
