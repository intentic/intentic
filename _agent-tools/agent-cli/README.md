# agent-cli

The process contract, budgeted output and in-process test runner that the agent-facing CLIs `fileq` and `webq` share, so a failure never reads as an empty answer.

## Rules

- The reader is an agent that may pipe into `head` and drop stderr. So errors go to stdout, and the exit code is 0 content, 1 none, 2 anything else.
- A failure is one line, `<tool>: error: <code>: <message>`, then `<tool>: next: <step>` when there is one.
- Never rename an error code: readers branch on it.
- Load the app lazily, so a module that fails to load is reported instead of crashing.

| Code | Means |
|---|---|
| `usage` | the command line is wrong |
| `not_found` | the file or page is not there |
| `unsupported` | this kind of input is not read |
| `too_large` | over the size limit |
| `unreadable` | there but cannot be read |
| `missing_tool` | a needed program is not installed |
| `fetch_failed` | the site did not answer with the page |
| `blocked` | the site refused |
| `timeout` | the deadline passed |
| `broken_install` | the tool will not start |
| `internal` | the tool failed on its own |

## Key files

- [src/run.ts](src/run.ts): the process contract.
- [src/output.ts](src/output.ts): the header line and the clipped body.
- [src/errors.ts](src/errors.ts): the codes and the failure line.
- [src/testing.ts](src/testing.ts): runs a tool in process for tests.
