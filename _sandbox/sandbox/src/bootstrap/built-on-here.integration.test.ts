import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionHost } from "../capabilities/extension-inventory/installed-extensions.js";
import { extensionDir } from "../capabilities/extension-dirs.js";
import type { ControlTokenSummary } from "../auth/tokens/control-tokens.js";
import { builtOnHere } from "./built-on-here.js";

// Pins who a release's breaking notes wait for: a sandbox with an extension that did not ship with Intentic, or a program
// outside holding a control token. Every other sandbox takes such a release by itself.

const manifest = (name: string) => JSON.stringify({ name, publisher: "intentic", version: "1.0.0", engines: { intentic: "^0.2.0" } });

const sandbox = async (installed?: string) => {
    const root = mkdtempSync(join(tmpdir(), "built-on-work-"));
    const baked = mkdtempSync(join(tmpdir(), "built-on-baked-"));
    await mkdir(join(baked, "shipped"), { recursive: true });
    await writeFile(join(baked, "shipped", "intentic-extension.json"), manifest("shipped"));
    if (installed !== undefined) {
        const dir = extensionDir(root, installed);
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, "intentic-extension.json"), manifest(installed));
    }
    const host: ExtensionHost = {
        workspace: { root },
        files: { read: async () => undefined },
        capabilities: {
            list: async () => (installed === undefined ? [] : [{ id: installed, kind: "extension", config: { url: "https://x/y.git", ref: "a".repeat(40) } }]),
        },
        config: { extensionsDir: baked, historyRoot: root },
    };
    return host;
};
const token = (over: Partial<ControlTokenSummary> = {}): ControlTokenSummary => ({ id: "t1", label: "CI", scope: "read", createdAt: 1, ...over });
const tokens = (...held: ControlTokenSummary[]) => ({ list: async () => held });

it("is nobody on a sandbox with only what shipped, and somebody once an extension or a token is there", async () => {
    const plain = await sandbox();
    expect(await builtOnHere(plain, tokens())).toBe(false);
    expect(await builtOnHere(plain, tokens(token({ expiresAt: Date.now() - 1_000 })))).toBe(false);
    expect(await builtOnHere(plain, tokens(token()))).toBe(true);
    expect(await builtOnHere(await sandbox("theirs"), tokens())).toBe(true);
});

it("waits for the press when what is there cannot be read", async () => {
    const unreadable = {
        list: async (): Promise<ControlTokenSummary[]> => {
            throw new Error("unreadable");
        },
    };
    expect(await builtOnHere(await sandbox(), unreadable)).toBe(true);
});
