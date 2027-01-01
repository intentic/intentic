# "Your sandbox is older than the app": a common cause of odd errors

## Why it happens

The app at app.intentic.dev moves to each release's build as `:stable` does, and an open page checks its own build
every 15 minutes and offers a reload. The sandbox's daemon moves only to a release: it takes a ready update by itself
once nothing is going on (on the owner's machine once downloaded, hosted through the platform), unless the owner
turned that off, the release is breaking and something was built on the sandbox (an added extension, a control token), or
the guardrails ask before a restart (Secure). Hosted, one asleep for an hour is moved in its sleep by the same rules,
once a day. Otherwise when the owner updates it. So a page newer than its sandbox is ordinary. As the sandbox connects it tells the page its version and
the shape of each route it has. A daemon older than the oldest the app supports gets one page saying so. Above that,
the page hides what an older daemon lacks, and where a call still lands on a gap it says so:

| The owner sees | Means |
|---|---|
| **<name> needs an update** / "It runs version <x>, and this app works with sandboxes from version <y> on." | older than the oldest the app supports. Nothing else opens until it updates |
| This sandbox is too old for this part of the app (<area>). Update the sandbox to a newer image to use this feature. | the daemon predates the route behind that part (before 2026-10-15: "doesn't provide '<route>'") |
| This sandbox answers this part of the app (<area>) with different fields than this app expects. … | same route, different shape |
| This sandbox answered in a shape this app doesn't expect. Reload this page, or update the sandbox to a newer image. | either side may be older |
| This page is running older code than the sandbox: reload the page. | the page is older. A reload fixes it |
| This sandbox's daemon didn't keep <field>. Update the sandbox to a newer image to use it. | a setting saved but not stored |
| **This sandbox runs an older version** / **Update the sandbox** | a view needs a route the daemon lacks |
| On Overview: **Your sandbox is older than this page**, **This page and your sandbox are from different versions**, **… are far apart**, **Some parts of this page may not work** | the version card, listing each part of the app as not available, may misbehave, small differences, or not used yet |

A blank panel, a button that does nothing or a setting that snaps back can be the same gap without those words.

## Check before blaming the browser

A reload or a cleared cache fixes only the case where the page is older. Check the daemon first:

1. `/opt/sandbox/package.json`, field `version`. `0.0.0` is an unreleased build (a source checkout or a CI image): it
   never checks for updates, and the Update card calls it **Built from your checkout** with **Take the published image
   instead**.
2. `echo $SANDBOX_IMAGE`: the image it runs.
3. The newest release: `tag_name` of `https://api.github.com/repos/intentic/intentic/releases/latest`. The Update card
   offers one once it is also `ghcr.io/intentic/sandbox:stable`.
4. `mcp__diagnostics__errors` with `source: "browser"`: what the page reported, each with its build. Search for "too
   old for this part", "different fields", "didn't keep" or "answered in a shape".

Say what you found: the daemon's version, the newest one, and the message that names the gap.

## How the owner updates

Overview's version card shows **Installed version** and, when one is out, **→ <version> available** (on Simple only
while the gap matters, otherwise on Advanced):

- **Hosted**: the sandbox asks the platform to restart it onto the new image (rebuilding an approved environment on it)
  once no agent is mid-turn and nobody is at the editor, and the card says what it waits for. **Update now** takes it at
  once (**Restart and update** where automatic updates are off).
- **On the owner's machine**: the machine downloads it in the background and the card shows progress. **Update now**
  is then a half-minute restart. It runs on a connected device or in the desktop app, else opens the command to run
  there. `ic sandbox update <slug>` on the machine does the same.

Under Secure neither installs itself: the card says the guardrails hold it, and the owner's press takes it. A release
with breaking notes waits where something was built on the sandbox. The restart takes about half a minute. `/work` and conversations are kept, and
running turns resume while **Resume turns after a restart** is on. An agent never updates or restarts the daemon
itself: it is the owner's press, and it would end the agent's own turn.
