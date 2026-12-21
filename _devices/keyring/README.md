# keyring

`intentic-keyring`, the password vault behind Passwords on a user's own computer: a protected service of its own beside
[intentic-machine](../machine) that types a secret into a window, answers an ssh or sudo prompt, or hands a value to a
sandbox for one use, without the sandbox's agent ever holding the value.

```mermaid
flowchart LR
    sb["Sandbox daemon<br/>signs grants"] -->|"keyring* procedures<br/>over the device link"| m["intentic-machine<br/>relays, reads nothing"]
    m -->|"local pipe"| h["session helper<br/>prompts · typing · chip"]
    h -->|"the door"| k(["protected service<br/>vault · consent"])
    h -->|"checks window, types"| app["FortiClient, RDP,<br/>any native app"]
    k -->|"adb"| phone["Android app"]
    ssh["ssh · sudo · git"] --> ap["intentic-askpass"] -->|"local pipe"| h
    k -->|"sealed to the sandbox"| m
    k <-->|"sealed to each other,<br/>through a sandbox"| k2(["keyring on another<br/>of the owner's computers"])
```

## Why a process of its own

intentic-machine is the agent's hands on the computer: it runs the agent's `run_command`, reads files, types. A vault
key kept in its memory would be one bug in its scope checks away from the agent, and it updates itself on a timer at a
sandbox maintainer's word. The keyring does only what a vault does, updates only when a person says so
(`intentic-machine keyring upgrade` asks the running keyring, which asks the person; where it has nobody to ask, no
session helper let in, the administrator's yes the update needs anyway stands for it), and trusts no caller on its pipe
for who it is. The vault itself is held by a service running as a system account of its own, so no process of the user,
the agent's own commands included, can read the vault file or the memory that holds its key (see "The protected
service" below). Every caller on the pipe is a process of the same user, so the pipe is not the boundary; three things
are:

- **A grant the sandbox signed.** A release or a typing for a sandbox carries a grant (`@intentic/sandbox-contract`
  `schemas/keyring.ts`), Ed25519-signed by that sandbox's own key, which the keyring fetched over TLS from the
  sandbox's address when the entry was shared (`GET /keyring/keys`), never from whoever relayed the share, and
  hsig/1-signed too once the keyring holds that sandbox's post-quantum signing key (below, "Post-quantum grants"). A
  grant names one secret, one target and one nonce, and lives two minutes. The agent's own commands on this computer
  can reach the pipe but cannot sign one.
- **A person at this computer.** Anything that changes the vault, takes a value in, hands one to a local program
  (askpass), or answers an `each-use` share asks: a Windows Hello signature checked by the service against the key it
  pinned at setup on Windows, a polkit check the service runs itself on Linux, and the recovery key where neither can
  answer. Every prompt says what is asked for, by whom, and where it goes.
- **The window it lands in.** Typing checks the focused window's program against the entry's list and, for a password,
  that the focused field is a password field. A value is never typed into a field that would echo it back to a
  screenshot unless the entry says `anyField`.

What a caller learns with none of these is names and rules, never a value.

## Share modes

Each entry is shared with each sandbox on its own terms:

| Mode | The sandbox gets a value when… | Works with the computer off |
| --- | --- | --- |
| `each-use` | the person at this computer says yes, each time | no |
| `while-here` | the keyring is unlocked: one Hello tap or polkit yes opens it for as long as Settings says, 30 days by default, restarts included ("Staying unlocked" below) | no |
| `copy` | always: a copy, sealed to that sandbox, kept there as an ordinary secret and refreshed when the entry changes | yes |

`copy` is the explicit downgrade: the value then lives in the sandbox and its guards are the sandbox's.

An entry named `CONNECTION_…` is a connections hub item: a connection saved from a sandbox, whose value is a JSON
envelope the sandbox reads, and whose only host is a `*.connections.invalid` name that a sandbox's need finds it by
([capabilities.md](../../docs/architecture/capabilities.md#connections-hub)). To the keyring it is an ordinary `text`
entry, shared like any other; sharing it with a sandbox in `copy` mode is how that sandbox takes the connection.

## Files

In the service's own folder (`%ProgramData%\Intentic\Keyring\<SID>` on Windows, `/var/lib/intentic-keyring/<uid>` on
Linux), readable by the service's account and an administrator only:

- `vault.json`: the entries, sealed under the vault key (AES-256-GCM), and the vault key wrapped once per way of
  unlocking: by a key scrypt derives from the recovery key, and from the passphrase the person chose; on
  Windows by a key derived from a Windows Hello signature over a fixed challenge together with a secret kept under
  DPAPI ("The Windows Hello wrap" below); on Linux by the service's own key (`service-key.json`). The inbox and sync
  private keys, each with its post-quantum seed, live inside the sealed part, as does Recently deleted (below).
- `keys.json`: what the keyring needs while locked: its `seal` key pair with its post-quantum seed (for values sent to
  it to type), the public inbox and sync keys with their post-quantum halves, and each sandbox's pinned keys.
- `audit.jsonl`: one line per decision (who asked, for what, the answer), never a value.
- `standing.json`: while an unlock is kept across restarts, the vault key and the time it ends, sealed for the
  service's account ("Staying unlocked" below). Lock removes it.
- `keyring.log`.

`~/.intentic/keyring` (0700) keeps the session helper's pid file, the user's pipe, and `browsers.json`: what each
browser's Intentic extension last said about saving sign-ins (below, "The browser"). A vault left there by the per-user
keyring from before is moved into the service's folder by `service install`, and put back there by `service uninstall`.

## The pipe

A named pipe on Windows (`\\.\pipe\intentic-keyring-<user hash>`), a unix socket in `~/.intentic/keyring` elsewhere,
answered by the session helper, which carries each request through the service's door. One JSON line in, one out
(`src/protocol.ts`). A value sent in from this computer (`intentic-machine keyring add`, the
desktop app) is sealed to the vault's inbox key first, so a process squatting the pipe holds only ciphertext.

## Typing

Typing is the session helper's, the service's hands in the person's session. On Windows it inspects the foreground window (its process's executable, and through UI Automation whether the
focused element is a password field) and types with `SendInput` Unicode events, never `SendKeys`: the value goes to a
PowerShell helper on its standard input, never on a command line another process could read. It checks the
foreground window again after typing and says so if it changed. On Linux it types with `xdotool type --file -` or
`wtype -`, value on stdin; X11 cannot say whether a field is a password field, so a password there needs `anyField` or
a yes at the computer. On an Android phone attached over adb it checks the foreground app and the focused node's
`password` flag in a uiautomator dump, then types with `input text` through `adb shell` reading its commands from stdin.

## Copy

The Passwords app's Copy is the keyring's too: the session helper puts the value on the person's clipboard (`wl-copy` or
`xclip` on Linux, `Set-Clipboard` on Windows, the value on stdin), never the app, and takes it off after the seconds the
app asked for (5 to 300, 30 by default) if the clipboard still holds it, so something the person copied since stays.
The helper keeps that time itself (`src/typing/clipboard.ts`): the value crosses the door once, the clear does not wait
behind a prompt holding the helper's line, and copying the same value again restarts its time. A helper a release behind
does not know the call, so Copy says it did not answer after 20 seconds.

## askpass

`intentic-askpass` is the keyring binary under a second name (a hard link beside it). Pointed at by `SSH_ASKPASS`,
`SUDO_ASKPASS` or `GIT_ASKPASS` (`intentic-machine keyring askpass install` sets them for the user, on Linux for
programs the user manager starts at once and for the desktop from its next sign-in, `_devices/machine`), it sends the
prompt it was given to the keyring, which finds the entry whose `askpass` matcher fits (`ssh:user@host`,
`ssh-key:/path`, `sudo`, `git:https://host`, `prompt:<text>`), asks the person, and prints the value for the program
that asked. It asks every time unless the entry sets `askpassRememberMinutes`; a remembered answer is one any program
of this user could collect in that window, the agent's own commands included, and `keyring list` says so beside it.

## Password managers

An entry may name where its value is read at each use instead of holding it: 1Password (`op read op://…`, unlocked
by the 1Password app's own prompt, or a service-account token kept as another entry), Bitwarden (`bw get`, unlocked
with a master password kept as another entry) or KeePassXC (`keepassxc-cli show`, its database password kept as
another entry). Secrets reach those programs on standard input or in their environment, never on a command line.

## The browser

The Intentic browser extension reaches Passwords through Chrome's native messaging: the browser starts
`intentic-keyring native-host` as the person's user (intentic-machine registers it as `dev.intentic.keyring` for each
Chromium browser found, letting in the extension's store id alone), and it turns the extension's messages
(`schemas/keyring-native.ts` in `@intentic/sandbox-contract`) into the pipe's ops. A captured password is sealed to the
vault's inbox key in that process, before the pipe; a fill goes back only after the keyring's verified yes.

A registered host says nothing about whether a browser saves anything: that needs the extension's own switch and
every-site access, both granted only by a click in the browser. So the extension tells the host how it stands, and the
host keeps it in `~/.intentic/keyring/browsers.json` ([src/native-host/browser-status.ts](src/native-host/browser-status.ts)):
one row per browser, by its name, as `capturing`, `needs-permission` (present, without every site or its switch) or
`off` (turned off there by the person), with the extension's version and when it said so. Names, versions and times
only: no value, site or user name. `intentic-machine keyring app sources` reads the file, and the browser source is
ready only once some browser is `capturing`. Each browser starts its own host, so two may write at once: every write
replaces the file whole, and a writer that finds its row lost to another's write writes again.

The fields that carry this (`capturing`, `off`, `extension` on a hello) are new. A host before them (keyring 1.444)
parses a hello strictly and refuses a field it does not know, so a host now lists `browser-status` in `features` on
every hello's answer, refusals included, and the extension sends the fields only to a host that listed it on that
port. A hello without them is answered as before, and the row is kept before the keyring is asked anything, so it
lands even while Passwords is not running.

## Importing from Firefox

The Passwords app imports Firefox's saved passwords straight from its profile ([src/import/](src/import)). The reading
runs in `intentic-machine keyring app import-firefox`, as the person's own user, because the service's unit hides home
folders.

- **Where.** Profiles are found through each install's `profiles.ini`. On Linux that is `~/.mozilla/firefox`, the
  snap's `~/snap/firefox/common/.mozilla/firefox` and the flatpak's `~/.var/app/org.mozilla.firefox/.mozilla/firefox`,
  plus their XDG `mozilla/firefox` folders. On Windows it is `%APPDATA%\Mozilla\Firefox` and the Microsoft Store
  package's copy of it.
- **How.** `logins.json` is decrypted with the key in `key4.db`, with node:crypto and node:sqlite only. The
  `metaData` password-check and the `nssPrivate` key (`a11`) are PBES2 (PBKDF2-HMAC-SHA256, AES-256-CBC) from Firefox
  75 on, and NSS's SHA-1/3DES PBE before that. The logins themselves are 3DES, or AES-256-CBC from Firefox 144.
- **Read-only.** Firefox may hold `key4.db` open, so it is copied with its `-wal` or `-journal` into a private scratch
  folder, read there, and the copy removed. Nothing is written to the profile.
- **A primary password** is asked for in the app, sent on the verb's stdin, and kept nowhere. A wrong one is refused
  with `primary-password`, and the app asks again.
- **Into the vault.** Each value is sealed to the inbox key as soon as it is read, and the batch goes in as one
  `capture-batch` from "Firefox": one yes, `source: "import"`, `via: "Firefox"`. A login for a site and account the
  vault has already updates that entry and keeps the old value in its history.
- **What it skips.** A login with no site or app (a Firefox account's own, a proxy's), and one Firefox left corrupt.
  A profile from before Firefox 58 (`key3.db`), or one this cannot read, is answered with the CSV route instead.

## Two computers, one keyring

Two keyrings are paired once (`intentic-machine keyring sync pair`, or the editor's Pair), at a person's yes on each
computer, each prompt showing both sync-key fingerprints to compare. After that each change is sealed to the other's
sync key and left in a sandbox both are linked to, which carries ciphertext only; the other takes it in at its next
unlock. The newer revision of an entry wins.

## Post-quantum boxes

Every box that carries a value (a release, a copy, a typing, an inbox item, a capture, a sync item, a phone's fill) is
hybrid once its receiver has shown a post-quantum key (2026-12-01): `hkem/1`, X25519 and ML-KEM-1024 in one key
([cryptography.md](../../docs/architecture/cryptography.md), `@intentic/sandbox-contract` `policy/keyring-seal.ts`), so
a box someone records today stays shut to a quantum computer later. Each sealing key gains an ML-KEM seed beside its
X25519 key, which stays: the seal key's at the next start, the inbox and sync keys' at the next unlock. The keyring
publishes them in `state.keys` (`sealPq`, `inboxPq`) and its sync state (`keyPq`), and a machine agent from before
strips them, so a sandbox reached through an older agent keeps sealing classically and nothing it sends is refused on
the way.

- **A sandbox's key** comes from its own address, as at sharing: a sandbox pinned before it had one is asked again at
  the next release to it and after each unlock (at most every ten minutes while it shows none), and the post-quantum
  key is pinned only beside the signing and seal keys already pinned (`src/passwords/pins.ts`). The commit that pins it
  seals that sandbox's copies again, hybrid.
- **A paired keyring's sync key**: two keyrings that both have one exchange them at pairing, and both prompts show the
  full fingerprints over both halves; with an older keyring on either side both show the classical ones. A pair made
  before is completed by the sandbox at its next exchange, by the same `sync-pair`, which an unlocked keyring takes
  without asking, since the X25519 key the person compared stays.
- **A phone's seal key** arrives at pairing, from a phone that saw this keyring's `inboxPq`, and the pairing prompt
  then shows the phone's full fingerprint over all its keys. A phone paired before sends it in its next fill request,
  signed by the presence key pinned at pairing, which vouches for it.
- **No downgrade.** A pinned post-quantum key is always sealed to; one that changed is a change of keys (a phone must
  pair again); one missing from a later report changes nothing. A sandbox or paired keyring that has sent a hybrid box
  here is refused a classical one from then on, judged as it arrives; one already waiting from before still opens.
- **What stays classical**: a value relayed to another computer's keyring (the grant names only the X25519 key it goes
  to), and anything from a phone, sandbox or machine agent older than this.

## Post-quantum grants

A sandbox signs a grant twice from 2026-12-01: Ed25519 in `sig`, as always, and `hsig/1` (Ed25519 and ML-DSA-87) in
`sigPq`, over the same payload under the domain `keyring-grant`. Its signing key gains an ML-DSA-87 half, published at
`GET /keyring/keys` as `signPq`, whose first 32 bytes are `sign` itself. The keyring lists `grantSigs: ["hsig/1"]` in its
state. A grant is strict, so the sandbox sends `sigPq` only where that list arrived. A keyring from before never sends
the list, and a machine agent from before strips it, so neither is sent a field it would refuse.

- **The key is pinned like the seal key's post-quantum half**, from the sandbox's own address at sharing, at the next
  release, and after an unlock (`src/passwords/pins.ts`). It is taken only when its Ed25519 half is the signing key
  already pinned. The sharing prompt's fingerprint covers both halves once the sandbox shows one.
- **No downgrade.** Once it is pinned, a grant without a `sigPq` that verifies under it is refused as `bad-grant`
  (`policy.ts` `acceptGrant`, the rule itself in `policy/keyring-seal.ts`). A later report without the key changes
  nothing, and neither does sharing again. A pin with no post-quantum key reads grants as before, `sigPq` or not, so
  an old pairing keeps working until the sandbox shows its key.

## The protected service

There is one mode (2026-10-19; before it the vault was held by `intentic-keyring serve`, a process of the user, and
the service below was an optional "hardened mode" on Windows). `intentic-machine keyring setup` asks for an
administrator's yes once (UAC on Windows, `pkexec` on Linux) to run `intentic-keyring service install`, then starts the
session helper and sets the vault up. Setup refuses on macOS ("Passwords needs the Intentic desktop app's protected
service, which is not on macOS yet."), and on a Linux without systemd, polkit or setfacl, saying which.

Two processes share the work (`src/service/`):

- **The service** holds the vault and its key and decides every request (`service run --user <id>`). It cannot reach
  the person's desktop, so it never shows a prompt or types itself.
- **The session helper**, `intentic-keyring session`, starts at sign-in from the login entry intentic-machine registers.
  It answers the user's usual pipe by carrying each request through the service's door (`src/service/door.ts`), so
  intentic-machine and intentic-askpass work as they did, and it is the service's hands: it shows the prompts and the
  type-once box and does the typing. It proves a person is at the session once per sign-in before the service sends it
  anything, but not at sign-in (2026-12-21): a box at every start of the computer, before anything needed one, was
  most of what people saw of Passwords. It asks nobody until a request through it needs a person and is answered
  "nobody is signed in to ask"; it puts its proof up then, and that request waits for the proof and goes again
  (`carryRequest` in `src/service/helper.ts`), so the person proves once and then sees what they asked for. A
  sandbox's release, typing or pairing is not sent twice, since its grant is spent by the first try: it is told where
  to look, and its agent asks again. After an update or a restart of the service the helper asks nobody either. Before
  setup there is no vault and nothing to prove with, so it is let in to enrol Windows Hello, and only while no vault
  exists. A recovery key that does not open the vault is asked for again at once, the box saying so, up to three times.
  A proof the person turns down, or leaves unanswered, is not asked again on a timer: the helper waits for the next
  request that needs a person (`src/service/proof-gate.ts`). While it waits it still watches the door file, and
  when a new service is behind it (Passwords started over, or updated) it looks at the challenge without asking anyone:
  a service with no vault lets it in, so setup finds it there to enrol Windows Hello. A proof the service could ask
  nobody about (polkit had no agent in that session yet) is not a no: the service says `unasked`, and the helper tries
  again every few seconds, six times, before it waits like a no. It waits for the service's verdict as long as polkit
  waits on the person (150 s), since one that gave up at 30 s dialled again and put a second dialog up behind the first.
- **The door** is a loopback port on Windows (a pipe the service created would refuse the user's writes) and a unix
  socket on Linux, beside a random token in a door file only that user can read. The token keeps other users out; it
  does not keep out the user's own programs, which is why every value still needs a sandbox's grant or a person's yes.

### Windows

- The vault, its keys and its audit live in `%ProgramData%\Intentic\Keyring\<user SID>`, whose access list names only
  `LOCAL SERVICE`, SYSTEM and an elevated administrator.
- The service is the keyring run by a startup task (`\Intentic\Keyring-<SID>`) as `LOCAL SERVICE` from its own copy in
  `%ProgramData%\Intentic\Keyring\bin`, which only an administrator can replace. A task and not a Windows service
  because a compiled script cannot answer the service manager's start handshake (`src/service/windows/task-windows.ts`).
  The task runs it at normal priority, and the service and the helper each raise themselves to normal when a task
  registered before 2026-11-18 started them below it (`src/service/priority.ts`): a person waits on every answer, and a
  computer busy with containers starved a below-normal keyring past its callers' deadlines.
- A state read takes the helper's last word on whether Hello could sign here, and asks again behind whatever holds the
  helper's one line: a prompt the person has not answered can hold it for two minutes, and the read must not wait on it
  (`src/service/remote.ts`).
- The helper proves itself with a Windows Hello signature over the service's challenge, and every yes it relays is a
  Hello signature over a fresh challenge, checked by the service against the Hello key pinned at setup
  (`src/service/hello-verify.ts`), so a helper the agent started cannot say yes for the person. Unlocking is a Hello
  tap; the recovery key opens the vault when Hello is reset. A vault set up before Hello could be enrolled (no session
  helper yet, Hello skipped) gets it later with `add-hello`: asked once by the way the vault opens now, then enrolled
  and pinned, since nothing was pinned before (`src/passwords/unlocking.ts`).
- The marker `%ProgramData%\Intentic\Keyring\<SID>.hardened` says the service is installed for that user. The name is
  from hardened mode, kept so a PC set up before still reads as set up.

### The Windows Hello wrap

Each wrap in `vault.json` names how its key is made (`src/vault.ts`):

| `method` | Its key | Written |
| --- | --- | --- |
| `passphrase` | scrypt (N=2^17, r=8, p=1) over the recovery key, or the person's passphrase (`role: "master"`); the Linux service's own secret at N=2^10 | always |
| `hello2` | HKDF-SHA256 over the Hello signature and a 32-byte secret kept under DPAPI, salted with the challenge (`intentic-keyring/hello/v2`); its associated data binds the credential's name and the SHA-256 of its pinned public key | on Windows, since 2026-12-01 |
| `hello` | HKDF-SHA256 over the Hello signature alone (`intentic-keyring/hello/v1`) | never again: read, and replaced by a `hello2` wrap at its next Hello unlock |

KeyCredentialManager signs with an RSA-2048 key in the TPM, and PKCS#1 v1.5 signatures are deterministic, so the same
challenge always gives the same signature, and only a Hello gesture produces one. That made a `hello` wrap open for
anyone holding `vault.json` and the signature: a quantum computer could recover the private key from the public key
the wrap pins, and a signature that once passed through the session helper stayed good forever. A `hello2` wrap also
needs the DPAPI secret, protected for `LOCAL SERVICE` in its CurrentUser scope (`src/dpapi.ts`, which says why not
LocalMachine), so a copy of `vault.json` opens nowhere but inside the service's account on this computer. DPAPI is
symmetric throughout, so no quantum computer opens it either. The secret goes to and from PowerShell's
`ProtectedData` on standard input and output, never on a command line.

- Every Hello signature is checked against the pinned key before it opens anything, the unlock's own included (before
  2026-12-01 only the yeses over a fresh challenge were checked). One that is not the pinned key's is refused and the
  passphrase asked instead, and `keyring.log` says so.
- The rewrap at unlock keeps the wrap's credential, challenge and pinned key, so the signature that just unlocked serves
  again and no second gesture is asked.
- Where DPAPI fails, a `hello2` wrap is made from the signature alone, with the pin check and the binding kept, and
  `keyring.log` says so; the next unlock at which DPAPI answers wraps it again. A wrap whose secret does not come back
  (the vault copied to another PC, the service account's DPAPI key lost) is skipped for the passphrase, and that unlock
  wraps Hello again under a fresh secret.
- Still possible: a program standing in for the session helper that captured the signature can replay it to the
  running service, since the challenge is fixed. What it can no longer do is open `vault.json` anywhere else.
- A keyring older than 2026-12-01 refuses a vault holding a `hello2` wrap, as it refuses any newer file.

### Linux

- `service install`, run as root by pkexec for the user pkexec names (`PKEXEC_UID`), makes the `intentic-keyring` system
  user, copies the program to `/usr/lib/intentic-keyring/intentic-keyring` (root's), writes the templated unit
  `/etc/systemd/system/intentic-keyring@.service` and the polkit action
  `/usr/share/polkit-1/actions/dev.intentic.keyring.policy`, moves a per-user vault from before, writes the marker
  `/var/lib/intentic-keyring/<uid>.installed`, and enables `intentic-keyring@<uid>.service` (`src/service/linux/install-linux.ts`,
  `unit-linux.ts`).
- systemd runs the instance as `intentic-keyring` with the vault in `/var/lib/intentic-keyring/<uid>` (StateDirectory,
  0700) and the door in `/run/intentic-keyring/<uid>` (RuntimeDirectory, 0700), which the service opens to that one uid
  with setfacl: the folder may be entered, the socket written, the token read (`src/service/linux/service-run-linux.ts`).
- Node cannot read a unix socket's peer credentials, so the helper names its pid; the service checks that the pid is a
  live process of that uid (`/proc`) and runs `pkcheck --action-id dev.intentic.keyring.consent --process
  <pid>,<start time>,<uid> --allow-user-interaction` itself. polkit's agent in that session asks for the person's own
  password (`auth_self`, never kept), and the answer comes back to the service, not through the helper
  (`src/service/linux/polkit-linux.ts`). The action's `org.freedesktop.policykit.owner` annotation is what lets the service's
  user ask about another user's process. Every later yes is the same check, its dialog naming what is asked. GNOME's
  dialog reads "Passwords asks: Copy example.com's password? It goes on the clipboard for 30 seconds.": the policy's
  message with the request's title, ended once (`polkitTitle`), and its message filled in. An entry is named as the
  Passwords app lists it, by its title or else the first place it works on (`entryTitle` in `@intentic/sandbox-contract`
  `policy/keyring-origins.ts`). Before 2026-12-04 it was named by its reference name ("Copy TEST_EXAMPLE's password?"),
  which read as raw text beside the list's example.com.
- A daily unlock is that yes: the vault key is wrapped once more under a random key in `service-key.json`, which only the
  service's user reads (`src/service/service-key.ts`). A vault moved in from before has no such wrap yet: its first
  unlock asks its recovery key (or old passphrase) once and adds it. Where polkit cannot ask (no agent in the session,
  pkcheck missing, a polkit too old for the owner annotation), the recovery key is asked through the helper instead.
- The helper starts from the login entry intentic-machine registers (a systemd user unit or an XDG autostart entry) and
  shows its dialogs with zenity or kdialog.
- With linger the user manager starts the helper at boot, before anyone has signed in, and a proof sent then was
  refused for want of anyone to ask and read as the person's no: the first need after a reboot asked twice, once for
  the proof and once for itself (2026-12-04, Ubuntu 24.04 GNOME 46). The helper now asks nothing until the person's
  desktop is there (`src/service/linux/desktop-linux.ts`): an active, local session of this user (logind's `Display`,
  the only kind polkit asks in) whose desktop has reached `graphical-session.target`, which GNOME and Plasma reach once
  their shell, and the polkit agent with it, is up, or which has been active 20 s on a desktop that never reaches it
  (startx from a console, a window manager of its own). Its proof then comes up as the desktop does, once, and the
  first need asks only for itself. Meanwhile a need is answered with the service's own "nobody is signed in to ask".
  Where loginctl cannot say, it asks as it always did. It reads all this again when logind rewrites one of its state
  files under `/run/systemd/` (what `sd_login_monitor` watches too), never on a timer while nobody is signed in; only
  while a desktop is starting is `graphical-session.target` asked about, once a second for at most those 20 s.
- The helper finds the service's door as the service publishes it: it cannot list the door's folder (its ACL lets the
  user through, not read it), so it watches the folder above, where the service's last publishing step, that folder's
  ACL, shows (`src/service/path-watch.ts`).

### Undone

`intentic-keyring service uninstall`, run as an administrator by `intentic-machine keyring uninstall` and by the agent's
`uninstall --purge`: the task or unit is removed and the vault, its keys and its audit go back to `~/.intentic/keyring`.
Then what the service left goes too (`src/service/windows/leftovers-windows.ts`, `install-linux.ts`): the user's emptied
folder and, once no other user's marker is left, the service's program, its folders, the Task Scheduler `\Intentic\`
folder (Windows), and the unit, the polkit action and the system user (Linux). Its JSON answer names them in `swept`,
and whatever could not go, with why, in `left`.

## Staying unlocked

Intentic puts convenience first (2026-12-21). Before, the vault key lived only in the service's memory, so every
restart of the computer locked Passwords and the person was asked at every sign-in, and every Show, Copy or Fill asked
again. Two settings (`keepUnlockedDays`, `askAgainMinutes` in `KeyringSettings`, `src/protocol.ts`) change that:

- **Kept across restarts** (`keepUnlockedDays`, 30 by default; 3650 reads as "until I lock it"). An unlock lasts that
  long, and the vault key is kept in `standing.json`, sealed for the service's account (`src/service/standing.ts`): DPAPI for
  LOCAL SERVICE on Windows (`dpapi.ts`, its own entropy), AES-256-GCM under a key derived from the service's own secret
  on Linux (`service-key.ts`). After a restart the service opens the vault with it at its first request, asking nobody,
  until the time sealed with it. Lock removes it, so the next unlock asks; so does choosing to lock after minutes
  (`keepUnlockedDays` 0, the old way, `autoLockMinutes`). Keeping it longer asks the person, like turning remembering
  on; keeping it shorter does not, and ends the running unlock no later than it now would.
- **Asked again** (`askAgainMinutes`, 10 by default, 0 asks every time). After the person's yes to show, copy or fill
  one password, that same password goes again unasked for that long while unlocked (`OpenRequest.again`, `core.ts`).
  Only that password: another one asks for itself, an earlier value always asks, and Lock forgets every such yes.
- **What it gives up.** While an unlock is kept, an administrator of this computer, or someone holding its disk without
  BitLocker, can open the vault without the person, as they can open a browser's saved passwords; an administrator
  could already replace the service's program and wait for the next unlock. In an asked-again window, a program of the
  person's user can have that one password shown without a prompt, as the person just had it shown. A sandbox's grant
  is never answered by either: `each-use` asks every time.

## The recovery key

Setup makes the recovery key, not the person: six groups of five Crockford base32 characters
(`XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX`, 150 bits, `src/service/recovery.ts`), shown once by `keyring setup` and never
stored. The Passwords app's "Save as file" has the desktop app write it into Downloads, created readable by the person
alone (0600 on Linux): a webview download takes the umask, which left it 0664 on Ubuntu. The vault wraps the vault key under it exactly as it wrapped a passphrase (scrypt), and the setup op still names
the field `passphrase`. Asked for in the passphrase box ("Type your recovery key"), it is read without regard to case,
spaces or dashes, with I, L and O read as 1, 1 and 0; anything else is tried as typed, so a passphrase from before
still opens a vault it made.

### The passphrase

The recovery key is the backup; typing it at every yes is not. Where Windows Hello or polkit cannot answer, the box asks
for the passphrase the person chose. It is chosen at setup (the `setup` op's `master` field, which `keyring setup` reads
from stdin with `--stdin` or a terminal, and the desktop app always sends), and set or changed later with
`set-master-password` (sealed to the inbox key on its way in). Both take at least 10 characters. The protocol and the
vault still call it the master password (`role: "master"`), its name until 2026-11-11. It is one more scrypt wrap, kept
first so it is the first one tried, and the recovery key's wrap is never taken away: it stays the backup for a forgotten
passphrase. A passphrase that reads as a recovery key is refused, since the box would read it as one. With a passphrase
set, the box asks for it and says the recovery key works too. The session helper's box and the service can be a release
apart and the door's call has no field for what is asked, so the service says it with the hint its message ends with
(`passphraseNoticeOf` in `src/service/remote.ts`, which also knows the hints from before the rename); a helper that does
not know the hint shows its recovery-key box, which opens the vault with a passphrase all the same. The helper drops
the hint from what the box shows and says it in a few words instead: the field's label and one line under it
(`PASSPHRASE_FIELD` in `src/consent/consent.ts`), or one closing sentence where the dialog has no label (zenity, kdialog). `remove-master-password`
takes it away again; the Passwords app does not offer that.

## Recently deleted

Removing an entry narrows where it may go, so it asks nobody while unlocked, as a narrowing edit does; what makes that
safe is that it can be taken back (`src/passwords/removed.ts`). The entry leaves the list and every sandbox at once (a
tombstone, which a paired keyring is told of and keeps in its own Recently deleted), and the entry as it was, value,
history and shares included, waits in the sealed part for 30 days. `recently-deleted` lists it from the open part,
names and rules only; `undo-remove` puts it back unasked while unlocked; `purge` forgets one, or all, for good, and is
the one step that asks.

### Starting over

A lost recovery key leaves a vault nobody can open. `intentic-machine keyring reset` (the Passwords app's "Lost your
recovery key?", offered while locked) asks an administrator's yes and runs `src/service/reset.ts`'s script: the service
stopped, every file in its vault folder moved into a `set-aside-<time>` folder inside it, the service started with no
vault. Nothing is deleted, so the old key still opens the set-aside vault if it turns up; setup then makes a new vault
and a new key. The script is the agent's to run, not a verb of the keyring binary, so a keyring too old to have one can
still be started over.

## The type-once box

When nothing in the vault answers a prompt (ssh asking for a password nobody saved, a program's password field, an
agent's need with no match), the service has the helper show its own box asking for the value once, with a "Remember
it" choice (consent.ts `ValuePrompt`). The answer goes to the service alone. On Linux it is zenity's `--forms` (a hidden
field and a Yes/No choice), or two kdialog dialogs; the Windows box is `consent-windows.ts`'s.

## The boxes on Windows

The passphrase box, the type-once box and the choice dialog are WinForms, but none of Windows' stock controls show:
`src/consent/windows-look.ts` and `windows-boxes.ts` draw them by hand in the Intentic app's look. The colours are the
editor's tokens (`_editor/ui` semantic colours and the Sanctum skin) worked out to sRGB, in the look the app wears for
Windows' app mode: Sanctum's stone and gold in dark, the warm paper and orange in light. Each box is a rounded sheet
with no title bar (Windows 11 rounds it; Windows 10 gets a square edge), the Intentic mark and a × at its head, and is
dragged from anywhere that is not a control. Fields are wells with the accent's rim and halo while focused, the answer
is the app's accent button beside a quiet Cancel, and the font is Segoe UI Variable where Windows has it. These colours
do not follow the app's stylesheet by themselves: a change to its palette is made here too. Only the boxes' scripts
compile this code; the Windows Hello script draws nothing and skips it.

## The app chip

While the person lets Passwords remember what they type in programs (the vault's `remember.apps`, asked when the
helper starts or a service is new behind the door, and taken from every `state` and `set-settings` answer passing
through the helper's pipe), the session helper watches which field has the keyboard's focus (`src/watch/`). A watcher
that stops by itself is started again after a minute, longer each time it stops again soon. On Windows a
long-running PowerShell holds a UI Automation focus-changed handler, reporting whether the focused element is a password
field, its program's executable and where it is; a small topmost window that never takes focus then shows under the
field, "Fill with Intentic", when `candidates` has an entry for that program, and goes when focus moves or after eight
seconds. With nothing saved for the program no chip shows: the person already chose to have passwords remembered, so
asking again at every sign-in only nags; a new one is added from the Passwords app. A click sends `fill-window`. On Linux the watcher is AT-SPI through python3-gi,
and the chip is a desktop notification with one action, since a Wayland compositor does not let a program place a
window; without python3's AT-SPI bindings the chip stays off. The Linux watcher ends with the helper that started it,
when its standard input closes. systemd stops only the helper's own process, and before 2026-12-04 each restart of the
helper left one more watcher running. Nothing reads a field's value or hooks the keyboard.

## Limits

- A value being typed passes through the session helper, a process of the user, for that moment, and so does what the
  person types into the type-once box. A value Copy puts on the clipboard stays in the helper until its clear. An
  imported value passes through intentic-machine, read from the app's file or Firefox's profile, until it is sealed.
  Every other value, the vault key and the vault itself stay with the service.
- The helper is proven by a person's yes, the first time something needs one after sign-in, not by what program it is: a program of the user that gets the
  person to approve it is a helper too. The service checks every later yes itself (a Hello signature, a polkit check),
  so such a helper can show prompts and receive what it is asked to type, but cannot say yes for the person.
- Since the helper proves itself only when something first needs a person (2026-12-21), a sandbox's `while-here`
  typing on this computer after a restart waits for that first proof: the box goes up, and the agent's typing goes once
  the person has answered and it asks again. A `while-here` release into the sandbox needs no helper and goes unasked.
- Before setup, a helper is let in without proof, because there is no vault yet; a program of the user that set the
  vault up first would hold its recovery key. `keyring setup` sets it up right after installing the service.
- Windows Hello's own prompt for unlocking says only "Making sure it's you", without naming the request, and one
  raised by a process with no window can open behind other windows.
- On X11 every program of the same user can read keystrokes, those typed into the type-once box and those the helper
  types included; Wayland does not allow that.
- Typing cannot be taken back: if focus moves between the check and the last character, the keyring stops and says
  where the rest went.
- Password managers read at each use (`op`, `bw`, `keepassxc-cli`) run inside the service: on Linux its unit hides home
  folders (ProtectHome), so a manager that keeps its session there cannot be read from.

Not exercised by this package's tests: UAC, Task Scheduler, Windows Hello and DPAPI (the Hello wrap is tested with a
fake of each); systemd, pkexec, polkit's dialog, its
`$(title)`/`$(message)` substitution and the owner annotation; setfacl; UI Automation's focus events and the chip
window; AT-SPI and notify-send's action. What is tested is what is pure (paths, the unit and policy text, argv, the
door's messages, pkcheck's answers, the chip's decisions) and the door, helper and type-once box over real sockets with
fake hands. The Firefox import is tested against `key4.db` and `logins.json` files the test writes the way NSS does, not
a real Firefox's.
