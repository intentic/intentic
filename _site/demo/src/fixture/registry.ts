import type { Marketplace } from "@intentic/sandbox-contract/schemas/marketplace";
import pins from "../../vendor/extensions.json";
import { KNOWLEDGE } from "./notes";

// Registry for the Extensions page's Browse tab: stands in for the two JSON files a real daemon would clone and read.
// Built to show every state the surface distinguishes (installed, blocked but still listed, unpinnable), not a
// catalogue where everything is fine.

const sha = (seed: string): string => seed.repeat(40).slice(0, 40);
const securityReview = (repo: string, commit: string, path?: string) => ({
    sha: commit,
    url: `https://github.com/${repo}.git`,
    ...(path !== undefined ? { path } : {}),
    policy: `intentic-extension-security-v1`,
    reviewer: `intentic-agent-gate`,
    reviewedAt: `2026-07-28T09:14:00.000Z`,
    runId: `demo-security-review`,
    deterministic: {
        policy: `intentic-extension-deterministic-v1`,
        scanner: `trivy`,
        version: `0.72.0`,
        runId: `demo-deterministic-scan`,
    },
});

// Fixed timestamp, not computed: a 'last pushed' shouldn't drift with the visitor's clock.
const PUSHED = `2026-07-28T09:14:00.000Z`;

// The listed first-party extensions this workspace already runs (daemon/extensions/extensionList.ts), at the commit it
// runs them at. Browse leaves them out, and their one-line descriptions are what the Installed tab says of them, since
// those builds are from before a manifest could.
const running = (name: keyof typeof pins, category: string, icon: string, description: string): Marketplace[`plugins`][number] => ({
    name,
    kind: `extension`,
    trust: `listed`,
    admitted: true,
    category,
    description,
    version: `1.0.0`,
    icon,
    install: { url: `https://github.com/${pins[name].repo}.git`, ref: pins[name].sha },
    securityReview: securityReview(pins[name].repo, pins[name].sha),
    stars: 12,
    pushedAt: PUSHED,
    checks: { sha: pins[name].sha, manifest: `ok`, bundle: `ok` },
});

export const demoRegistry = (): Marketplace => ({
    name: `intentic registry`,
    plugins: [
        {
            name: `intentic.saldeo`,
            kind: `extension`,
            trust: `verified`,
            admitted: true,
            trustReason: `Read in full at this commit; backend calls only the two daemon routes it declares.`,
            description: `Match bank payments to open invoices in SaldeoSMART`,
            category: `connections`,
            version: `1.0.0`,
            icon: `credit-card`,
            install: { url: `https://github.com/radarsu/intentic-saldeo.git`, ref: sha(`709a31c87d49e50896f43a766f62e29b90283dab`) },
            securityReview: securityReview(`radarsu/intentic-saldeo`, sha(`709a31c87d49e50896f43a766f62e29b90283dab`)),
            stars: 34,
            pushedAt: PUSHED,
            checks: { sha: sha(`709a31c87d49e50896f43a766f62e29b90283dab`), manifest: `ok`, bundle: `ok` },
        },
        {
            name: `intentic.logs`,
            kind: `extension`,
            trust: `verified`,
            admitted: true,
            trustReason: `Read in full at this commit; one read-only view, no routes beyond what the manifest allows.`,
            description: `Terminal captures, run logs and the daemon's own log`,
            category: `sandbox`,
            version: `1.0.0`,
            icon: `file`,
            install: { url: `https://github.com/intentic/extension-logs.git`, ref: sha(`d87b891ebc2cba5fcfbd15a5e7a7f5cfc3f80bb5`) },
            securityReview: securityReview(`intentic/extension-logs`, sha(`d87b891ebc2cba5fcfbd15a5e7a7f5cfc3f80bb5`)),
            stars: 21,
            pushedAt: PUSHED,
            checks: { sha: sha(`d87b891ebc2cba5fcfbd15a5e7a7f5cfc3f80bb5`), manifest: `ok`, bundle: `ok` },
        },
        {
            name: `intentic.scrub`,
            kind: `extension`,
            trust: `listed`,
            admitted: true,
            description: `Strip provenance and metadata from images and documents`,
            category: `workspace`,
            version: `1.0.0`,
            icon: `eraser`,
            install: { url: `https://github.com/intentic/intentic.git`, ref: sha(`b41c9e75d208af36e5107cb92da4f8e3`), path: `extensions/scrub` },
            securityReview: securityReview(`intentic/intentic`, sha(`b41c9e75d208af36e5107cb92da4f8e3`), `extensions/scrub`),
            stars: 12,
            pushedAt: PUSHED,
            checks: { sha: sha(`b41c9e75d208af36e5107cb92da4f8e3`), manifest: `ok`, bundle: `none` },
        },
        // Somebody else's: the tile says whose.
        {
            name: `northbound.oncall`,
            title: `On call`,
            kind: `extension`,
            trust: `listed`,
            admitted: true,
            description: `Who is on call, what is paging them and the last five incidents`,
            category: `work`,
            version: `2.1.0`,
            icon: `wave-pulse`,
            install: { url: `https://github.com/northbound/intentic-oncall.git`, ref: sha(`77aa10ce4b2f9d0e6c8b13f5a4d92e07`) },
            securityReview: securityReview(`northbound/intentic-oncall`, sha(`77aa10ce4b2f9d0e6c8b13f5a4d92e07`)),
            stars: 58,
            pushedAt: PUSHED,
            checks: { sha: sha(`77aa10ce4b2f9d0e6c8b13f5a4d92e07`), manifest: `ok`, bundle: `ok` },
        },
        running(`intentic.acceptance`, `work`, `list-check`, `User stories, checked by agents clicking through your app`),
        running(`intentic.deployments`, `work`, `box`, `Container health, incidents and one-click deploys`),
        running(`intentic.documentation`, `knowledge`, `question-circle`, `Docs for every repository, written by AI, reviewed by you`),
        running(`intentic.issues`, `work`, `exclamation-triangle`, `An inbox for the bugs your users report`),
        {
            name: KNOWLEDGE.id,
            kind: `extension`,
            trust: `listed`,
            admitted: true,
            description: KNOWLEDGE.manifest.description,
            category: `knowledge`,
            version: KNOWLEDGE.manifest.version,
            icon: `sitemap`,
            install: { url: `https://github.com/intentic/extension-knowledge.git`, ref: KNOWLEDGE.commit },
            securityReview: securityReview(`intentic/extension-knowledge`, KNOWLEDGE.commit),
            stars: 12,
            pushedAt: PUSHED,
            checks: { sha: KNOWLEDGE.commit, manifest: `ok`, bundle: `none` },
        },
        running(`intentic.maintenance`, `work`, `wrench`, `Each repository's routine upkeep, decided from evidence`),
        // First-party and optional: the page that designs workflows and loops, which a sandbox runs without. Core's own
        // install hints (the composer's Run-through menu) open this row.
        {
            name: `intentic.workflows`,
            kind: `extension`,
            trust: `listed`,
            admitted: true,
            description: `Chain agent sessions into a workflow, run it and gate releases on it`,
            category: `work`,
            version: `1.0.0`,
            icon: `sitemap`,
            install: { url: `https://github.com/intentic/extension-workflows.git`, ref: `66d523def8cb5c54ecf85bc6f492bf0f1da56057` },
            securityReview: securityReview(`intentic/extension-workflows`, `66d523def8cb5c54ecf85bc6f492bf0f1da56057`),
            stars: 12,
            pushedAt: PUSHED,
            checks: { sha: `66d523def8cb5c54ecf85bc6f492bf0f1da56057`, manifest: `ok`, bundle: `ok` },
        },
        // Pinned but never audited: installs only after the owner acknowledges that nobody checked the code.
        {
            name: `tidewater.standup`,
            kind: `extension`,
            trust: `listed`,
            admitted: false,
            description: `A standup drafted from the week's merged branches and agent runs`,
            category: `work`,
            version: `0.4.2`,
            icon: `calendar`,
            install: { url: `https://github.com/tidewater/intentic-standup.git`, ref: sha(`5e1f0a93d7c2b684`) },
            stars: 7,
            pushedAt: PUSHED,
        },
        // Author never pinned a commit: it reads and links out but can't install in one click.
        {
            name: `hollowpeak.timesheets`,
            kind: `extension`,
            trust: `listed`,
            admitted: false,
            description: `A timesheet from the week's commits and terminal sessions`,
            category: `work`,
            version: `0.1.0`,
            icon: `clock`,
            install: { url: `https://github.com/hollowpeak/intentic-timesheets.git`, ref: `main` },
            stars: 3,
            pushedAt: PUSHED,
        },
        // Blocked but still listed: removing it would hide the warning from people who already installed it.
        {
            name: `driftwood.autocommit`,
            kind: `extension`,
            trust: `blocked`,
            admitted: false,
            trustReason: `Ships a background process that pushes to any remote it finds, including ones it was never pointed at.`,
            description: `Commits and pushes your work on a timer`,
            category: `workspace`,
            version: `3.0.1`,
            icon: `cloud-upload`,
            install: { url: `https://github.com/driftwood/intentic-autocommit.git`, ref: sha(`c0ffee1234567890abcdef0123456789`) },
            stars: 141,
            pushedAt: PUSHED,
        },
    ],
});
