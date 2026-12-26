import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { containerBornAtMs, installedSinceMs } from "./drift.js";
import type { ClassifiedInstall } from "./runtime-installs.js";

// Which Python packages the image itself carries, so a pip install that changes nothing is not recorded as a runtime
// install. The command gate reads a command before it runs, so `python3 -c "import PIL" || pip install pillow` counted as
// an install in two sessions while the image had Pillow all along, and the card offered to bake it in (2026-12-26).

// Where Debian's own packages and the image's `pip install`s land, the folders the system Python imports from.
const DEBIAN_PACKAGES = "/usr/lib/python3/dist-packages";
const LOCAL_LIB = "/usr/local/lib";

const pythonRoots = async (): Promise<string[]> => {
    const local = await readdir(LOCAL_LIB).catch(() => []);
    return [DEBIAN_PACKAGES, ...local.filter((name) => name.startsWith("python3")).map((name) => join(LOCAL_LIB, name, "dist-packages"))];
};

// pip's own spelling rule (PEP 503): case and runs of `-`, `_` and `.` do not tell two names apart.
const normalized = (name: string): string => name.toLowerCase().replace(/[-_.]+/g, "-");

// `pillow-11.1.0.egg-info` and `PyYAML-6.0.2.dist-info` name the package pip knows, which its import folder (`PIL`,
// `yaml`) does not.
const METADATA = /^(.+?)(?:-\d[^-]*)?(?:-py[\d.]+)?\.(?:dist|egg)-info$/;

// Metadata newer than the baseline was put there at runtime: by an earlier install, or by this very command, which runs
// while this reads.
const packagesBefore = async (root: string, sinceMs: number): Promise<string[]> => {
    const entries = await readdir(root).catch(() => []);
    const names = await Promise.all(
        entries.map(async (entry) => {
            const name = METADATA.exec(entry)?.[1];
            const info = name === undefined ? undefined : await stat(join(root, entry)).catch(() => undefined);
            return name !== undefined && info !== undefined && info.mtimeMs <= sinceMs ? normalized(name) : undefined;
        }),
    );
    return names.filter((name) => name !== undefined);
};

interface ImagePython {
    readonly roots: readonly string[];
    readonly sinceMs: number;
}

// Undefined where the container's birth cannot be read: then nothing is known to be the image's.
const imagePython = async (): Promise<ImagePython | undefined> => {
    const bornAt = await containerBornAtMs().catch(() => undefined);
    return bornAt === undefined ? undefined : { roots: await pythonRoots(), sinceMs: installedSinceMs(bornAt) };
};

/** The installs worth recording: all but a plain pip install of a package the image already has. */
export const withoutImagePython = async (
    installs: readonly ClassifiedInstall[],
    image: () => Promise<ImagePython | undefined> = imagePython,
): Promise<readonly ClassifiedInstall[]> => {
    const plain = (install: ClassifiedInstall): boolean => install.kind === "pip" && install.replaces !== true;
    const python = installs.some(plain) ? await image() : undefined;
    if (python === undefined) {
        return installs;
    }
    const baked = new Set((await Promise.all(python.roots.map((root) => packagesBefore(root, python.sinceMs)))).flat());
    return installs.filter((install) => !plain(install) || !baked.has(normalized(install.tool)));
};
