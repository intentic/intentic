# Intentic OS

An operating system for running sandboxes: one Linux kernel, one static program in Blood, and the container engine.

No boot loader, initial RAM disk, systemd or package manager: the firmware starts a signed kernel whose command line names the read-only root's hash.

An update goes into the spare of two slots and starts once. It becomes permanent only after the engine and sandboxes answer.

## Rules

- Only [base/kernel](base/kernel) makes system calls.
- The build stops when the kernel did not take an option from [kernel/base.config](kernel/base.config).
- An image built with `OS_HARNESS=1` has a root shell on a virtual port. Never publish one.
- Names in `base/` are global: two functions with the same name in different files do not compile.
- Nothing is published. It is proven on one real PC, a laptop with a security chip and two graphics chips.
- A release is signed twice, with RSA and with `hsig-root/1` ([pq-suite](../../_shared/pq-suite)), and a machine asks for both. The public keys are in [keys](keys), and an image takes releases only when built with them: `OS_RELEASE_CERT=keys/release.x509.bin OS_RELEASE_SLH_KEY=keys/release.slh.pub.bin`. The private ones are the secrets `OS_RELEASE_SIGNING_KEY` (RSA) and `OS_RELEASE_PQ_SIGNING_SEED`. New keys reach a machine only in a release signed with these, so losing them ends updates.
- No NVIDIA driver, Bluetooth, microphone for sandboxes, brightness control or SSH server.

## Build and test

`build.sh <out>` needs only Nix. `OS_EDITION=desktop` adds the desktop, whose screen is the browser of the newest released desktop app, or in the one `OS_APP` names, with the Chromium that app was checked with. The system tests are whole machines in QEMU:

```sh
OS_WORK=~/os-work OS_ONLY=inputs ./build.sh out
. ~/os-work/inputs && test/make-images.sh images
test/system.py work images            # every test, or name some: stick keys update dead
```

`blood test` in `base/` runs the unit tests.

## In a window

The `os` app of the [Run targets](../../.intentic/run.json) starts [view/run.sh](view/run.sh) on a computer with Docker and `/dev/kvm`: this checkout's desktop edition, new each time, on that computer's screen in Devices. `view/run.sh shot`, `type`, `key`, `click` and `sh` do things in it.

## On a real PC

[metal/metal.py](metal/metal.py) installs an image on a test PC over the network, checks it, and tries updates, as often as you like. The PC keeps a USB stick with a small NixOS rescue that the firmware always starts first. The rescue starts Intentic OS once, so a crash, hang or power cut ends in the rescue again. `--help` has the first-time steps.

The `os-jurek` app of the Run targets updates such a PC from the checkout, its app included ([metal/run.py](metal/run.py)); `run.py <pc> --fresh` reinstalls it.

Installing erases the PC's disk. `test/rehearse.py` runs all of it against a virtual PC; run it before changing anything in `metal/`.

## A stick that says where the PC belongs

A key file beside `EFI` on the install stick connects the PC by itself after every install. A stick may carry several:

| Saved in the editor | File | The PC |
| --- | --- | --- |
| A Linux computer's card, **Intentic OS install stick** | `intentic-enroll.json` | becomes a computer of that sandbox |
| An organisation's page, **Intentic OS install sticks** | `intentic-organisation.json` | runs a sandbox of its own in that organisation |
| By hand, for choices without a key | `intentic-install.json` | does what the choices say |

Any of them may hold `"wifi": {"ssid", "password"}`, `"unattended": true` and `"ownSandbox": false`.

- `image/stick.sh <stick or disk.img> <file>...` puts them there. Windows does not show that partition.
- A PC is known by its serial numbers and network chips (`os computer`), so installing it again gives it the same card or sandbox.
- **Install without asking** erases the PC's disk 15 seconds after the start. It takes exactly one internal disk, without this system on it. Otherwise the installer asks as usual.
- The recovery key then stays on the PC: `os recovery-key`.
- Whoever holds the stick can read its key and Wi-Fi password. Revoke the key when a stick is lost.

[base/stick.blood](base/stick.blood) reads the files and [enroll](image/root/usr/lib/os/enroll) does what they say. `metal.py enroll <file>` keeps a sandbox's file for a test PC.

## The PC's own sandbox

An installed desktop comes with one sandbox, for the first person who signs in. Its image is fetched from the first moment there is a network; the sandbox is made at the sign-in. `ownSandbox: false`, on the stick or in `os.json`, leaves both out, and an organisation's stick says so by itself. `/var/lib/intentic-os/own-sandbox.json` remembers whose it is, so a second person gets none and a removed one stays away.

[ic's own_sandbox](../ic/src/os/own_sandbox.blood) keeps that file, and the app's [own_sandbox.rs](../../_editor/desktop-app/src-tauri/src/own_sandbox.rs) makes the sandbox.

It has the PC's `~/Downloads` as its own ([policy/downloads.blood](../ic/src/os/policy/downloads.blood)), and only while it has no other member ([pc-downloads.ts](../../_sandbox/sandbox/src/app-state/homes/pc-downloads.ts)).

## Key files

- [base/init/init.blood](base/init/init.blood): PID 1, in order.
- [base/init/services.blood](base/init/services.blood): the services and what each waits for.
- [base/install.blood](base/install.blood): installing.
- [base/control/wire.blood](base/control/wire.blood): every request a machine accepts.
- [test/system.py](test/system.py): what is known to work.
- [metal/rescue-start.sh](metal/rescue-start.sh): how a test PC always comes back.
