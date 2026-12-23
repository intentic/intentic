# Architecture

intentic is six groups of parts: screens you open, agents that do the work, the sandbox they work in, what they connect to, the machines it all runs on, and the services intentic runs for you.

**[See the map](https://intentic.dev/docs/)**, and click a group to open it. The app's Documentation view shows the same map with the packages behind each part.

| To change | Edit |
| --- | --- |
| The map: groups, parts, what each is, what it talks to | [docs/architecture/repo.json](docs/architecture/repo.json) |
| How to do something | [docs/guide/](docs/guide) |
| What a package is for | that package's own `README.md` |
| What a chat shows and which buttons work | [docs/architecture/chat-state.md](docs/architecture/chat-state.md) |
| Running the build machines and signing releases | [docs/ops/](docs/ops) |

Then run `intentic-docs check --write`, which refreshes the generated `docs/architecture/index.json`.

No page here is longer than 400 words, and a check holds it to that. A reason belongs in a comment beside the code it explains.
