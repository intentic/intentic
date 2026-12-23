import { mkdtempSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ActivityEvent } from "@intentic/sandbox-contract/schemas/activity";
import { unstubbed } from "@intentic/testing";
import { extensionSecretsDocument, fileSecretVault } from "../capabilities/credentials/secret-vault.js";
import { extensionDir } from "../capabilities/extension-dirs.js";
import type { Services } from "../composition.js";
import { testConfig } from "../env.config.testing.js";
import { writeExtensionSettings } from "../extensions/extension-settings.js";
import { DAY_MS } from "../system/chore-clock.js";
import { createWorkspaceTrash } from "../workspace/files/trash/workspace-trash.js";
import { readWorkspaceFile } from "../workspace/files/workspace-files.js";
import { noteInventory } from "./note-inventory.js";
import { NOTE_DAYS } from "./note-life.js";
import { readNoteLedger, recordTurnNotes } from "./note-uses.js";
import { removeUnopenedNotes } from "./unopened-notes.js";

// A notes folder over months of work, on real files: what is opened stays, what nobody opens goes to the trash, and what
// is not the sandbox's to tidy is never touched.

const START = Date.now();
const day = (n: number): number => START + n * DAY_MS;
const MANIFEST = {
    publisher: "acme",
    name: "handbook",
    version: "1.0.0",
    engines: { intentic: "^2.94.0" },
    contributes: {
        notes: { folder: "handbook", setting: "folder", reader: "hb read" },
        settings: [{ key: "folder", type: "string", title: "Folder" }],
    },
};

const sandbox = async (notes: Record<string, string>, settings: Record<string, string> = {}) => {
    const root = mkdtempSync(join(tmpdir(), "notes-root-"));
    const historyRoot = mkdtempSync(join(tmpdir(), "notes-history-"));
    const vault = fileSecretVault(extensionSecretsDocument, join(historyRoot, "extension-secrets.json"));
    const install = extensionDir(root, "acme.handbook");
    await mkdir(install, { recursive: true });
    await writeFile(join(install, "intentic-extension.json"), JSON.stringify(MANIFEST));
    await writeExtensionSettings(root, vault, "acme.handbook", settings, new Set());
    for (const [path, text] of Object.entries(notes)) {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), text);
    }
    const said: Omit<ActivityEvent, "id" | "at">[] = [];
    const trash = createWorkspaceTrash(join(historyRoot, "trash"));
    const services = unstubbed<Services>("services", {
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        files: unstubbed<Services["files"]>("files", { read: readWorkspaceFile, trash }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", {
            list: async () => [{ id: "acme.handbook", kind: "extension", config: { url: "https://example.com/handbook.git" } }] as never,
        }),
        config: { ...testConfig, extensionsDir: "", historyRoot },
        extensionSecretVault: vault,
        activity: unstubbed<Services["activity"]>("activity", { append: async (event) => void said.push(event) }),
        logger: unstubbed<Services["logger"]>("logger", { warn: () => undefined }),
    });
    return {
        root,
        services,
        said,
        historyRoot,
        // One day on which an agent worked, opening these.
        worked: (n: number, opened: readonly string[] = [], conversationId = `day-${n}`) =>
            recordTurnNotes(services, { conversationId, touches: opened.map((path) => ({ path, how: "opened" as const })) }, day(n)),
        there: async (folder: string): Promise<string[]> => (await readdir(join(root, folder))).toSorted(),
    };
};

test("a note some conversation opens stays, one nobody opens is trashed and said so", async () => {
    const { services, worked, there, said, historyRoot, root } = await sandbox({
        "handbook/used.md": "---\ntitle: Used\n---\n",
        "handbook/unused.md": "---\ntitle: Never needed\n---\n",
        "handbook/kept.md": "---\ntitle: Kept\nkeep: true\n---\n",
        "handbook/_vocabulary.md": "# Words\n",
    });
    expect(await removeUnopenedNotes(services, day(0))).toEqual([]);
    for (let n = 1; n < NOTE_DAYS; n += 1) {
        await worked(n, n === 30 ? ["handbook/used.md"] : []);
    }
    const [folder] = await noteInventory(services, day(NOTE_DAYS - 1));
    expect(folder?.notes.map(({ path, conversations, leaves }) => [path, conversations, leaves])).toEqual([
        ["handbook/_vocabulary.md", 0, undefined],
        ["handbook/kept.md", 0, undefined],
        ["handbook/unused.md", 0, 1],
        ["handbook/used.md", 1, 31],
    ]);
    expect(await removeUnopenedNotes(services, day(NOTE_DAYS - 1))).toEqual([]);

    await worked(NOTE_DAYS);
    expect(await removeUnopenedNotes(services, day(NOTE_DAYS))).toEqual(["handbook/unused.md"]);
    expect(await there("handbook")).toEqual(["_vocabulary.md", "kept.md", "used.md"]);
    expect(said).toEqual([expect.objectContaining({ type: "notes.unopened_removed", content: expect.stringContaining(`in ${NOTE_DAYS} days of work: "Never needed"`), extra: { paths: ["handbook/unused.md"] } })]);
    // In the trash as it was, for whoever wants it back.
    const [slot] = await readdir(join(historyRoot, "trash"));
    expect(await readFile(join(historyRoot, "trash", slot ?? "", "entry"), "utf8")).toContain("Never needed");
    expect(root).not.toBe(historyRoot);
});

test("a folder the owner pointed the extension at is listed and counted, and nothing in it is ever removed", async () => {
    const { services, worked, there } = await sandbox({ "vault/mine.md": "Mine.", "handbook/old.md": "Old." }, { folder: "vault" });
    await removeUnopenedNotes(services, day(0));
    for (let n = 1; n <= NOTE_DAYS + 5; n += 1) {
        await worked(n, n === 2 ? ["vault/mine.md"] : []);
    }
    expect(await noteInventory(services, day(NOTE_DAYS + 5))).toMatchObject([{ folder: "vault", managed: false, notes: [{ path: "vault/mine.md", conversations: 1 }] }]);
    expect(await removeUnopenedNotes(services, day(NOTE_DAYS + 5))).toEqual([]);
    expect([await there("vault"), await there("handbook")]).toEqual([["mine.md"], ["old.md"]]);
});

test("a turn that touches no note writes the ledger once a day, and a printed path counts only from the declared reader", async () => {
    const { services, worked, historyRoot } = await sandbox({ "handbook/a.md": "A", "handbook/b.md": "B" });
    await worked(1);
    await worked(1, [], "another");
    await recordTurnNotes(
        services,
        {
            conversationId: "reader",
            touches: [
                { path: "handbook/a.md", how: "opened", printedBy: "hb read a" },
                { path: "handbook/b.md", how: "opened", printedBy: "ls handbook/*.md" },
            ],
        },
        day(2),
    );
    const ledger = await readNoteLedger(historyRoot);
    expect(ledger.days).toHaveLength(2);
    expect(Object.keys(ledger.notes)).toEqual(["handbook/a.md"]);
});
