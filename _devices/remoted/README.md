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

- It outlives the agent, which adopts it again after a restart, so people's terminals survive upgrades. A change to a control message's meaning moves `PROTOCOL` and keeps the old one in `PREVIOUS_PROTOCOLS` ([check](../../_tools/checks/remoted-protocol.mjs)).
- Switches are enforced here, from the config file the agent writes. Turning one off ends what it covered within a second.
- A WSL distro with its own agent is served by its own remoted. The screen belongs to the Windows side alone.
- Sound and cameras are captured only while something reads them, and the person at the computer is shown it.
- A build without NASM works but encodes several times slower. `build-remoted.sh` refuses to ship one; `cargo build` does not warn.

## Key files

- [src/uplink.rs](src/uplink.rs): dialling a sandbox.
- [src/http.rs](src/http.rs): every route and its token check.
- [src/daemon.rs](src/daemon.rs): the config as it stands, enforced.
- [src/control.rs](src/control.rs): being adopted by an agent.
- [crates/terminals/src/session.rs](crates/terminals/src/session.rs): one terminal.
- [src/media/mod.rs](src/media/mod.rs): the screen pipeline.

## Commands

```sh
cargo test --manifest-path _devices/remoted/Cargo.toml   # screen tests need Xvfb
cargo xwin clippy --manifest-path _devices/remoted/Cargo.toml --all-targets --target x86_64-pc-windows-msvc
bash _tools/scripts/build/build-remoted.sh linux-x64 windows-x64
```

For Windows, cross-build the tests with `cargo xwin test --no-run`, copy the binaries to a PC and run `terminal.exe --test-threads=1`.
