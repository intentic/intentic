import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DropBody, DropSend, DropSendOutcome } from "@intentic/sandbox-contract/schemas/account-routes";
import { opt } from "../../opt.js";
import type { S2sAsker } from "../../s2s/askers.js";
import type { ContactRow } from "../../s2s/contacts/contacts-store.js";
import { firstSettle, watchSettles } from "../../s2s/messages/first-settle.js";
import type { SendGuard } from "../../s2s/messages/send-guard.js";
import { sendMessage } from "../../s2s/messages/send-message.js";
import type { S2s } from "../../s2s/s2s-service.js";
import { contactFor, type PersonReach } from "../person-contact.js";
import type { Delivery, RouteTarget } from "../route-client.js";

/* A DROP IS A MESSAGE (`POST /account/drops`, `contacts send` to a sandbox that is no contact by that name): the note its
 * text, the files its attachments, through the one outbox, under the owner's rules for an agent's send. It goes as the one
 * person the turn acts for, over their own contact there (person-contact.ts reachAs, which asks them for one on a card),
 * or, with no one person, over this sandbox's own contact for what its owner means by the name. */

// How long the send waits for the message's first attempt, as long as the account door's own try.
const FIRST_TRY_MS = 15_000;

type Turn = Extract<S2sAsker, { kind: "turn" }>;

export interface DropAsMessageDeps {
    readonly s2s: Pick<S2s, "contacts" | "threads" | "outbox" | "core">;
    // The owner's guardrail on an agent's send (s2s/messages/send-guard.ts).
    readonly guard: SendGuard;
    // The person's contact for what they mean by a name, or the card or words that go back instead.
    readonly reach: (conversationId: string, person: string, sandbox: string) => Promise<PersonReach>;
    // The platform's word on which sandbox this one's owner means by a name, when it answers.
    readonly locateForOwner: (sandbox: string) => Promise<RouteTarget | undefined>;
    readonly firstTryMs?: number;
}

const NO_PERSON =
    "This conversation acts for no one person here, and this sandbox holds no contact of its own by that name (`contacts` lists them). Nothing was sent.";
const WAKE_AS_NOBODY = "Only a person's own conversation takes a note into its turn, and this conversation acts for no one person: send it without --wake.";

// The sandbox's own contact, for a send as no one person: only a turn acting for a maintainer uses it (askers.ts mayUse).
const sandboxReach = async (deps: DropAsMessageDeps, asker: Turn, ask: DropSend): Promise<PersonReach> => {
    if (ask.wake !== undefined) {
        return { refused: WAKE_AS_NOBODY };
    }
    const contact = asker.maintainer ? await contactFor(deps.s2s, { kind: "sandbox" }, (await deps.locateForOwner(ask.sandbox)) ?? ask.sandbox) : undefined;
    return contact === undefined ? { refused: NO_PERSON } : { contact };
};

const nameOf = (row: ContactRow): string => row.name ?? row.document.name;

const send = async (deps: Pick<DropAsMessageDeps, "s2s">, asker: Turn, row: ContactRow, ask: Omit<DropSend, "sandbox">) => {
    const { s2s } = deps;
    watchSettles(s2s.outbox);
    return sendMessage(
        { contacts: s2s.contacts, threads: s2s.threads, outbox: s2s.outbox, now: Date.now },
        asker,
        { to: row.id, text: ask.note ?? "", files: ask.files, ...opt("wake", ask.wake) },
    );
};

/** Sends a drop, waiting a little for its first attempt. `person` is the one the sending turn acts for, if one. */
export const sendDrop = async (deps: DropAsMessageDeps, asker: Turn, person: string | undefined, ask: DropSend): Promise<DropSendOutcome> => {
    const reached = await (person === undefined ? sandboxReach(deps, asker, ask) : deps.reach(asker.conversationId, person, ask.sandbox));
    if ("asked" in reached) {
        return { state: "asked", reason: reached.asked, needId: reached.needId };
    }
    if ("refused" in reached) {
        return { state: "refused", reason: reached.refused };
    }
    const row = reached.contact;
    const text = ask.note ?? "";
    const { guard, s2s } = deps;
    // The files and the conversation too: a yes for the note alone is never spent on more than it (send-guard.ts).
    const held = await guard.refusal(asker.conversationId, row.address, { text, files: ask.files, ...opt("wake", ask.wake) });
    if (held !== undefined) {
        guard.record(asker, row, text, held);
        return { state: "refused", reason: held };
    }
    const sent = await send(deps, asker, row, ask);
    if ("error" in sent || sent.state !== "queued") {
        const reason = "error" in sent ? sent.error : sent.reason;
        guard.record(asker, row, text, reason);
        return { state: "refused", reason };
    }
    guard.record(asker, row, text, undefined);
    const settled = await firstSettle(s2s.outbox, sent.id, deps.firstTryMs ?? FIRST_TRY_MS);
    if (settled?.state === "sent") {
        return { state: "delivered", to: nameOf(row), id: sent.id };
    }
    if (settled?.state === "undelivered") {
        return { state: "refused", reason: `${nameOf(row)} did not take it: ${settled.reason}` };
    }
    const why = settled === undefined ? "it has not answered yet" : settled.reason;
    return { state: "queued", to: nameOf(row), reason: `sent as a message in thread ${sent.thread} (\`messages show ${sent.thread}\`): ${why}`, times: 1 };
};

/* A DROP STILL IN THE ACCOUNT OUTBOX, queued by this sandbox's build from before 2026-12-21 for the account door: it goes as
 * a message as soon as its person has a contact there (their pairing upgraded, or one paired since), within its week. */

export interface QueuedDrop {
    readonly person: string;
    readonly conversationId?: string | undefined;
    readonly note?: string | undefined;
    readonly wake?: string | undefined;
}

const stagedFiles = async (dir: string | undefined): Promise<DropBody["files"]> => {
    // allow(silent-catch): staged files gone (removed by hand) leave the note alone to send.
    const names: readonly string[] = dir === undefined ? [] : await readdir(dir).catch(() => []);
    return Promise.all(names.toSorted().map(async (name) => ({ name, data: (await readFile(join(dir ?? "", name))).toString("base64") })));
};

export const queuedDropAsMessage = async (deps: Pick<DropAsMessageDeps, "s2s">, target: RouteTarget, drop: QueuedDrop, staged: string | undefined): Promise<Delivery> => {
    const { person, conversationId, note, wake } = drop;
    const row = await contactFor(deps.s2s, { kind: "person", person }, target);
    if (row === undefined) {
        return { status: 0, error: `${person} has no contact there yet, and it goes over one once they do` };
    }
    const asker: Turn = { kind: "turn", conversationId: conversationId ?? "", people: [person], maintainer: false };
    const sent = await send(deps, asker, row, { files: await stagedFiles(staged), ...opt("note", note), ...opt("wake", wake) });
    if ("error" in sent || sent.state !== "queued") {
        return { status: 400, error: "error" in sent ? sent.error : sent.reason };
    }
    return { status: 200, id: sent.id, handedOn: `sent as a message in thread ${sent.thread}, which is retried by itself for a week` };
};
