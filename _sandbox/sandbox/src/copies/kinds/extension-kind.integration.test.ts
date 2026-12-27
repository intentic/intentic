import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { approveExtension } from "../../capabilities/extension-inventory/extension-approvals.js";
import { extensionInventory } from "../../capabilities/extension-inventory/installed-extensions.js";
import { readExtensionEnablement, writeExtensionEnablement } from "../../capabilities/extension-inventory/extension-enablement.js";
import { writeExtension } from "../../extensions/extensions-slice.testing.js";
import { readAllExtensionSettings, writeExtensionSettings } from "../../extensions/extension-settings.js";
import { readUpdatePolicies, writeUpdatePolicy } from "../../extensions/extension-update-policy.js";
import { createTerminalRunner } from "../../terminal/terminal-run.js";
import { extensionKind } from "./extension-kind.js";
import { carry, itemOf, LISTING, removeSandboxes, sandboxAt, stateOf, takeBack, type TestSandbox } from "./kinds.testing.js";

const run = promisify(execFile);
const remotes: string[] = [];

afterEach(async () => {
    await removeSandboxes();
    await Promise.all(remotes.splice(0).map(async (dir) => await rm(dir, { recursive: true, force: true })));
});

const SETTINGS = [
    { key: "address", type: "string", title: "Address" },
    { key: "key", type: "string", title: "Key", secret: true },
];
const manifest = (version: string) => ({ publisher: "acme", name: "demo", title: "Demo", version, contributes: { settings: SETTINGS } });
const NAME = "acme.demo";
const ID = `extension:${NAME}`;

const sandbox = async (): Promise<TestSandbox> => {
    // Run as written: no terminal window for a suite.
    const runner = createTerminalRunner();
    const made = await sandboxAt({
        terminalRun: {
            ...runner,
            visible: false,
            run: async (session, command, options) => await runner.run(session, command, { ...options, direct: true }),
            tryRun: async (session, command, options) => await runner.tryRun(session, command, { ...options, direct: true }),
        },
    });
    const { services, work } = made;
    // Where the daemon clones to, which this sandbox's plain files do not make by themselves.
    await mkdir(join(work, ".intentic/local/extensions"), { recursive: true });
    // One vault to each sandbox, as each has.
    const rows = new Map<string, Record<string, string>>();
    Object.assign(services.extensionSecretVault, {
        get: async (id: string) => rows.get(id) ?? {},
        all: async () => Object.fromEntries(rows),
        set: async (id: string, values: Record<string, string>) => void rows.set(id, values),
        remove: async (id: string) => void rows.delete(id),
    });
    return made;
};
const settle = async ({ work, services }: TestSandbox, settings: Record<string, string>): Promise<void> =>
    await writeExtensionSettings(work, services.extensionSecretVault, NAME, settings, new Set(["key"]));
const settingsOf = async ({ work, services }: TestSandbox) => (await readAllExtensionSettings(work, services.extensionSecretVault))[NAME];
const written = async (at: TestSandbox, folder: string, version: string, approved: boolean): Promise<void> => {
    const dir = join(at.work, ".intentic/config/workspace-extensions", folder);
    writeExtension(dir, manifest(version), { "note.txt": version });
    if (approved) {
        const pending = (await extensionInventory(at.services)).pending.find((extension) => extension.id === NAME);
        await approveExtension(at.services.config.historyRoot, NAME, pending!.manifest);
    }
};

test("one written there arrives approved as it was, with its switch, its answer about updates and its settings", async () => {
    const [from, to] = [await sandbox(), await sandbox()];
    await written(from, "demo", "1.0.0", true);
    await settle(from, { address: "https://shop.test", key: "their-key" });
    await writeExtensionEnablement(from.work, NAME, false);
    await writeUpdatePolicy(from.work, NAME, { updates: "notify" });
    const [source, target] = [extensionKind(from.services), extensionKind(to.services)];
    expect(await itemOf(source, ID)).toMatchObject({
        label: "Demo",
        credentials: true,
        detail: "acme 1.0.0 · Written in the sandbox · Switched off",
    });
    const { placed, again } = await carry(source, { kind: target, at: to }, ID);
    expect(await again()).toEqual(placed);
    expect((await extensionInventory(to.services)).extensions.find((extension) => extension.id === NAME)?.enabled).toBe(false);
    expect(await settingsOf(to)).toEqual({ address: "https://shop.test", key: "their-key" });
    expect((await readUpdatePolicies(to.work))[NAME]).toEqual({ updates: "notify" });
    expect(await readFile(join(to.work, ".intentic/config/extension-settings.json"), "utf8")).not.toContain("their-key");
    expect(stateOf((await itemOf(source, ID))!, await itemOf(target, ID))).toBe("same");

    await takeBack(target, ID, placed);
    expect(await itemOf(target, ID)).toBe(undefined);
    expect(await settingsOf(to)).toBe(undefined);
    expect(await readExtensionEnablement(to.work)).toEqual({});
});

test("one replaced here comes back with its folder and keys; without credentials its own key stays only beside the same settings", async () => {
    const [from, to, moved] = [await sandbox(), await sandbox(), await sandbox()];
    await written(from, "demo", "2.0.0", false);
    await settle(from, { address: "https://shop.test", key: "their-key" });
    await written(to, "ours", "1.0.0", true);
    await settle(to, { address: "https://shop.test", key: "our-key" });
    await written(moved, "demo", "1.0.0", true);
    await settle(moved, { address: "https://elsewhere.test", key: "our-key" });
    const source = extensionKind(from.services);
    const target = extensionKind(to.services);
    const { packed, placed } = await carry(source, { kind: target, at: to }, ID, { credentials: false });
    expect(JSON.stringify(packed.document)).not.toContain("their-key");
    // Nobody said yes to this code there, so it waits here too, whatever the one before it was allowed.
    expect(placed.next?.kind).toBe("turn-on");
    expect((await extensionInventory(to.services)).pending.map((extension) => extension.manifest.version)).toEqual(["2.0.0"]);
    expect(await settingsOf(to)).toEqual({ address: "https://shop.test", key: "our-key" });
    await carry(source, { kind: extensionKind(moved.services), at: moved }, ID, { credentials: false });
    expect(await settingsOf(moved)).toEqual({ address: "https://shop.test" });

    await takeBack(target, ID, placed);
    expect((await extensionInventory(to.services)).extensions.find((extension) => extension.id === NAME)?.manifest.version).toBe("1.0.0");
    expect(await readFile(join(to.work, ".intentic/config/workspace-extensions/ours/note.txt"), "utf8")).toBe("1.0.0");
});

test("one from a repository is fetched from there at its commit, and one that came with the product brings only what was set", async () => {
    const remote = await mkdtemp(join(tmpdir(), "intentic-copies-remote-"));
    remotes.push(remote);
    await mkdir(join(remote, "demo"));
    writeExtension(join(remote, "demo"), manifest("3.0.0"));
    await writeFile(join(remote, "README.md"), "Demo\n");
    const git = async (...args: string[]) =>
        (await run("git", ["-C", remote, "-c", "user.name=t", "-c", "user.email=t@t.dev", ...args])).stdout.trim();
    await git("init", "-q");
    await git("add", "-A");
    await git("commit", "-q", "-m", "init");
    const config = { url: pathToFileURL(remote).href, ref: await git("rev-parse", "HEAD"), path: "demo" };

    const [from, to] = [await sandbox(), await sandbox()];
    const checkout = join(from.work, ".intentic/local/extensions/shop-demo");
    await run("git", ["clone", "-q", remote, checkout]);
    await from.services.capabilities.upsert({ id: "shop-demo", kind: "extension", config });
    await writeUpdatePolicy(from.work, "intentic.slack", { updates: "notify" });
    const [source, target] = [extensionKind(from.services), extensionKind(to.services)];
    expect((await source.list(LISTING)).map((item) => item.id).toSorted()).toEqual([ID, "extension:intentic.slack"]);

    const { placed, again } = await carry(source, { kind: target, at: to }, ID);
    expect(await again()).toEqual(placed);
    expect(await to.services.capabilities.get("shop-demo")).toMatchObject({ kind: "extension", config });
    expect(stateOf((await itemOf(source, ID))!, await itemOf(target, ID))).toBe("same");
    await takeBack(target, ID, placed);
    expect(await target.list(LISTING)).toEqual([]);

    const slack = await carry(source, { kind: target, at: to }, "extension:intentic.slack");
    expect((await readUpdatePolicies(to.work))["intentic.slack"]).toEqual({ updates: "notify" });
    await takeBack(target, "extension:intentic.slack", slack.placed);
    expect(await target.list(LISTING)).toEqual([]);
});
