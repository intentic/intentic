import type { RouteMeta } from "../route-meta.js";
import { fillRoutePath, type RoutePathParams } from "./route-path.js";
import type { ContractRoute } from "../routes.js";
import { runnerTranslatorPath } from "../doors/runner-protocol.js";

// Every route the daemon serves outside oRPC (streamed bytes, WebSocket upgrades, doors checking their own credential),
// keyed `METHOD /path` in the order the daemon registers them: among overlapping ones the first registered answers.
// `{param}` is one path segment, a trailing `/*` any further ones, `ALL` every method; the daemon serves no other.
// A route that answers plain JSON has its input and answer schemas in raw-json-routes.ts, under the same key.
export const RAW_ROUTES = {
    // The "is a daemon there" probe every flow uses; it names the sandbox and says whether it is still converging.
    "GET /health": { auth: "door", beforeBoot: true },
    // A person opening this sandbox's own address in a browser: sent to the app's /open on it, the address being what
    // they may still hold when the platform has lost the rest. Anything else gets the same 401 as before it existed.
    "GET /": { auth: "door", beforeBoot: true },
    // The tab icon a browser asks for on that address: the lotus in the sandbox green, the same bytes for everyone.
    "GET /favicon.ico": { auth: "door", beforeBoot: true },
    "GET /diff/raw": { lane: "bulk" },
    // Arming the dictation model is a read any tier makes; dictating is writing a message, the collaborator's grant.
    "GET /speech/status": { guest: true },
    "POST /speech/prepare": { guest: true },
    "POST /speech/transcribe": { floor: "collaborator", guest: true },
    // A device claiming a wake word it heard (schemas/speech.ts): what it opens is a turn, so the collaborator's.
    "POST /speech/wake": { floor: "collaborator" },
    // The live phrase stream (schemas/speech.ts): a WebSocket, so the query ticket, floored at the collaborator in the
    // handler like the transcribe it streams.
    "GET /speech/stream": { auth: "door" },
    // Speaking (schemas/voice.ts): the voices to choose from is a read any tier makes; speech costs this box's CPU or
    // the owner's provider credits, so saying anything is the collaborator's, like dictating. The WebSocket floors its
    // query ticket in the handler; the HTTP door is Discord's calls and anything without a socket.
    "GET /speech/voices": { guest: true },
    "POST /speech/say": { floor: "collaborator" },
    "GET /speech/say": { auth: "door" },
    // A conversation's recorded documents as bytes, for whoever owns it, a guest with no Files included; the route
    // serves those paths alone (the daemon's conversations/produced-files.ts).
    "GET /agents/{id}/documents/raw": { guest: true, lane: "bulk" },
    // The bytes behind the workspace reads; each applies the caller's fence itself.
    "GET /workspace/raw": { guest: true, lane: "bulk" },
    // No door, unlike media: the page fetches a thumbnail itself, so the request carries the header.
    "GET /workspace/thumb": { guest: true },
    // Fetched by a <video>/<audio> tag, which sends no header: its scoped ticket is checked in the handler.
    "GET /workspace/media": { auth: "door", guest: true, lane: "bulk" },
    // Navigated to for a ZIP of a selection, so no header either: the ticket it carries names the selection.
    "GET /workspace/download": { auth: "door", guest: true, lane: "bulk" },
    // A previewed web page and the files it names, loaded by a frame, which sends no header: the ticket is the path's
    // first segment, so the page's relative addresses carry it, and it is checked in the handler.
    "GET /workspace/preview/{ticket}/*": { auth: "door", guest: true },
    // A shown page's video or audio, streamed in ranges to a player inside the page's sealed frame, which sends no header:
    // the ticket (pages.mediaTicket) is checked in the handler, against the files the page named when it was shown.
    "GET /pages/media/{ticket}/{index}": { auth: "door", guest: true, lane: "bulk" },
    // An attachment is part of the message it rides with; any other target edits the shared tree.
    "POST /workspace/upload": { floor: "writer", attachmentFloor: "collaborator", lane: "bulk" },
    "POST /workspace/upload-diff": {},
    "POST /workspace/upload-archive": { lane: "bulk" },
    // Minting is cheap: each WebSocket upgrade floors its own redemption.
    "POST /system/ws-ticket": { beforeBoot: true, floor: "collaborator", panel: false, control: "never" },
    // A WebSocket upgrade carries no Authorization header; the terminal, both browser wires and the desktop's check a query ticket.
    "GET /system/terminal": { auth: "door", beforeBoot: true, control: "never", netd: true },
    // netd's proof of life (vitals.ts): no credential and nothing of the workspace, readable by any origin, answered in any state.
    "GET /system/vitals": { auth: "door", beforeBoot: true, netd: true },
    // Desktop sync's byte pipe, guarded again by sshd's own key check against the same enrollment.
    "GET /system/sync/ssh": { sync: "pipe", control: "never", lane: "bulk" },
    "GET /system/browser-profile": { auth: "door", beforeBoot: true, control: "never" },
    "GET /system/browser-view": { auth: "door", beforeBoot: true, control: "never" },
    // A file the person picked for a page's file chooser, or dropped on one (browser/uploads): operating the window,
    // like the view's own socket, so the maintainer's. Into a temp folder the daemon cleans, never the workspace.
    "POST /browser/uploads": { floor: "maintainer", control: "never", lane: "bulk" },
    // A finished browser download, saved by the person's own browser: navigated to, so no header, and its ticket
    // (browser.downloadTicket, minted at maintainer) is checked in the handler.
    "GET /browser/downloads/file": { auth: "door", control: "never", lane: "bulk" },
    // Chromium's own DevTools for one page, framed by the editor: the frontend's files and the page's DevTools socket,
    // proxied from the window's debugging port. A frame and its socket send no header, so the ticket is the path's first
    // segment (browser.devtools, minted at maintainer), checked in the handler. The socket first: it is the narrower.
    "GET /browser/devtools/{ticket}/ws/{kind}/{target}": { auth: "door", control: "never" },
    "GET /browser/devtools/{ticket}/*": { auth: "door", control: "never" },
    // The sandbox's own desktop, watched and driven by the owner (desktop/desktop-view.ts); the same query ticket.
    "GET /system/desktop-view": { auth: "door", beforeBoot: true, control: "never" },
    // An event automation's webhook, gated by the automation's own token.
    "POST /automations/{id}/fire": { auth: "door" },
    // The release gate a pipeline runner waits on, gated by the workflow's minted gate token.
    "POST /workflows/{id}/gate": { auth: "door" },
    // The Visitor chat's public paths before 2026-11-26, in customers' pages (the snippet's script) and in a widget loaded
    // before the update: forwarded, translated, to the visitor-chat extension's own door below
    // (extensions/backend/moved-doors.routes.ts), whose protections apply as they do there. Which sites loaded the widget
    // left with it, for the extension's own install panel.
    "GET /webchat/widget.js": { auth: "door", embedded: true },
    "GET /webchat/{id}/config": { auth: "door", embedded: true },
    "GET /webchat/{id}/challenge": { auth: "door", embedded: true },
    "POST /webchat/{id}/message": { auth: "door", embedded: true },
    "GET /webchat/{id}/messages": { auth: "door", embedded: true },
    // The bug intake's public paths before 2026-11-26, out in customers' pages and apps: forwarded, translated, to the issues
    // extension's own door below (extensions/backend/moved-doors.routes.ts), whose protections apply as they do there.
    "GET /intake/sdk.js": { auth: "door", embedded: true },
    "GET /intake/{id}/config": { auth: "door", embedded: true },
    "GET /intake/{id}/challenge": { auth: "door", embedded: true },
    "POST /intake/{id}/report": { auth: "door", embedded: true },
    // (2026-11-26) An extension's public doors (`contributes.publicRoutes`), anyone's to call: gated in the handler by the
    // route's own declaration (size, rate window, daily ceiling, an automation's allowlist or key, proof of work, a
    // provider's signature) before the backend hears of it, and embedded, so a page elsewhere may call one.
    "ALL /door/*": { auth: "door", embedded: true },
    // The roster is for whoever runs people and access (Full access, or the People & access right) to read and change;
    // giving up one's own grant is every tier's. Reading it is floored here as well as in its handler (members.routes.ts),
    // so the editor knows before asking; what someone below Full access may change is the handler's (peopleChangeRefusal).
    "GET /members": { floor: "maintainer", right: "people", panel: false, control: "never" },
    "POST /members": { right: "people", panel: false, control: "never" },
    "DELETE /members": { right: "people", panel: false, control: "never" },
    "DELETE /members/self": { floor: "viewer", guest: true, control: "never" },
    // What one's own grant allows, read by the editor to offer only what will be taken.
    "GET /members/self": { floor: "viewer", guest: true, control: "never" },
    // Asking for more access is every member's, a guest's included, from wherever they were refused; reading and
    // dismissing the requests is for whoever runs people and access, beside the roster they are answered on.
    "POST /members/requests": { floor: "viewer", guest: true, control: "never" },
    "GET /members/requests": { floor: "maintainer", right: "people", panel: false, control: "never" },
    "DELETE /members/requests": { right: "people", panel: false, control: "never" },
    // The owner's Reconnect: register with the platform now, having it adopt the sandbox first when it holds no record.
    "POST /platform/relink": { floor: "owner", panel: false, control: "never" },
    "GET /environment": {},
    "GET /environment/contents": {},
    // What each custom block gives and whether the Nix profile does: `environment retire --check`'s read; retiring is a need.
    "GET /environment/nix-coverage": { agent: true },
    // A person's yes to a build step the image runs as root: never an extension's to give.
    "POST /environment/approve": { extension: false },
    "POST /environment/reject": {},
    "POST /environment/runtime-install": {},
    "POST /environment/remove": {},
    "POST /environment/rebuild-when-idle": {},
    "DELETE /environment/rebuild-when-idle": {},
    "POST /environment/dev-swap-when-idle": {},
    "DELETE /environment/dev-swap-when-idle": {},
    "GET /engines": {},
    "POST /engines/channel": {},
    "POST /engines/update": {},
    "POST /engines/revert": {},
    // An export can carry every vault (the owner's choice), and its ticket is the download's credential: never a panel's.
    "GET /bundles": { floor: "maintainer", control: "never" },
    "POST /bundles": { panel: false, control: "never" },
    "DELETE /bundles": { control: "never" },
    "POST /bundles/ticket": { panel: false, control: "never" },
    // Navigated to by the browser, so no header: its ticket is checked in the handler.
    "GET /bundles/download": { auth: "door", control: "never", lane: "bulk" },
    "GET /definition": {},
    "POST /definition/diff": {},
    "GET /definition/workspace": {},
    "POST /definition/workspace/publish": {},
    "POST /arrivals/plan": {},
    "GET /arrivals/hosts": {},
    "POST /arrivals/scan": {},
    "POST /arrivals/apply": {},
    // Model API keys on the owner's devices, and turning the picked ones into model endpoints: each reads credential
    // files off the owner's computers, so never a panel process's.
    "GET /arrivals/keys": { panel: false },
    "POST /arrivals/keys/apply": { panel: false },
    "DELETE /arrivals": {},
    "GET /extensions/{id}/bundle": { lane: "bulk" },
    // An extension backend's own namespace, proxied verbatim.
    "ALL /x/*": {},
    // The `capabilities` CLI's discovery by name; its ask is the needs door (contracts/needs.contract.ts).
    "GET /capabilities/connectable": { floor: "maintainer", agent: true, control: "never" },
    // The `sandboxes` CLI; every create and every removal parks on a card in the owner's chat first.
    "GET /sandboxes": { agent: true },
    "POST /sandboxes": { agent: true },
    "POST /sandboxes/remove": { agent: true },
    "POST /sandboxes/move": { agent: true },
    // The `wallet` CLI; spend is bounded by the owner's policy and the key never enters the container.
    "GET /wallet/status": { agent: true, control: "never" },
    "POST /wallet/fetch": { agent: true, control: "never" },
    "GET /wallet/history": { agent: true, control: "never" },
    // The `agents` CLI's children: start, follow up, answer (never a consent card), cancel, merge held work, list.
    "POST /children/spawn": { agent: true, control: "never" },
    "GET /children/providers": { agent: true, control: "never" },
    // Marking a provider's model spent (or clearing the mark) by hand, for a plan that publishes no allowance to read.
    "POST /children/providers/spent": { agent: true, control: "never" },
    "POST /children/wait": { agent: true, control: "never" },
    "POST /children/send": { agent: true, control: "never" },
    "POST /children/answer": { agent: true, control: "never" },
    "POST /children/cancel": { agent: true, control: "never" },
    "POST /children/merge": { agent: true, control: "never" },
    "POST /children/settle": { agent: true, control: "never" },
    // Handing a task to another of the owner's sandboxes over a link card (`agents delegate`), and which links this
    // conversation's turn may hand work to (`agents links`); held to the cards the turn was granted, like the tool.
    "POST /children/delegate": { agent: true, control: "never" },
    "GET /children/links": { agent: true, control: "never" },
    "GET /children": { agent: true, control: "never" },
    // The fleet reads, and its two writes: words in front of another conversation, which a person can do by typing, and
    // the Continue a person can press on one a spent allowance or a stop held (`agents resume`).
    "GET /fleet": { agent: true },
    "POST /fleet/message": { agent: true },
    "POST /fleet/resume": { agent: true },
    // Repeating a prompt until a check passes or nothing is left (`agents loop`), making the round in flight the last, and
    // carrying a conversation on in a fresh session (`agents continue`): what a person does with a conversation's card
    // (the sandbox's loops/fleet-loop.routes.ts).
    "POST /fleet/loop": { agent: true },
    "POST /fleet/loop/stop": { agent: true },
    "POST /fleet/continue": { agent: true },
    "GET /fleet/{handle}": { agent: true },
    // One conversation's debug bundle (schemas/diagnostics.ts): `agents bundle`, and the editor's download of it. It
    // carries the daemon's log lines about it, so a person reads it at the floor the logs are read at.
    "GET /fleet/{handle}/bundle": { agent: true, floor: "maintainer", control: "never" },
    // The `diagnostics` command: one read-only question of the daemon's records, or of a linked sandbox's with `on`.
    "POST /diagnostics": { agent: true, floor: "maintainer", control: "never" },
    // The `devices push` CLI: a program the agent built, carried to one of the owner's computers in chunks; held to the
    // devices the calling conversation's turn mounts, and refused by the machine itself unless "Run programs" is on.
    "POST /devices/{name}/artifacts": { agent: true, control: "never" },
    // The `devices copy` CLI: a file or a folder carried to a path on one of the owner's computers, or back off it, in
    // chunks (hosts/device-files.routes.ts); held to the same rule, and the machine holds each chunk to its folders and,
    // onto it, its "Create and change files" switch.
    "POST /devices/{name}/files": { agent: true, control: "never" },
    "GET /devices/{name}/files": { agent: true, control: "never" },
    // The rest of the `devices` command, held to the same rule (hosts/device-door.routes.ts): the device's app_start for a
    // shell, and its loopback ports reached from the sandbox (hosts/device-tunnels.ts).
    "POST /devices/{name}/apps": { agent: true, control: "never" },
    // What a program started there is doing, and the Stop that ends it with the ports opened for it (hosts/runs/device-runs.ts).
    "GET /devices/{name}/apps": { agent: true, control: "never" },
    "POST /devices/{name}/apps/stop": { agent: true, control: "never" },
    "GET /devices/{name}/apps/{id}/output": { agent: true, control: "never" },
    "GET /devices/runs": { agent: true },
    // A `devices run` building in the owner's tree holds lands into that repository until its build ends
    // (hosts/runs/run-builds.ts): any shell's, since the run grant and the conversation each say whose build it is.
    "POST /devices/builds": { agent: true, control: "never" },
    "POST /devices/builds/{id}/renew": { agent: true, control: "never" },
    "DELETE /devices/builds/{id}": { agent: true, control: "never" },
    "POST /devices/{name}/tunnels": { agent: true, control: "never" },
    "DELETE /devices/{name}/tunnels/{port}": { agent: true, control: "never" },
    // (2026-12-01) The `host-audio` CLI (hosts/audio/audio.routes.ts): the owner's computers' sound as this sandbox hears
    // it where their cards allow (schemas/audio.ts), listed, recorded as a held-open stream, and what is being heard now.
    // Never the panel token's: a repository's process does not get a microphone by an agent having started it. Hearing
    // floors at the maintainer, as a person's remote screen does.
    "GET /audio/sources": { agent: true, control: "never", panel: false },
    "GET /audio/status": { agent: true, control: "never", panel: false },
    "GET /audio/stream": { agent: true, control: "never", panel: false, floor: "maintainer", stream: true },
    // (2026-12-02) The `host-capabilities` CLI (hosts/lent/lent.routes.ts): what the owner's computers lend this sandbox
    // (schemas/host-capabilities.ts), read from facts already held. Says which switches are on, so never a panel's.
    "GET /host-capabilities": { agent: true, control: "never", panel: false },
    // (2026-12-02) The owner's computers' cameras (hosts/camera/camera.routes.ts, schemas/camera.ts): listed, what is open
    // now, one settled frame as JPEG, a live MJPEG stream (`host-camera` and the editor's preview), and a camera's
    // controls. Never the panel token's, as sound is not; frames and a change of control floor at the maintainer.
    "GET /camera/list": { agent: true, control: "never", panel: false },
    "GET /camera/status": { agent: true, control: "never", panel: false },
    "GET /camera/snapshot": { agent: true, control: "never", panel: false, floor: "maintainer" },
    "GET /camera/stream": { agent: true, control: "never", panel: false, floor: "maintainer", stream: true },
    "GET /camera/controls": { agent: true, control: "never", panel: false, floor: "maintainer" },
    "POST /camera/controls": { agent: true, control: "never", panel: false, floor: "maintainer" },
    "GET /devices/tunnels": { agent: true },
    // What a computer said of itself (its OS, shell, home, allowed folders, WSL distros), for `devices exec` to write for it; held to the same rule.
    "GET /devices/{name}/facts": { agent: true, control: "never" },
    // Where a device dials back with a tunnel's one-time ticket; the ticket is the whole credential, checked by the route.
    "GET /system/hosts/tunnel": { auth: "door", control: "never" },
    // An extension gateway's realtime-listener control: /state hands back its connectors' stored credentials, so only the
    // extension token of the extension declaring that `listener.provider` reaches them, checked in the handler too.
    "GET /listeners/{provider}/state": { floor: "maintainer", panel: false, control: "never" },
    "POST /listeners/{provider}/dispatch": { panel: false, control: "never" },
    "POST /listeners/{provider}/failure": { panel: false, control: "never" },
    "POST /listeners/{provider}/status": { panel: false, control: "never" },
    // A person in the channel pressing Stop on a turn that channel started; the handler asks the automation's own
    // sender rules whether that person may.
    "POST /listeners/{provider}/stop": { panel: false, control: "never" },
    // (2026-11-26) Who a stranger who signed in is (a Google ID token verified against a site's own client id, and whether
    // that address is the owner's or a member's), for a listener anyone on the internet reaches: the extension that owns
    // it, declaring the route in `permissions.daemon`, checked in the handler too. The Visitor chat's.
    "POST /listeners/{provider}/identity": { panel: false, control: "never" },
    // What an extension's own code asks about itself (extension-protocol.ts): its settings with their secrets, and its
    // event stream. Every extension token reaches both undeclared, and each answers only about the extension asking, so
    // no other credential reaches them; the handler resolves the caller from its token again.
    "GET /extension/settings": { floor: "maintainer", panel: false, control: "never" },
    "GET /extension/events": { floor: "maintainer", panel: false, control: "never", stream: true },
    // (2026-11-26) The two doors an extension's declared `permissions` open beside them: holding work in flight for as
    // long as its stream stays open (`work`), and running one command under a workload class (`exec`). Reached the same
    // way, by every extension token undeclared in `permissions.daemon`, and each checks its own declaration.
    "POST /extension/work/hold": { floor: "maintainer", panel: false, control: "never", stream: true },
    "POST /extension/exec": { floor: "maintainer", panel: false, control: "never" },
    // (2026-11-26) The doors an agent tool's call opens onto the turn that made it (`permissions.turn`): the turn's own
    // signed-in browser for an account it holds, the owner's browser it holds, and a background job in its conversation.
    // Reached the same way, each answering only a ticket the daemon minted for that extension's own call or job.
    "POST /extension/turn/browser": { floor: "maintainer", panel: false, control: "never" },
    "POST /extension/turn/owner-browser": { floor: "maintainer", panel: false, control: "never" },
    "POST /extension/jobs": { floor: "maintainer", panel: false, control: "never", stream: true },
    "POST /extension/jobs/{id}": { floor: "maintainer", panel: false, control: "never" },
    // (2026-11-26) A row in the activity feed, written as the calling extension's own. Reached the same way, undeclared.
    "POST /extension/activity": { floor: "maintainer", panel: false, control: "never" },
    // (2026-11-27) Hosted sleep as an extension's own code meets it (extension-protocol.ts): the public URL of one of its
    // `wakes` routes with its wake secret, what this boot follows, and the before-sleep watch it answers ready on.
    // Reached the same way, undeclared, each answering only about the extension asking.
    "POST /extension/sleep/wake-url": { floor: "maintainer", panel: false, control: "never" },
    "GET /extension/sleep/boot": { floor: "maintainer", panel: false, control: "never" },
    "POST /extension/sleep/watch": { floor: "maintainer", panel: false, control: "never", stream: true },
    "POST /extension/sleep/ready": { floor: "maintainer", panel: false, control: "never" },
    // (2026-11-27) What the platform's sleep watch heard for the extension's own connections while the sandbox slept.
    "POST /extension/sleep/heard": { floor: "maintainer", panel: false, control: "never" },
    // (2026-11-28) This sandbox's public identity document, and a signature as this sandbox over a record of the calling
    // extension's own (`permissions.identity`). Reached the same way, undeclared; the sign door checks its declaration.
    "GET /extension/identity": { floor: "maintainer", panel: false, control: "never" },
    "POST /extension/identity/sign": { floor: "maintainer", panel: false, control: "never" },
    // The CI webhook receiver, gated by the per-sandbox webhook secret.
    "POST /ci/webhook/{host}": { auth: "door" },
    // (2026-11-25) What the forges said, as it is heard, for a program (schemas/ci.ts CiFeedEventSchema): Server-Sent
    // Events. An extension reaches it by declaring it in `permissions.daemon`; no agent or panel token does.
    "GET /ci/feed": { floor: "maintainer", panel: false, control: "never", stream: true },
    // Where an MCP server's authorization server sends the browser back (capabilities/mcp-oauth/): gated by the state of
    // a sign-in this daemon started, and worth nothing without the PKCE verifier only the daemon holds.
    "GET /oauth/mcp/callback": { auth: "door", control: "never" },
    // Below maintainer a pairing is capped to port-mirror, so a collaborator may mint a preview tunnel.
    "POST /system/sync/pair": { floor: "collaborator", panel: false, control: "never" },
    // A copy-paste command's short code, redeemed by the install script it was handed to: a device's first contact,
    // gated by the code itself and a limit on failed attempts (peers/redeem-codes.ts).
    "POST /system/redeem/{code}": { auth: "door", control: "never" },
    // The peer doors: a device, browser or runner redeems its pairing at `enroll` and dials `connect` with the token.
    "POST /system/hosts/pair": { panel: false, control: "never" },
    "POST /system/hosts/enroll": { auth: "door", control: "never" },
    "GET /system/hosts": { control: "never" },
    "DELETE /system/hosts/{id}": { panel: false, control: "never" },
    // A peer's socket reconnects on its own backoff, so it answers before boot.
    "GET /system/hosts/connect": { auth: "door", beforeBoot: true, control: "never" },
    "POST /system/hosts/keyring-changed": { auth: "door", control: "never" },
    "POST /system/hosts/leaving": { auth: "door", control: "never" },
    "POST /system/webext/pair": { panel: false, control: "never" },
    "POST /system/webext/enroll": { auth: "door", control: "never" },
    "GET /system/webext": { control: "never" },
    "DELETE /system/webext/{id}": { panel: false, control: "never" },
    "GET /system/webext/connect": { auth: "door", beforeBoot: true, control: "never" },
    "POST /system/phones/pair": { panel: false, control: "never" },
    "POST /system/phones/enroll": { auth: "door", control: "never" },
    "GET /system/phones": { control: "never" },
    "DELETE /system/phones/{id}": { panel: false, control: "never" },
    "GET /system/phones/connect": { auth: "door", beforeBoot: true, control: "never" },
    // The editor hands over the push-relay channel it registered for a phone, so the sandbox can wake it.
    "POST /system/phones/{id}/wake": { control: "never" },
    // The phone as Android's autofill service (schemas/phone-passwords.ts): each checks the phone's enrollment token itself.
    "GET /system/phones/passwords/keyrings": { auth: "door", control: "never" },
    "POST /system/phones/passwords/pair": { auth: "door", control: "never" },
    "POST /system/phones/passwords/capture": { auth: "door", control: "never" },
    "POST /system/phones/passwords/fill": { auth: "door", control: "never" },
    "POST /system/runners/pair": { panel: false, control: "never" },
    "POST /system/runners/enroll": { auth: "door", control: "never" },
    "GET /system/runners": { control: "never" },
    "DELETE /system/runners/{id}": { panel: false, control: "never" },
    "GET /system/runners/connect": { auth: "door", beforeBoot: true, control: "never" },
    // Every MCP server the daemon hosts for a turn (its browser routers, the machines and browsers it was granted, its
    // extension cards' endpoints), by server name: the handler checks the conversation's mount bearer the turn's tool
    // config carries, and that the running turn mounted that name.
    "ALL /mcp/{mount}": { auth: "door", control: "never" },
    // (2026-11-26) The same server, for the turn's own shell: a card's CLI calling the tools its extension's backend serves
    // for that card (the IMAP and Microsoft 365 commands, whose credentials stay in the backend). One JSON-RPC message per
    // request; the conversation it names is believed only with its turn's proof, and must have a live turn that mounted
    // that card's tools (the extensions' card-tools.routes.ts).
    "POST /tools/{mount}": { agent: true, control: "never" },
    // A connected browser's credential doors, on its durable token: a sign-in moves in (`session`) or out (`lend`).
    "POST /system/webext/session": { auth: "door", control: "never" },
    "POST /system/webext/lend": { auth: "door", control: "never" },
    // A secret the browser types for the agent (`type_secret` aimed at it): one value for one ticket the daemon minted
    // for this browser and one host, handed back on the browser's own request rather than over the tool socket.
    "POST /system/webext/secret": { auth: "door", control: "never" },
    "POST /system/webext/grants-changed": { auth: "door", control: "never" },
    // A picture, video or file the agent saved from a page in that browser, as the raw body, onto the artifacts shelf;
    // and one shelf file going the other way, for a ticket the daemon added to the agent's `upload_file` call.
    "POST /system/webext/media": { auth: "door", control: "never", lane: "bulk" },
    "POST /system/webext/file": { auth: "door", control: "never", lane: "bulk" },
    // This sandbox's keyring keys (schemas/keyring.ts), public halves only: a keyring fetches them here over TLS, from the
    // sandbox's own address, before it shares anything with it, rather than take them from whoever relays the share.
    "GET /keyring/keys": { auth: "door", control: "never" },
    "POST /system/runners/{id}/definition/sync": { control: "never" },
    "POST /system/runners/{id}/label": { control: "never" },
    // A runner's git door and credential doors, each on the runner's own bearer.
    "GET /system/runners/git/{repo}/info/refs": { auth: "door", control: "never", lane: "bulk" },
    "POST /system/runners/git/{repo}/git-upload-pack": { auth: "door", control: "never", lane: "bulk" },
    "POST /system/runners/git/{repo}/git-receive-pack": { auth: "door", control: "never", lane: "bulk" },
    "POST /system/runners/credentials": { auth: "door", control: "never" },
    "POST /system/runners/credentials/refresh": { auth: "door", control: "never" },
    // A runner's wake for a conversation dispatched there (runner-wake.ts): said here, so its turn is the parent's.
    "POST /system/runners/wake": { auth: "door", control: "never" },
    // A runner's turn reading this sandbox's fleet (runner-protocol.ts runnerFleetPath), as a turn of the conversation it
    // was placed there for reads it here: the same answers `GET /fleet…` gives.
    "GET /system/runners/fleet": { auth: "door", control: "never" },
    "GET /system/runners/fleet/{handle}": { auth: "door", control: "never" },
    "GET /system/runners/fleet/{handle}/bundle": { auth: "door", control: "never" },
    // Its writes (runner-protocol.ts RUNNER_FLEET_WRITES), as `POST /fleet/…` does them; a message's `--wait` parks 31 minutes.
    "POST /system/runners/fleet/message": { auth: "door", control: "never", stream: true },
    "POST /system/runners/fleet/resume": { auth: "door", control: "never" },
    "POST /system/runners/fleet/loop": { auth: "door", control: "never" },
    "POST /system/runners/fleet/loop/stop": { auth: "door", control: "never" },
    "POST /system/runners/fleet/continue": { auth: "door", control: "never" },
    // A runner's turn calling one of its `subagents` tools for the conversation it was placed there for (runner-protocol.ts
    // runnerSubagentsPath), run here as that conversation's turn running here runs it. A `wait` parks for up to 31 minutes.
    "POST /system/runners/subagents/{tool}": { auth: "door", control: "never", stream: true },
    [`ALL ${runnerTranslatorPath}/*` as const]: { auth: "door", control: "never" },
    // The privacy shield's gateway: every shielded runtime's model requests, on the signed session its base URL carries
    // (privacy/gateway/session-token.ts), which names the provider and the only upstream it may forward to. Held open
    // while a model streams its answer.
    "ALL /privacy/gateway/{session}/*": { auth: "door", control: "never", stream: true },
    // Its sibling for MCP: a hooked runtime's (Cursor's) calls to its turn's MCP servers, on a session signed the same
    // way, naming the provider and the one server it may forward to. Held open while a server streams its answer.
    "ALL /privacy/mcp/{session}": { auth: "door", control: "never", stream: true },
    // The translator's gateway: every routed loop's model requests, on the signed session its base URL carries (the
    // daemon's agent/providers/translator-gateway-session.ts), which names the provider, and on the translator's bearer
    // too, both checked in the handler. Each request naming a model is placed on one of the provider's accounts before
    // the translator sees it, so a refusal names the account that gave it. Held open while a model streams its answer.
    "ALL /translator-gateway/{session}/*": { auth: "door", control: "never", stream: true },
    // Inbound links: another of the owner's sandboxes handing this one tasks (schemas/links.ts). Minted, re-termed and
    // revoked by the owner alone, checked in the handler like a control token; a waiting task is the owner's to allow.
    "GET /system/links": { control: "never" },
    "POST /system/links": { panel: false, control: "never" },
    "POST /system/links/{id}": { panel: false, control: "never" },
    "DELETE /system/links/{id}": { panel: false, control: "never" },
    "POST /system/links/{id}/requests/{request}": { panel: false, control: "never" },
    // Account-level report routing: another sandbox on the owner's account reporting a problem about a project this one
    // claims. Checked in the handler against a pass the platform signed (policy/sandbox-pass.ts); it only ever records
    // into the issues inbox, and wakes an agent only as the inbox's own escalation rule says.
    "POST /account/report": { auth: "door", control: "never" },
    // Routing as a person, the `task` scope (2026-11-24): another sandbox hands a task to a conversation here that acts
    // for the one person its pass names. Each door checks the pass and that person's pairing itself (account-routing/
    // admit-route.ts) and reaches only the conversations that (asking sandbox, person) opened, as a link's doors do.
    "POST /account/task": { auth: "door", control: "never" },
    "GET /account/task/{id}": { auth: "door", control: "never" },
    "POST /account/task/{id}/messages": { auth: "door", control: "never" },
    "POST /account/task/{id}/answer": { auth: "door", control: "never" },
    "POST /account/task/{id}/stop": { auth: "door", control: "never" },
    // The sending side, for the `projects` command on the agent's PATH: report a problem to whichever sandbox claims a
    // project (delivered now or kept in the outbox), what is still waiting, and the projects this sandbox claims.
    "POST /account/outbox": { agent: true, control: "never" },
    "GET /account/outbox": { agent: true, control: "never" },
    "GET /account/projects": { agent: true, control: "never" },
    // The projects this workspace's repos could claim, from their remotes: for Settings ▸ Projects and `projects suggest`.
    "GET /account/projects/suggest": { floor: "maintainer", agent: true, control: "never" },
    // Routing as a person (schemas/account-routes.ts). The receiving side: the signed-in person pairs an asking sandbox
    // with themselves (never a guest, who reaches nothing a pass would open), lists their own pairings, revokes one; the
    // handler lets a maintainer list and revoke anyone's. The asking side: the same person, signed in here, keeps the
    // secret they minted over there, and anyone reads what is held, never a secret. No agent and no control token reaches
    // any of them: a pairing is the person's own word.
    "POST /account/pairings": { floor: "viewer", panel: false, control: "never" },
    "GET /account/pairings": { floor: "viewer", panel: false, control: "never" },
    "DELETE /account/pairings/{from}": { floor: "viewer", panel: false, control: "never" },
    "POST /account/routes/secret": { floor: "viewer", panel: false, control: "never" },
    "GET /account/routes": { floor: "viewer", control: "never" },
    // Routing as a person, a drop (schemas/account-routes.ts): another sandbox the person is in handing a note and files
    // into this one, admitted in the handler by a drop pass beside the person's pairing (admit-route.ts); it starts no
    // turn, and lands as a message in its sender's thread (2026-11-27). The sending side, for `sandboxes send` on the
    // agent's PATH. The old inbox, which nothing files into since: each drop shown to the people it names and to
    // maintainers, the handler cutting the list.
    "POST /account/drop": { auth: "door", control: "never", lane: "bulk" },
    "POST /account/drops": { agent: true, control: "never" },
    "GET /account/inbox": { floor: "viewer", agent: true, control: "never" },
    "GET /account/inbox/{id}": { floor: "viewer", agent: true, control: "never" },
    "GET /account/inbox/{id}/files": { floor: "viewer", agent: true, control: "never", lane: "bulk" },
    "POST /account/inbox/{id}/take": { floor: "collaborator", agent: true, control: "never" },
    "DELETE /account/inbox/{id}": { floor: "collaborator", agent: true, control: "never" },
    // Routing as a person, a read: another sandbox the person is in reading the conversations and records they may read
    // here, admitted in the handler by a read pass beside their pairing. None can change anything; diagnostics are a
    // maintainer's, as this sandbox's own logs are.
    "GET /account/read/agents": { auth: "door", control: "never" },
    "GET /account/read/agents/{handle}": { auth: "door", control: "never" },
    "GET /account/read/agents/{handle}/bundle": { auth: "door", control: "never" },
    "POST /account/read/diagnostics": { auth: "door", control: "never" },
    // The link doors, called by the asking sandbox's daemon: each checks the link token itself (x-intentic-link) and
    // reaches only the conversations that link opened, which is the whole of a link's reach.
    "GET /link": { auth: "door", control: "never" },
    "POST /link/conversations": { auth: "door", control: "never" },
    "GET /link/conversations/{id}": { auth: "door", control: "never" },
    "POST /link/conversations/{id}/messages": { auth: "door", control: "never" },
    "POST /link/conversations/{id}/answer": { auth: "door", control: "never" },
    "POST /link/conversations/{id}/stop": { auth: "door", control: "never" },
    // A link's records doors (schemas/links.ts `records`): the asking sandbox reading this one's conversations, logs and
    // diagnostics without starting a turn. Each checks the link token itself and answers only while the link's terms
    // share records; none can change anything.
    "GET /link/records/fleet": { auth: "door", control: "never" },
    "GET /link/records/fleet/{handle}": { auth: "door", control: "never" },
    "GET /link/records/fleet/{handle}/bundle": { auth: "door", control: "never" },
    "POST /link/records/diagnostics": { auth: "door", control: "never" },
    // A link's operating doors (schemas/links.ts `operate`): the asking sandbox running commands and reading and writing
    // files here as this sandbox's owner does in their own terminal. Each checks the link token itself and answers only
    // while the link's terms allow operating; a command is followed by reading it again, and only the link that started
    // it reads or stops it.
    "POST /link/operate/exec": { auth: "door", control: "never" },
    "GET /link/operate/exec/{id}": { auth: "door", control: "never" },
    "POST /link/operate/exec/{id}/stop": { auth: "door", control: "never" },
    "POST /link/operate/read": { auth: "door", control: "never" },
    "POST /link/operate/write": { auth: "door", control: "never" },
    // SANDBOX-TO-SANDBOX (schemas/s2s.ts). The doors another daemon calls: this one's
    // public identity (no credential: answering at all says it speaks s2s/1), the inbox each signed envelope is admitted
    // at, call sessions and calls, and the one-time upgrades an existing link, route pairing or report pass vouches for.
    "GET /s2s/identity": { auth: "door", control: "never" },
    // (2026-12-01) The directory card (schemas/s2s-directory.ts): this sandbox's signed word about itself, answered to
    // anyone while it is listed and 404 while not, so a reader of a directory checks a card at its own address.
    "GET /s2s/card": { auth: "door", control: "never" },
    "POST /s2s/inbox": { auth: "door", control: "never", lane: "bulk" },
    "POST /s2s/session": { auth: "door", control: "never" },
    "POST /s2s/call/{method}": { auth: "door", control: "never" },
    "POST /link/upgrade": { auth: "door", control: "never" },
    "POST /account/pairings/upgrade": { auth: "door", control: "never" },
    "POST /account/contact-bootstrap": { auth: "door", control: "never" },
    // This sandbox's identity: its own domains and their checks, rotation, and the recovery key, which is the owner's alone.
    "GET /s2s/me": { floor: "maintainer", control: "never" },
    "POST /s2s/me/domains": { panel: false, control: "never" },
    "DELETE /s2s/me/domains/{domain}": { panel: false, control: "never" },
    "POST /s2s/me/domains/{domain}/check": { control: "never" },
    "POST /s2s/me/rotate": { panel: false, control: "never" },
    "POST /s2s/me/recovery": { floor: "owner", panel: false, control: "never" },
    "POST /s2s/me/recover": { floor: "owner", panel: false, control: "never" },
    // (2026-11-28) Attestations: what other sandboxes vouched for and this one carries in its document, listed, added from
    // the contact's message and removed by the owner or a maintainer; asking a contact to vouch for this sandbox, and
    // vouching for one, both the sandbox speaking as itself. No agent token: an agent never signs or adds one.
    "GET /s2s/me/attestations": { floor: "maintainer", control: "never" },
    "POST /s2s/me/attestations": { panel: false, control: "never" },
    "DELETE /s2s/me/attestations/{id}": { panel: false, control: "never" },
    "POST /s2s/me/attestations/ask": { panel: false, control: "never" },
    "POST /s2s/attestations/issue": { panel: false, control: "never" },
    // (2026-12-01) The directory: whether this sandbox is listed and what its card says, the owner's or a maintainer's,
    // since listing publishes it; and a search of the platform's directory, each card checked at its own address, for
    // anyone who may make a contact request and for the `messages` command (`contacts find`) with its turn proof.
    "GET /s2s/me/listing": { floor: "maintainer", control: "never" },
    "PUT /s2s/me/listing": { panel: false, control: "never" },
    "GET /s2s/directory": { floor: "viewer", agent: true, control: "never" },
    // Contacts: a sandbox-scoped one is the owner's or a maintainer's to make, accept, re-grant and block. A person-scoped
    // one is that person's own (a viewer's too), so listing, pairing back, removing and trusting a new key floor at the
    // viewer and the handler holds a person to their own. `paired` first: it would otherwise read as a contact's id. The
    // `messages` command lists the contacts and the outbox with its turn proof: the handler cuts both to the contacts that
    // turn may use, as it cuts a person's to their own.
    "GET /s2s/contacts": { floor: "viewer", agent: true, control: "never" },
    "POST /s2s/contacts/paired": { floor: "viewer", panel: false, control: "never" },
    "POST /s2s/contacts": { panel: false, control: "never" },
    "POST /s2s/contacts/{id}": { panel: false, control: "never" },
    "DELETE /s2s/contacts/{id}": { floor: "viewer", panel: false, control: "never" },
    "POST /s2s/contacts/{id}/accept": { panel: false, control: "never" },
    "POST /s2s/contacts/{id}/block": { panel: false, control: "never" },
    "POST /s2s/contacts/{id}/trust-key": { floor: "viewer", panel: false, control: "never" },
    // The tasks contacts handed this sandbox (cut to the contacts the reader may use), and the owner's or a maintainer's
    // Allow or Decline for one that waits on them: what a link's task waiting on Access ▸ Programs was.
    "GET /s2s/tasks": { control: "never" },
    "POST /s2s/contacts/{id}/tasks/{request}": { panel: false, control: "never" },
    // A task this sandbox handed a contact, its live status asked of that contact (`task.watch`), for whoever may use the
    // contact (the handler holds a person to their own, as the contacts' list does).
    "GET /s2s/contacts/{id}/tasks/{request}/watch": { floor: "viewer", control: "never" },
    "GET /s2s/outbox": { floor: "viewer", agent: true, control: "never" },
    // A signed-in person's side: pairing with a sandbox they are also in, and the inbox, each thread shown to the people it
    // is for and to maintainers (the handler cuts the list); the `messages` command reads and sends with its turn proof.
    // Taking files writes into the workspace, so it is the collaborator's.
    "POST /s2s/pairings": { floor: "viewer", panel: false, control: "never" },
    "GET /s2s/threads": { floor: "viewer", agent: true, control: "never" },
    "GET /s2s/threads/{id}": { floor: "viewer", agent: true, control: "never" },
    "DELETE /s2s/threads/{id}": { floor: "viewer", control: "never" },
    "POST /s2s/threads/{id}/read": { floor: "viewer", control: "never" },
    "POST /s2s/messages": { floor: "viewer", agent: true, control: "never" },
    "GET /s2s/messages/{id}/files/{name}": { floor: "viewer", agent: true, control: "never", lane: "bulk" },
    "POST /s2s/messages/{id}/take": { floor: "collaborator", agent: true, control: "never" },
    "POST /system/control/tokens": { panel: false, control: "never" },
    "GET /system/control/tokens": { floor: "maintainer", panel: false, control: "never" },
    "DELETE /system/control/tokens/{id}": { panel: false, control: "never" },
    // One's own passkeys are identity, like staying signed in; the policy and recovery codes are the owner's own door, so
    // they stay ownership's whoever else runs the sandbox.
    "GET /system/passkeys": { guest: true, panel: false, control: "never" },
    "POST /system/passkeys/register/options": { floor: "viewer", guest: true, enrolment: true, panel: false, control: "never" },
    "POST /system/passkeys/register": { floor: "viewer", guest: true, enrolment: true, panel: false, control: "never" },
    // The assertion has no bearer yet, since it is how one is minted.
    "POST /system/passkeys/assert/options": { auth: "door", beforeBoot: true, control: "never" },
    "POST /system/passkeys/assert": { auth: "door", beforeBoot: true, control: "never" },
    "POST /system/passkeys/policy": { floor: "owner", panel: false, control: "never" },
    "POST /system/passkeys/recovery": { floor: "owner", panel: false, control: "never" },
    // One's own passkey; the handler holds another member's to whoever runs people and access, and the owner's to the owner.
    "DELETE /system/passkeys/{id}": { floor: "viewer", guest: true, panel: false, control: "never" },
    // Checks its own bearer, since the require-passkey policy would otherwise hold out the owner it exists for.
    "POST /system/session/recover": { auth: "door", beforeBoot: true, control: "never" },
    "POST /system/sessions/revoke": { panel: false, control: "never" },
    // Stays repeatable after a partial attempt; the handler does its own owner check.
    "POST /system/access/disable": { auth: "door", control: "never" },
    // The desktop-sync agent: redeems a one-time pairing, and later revokes with its own token.
    "POST /system/authorized-key": { auth: "door", control: "never" },
    "GET /system/sync": { control: "never" },
    // The sync agent's own machine report, the daemon's only view of SYNC_DIR.
    "POST /system/sync/report": { sync: "poll", control: "never" },
    // The workspace's change signal (devices.ts SyncChangesSchema): a long poll the sync agent holds open, so the request
    // timer leaves it out, and like the byte pipe no check-in; the ports poll beside it is the heartbeat.
    "GET /system/sync/changes": { sync: "pipe", control: "never", stream: true },
    "DELETE /system/authorized-key": { auth: "door", control: "never" },
    // The owner revoking one machine is no door: it goes through the session middleware.
    "DELETE /system/authorized-key/{machine}": { panel: false, control: "never" },
} as const satisfies Readonly<Record<`${"GET" | "POST" | "PUT" | "DELETE" | "ALL"} /${string}`, RouteMeta>>;

export type RawRouteKey = keyof typeof RAW_ROUTES;

// The raw routes the daemon registers itself: every one but those netd answers before a request reaches the daemon.
export type DaemonRawRouteKey = { [K in RawRouteKey]: (typeof RAW_ROUTES)[K] extends { readonly netd: true } ? never : K }[RawRouteKey];

// A raw route's path, for a caller that builds a URL to it rather than registering it.
export const rawRoutePath = (key: RawRouteKey): string => key.slice(key.indexOf(" ") + 1);

// The `{param}` values a raw route's path needs, by name; an empty record for a route with none.
export type RawRouteParams<Key extends RawRouteKey> = Readonly<Record<RoutePathParams<Key>, string>>;

// The path to call a raw route at: its template with every `{param}` filled and encoded as one segment. The one place a
// caller outside the daemon spells a raw route, so a path that moves in the table moves for every caller.
export const rawRouteUrl = <Key extends RawRouteKey>(
    key: Key,
    ...[params]: [RoutePathParams<Key>] extends [never] ? [] : [params: RawRouteParams<Key>]
): string => fillRoutePath(rawRoutePath(key), params);

// The table as routes of their own, each named by its key, in registration order.
export const RAW_ROUTE_LIST: readonly (ContractRoute & { readonly name: RawRouteKey })[] = (Object.keys(RAW_ROUTES) as RawRouteKey[]).map((name) => ({
    name,
    method: name.slice(0, name.indexOf(" ")),
    path: rawRoutePath(name),
    meta: RAW_ROUTES[name],
}));
