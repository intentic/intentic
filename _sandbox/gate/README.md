# gate

A command, `intentic-gate`, that lets any CI pipeline wait for a sandbox's release gate or run an agent turn, and exit on
the result.

```sh
git log -1 | intentic-gate --url "$INTENTIC_GATE_URL"
intentic-gate run --url "$INTENTIC_URL" --token "$INTENTIC_TOKEN" "Review this change"
```

`pass` exits 0, `fail` exits 1. `blocked` means the gate could not judge and exits 0 unless `--blocked` says otherwise.

## Rules

- Exit 2 is never a verdict: the connection failed, or a run's deadline passed while the agent keeps working.
- It usually runs cold under `npx`, so it has no schema library. Tests hold its hand-written checks to the contract.
- [gate-action](../gate-action) calls the same functions, so both report a failure the same way.

## Key files

- [src/cli.ts](src/cli.ts): the command.
- [src/gate.ts](src/gate.ts): waiting on a release gate.
- [src/run.ts](src/run.ts): running a turn and optionally landing it.
