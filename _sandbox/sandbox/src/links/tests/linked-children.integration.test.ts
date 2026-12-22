import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { listSubagentSessions } from "../../agent/subagents/subagents.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import type { Said } from "../../seams/turn-starter.js";
import { createLinkedChildren } from "../linked-children.js";
import { linkedChildrenDocument, type StoredChild, type StoredChildren } from "../linked-children-store.js";

// What a boot makes of the tasks on file that were handed over a link card or a pairing, before contacts: nothing brings
// their status here any more, so one still open ends as failed, its parent told once, and a settled one keeps its report.

const NOW = 1_800_000_000_000;
let root: string;

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "intentic-linked-children-"));
});
afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

const boot = (historyPath: string) => {
    const { conversations } = memoryFleet();
    const said: Said[] = [];
    const linked = createLinkedChildren({
        conversations,
        entryOf: () => ({ title: "Release check" }),
        profileOf: () => ({ agent: "claude", model: "claude-opus-5-5" }),
        inboundHops: async () => undefined,
        doors: {
            turns: {
                say: async (words) => {
                    said.push(words);
                    return { delivered: "started", run: "run-wake" };
                },
            },
        },
        logger: { info: () => undefined, warn: () => undefined },
        historyPath,
    });
    return { linked, said, roster: () => listSubagentSessions(conversations) };
};

test("a task handed over before contacts and still open ends as failed at boot, its parent told once", async () => {
    const path = join(root, linkedChildrenDocument.path);
    const common = { parent: "brave-parent-1", link: "ops", url: "https://ops.test", sandbox: "ops", startedAt: NOW } satisfies Partial<StoredChild>;
    const open: StoredChild = { ...common, id: "link-open", remote: "far-1", description: "Check the release" };
    const settled: StoredChild = { ...common, id: "link-settled", remote: "far-2", settledAt: NOW, report: "All green." };
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify({ children: [open, settled] } satisfies StoredChildren));

    const first = boot(path);
    await first.linked.resume();

    expect(first.said).toHaveLength(1);
    expect(first.said[0]).toMatchObject({ turn: { conversationId: "brave-parent-1" } });
    expect(JSON.stringify(first.said[0])).toContain('a contact with \\"ops\\" can take it on');
    expect(first.roster()).toMatchObject([{ id: "link-open", status: "failed" }]);
    expect(first.linked.report("link-settled")).toBe("All green.");
    const filed: StoredChildren = linkedChildrenDocument.schema.parse(JSON.parse(await readFile(path, "utf8")));
    expect(filed.children.every((child) => child.settledAt !== undefined)).toBe(true);

    // The next boot finds it settled, and tells nobody again.
    const second = boot(path);
    await second.linked.resume();
    expect(second.said).toEqual([]);
});
