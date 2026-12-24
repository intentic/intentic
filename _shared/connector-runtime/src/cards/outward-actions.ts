import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage, undefinedIfMissing } from "@intentic/base/errors";
import { oneLine } from "@intentic/base/one-line";
import type { ApprovedAction, ApprovedActionOutcome, ExtensionServerApi } from "@intentic/extension-api";

// WHAT A CARD'S BACKEND SENDS, UNDER THE OWNER'S RULES (2026-12-24): a mail, a calendar change, an upload. The backend
// asks the daemon's outward-action door first; an allowed act is carried out and its outcome recorded, a denied one is
// refused with the rule's reason, and a held one is kept here, exactly as it would have gone out, until the approvals
// executor hands its digest back after a person's yes. Nothing here reads a rule or an approval's status. IMAP and
// Microsoft 365 each had this whole path of their own, and Google had none: its credential sat in the agent's shell.

// The Activity row's words for one act, the same for its verdict and its outcome.
export interface OutwardRow {
    // The card whose credential carries it out.
    readonly id: string;
    // The action as the card declares it (`mail.send`), without the card's kind.
    readonly action: string;
    readonly endpoint: string;
    // Who or where it goes to.
    readonly channel?: string;
    readonly content?: string;
}

// What the owner reads before saying yes.
export interface OutwardDraft {
    readonly summary: string;
    readonly details: string;
}

/** One card kind's acts: `Card` is its connection as the backend reads it, `Held` everything one act needs to go out. */
export interface OutwardKind<Card, Held, Result> {
    readonly row: (held: Held) => OutwardRow;
    readonly draft: (held: Held) => OutwardDraft;
    // The card from its settings as the daemon holds them now.
    readonly cardOf: (id: string, config: Record<string, string>) => Card;
    // Why a card can no longer carry out what was held under it (it signs in elsewhere, it is read-only now).
    readonly refusal: (held: Held, card: Card) => string | undefined;
    readonly carryOut: (held: Held, card: Card) => Promise<Result>;
    // Whether a failed `carryOut` certainly reached nobody, so a new yes may run it again.
    readonly reachedNothing: (error: unknown) => boolean;
    // The approval's one line once it went out: a link, an id.
    readonly told: (held: Held, result: Result) => string;
}

export type OutwardOutcome<Result> =
    | { readonly held: true; readonly approvalId: string; readonly reason: string }
    | { readonly held: false; readonly result: Result };

export interface OutwardActions<Card, Held, Result> {
    /** Carries out one act for a conversation, or keeps it for the owner's yes. A denial throws the rule's reason. */
    readonly act: (held: Held, card: Card, conversationId: string | undefined) => Promise<OutwardOutcome<Result>>;
    /** What a person approved, handed over by the daemon once it matched and spent their yes (`api.approvals.perform`). */
    readonly perform: (approved: Pick<ApprovedAction, "digest">) => Promise<ApprovedActionOutcome>;
}

type OutwardApi = Pick<ExtensionServerApi, "daemon" | "stateDir" | "log">;

const SUMMARY_MAX = 200;
const CHANNEL_MAX = 500;
const ENDPOINT_MAX = 500;
const CONTENT_MAX = 64 * 1024;
const DETAILS_MAX = 64 * 1024;
const ERROR_MAX = 2000;

const DIGEST = /^[0-9a-f]{64}$/;

export const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex");

const statusOf = (error: unknown): number | undefined => (error instanceof Error && "status" in error && Number.isInteger(error.status) ? Number(error.status) : undefined);

// The draft as the daemon takes it: a headline of one line, and details cut only past what an approval holds, saying so.
const drafted = ({ summary, details }: OutwardDraft): OutwardDraft => {
    const cut = `\n\n[… cut here: the whole text is ${details.length} characters, more than an approval shows]`;
    return {
        summary: oneLine(summary, SUMMARY_MAX),
        details: details.length > DETAILS_MAX ? `${details.slice(0, DETAILS_MAX - cut.length)}${cut}` : details,
    };
};

// The row as the daemon's door takes it, each part within what it accepts.
const callOf = (row: OutwardRow, conversationId?: string) => ({
    id: row.id,
    action: row.action,
    endpoint: row.endpoint.slice(0, ENDPOINT_MAX),
    ...(row.channel === undefined ? {} : { channel: row.channel.slice(0, CHANNEL_MAX) }),
    ...(row.content === undefined ? {} : { content: row.content.slice(0, CONTENT_MAX) }),
    ...(conversationId === undefined ? {} : { conversationId }),
});

const refused = (error: string): ApprovedActionOutcome => ({ outcome: "refused", error });

const NOTHING_HELD = "nothing is held under this approval (it was carried out already, or an older version of the connection drafted it): propose it again";
const CHANGED = "what is held no longer matches what was approved, so nothing was sent";

// The acts waiting for a yes, one file each under the backend's own state directory, named by the SHA-256 of its text:
// the digest an approval pins, so a yes names one file and a file edited since no longer matches it.
const heldFiles = (stateDir: string) => {
    const dir = join(stateDir, "held");
    const pathOf = (digest: string): string => join(dir, `${digest}.json`);
    return {
        put: async (text: string): Promise<string> => {
            const digest = digestOf(text);
            await mkdir(dir, { recursive: true, mode: 0o700 });
            await writeFile(pathOf(digest), text, { mode: 0o600 });
            return digest;
        },
        read: async (digest: string): Promise<string | undefined> =>
            DIGEST.test(digest) ? await readFile(pathOf(digest), "utf8").catch(undefinedIfMissing) : undefined,
        drop: async (digest: string): Promise<void> => await rm(pathOf(digest), { force: true }),
    };
};

/** A card as the daemon holds it now, credentials included; undefined once it is gone. */
export const cardNow = async <Card>(
    api: Pick<OutwardApi, "daemon">,
    id: string,
    cardOf: (id: string, config: Record<string, string>) => Card,
): Promise<Card | undefined> => {
    try {
        const connection = await api.daemon.rpc.capabilities.connection({ id });
        return cardOf(connection.id, connection.config);
    } catch (error) {
        if (statusOf(error) === 404) {
            return undefined;
        }
        throw error;
    }
};

export const outwardActions = <Card, Held, Result>(
    api: OutwardApi,
    kind: OutwardKind<Card, Held, Result>,
): OutwardActions<Card, Held, Result> => {
    const files = heldFiles(api.stateDir);
    const door = api.daemon.rpc.capabilities;

    // Carries it out and records how it went. A row that was not written costs the row, never an act that went out.
    const carryOut = async (held: Held, card: Card, call: ReturnType<typeof callOf>): Promise<Result> => {
        const record = async (row: { readonly outcome: "ok" } | { readonly outcome: "error"; readonly error: string }): Promise<void> => {
            await door.outwardActionOutcome({ ...call, ...row }).catch((error: Error) => {
                api.log(`the Activity row for ${call.action} on "${call.id}" was not recorded: ${errorMessage(error)}`);
            });
        };
        let result: Result;
        try {
            result = await kind.carryOut(held, card);
        } catch (error) {
            await record({ outcome: "error", error: errorMessage(error).slice(0, ERROR_MAX) });
            throw error;
        }
        await record({ outcome: "ok" });
        return result;
    };

    const act: OutwardActions<Card, Held, Result>["act"] = async (held, card, conversationId) => {
        const call = callOf(kind.row(held), conversationId);
        // Kept before the daemon is asked, so an approval it drafts never names an act that is not here. The nonce makes
        // two identical acts two approvals.
        const digest = await files.put(JSON.stringify({ ...held, nonce: randomUUID() }));
        const verdict = await door
            .outwardAction({ ...call, hold: { ...drafted(kind.draft(held)), digest } })
            .catch(async (error: Error) => {
                await files.drop(digest);
                throw error;
            });
        if (verdict.verdict === "hold" && verdict.approvalId !== undefined) {
            return { held: true, approvalId: verdict.approvalId, reason: verdict.reason };
        }
        await files.drop(digest);
        if (verdict.verdict === "deny") {
            throw new Error(verdict.reason);
        }
        if (verdict.verdict === "hold") {
            throw new Error(`${verdict.reason}, and the sandbox drafted no approval for it: nothing was sent`);
        }
        return { held: false, result: await carryOut(held, card, call) };
    };

    const perform: OutwardActions<Card, Held, Result>["perform"] = async ({ digest }) => {
        const text = await files.read(digest);
        if (text === undefined) {
            return refused(NOTHING_HELD);
        }
        if (digestOf(text) !== digest) {
            return refused(CHANGED);
        }
        // SAFETY: written by `act` alone, from a Held, and its text was just checked against the approved digest.
        const held = JSON.parse(text) as Held;
        const call = callOf(kind.row(held));
        let card: Card;
        try {
            const now = await cardNow(api, call.id, kind.cardOf);
            if (now === undefined) {
                return refused(`the connection "${call.id}" this was held under is gone`);
            }
            const why = kind.refusal(held, now);
            if (why !== undefined) {
                return refused(why);
            }
            card = now;
            // Asked again, with no draft: a rule set to deny since the yes still refuses.
            const verdict = await door.outwardAction(call);
            if (verdict.verdict === "deny") {
                return refused(verdict.reason);
            }
        } catch (error) {
            return refused(`the sandbox could not be asked about it: ${errorMessage(error)}`);
        }
        let result: Result;
        try {
            result = await carryOut(held, card, call);
        } catch (error) {
            return { outcome: kind.reachedNothing(error) ? "refused" : "uncertain", error: errorMessage(error) };
        }
        await files.drop(digest);
        return { outcome: "done", result: kind.told(held, result) };
    };

    return { act, perform };
};
