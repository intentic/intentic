# run-holder

Keeps a running agent while the daemon that started it is away, so the next daemon goes on with it.

An agent's CLI talks over its input, output and errors, and normally those pipes end with the daemon. Here one small program per agent has them: it writes everything into files and hands it to whoever connects to its socket. A daemon that was killed leaves the agent working, and the one after it reads what it missed.

```mermaid
flowchart LR
    daemon["Sandbox daemon"] <-->|socket| holder(["run-holder"])
    holder <-->|pipes| cli["The agent's CLI"]
    holder --> files["out.log, in.log, err.log, exit"]
```

## Rules

- Everything is in a file before it goes on: the program's output before a client gets it, and what a client says before the program does. Memory stays the same however long the agent runs.
- The program only ever gets whole lines. A line its client did not finish is forgotten.
- One client at a time, and a newer one takes the older one's place.
- The program ends with its holder, and a program nobody connects to for ten minutes is ended.
- `whole` lies beside the logs as long as they hold everything from the first byte on. Without it, nobody can take the agent over.
- The holder knows nothing about agents. What the lines mean is the daemon's: [held](../sandbox/src/agent/run/held).

## Key files

- [src/holder.blood](src/holder.blood): the loop, and what each file is for.
- [src/frames.blood](src/frames.blood): what is said over the socket.
- [src/tape.blood](src/tape.blood): a stream that goes through a file.
- [shim/posix.c](shim/posix.c): the system calls Blood's library has none for.

## Commands

```sh
blood test _sandbox/run-holder
_tools/blood/build.sh linux-x64 run_holder.main _sandbox/run-holder/dist-bin/intentic-run-holder
intentic-run-holder --dir DIR --socket PATH -- COMMAND [ARGS...]
```
