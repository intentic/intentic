# Sign in to an Intentic OS PC over SSH

Use a PC from another computer's terminal, such as one without a screen that only runs sandboxes. SSH is off until you turn it on at the PC.

## Turn it on at the PC

1. Open **System settings ▸ System ▸ SSH** and press **Set up**.
2. Paste a public key, one line from a file that ends with `.pub`. Or type a GitHub name, and look at the keys that account has.
3. Press **Allow**. The PC asks once more on a screen of its own. Type `SSH` and press Enter.

Then sign in with the line it shows:

```sh
ssh intentic@192.168.1.7
```

Your computer shows a fingerprint the first time. Compare it with **This PC's fingerprint**.

In the PC's own terminal, `ic os ssh on --github <name>` does the same. No agent can turn it on.

## Turn it on without a screen

Save this beside `EFI` on the [install stick](intentic-os.md#install-it) as `intentic-install.json`, with your own public key:

```json
{ "unattended": true, "sshKey": "ssh-ed25519 AAAA... me@laptop" }
```

**With `unattended`, the PC's disk is erased 15 seconds after it starts from the stick.** Afterwards the PC answers to your key. Your router lists its address.

Then take the stick out. Left in, it delays each start by 15 seconds.

[How the file gets onto the stick](../../_hosts/os/README.md#a-stick-that-says-where-the-pc-belongs).

## What you can do there

What your own programs on the PC can: your files, Docker, `ic`. You cannot become root or read the browser's data, your saved passwords or the recovery key. Forwarding of ports is off.

**What you start ends when you sign out.** Run longer work in a container.

## Who can sign in

- Only the keys on the list. There is no password.
- **This network** lets in computers on the network the PC is on. In a café that is the café's. **Anywhere** takes away that limit; your router still has to let it through.
- Somebody who keeps failing is ignored, longer each time.

The SSH part of **System settings** shows who is signed in. **Sign out** ends it, with everything they started. Removing a key or turning SSH off does too.

`ic os ssh log` lists who signed in and who was refused.

## When something changes

Updates and going back keep the keys and the fingerprint. Installing again removes both, and your computer then warns that the PC changed. Run `ssh-keygen -R <address>` there once.
