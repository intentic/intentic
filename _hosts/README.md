# Hosts

What runs on the machine under a sandbox: the `ic` command and Intentic OS.

| Folder | What |
| --- | --- |
| [ic](ic) | Host command that runs, updates and repairs sandboxes and runners |
| [os-image](os-image) | The Intentic OS images people install |
| [os](os) | Their successor, not published yet |

## Rules

- Everything that changes Intentic OS goes through `ic os`. The machine agent, the desktop app and the system's own services read its JSON. The shapes are in the contract's `intentic-os.ts`.
- `ic os` exit codes are part of that contract: 3 not Intentic OS, 4 no screen on the server edition, 5 Wi-Fi password needed or refused, 6 import would not fit.
- A rollback restores the old `/etc` and keeps `/var`. Anything a rollback must keep goes in `/var`.
- Only the owner grants a sandbox trust, game controllers or KVM. `ic` refuses those from an agent's command.
- A sandbox reading a keyboard is a keylogger. Never hand one any input device but game controllers.
- `pairOnLan` lets anyone on the network pair the machine first.

## Settings

System settings in the desktop app and the agent change network, sound, screens, keyboard and drives through the same `ic os` verbs, without sudo. A password goes in on stdin, never on a command line.

## Device grants

`ic os devices allow <slug> --controllers|--kvm` gives a sandbox game controllers or hardware virtualization, from its next recreate.

## Key files

- [ic/src/os.blood](ic/src/os.blood): the `ic os` commands.
- [ic/src/os/policy.blood](ic/src/os/policy.blood): the isolation policy applied to every sandbox.
- [ic/src/os/screen.blood](ic/src/os/screen.blood): which sandboxes may draw on the screen.
- [ic/src/engine/screen.blood](ic/src/engine/screen.blood): sandbox windows on a Windows PC.
- [os-image/rootfs](os-image/rootfs): units, polkit rules and defaults on an installed machine.
