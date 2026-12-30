import type { Environment, EnvironmentContents } from "@intentic/sandbox-contract/schemas/environment";
import type { LocalModelFitResponse } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import type { PanelSummary } from "@intentic/sandbox-contract/schemas/panels";
import type { UsageRollupRow } from "@intentic/sandbox-contract/schemas/providers/usage";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { LOCAL_DECISION_MODELS, LOCAL_DECISION_WINDOW } from "@intentic/sandbox-contract/models/endpoints/local-decision-models";
import { LOCAL_MODEL_KV_BYTES_PER_TOKEN, LOCAL_MODEL_WINDOWS, LOCAL_MODELS } from "@intentic/sandbox-contract/schemas/capabilities";
import { deskEdition, freshEdition } from "../mode";
import { demoState } from "../states";
import { DESK_REPOS } from "./desk";
import { linkCapabilities } from "./devices";
import { ruledPhones } from "./phones/phoneRules";

// The installed extensions moved to daemon/extensionList.ts, beside their lifecycle; the bundle route still reads here.
export { vendoredBundle } from "../daemon/extensions/extensionList";

// acme-shop's workspace furniture: what it's made of, what it's wired to, the extensions supplying that wiring, and the
// Usage tab's spend ledger. Connector entries are the real manifests from `_extensions/`, minus credential guides.

const day = (now: number, back: number): string => new Date(now - back * 86_400_000).toISOString().slice(0, 10);

// Facts every extension's `detect()` runs over, deciding which rail tiles show. `running` is false for both until the
// visitor starts one (daemon/panelRuns.ts joins that in).
export const demoPanels = (): PanelSummary[] => (freshEdition ? [] : deskEdition ? DESK_REPOS.map((repo) => ({ ...NO_PANEL, repo })) : CODE_PANELS);

// A folder of documents: nothing to run, nothing to publish, no stories and no docs set. Every tile that keys on these
// stays off the desk's rail.
const NO_PANEL: Omit<PanelSummary, "repo"> = {
    hasPanel: false,
    running: false,
    installed: false,
    healthy: false,
    servers: [],
    directoryUi: false,
    monorepo: false,
    tests: false,
    userStories: false,
    docs: false,
};

const CODE_PANELS: PanelSummary[] = [
    {
        repo: `web`,
        hasPanel: true,
        start: { from: `dev`, command: `pnpm dev` },
        running: false,
        // Tree already installed; Start would promise seconds, not a fresh install.
        installed: true,
        healthy: false,
        servers: [],
        directoryUi: false,
        monorepo: false,
        tests: false,
        userStories: true,
        // Set is published (fixture/docs.ts); `api`'s below is only staged.
        docs: true,
    },
    // The workspace root, listed because its .intentic/run.json (fixture/workspace.ts ROOT_RUN_JSON) declares targets
    // that run in the sandbox, each one of its apps; as the daemon lists the root, with no folder's facts of its own.
    {
        repo: `root`,
        hasPanel: false,
        sandboxTargets: true,
        running: false,
        installed: true,
        healthy: false,
        servers: [],
        directoryUi: false,
        monorepo: false,
        tests: false,
        userStories: false,
        docs: false,
    },
    {
        repo: `api`,
        hasPanel: false,
        running: false,
        installed: true,
        healthy: false,
        servers: [],
        directoryUi: false,
        monorepo: false,
        tests: false,
        userStories: true,
        docs: false,
    },
];

// One capability per system the agents operate. `config` is the secret-stripped echo the daemon returns; `secrets`
// names the stripped keys so a form can show dots for them.
export const demoCapabilities = (): CapabilitySummary[] => [
    ...linkCapabilities,
    // A phone added and never paired, so its row offers Connect and the pairing dialog draws its QR code (it shows
    // only where the phones extension is switched on).
    {
        id: `pixel`,
        kind: `phone`,
        status: { state: `pending`, detail: `click Connect and scan the code with that phone's camera` },
        config: {
            platform: `android`,
            screen: `on`,
            control: `on`,
            files: `on`,
            write: `off`,
            notifications: `off`,
            apps: `on`,
            destructive: `off`,
            remoteView: `off`,
            remoteControl: `off`,
            confirm: `sensitive`,
        },
        secrets: [],
    },
    // The phones that hold rules, each a card of its own (fixture/phones/phoneRules.ts); one lets people see and use its
    // screen (phoneScreen.ts).
    ...ruledPhones().map((phone): CapabilitySummary => ({
        id: phone.id,
        kind: `phone`,
        status: { state: `active` },
        config: {
            platform: `android`,
            screen: `off`,
            control: `off`,
            files: `off`,
            write: `off`,
            notifications: `off`,
            apps: `off`,
            debug: `off`,
            destructive: `off`,
            remoteView: phone.id === `pixel-9a` ? `on` : `off`,
            remoteControl: phone.id === `pixel-9a` ? `on` : `off`,
            confirm: `sensitive`,
        },
        secrets: [],
    })),
    { id: `github`, kind: `cli`, status: { state: `active` }, config: { provider: `github`, git: `on` }, secrets: [`token`] },
    {
        id: `postgres`,
        kind: `cli`,
        status: { state: `active` },
        config: { provider: `postgres`, host: `db.acme.internal`, port: `5432`, user: `acme_app`, database: `acme_shop` },
        secrets: [`password`],
    },
    {
        id: `sentry`,
        kind: `cli`,
        status: { state: `active` },
        config: { provider: `sentry`, url: `https://sentry.io`, org: `acme` },
        secrets: [`token`],
    },
    { id: `discord`, kind: `cli`, status: { state: `active` }, config: { provider: `discord`, guild: `acme` }, secrets: [`token`] },
    { id: `stripe`, kind: `cli`, status: { state: `active` }, config: { provider: `stripe` }, secrets: [`apiKey`] },
    { id: `docker`, kind: `docker`, status: { state: `active` }, config: {}, secrets: [] },
    // The owner's PC (fixture/devices.ts), admitted to run commands and manage its sandboxes: the two switches every
    // button on its Devices page is gated on, so the demo draws the page as the owner sees it rather than as a refusal.
    {
        id: `ada-pc`,
        kind: `device`,
        status: { state: `active` },
        // People may see its screen and open terminals there, but not drive it: the Devices page shows both states.
        config: {
            platform: `windows`,
            shell: `on`,
            sandboxes: `on`,
            write: `off`,
            screen: `off`,
            control: `off`,
            destructive: `off`,
            // Running as administrator too, so its card shows both of the guardrails' answers it can set for itself.
            admin: `on`,
            remoteView: `on`,
            remoteControl: `off`,
            remoteTerminal: `on`,
            // The sandbox may hear what it plays but not its microphone: the Sound section shows both (audio.handler.ts).
            hearOutput: `on`,
            hearMic: `off`,
            // And see through its cameras (camera.handler.ts).
            seeCamera: `on`,
        },
        secrets: [],
    },
    // The build server's card, with its camera switch left off: the Camera section shows a camera the sandbox may not see
    // (daemon/camera/camera.handler.ts), and this form is where the switch turns on.
    { id: `build-box`, kind: `device`, status: { state: `active` }, config: { platform: `linux`, seeCamera: `off` }, secrets: [] },
    // The brand's identity and the X account born in its browser, which Owen's role carries: the map threads the three.
    { id: `brand`, kind: `identity`, status: { state: `active` }, config: { email: `brand@acme.dev`, openAccounts: `on`, hasPassword: true }, secrets: [] },
    { id: `x-brand`, kind: `browser`, status: { state: `active` }, config: { platform: `x`, identity: `brand`, username: `acmeshop` }, secrets: [] },
    { id: `reddit`, kind: `browser`, status: { state: `pending`, detail: `sign in once in its browser` }, config: { platform: `reddit` }, secrets: [] },
    // The accounts the team's roles speak through (daemon/extensions/roles.ts), on sites with no card of their own: each is
    // a browser session on the site's address.
    { id: `linkedin`, kind: `browser`, status: { state: `active` }, config: { platform: `website`, homeUrl: `https://www.linkedin.com/feed/`, identity: `brand` }, secrets: [] },
    { id: `gmail-support`, kind: `browser`, status: { state: `active` }, config: { platform: `website`, homeUrl: `https://mail.google.com/`, username: `support@acme.dev` }, secrets: [] },
    { id: `intercom`, kind: `browser`, status: { state: `active` }, config: { platform: `website`, homeUrl: `https://app.intercom.com/` }, secrets: [] },
    { id: `stripe-ops`, kind: `browser`, status: { state: `active` }, config: { platform: `website`, homeUrl: `https://dashboard.stripe.com/` }, secrets: [] },
    { id: `github-ops`, kind: `browser`, status: { state: `active` }, config: { platform: `website`, homeUrl: `https://github.com/` }, secrets: [] },
    {
        id: `ops-box`,
        kind: `ssh`,
        status: { state: `active` },
        config: { auth: `key`, host: `ops.acme.dev`, port: 22, user: `deploy` },
        secrets: [`key`],
    },
];

// A believable laptop for the connect view's local lane: 32 GB, a browser and an IDE holding a quarter of it, nothing
// downloaded yet. Priced with the daemon's own arithmetic rather than typed numbers, so the demo cannot show a machine
// the real fit route would size differently.
const DEMO_MEMORY_BYTES = 32 * 1024 * 1024 * 1024;
const DEMO_RUNTIME_BYTES = 1_000_000_000;
const DEMO_BUDGET_BYTES = Math.round(DEMO_MEMORY_BYTES * 0.8);
// The room a model may take at full speed: what the offers are sized against, as the daemon sizes them.
const DEMO_FULL_SPEED_BYTES = 24 * 1024 * 1024 * 1024;
const DEMO_SHORT_BYTES = 4 * 1024 * 1024 * 1024;
const demoTotal = (weightsBytes: number, tokens: number): number => weightsBytes + tokens * LOCAL_MODEL_KV_BYTES_PER_TOKEN + DEMO_RUNTIME_BYTES;

// Flipped by the connect view's own prefetch press: the demo has no download, but "started, halfway" is the state the
// lane has the most to draw, and a fixture that stayed idle would hide the progress line and its Stop.
let demoPrefetching = false;
export const demoStartPrefetch = (start: boolean): LocalModelFitResponse["prefetch"] => {
    demoPrefetching = start;
    return demoLocalModelFit().prefetch;
};

/** `short` is the same laptop with nearly all of its memory taken: room for a decision model and none for a chat. */
export const demoLocalModelFit = ({ short = false }: { short?: boolean } = {}): LocalModelFitResponse => {
    const instant = LOCAL_MODELS.find((choice) => choice.tier === `instant`)!;
    const room = short ? DEMO_SHORT_BYTES : DEMO_FULL_SPEED_BYTES;
    const best = LOCAL_MODELS.findLast((choice) => choice.tier === `work` && demoTotal(choice.weightsBytes, 65_536) <= room);
    return {
        memoryBytes: DEMO_MEMORY_BYTES,
        memoryCapped: false,
        budgetBytes: DEMO_BUDGET_BYTES,
        fullSpeedBytes: room,
        serverReady: true,
        options: LOCAL_MODELS.map((choice) => ({
            model: choice.id,
            label: choice.label,
            tier: choice.tier,
            weightsBytes: choice.weightsBytes,
            held: false,
            windows: LOCAL_MODEL_WINDOWS.map(Number).map((tokens) => ({
                tokens,
                totalBytes: demoTotal(choice.weightsBytes, tokens),
                fits: demoTotal(choice.weightsBytes, tokens) <= DEMO_BUDGET_BYTES,
                fullSpeed: demoTotal(choice.weightsBytes, tokens) <= room,
            })),
        })),
        ...(best === undefined ? {} : { best: { model: best.id, context: `65536` } }),
        decisions: LOCAL_DECISION_MODELS.map((choice) => {
            const totalBytes = demoTotal(choice.weightsBytes, LOCAL_DECISION_WINDOW);
            return {
                model: choice.id,
                label: choice.label,
                weightsBytes: choice.weightsBytes,
                held: false,
                totalBytes,
                fits: totalBytes <= DEMO_BUDGET_BYTES,
                fullSpeed: totalBytes <= room,
                licence: choice.licence,
            };
        }),
        prefetch: demoPrefetching
            ? { model: instant.id, state: `downloading`, receivedBytes: Math.round(instant.weightsBytes * 0.4), totalBytes: instant.weightsBytes }
            : { model: instant.id, state: `idle`, receivedBytes: 0, totalBytes: 0 },
    };
};

// Applied is what the container was built from; the proposal awaits owner approval, never the agent's.
const APPLIED_OVERLAY = `# intentic:custom: approved 3 days ago
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client-16 \\
 && rm -rf /var/lib/apt/lists/*

# The e2e suite the release agent runs before it lands anything.
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
RUN pnpm dlx playwright@1.56 install --with-deps chromium
`;

// Blocks the visitor took out in this tab (POST /environment/remove): gone from Contents, the waiting proposal with its
// own block, and the custom section's hash moved, which is what makes the card re-read Contents.
const removedBlocks = new Set<string>();
export const removeDemoBlock = (block: string): boolean => {
    const known = environmentContents().items.some((item) => item.block === block) && !removedBlocks.has(block);
    if (known) {
        removedBlocks.add(block);
    }
    return known;
};

// `proposal: false` is a quiet recording's environment (mode.ts `demoQuiet`): nothing waiting on the owner, so the
// sandbox's switcher carries no mark for it.
export const demoEnvironment = ({ proposal = true }: { proposal?: boolean } = {}): Environment => withRuntimeInstalls(proposal, {
    // The container ada-pc reports this sandbox as (fixture/devices.ts), so its rebuild and apply are buttons there.
    container: `intentic-sandbox-sandbox`,
    approved: { content: APPLIED_OVERLAY, hash: `sha256:1f4c9ab2` },
    custom: { content: APPLIED_OVERLAY, hash: [`sha256:1f4c9ab2`, ...[...removedBlocks].sort()].join(`-`) },
    appliedHash: `sha256:1f4c9ab2`,
    ...(proposal && !removedBlocks.has(`imagemagick`)
        ? {
              proposal: {
                  hash: `sha256:8b07de54`,
                  content: `${APPLIED_OVERLAY}
# Proposed by the agent while wiring product images on the checkout page.
RUN apt-get update && apt-get install -y --no-install-recommends imagemagick \\
 && rm -rf /var/lib/apt/lists/*
`,
              },
          }
        : {}),
});

// A quiet recording asks nothing of the owner, so its card carries no runtime installs either.
const withRuntimeInstalls = (shown: boolean, environment: Environment): Environment => {
    if (shown) {
        environment.recurring = DEMO_RUNTIME_INSTALLS;
    }
    return environment;
};

// What sessions keep installing that the image lacks, one of each kind of answer and of advice: a step that follows
// from the package name and is worth keeping, one that takes judgement, a scratch-folder spike a rebuild cleared, a tool
// a repo script installs by itself, a batch one command installed for a project's own image, and one nobody has
// installed in weeks (folded away). The advice is what the daemon would say of each (install-advice.ts).
const HOUR = 60 * 60_000;
const ENCODER_BATCH = `DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends meson ninja-build libpixman-1-dev`;
const DEMO_RUNTIME_INSTALLS: NonNullable<Environment[`recurring`]> = [
    {
        tool: `tsx`,
        kind: `npm`,
        sessions: 3,
        sessionIds: [`cnv_triage_am`, `wf-a3f19c22-review-perf`, `cnv_busy_draft_deploy`],
        sessionTitles: { cnv_triage_am: `Triage the morning's checkout errors`, "wf-a3f19c22-review-perf": `Review: product page performance` },
        commands: [`npm install -g tsx`, `cd web && npm i -g tsx@4.19.2 && tsx scripts/seed.ts`],
        lastAt: Date.now() - 3 * HOUR,
        live: true,
        step: `RUN --mount=type=cache,target=/root/.npm \\\n    npm install -g tsx`,
        advice: { verdict: `add`, reason: `recurring` },
    },
    {
        tool: `zizmor`,
        kind: `pip`,
        sessions: 2,
        sessionIds: [`wf-a3f19c22-review-security`, `cnv_uptime_blip`],
        commands: [`pip install --quiet zizmor 2>&1 | tail -3`],
        lastAt: Date.now() - 26 * HOUR,
        live: true,
        advice: { verdict: `add`, reason: `recurring` },
    },
    {
        tool: `cargo-zigbuild`,
        kind: `cargo`,
        sessions: 2,
        sessionIds: [`cnv_release_cli`, `cnv_busy_draft_deploy`],
        sessionTitles: { cnv_release_cli: `Cut the 2.4 release of the shop CLI` },
        commands: [`cd cli && ./scripts/build-release.sh linux-musl 2>&1 | tail -5`],
        lastAt: Date.now() - 13 * HOUR,
        live: false,
        step: `RUN cargo install --locked cargo-zigbuild`,
        advice: { verdict: `dismiss`, reason: `repo-script`, path: `cli/scripts/build-release.sh` },
    },
    {
        tool: `@opencode/cli`,
        kind: `npm`,
        sessions: 2,
        sessionIds: [`keen-anchor-eq06`, `fix-intentic-h4r6ide_41`],
        commands: [
            `cd /tmp && npm install -g --prefix /tmp/oc2spike/gtest --no-audit --no-fund @opencode/cli@2.0.26 >/dev/null 2>&1`,
            `npm install --global --prefix /tmp/intentic-opencode-global --foreground-scripts @opencode/cli@2.1.4`,
        ],
        lastAt: Date.now() - 2 * 24 * HOUR,
        live: false,
        step: `RUN --mount=type=cache,target=/root/.npm \\\n    npm install -g @opencode/cli`,
        advice: { verdict: `wait`, reason: `gone` },
    },
    ...[`meson`, `ninja-build`, `libpixman-1-dev`].map((tool) => ({
        tool,
        kind: `apt` as const,
        sessions: 2,
        sessionIds: [`cnv_thumbnailer`, `cnv_triage_am`],
        sessionTitles: { cnv_thumbnailer: `Build the image thumbnailer locally`, cnv_triage_am: `Triage the morning's checkout errors` },
        commands: [ENCODER_BATCH],
        lastAt: Date.now() - 4 * 24 * HOUR,
        live: true,
        step: `RUN apt-get update \\\n    && apt-get install -y --no-install-recommends ${tool}`,
        advice: { verdict: `dismiss` as const, reason: `project-image` as const, path: `services/thumbnailer/Dockerfile` },
        group: `meson`,
    })),
    {
        tool: `valgrind`,
        kind: `apt`,
        sessions: 2,
        sessionIds: [`cnv_uptime_blip`, `keen-anchor-eq06`],
        commands: [`(apt-get update && apt-get install -y --no-install-recommends valgrind) >/tmp/apt.log 2>&1`],
        lastAt: Date.now() - 40 * 24 * HOUR,
        live: false,
        step: `RUN apt-get update \\\n    && apt-get install -y --no-install-recommends valgrind`,
        advice: { verdict: `dismiss`, reason: `unused` },
        stale: true,
    },
];

// Same environment as contents (what the sandbox has, not how it was built); every row state is represented. Versions
// are real tool output, not round numbers. `settled` is a quiet recording's (mode.ts `demoQuiet`): only what is
// installed and running, nothing waiting on an approval or a rebuild.
export const demoEnvironmentContents = ({ settled = false }: { settled?: boolean } = {}): EnvironmentContents => {
    const items = environmentContents().items.filter((item) => item.block === undefined || !removedBlocks.has(item.block));
    return { items: settled ? items.filter((item) => item.state === `active`) : items };
};

const environmentContents = (): EnvironmentContents => ({
    items: [
        {
            id: `custom:postgresql-client`,
            name: `Postgresql client`,
            origin: `custom`,
            state: `active`,
            tools: [{ name: `psql`, version: `16.4` }],
            purpose: `Reads the production replica directly, so a schema question is a query rather than a guess.`,
            detail:
                `Reads the production replica directly, so a schema question is a query rather than a guess.\n\n` +
                `Pinned to 16 to match the managed database: a newer client warns on every connect and its \\copy output drifts ` +
                `from what the runbooks show.`,
            commands: `RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client-16 \\\n && rm -rf /var/lib/apt/lists/*`,
            block: `postgresql-client`,
        },
        {
            id: `custom:playwright`,
            name: `Playwright`,
            origin: `custom`,
            state: `active`,
            tools: [
                { name: `playwright`, version: `1.56.2` },
                { name: `chromium`, version: `140.0.7339` },
                { name: `node`, version: `26.15.1` },
                { name: `xvfb-run` },
            ],
            extras: 34,
            purpose: `Runs the end-to-end suite the release agent goes through before it lands anything.`,
            detail:
                `Runs the end-to-end suite the release agent goes through before it lands anything.\n\n` +
                `Headed under a virtual display rather than headless: the headless shell is fingerprinted and blocked by the ` +
                `checkout provider's bot protection, so a headless run fails on the one journey that matters most.`,
            commands: `ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright\nRUN pnpm dlx playwright@1.56 install --with-deps chromium`,
            block: `playwright`,
        },
        {
            id: `custom:imagemagick`,
            name: `Imagemagick`,
            origin: `custom`,
            state: `awaiting-approval`,
            tools: [],
            purpose: `Resizes and re-encodes the product images the checkout page serves.`,
            detail:
                `Resizes and re-encodes the product images the checkout page serves. The uploads arrive as 4000px JPEGs and the page wants three widths of WebP, which nothing in this sandbox can ` +
                `currently produce.`,
            commands: `RUN apt-get update && apt-get install -y --no-install-recommends imagemagick \\\n && rm -rf /var/lib/apt/lists/*`,
            block: `imagemagick`,
        },
        {
            id: `capability:whisper`,
            name: `Whisper`,
            origin: `capability`,
            originLabel: `discord capability`,
            state: `after-rebuild`,
            tools: [],
            purpose: `Turns voice-channel audio into text on this machine, without sending it anywhere.`,
            detail: `Turns voice-channel audio into text on this machine, without sending it anywhere. Built from source and pinned to v1.9.4, so a transcript made today can be reproduced next year.`,
            commands: `RUN git clone --depth 1 --branch v1.9.4 https://github.com/ggml-org/whisper.cpp /tmp/whisper.cpp \\\n    && cmake --build /tmp/whisper.cpp/build -j --target whisper-cli`,
        },
        {
            id: `capability:docker`,
            name: `Docker`,
            origin: `capability`,
            originLabel: `docker capability`,
            state: `active`,
            tools: [
                { name: `docker`, version: `27.3.1` },
                { name: `containerd`, version: `1.7.22` },
            ],
            purpose: `Builds and runs containers inside the sandbox, for the compose stack the shop's API needs.`,
        },
        {
            id: `base:node`,
            name: `Node.js`,
            origin: `base`,
            state: `active`,
            tools: [{ name: `node`, version: `26.15.1` }],
            purpose: `The runtime everything JavaScript in here runs on.`,
        },
        {
            id: `base:pnpm`,
            name: `pnpm`,
            origin: `base`,
            state: `active`,
            tools: [{ name: `pnpm`, version: `12.10.1` }],
            purpose: `Installs and runs workspace packages.`,
        },
        {
            id: `base:git`,
            name: `Git`,
            origin: `base`,
            state: `active`,
            tools: [{ name: `git`, version: `2.47.3` }],
            purpose: `Every repo in the workspace is a real git repo.`,
        },
        {
            id: `base:python3`,
            name: `Python`,
            origin: `base`,
            state: `active`,
            tools: [{ name: `python3`, version: `3.13.5` }],
            purpose: `Scripting, plus anything reached for with pip inside a virtual environment.`,
        },
        {
            id: `base:rg`,
            name: `ripgrep`,
            origin: `base`,
            state: `active`,
            tools: [{ name: `rg`, version: `15.2.0` }],
            purpose: `Fast text search across the workspace, and the engine behind code search.`,
        },
        {
            id: `base:jq`,
            name: `jq`,
            origin: `base`,
            state: `active`,
            tools: [{ name: `jq`, version: `1.8.2` }],
            purpose: `Reads and rewrites JSON on the command line.`,
        },
        {
            id: `base:sqlite3`,
            name: `SQLite`,
            origin: `base`,
            state: `active`,
            tools: [{ name: `sqlite3`, version: `3.46.1` }],
            purpose: `Opens and queries a local database file.`,
        },
        {
            id: `base:cloudflared`,
            name: `cloudflared`,
            origin: `base`,
            state: `active`,
            tools: [{ name: `cloudflared`, version: `2026.10.0` }],
            purpose: `Puts a local port on a public URL.`,
        },
    ],
});

// Spend ledger the Usage tab projects: two providers, two accounts, the models the fleet actually runs. Four months of
// it, so every range but All time is full and the previous-period deltas have a baseline; quiet Sundays and a few days
// off, so the activity map has gaps and its streaks something to count. Each model's spend is
// shared among the board's agents that run it (`agentsFor`), the first-listed taking the biggest share, so Cost by agent
// names the work and reads differently from Cost by model beside it; a model no agent on the board runs stays unbooked.
const DEMO_LEDGER_DAYS = 120;
interface LedgerShape extends Pick<UsageRollupRow, "provider" | "account" | "model" | "harness" | "costKnown"> {
    readonly turns: number;
    readonly cost: number;
    readonly spentOn: Pick<UsageRollupRow, "job" | "extension">;
    /** The last days it ran on, every other one; absent for one that ran on every day the ledger holds. */
    readonly within?: number;
}
// What `?ledger=heavy` adds: a claude day in the hundreds, and seven others that are slivers beside it or unpriced.
const HEAVY_LEDGER: readonly LedgerShape[] = [
    { provider: `claude`, account: `ada@acme.dev`, model: `claude-opus-5-6`, harness: `claude-code`, turns: 9_800, cost: 560, spentOn: {} },
    { provider: `endpoint/qwen-3-8`, model: `qwen-3-8`, harness: `claude-code`, turns: 640, cost: 74, spentOn: {}, within: 17 },
    { provider: `kimi`, model: `kimi-k3`, harness: `claude-code`, turns: 420, cost: 52, spentOn: {}, within: 15 },
    { provider: `grok`, model: `grok-5`, harness: `native`, turns: 4, cost: 0.3, spentOn: {}, within: 9 },
    ...[`gemini`, `cursor`, `devin`].map((provider) => ({ provider, harness: `native` as const, turns: 12, cost: 0, costKnown: false, spentOn: {}, within: 21 })),
];
export const demoUsageRollup = (now: number, agentsFor: (model: string) => readonly string[] = () => []): UsageRollupRow[] => {
    const rows: UsageRollupRow[] = [];
    const heavy = demoState(`ledger`) === `heavy`;
    const shape: readonly LedgerShape[] = [
        ...(heavy ? HEAVY_LEDGER : []),
        { provider: `claude`, account: `ada@acme.dev`, model: `claude-sonnet-5`, harness: `claude-code`, turns: 14, cost: 2.9, spentOn: {} },
        { provider: `claude`, account: `ada@acme.dev`, model: `claude-opus-5`, harness: `claude-code`, turns: 4, cost: 3.4, spentOn: {} },
        // The sandbox's own helper job, and an extension's job: what Cost by job and a job's week on the Jobs page read.
        { provider: `claude`, account: `ada@acme.dev`, model: `claude-haiku-4-5-20251001`, harness: `claude-code`, turns: 9, cost: 0.28, spentOn: { job: `commit-message` } },
        {
            provider: `codex`,
            account: `chatgpt-ada`,
            model: `gpt-5.2-codex`,
            harness: `native`,
            turns: 6,
            cost: 1.1,
            spentOn: { job: `pipeline-fix`, extension: `intentic.pipelines` },
        },
    ];
    // A weekend dip, Sundays mostly off, a long weekend away, and a load that grows toward today; rows are per day ×
    // provider × account × model × agent.
    for (let back = DEMO_LEDGER_DAYS - 1; back >= 0; back -= 1) {
        const weekday = new Date(now - back * 86_400_000).getUTCDay();
        const away = (back >= 38 && back <= 41) || (weekday === 0 && back % 3 !== 0);
        const growth = 0.75 + (0.35 * (DEMO_LEDGER_DAYS - back)) / DEMO_LEDGER_DAYS;
        // The heavy ledger's last ten days run at nearly three times the rest, so its columns are as uneven as real ones.
        const surge = heavy && back < 10 ? 2.6 : 1;
        const load = away ? 0 : (weekday === 6 || weekday === 0 ? 0.2 : 0.7 + ((back * 37) % 60) / 100) * growth * surge;
        if (load === 0) {
            continue;
        }
        for (const row of shape) {
            if (row.within !== undefined && (back > row.within || back % 2 === 1)) {
                continue;
            }
            const agents = row.model === undefined ? [] : agentsFor(row.model);
            // Harmonic shares (1, 1/2, 1/3…), normalised: one undivided share when no agent runs the model.
            const weights = agents.length === 0 ? [1] : agents.map((_, index) => 1 / (index + 1));
            const total = weights.reduce((sum, weight) => sum + weight, 0);
            weights.forEach((weight, index) => {
                const share = (load * weight) / total;
                const turns = Math.max(1, Math.round(row.turns * share));
                const conversationId = agents[index];
                rows.push({
                    day: day(now, back),
                    provider: row.provider,
                    account: row.account,
                    model: row.model,
                    harness: row.harness,
                    ...(conversationId === undefined ? {} : { conversationId }),
                    ...row.spentOn,
                    turns,
                    inputTokens: turns * 21_400,
                    outputTokens: turns * 2_900,
                    cacheReadTokens: turns * 96_000,
                    cacheCreationTokens: turns * 12_000,
                    costUsd: Math.round(row.cost * share * 100) / 100,
                    ...(row.costKnown === undefined ? {} : { costKnown: row.costKnown }),
                    durationMs: turns * 42_000,
                });
            });
        }
    }
    return rows;
};
