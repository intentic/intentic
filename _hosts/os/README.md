# Intentic OS from the kernel up

An operating system for running sandboxes: one Linux kernel, one static program written in Blood above it, and the container engine.

It replaces the Fedora image in [`_hosts/os-image`](../os-image) and takes nothing from it. That image is still the one
people are sent. This one takes over once it has run on real hardware (see "What is not there yet").

## How it is put together

```dag
{ "title": "What starts what", "direction": "LR",
  "nodes": [
    { "id": "fw", "label": "UEFI firmware" },
    { "id": "kernel", "label": "Linux", "note": "one file, holds the root's hash", "accent": "1" },
    { "id": "base", "label": "os", "note": "PID 1 and every service of ours", "accent": "2" },
    { "id": "engine", "label": "containerd, dockerd", "accent": "3" },
    { "id": "box", "label": "Trusted sandbox", "note": "this kernel", "accent": "4" },
    { "id": "vm", "label": "Untrusted sandbox", "note": "a kernel of its own", "accent": "5" }],
  "edges": [
    { "from": "fw", "to": "kernel" }, { "from": "kernel", "to": "base" }, { "from": "base", "to": "engine" },
    { "from": "engine", "to": "box" }, { "from": "engine", "to": "vm" }] }
```

There is no boot loader, no initial RAM disk, no systemd, no udev and no package manager. The firmware starts the kernel
directly. The kernel's command line is built into it and names the hash of the root file system, so the one signature on
the kernel covers every file. The root is read-only and each block is checked as it is read.

The base ([`base/`](base)) is the init, the network, the disks, the clock, the updater, the installer and the command
`os`. A service of ours is a function of that program running in a process of its own. Starting one costs a fork.

**Installing does not restart the machine.** `os install` makes the partitions and an encrypted file system, hands it to
PID 1, and the machine is in use. The system is copied from the stick behind that, and the running root moves over to the
disk while it is mounted. The stick can come out when the copy has been read back and checked.

**An update is a second copy, started once.** There are two slots. A release that is signed for the channel goes into the
spare one, the firmware is told to start it one time only, and the base makes that permanent after the engine and the
sandboxes answer. A kernel that hangs, a root that is missing or an engine that does not start all end the same way: the
machine starts the slot it had.

**A desktop's start learns from the one before.** Each start notes which files it opened and which parts of the large ones
were used. The next start has several processes read those at once while the session comes up, which then waits for
nothing ([`base/ahead.blood`](base/ahead.blood)). `readahead` stops after half a megabyte however much it is asked for,
so the readers ask piece by piece.

**The disk's key belongs to this machine and this release.** The security chip (TPM) gives it to the kernel it was sealed
for, and closes itself as soon as the disk is open. A recovery key on paper opens the disk without the chip. A passphrase
can stand in for the chip.

**Requests are typed.** Two sockets take one JSON request and give one JSON answer. [`control/wire.blood`](base/control/wire.blood)
is the whole list. Whoever may open `/run/os/owner.sock` may change things, and `/run/os/status.sock` only answers
questions, so it can be handed to a sandbox. There is no request that runs a command.

## Trusted and untrusted sandboxes

A sandbox the owner trusts (`ic os trust <name>`) is an ordinary container. It shares the kernel, the graphics card and
memory with the machine at full speed, and a bug in the kernel reaches everything. A privileged sandbox that is not
trusted gets a virtual machine: Kata's runtime with its built-in hypervisor, started through the base, which takes this
machine's disks off the list of devices first ([`base/microvm.blood`](base/microvm.blood)). Inside that machine the base
is PID 1 again and starts Kata's agent, in place of the Ubuntu that Kata ships. The agent is built here with
[one correction](nix/kata-agent.patch): it could not run a command in a container that has divided its own control group,
which is what an Intentic sandbox does.

## Proof of what is running

`os attest <random bytes>` has the chip sign its registers with the asker's bytes. The register that says what was started
can be worked out from the release's kernel file, so a server that has the release knows the answer in advance and needs
no log from the machine. [`attest/machine.mts`](attest/machine.mts) does that check. It keeps the chip's key from the
first meeting, and somebody has to vouch for that one: the chip maker's certificate is not checked.

## Build and test

`build.sh <out>` needs Nix and nothing else. It leaves the root, the kernel, `release.json` and a disk image to write to a
stick. `OS_EDITION=desktop` adds the desktop's programs. The tests are whole machines in QEMU:

```sh
OS_WORK=~/os-work OS_ONLY=inputs ./build.sh out
. ~/os-work/inputs && test/make-images.sh images
test/system.py work images            # every test, or name some: stick keys update dead
```

Two of them use the desktop as a person does ([`test/person.py`](test/person.py)). `plugged` plugs a USB keyboard, mouse and
headphones into the machine that `desktop` installed, and listens to what the headphones play. `windows` restarts a machine
with a sandbox on it and uses the sandbox's browser on the screen.

The base has unit tests too (`blood test` in `base/`), which every build runs. The system tests print how long each step
took. The times in a virtual machine leave out the real firmware, which on most PCs takes longer than everything else.

## Conventions and surprises

- Only [`base/kernel/`](base/kernel) makes system calls.
- The kernel's options are those a PC needs, spelled out in [`kernel/base.config`](kernel/base.config). The build stops
  when the kernel did not take one, because an option silently dropped is a feature that is not there.
- Nothing outside the kernel may load firmware or modules from anywhere but the verified root (LoadPin).
- `apply` scripts, `/etc` edits and installed packages do not exist. What the owner sets is in `/var/lib/os` and
  `/var/lib/intentic-os`.
- An image made with `OS_HARNESS=1` has a root shell on a virtual port. Never publish one.
- What a sandbox draws and plays goes through a folder of its own under `/run/user/1000/intentic/screen`, which is kept on the
  disk ([`base/disk/data.blood`](base/disk/data.blood)). Docker starts the sandboxes before anyone's session and makes a
  missing folder itself, as root, and then the session can put no screen in it.
- The names in `base/` are global: two functions called `has` in different files do not compile.

## What is not there yet

- It has not run on a real PC or with a real security chip. Secure Boot is tested with an emulated firmware and a key made
  for the test; there is no release key, so no update is accepted by an image built without `OS_RELEASE_CERT`.
- A release is signed with RSA alone, checked by the kernel ([`base/install.blood`](base/install.blood)). The
  [cryptography rules](../../docs/architecture/cryptography.md) ask for a post-quantum signature beside it. That has to be
  settled before the first release key is made, because the images carry the certificate.
- NVIDIA's driver is not built for this kernel.
- There is no Bluetooth. The kernel has the drivers, but no program here pairs anything, so a keyboard, a mouse or
  headphones need a cable or a USB receiver of their own.
- A program in a sandbox is heard on this machine but cannot hear: the microphone reaches the owner's own browser only.
  A voice call belongs there until the screen service carries sound the other way too.
- Nothing sets the screen's brightness.
- The secret crosses the bus between processor and chip in the clear, so a chip on a cable can be listened to.
- There is no SSH server, and the machine does not answer to a name on the local network.
- The desktop's Chromium and sound programs come with H.264. Whether that may be handed out is to be settled before the
  first release.
- There is no way over from the Fedora image: a machine is installed anew.

## Key files

- [base/init/init.blood](base/init/init.blood): PID 1, and what it does in order.
- [base/init/services.blood](base/init/services.blood): the services and what each waits for.
- [base/install.blood](base/install.blood): an install that ends with a machine in use.
- [base/control/wire.blood](base/control/wire.blood): everything that can be asked of a machine.
- [image/assemble.sh](image/assemble.sh): the parts put together into a root, a kernel and a disk.
- [test/system.py](test/system.py): what is known to work, as tests.
