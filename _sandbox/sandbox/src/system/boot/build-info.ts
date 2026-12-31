import { readFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { z } from "zod";
import { opt } from "../../opt.js";
import { buildId, version } from "../../version.js";

// WHICH BUILD IS RUNNING (2026-10-11). Every working-tree build is version 0.0.0, so "is my fix live?" took a dozen
// calls of comparing mtimes. The source commit comes from INTENTIC_COMMIT (or SOURCE_COMMIT) when the image sets it,
// else from build-info.json inside the compiled tree, which the image build writes (prepare-image-trees.sh); without
// either the commit is simply absent, as it is for a checkout's dist mounted over the image's. builtAt falls back to
// the instant buildId() names (version.ts).

interface BuildInfo {
    readonly version: string;
    readonly commit?: string;
    readonly builtAt?: string;
}

const BUILD_INFO_FILE = "build-info.json";

// Blank is absent: an unset build argument often arrives as an empty string.
const Stamp = z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().min(1))
    .optional()
    .catch(undefined);
const StampFile = z.object({ commit: Stamp, builtAt: Stamp }).catch({});

const stamped = (): z.infer<typeof StampFile> => {
    try {
        // allow(daemon-sync-io): one file of the image, read once and kept; the boot marker claims with it before anything is served
        return StampFile.parse(JSON.parse(readFileSync(join(packageRoot(import.meta.url), "dist", BUILD_INFO_FILE), "utf8")));
    } catch {
        // only an image build writes the stamp; a checkout without one, or a stamp it cannot read, is an unstamped build.
        return {};
    }
};

const readBuildInfo = (): BuildInfo => {
    const file = stamped();
    const commit = Stamp.parse(process.env["INTENTIC_COMMIT"]) ?? Stamp.parse(process.env["SOURCE_COMMIT"]) ?? file.commit;
    const id = buildId();
    const newest = Number(id.slice(id.lastIndexOf(":") + 1));
    const builtAt = file.builtAt ?? (newest > 0 ? new Date(newest).toISOString() : undefined);
    return { version, ...opt("commit", commit), ...opt("builtAt", builtAt) };
};

let info: BuildInfo | undefined;

/** This process's build, read once. */
export const buildInfo = (): BuildInfo => (info ??= readBuildInfo());

/** "0.0.0 (commit 1a2b3c4d5e6f)", for a log line. */
export const buildText = (build: BuildInfo): string => `${build.version}${build.commit === undefined ? "" : ` (commit ${build.commit.slice(0, 12)})`}`;
