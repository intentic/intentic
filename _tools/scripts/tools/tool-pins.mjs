// Shared tool-pin sites for the bumper and check; derive checksums/image digests with each version update, never independently.
// Read local files until derive needs the network. Engine pins belong to engines.json, except Pi baked into an extension Dockerfile and its image pack.
// Leave Debian packages floating within trixie for security revisions; node-gyp moves with Node headers.
// Keep @posthog/cli manual because skill command names depend on it and tests do not cover that interface.

import { nixLockSites, readPin, rewrite, writePin } from "../engines/engine-pins.mjs";
import { npmManifest, sha256Of } from "../engines/upstream.mjs";

export { rewrite };

const DOCKERFILE = "_sandbox/sandbox/Dockerfile";
const CI_BASE = "_tools/ci-base/Dockerfile";
const pack = (name) => `_sandbox/sandbox/image-packs/${name}.Dockerfile`;

// A pin site, as engine-pins.mjs reads it: one file, one pattern whose sole capture is the value, the exact number of
// matches, and which value it carries: `version`, or one of the tool's derived values.
const site = (file, pattern, count, carries = "version") => ({ file, pattern, count, carries });

// The default soak for a tool: how long a release must have been published before the bumper takes it. Longer than the
// engines' six hours because nothing here is waiting on a model release; a build tool's bad release is usually found
// and replaced within a few days, and three days costs nothing.
export const DEFAULT_SOAK_HOURS = 72;

const TIMEOUT_MS = 120_000;

// The multi-arch index digest Docker Hub serves for a tag, which is what a `name:tag@sha256:…` reference pins.
const dockerHubDigest = async (repository, tag) => {
    try {
        const auth = await fetch(`https://auth.docker.io/token?service=registry.docker.io&scope=repository:${repository}:pull`, {
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const { token } = await auth.json();
        const response = await fetch(`https://registry-1.docker.io/v2/${repository}/manifests/${tag}`, {
            method: "HEAD",
            signal: AbortSignal.timeout(TIMEOUT_MS),
            headers: {
                authorization: `Bearer ${token}`,
                accept: "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json",
            },
        });
        const digest = response.headers.get("docker-content-digest");
        return response.ok && /^sha256:[a-f0-9]{64}$/.test(digest ?? "") ? digest.slice("sha256:".length) : undefined;
    } catch (error) {
        console.warn(`tool-pins: could not read the Docker Hub digest for ${repository}:${tag}:`, error);
        return undefined;
    }
};

// Every `package version` pair one Debian Packages index lists.
const aptIndex = async (url) => {
    try {
        const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (!response.ok) {
            return undefined;
        }
        const pairs = new Set();
        for (const stanza of (await response.text()).split("\n\n")) {
            const name = stanza.match(/^Package: (\S+)$/m)?.[1];
            const version = stanza.match(/^Version: (\S+)$/m)?.[1];
            if (name !== undefined && version !== undefined) {
                pairs.add(`${name} ${version}`);
            }
        }
        return pairs;
    } catch (error) {
        console.warn(`tool-pins: could not read the apt index at ${url}:`, error);
        return undefined;
    }
};

const DOCKER_ARCHES = ["amd64", "arm64"];
const dockerAptVersion = (version) => `5:${version}-1~debian.13~trixie`;

// Docker tags a release on GitHub before its apt repository serves the packages, and the pack installs from the
// repository: a pin the repository cannot resolve fails the build. Undefined when both architectures carry the engine
// and its CLI at this version, otherwise the sentence saying what is missing.
const dockerAptMissing = async (version) => {
    for (const arch of DOCKER_ARCHES) {
        const index = await aptIndex(`https://download.docker.com/linux/debian/dists/trixie/stable/binary-${arch}/Packages`);
        if (index === undefined) {
            return `download.docker.com could not be read for ${arch}`;
        }
        for (const name of ["docker-ce", "docker-ce-cli"]) {
            if (!index.has(`${name} ${dockerAptVersion(version)}`)) {
                return `download.docker.com does not serve ${name} ${dockerAptVersion(version)} for ${arch} yet`;
            }
        }
    }
    return undefined;
};

// Both architectures' checksums for one download, keyed the way the sites name them; undefined if either failed.
const checksums = async (urlFor) => {
    const amd64 = await sha256Of(urlFor("amd64"));
    const arm64 = await sha256Of(urlFor("arm64"));
    return amd64 === undefined || arm64 === undefined ? undefined : { "sha256:amd64": amd64, "sha256:arm64": arm64 };
};

const RG_TARGET = { amd64: "x86_64-unknown-linux-musl", arm64: "aarch64-unknown-linux-musl" };

// The per-architecture checksum sites in the core Dockerfile's `case "$arch"` blocks, one pattern per arch.
const shaSites = (variable) =>
    ["amd64", "arm64"].map((arch) => site(DOCKERFILE, new RegExp(`\\b${arch}\\)[^\\n]*?\\b${variable}=([a-f0-9]{64})`, "g"), 1, `sha256:${arch}`));

// The Bun a desktop reader's harnesses are fetched with (_devices/host-agents/src/bun.ts): npm's integrity for each
// platform's build, one to a line there.
const HOST_BUN = "_devices/host-agents/src/bun.ts";
const HOST_BUN_BUILDS = ["bun-linux-x64", "bun-linux-aarch64", "bun-darwin-x64", "bun-darwin-aarch64", "bun-windows-x64", "bun-windows-aarch64"];

// What browser-chrome.yml last published of the sandbox's browser, and the platform each architecture's archive is for.
const NEWEST_CHROMIUM = "https://github.com/intentic/intentic/releases/download/browser-engine/newest-chrome.json";
const CHROMIUM_PLATFORM = { amd64: "linux64", arm64: "linux-arm64" };

// The pack's values for one Chromium, from what that file says: `name` is chrome-<version>-<build>, and <build> is the
// recipe it was built by. Undefined when it speaks of another version, or leaves a platform out.
export const chromiumPins = (newest, version) => {
    const build = newest?.name?.match(/^chrome-([\d.]+)-([0-9a-f]+)$/);
    const shas = Object.entries(CHROMIUM_PLATFORM).map(([arch, platform]) => [`sha256:${arch}`, newest?.[platform]?.sha256]);
    return build?.[1] === version && shas.every(([, sha]) => /^[a-f0-9]{64}$/.test(sha ?? ""))
        ? { build: build[2], ...Object.fromEntries(shas) }
        : undefined;
};

// npm's integrity for each of Bun's platform packages at one version; undefined if any could not be read.
const bunIntegrities = async (version) => {
    const read = await Promise.all(
        HOST_BUN_BUILDS.map(async (build) => [`integrity:${build}`, (await npmManifest(`@oven/${build}`, version))?.dist?.integrity]),
    );
    return read.every(([, integrity]) => /^sha512-[A-Za-z0-9+/]+=*$/.test(integrity ?? "")) ? Object.fromEntries(read) : undefined;
};

// `withinMajor` holds a tool to its current major version: a major move of these changes defaults (Docker's engine
// API, pnpm's lockfile) that are worth a person reading the release notes for, and the bumper says it is waiting.
export const TOOL_PINS = [
    {
        id: "ripgrep",
        label: "ripgrep",
        upstream: { kind: "github-release", repo: "BurntSushi/ripgrep" },
        sites: [site(DOCKERFILE, /^ARG RIPGREP_VERSION=(\S+)$/gm, 1), ...shaSites("rg_sha")],
        derive: (version) =>
            checksums((arch) => `https://github.com/BurntSushi/ripgrep/releases/download/${version}/ripgrep-${version}-${RG_TARGET[arch]}.tar.gz`),
    },
    {
        id: "jq",
        label: "jq",
        upstream: { kind: "github-release", repo: "jqlang/jq", tagPrefix: "jq-" },
        sites: [site(DOCKERFILE, /^ARG JQ_VERSION=(\S+)$/gm, 1), ...shaSites("jq_sha")],
        derive: (version) => checksums((arch) => `https://github.com/jqlang/jq/releases/download/jq-${version}/jq-linux-${arch}`),
    },
    {
        id: "yq",
        label: "yq",
        upstream: { kind: "github-release", repo: "mikefarah/yq" },
        sites: [site(DOCKERFILE, /^ARG YQ_VERSION=(\S+)$/gm, 1)],
    },
    {
        id: "gh",
        label: "GitHub CLI",
        upstream: { kind: "github-release", repo: "cli/cli" },
        sites: [site(DOCKERFILE, /^ARG GH_VERSION=(\S+)$/gm, 1), ...shaSites("gh_sha")],
        derive: (version) => checksums((arch) => `https://github.com/cli/cli/releases/download/v${version}/gh_${version}_linux_${arch}.tar.gz`),
    },
    {
        id: "cloudflared",
        label: "cloudflared",
        // The binary the image bakes, and the container image the platform's self-host compose and the turbo cache run:
        // one upstream, moved together (three versions were once live at once).
        upstream: { kind: "github-release", repo: "cloudflare/cloudflared" },
        sites: [
            site(DOCKERFILE, /^ARG CLOUDFLARED_VERSION=(\S+)$/gm, 1),
            ...["_tools/selfhost/platform/docker-compose.yml"].flatMap((file) => [
                site(file, /cloudflare\/cloudflared:(\d{4}\.\d+\.\d+)@sha256:[a-f0-9]{64}/g, 1),
                site(file, /cloudflare\/cloudflared:\d{4}\.\d+\.\d+@sha256:([a-f0-9]{64})/g, 1, "digest"),
            ]),
        ],
        derive: async (version) => {
            const digest = await dockerHubDigest("cloudflare/cloudflared", version);
            return digest === undefined ? undefined : { digest };
        },
    },
    {
        id: "uv",
        label: "uv",
        upstream: { kind: "github-release", repo: "astral-sh/uv" },
        sites: [site(pack("python"), /^RUN version=(\S+) \\$/gm, 1)],
    },
    {
        id: "ruff",
        label: "ruff",
        // The sandbox's per-edit python check and CI's copy of it run the same ruff, so the suite proves the parser.
        upstream: { kind: "github-release", repo: "astral-sh/ruff" },
        sites: [site(pack("python"), /ruff_version=(\S+) \\$/gm, 1), site(CI_BASE, /ruff_version=(\S+) \\$/gm, 1)],
    },
    {
        id: "pyright",
        label: "pyright",
        // `--outputjson` is a wire format the daemon parses; its integration suite runs CI's copy, held to the pack's.
        upstream: { kind: "npm", package: "pyright" },
        sites: [site(pack("python"), /pyright@(\S+) /g, 1), site(CI_BASE, /pyright@(\S+) /g, 1)],
    },
    {
        id: "pnpm",
        label: "pnpm",
        upstream: { kind: "npm", package: "pnpm" },
        withinMajor: true,
        sites: [
            site("package.json", /"packageManager": "pnpm@([^"]+)"/g, 1),
            site("package.json", /^ {8}"pnpm": "([^"]+)"$/gm, 1),
            site("_tools/extension-example/seed/package.json", /"packageManager": "pnpm@([^"]+)"/g, 1),
            site(DOCKERFILE, /PNPM_VERSION=(\S+) /g, 1),
            site(CI_BASE, /PNPM_VERSION=(\S+) /g, 1),
        ],
    },
    {
        id: "bun",
        label: "Bun",
        // One Bun everywhere: the sandbox image's, CI's, the platform api's runtime, the one the desktop app fetches for a
        // reader's harnesses, and the catalog's, which every package's tests and typecheck run and which compiles the
        // agents a release ships. The npm package installs a per-platform binary through optional dependencies, each
        // excused from pnpm's release-age hold by exact name@version, so the exclusions move with the catalog. A catalog
        // move needs the lockfile re-resolved, which tools.yml does when this tool is among those written.
        // `alsoPublished`: npm gets a release after GitHub does, and a version the catalog cannot install is no pin.
        upstream: { kind: "github-release", repo: "oven-sh/bun", tagPrefix: "bun-v", alsoPublished: ["bun"] },
        sites: [
            site("pnpm-workspace.yaml", /^ {4}bun: (\d+\.\d+\.\d+)$/gm, 1),
            site("pnpm-workspace.yaml", /^ {2}- "?(?:@oven\/bun-[a-z0-9-]+|bun)@(\d+\.\d+\.\d+)"?$/gm, 13),
            ...[DOCKERFILE, CI_BASE, "_platform/api/Dockerfile"].flatMap((file) => [
                site(file, /oven\/bun:(\d+\.\d+\.\d+)-slim@sha256:[a-f0-9]{64}/g, 1),
                site(file, /oven\/bun:\d+\.\d+\.\d+-slim@sha256:([a-f0-9]{64})/g, 1, "digest"),
            ]),
            site(HOST_BUN, /^const BUN_VERSION = `(\d+\.\d+\.\d+)`;$/gm, 1),
            ...HOST_BUN_BUILDS.map((build) =>
                site(HOST_BUN, new RegExp(`\\{ pkg: \`${build}\`, integrity: \`(sha512-[A-Za-z0-9+/]+=*)\` \\}`, "g"), 1, `integrity:${build}`),
            ),
        ],
        // The -slim image the three Dockerfiles copy from is pushed after the release, and for a while not at all (the
        // canary image once stood in for a stable tag that did not exist yet), so its absence is a wait, not a failure.
        available: async (version) =>
            (await dockerHubDigest("oven/bun", `${version}-slim`)) === undefined ? `Docker Hub has no oven/bun:${version}-slim yet` : undefined,
        derive: async (version) => {
            const [digest, integrities] = await Promise.all([dockerHubDigest("oven/bun", `${version}-slim`), bunIntegrities(version)]);
            return digest === undefined || integrities === undefined ? undefined : { digest, ...integrities };
        },
    },
    {
        id: "chromium",
        label: "Chromium",
        // Our own build. CI's browser jobs read the pack, so it is pinned once. No soak: the sandbox's browser tests pass on
        // a build before it is published, and what it brings is mostly Chrome's security fixes. A new build of the same
        // version is not taken by itself.
        upstream: { kind: "pointer", url: NEWEST_CHROMIUM, versionIn: (text) => JSON.parse(text).chromium },
        soakHours: 0,
        sites: [
            site(pack("browser"), /^ARG CHROMIUM_VERSION=(\S+)$/gm, 1),
            site(pack("browser"), /^ARG CHROMIUM_BUILD=(\S+)$/gm, 1, "build"),
            ...["amd64", "arm64"].map((arch) =>
                site(pack("browser"), new RegExp(`\\b${arch}\\)[^\\n]*?\\bchromium_sha=([a-f0-9]{64})`, "g"), 1, `sha256:${arch}`),
            ),
        ],
        derive: async (version) => {
            try {
                const response = await fetch(NEWEST_CHROMIUM, { signal: AbortSignal.timeout(TIMEOUT_MS) });
                return response.ok ? chromiumPins(await response.json(), version) : undefined;
            } catch (error) {
                console.warn("tool-pins: could not read the newest Chromium's checksums:", error);
                return undefined;
            }
        },
    },
    {
        id: "docker",
        label: "Docker Engine",
        upstream: { kind: "github-release", repo: "moby/moby", tagPrefix: "docker-v" },
        withinMajor: true,
        sites: [site(pack("docker"), /^ARG DOCKER_VERSION=(\S+)$/gm, 1)],
        available: dockerAptMissing,
    },
    {
        id: "pi",
        label: "Pi coding agent",
        // Unlike @posthog/cli's pin, nothing here is written against one Pi version: the daemon asks `pi --version` and
        // adapts (_sandbox/sandbox/src/runtimes/pi/pi-rpc.ts), and the fragment was unpinned, taking upstream's newest,
        // until it was pinned so every overlay builds the same one. The bump keeps it that current, behind the soak. Held
        // below a new major, because the daemon drives Pi over its RPC protocol and a major is where that would change.
        upstream: { kind: "npm", package: "@earendil-works/pi-coding-agent" },
        withinMajor: true,
        // One version at every site: the image pack (which the acp-agents Pi card names as its `pack`, and a lean endpoint
        // turn runs on) and the Nix flake's lockfile (_tools/scripts/engines/nix-pins.mjs), which the bumper re-resolves
        // after writing.
        sites: [
            site(pack("pi"), /@earendil-works\/pi-coding-agent@(\d+\.\d+\.\d+)/gm, 1),
            ...nixLockSites("pi", "@earendil-works/pi-coding-agent", "version"),
        ],
        nixLock: "pi",
    },
];

export const toolPin = (id) => TOOL_PINS.find((tool) => tool.id === id);

// What this checkout pins for one tool: its version, every derived value, and every site that disagreed.
// readPin also answers the engines' `tracked`/`blessed` pair, which a tool has no sites for.
export const readToolPin = (tool) => Object.fromEntries(Object.entries(readPin(tool)).filter(([key]) => key !== "tracked" && key !== "blessed"));

export const readToolPins = () => Object.fromEntries(TOOL_PINS.map((tool) => [tool.id, readToolPin(tool)]));

// Writes a version and its derived values into every site, refusing (before any file is touched) when a site matched
// the wrong number of times.
export const writeToolPin = (tool, values) => writePin(tool, values);
