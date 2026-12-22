# Architecture

The index into [`docs/architecture/`](docs/architecture), where each page explains one subject of how intentic is put together.

```mermaid
flowchart LR
    editor["Editor<br/>browser · desktop · phone"] -->|"sign-in"| platform["Platform<br/>api · ingress"]
    editor -->|"sandbox contract"| daemon(["Sandbox daemon"])
    daemon --> agents["Agents<br/>one worktree each"]
    extensions["Extensions"] --- daemon
    devices["Your devices"] -->|"dial in"| daemon
    agents --> agenttools["Agent tools<br/>lsp · fileq · webq"]
    site["Website · demo"] -.-> editor
```

- [repo.md](docs/architecture/repo.md): the whole repository in pictures, from the parts listed in [repo.json](docs/architecture/repo.json).
- [repo.html](docs/architecture/repo.html): the same map to click through in the Documentation view, from the promise down to each package and, inside the editor and the sandbox, how their areas use each other. It is drawn from `repo.json` and the generated `index.json`, so only its layout and wording are written by hand.
- [topology.md](docs/architecture/topology.md): the processes and machines, which way each connection opens, and who can reach what.
- [platform.md](docs/architecture/platform.md): the hosted account service, its registry and the hosted machines it runs.
- [app-plane.md](docs/architecture/app-plane.md): what counts as the product, and how one editor release drives daemons of any age.
- [browser.md](docs/architecture/browser.md): Intentic Browser, the person's own browser on their own computer: why there is one app with two entries, which engine draws a page, and how agents are let in.
- [extensions.md](docs/architecture/extensions.md): how extensions are packaged, loaded and kept to what they declare.
- [core-and-extensions.md](docs/architecture/core-and-extensions.md): what belongs in the core and what in a feature's extension, the API gaps that pull policy into the core, and the cases that set the line.
- [capabilities.md](docs/architecture/capabilities.md): connectors, accounts and machines, the catalog they come from, and where their credentials live.
- [access.md](docs/architecture/access.md): who a turn acts for (people and services), the access profiles that bound them, and the roles held to them.
- [accounts.md](docs/architecture/accounts.md): what one signed-in account reaches across every sandbox it is in, who knows each edge, and how the editor joins them into the access map.
- [cryptography.md](docs/architecture/cryptography.md): the one suite of algorithms for each use, every public-key use hybrid post-quantum, and the rules every format follows to change them.
- [automations.md](docs/architecture/automations.md): everything the sandbox starts by itself (saved automations, a conversation's watches and loops, chains of steps) described by when it acts, what runs and how long it lasts, and what "workflow" and "fan-out" each mean.
- [needs.md](docs/architecture/needs.md): how an agent asks a person for a connection, a secret, access or a tool, and how the answer finds the conversation again.
- [phone-rules.md](docs/architecture/phone-rules.md): how a phone is held to rules offline, what it reports, what an agent may change about them, and how a managed phone is released.
- [alerts.md](docs/architecture/alerts.md): how a job interrupts a person about something only worth doing in the next few minutes, and what happens when they do not come.
- [guardrails.md](docs/architecture/guardrails.md): what the sandbox does wherever it would stop for a person: the Comfort and Secure posture, an answer per use case and per item, and the order a gate resolves them in.
- [convergence.md](docs/architecture/convergence.md): how containers, sync sessions, records, tunnels and hosted apps left behind return to the current shape by themselves, and the six rules every component follows for it.
- [os.md](docs/architecture/os.md): Intentic OS, the bootc image a machine boots straight into, and who may update, reboot or roll it back.

Package-level detail lives in each package's own README. [docs/README.md](docs/README.md) says which document belongs where.
