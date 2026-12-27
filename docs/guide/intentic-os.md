# Try Intentic OS before it is out

Intentic OS turns a spare PC into a machine that only runs your sandboxes. It is still being tested, but you can build it from the source.

**In a window.** In a sandbox that holds the intentic repository, open **Apps** and run **os**. It builds the system from your checkout and starts it in a virtual machine on your computer, which needs Docker and `/dev/kvm`. The first run takes about an hour. Its screen appears under that computer in **Devices**.

**On a PC you can erase.** Follow [the test kit](../../_hosts/os/README.md). It installs over the network, and a USB stick with a rescue system brings the PC back when an image does not start.

**On several PCs.** An install stick can carry a key file you save in the editor. Each PC then connects to your sandbox by itself, or joins your organisation with a sandbox of its own. It can also join the Wi-Fi and install with nobody at the screen. [The details](../../_hosts/os/README.md#a-stick-that-says-where-the-pc-belongs).

## The sandbox it comes with

The PC has one sandbox of its own, and the first person who signs in owns it. It appears among your sandboxes as soon as you are in. To have your apps and files on this PC, [copy them from another sandbox](copy-sandbox.md).

- It sees the PC's Downloads until you invite somebody into it, and never those of a private window.
- The box beside a download sends it to any of your sandboxes.
- You can remove it like any sandbox. It does not come back. Your downloads stay.
- A second person who signs in on the same PC does not get one.
- To install without it, put `"ownSandbox": false` in the stick's `intentic-install.json`. A PC that joins an organisation has none.

## What to expect

- **PrtSc** takes [screenshots and recordings](screenshots.md).
- Protected video (Netflix) plays from the browser's second start on.
- **Installing erases the disk you pick.** Unplug any other disk you want to keep.
- With a security chip (TPM 2.0) the PC encrypts its disk and opens it by itself. Save the recovery key it shows. Without a chip the disk is only encrypted if you set a passphrase.
- An update is fetched daily and starts at the next restart. One whose sandboxes do not come up is left again by itself.
- There are no drivers for NVIDIA cards or Bluetooth, and no ARM version.
