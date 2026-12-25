import { errorMessage } from "@intentic/base/errors";
import type { ExtensionServerApi } from "@intentic/extension-api";
import { STATE_GROUP_DIR } from "@intentic/sandbox-contract/workspace-state";
import { z } from "zod";

// Whether the widget is actually loading, per site, to tell a chat nobody pasted apart from one whose site is not on its
// list. Kept where the daemon kept it until 2026-11-26 (`.intentic/records/webchat-installs.json`, its store/installs.ts),
// in the same shape, so the record carries over: per chat, per origin, whether it was let in, when it last loaded and
// roughly how often. A site seen for the first time, or let in or turned away where it was not before, is written at
// once: the file's write is what tells an open install panel (the manifest's `contributes.files`). Counts are flushed on
// a timer rather than per page load; a restart loses at most that many seconds.

export const INSTALLS_FILE = `${STATE_GROUP_DIR.records}/webchat-installs.json`;

const ProbeSchema = z.object({ allowed: z.boolean(), lastSeenAt: z.number(), loads: z.number() });
const InstallsFileSchema = z.record(z.string(), z.record(z.string(), ProbeSchema));
type InstallsFile = z.infer<typeof InstallsFileSchema>;

export type InstallProbe = z.infer<typeof ProbeSchema> & { readonly origin: string };

const FLUSH_MS = 30_000;
// Origins beyond this are evicted least recently seen first, so an actively installing site's entry is kept.
const MAX_ORIGINS_PER_CHAT = 20;

export interface InstallsStore {
    // Records one load of a chat's settings from a page; `allowed` is the decision actually made.
    readonly record: (chatId: string, origin: string, allowed: boolean, now: number) => void;
    // Newest first.
    readonly list: (chatId: string) => Promise<InstallProbe[]>;
    readonly flush: () => Promise<void>;
}

/** The workspace's probes. A file this version cannot read is never written over: the panel then shows this run's own. */
export const fileInstallsStore = ({ workspace, log }: Pick<ExtensionServerApi, "workspace" | "log">): InstallsStore => {
    const file = workspace.document<InstallsFile>(INSTALLS_FILE, { parse: (raw) => InstallsFileSchema.safeParse(raw).data, fallback: () => ({}), granularity: `record` });
    let memory: InstallsFile | undefined;
    let timer: NodeJS.Timeout | undefined;
    let chain: Promise<unknown> = Promise.resolve();

    // Every read and write in arrival order, so a panel opened right after a page load never reads ahead of its write.
    const serially = <T>(work: (all: InstallsFile) => T | Promise<T>): Promise<T> => {
        const next = chain.then(async () => {
            memory ??= await file.read();
            return work(memory);
        });
        // allow(silent-catch): the chain only orders the next call; this one's failure reaches its own caller through `next`
        chain = next.catch(() => undefined);
        return next;
    };

    const flush = (): Promise<void> =>
        serially(async (all) => {
            if (timer !== undefined) {
                clearTimeout(timer);
                timer = undefined;
            }
            await file.update(() => ({ ...all }));
        }).catch((error: unknown) => log(`writing the widget's install probes failed: ${errorMessage(error)}`));

    return {
        record: (chatId, origin, allowed, now) => {
            void serially((all) => {
                const origins = all[chatId] ?? {};
                const news = origins[origin]?.allowed !== allowed;
                origins[origin] = { allowed, lastSeenAt: now, loads: (origins[origin]?.loads ?? 0) + 1 };
                const entries = Object.entries(origins);
                all[chatId] =
                    entries.length <= MAX_ORIGINS_PER_CHAT
                        ? origins
                        : Object.fromEntries(entries.toSorted(([, a], [, b]) => b.lastSeenAt - a.lastSeenAt).slice(0, MAX_ORIGINS_PER_CHAT));
                if (news) {
                    void flush();
                    return;
                }
                timer ??= setTimeout(() => void flush(), FLUSH_MS);
                timer.unref();
            }).catch((error: unknown) => log(`reading the widget's install probes failed: ${errorMessage(error)}`));
        },
        list: (chatId) =>
            serially((all) =>
                Object.entries(all[chatId] ?? {})
                    .map(([origin, probe]) => ({ origin, ...probe }))
                    .toSorted((a, b) => b.lastSeenAt - a.lastSeenAt),
            ),
        flush,
    };
};
