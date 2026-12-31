import { mkdtempSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { extensionCacheDir, extensionStateDir, legacyExtensionStateDir } from "@intentic/sandbox-contract/state/workspace-state";
import { prepareExtensionDirs } from "./extension-state.js";

// The directories an extension's own code keeps things in: made before its code runs, and for a first-party extension
// that kept its state under its bare name, moved to its identity once.

test("a first-party extension's name-keyed directory moves to its identity once, and nobody else's is touched", async () => {
    const root = mkdtempSync(join(tmpdir(), "extension-state-"));
    const legacy = join(root, legacyExtensionStateDir("imap"));
    await mkdir(legacy, { recursive: true });
    await writeFile(join(legacy, "acct.json"), "{}");
    await writeFile(join(legacy, "gateway.url"), "http://127.0.0.1:1");

    const dirs = await prepareExtensionDirs(root, { publisher: "intentic", name: "imap" });
    expect(dirs.stateDir).toBe(join(root, extensionStateDir("intentic.imap")));
    expect(await pathExists(join(dirs.stateDir, "acct.json"))).toBe(true);
    // The control address it published there is stale once moved; the gateway writes it where it lives now.
    expect(await pathExists(join(dirs.stateDir, "gateway.url"))).toBe(false);
    expect(await pathExists(legacy)).toBe(false);
    expect(await pathExists(dirs.cacheDir)).toBe(true);

    // A later run finds both and merges nothing.
    await mkdir(legacy, { recursive: true });
    await writeFile(join(legacy, "acct.json"), "stale");
    await prepareExtensionDirs(root, { publisher: "intentic", name: "imap" });
    expect(await pathExists(legacy)).toBe(true);

    // Another publisher's extension of the same name never adopts it.
    const other = join(root, legacyExtensionStateDir("tool"));
    await mkdir(other, { recursive: true });
    await prepareExtensionDirs(root, { publisher: "acme", name: "tool" });
    expect(await pathExists(other)).toBe(true);
});

test("what two extensions kept is taken into the one they became, each under its own name, and never twice", async () => {
    const root = mkdtempSync(join(tmpdir(), "extension-state-"));
    const kept = async (id: string, text: string) => {
        await mkdir(join(root, extensionStateDir(id)), { recursive: true });
        await writeFile(join(root, extensionStateDir(id), "state.json"), text);
    };
    await kept("intentic.product-health", "posthog");
    await kept("intentic.operations", "checks");
    await mkdir(join(root, extensionCacheDir("intentic.operations")), { recursive: true });

    // Its backend and a process of it may prepare at once.
    const problems = { publisher: "intentic", name: "problems" };
    const [{ stateDir }] = await Promise.all([prepareExtensionDirs(root, problems), prepareExtensionDirs(root, problems)]);
    expect(await readFile(join(stateDir, "product-health/state.json"), "utf8")).toBe("posthog");
    expect(await readFile(join(stateDir, "operations/state.json"), "utf8")).toBe("checks");
    expect(await pathExists(join(root, extensionStateDir("intentic.operations")))).toBe(false);
    expect(await pathExists(join(root, extensionCacheDir("intentic.operations")))).toBe(false);

    // An older image that ran again meanwhile wrote its own: what is here stands.
    await kept("intentic.operations", "stale");
    await prepareExtensionDirs(root, problems);
    expect(await readFile(join(stateDir, "operations/state.json"), "utf8")).toBe("checks");
});
