# remoted

`intentic-remoted`, the daemon on your computer that gives people its screen and terminals in the editor, and lends the sandbox its sound and cameras.

The [machine agent](../machine) starts it only while a remote, hearing or camera switch is on. It dials each linked sandbox, and each sandbox gets its own token, switches and terminals.

```mermaid
flowchart LR
    agent["intentic-machine"] -->|starts, writes config| remoted(["remoted"])
    remoted -->|outbound uplink| netd["Sandbox netd"]
    netd -->|a stream per viewer| remoted
```

## Rules

- It outlives the agent, which adopts it again after a restart, so people's terminals survive upgrades. A change to a control message's meaning moves `PROTOCOL` and keeps the old one in `ACCEPTS` ([check](../../_tools/checks/remoted-protocol.mjs)).
- Switches are enforced here, from the config file the agent writes. Turning one off ends what it covered within a second, also what was being started just then.
- A WSL distro with its own agent is served by its own remoted. The screen belongs to the Windows side alone.
- Sound and cameras are captured only while something reads them, and the person at the computer is shown it.
- It may not link GPL code, so its software encoder is [cast-openh264](../../_sandbox/castd/crates/cast-openh264), never x264.

## Key files

- [src/uplink.blood](src/uplink.blood): dialling a sandbox.
- [src/http.blood](src/http.blood): every route and its token check.
- [src/daemon.blood](src/daemon.blood): the config as it stands, enforced.
- [src/control.blood](src/control.blood): being adopted by an agent.
- [src/media/media.blood](src/media/media.blood): the screen pipeline.
- [crates/terminals](crates/terminals): the shells.

## Commands

```sh
blood test _devices/remoted                     # screen tests need Xvfb
bash _tools/scripts/build/build-remoted.sh linux-x64 windows-x64
```

Nothing here can test Windows itself: build for `windows-x64`, take the program to a PC and try it there. [remoted.test.ts](../machine/src/device/remote/remoted.test.ts) runs a build through the agent.
