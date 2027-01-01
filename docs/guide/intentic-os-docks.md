# Screens on a USB dock with Intentic OS

A dock's network, sound and USB sockets work as soon as it is plugged in. So do its screens, if the dock passes on the PC's own picture (USB-C, Thunderbolt). Docks with **DisplayLink** do not: each needs a program that only its maker, Synaptics, may hand out.

**We have never had such a dock to try.** In our tests a dock that is only imitated shows the desktop, with a program of our own in place of Synaptics'.

## Turn the screens on

1. Plug the dock in and get online. A notification says that its screens are off.
2. Open **System settings ▸ System**. The dock is there by its name.
3. **Read the agreement** leads to Synaptics' terms. If you accept them, press **Accept and download**.

The PC downloads the program from Synaptics (7 MB) and the screens turn on by themselves, now and each time you plug in the dock. In a terminal it is `ic os displaylink get --accept-licence`, and `ic os displaylink remove` takes it away again.

## How do I know it is DisplayLink?

The notification comes only for those. Most docks that fit an ordinary USB-A socket are, and so are many that say "universal" or run three screens from a laptop that can do two. The dock's box or data sheet names it.

## Good to know

- A PC with an encrypted disk that asks for its passphrase asks on its own screen, not on the dock's. So does the recovery menu.
- The PC's processor packs every picture. Games and video in full screen run better on a screen plugged into the PC.
- Nobody can read what Synaptics' program does. It runs only while the dock is plugged in, and sees the pictures of the dock's screens, but no files, no network and no other screen.

## When a screen stays dark

- **System settings ▸ System** says under the dock's name how far it is.
- Pull the dock's plug and put it in again. A dock with its own power supply needs that one too.
- [Open an issue](https://github.com/intentic/intentic/issues/new) with the dock's name and what `ic os displaylink status` says. If it works, tell us as well: yours may be the first we hear of.
