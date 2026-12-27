# The Microsoft Store listing, field by field

Everything Partner Center asks for, written out so submitting is copying rather than composing. The dashboard
is the only place most of these can be entered; the automation
([`publish-msstore.mjs`](../../_tools/scripts/release/publish-msstore.mjs)) writes exactly two of them —
**Packages** and **What's new** — and never touches the rest.

Keep this file and the listing in step: a claim that lives only in the dashboard is one nobody reviews.

The header of [`publish-msstore.mjs`](../../_tools/scripts/release/publish-msstore.mjs) is how the account, the app and
the API credentials are set up. This file is what goes in the form once they exist.

---

## Product name (reserved first, before anything else)

```
Intentic
```

Reserving the name creates the product and gives you the **product id** the automation needs.

## Pricing and availability

- **Pricing model**: Freemium: the app is free, and a hosted sandbox can be paid for inside it. **Free** contradicts the age
  rating's answer that users can buy digital goods, which Partner Center warns can fail the review
- **Markets**: all
- **Discoverability**: Make this product available and discoverable in the Store
- **Free trial**: none (asked only for paid and subscription apps)

## Properties

- **Category**: Developer tools → **Utilities**, secondary **Productivity**
- **Privacy policy URL**: <https://intentic.dev/privacy>
- **Website**: <https://intentic.dev>
- **Support contact**: <https://github.com/intentic/intentic/issues>
- **Additional license terms**: `MIT — https://github.com/intentic/intentic/blob/main/LICENSE`
- **Product declarations**: **incorporates generative AI features** (Store Policy 11.16); no drivers or NT services, no pen and ink support; accessibility support is not
  claimed (the app has not been tested against the accessibility requirements, and claiming it untested is
  the thing certification actually objects to)
- **System requirements**:
  - Minimum memory **8 GB** — a sandbox is a container and the image is not small
  - Minimum: Windows 10 21H2 or later, 64-bit, with virtualization available for WSL2
  - Recommended memory **16 GB**

## Age rating

Complete the questionnaire: no user-generated content shown to others, no advertising, no data collection that
identifies a person to other users. Users **can** buy digital goods (hosted sandboxes). It rates as **general audiences** on every board.

## Store listing (English, United States — `en-us`)

Use **English (United States)** (`en-us`): [`publish-msstore.mjs`](../../_tools/scripts/release/publish-msstore.mjs) patches `en-us` for **What's new** and declares `en-us` on every package.

### Short description (1,000 characters max)

```
Shared AI agents. Your team can automate routine work, organize files and build apps with your Claude, Codex, Gemini or Grok plan.
Run them on your computer or in a sandbox: one isolated container per project, or directly in a local folder.
```

### Description (10,000 characters max)

```
Shared AI agents. Your team can automate routine work, organize files and build apps with your Claude, Codex, Gemini or Grok plan.

intentic gives your agents a machine of their own: a sandbox holding your repository, your tools and parallel AI agents, each in its own git worktree. Two agents can work at once without touching each other's files, and you review every change before landing it. You can also open a folder directly on this computer and run your own local coding agents (Claude Code, Codex, Gemini CLI) without creating a sandbox first.

This desktop app is the no-terminal way to run intentic on Windows. Open a local folder right away, or sign in and press "Create sandbox": the app sets up intentic's own WSL2 container engine, pulls the sandbox image, starts your sandbox and opens your workspace. From one window you can start, stop, inspect logs, adjust disk/memory/CPU limits and roll back to an earlier image.

WHAT YOU GET
• A sandbox per project on your computer or in the cloud, with your code on your disk
• Agents that can install packages, run tests, start dev servers and drive a browser
• Parallel agents, each in its own git worktree, terminal and preview
• The same workspace in any browser over a private outbound tunnel
• Direct local folder access and local coding agents on this computer without signing in
• Built-in WSL2 container engine setup on Windows, with every prompt explained before it appears

WHAT IT DOES TO YOUR COMPUTER
• Installs per user without administrator privileges and registers intentic:// links
• If you create a local sandbox, enables WSL2 (Windows asks for administrator consent, explained first) and installs intentic's own container engine
• Downloads the sandbox image (several GB) when you create a local sandbox
• Updates itself from official GitHub releases and alerts you when a newer sandbox image is available

LIVE GENERATIVE AI
intentic connects to AI providers you choose (such as Claude, Codex, Gemini, Grok, or your own model endpoint) to generate text, code and actions in response to your prompts. Review generated output and actions before relying on them. To report inappropriate AI output or issues, open an issue at https://github.com/intentic/intentic/issues or contact the developer through the support link.

More work. Less AI waste. Same subscriptions.
https://intentic.dev
```

### Product features (up to 20, 200 characters each)

```
One sandbox per project on your computer or in the cloud, with your code on your disk
Open any local folder and run local coding agents (Claude Code, Codex, Gemini CLI) directly
Sets up WSL2 and intentic's container engine on Windows, explaining every prompt before it appears
Parallel agents, each in its own git worktree, with diff review before landing changes
Start, stop, update, roll back and inspect logs of every sandbox from one window
Open source, MIT licensed
```

### Search terms (up to 7, 30 characters each, 21 unique words in total)

```
ai agent
coding agent
sandbox
developer workspace
git worktree
devcontainer
wsl
```

### What's new

**Written by the automation on every release.** It carries the release's `## What's new` and
`## Breaking changes` bullets and a link to the full notes, and there is no reason to type one by hand —
anything entered here is replaced by the next release.

### Screenshots

At least one 1366×768 or larger. Take them from the real app rather than the marketing site:

- the **Agents board** showing parallel agents and status (`docs/marketing/press-kit/screenshot-1-fleet-board.png`, 1500×940)
- **Reviewing a diff** before landing changes (`docs/marketing/press-kit/screenshot-2-review-a-diff.png`, 1500×940)
- **Capabilities / connections** (`docs/marketing/press-kit/screenshot-3-capabilities.png`, 1500×940)
- **Automations** (1848×1162)

### Store logos

The **1:1 box art** (1080×1080) is required; the **2:3 poster** (720×1080) is recommended.

### Copyright and developer

- **Copyright**: `© Intentic`
- **Developed by**: `Intentic`

## Certification notes

These go in **Submission options → Notes for certification**, and they are worth writing carefully: everything
below is something a tester meets in the first two minutes and would otherwise file as a defect.

```
intentic runs AI agents in isolated sandboxes (and locally in folders on this computer). This app is the desktop workspace and lifecycle manager for local folders and sandboxes.

SIGN-IN. Local folder browsing and local coding agents work without signing in. Sandboxes and cloud sync sign in via https://app.intentic.dev. Test credentials are provided if needed to test signed-in sandbox features.

WHAT THE INSTALLER DOES. It installs a per-user application (no administrator needed) and registers the intentic:// URL scheme. The silent switch is /S.

WHAT THE APP DOES WHEN CREATING A LOCAL SANDBOX, with the user's explicit confirmation and never silently:
• Enables WSL2 and Virtual Machine Platform if not already enabled. Windows shows its own UAC prompt and a restart may follow.
• Downloads intentic's container engine and sandbox image (several GB) from GitHub Releases / ghcr.io and runs the sandbox container.
Each step is explained on screen before it happens and can be declined; the app opens and is usable on local folders without them.

NETWORK. The app talks to app.intentic.dev (workspace and sign-in), api.intentic.dev (account and sandbox control), ghcr.io (sandbox images), and github.com (signed releases and updates).

UPDATES. This installer is not Store-managed: the app updates itself from its signed GitHub releases, matching copies installed from https://intentic.dev/download/.

Source, including this installer's build: https://github.com/intentic/intentic
```

Create a dedicated Store-review account rather than handing over anyone's real one, and note in the dashboard
that it exists so the next submission does not mint a second.

## Packages — do not edit by hand

The automation replaces this module on every release with a single package. It is the Store's own installer: the same app
as the download, with WebView2 inside, because the Store refuses an installer that downloads anything.

| Field | Value |
| --- | --- |
| Package URL | `https://intentic.dev/releases/v<version>/Intentic-<version>-x64-store-setup.exe` |
| Architecture | x64 |
| Languages | en-us |
| Installer type | EXE |
| Silent install | requires a switch: `/S` |
| Error code documentation | <https://intentic.dev/docs/troubleshooting/#installer-exit-codes> |
| Custom error codes | `1` cancelled, `2` install failed (NSIS's own) |

By hand, **Save draft** in the package is not enough: press **Save all** on the Packages page and stay until "Package
uploading..." is gone, or Packages stays unfinished and **Submit** greyed out.

Editing a package by hand is safe but pointless: the next release overwrites the module. Editing the URL to
anything that is not a versioned release asset is not safe — Microsoft re-certifies a listing whose binary
changes underneath it, and the site's `/desktop/windows` path always resolves to the newest release.
