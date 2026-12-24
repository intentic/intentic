import type { OutwardKind } from "@intentic/connector-runtime";
import { type Connection, connectionOf, describe } from "./google/accounts.js";
import { type CallSpec, call, GoogleApiError, openUpload } from "./google/request.js";
import type { Session } from "./google/session.js";
import { GoogleSignInError } from "./google/token.js";
import type { StagedFiles } from "./staged.js";

// Everything this connection does that someone else sees at once: mail sent, a calendar others are invited to, a file
// uploaded or shared. Each is an outward action the card declares, asked of the owner's rules, held and carried out by
// the connectors' one path for it (connector-runtime's outward-actions.ts); here is what such an action is on Google: one
// request, bound to the account it was proposed as. Until 2026-12-24 the daemon judged these from the typed command
// alone, so a script that ran `gw` was not seen, and the credential sat in the agent's shell for anything to use.

export type ActionKey = "mail.send" | "calendar.write" | "files.upload" | "files.share";

export interface ActionDraft {
    readonly action: ActionKey;
    readonly request: Pick<CallSpec, "url" | "query" | "body"> & { readonly method: "POST" | "PATCH" | "DELETE" };
    // An upload's file, by its id among the staged ones, and what Drive should call it.
    readonly upload?: { readonly file: string; readonly sha256: string; readonly contentType: string; readonly metadata: Readonly<Record<string, string | readonly string[]>> };
    // What the owner reads on the approval.
    readonly summary: string;
    readonly details: string;
    // Who or where it goes to, for its Activity row.
    readonly channel?: string;
}

export interface GoogleAction extends ActionDraft {
    readonly card: string;
    readonly mode: Connection["mode"];
    // The card's own account, and the person acted as (`--as` on a company connection).
    readonly email: string;
    readonly as: string;
}

/** Carries out one draft for the command that asked, and answers what Google said. A hold ends the command. */
export type Act = <T>(draft: ActionDraft) => Promise<T>;

// The owner's rules hold it: it waits in the approvals queue, and the command ends here.
export class HeldForApproval extends Error {
    constructor(
        readonly approvalId: string,
        readonly reason: string,
        readonly draft: ActionDraft,
    ) {
        super(
            `Held for the owner's approval as ${approvalId}: ${reason}. Nothing was sent or changed. The owner reads it in the app, and this connection carries it out once they approve it; do not do it another way.`,
        );
    }
}

// What Google answers the actions here with, where it answers anything: an event, a file, a message or a permission.
type Made = Readonly<Record<string, unknown>> | undefined;

// It ended before anything someone else could see: a file no longer kept as it was approved, an upload Drive never opened.
class NothingSent extends Error {}

const LINKS = ["htmlLink", "webViewLink", "id"] as const;

export const googleKind = (sessionFor: (connection: Connection) => Session, staged: StagedFiles): OutwardKind<Connection, GoogleAction, Made> => ({
    row: ({ card, action, request, channel, details }) => ({
        id: card,
        action,
        endpoint: new URL(request.url).pathname,
        content: details,
        ...(channel === undefined ? {} : { channel }),
    }),
    draft: ({ summary, details }) => ({ summary, details }),
    cardOf: connectionOf,
    refusal: (held, connection) => {
        if (connection.mode !== held.mode || connection.email !== held.email) {
            return `the Google connection "${held.card}" now signs in as ${connection.email || "nobody"}, not as ${held.email}, as it was approved`;
        }
        if (connection.access === "read") {
            return `the Google connection "${describe(connection)}" is read-only now`;
        }
        return connection.credential === undefined ? `the Google connection "${describe(connection)}" is not usable: ${connection.problem ?? "its card is incomplete"}` : undefined;
    },
    carryOut: async (held, connection) => {
        const session = sessionFor({ ...connection, email: held.as });
        const { upload, request } = held;
        if (upload === undefined) {
            return await call<Made>(session, { ...request, once: true });
        }
        if ((await staged.seal(upload.file))?.sha256 !== upload.sha256) {
            throw new NothingSent("the file to upload is no longer kept as it was proposed: run the command again");
        }
        const url = await openUpload(session, { ...request, body: { ...upload.metadata, mimeType: upload.contentType } }).catch((error: Error) => {
            throw new NothingSent(error.message, { cause: error });
        });
        const made = await call<Made>(session, { method: "PUT", url, once: true, raw: { contentType: upload.contentType, data: await staged.blob(upload.file) } });
        await staged.drop(upload.file);
        return made;
    },
    // Google refusing it (4xx) or the sign-in failing reached nobody; a failure past that may have gone through.
    reachedNothing: (error) => error instanceof GoogleSignInError || error instanceof NothingSent || (error instanceof GoogleApiError && error.status < 500 && error.status !== 408),
    told: (_held, made) => String(LINKS.map((key) => made?.[key]).find((value) => value !== undefined) ?? "Google accepted it"),
});
