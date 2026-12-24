import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { packageRoot } from "@intentic/constants/node";
import { builtAtMs, newestMtimeMs } from "./system/hello/built-at.js";

// The published version behind `ghcr.io/intentic/sandbox:stable`, set by the release flow before the image builds.
export const { version } = createRequire(import.meta.url)(join(packageRoot(import.meta.url), "package.json")) as { version: string };

// When this daemon started, as /info's `running` reports it: a container swapped in is a new boot, which is how a page
// tells a swap landed where the build cannot (a checkout build reads 0.0.0 and the same base before and after).
export const bootedAt = Date.now();

// True only for the repo's unpublished 0.0.0 sentinel version; every non-release build (local, CI sha/latest) keeps it.
export const isDevBuild = version === "0.0.0";

// Sent on the /events hello frame so the browser drops what it cached from a different build. Version alone can't
// distinguish working-tree builds (all 0.0.0), so identity adds the newest mtime under the compiled tree, computed
// once.
let identity: string | undefined;
export const buildId = (): string => {
    identity ??= `${version}:${builtAtMs(import.meta.dirname, isDevBuild)}`;
    return identity;
};

// Which build of the wire contract this daemon carries, for what is worked out from it once and kept on disk
// (system/hello/route-surface.ts). A release's version says it; a working-tree build can be handed a newer contract with its
// own files untouched, so it counts the contract's compiled tree too.
export const contractBuildId = (): string =>
    isDevBuild ? `${buildId()}:${newestMtimeMs(dirname(fileURLToPath(import.meta.resolve("@intentic/sandbox-contract"))))}` : buildId();
