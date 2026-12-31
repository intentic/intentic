import type {
    LiveLog,
    S2sAttestation,
    S2sMessageSend,
    S2sOutbox,
    S2sOutboxEntry,
    S2sReact,
    S2sTake,
    S2sThread,
    S2sThreadMessage,
    S2sThreadsList,
    S2sThreadSummary,
    S2sTyping,
} from "@intentic/sandbox-contract/schemas/s2s";
import { refuse } from "@intentic/contract-serve";
import { DEMO_USER } from "../../world/account";
import { DEMO_DAEMON_ORIGIN } from "../../transport";
import { pushDomains } from "../machine/machineKit";
import { holdBytes } from "../workspace/bytes";
import { rangedAnswer } from "../workspace/served";
import { mediaTicketCovers, mintFileTicket } from "../workspace/tickets";
import { contactOf, contactsList } from "./s2sContacts";
import { fingerprintOf, keysOf, SIG } from "./s2sIdentity";
import { FEATURED_AGENT_ID } from "../../fixture/fleet";
import { CONTACT_TASK_CHAT_ID } from "../../fixture/specimens/contactTask";
import { frameOf, fromBase64, messageFile, sizeOf, smallerPicture } from "./s2sFiles";

// This sandbox's inbox, as the daemon's threads keep it: a research sandbox's churn figures with their spreadsheets (the
// newest reply unread and quoting what it answers, a question of ours still waiting in the outbox because the research
// machine sleeps), the owner's logos sent over from their laptop and the checkout header made with them, a problem
// report, an invoice summary whose answer could not be delivered once the billing sandbox's key changed (each sent
// message saying who here sent it and, once read, when), and vouches: ours asked of the research sandbox, its vouch back
// (not yet added to this identity) and its own ask. A few messages carry reactions, from here and from there, and one was
// reworded. Two of the contacts' chats sign what they sent, and what chats here heard says which. Sending, reacting, editing, reading, deleting and taking files write here, and so do asking and vouching; the
// owner's laptop is awake, and answers what is sent to it: it is seen writing, then its words land.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SHOP = new URL(DEMO_DAEMON_ORIGIN);

// A UUIDv7 for the moment given, as the envelope's id: the time in the first 48 bits, then random bits.
const envelopeId = (at: number): string => {
    const time = at.toString(16).padStart(12, `0`).slice(-12);
    const random = Array.from(crypto.getRandomValues(new Uint8Array(10)), (byte) => byte.toString(16).padStart(2, `0`)).join(``);
    return `${time.slice(0, 8)}-${time.slice(8, 12)}-7${random.slice(0, 3)}-${`89ab`[Number.parseInt(random[3] ?? `0`, 16) % 4]}${random.slice(4, 7)}-${random.slice(7, 19)}`;
};

// What is here from the start keeps its ids from one visit to the next, as a daemon's would: the editor draws the last
// visit's messages before this one's arrive, and asks for their files by them.
let seeded = 0;
const seededId = (): string => {
    seeded += 1;
    return `01a00000-0000-7000-8000-${seeded.toString(16).padStart(12, `0`)}`;
};

// The bytes of what was sent from here, by message and name, so a sent picture draws and a sent file downloads as it went.
const sentFiles = new Map<string, Uint8Array<ArrayBuffer>>();

interface Held {
    summary: Omit<S2sThreadSummary, `last` | `unread` | `messages` | `undelivered`>;
    messages: S2sThreadMessage[];
}

const message = (
    thread: string,
    contact: string,
    direction: `in` | `out`,
    ago: number,
    text: string,
    more: Partial<S2sThreadMessage> = {},
): S2sThreadMessage => {
    const at = Date.now() - ago;
    const made: S2sThreadMessage = {
        id: envelopeId(at),
        thread,
        contact,
        direction,
        kind: `message`,
        text,
        attachments: [],
        sentAt: at,
        read: true,
        ...more,
    };
    if (direction === `in`) {
        made.receivedAt = at + 1_500;
    } else if (made.delivery === undefined) {
        made.delivery = { state: `sent`, attempts: 1 };
    }
    return made;
};
const files = (...names: string[]) => names.map((name) => ({ name, size: sizeOf(name), frame: frameOf(name) }));

// The research sandbox's vouch for this one, as it signed it (shapes only, as every key in the demo).
const researchVouch = (): S2sAttestation => ({
    v: 1,
    type: `sandbox-vouch`,
    issuer: {
        sandbox: `research7f2`,
        address: `research-7f2.intentic.app`,
        fingerprint: fingerprintOf(`research-desk`),
        keys: keysOf(`research-desk`),
        name: `research-desk`,
    },
    subject: { sandbox: `acmeshop`, address: SHOP.hostname, fingerprint: fingerprintOf(`acme-shop#1`) },
    claims: { kind: `organisation`, organisation: `Acme Shop`, verifiedBy: `employment`, country: `PL` },
    issuedAt: Date.now() - 2 * DAY,
    validUntil: Date.now() + 363 * DAY,
    sig: SIG,
});

// The chats over there that write to this sandbox, by the ids they have there.
const RESEARCH_CHAT = `quiet-finch-2k9d`;
const LAPTOP_CHAT = `brisk-wren-4c1p`;

// The question the research sandbox's split answers, so its reply can quote it.
const CHURN_ASK = seededId();

const seed = (): Held[] => [
    {
        summary: { id: `t-churn`, contact: `research`, contactName: `research-desk`, scope: { kind: `sandbox` }, subject: `October churn` },
        messages: [
            message(
                `t-churn`,
                `research`,
                `in`,
                2 * DAY + 3 * HOUR,
                "Here is the churn breakdown you asked for. Starter is steady; Pro jumped, which I did not expect.\n\n![October cohorts](cohorts.png)",
                {
                    attachments: files(`churn-october.csv`, `cohorts.png`),
                    fromChat: RESEARCH_CHAT,
                    reactions: { ours: { emojis: [`🙏`], at: Date.now() - 2 * DAY, delivery: { state: `sent`, attempts: 1 } } },
                },
            ),
            message(`t-churn`, `research`, `out`, 2 * DAY + HOUR, `Thanks. Can you split it by plan tier against September?`, {
                id: CHURN_ASK,
                by: { kind: `person`, email: DEMO_USER.email },
                readAt: Date.now() - 2 * DAY + 20 * MINUTE,
                reactions: { theirs: { emojis: [`👍`], at: Date.now() - 2 * DAY + 20 * MINUTE } },
            }),
            // An agent's answer, written as agents write: emphasis, a table, a link, and a page to open beside the sheet.
            message(
                `t-churn`,
                `research`,
                `in`,
                52 * MINUTE,
                [
                    `Split by tier attached. **Pro is the outlier**: +3.7 points month on month, most of it in the second week.`,
                    `| Tier | September | October | Change |\n|---|---:|---:|---:|\n| Starter | 6.1% | 6.6% | +0.5 |\n| Pro | 5.8% | 9.5% | **+3.7** |\n| Team | 3.0% | 2.9% | -0.1 |`,
                    `The page has it week by week; how we count is in [our notes](https://research.example.com/churn-method).`,
                ].join(`\n\n`),
                {
                    attachments: files(`churn-by-tier.csv`, `churn-dashboard.html`),
                    read: false,
                    replyTo: CHURN_ASK,
                    fromChat: RESEARCH_CHAT,
                    // The agent on the pricing page follows this contact (s2sFollows.ts).
                    heardBy: [{ chat: FEATURED_AGENT_ID, why: `follows`, how: `started` }],
                },
            ),
            message(
                `t-churn`,
                `research`,
                `out`,
                11 * MINUTE,
                `Could you also send the raw cancellation events for Pro, so we can line them up with the pricing change?`,
                {
                    delivery: { state: `queued`, attempts: 3, reason: `research-desk is asleep: its machine did not answer` },
                    toChat: RESEARCH_CHAT,
                    // Asked by the agent working on the pricing change, through `messages send` with its turn proof.
                    by: { kind: `conversation`, id: FEATURED_AGENT_ID },
                },
            ),
        ],
    },
    {
        summary: { id: `t-logos`, contact: `ada-laptop`, contactName: `ada-laptop`, scope: { kind: `person`, person: DEMO_USER.email } },
        messages: [
            message(
                `t-logos`,
                `ada-laptop`,
                `in`,
                20 * HOUR,
                `The logo files from my laptop, light and dark. Use them for the new checkout header.`,
                {
                    attachments: files(`logo.svg`, `logo-dark.svg`),
                    as: DEMO_USER.email,
                },
            ),
            message(`t-logos`, `ada-laptop`, `out`, 19 * HOUR, `Got them, thank you!`, {
                by: { kind: `person`, email: DEMO_USER.email },
                readAt: Date.now() - 18 * HOUR,
                reactions: { theirs: { emojis: [`❤️`], at: Date.now() - 18 * HOUR } },
            }),
            message(
                `t-logos`,
                `ada-laptop`,
                `out`,
                19 * HOUR - MINUTE,
                `Can you record the whole flow once the header is in? I want to see the steps change.`,
                {
                    by: { kind: `person`, email: DEMO_USER.email },
                    readAt: Date.now() - 18 * HOUR,
                    edited: { at: Date.now() - 19 * HOUR + 3 * MINUTE, delivery: { state: `sent`, attempts: 1 } },
                },
            ),
            // Everything a message can carry at once, as an agent hands work over: pictures, a recording, data, notes, a document.
            message(
                `t-logos`,
                `ada-laptop`,
                `in`,
                74 * MINUTE,
                `The header is in. A still, the flow recorded end to end, and the tokens it is drawn from; my notes say what is still open.`,
                {
                    attachments: files(`checkout-header.png`, `checkout-walkthrough.webm`, `header-tokens.json`, `header-notes.md`, `handover.docx`),
                    as: DEMO_USER.email,
                    fromChat: LAPTOP_CHAT,
                    // The chat it answers was working then; the one that follows it had no turn left to start this hour.
                    heardBy: [
                        { chat: FEATURED_AGENT_ID, why: `answers`, how: `steered` },
                        { chat: CONTACT_TASK_CHAT_ID, why: `follows`, how: `held`, reason: `its messages started 20 turns here within the hour, which is the most they may` },
                    ],
                    reactions: {
                        ours: { emojis: [`🎉`, `👀`], at: Date.now() - 70 * MINUTE, delivery: { state: `sent`, attempts: 1 } },
                        theirs: { emojis: [`🎉`], at: Date.now() - 69 * MINUTE },
                    },
                },
            ),
            message(`t-logos`, `ada-laptop`, `in`, 98 * MINUTE, `Missed video call`, {
                kind: `call`,
                call: { outcome: `missed`, video: true, by: `Ada Lin` },
            }),
            message(`t-logos`, `ada-laptop`, `out`, 95 * MINUTE, `Voice call, 12 min`, {
                kind: `call`,
                call: { outcome: `answered`, video: false, seconds: 734 },
            }),
            message(`t-logos`, `ada-laptop`, `in`, 73 * MINUTE, `Tell me if the total should stay past payment.`, {
                as: DEMO_USER.email,
                fromChat: LAPTOP_CHAT,
                heardBy: [{ chat: FEATURED_AGENT_ID, why: `answers`, how: `steered` }],
            }),
        ],
    },
    {
        summary: { id: `t-report`, contact: `research`, contactName: `research-desk`, scope: { kind: `sandbox` }, subject: `Checkout latency` },
        messages: [
            message(
                `t-report`,
                `research`,
                `in`,
                3 * DAY,
                "p95 of `POST /api/cart` rose from 380 ms to 2.4 s after Tuesday's deploy; the slow part is the tax lookup.",
                { kind: `report` },
            ),
        ],
    },
    {
        summary: { id: `t-vouch`, contact: `research`, contactName: `research-desk`, scope: { kind: `sandbox` } },
        messages: [
            message(`t-vouch`, `research`, `out`, 3 * DAY, `We ran the churn study together; could you vouch for the shop?`, {
                kind: `attestation.request`,
                claims: { kind: `organisation`, organisation: `Acme Shop` },
            }),
            message(`t-vouch`, `research`, `in`, 2 * DAY, `Gladly: we know you from the study and your payroll.`, {
                kind: `attestation.issued`,
                attestation: researchVouch(),
                read: false,
            }),
            message(`t-vouch`, `research`, `in`, 2 * DAY - 5 * MINUTE, `And would you vouch for us in return? We are the research team at Acme.`, {
                kind: `attestation.request`,
                claims: { kind: `organisation`, organisation: `Acme Research`, verifiedBy: `in-person` },
                read: false,
            }),
        ],
    },
    {
        summary: {
            id: `t-invoices`,
            contact: `billing`,
            contactName: `billing-partners`,
            scope: { kind: `sandbox` },
            subject: `Invoices for October`,
        },
        messages: [
            message(`t-invoices`, `billing`, `in`, 6 * DAY, `October's invoice summary is attached. Two refunds are still open on our side.`, {
                attachments: files(`invoices-october.pdf`),
            }),
            message(`t-invoices`, `billing`, `out`, 4 * DAY, `Got it. Which two? We show only one refund pending here.`, {
                delivery: { state: `undelivered`, attempts: 1, reason: `Its key changed with no proof; held until a person trusts the new key.` },
            }),
        ],
    },
];

const threads = new Map<string, Held>(
    seed().map((held) => [
        held.summary.id,
        { ...held, messages: held.messages.map((each) => (each.id === CHURN_ASK ? each : { ...each, id: seededId() })) },
    ]),
);

const summaryOf = ({ summary, messages }: Held): S2sThreadSummary => {
    const last = messages.at(-1);
    return {
        ...summary,
        last: {
            at: last?.receivedAt ?? last?.sentAt ?? 0,
            direction: last?.direction ?? `in`,
            preview: (last?.text ?? ``).replace(/\s+/gu, ` `).slice(0, 200),
            ...(last?.call === undefined ? {} : { call: last.call }),
        },
        unread: messages.filter((each) => each.direction === `in` && !each.read).length,
        messages: messages.length,
        undelivered: messages.filter((each) => each.delivery?.state === `undelivered`).length,
    };
};

/** The line a call leaves in its contact's conversation, in the thread that moved last. */
export const fileCall = (contactId: string, direction: `in` | `out`, log: LiveLog): void => {
    const contact = contactOf(SHOP, contactId);
    const thread = `t-${crypto.randomUUID().slice(0, 8)}`;
    const fresh: Held = { summary: { id: thread, contact: contact.id, contactName: contact.name, scope: contact.scope }, messages: [] };
    const held =
        [...threads.values()]
            .filter((each) => each.summary.contact === contact.id)
            .toSorted((a, b) => summaryOf(b).last.at - summaryOf(a).last.at)[0] ?? fresh;
    held.messages.push(
        message(held.summary.id, contact.id, direction, (log.seconds ?? 0) * 1_000, `Call`, {
            kind: `call`,
            call: log,
            read: log.outcome !== `missed`,
        }),
    );
    threads.set(held.summary.id, held);
    pushDomains(`messages`);
};

const heldOf = (id: string): Held => threads.get(id) ?? refuse(`No thread here is called ${id}.`, 404);

export const threadsList = (): S2sThreadsList => ({
    threads: [...threads.values()].map(summaryOf),
    requests: contactsList(SHOP).contacts.filter((each) => each.state === `pending-in`).length,
});

export const threadOf = (id: string): S2sThread => {
    const held = heldOf(id);
    return { thread: summaryOf(held), messages: held.messages.map((each) => ({ ...each })) };
};

export const markRead = (id: string) => {
    const held = heldOf(id);
    held.messages = held.messages.map((each) => ({ ...each, read: true }));
    return { ok: true as const };
};

export const deleteThread = (id: string) => {
    heldOf(id);
    threads.delete(id);
    return { ok: true as const };
};

const DELIVERED_AFTER_MS = 6_000;

// One message as it now stands, wherever it is filed, told to the page as the daemon tells it.
const changeMessage = (id: string, change: (held: S2sThreadMessage) => S2sThreadMessage): S2sThreadMessage => {
    messageOf(id);
    for (const held of threads.values()) {
        held.messages = held.messages.map((each) => (each.id === id ? change(each) : each));
    }
    pushDomains(`messages`);
    return messageOf(id);
};

// The owner's laptop, awake: a moment after a message reaches it somebody there is writing, then the words land and the
// message they answer wears a 👍.
const AWAKE = `ada-laptop`;
const writers = new Set<string>();
export const writing = (): S2sTyping => ({ contacts: [...writers] });
const writes = (contact: string, on: boolean): void => {
    if (writers.has(contact) !== on) {
        writers[on ? `add` : `delete`](contact);
        pushDomains(`typing`);
    }
};
const answerFrom = (held: Held, asked: S2sThreadMessage): void => {
    setTimeout(() => writes(AWAKE, true), 1_200);
    setTimeout(() => {
        writes(AWAKE, false);
        held.messages.push(
            message(asked.thread, AWAKE, `in`, 0, `Got it. I'm on it, and will say here when there is something to see.`, {
                as: DEMO_USER.email,
                read: false,
                fromChat: asked.toChat ?? LAPTOP_CHAT,
            }),
        );
        changeMessage(asked.id, (each) => ({ ...each, reactions: { ...each.reactions, theirs: { emojis: [`👍`], at: Date.now() } } }));
    }, 6_000);
};

const DELIVERED = { state: `sent`, attempts: 1 } as const;
// A change to a message is on its way for a moment, then there.
const CHANGE_AFTER_MS = 800;

/** A reaction left on a message or taken back. */
export const react = (id: string, { emoji, on }: S2sReact): S2sThreadMessage => {
    const at = Date.now();
    setTimeout(() => {
        changeMessage(id, (held) =>
            held.reactions?.ours?.at === at
                ? { ...held, reactions: { ...held.reactions, ours: { ...held.reactions.ours, delivery: DELIVERED } } }
                : held,
        );
    }, CHANGE_AFTER_MS);
    return changeMessage(id, (held) => {
        const others = (held.reactions?.ours?.emojis ?? []).filter((each) => each !== emoji);
        return {
            ...held,
            reactions: { ...held.reactions, ours: { emojis: on ? [...others, emoji] : others, at, delivery: { state: `queued`, attempts: 0 } } },
        };
    });
};

/** New words for a message sent from here; one that has not left yet simply goes with them. */
export const edit = (id: string, text: string): S2sThreadMessage => {
    if (messageOf(id).direction !== `out`) {
        refuse(`only the person who sent a message changes its words`, 403);
    }
    const at = Date.now();
    setTimeout(() => {
        changeMessage(id, (held) => (held.edited?.at === at ? { ...held, edited: { at, delivery: DELIVERED } } : held));
    }, CHANGE_AFTER_MS);
    return changeMessage(id, (held) =>
        held.delivery?.state === `queued` ? { ...held, text } : { ...held, text, edited: { at, delivery: { state: `queued`, attempts: 0 } } },
    );
};

// Filed in the outbox and answered at once; taken by the far side a few seconds later, as an awake contact would.
export const send = (input: S2sMessageSend) => sendFiles({ ...input, contact: input.to }, input.files.map((file) => ({ name: file.name, bytes: fromBase64(file.data) })));

/** A message with files of any size, as "Send to…" hands them over (sends/sends.handler.ts). */
export const sendFiles = (
    input: Pick<S2sMessageSend, `text` | `thread` | `subject` | `replyTo` | `chat`> & { readonly contact: string },
    carrying: readonly { readonly name: string; readonly bytes: Uint8Array<ArrayBuffer> }[],
) => {
    const contact = contactOf(SHOP, input.contact);
    if (contact.state !== `accepted`) {
        return { state: `refused` as const, reason: `${contact.name} is not an accepted contact.` };
    }
    const thread = input.thread ?? `t-${crypto.randomUUID().slice(0, 8)}`;
    const fresh: Held = { summary: { id: thread, contact: contact.id, contactName: contact.name, scope: contact.scope }, messages: [] };
    if (input.subject !== undefined) {
        fresh.summary.subject = input.subject;
    }
    const held = threads.get(thread) ?? fresh;
    const made = message(thread, contact.id, `out`, 0, input.text, {
        ...(input.replyTo === undefined ? {} : { replyTo: input.replyTo }),
        ...(input.chat === undefined ? {} : { toChat: input.chat }),
        attachments: carrying.map(({ name, bytes }) => ({ name, size: bytes.length })),
        delivery: { state: `queued`, attempts: 0 },
        by: { kind: `person`, email: DEMO_USER.email },
    });
    for (const { name, bytes } of carrying) {
        sentFiles.set(`${made.id}/${name}`, bytes);
    }
    held.messages.push(made);
    threads.set(thread, held);
    if (contact.id === AWAKE) {
        setTimeout(() => {
            changeMessage(made.id, (each) => ({ ...each, delivery: DELIVERED }));
            answerFrom(held, made);
        }, CHANGE_AFTER_MS);
    } else {
        setTimeout(() => changeMessage(made.id, (each) => ({ ...each, delivery: DELIVERED })), DELIVERED_AFTER_MS);
    }
    return { state: `queued` as const, id: made.id, thread };
};

/** An attestation asked for or vouched, filed in the contact's thread: the one the request it answers is in, else a new one. */
export const sendAttestation = (contactId: string, sent: Pick<S2sThreadMessage, `kind` | `text` | `claims` | `attestation`>, replyTo?: string) => {
    const contact = contactOf(SHOP, contactId);
    if (contact.state !== `accepted` || contact.scope.kind !== `sandbox`) {
        return { state: `refused` as const, reason: `${contact.name} is not an accepted sandbox contact.` };
    }
    const answered =
        replyTo === undefined
            ? undefined
            : [...threads.values()].find((held) => held.summary.contact === contact.id && held.messages.some((each) => each.id === replyTo));
    const thread = answered?.summary.id ?? `t-${crypto.randomUUID().slice(0, 8)}`;
    const held: Held = answered ?? { summary: { id: thread, contact: contact.id, contactName: contact.name, scope: contact.scope }, messages: [] };
    const made = message(thread, contact.id, `out`, 0, sent.text, { ...sent, delivery: { state: `queued`, attempts: 0 } });
    if (replyTo !== undefined) {
        made.replyTo = replyTo;
    }
    held.messages.push(made);
    threads.set(thread, held);
    setTimeout(() => {
        held.messages = held.messages.map((each) => (each.id === made.id ? { ...each, delivery: { state: `sent`, attempts: 1 } } : each));
    }, DELIVERED_AFTER_MS);
    return { state: `queued` as const, id: made.id, thread };
};

/** A received message, by its id: what adding a vouch to this identity reads. */
export const receivedOf = (id: string): S2sThreadMessage => messageOf(id);

const messageOf = (id: string): S2sThreadMessage =>
    [...threads.values()].flatMap((held) => held.messages).find((each) => each.id === id) ?? refuse(`No message here is called ${id}.`, 404);

// A file of a message, as it went: what was sent from here by its own bytes, anything else from the fixture.
const bytesIn = async (id: string, name: string) => {
    const sent = sentFiles.get(`${id}/${name}`);
    return sent === undefined ? await messageFile(name) : { type: `application/octet-stream`, bytes: sent };
};

const carried = async (id: string, name: string) => {
    if (!messageOf(id).attachments.some((each) => each.name === name)) {
        refuse(`That message carries no file called ${name}.`, 404);
    }
    return (await bytesIn(id, name)) ?? refuse(`${name} is not on this machine any more.`, 404);
};

export const fileOf = async (id: string, name: string): Promise<Response> => {
    const file = await carried(id, name);
    return new Response(file.bytes, { headers: { "content-type": file.type, "content-disposition": `attachment; filename="${name}"` } });
};

/** A file of a message, as bytes: what forwards it. */
export const fileBytes = async (id: string, name: string): Promise<Uint8Array<ArrayBuffer>> => (await carried(id, name)).bytes;

/** Every file contacts sent, for the list of what arrived. */
export const receivedFiles = (): { message: string; name: string; size: number; at: number; contact: { contact: string; name: string } }[] =>
    [...threads.values()].flatMap(({ summary, messages }) =>
        messages
            .filter(({ direction }) => direction === `in`)
            .flatMap(({ id, sentAt, attachments }) =>
                attachments.map(({ name, size }) => ({ message: id, name, size, at: sentAt, contact: { contact: summary.contact, name: summary.contactName } })),
            ),
    );

/** A picture of it at the size a conversation draws it, or word that its file is what to draw. */
export const pictureOf = async (id: string, name: string): Promise<Response> => {
    const drawn = await smallerPicture(name, (await carried(id, name)).bytes);
    return drawn === undefined
        ? Response.json({ error: `there is nothing smaller to draw of ${name}: draw the file` }, { status: 415 })
        : new Response(drawn, { headers: { "content-type": drawn.type } });
};

// A recording as an element plays it: the ticket is minted for one message's file, and names it again when it is spent.
const played = new Map<string, { readonly id: string; readonly name: string }>();
const mediaPath = (id: string, name: string): string => `s2s/${id}/${name}`;
export const mediaTicket = async ({ id, name }: { readonly id: string; readonly name: string }) => {
    await carried(id, name);
    const minted = mintFileTicket(mediaPath(id, name));
    played.set(minted.ticket, { id, name });
    return minted;
};
export const mediaOf = async (ticket: string, request: Request): Promise<Response> => {
    const file = played.get(ticket);
    if (file === undefined || !mediaTicketCovers(ticket, mediaPath(file.id, file.name))) {
        return Response.json({ error: `this pass to play a file has expired: open it again` }, { status: 401 });
    }
    const { type, bytes } = await carried(file.id, file.name);
    // `?download=1` saves it where a player would play it.
    const saved = new URL(request.url).searchParams.get(`download`) === `1`;
    return rangedAnswer(bytes, request, new Headers({ "content-type": type, ...(saved ? { "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}` } : {}) }));
};

// Copied into the workspace's folder, never over a file already there.
export const take = async (id: string, { dest, files: only }: S2sTake) => {
    const held = messageOf(id);
    const folder = dest.replace(/\/+$/u, ``);
    const taken = held.attachments.filter((each) => only === undefined || only.includes(each.name));
    for (const file of taken) {
        holdBytes(`${folder}/${file.name}`, (await bytesIn(id, file.name))?.bytes ?? new Uint8Array());
    }
    return { dest: folder, files: taken.map((each) => each.name) };
};

// What waits, read off the threads: every sent message not yet taken, and the ones that never will be.
export const outbox = (): S2sOutbox => ({
    entries: [...threads.values()].flatMap((held) =>
        held.messages
            .filter((each) => each.direction === `out` && (each.delivery?.state === `queued` || each.delivery?.state === `undelivered`))
            .map((each): S2sOutboxEntry => {
                const entry: S2sOutboxEntry = {
                    id: each.id,
                    contact: each.contact,
                    contactName: held.summary.contactName,
                    kind: each.kind,
                    thread: held.summary.id,
                    state: each.delivery?.state === `undelivered` ? `undelivered` : `waiting`,
                    attempts: each.delivery?.attempts ?? 0,
                    firstAt: each.sentAt,
                };
                if (entry.state === `waiting`) {
                    entry.nextAt = Date.now() + 4 * MINUTE;
                }
                if (each.delivery?.reason !== undefined) {
                    entry.lastError = each.delivery.reason;
                }
                return entry;
            }),
    ),
});
