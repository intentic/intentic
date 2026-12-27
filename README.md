<div align="center">

<a href="https://intentic.dev"><img src="docs/marketing/intentic-lotus.svg" alt="intentic lotus" width="76" height="76"></a>

<h1>intentic</h1>

<p><b>Shared AI agents.</b><br>
Your team can automate routine work, organize files and build apps with your Claude, Codex, Gemini or Grok plan.</p>

<p>Open source, on your computer or in the cloud. Agents keep working when you close the browser.</p>

<p><i>More work. Less AI waste. Same subscriptions.</i></p>

<p>
  <a href="https://github.com/intentic/intentic/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/intentic/intentic?sort=semver&amp;label=release&amp;labelColor=24211e&amp;color=e07b27"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-e07b27?labelColor=24211e"></a>
  <a href="#get-started"><img alt="Runs on Linux, macOS and Windows" src="https://img.shields.io/badge/runs%20on-Linux%20%C2%B7%20macOS%20%C2%B7%20Windows-e07b27?labelColor=24211e"></a>
  <a href="https://discord.gg/3veuzYp32T"><img alt="Join the Discord" src="https://img.shields.io/badge/chat-Discord-e07b27?logo=discord&amp;logoColor=white&amp;labelColor=24211e"></a>
</p>

<h3><a href="https://intentic.dev/demo/">Try the live demo</a> · <a href="https://intentic.dev/download">Download</a> · <a href="https://app.intentic.dev">Create a workspace</a></h3>

<a href="https://intentic.dev/demo/">
  <img src="docs/marketing/readme/hero.webp" alt="The intentic workspace: a board of AI agents in Attention, Active and Finished lanes, a plan for Stripe checkout waiting for approval in the docked chat, and the same board on a phone." width="100%">
</a>

<sub><a href="https://intentic.dev/docs">Docs</a> · <a href="https://intentic.dev/features/run/">Features</a> · <a href="https://intentic.dev/compare/">Compare</a> · <a href="https://intentic.dev/changelog/">Changelog</a> · <a href="https://discord.gg/3veuzYp32T">Discord</a></sub>

</div>

## How it works

You hand out tasks, agents plan and work in parallel, and you review the result.

<img src="docs/marketing/readme/flow.webp" alt="A task in five steps: describe, approve the plan, run in parallel, walk away, review and land." width="100%">

## Get started

1. **[Sign in](https://app.intentic.dev)** with Google or a code sent to your email. No card, no password.
2. **Paste one command** on the computer that will run your sandbox. The app shows it with your code filled in.

   ```sh
   curl -fsSL https://intentic.dev/connect | sh -s -- <SETUP_CODE>
   ```

   On Windows, use PowerShell or the [desktop app](https://intentic.dev/download). No ports need opening.
3. **Connect an AI account** and give an agent its first task.

The **[live demo](https://intentic.dev/demo/)** needs no install. The [quickstart](https://intentic.dev/docs/quickstart/) covers Docker Compose and scripted installs.

## Features

### Run agents in parallel

One board, sorted by who needs you. Each agent has its own git worktree.

<img src="docs/marketing/readme/board.webp" alt="The agent board, with agents needing you, at work and finished." width="100%">

### Approve the plan first

Agents write a plan and wait for you.

<img src="docs/marketing/readme/plan.webp" alt="A plan in the chat with Approve and Keep planning." width="100%">

### Read every diff before it lands

<img src="docs/marketing/readme/review.webp" alt="A finished run's diff with a Land now button." width="100%">

### Close the browser. The agents keep going.

<img src="docs/marketing/readme/phones.webp" alt="The same sandbox on three phones." width="100%">

### Bring your AI plans

Claude, ChatGPT, Cursor, Google, Grok, Kimi, Z.ai, Meta, any ACP agent or a local model. No markup on tokens.

<img src="docs/marketing/readme/providers.webp" alt="The AI plans and agents you can connect." width="100%">

<img src="docs/marketing/readme/usage.webp" alt="What thirty days of agents would have cost at API rates, by provider and by day." width="100%">

### Connect your stack

GitHub, PostgreSQL, Sentry, Stripe, Discord, SSH, VPNs and MCP servers. Credentials stay in your sandbox.

<img src="docs/marketing/readme/capabilities.webp" alt="The catalog of connections." width="100%">

### Start agents on events

On a schedule, a push, a failed pipeline, an email or a message.

<img src="docs/marketing/readme/automations.webp" alt="Automations, each with its last run and switch." width="100%">

## Where it runs

<img src="docs/marketing/readme/architecture.webp" alt="A browser, desktop app or phone reaches the sandbox on your machine; intentic.dev keeps only your sign-in and its address." width="100%">

The sandbox is a Docker container on your computer or server, or a hosted one of ours. The platform never stores your files, prompts or credentials. Through its intentic address, traffic passes our relay, which decrypts it to route it and keeps none; the local address skips it.

## How it compares

| If you use | intentic is |
| --- | --- |
| Claude Code, Codex, OpenCode, Gemini CLI | where you run them |
| Cursor, Copilot, Zed | a companion to your editor |
| Conductor, Superset, Nimbalyst | the MIT one that runs on any Docker host |
| Devin, Jules, Codex cloud | the self-hosted choice |
| OpenClaw, Hermes Agent | focused on code and review |

See the [comparison pages](https://intentic.dev/compare/).

## Cost and safety

The software is free. You pay your AI provider; an optional [hosted sandbox](https://intentic.dev/pricing/) is the one paid thing. Agents can make mistakes, so they plan first, work on their own branch and wait for you before landing.

## Community and contributing

Questions go to [Discord](https://discord.gg/3veuzYp32T), bugs to [Issues](https://github.com/intentic/intentic/issues).

[ARCHITECTURE.md](ARCHITECTURE.md) shows how the parts connect. Coding agents start at [AGENTS.md](AGENTS.md).

| Folder | What lives there |
| --- | --- |
| [_editor](_editor) | The web, desktop and mobile apps |
| [_sandbox](_sandbox) | The program that runs a sandbox |
| [_platform](_platform) | Sign-in, sandbox list, edge |
| [_extensions](_extensions) | Bundled extensions |
| [_shared](_shared) | Contracts and SDKs |
| [_agent-tools](_agent-tools) | Tools agents use |
| [_hosts](_hosts) | `ic` and Intentic OS |
| [_devices](_devices) | What runs on your own machines |
| [_site](_site) | intentic.dev and the demo |
| [_tools](_tools) | Checks, tests and scripts |

These pictures are retaken from the app every night ([`_site/site/scripts/shots`](_site/site/scripts/shots)).

## License

[MIT](LICENSE). Report security issues as described in [SECURITY.md](SECURITY.md).
