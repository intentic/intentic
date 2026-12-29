import { downloadsContract } from "@intentic/sandbox-contract/contracts/downloads.contract";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { implement } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { callerFence } from "../auth/caller-fence.js";
import { landEveryKept, removeDownload, unlandedDownloads } from "../browser/downloads/browser-downloads.js";
import { wireDownload } from "../browser/downloads/download-tracker.js";
import type { Services } from "../composition.js";
import { opt } from "../opt.js";
import { refusedWith } from "../http/refusal.js";
import { askerOf } from "../s2s/askers.js";
import { partyOf, readable } from "../s2s/messages/message-readers.js";
import { askerDepsOf } from "../s2s/s2s-wiring.js";
import { arriving, DOWNLOADS_FOLDER } from "../workspace/downloads/landing.js";
import { fenceOpens } from "../workspace/layout/workspace-fence.js";
import { arrivingFiles, fetchedFiles, landedFiles, listed, messageFiles, pcFile } from "./downloads-list.js";

// `downloads.*`: what arrived here, cut to what the caller may read: the folder behind their fence, the browser's own to
// whoever may work it (a maintainer), and each contact's files to whoever reads that contact's messages.

export type DownloadsListDeps = Pick<Services, "workspace" | "s2s" | "agents" | "ownerEmail" | "members" | "logger" | "filing">;

const worksTheBrowser = (context: OrpcContext): boolean => tierAtLeast(context.actor.reach.tier, "maintainer");

export const createDownloadsListRoutes = (services: DownloadsListDeps) => {
    const i = implement(downloadsContract).$context<OrpcContext>();
    const { root } = services.workspace;
    // Once a daemon: what a browser kept apart before downloads landed here (browser/downloads/download-files.ts landKept).
    let kept: Promise<void> | undefined;

    const fromContacts = async (context: OrpcContext) => {
        const asker = await askerOf(askerDepsOf(services), context);
        const [rows, threads] = await Promise.all([services.s2s.contacts.list(), services.s2s.threads.list()]);
        const byId = new Map(rows.map((row) => [row.id, row]));
        return { byId, threads: threads.filter((thread) => readable(asker, partyOf(thread, byId.get(thread.contact)))) };
    };

    return {
        list: i.list.handler(async ({ context }) => {
            kept ??= landEveryKept(root).catch((error: Error) =>
                services.logger.warn({ err: error }, "downloads: what the browser kept apart could not be moved into downloads/"),
            );
            await kept;
            const fence = callerFence(context.actor.reach);
            const seesFolder = fenceOpens(fence, DOWNLOADS_FOLDER);
            const here = seesFolder ? await landedFiles(root) : { files: [], copied: new Set<string>() };
            // what was filed is where the caller may look, or is not theirs to hear of; nor is a folder's name.
            const seen = here.files
                .filter(({ path = "" }) => fenceOpens(fence, path))
                .map(({ suggested, sure, ...file }) => (suggested !== undefined && fenceOpens(fence, suggested) ? { ...file, suggested, ...opt("sure", sure) } : file));
            // On the PC this sandbox came with, which has it only while its owner is alone in here.
            const onPc = seesFolder ? (await services.filing.pcFiles()).map(pcFile) : [];
            const unlanded = worksTheBrowser(context) ? unlandedDownloads() : [];
            const failures = new Map(unlanded.flatMap(({ id, failure }) => (failure === undefined ? [] : [[id, failure] as const])));
            const { byId, threads } = await fromContacts(context);
            return {
                files: listed([
                    ...seen,
                    ...onPc,
                    ...fetchedFiles(unlanded.map(wireDownload), failures),
                    ...(seesFolder ? arrivingFiles(arriving.list()) : []),
                    ...messageFiles(threads, byId, here.copied),
                ]),
            };
        }),
        stop: i.stop.handler(async ({ input, context }) => {
            const id = /^browser:(.+)$/u.exec(input.id)?.[1];
            if (id === undefined || !worksTheBrowser(context)) {
                throw refusedWith(404, "that is no download you can stop");
            }
            const unlanded = unlandedDownloads().some((record) => record.id === id);
            if (unlanded) {
                await removeDownload(id, async () => undefined);
            }
            return { ok: true as const };
        }),
    };
};
