# What Intentic OS is made of

Intentic OS is a Linux kernel, one program of ours and Docker Engine, with a browser as its screen.

![A PC cut open. Intentic Browser on Sway is the screen. Below it, sandboxes, one of them in a Kata microVM, run on Docker Engine, over our own program in Blood and the Linux kernel. The disk holds two read-only systems and your data. Nix builds each release before it reaches the PC.](intentic-os-parts/inside.svg)

## Why these parts

| Part | Why it is there |
| --- | --- |
| **Intentic Browser** | [Your screen](intentic-browser.md): our Chromium, in a container away from your files. No other program can read your sign-ins |
| **Sway** | Puts windows on the screen |
| **Kata** | Keeps a sandbox with the **Docker** connection on a kernel of its own, away from the PC. One you [trust](intentic-os.md#good-to-know) shares the PC's and has no Docker |
| **Docker Engine** | The standard one, with containerd. Ordinary Docker commands work; one that would take over the PC is refused |
| **Our program** | Does the work of systemd, an installer and an updater. Written in [Blood](https://github.com/anomalyco/blood) |
| **Linux kernel** | Built by us. It starts only the exact system it was released with |
| **Your data** | The only writable part of the disk: sandboxes, browser profile, downloads, settings |
| **Nix** | Fetches the parts we take from others, each at a fixed version |

Sandboxes use Nix too, on any machine: agents add tools with it, without a rebuild.

## Which engine runs your sandboxes

Which container engine starts them depends on the machine.

![Intentic OS has Docker Engine built in. A Windows PC has intentic-engine in WSL 2, which holds Docker Engine or, if you choose it, engined. Linux uses Docker Engine and a Mac uses Docker Desktop. The sandboxes are the same on all of them.](intentic-os-parts/engines.svg)

- **intentic-engine** is only for Windows: a small Linux with Docker Engine in it, so you need no Docker Desktop. Intentic OS does not use it.
- **engined** is our fork of [Kiri](https://github.com/libracoder/kiri), which starts containers faster. It is off unless you run `ic engine daemon engined`; `dockerd` in its place goes back. Your sandboxes move along, other containers do not.
- **A sandbox we host** is a virtual machine of its own, with no engine under it.

## In the code

- [The system](../../_hosts/os/README.md) and [its Nix file](../../_hosts/os/nix/default.nix)
- [intentic-engine](../../_hosts/ic/engine/README.md) and [engined](../../_hosts/ic/engine/daemon/README.md)
