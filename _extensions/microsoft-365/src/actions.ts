import type { OutwardKind, OutwardOutcome } from "@intentic/connector-runtime";
import { type Account, accountOf, DEFAULT_AUTHORITY } from "./accounts.js";
import { SignInError } from "./auth.js";
import { type Graph, GraphError, type Json, type Request } from "./graph.js";

// Everything this connection does that reaches past the mailbox owner: sending mail, changing a calendar others are
// invited to, putting a file where colleagues read it. Each is an outward action the card declares, asked of the
// owner's rules, held and carried out by the connectors' one path for it (connector-runtime's outward-actions.ts);
// here is what such an action is on Microsoft 365: a Graph request, bound to the sign-in it was proposed under.

export type ActionKey = "microsoft365.mail.send" | "microsoft365.calendar.write" | "microsoft365.files.upload";

// The card's kind, which every key starts with; the daemon is asked by the part after it (`mail.send`).
const KIND = "microsoft365.";

export interface ActionDraft {
    readonly key: ActionKey;
    readonly path: string;
    readonly method: "POST" | "PATCH" | "PUT";
    readonly body: Json;
    // A file upload: `body` is its bytes, base64.
    readonly binary?: boolean;
    // What the owner reads on the approval card, written when the action is proposed.
    readonly summary: string;
    readonly details: string;
    // Who or where it goes to, for its Activity row.
    readonly channel?: string;
}

export interface Action extends ActionDraft {
    // Which card, and the sign-in it was proposed under: an approval never runs on another connection.
    readonly account: string;
    readonly tenantId: string;
    readonly clientId: string;
    readonly authority: string;
}

export const actionFor = (account: Account, draft: ActionDraft): Action => ({
    ...draft,
    account: account.id,
    tenantId: account.tenantId,
    clientId: account.clientId,
    authority: account.authority || DEFAULT_AUTHORITY,
});

// What Graph answers the actions here with, where it answers anything: a created or changed event (its `webLink`), an
// uploaded file (its `webUrl`), or nothing at all (a send, a reply, a cancellation: 202).
// A type rather than an interface: a command prints it as the JSON it is.
type Made = { readonly id?: string; readonly webLink?: string; readonly webUrl?: string };

export type ActionOutcome = OutwardOutcome<Made | undefined>;

const requestOf = (action: Action): Request =>
    action.binary === true ? { method: action.method, bytes: Buffer.from(String(action.body), "base64") } : { method: action.method, body: action.body };

const sameConnection = (action: Action, account: Account): boolean =>
    action.tenantId === account.tenantId && action.clientId === account.clientId && action.authority === (account.authority || DEFAULT_AUTHORITY);

export const microsoftKind = (graphFor: (account: Account) => Graph): OutwardKind<Account, Action, Made | undefined> => ({
    row: (action) => ({
        id: action.account,
        action: action.key.slice(KIND.length),
        endpoint: action.path.split("?")[0] ?? action.path,
        content: action.details,
        ...(action.channel === undefined ? {} : { channel: action.channel }),
    }),
    draft: ({ summary, details }) => ({ summary, details }),
    cardOf: accountOf,
    refusal: (action, account) => {
        if (!sameConnection(action, account)) {
            return "that approval belongs to a Microsoft 365 connection that now signs in elsewhere";
        }
        return account.access === "read" ? "this Microsoft 365 connection is read-only now" : undefined;
    },
    carryOut: (action, account) => graphFor(account).call<Made | undefined>(action.path, requestOf(action)),
    // Graph refusing it (4xx) or the sign-in failing reached nothing; a failure past that may have gone through.
    reachedNothing: (error) => error instanceof SignInError || (error instanceof GraphError && error.status < 500),
    told: (_action, made) => made?.webLink ?? made?.webUrl ?? made?.id ?? "Microsoft accepted it",
});
