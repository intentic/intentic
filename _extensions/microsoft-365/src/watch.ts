import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "@intentic/base/fs";
import { catchUp, type GatewayCtx, type ListenerMessage, type MailHeader, receivedFrom } from "@intentic/connector-runtime";
import { signInKey } from "./accounts.js";
import { SignInError } from "./auth.js";
import { type Graph, GraphError, type Page, query } from "./graph.js";

// New Outlook mail as listener events. Graph push needs a public HTTPS endpoint the sandbox does not have, so this polls
// the inbox's delta query once a minute. The first poll only records where the inbox stands, so connecting never
// replays old mail; the cursor moves only once its whole batch was handed to the daemon, and what was handed over
// already is kept beside it, so a failure half-way neither skips a message nor tells one twice (catchUp).

export interface MailChange {
    id: string;
    subject?: string;
    bodyPreview?: string;
    receivedDateTime?: string;
    from?: { emailAddress?: { address?: string; name?: string } };
    toRecipients?: { emailAddress?: { address?: string } }[];
    "@removed"?: { reason?: string };
}

const POLL_MS = 60_000;
const FIELDS = "id,subject,bodyPreview,receivedDateTime,from,toRecipients";

export interface MailDelta {
    readonly cursor: string;
    // What arrived since the cursor that was asked with, oldest first; nothing on the first poll.
    readonly arrived: readonly MailChange[];
}

export const deltaMail = async (graph: Graph, cursor: string | undefined): Promise<MailDelta> => {
    let next: string | undefined = cursor ?? `/me/mailFolders/inbox/messages/delta?${query({ $select: FIELDS, changeType: "created" })}`;
    const visited = new Set<string>();
    const arrived: MailChange[] = [];
    while (next !== undefined) {
        if (visited.has(next)) {
            throw new Error("Graph delta pagination repeated a page");
        }
        visited.add(next);
        const page: Page<MailChange> = await graph.call(next);
        if (cursor !== undefined) {
            arrived.push(...(page.value ?? []).filter((message) => message["@removed"] === undefined));
        }
        if (page["@odata.deltaLink"] !== undefined) {
            const receivedAt = (message: MailChange): number => Date.parse(message.receivedDateTime ?? "") || 0;
            return { cursor: page["@odata.deltaLink"], arrived: arrived.toSorted((a, b) => receivedAt(a) - receivedAt(b)) };
        }
        next = page["@odata.nextLink"];
    }
    throw new Error("Graph's delta answer carried no cursor");
};

// How far the watcher has read: Graph's cursor, and which of the batch after it was already told.
interface Mark {
    readonly cursor?: string;
    readonly told?: readonly string[];
}

// One cursor file per card and sign-in: a fresh sign-in may be someone else's mailbox, whose cursor this is not.
const cursorPath = (ctx: GatewayCtx, graph: Graph): string =>
    join(ctx.api.stateDir, `${Buffer.from(graph.account.id).toString("base64url")}-${signInKey(graph.account)}-mail.json`);

const readMark = async (path: string): Promise<Mark> => {
    try {
        // SAFETY: only `saveMark` writes this file; a cursor Graph no longer accepts answers 410 and re-baselines.
        return JSON.parse(await readFile(path, "utf8")) as Mark;
    } catch (error) {
        // SAFETY: a failed read from node:fs is a system error carrying `code`; anything else is rethrown unread.
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return {};
        }
        throw error;
    }
};

const saveMark = async (path: string, mark: Mark): Promise<void> => {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFileAtomic(path, JSON.stringify(mark), 0o600);
};

// The mail's own headers, for whether Exchange found its From line was not forged. The delta query does not carry them, and a
// read that fails leaves the address a claim rather than the mail unheard.
export const headersOf = async (ctx: GatewayCtx, graph: Graph, id: string): Promise<readonly MailHeader[]> => {
    try {
        const read = await graph.call<{ internetMessageHeaders?: MailHeader[] }>(`/me/messages/${encodeURIComponent(id)}?${query({ $select: "internetMessageHeaders" })}`);
        return read.internetMessageHeaders ?? [];
    } catch (error) {
        ctx.log.warn({ err: error, account: graph.account.id }, "Outlook mail: its headers could not be read, so its sender goes unverified");
        return [];
    }
};

export const listenerMessage = (graph: Graph, own: string, message: MailChange, headers: readonly MailHeader[]): ListenerMessage => {
    const sender = message.from?.emailAddress;
    return {
        provider: "microsoft365",
        type: "mail",
        id: message.id,
        channelId: "inbox",
        author: { id: sender?.address ?? "", name: sender?.name ?? sender?.address ?? "" },
        content: `${message.subject ?? ""}\n\n${(message.bodyPreview ?? "").slice(0, 600)}`,
        timestamp: message.receivedDateTime ?? new Date().toISOString(),
        mentioned: message.toRecipients?.some((recipient) => recipient.emailAddress?.address?.toLowerCase() === own) ?? false,
        parameters: sender?.address === undefined ? [] : receivedFrom({ address: sender.address, name: sender.name }, "microsoft", headers),
        extra: { account: graph.account.id, messageId: message.id, subject: message.subject },
    };
};

export interface MailWatcher {
    readonly stop: () => void;
    readonly alive: () => boolean;
}

export const watchMail = async (ctx: GatewayCtx, graph: Graph, fatal: (detail: string) => void): Promise<MailWatcher> => {
    const path = cursorPath(ctx, graph);
    let mark = await readMark(path);
    // Fails the open on a sign-in Microsoft already refuses, rather than a watcher that finds out a minute later.
    const profile = await graph.call<{ mail?: string; userPrincipalName?: string }>("/me?$select=mail,userPrincipalName");
    const own = (profile.mail ?? profile.userPrincipalName ?? "").toLowerCase();
    let running = true;
    let polling = false;
    const save = async (next: Mark): Promise<void> => {
        await saveMark(path, next);
        mark = next;
    };
    const poll = async (): Promise<void> => {
        if (!running || polling) {
            return;
        }
        polling = true;
        try {
            const { cursor, arrived } = await deltaMail(graph, mark.cursor);
            const done = await catchUp({
                found: arrived,
                idOf: (message) => message.id,
                told: mark.told ?? [],
                tell: async (message) => ctx.daemon.dispatch(listenerMessage(graph, own, message, await headersOf(ctx, graph, message.id))),
                save: (told) => save({ ...mark, told }),
                onSkipped: (skipped) => ctx.log.warn({ account: graph.account.id, skipped }, "Outlook catch-up capped to the newest mail"),
                running: () => running,
            });
            if (done) {
                await save({ cursor });
            }
        } catch (error) {
            if (error instanceof GraphError && error.status === 410) {
                mark = {};
                ctx.log.warn({ account: graph.account.id }, "Outlook's mail cursor expired; the next poll starts from now");
            } else if (error instanceof SignInError || (error instanceof GraphError && (error.status === 401 || error.status === 403))) {
                running = false;
                fatal(error.message);
            } else {
                ctx.log.warn({ account: graph.account.id }, "Outlook mail poll failed; the cursor is kept for the next one");
            }
        } finally {
            polling = false;
        }
    };
    // allow(product-polling): Graph's change notifications need a public address it can validate and a subscription renewed
    // every few days; read against a delta cursor, and only while an automation listens.
    const timer = setInterval(() => void poll(), POLL_MS);
    void poll();
    return {
        stop: () => {
            running = false;
            clearInterval(timer);
        },
        alive: () => running,
    };
};
