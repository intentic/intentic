import { randomBytes } from "node:crypto";
import type { S2sCopyPacked, S2sCopyWant } from "@intentic/sandbox-contract/schemas/s2s";
import type { Logger } from "pino";
import type { CopyKind, PackedItem } from "../../kind.js";
import { CopyRefusal } from "../wire/asks.js";
import { walkTree } from "../wire/tree-index.js";
import type { FileToSend } from "./send-files.js";

// ITEMS PACKED AND BEING READ. A pack is a list of files where they are, never a copy of them, so it lives in memory: the
// target asks for its files by number and nothing outside the list can be named. One nobody read for a while is let go (its
// snapshot with it), and the target packs the item again, which costs a walk and no file it already has.

const IDLE_MS = 10 * 60 * 1000;

interface HeldPack {
    readonly offer: string;
    readonly job: string;
    readonly trees: readonly { readonly root: string; readonly paths: (string | undefined)[] }[];
    readonly release: () => Promise<void>;
    idle: ReturnType<typeof setTimeout> | undefined;
}

export interface Packs {
    // The lines that answer `pack`: the item, then each tree's index.
    readonly packed: (
        owner: { readonly offer: string; readonly job: string },
        kind: CopyKind,
        id: string,
        credentials: boolean,
        signal: AbortSignal,
    ) => AsyncGenerator<unknown, void>;
    // The files a `bytes` ask names, where they are.
    readonly files: (
        offer: string,
        pack: string,
        tree: number,
        want: readonly S2sCopyWant[],
    ) => { readonly root: string; readonly files: readonly FileToSend[] };
    readonly release: (offer: string, pack: string) => Promise<void>;
    // Everything packed for an offer, or for one copy under it.
    readonly releaseAll: (offer: string, job?: string) => Promise<void>;
}

export const createPacks = (logger: Pick<Logger, "warn">): Packs => {
    const held = new Map<string, HeldPack>();

    const letGo = async (id: string): Promise<void> => {
        const pack = held.get(id);
        if (pack === undefined) {
            return;
        }
        held.delete(id);
        clearTimeout(pack.idle);
        await pack.release();
    };

    const touched = (id: string, pack: HeldPack): void => {
        clearTimeout(pack.idle);
        pack.idle = setTimeout(() => void letGo(id), IDLE_MS);
        pack.idle.unref();
    };

    const releaserOf = (item: PackedItem): (() => Promise<void>) => {
        let released: Promise<void> | undefined;
        return async () => {
            released ??= (item.release?.() ?? Promise.resolve()).catch((error: unknown) =>
                logger.warn({ err: error }, "copies: letting go of a packed item failed"),
            );
            await released;
        };
    };

    return {
        async *packed(owner, kind, id, credentials, signal) {
            const item = await kind.pack(id, { credentials, signal });
            const pack: HeldPack = {
                ...owner,
                trees: item.trees.map(({ from }) => ({ root: from, paths: [] })),
                release: releaserOf(item),
                idle: undefined,
            };
            const packId = randomBytes(12).toString("hex");
            let whole = false;
            try {
                yield {
                    pack: packId,
                    document: item.document ?? null,
                    trees: item.trees.map(({ name, onto }) => ({ name, onto })),
                } satisfies S2sCopyPacked;
                for (const [at, tree] of item.trees.entries()) {
                    const paths = pack.trees[at]?.paths ?? [];
                    for await (const entries of walkTree(tree, signal)) {
                        for (const entry of entries) {
                            paths.push(entry[0] === "f" ? entry[1] : undefined);
                        }
                        yield { tree: at, entries };
                    }
                }
                whole = true;
                held.set(packId, pack);
                touched(packId, pack);
            } finally {
                if (!whole) {
                    await pack.release();
                }
            }
        },
        files: (offer, id, tree, want) => {
            const pack = held.get(id);
            const at = pack?.trees[tree];
            if (pack === undefined || pack.offer !== offer || at === undefined) {
                throw new CopyRefusal("This is no longer packed.", "gone");
            }
            touched(id, pack);
            const files = want.map(([n, from, length]): FileToSend => {
                const path = at.paths[n];
                if (path === undefined) {
                    throw new CopyRefusal("There is no such file in what was packed.", "gone");
                }
                return from === undefined || length === undefined ? { n, path } : { n, path, from, length };
            });
            return { root: at.root, files };
        },
        release: async (offer, id) => {
            if (held.get(id)?.offer === offer) {
                await letGo(id);
            }
        },
        releaseAll: async (offer, job) => {
            await Promise.all(
                [...held].filter(([, pack]) => pack.offer === offer && (job === undefined || pack.job === job)).map(async ([id]) => letGo(id)),
            );
        },
    };
};
