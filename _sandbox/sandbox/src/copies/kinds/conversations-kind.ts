import { randomBytes } from "node:crypto";
import { mkdir, readdir, rename, rm, stat, utimes } from "node:fs/promises";
import { basename, join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { undefinedIfMissing } from "@intentic/base/errors";
import { plural } from "@intentic/base/format";
import { readTextIfExists, writeFileAtomic } from "@intentic/base/fs";
import { isConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { ATTACHMENTS_DIR } from "@intentic/sandbox-contract/state/workspace-state";
import { SHOWN_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { z } from "zod";
import type { Services } from "../../composition.js";
import { holdForRetire } from "../../conversations/actor/retire-hold.js";
import { forgetConversations } from "../../conversations/registry/archive.js";
import { attachmentDirs, folderOf } from "../../sessions/conversation-purge.js";
import { recordBlobNames } from "../../sessions/record/record-blob-names.js";
import { blobsRoot } from "../../sessions/record/record-blobs.js";
import { transcriptFile } from "../../sessions/transcript-record.js";
import { statePath } from "../../state-paths.js";
import { conversationsDbPath } from "../../store/conversations-db.js";
import { conversationsRoot, conversationUnit } from "../../store/conversation-units.js";
import { walkTree } from "../engine/wire/tree-index.js";
import type { CopyKind, CopyListing, ListedItem, PackedTree } from "../kind.js";
import { type ConversationRow, conversationRows, type Landing, rowsThread } from "./content/conversation-rows.js";
import { isThere } from "./content/exchange.js";

/* EVERY CONVERSATION, AS ONE THING: its transcript, the long outputs kept beside it, what was attached to it and the pages
 * it showed. They are added to what is here and replace nothing: one that is here already stays as it is. A person's
 * assistant has the same id on every sandbox, so where it is here too, the one that arrives lands beside it under a name
 * that says where it is from. Private ones stay, and so do a runtime's own session files: the next turn opens a session
 * from the transcript. */

export type ConversationsKindDeps = Pick<
    Services,
    | "config"
    | "logger"
    | "conversationsDb"
    | "agents"
    | "agentWorktrees"
    | "conversations"
    | "transcripts"
    | "saidIndex"
    | "events"
    | "s2sIdentity"
    | "purgeConversationState"
>;

const ID = "conversations:all";
// More than this is years of work, and gigabytes: taken along when somebody asks for it.
const RECOMMENDED_MAX = 200;

const DocumentSchema = z.object({ v: z.literal(1), from: z.string() });
const UndoSchema = z.object({ keep: z.string() });

// Which conversations land, and under which id, a line each: written before the first is moved.
const landingText = (landing: readonly Landing[]): string => landing.map(({ id, as }) => `${id} ${as}\n`).join("");
// How long each transcript was once all of them had landed: one that is longer since was gone on with here.
const landedText = (sizes: ReadonlyMap<string, number>): string => [...sizes].map(([as, bytes]) => `${as} ${bytes}\n`).join("");
const pairsIn = async (path: string): Promise<[string, string][] | undefined> =>
    (await readTextIfExists(path))?.split("\n").flatMap((line): [string, string][] => {
        const [first, second] = line.split(" ");
        return first === undefined || second === undefined ? [] : [[first, second]];
    });

const isHash = /^[0-9a-f]{64}\.zst$/u;
const WAS = /^was-(.+)-([0-9a-z]+)$/u;

const landsBeside = ({ id, createdAt }: Pick<ConversationRow, "id" | "createdAt">): string => `was-${id}-${createdAt.toString(36)}`;

// What a conversation is to both ends: an assistant's id alone would say that two of them are one.
const partOf = ({ id, home, createdAt }: ConversationRow): string => {
    const [, was, at] = WAS.exec(id) ?? [];
    return was !== undefined && at !== undefined ? `${was}@${Number.parseInt(at, 36)}` : home ? `${id}@${createdAt}` : id;
};

export const conversationsKind = (deps: ConversationsKindDeps): CopyKind => {
    const { config, conversationsDb, logger } = deps;
    const { workspaceRoot: root, historyRoot } = config;
    const threads = rowsThread();
    const attachments = join(root, ATTACHMENTS_DIR);
    const pages = statePath(root, ".intentic/records/artifacts/", "pages");
    const shown = join(root, SHOWN_DIR);

    const sizeOf = async (id: string): Promise<number> => (await stat(transcriptFile(historyRoot, id)).catch(undefinedIfMissing))?.size ?? 0;

    // Everything beside the rows, less what the private ones name.
    const treesOf = async (rows: readonly ConversationRow[]): Promise<PackedTree[]> => {
        const travels = new Set(rows.filter(({ sealed }) => !sealed).map(({ id }) => id));
        const folders = new Set([...travels].map(folderOf));
        const [names, blobs, uploads] = [recordBlobNames(), new Set<string>(), new Set<string>()];
        for (const { id } of rows.filter(({ sealed }) => sealed)) {
            for (const hash of await names.namesOf(transcriptFile(historyRoot, id))) {
                blobs.add(`${hash}.zst`);
            }
            const entry = deps.agents.entry(id);
            for (const folder of entry === undefined ? [] : attachmentDirs((await deps.transcripts.read(entry)).map((row) => JSON.stringify(row)))) {
                uploads.add(folder);
            }
        }
        const top = (path: string): string => path.split("/", 1)[0] ?? "";
        const trees: PackedTree[] = [
            {
                name: "units",
                from: conversationsRoot(historyRoot),
                onto: "history",
                skip: (path, isDirectory) =>
                    isDirectory ? !travels.has(path) : !travels.has(top(path)) || !basename(path).startsWith("transcript.jsonl"),
            },
            {
                name: "blobs",
                from: blobsRoot(historyRoot),
                onto: "history",
                skip: (path, isDirectory) => !isDirectory && (!isHash.test(basename(path)) || blobs.has(basename(path))),
            },
            { name: "attachments", from: attachments, onto: "workspace", skip: (path) => uploads.has(top(path)) },
            { name: "pages", from: pages, onto: "workspace", skip: (path) => !folders.has(top(path)) },
            { name: "shown", from: shown, onto: "workspace", skip: (path) => !folders.has(top(path)) },
        ];
        const there = await Promise.all(trees.map(async ({ from }) => await isThere(from)));
        return trees.filter((_, index) => there[index]);
    };

    // Moves each thing in a staged folder to its place, unless one is there: those are named by what they are or whose. Not
    // stopped half way: it is renames, and what is moved without its conversation is nobody's.
    const moveIn = async (from: string | undefined, to: string, nameHere: (name: string) => string | undefined = (name) => name): Promise<void> => {
        const names = from === undefined ? [] : ((await readdir(from).catch(undefinedIfMissing)) ?? []);
        if (from === undefined || names.length === 0) {
            return;
        }
        await mkdir(to, { recursive: true });
        const now = new Date();
        await mapPool(names, 16, async (name) => {
            const here = nameHere(name);
            if (here === undefined || (await isThere(join(to, here)))) {
                return;
            }
            // What nobody owns yet is swept once it is old (store/conversation-units.ts, record/record-blobs.ts), and this is
            // owned only in a moment.
            await utimes(join(from, name), now, now);
            await rename(join(from, name), join(to, here));
        });
    };

    return {
        kind: "conversations",
        list: async ({ fingerprint }) => {
            const rows = conversationRows(deps.agents);
            const travelling = rows.filter(({ sealed }) => !sealed);
            const stay = rows.length - travelling.length;
            if (travelling.length === 0) {
                return [];
            }
            const item: ListedItem = {
                id: ID,
                label: "Conversations",
                detail: `${plural(travelling.length, "conversation")}${stay === 0 ? "" : `, ${plural(stay, "private one")} not among them`}`,
                credentials: false,
                changedAt: travelling.reduce((latest, { updatedAt }) => Math.max(latest, updatedAt), 0),
                parts: travelling.map((row) => fingerprint("conversation/1", partOf(row))),
                recommended: travelling.length <= RECOMMENDED_MAX,
            };
            return [item];
        },
        measure: async (_id, { signal }: CopyListing) => {
            let bytes = 0;
            for (const tree of await treesOf(conversationRows(deps.agents))) {
                for await (const batch of walkTree(tree, signal)) {
                    bytes += batch.reduce((sum, entry) => sum + (entry[0] === "f" ? entry[3] : 0), 0);
                }
            }
            return { bytes };
        },
        pack: async (_id, { signal }) => {
            const rows = conversationRows(deps.agents);
            // Swept from there should this process die.
            const scratch = join(historyRoot, "trash", `copying-conversations-${randomBytes(4).toString("hex")}-${Date.now()}`);
            const release = async (): Promise<void> => await rm(scratch, { recursive: true, force: true });
            try {
                await mkdir(scratch, { recursive: true, mode: 0o700 });
                const snapshot = join(scratch, "conversations.db");
                // Read from the file, which holds what memory does only once it is flushed.
                await conversationsDb.flushed();
                await threads.snapshot(
                    conversationsDbPath(historyRoot),
                    snapshot,
                    rows.filter(({ sealed }) => !sealed).map(({ id }) => id),
                );
                signal.throwIfAborted();
                const { name } = await deps.s2sIdentity.document();
                return {
                    document: { v: 1, from: name } satisfies z.infer<typeof DocumentSchema>,
                    trees: [{ name: "rows", from: snapshot, onto: "history" }, ...(await treesOf(rows))],
                    release,
                };
            } catch (error) {
                await release();
                throw error;
            }
        },
        place: async ({ document, tree, keep, say }) => {
            const { from } = DocumentSchema.parse(document);
            const kept = await keep("history");
            const rows = tree("rows");
            const units = tree("units");
            const [known, landed] = [await pairsIn(join(kept, "landing")), await pairsIn(join(kept, "landed"))];
            if (landed !== undefined) {
                return { undo: { keep: kept } satisfies z.infer<typeof UndoSchema> };
            }
            if (rows === undefined) {
                throw new Error("They did not arrive whole. Try again.");
            }
            let landing: readonly Landing[] = known?.map(([id, as]) => ({ id, as })) ?? [];
            if (known === undefined) {
                const here = new Map(conversationRows(deps.agents).map((row) => [row.id, row]));
                const arrived = await threads.read(rows);
                // One this build cannot read is on no board and still here, with its folder.
                const unread = new Set<string>();
                for (const { id } of arrived) {
                    if (
                        !here.has(id) &&
                        (await isThere(conversationUnit(historyRoot, id))) &&
                        conversationsDb.rowsOf(id)["conversation"] !== undefined
                    ) {
                        unread.add(id);
                    }
                }
                landing = arrived.flatMap((row): Landing[] => {
                    const mine = here.get(row.id);
                    if (mine === undefined) {
                        return unread.has(row.id) ? [] : [{ id: row.id, as: row.id }];
                    }
                    const beside = landsBeside(row);
                    return row.home && mine.createdAt !== row.createdAt && !here.has(beside) && isConversationId(beside)
                        ? [{ id: row.id, as: beside }]
                        : [];
                });
                await writeFileAtomic(join(kept, "landing"), landingText(landing), 0o600);
            }
            say({ detail: plural(landing.length, "conversation") });
            const names = new Map(landing.map(({ id, as }) => [id, as]));
            const folders = new Map(landing.map(({ id, as }) => [folderOf(id), folderOf(as)]));
            // A folder no conversation owned is in the way of one that comes: it goes aside.
            for (const { id, as } of units === undefined ? [] : landing) {
                const place = conversationUnit(historyRoot, as);
                if ((await isThere(join(units ?? "", id))) && (await isThere(place))) {
                    await mkdir(join(kept, "units"), { recursive: true });
                    await rename(place, join(kept, "units", as));
                }
            }
            await moveIn(units, conversationsRoot(historyRoot), (name) => names.get(name));
            // Each two digits of a name its own folder.
            const blobs = tree("blobs");
            for (const digits of blobs === undefined ? [] : await readdir(blobs)) {
                await moveIn(join(blobs ?? "", digits), join(blobsRoot(historyRoot), digits));
            }
            await moveIn(tree("attachments"), attachments);
            await moveIn(tree("pages"), pages, (name) => folders.get(name));
            await moveIn(tree("shown"), shown, (name) => folders.get(name));
            // Last, and at once: from here on they are on the board.
            const missing = landing.filter(({ as }) => deps.agents.entry(as) === undefined);
            if (missing.length > 0) {
                await threads.land(rows, missing, `Assistant on ${from}`);
                await conversationsDb.adopt(rows, (ids) => deps.agents.adopted(ids));
            }
            await writeFileAtomic(
                join(kept, "landed"),
                landedText(new Map(await Promise.all(landing.map(async ({ as }) => [as, await sizeOf(as)] as const)))),
                0o600,
            );
            void deps.saidIndex
                .backfill()
                .catch((error: unknown) => logger.warn({ err: error }, "copies: indexing the conversations that arrived failed"));
            return { undo: { keep: kept } satisfies z.infer<typeof UndoSchema> };
        },
        undo: async (_id, undo) => {
            const landed = (await pairsIn(join(UndoSchema.parse(undo).keep, "landed"))) ?? [];
            const held = new Map<string, () => void>();
            try {
                // Read once no turn can begin in it: one gone on with here is somebody's now, and stays.
                for (const [as, bytes] of landed) {
                    const hold = holdForRetire(deps, as, () => deps.agents.entry(as) !== undefined, true);
                    if ("refusal" in hold) {
                        continue;
                    }
                    held.set(as, hold.letGo);
                    if ((await sizeOf(as)) !== Number(bytes)) {
                        hold.letGo();
                        held.delete(as);
                    }
                }
                const gone = [...held.keys()].flatMap((as) => deps.agents.entry(as) ?? []);
                logger.info({ gone: gone.length, stay: landed.length - gone.length }, "copies: taking conversations out again");
                await forgetConversations(deps, gone);
            } finally {
                held.forEach((letGo) => letGo());
            }
        },
    };
};
