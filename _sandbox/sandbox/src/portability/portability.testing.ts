import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Services } from "../composition.js";
import { memoryCapabilitiesStore } from "../capabilities/capabilities-slice.testing.js";
import { testConfig } from "../env.config.testing.js";
import { services } from "../harness/route-services.testing.js";
import { fakeFiles } from "../workspace/workspace-slice.testing.js";
import { workspacePaths } from "../workspace/workspace.js";
import { packBundle } from "./bundle.js";

// A sandbox's two volumes on disk, and the services a bundle is packed from and lands through.

export const BUNDLE_LIMIT = 64 * 1024 * 1024;
export const PACKED_AT = 1_700_000_000_000;

export interface Volumes {
    readonly work: string;
    readonly history: string;
}

const roots: string[] = [];

export const makeRoots = async (): Promise<Volumes> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-portability-"));
    roots.push(dir);
    const volumes = { work: join(dir, "work"), history: join(dir, "history") };
    await Promise.all(Object.values(volumes).map((path) => mkdir(path)));
    return volumes;
};

export const removeRoots = async (): Promise<void> => {
    await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
};

// Files by their path under `root`, their folders made.
export const fill = async (root: string, files: Readonly<Record<string, string>>): Promise<void> => {
    for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), text);
    }
};

// Real roots and file reads; the vault sweeps default to nothing to move, so only a test about them has to say so.
export const volumeServices = ({ work, history }: Volumes, overrides: Partial<Services> = {}): Services =>
    services({
        workspace: workspacePaths(work),
        config: { ...testConfig, workspaceRoot: work, historyRoot: history },
        capabilities: memoryCapabilitiesStore([]),
        files: fakeFiles({ read: async (absPath) => readFile(absPath, "utf8").catch(() => undefined) }),
        vaultManifestSecrets: async () => [],
        vaultExtensionSettingSecrets: async () => [],
        ...overrides,
    } as Parameters<typeof services>[0]);

export const bundleOf = (source: Volumes, secrets: boolean, overrides: Partial<Services> = {}): ReadableStream<Uint8Array> =>
    packBundle(volumeServices(source, overrides), { secrets, now: PACKED_AT });
