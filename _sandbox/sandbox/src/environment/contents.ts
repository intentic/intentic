import { pathExists } from "@intentic/base/fs";
import type { EnvironmentContents, EnvironmentItem } from "@intentic/sandbox-contract/schemas/environment";
import { rebuildPending } from "@intentic/sandbox-contract/state/sandbox-build";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import type { Services } from "../composition.js";
import { proposalPath } from "./environment.js";
import { carriedBy, composeEnvironment, customPath, runningBuild } from "./overlay.js";
import { blockCommands, blockProse, blockTools, detailOf, type OverlayBlock, purposeOf, splitBlocks, uniqueBlocks } from "./overlay-blocks.js";
import { listPacks } from "../image/packs.js";
import { opt } from "../opt.js";
import { privacyPackFragments } from "./privacy-pack.js";
import { nixProfileItems } from "./nix/nix-profile.js";
import { rustCachePackFragments } from "./packs/rust-cache-pack.js";
import { probeAll, probeModules, probePackages } from "./version-probe.js";

// What this sandbox has: composed from the same fragment sources composeEnvironment uses, for attribution, plus the
// container's own answers. Three groups: what an agent asked for and the owner approved, what a capability costs, and
// what every sandbox ships with — the last is what a delta-only overlay view would otherwise miss.

// Named by hand; the image explains why each is baked, not what it does; only shown when the command answers, which is
// also what keeps a pack's tools (uv, ruff, pyright) off a sandbox whose image does not bake that pack. `locate` is for
// a tool that is installed but not on PATH: it names the binary to ask instead.
interface Staple {
    readonly bin: string;
    readonly name: string;
    readonly purpose: string;
    readonly locate?: (logger: Services["logger"]) => Promise<string | undefined>;
}

// The sandbox's browser stands where Playwright keeps its own, never on PATH, so `chromium` answered nothing and the browser
// every agent drives was missing from the list. Asked at the path the daemon's own playwright launches, which the
// browser pack installs to match.
const playwrightChromium = async (logger: Services["logger"]): Promise<string | undefined> => {
    try {
        const { chromium } = await import("playwright");
        const path = chromium.executablePath();
        return (await pathExists(path)) ? path : undefined;
    } catch (error) {
        logger.warn({ err: error }, "environment: Playwright's Chromium path could not be read");
        return undefined;
    }
};

const STAPLES: readonly Staple[] = [
    { bin: "node", name: "Node.js", purpose: "The runtime everything JavaScript in here runs on." },
    { bin: "pnpm", name: "pnpm", purpose: "Installs and runs workspace packages." },
    { bin: "git", name: "Git", purpose: "Every repo in the workspace is a real git repo." },
    { bin: "gh", name: "GitHub CLI", purpose: "Pull requests, issues, releases and CI runs from the command line." },
    {
        bin: "python3",
        name: "Python",
        purpose: "Scripting, with YAML and image reading baked in; anything else via pip inside a virtual environment.",
    },
    { bin: "uv", name: "uv", purpose: "Installs Python projects and the interpreters they ask for." },
    { bin: "ruff", name: "Ruff", purpose: "Lints and formats Python, and checks every Python file an agent edits." },
    { bin: "pyright", name: "Pyright", purpose: "Type-checks Python where the project's environment resolves." },
    { bin: "rg", name: "ripgrep", purpose: "Fast text search across the workspace, and the engine behind the search box." },
    { bin: "jq", name: "jq", purpose: "Reads and rewrites JSON on the command line." },
    { bin: "yq", name: "yq", purpose: "The same for YAML, compose files, pipelines, manifests." },
    { bin: "sqlite3", name: "SQLite", purpose: "Opens and queries a local database file." },
    { bin: "g++", name: "C++ build tools", purpose: "Compiles the native dependencies an install builds from source." },
    { bin: "make", name: "make", purpose: "Runs Makefile targets." },
    { bin: "curl", name: "curl", purpose: "Fetches over HTTP from the command line." },
    { bin: "ssh", name: "OpenSSH", purpose: "Reaches other machines, and lets them reach this sandbox." },
    { bin: "rsync", name: "rsync", purpose: "Copies file trees between machines." },
    { bin: "tmux", name: "tmux", purpose: "The sessions behind the terminals panel." },
    { bin: "cloudflared", name: "cloudflared", purpose: "Puts a local port on a public URL." },
    { bin: "docker", name: "Docker", purpose: "Builds and runs containers, dormant until the Docker capability grants it privileges." },
    { bin: "chromium", name: "Chromium", purpose: "The real browser the agent drives and screenshots.", locate: playwrightChromium },
    { bin: "ffmpeg", name: "FFmpeg", purpose: "Converts and encodes audio and video." },
];

// A block plus where it came from, before probing turns it into an item.
interface Candidate {
    readonly block: OverlayBlock;
    readonly origin: EnvironmentItem["origin"];
    readonly originLabel?: string;
    readonly source?: EnvironmentItem["source"];
    readonly state?: EnvironmentItem["state"];
    // Only an agent-asked block is the owner's to take out; a capability's goes with its capability.
    readonly removable?: Pick<EnvironmentItem, "block">;
}

// Every overlay fragment, attached to its contributor. Pack names are recovered by hashing the fragment's own content
// and looking it up, so a rename or a new provider does not lose the label.
const capabilityCandidates = async (services: Services): Promise<Candidate[]> => {
    const [listed, capabilities] = await Promise.all([listPacks(), services.capabilities.list()]);
    const packs = new Map(listed.map((pack) => [pack.hash, pack.name]));
    const named = (content: string, fallback: string): OverlayBlock => ({ name: packs.get(sha256Hex(content.trim())) ?? fallback, body: content });
    // Each source reads files of its own, so they are read side by side, and listed in this order.
    const [ofCapabilities, ofExtensions, ofProviders, ofPrivacy, custom] = await Promise.all([
        Promise.all(
            capabilities.map(async (capability) => ({ id: capability.id, fragments: await services.environmentSources.capabilityFragments(capability) })),
        ),
        services.environmentSources.workspaceExtensionFragments(),
        services.environmentSources.providerPackFragments(),
        privacyPackFragments(services),
        services.files.read(customPath(services)),
    ]);
    const candidates: Candidate[] = [
        ...ofCapabilities.flatMap(({ id, fragments }) =>
            fragments.map(
                (fragment): Candidate => ({ block: named(fragment, id), origin: "capability", originLabel: `${id} capability`, source: "capability" }),
            ),
        ),
        ...ofExtensions.map(
            (fragment): Candidate => ({ block: named(fragment, "extension"), origin: "capability", originLabel: "workspace extension", source: "extension" }),
        ),
        ...ofProviders.map(
            (fragment): Candidate => ({ block: named(fragment, "provider"), origin: "capability", originLabel: "a connected AI account", source: "provider" }),
        ),
        ...ofPrivacy.map(
            (fragment): Candidate => ({ block: named(fragment, "privacy"), origin: "capability", originLabel: "the privacy shield", source: "privacy" }),
        ),
    ];
    // Nobody's decision and nothing to turn off: it comes with a Rust toolchain, the way a staple comes with the image.
    for (const fragment of await rustCachePackFragments(services, [...candidates.map((candidate) => candidate.block.body), custom ?? ""])) {
        candidates.push({ block: named(fragment, "rust-cache"), origin: "base", originLabel: "comes with the Rust toolchain" });
    }
    return candidates;
};

// Custom blocks plus what a proposal adds on top; a block that differs from its approved counterpart, or has none, is
// exactly what the owner is being asked to decide on. One row per tool: a revised block stands in for the one it
// replaces, and a repeat an older release appended is not listed twice.
const customCandidates = async (services: Services): Promise<Candidate[]> => {
    const approved = uniqueBlocks(splitBlocks(((await services.files.read(customPath(services))) ?? "").trim()));
    const proposed = uniqueBlocks(splitBlocks(((await services.files.read(proposalPath(services))) ?? "").trim()));
    const settled = new Set(approved.map((block) => `${block.name}\u0000${block.body}`));
    const incoming = proposed.filter((block) => !settled.has(`${block.name}\u0000${block.body}`));
    const replaced = new Set(incoming.map((block) => block.name));
    return [
        ...approved
            .filter((block) => !replaced.has(block.name))
            .map((block): Candidate => ({ block, origin: "custom", removable: { block: block.name } })),
        ...incoming.map((block): Candidate => ({ block, origin: "custom", state: "awaiting-approval", removable: { block: block.name } })),
    ];
};

// A block named after the exact command it installs keeps that spelling (`ffmpeg`, never "Ffmpeg"); anything else is a
// slug, title-cased into words. No lookup table: it would rot with every new block.
const displayName = (name: string, tools: readonly { readonly name: string }[]): string => {
    if (tools.some((tool) => tool.name === name)) {
        return name;
    }
    const words = name.replace(/[-_]+/g, " ").trim();
    return words === "" ? "Custom step" : words.charAt(0).toUpperCase() + words.slice(1);
};

type Tool = EnvironmentItem["tools"][number];

// A probed command as the view carries it: present with a version, present without one, or not here at all.
const toolOf = (name: string, probe: { version: string | undefined; found: boolean } | undefined): Tool | undefined => {
    if (probe?.found !== true) {
        return undefined;
    }
    return probe.version === undefined ? { name } : { name, version: probe.version };
};

export const readEnvironmentContents = async (services: Services): Promise<EnvironmentContents> => {
    const candidates = (await Promise.all([customCandidates(services), capabilityCandidates(services)])).flat();
    const tooling = candidates.map((candidate) => blockTools(candidate.block));
    // What each staple is asked as: its own name on PATH, or the binary its `locate` found.
    const asked = new Map(
        await Promise.all(STAPLES.map(async (staple) => [staple.bin, (await staple.locate?.(services.logger)) ?? staple.bin] as const)),
    );
    // One probe per distinct command across the whole view, staples included; prefix modules read their manifest.
    const [probes, moduleProbes, packageProbes] = await Promise.all([
        probeAll([...tooling.flatMap((tools) => tools.candidates), ...asked.values()]),
        probeModules(tooling.flatMap((tools) => tools.modules.map((module) => ({ name: module.name, manifest: module.manifest })))),
        probePackages(tooling.flatMap((tools) => tools.packages)),
    ]);

    // A block waits for a rebuild only while one is pending (state/sandbox-build.ts), and then only when the running
    // build does not carry its steps and nothing it installs answers a probe either. Read off the probe alone, a block
    // whose binary sits off PATH waited forever under a card saying nothing was pending (2026-10).
    const waiting = rebuildPending((await composeEnvironment(services))?.hash, runningBuild(services.config.sandbox).overlay);
    const carried = waiting ? await carriedBy(services) : undefined;

    const items: EnvironmentItem[] = [];
    for (const [index, candidate] of candidates.entries()) {
        const { candidates: bins, packages, modules } = tooling[index] ?? { candidates: [], packages: [], modules: [] };
        const answered = [
            ...bins.map((bin) => toolOf(bin, probes.get(bin))),
            ...modules.map((module) => toolOf(module.name, moduleProbes.get(module.name))),
        ].filter((tool) => tool !== undefined);
        // A package named for no command it ships (imagemagick, sysstat) answers through dpkg only when no command did.
        const tools =
            answered.length > 0 ? answered : packages.map((name) => toolOf(name, packageProbes.get(name))).filter((tool) => tool !== undefined);
        const plumbing = packages.filter((name) => !tools.some((tool) => tool.name === name)).length;
        const prose = blockProse(candidate.block.body, candidate.originLabel);
        const purpose = purposeOf(prose);
        const detail = detailOf(prose, purpose);
        const commands = blockCommands(candidate.block.body);
        const arrives = waiting && tools.length === 0 && carried?.has(sha256Hex(candidate.block.body.trim())) !== true;
        const state = candidate.state ?? (arrives ? "after-rebuild" : "active");
        items.push({
            id: `${candidate.origin}:${candidate.block.name}`,
            name: displayName(candidate.block.name, tools),
            origin: candidate.origin,
            ...opt("originLabel", candidate.originLabel),
            ...opt("source", candidate.source),
            state,
            tools,
            ...(plumbing > 0 ? { extras: plumbing } : {}),
            ...(purpose !== undefined ? { purpose } : {}),
            ...(detail !== undefined ? { detail } : {}),
            ...(commands !== "" ? { commands } : {}),
            ...candidate.removable,
        });
    }

    // A staple the recipe already claims is not listed twice; the overlay's own entry wins.
    const claimed = new Set(items.flatMap((item) => item.tools.map((tool) => tool.name)));
    for (const staple of STAPLES) {
        const tool = claimed.has(staple.bin) ? undefined : toolOf(staple.bin, probes.get(asked.get(staple.bin) ?? staple.bin));
        if (tool === undefined) {
            continue;
        }
        items.push({ id: `base:${staple.bin}`, name: staple.name, origin: "base", state: "active", tools: [tool], purpose: staple.purpose });
    }
    // The sandbox's Nix profile, after the staples so a command both have is still listed as the image's.
    items.push(...(await nixProfileItems()));

    return { items };
};
