# keyring

`intentic-keyring`, the password vault on your own computer: it types or releases a secret without the agent seeing it.

A protected service under its own system account holds the vault and decides each request. A session helper in your
session shows the prompts and does the typing. [intentic-machine](../machine) only relays. It also answers ssh, sudo and
git prompts, and serves the [browser extension](../webext). `intentic-machine keyring setup` installs it (Windows and
Linux).

## Rules

- The local pipe is not a boundary: every program of the same user can reach it. Without a sandbox's signed grant or a
  person's yes, a caller learns names and rules, never a value.
- On Intentic OS the system runs it and says who asks ([src/service/os](src/service/os)). There a click in the app is the
  yes, and any other program gets less than here ([callers.ts](src/passwords/callers.ts)). Never let a new request through
  for "any program" if its answer holds a value.
- Never move a decision into the session helper or intentic-machine. They run as the user, so the agent can imitate them.
- A value never goes on a command line. Pass it on standard input.
- Older parts are strict about unknown fields. Send a new field only to a peer that lists the feature.
- Once a sandbox or paired keyring has shown a post-quantum key, never accept the older form from it.
- While an unlock is kept across restarts, an administrator of this computer can open the vault without you.
- The colours of the Windows prompt boxes are copied from the app. Change them by hand with the app's.
- The package's tests do not exercise UAC, Windows Hello, DPAPI, systemd, polkit or the field watcher.

## Key files

- [src/protocol.ts](src/protocol.ts): every request and setting.
- [src/service/](src/service): the service, the helper and the door between them.
- [src/passwords/](src/passwords): entries, sharing, unlocking and Recently deleted.
- [src/vault.ts](src/vault.ts): the vault file and the ways to unlock it.
- [src/consent/](src/consent): the prompts.
- [src/typing/](src/typing): typing into windows and the clipboard.
