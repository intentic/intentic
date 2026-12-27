import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, open, realpath } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { isInside } from "@intentic/base/contained";
import { PHONE_APK_MAX_BYTES, PHONE_FILE_TICKET_TTL_MS, PHONE_INSTALL_TOOL } from "@intentic/sandbox-contract/protocol/doors/phone-links";
import { z } from "zod";
import type { RpcMessage } from "../agent/tools/turn-mounts.js";
import type { PeerCallRoute } from "../peers/peer-routes.js";
import { inWorktree, type WorktreeMapping } from "../workload/worktree-paths.js";

// An app the agent built, on its way to the owner's phone (`install_app`), released only for a call an agent's turn
// actually made, as a file is to the owner's browser (webext/file-tickets.ts). The phone never asks for a file by path: the
// daemon sees the call on its way there, checks that the path is an APK in the workspace or that conversation's own
// checkout, and adds a one-time ticket to its arguments; the app presents the ticket at its own door (POST
// /system/phones/file, on its enrollment token) and the bytes come back on that answer. So a leaked phone token reads no
// file at all. Whether the person is asked, and what may be installed, is the phone's half. Tickets live in this process's
// memory alone: a restart forgets them and the call fails.

// The folders an APK may leave from: the workspace, and a conversation's checkout standing in for it.
export interface ApkPlaces {
    readonly root: string;
    readonly checkout?: WorktreeMapping;
}

interface Ticket {
    readonly card: string;
    // As the agent asked for it, looked at again when it is collected.
    readonly asked: string;
    readonly places: ApkPlaces;
    readonly expiresAt: number;
}

interface Refused {
    readonly ok: false;
    readonly refusal: string;
}

// `file` is open: whoever is handed it reads it to its end or closes it.
type OpenedApk = { readonly ok: true; readonly file: FileHandle; readonly name: string; readonly bytes: number } | Refused;
type ApkCollection = Extract<OpenedApk, { ok: true }> | (Refused & { readonly status: 403 | 404 | 410 });

export interface ApkTicketDesk {
    // The agent's call with a ticket in its arguments, when it is an `install_app`; a refusal the agent reads when what it
    // names is no APK it may send; undefined for every other message, which goes on as it came.
    readonly route: (card: string, message: RpcMessage, placesOf: () => ApkPlaces) => Promise<PeerCallRoute | undefined>;
    readonly collect: (card: string, ticket: string) => Promise<ApkCollection>;
}

// 256 bits: a ticket is a bearer for one file for as long as it lives.
const TICKET_BYTES = 32;

const CalledSchema = z.looseObject({ name: z.literal(PHONE_INSTALL_TOOL), arguments: z.looseObject({ path: z.string().min(1) }) });

// An APK is a ZIP archive, which begins with its first entry.
const ZIP_MAGIC = Buffer.from("PK\u0003\u0004", "latin1");

const refused = (refusal: string): Refused => ({ ok: false, refusal });
const megabytes = (bytes: number): number => Math.round(bytes / 1_048_576);

// The APK `asked` names (absolute, or from the workspace root), judged by what was opened rather than by its name, so
// neither a link to something else nor a file swapped in between gets past.
const openApk = async (asked: string, places: ApkPlaces): Promise<OpenedApk> => {
    const path = inWorktree(resolve(places.root, asked), places.checkout);
    // Without waiting, so a pipe of that name does not hold the open.
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK).catch(undefinedIfMissing);
    if (file === undefined) {
        return refused(`There is no file at ${asked}. Name an .apk in the workspace, by its full path or from the workspace's root.`);
    }
    const judged = await judge(file, asked, places).catch(async (error: unknown) => {
        await file.close();
        throw error;
    });
    if (!judged.ok) {
        await file.close();
    }
    return judged;
};

const judge = async (file: FileHandle, asked: string, places: ApkPlaces): Promise<OpenedApk> => {
    const [info, real] = await Promise.all([file.stat(), realpath(`/proc/self/fd/${String(file.fd)}`)]);
    const roots = await Promise.all([places.root, ...(places.checkout === undefined ? [] : [places.checkout.worktree])].map((root) => realpath(root)));
    if (!roots.some((root) => isInside(root, real))) {
        return refused(`${asked} is outside the workspace: copy the .apk into it first.`);
    }
    const head = Buffer.alloc(ZIP_MAGIC.length);
    if (!info.isFile() || !real.toLowerCase().endsWith(".apk") || (await file.read(head, 0, head.length, 0)).bytesRead < head.length || !head.equals(ZIP_MAGIC)) {
        return refused(`${asked} is not an .apk file. One .apk is what a phone installs: not an .aab, a folder or a set of splits.`);
    }
    if (info.size > PHONE_APK_MAX_BYTES) {
        return refused(`${asked} is ${megabytes(info.size)} MB; at most ${megabytes(PHONE_APK_MAX_BYTES)} MB can be sent to a phone. Build it for one processor (arm64-v8a) to make it smaller.`);
    }
    return { ok: true, file, name: basename(real), bytes: info.size };
};

export const createApkTickets = ({ now = Date.now }: { readonly now?: () => number } = {}): ApkTicketDesk => {
    const tickets = new Map<string, Ticket>();
    // Expired tickets are dropped as new ones are made, so a call that never collected leaves nothing behind for long.
    const sweep = (): void => {
        for (const [ticket, entry] of tickets) {
            if (now() > entry.expiresAt) {
                tickets.delete(ticket);
            }
        }
    };
    return {
        route: async (card, message, placesOf) => {
            const called = message.method === "tools/call" ? CalledSchema.safeParse(message.params) : undefined;
            if (called?.success !== true) {
                // Another message, or a call the phone's own schema refuses.
                return undefined;
            }
            const { path: asked } = called.data.arguments;
            const places = placesOf();
            const opened = await openApk(asked, places);
            if (!opened.ok) {
                return { refusal: opened.refusal };
            }
            await opened.file.close();
            sweep();
            const ticket = randomBytes(TICKET_BYTES).toString("base64url");
            tickets.set(ticket, { card, asked, places, expiresAt: now() + PHONE_FILE_TICKET_TTL_MS });
            // Whatever the agent put in `ticket` is replaced: only one this daemon minted opens the door.
            return { id: card, message: { ...message, params: { ...called.data, arguments: { ...called.data.arguments, ticket } } } };
        },
        collect: async (card, ticket) => {
            const entry = tickets.get(ticket);
            // One ticket, one collection, whatever comes of it.
            tickets.delete(ticket);
            if (entry === undefined) {
                return { status: 404, ...refused("that ticket is not one this sandbox issued, or it was already used") };
            }
            if (entry.card !== card) {
                return { status: 403, ...refused("that ticket was issued to another phone") };
            }
            if (now() > entry.expiresAt) {
                return { status: 410, ...refused(`that ticket expired: a phone has ${PHONE_FILE_TICKET_TTL_MS / 1000} s to collect the file`) };
            }
            const opened = await openApk(entry.asked, entry.places);
            return opened.ok ? opened : { status: 403, ...opened };
        },
    };
};
