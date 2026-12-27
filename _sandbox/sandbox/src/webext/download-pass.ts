import type { WebExtDownloadPass } from "@intentic/sandbox-contract/schemas/webext";
import type { OrpcContext } from "../app-env.js";
import { callerEditFence } from "../auth/caller-fence.js";
import { DEFAULT_SAVE_FOLDER } from "../browser/downloads/download-files.js";
import type { Services } from "../composition.js";
import { refusedWith } from "../http/refusal.js";
import { fenceOpens } from "../workspace/layout/workspace-fence.js";

/* A PASS FOR ONE DOWNLOAD (2026-12-27), so that "Send to <sandbox>" in Intentic Browser needs no connection between the two:
 * the person's own session in the editor asks for it, and the browser sends with it. It is a ticket (media-tickets.ts), so
 * it goes where the person's others go when they are signed out or removed. */

// A browser keeps to tokens that begin with a letter, which a ticket may not.
const PREFIX = "iws_";
// Long enough for the largest file over a slow line.
const PASS_MS = 8 * 60 * 60_000;

const subjectOf = (upload: string): string => `webext-download:${upload}`;

export const mintDownloadPass = (services: Pick<Services, "mediaTickets">, upload: string, caller: OrpcContext["identity"]): WebExtDownloadPass => {
    if (!fenceOpens(callerEditFence(caller), DEFAULT_SAVE_FOLDER)) {
        throw refusedWith(403, "Files sent here land in a folder outside your access to this sandbox.");
    }
    const { ticket, expiresAt } = services.mediaTickets.mint(subjectOf(upload), PASS_MS, caller?.email);
    return { pass: `${PREFIX}${ticket}`, expiresAt };
};

/** Whether `bearer` is a live pass for `upload`. */
export const isPassFor = (services: Pick<Services, "mediaTickets">, bearer: string, upload: string): boolean =>
    bearer.startsWith(PREFIX) && services.mediaTickets.valid(bearer.slice(PREFIX.length), subjectOf(upload));
