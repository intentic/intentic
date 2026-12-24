import { execFile, spawnSync } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { requires } from "@intentic/testing/requires";
import { diskTree } from "../../disk-tree.testing.js";

// Real archives for the suites that drive the real tar, gzip and unzip the daemon spawns. The rules are covered with tar,
// which every Debian base carries; zip is asserted apart, since a CI image gains a new tool only after the image change
// lands (checks.yml, the ci-base job, and _tools/ci-base/Dockerfile, which carries both). Not part of the build.

export const zipTools = requires(spawnSync(`sh`, [`-c`, `command -v zip && command -v unzip`]).status === 0, `zip and unzip on PATH`);

// `files` packed into `archive` under `root`, whose suffix picks the tool.
export const archiveOf = async (root: string, archive: string, files: Readonly<Record<string, string | Uint8Array>>): Promise<string> => {
    const staging = await diskTree(files);
    const target = join(root, archive);
    const members = [...new Set(Object.keys(files).map((path) => path.split(`/`)[0] ?? path))];
    await (archive.endsWith(`.zip`)
        ? promisify(execFile)(`zip`, [`-q`, `-r`, target, ...members], { cwd: staging })
        : promisify(execFile)(`tar`, [`-c`, `-z`, `-f`, target, `-C`, staging, ...members]));
    return target;
};
