import type {
    S2sAttestation,
    S2sMessageSend,
    S2sOutbox,
    S2sOutboxEntry,
    S2sTake,
    S2sThread,
    S2sThreadMessage,
    S2sThreadsList,
    S2sThreadSummary,
} from "@intentic/sandbox-contract/schemas/s2s";
import { refuse } from "@intentic/contract-serve";
import { DEMO_USER } from "../../platform";
import { DEMO_DAEMON_ORIGIN } from "../../transport";
import { holdBytes } from "../workspace/bytes";
import { contactOf, contactsList } from "./s2sContacts";
import { fingerprintOf, keysOf, SIG } from "./s2sIdentity";
import { FEATURED_AGENT_ID } from "../../fixture/fleet";

// This sandbox's inbox, as the daemon's threads keep it: a research sandbox's churn figures with their spreadsheets (the
// newest reply unread, a question of ours still waiting in the outbox because the research machine sleeps), the owner's
// logos sent over from their laptop, a problem report, an invoice summary whose answer could not be delivered once the
// billing sandbox's key changed (each sent message saying who here sent it and, once read, when), and vouches: ours asked of the research sandbox, its vouch back (not yet added to this
// identity) and its own ask. Sending, reading, deleting and taking files write here, and so do asking and vouching.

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

// The page the research sandbox sent with its figures: churn week by week, a tier at a time, in the theme of whoever
// opens it. Drawn in the conversation once the reader opens it (the editor's MessagePage), sealed like any page there.
const CHURN_DASHBOARD = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Churn by week</title>
<style>
  body { font: 13px/1.5 var(--font-sans); color: var(--foreground); }
  h1 { margin: 0 0 2px; font-size: 15px; }
  p { margin: 0 0 12px; color: var(--muted-foreground); }
  .tiers { display: flex; gap: 4px; margin-bottom: 14px; }
  .tiers button { padding: 4px 12px; border: 1px solid var(--border); border-radius: 999px; background: var(--card); color: var(--foreground); font: inherit; cursor: pointer; }
  .tiers button[aria-pressed="true"] { border-color: var(--primary); background: var(--primary); color: var(--primary-foreground); }
  .weeks { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; align-items: end; height: 120px; }
  .week { display: flex; flex-direction: column; justify-content: flex-end; align-items: center; gap: 4px; height: 100%; }
  .bar { width: 100%; border-radius: 6px 6px 2px 2px; background: var(--chart-1); transition: height 0.2s; }
  .week:nth-child(2) .bar { background: var(--chart-4); }
  .week span { font-size: 11px; color: var(--muted-foreground); font-variant-numeric: tabular-nums; }
  a { color: var(--accent); }
</style>
</head>
<body>
<h1>Churn by week, October</h1>
<p>Share of each tier's customers who cancelled. <a href="https://research.example.com/churn-method">How it is counted</a></p>
<div class="tiers" id="tiers"></div>
<div class="weeks" id="weeks"></div>
<script>
  const data = { Starter: [1.5, 1.8, 1.7, 1.6], Pro: [1.4, 4.9, 1.8, 1.4], Team: [0.8, 0.7, 0.7, 0.7] };
  const tiers = document.getElementById("tiers"), weeks = document.getElementById("weeks");
  const draw = (tier) => {
    tiers.innerHTML = "";
    for (const name of Object.keys(data)) {
      const pick = document.createElement("button");
      pick.textContent = name;
      pick.setAttribute("aria-pressed", String(name === tier));
      pick.onclick = () => draw(name);
      tiers.append(pick);
    }
    weeks.innerHTML = data[tier].map((rate, week) => '<div class="week"><span>' + rate.toFixed(1) + '%</span><div class="bar" style="height:' + rate * 18 + 'px"></div><span>week ' + (week + 1) + '</span></div>').join("");
  };
  draw("Pro");
</script>
</body>
</html>
`;

// What each file is, for its download and its thumbnail: a spreadsheet's rows, a logo's markup, a chart's own PNG.
const bytesOf = (base64: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
const FILES = new Map<string, { readonly type: string; readonly body: string | Uint8Array<ArrayBuffer> }>([
    [`churn-october.csv`, { type: `text/csv`, body: `plan,customers,churned,rate\nstarter,1840,121,6.6%\npro,612,58,9.5%\nteam,204,6,2.9%\n` }],
    [`churn-by-tier.csv`, { type: `text/csv`, body: `tier,september,october,change\nstarter,6.1%,6.6%,+0.5\npro,5.8%,9.5%,+3.7\nteam,3.0%,2.9%,-0.1\n` }],
    [`cohorts.png`, { type: `image/png`, body: bytesOf(`iVBORw0KGgoAAAANSUhEUgAAAeAAAAEsBAMAAADp0H1pAAAAGFBMVEX6+PPV0sy5mV+dmZN5cGPEXD5kXFNLRDzNtBFRAAAEkElEQVR42u3dwW/aSBTH8Tey5blOhQXX1Wr/ACNHcDXCyl73sHsfROReQUT9+/vGJGl3VWNrKdQevr9UDpBX6EcePG9QNREhhBBCCCGE/PTYZvdx818/OLx9n/3ob73/sJggWBaXwXIJfJgi2NrtvHHy7O3qpIKD3YYb8tosnJX10Urzp5w+F1qoj4U6rdb7enwtv0wRPLdum1Rp8WSLRQt24Yackn1RyiG3abGWkzkE8CnxWqfVel+Px0me4WZnW2Z7ss+3wpfeOvqNPDv73cPnOj1+/JniGZYu8GHnxdRRgnV4ZkUZSMfkHXxMqqdCvLWZDul2pK/DY1qn1Xr/fJwoWC9ApvHBud6/g18bsU7WJ2uaFpx8WYfHtE6r9X57bOKao+ftMXXzQVPV9GOO52/fWpPIwYQQQgi5YWrAgAEDBgwYMGDAgAEDBgwYMGDAvza5/nvndbEq0gcBb0wR/ouN9+WDgL1+LUV2vnqYM+ylrF0+c4/yHt4q2FQyy91jgAvFOh3WlfcPMqSTQod1lRSPAs63UuW1S2VV0HgABgx4xPmnM38BBgwYMGDAgAEDBgwYMGDAgAEDBgwYMGDAgAEDBgwYMGDAgAEDBgwYMGDAgAEDBgwYMGDAgAEDBgwYMGDAgAEDBjx68LwuJK9d16Yz8YHD73TaGd+16Ux84KW0+7B0bToTH7isnSw+d246EyHYVOe9lH686Ux8YNfupNS56Ux84E17hjs3nYkPrFPSpU1naDwAAwY8EvDvnfkNMOBRgsPCL62la+EXHzgs/MrQQZUPAg4LP+2SuxZ+8YHDwk/BXQu/CMG6LAjroI6FX3zgnoVffOCw8NOLVtfCLz5wWPjptNS18JsU2Bwk6f5oNcLGIz2ES9IV+3lPDbz0spHiiv28JwbWkyv7q/bznhg41clmZ6rrZtgpgef16foZdlrTkpdl90erUYJ1hnXXzbARNR6AxwzWHkpWco8eaiRg7aHSldyjhxoJWHsoyeS6TymmBA49lIKv+5RiSuDQQyn4Hj3UOMChhwrgO/RQY5mW2jN8jx5qNOBKwffooSbReAAGDHis4PtTAAMGDBgwYMCAAQMGDBgwYMCAAQMGDBgwYMCAAQMGDBgwYMCAAQMGDBgwYMCAAQMGDBgwYMCAAQMGDBgwYMCAAQMGDBgwYMCAAQMGDBgwYMCAAQMGDLgT/J90v/wfv7SqG/z3R031f8BTTiWEEEIImWj88Kq+0vWQZzL1ZkBV0lYlIwdviwHPlLp8QFWude3u9TcAZ/q8+9oNqOoDb6pQVa8uFmXOJLXLni6f542Yqq7W1a3AJ+OvB5sigBO3uDxY925pKttznvWl9q681Rm2chA/oMr3ve92WhUKL5dtX2pve4arvlRzkyGdir52L/ityvc918z2g41kXlwfWIf0803A2SefuXX7C8KGVF3MTDKtSnuGdObyTRjSs76LVu5K+/PBpnbmZdUHfqvaXn6upaSfXlam56Kl01IeLlpVz9tja+oqncLSNxk07WQSTYY1FhGBCSGEEEIIIYQQQgghhBBCCCGjyFdAV1NrAmdx4gAAAABJRU5ErkJggg==`) }],
    [`logo.svg`, { type: `image/svg+xml`, body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#b9995f"/></svg>\n` }],
    [`logo-dark.svg`, { type: `image/svg+xml`, body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#2b2418"/></svg>\n` }],
    [`invoices-october.pdf`, { type: `application/pdf`, body: `%PDF-1.4 stand-in` }],
    [`churn-dashboard.html`, { type: `text/html`, body: CHURN_DASHBOARD }],
]);
const encoded = (body: string | Uint8Array<ArrayBuffer> | undefined): Uint8Array<ArrayBuffer> => (body instanceof Uint8Array ? body : new TextEncoder().encode(body ?? ``));
const sizeOf = (name: string): number => encoded(FILES.get(name)?.body).length * 37;
// The bytes of what was sent from here, by message and name, so a sent picture draws and a sent file downloads as it went.
const sentFiles = new Map<string, Uint8Array<ArrayBuffer>>();

interface Held {
    summary: Omit<S2sThreadSummary, `last` | `unread` | `messages` | `undelivered`>;
    messages: S2sThreadMessage[];
}

const message = (thread: string, contact: string, direction: `in` | `out`, ago: number, text: string, more: Partial<S2sThreadMessage> = {}): S2sThreadMessage => {
    const at = Date.now() - ago;
    const made: S2sThreadMessage = { id: envelopeId(at), thread, contact, direction, kind: `message`, text, attachments: [], sentAt: at, read: true, ...more };
    if (direction === `in`) {
        made.receivedAt = at + 1_500;
    } else if (made.delivery === undefined) {
        made.delivery = { state: `sent`, attempts: 1 };
    }
    return made;
};
const files = (...names: string[]) => names.map((name) => ({ name, size: sizeOf(name) }));

// The research sandbox's vouch for this one, as it signed it (shapes only, as every key in the demo).
const researchVouch = (): S2sAttestation => ({
    v: 1,
    type: `sandbox-vouch`,
    issuer: { sandbox: `research7f2`, address: `research-7f2.intentic.app`, fingerprint: fingerprintOf(`research-desk`), keys: keysOf(`research-desk`), name: `research-desk` },
    subject: { sandbox: `acmeshop`, address: SHOP.hostname, fingerprint: fingerprintOf(`acme-shop#1`) },
    claims: { kind: `organisation`, organisation: `Acme Shop`, verifiedBy: `employment`, country: `PL` },
    issuedAt: Date.now() - 2 * DAY,
    validUntil: Date.now() + 363 * DAY,
    sig: SIG,
});

const seed = (): Held[] => [
    {
        summary: { id: `t-churn`, contact: `research`, contactName: `research-desk`, scope: { kind: `sandbox` }, subject: `October churn` },
        messages: [
            message(`t-churn`, `research`, `in`, 2 * DAY + 3 * HOUR, "Here is the churn breakdown you asked for. Starter is steady; Pro jumped, which I did not expect.\n\n![October cohorts](cohorts.png)", {
                attachments: files(`churn-october.csv`, `cohorts.png`),
            }),
            message(`t-churn`, `research`, `out`, 2 * DAY + HOUR, `Thanks. Can you split it by plan tier against September?`, {
                by: { kind: `person`, email: DEMO_USER.email },
                readAt: Date.now() - 2 * DAY + 20 * MINUTE,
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
                { attachments: files(`churn-by-tier.csv`, `churn-dashboard.html`), read: false },
            ),
            message(`t-churn`, `research`, `out`, 11 * MINUTE, `Could you also send the raw cancellation events for Pro, so we can line them up with the pricing change?`, {
                delivery: { state: `queued`, attempts: 3, reason: `research-desk is asleep: its machine did not answer` },
                // Asked by the agent working on the pricing change, through `messages send` with its turn proof.
                by: { kind: `conversation`, id: FEATURED_AGENT_ID },
            }),
        ],
    },
    {
        summary: { id: `t-logos`, contact: `ada-laptop`, contactName: `ada-laptop`, scope: { kind: `person`, person: DEMO_USER.email } },
        messages: [
            message(`t-logos`, `ada-laptop`, `in`, 20 * HOUR, `The logo files from my laptop, light and dark. Use them for the new checkout header.`, {
                attachments: files(`logo.svg`, `logo-dark.svg`),
                as: DEMO_USER.email,
            }),
        ],
    },
    {
        summary: { id: `t-report`, contact: `research`, contactName: `research-desk`, scope: { kind: `sandbox` }, subject: `Checkout latency` },
        messages: [
            message(`t-report`, `research`, `in`, 3 * DAY, "p95 of `POST /api/cart` rose from 380 ms to 2.4 s after Tuesday's deploy; the slow part is the tax lookup.", { kind: `report` }),
        ],
    },
    {
        summary: { id: `t-vouch`, contact: `research`, contactName: `research-desk`, scope: { kind: `sandbox` } },
        messages: [
            message(`t-vouch`, `research`, `out`, 3 * DAY, `We ran the churn study together; could you vouch for the shop?`, {
                kind: `attestation.request`,
                claims: { kind: `organisation`, organisation: `Acme Shop` },
            }),
            message(`t-vouch`, `research`, `in`, 2 * DAY, `Gladly: we know you from the study and your payroll.`, { kind: `attestation.issued`, attestation: researchVouch(), read: false }),
            message(`t-vouch`, `research`, `in`, 2 * DAY - 5 * MINUTE, `And would you vouch for us in return? We are the research team at Acme.`, {
                kind: `attestation.request`,
                claims: { kind: `organisation`, organisation: `Acme Research`, verifiedBy: `in-person` },
                read: false,
            }),
        ],
    },
    {
        summary: { id: `t-invoices`, contact: `billing`, contactName: `billing-partners`, scope: { kind: `sandbox` }, subject: `Invoices for October` },
        messages: [
            message(`t-invoices`, `billing`, `in`, 6 * DAY, `October's invoice summary is attached. Two refunds are still open on our side.`, { attachments: files(`invoices-october.pdf`) }),
            message(`t-invoices`, `billing`, `out`, 4 * DAY, `Got it. Which two? We show only one refund pending here.`, {
                delivery: { state: `undelivered`, attempts: 1, reason: `Its key changed with no proof; held until a person trusts the new key.` },
            }),
        ],
    },
];

const threads = new Map<string, Held>(seed().map((held) => [held.summary.id, held]));

const summaryOf = ({ summary, messages }: Held): S2sThreadSummary => {
    const last = messages.at(-1);
    return {
        ...summary,
        last: { at: last?.receivedAt ?? last?.sentAt ?? 0, direction: last?.direction ?? `in`, preview: (last?.text ?? ``).replace(/\s+/gu, ` `).slice(0, 200) },
        unread: messages.filter((each) => each.direction === `in` && !each.read).length,
        messages: messages.length,
        undelivered: messages.filter((each) => each.delivery?.state === `undelivered`).length,
    };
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

// Filed in the outbox and answered at once; taken by the far side a few seconds later, as an awake contact would.
export const send = (input: S2sMessageSend) => {
    const contact = contactOf(SHOP, input.to);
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
        attachments: input.files.map((file) => ({ name: file.name, size: Math.floor((file.data.length * 3) / 4) })),
        delivery: { state: `queued`, attempts: 0 },
        by: { kind: `person`, email: DEMO_USER.email },
    });
    for (const file of input.files) {
        sentFiles.set(`${made.id}/${file.name}`, bytesOf(file.data));
    }
    held.messages.push(made);
    threads.set(thread, held);
    setTimeout(() => {
        held.messages = held.messages.map((each) => (each.id === made.id ? { ...each, delivery: { state: `sent`, attempts: 1 } } : each));
    }, DELIVERED_AFTER_MS);
    return { state: `queued` as const, id: made.id, thread };
};

/** An attestation asked for or vouched, filed in the contact's thread: the one the request it answers is in, else a new one. */
export const sendAttestation = (contactId: string, sent: Pick<S2sThreadMessage, `kind` | `text` | `claims` | `attestation`>, replyTo?: string) => {
    const contact = contactOf(SHOP, contactId);
    if (contact.state !== `accepted` || contact.scope.kind !== `sandbox`) {
        return { state: `refused` as const, reason: `${contact.name} is not an accepted sandbox contact.` };
    }
    const answered = replyTo === undefined ? undefined : [...threads.values()].find((held) => held.summary.contact === contact.id && held.messages.some((each) => each.id === replyTo));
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

export const fileOf = (id: string, name: string): Response => {
    const held = messageOf(id);
    if (!held.attachments.some((each) => each.name === name)) {
        refuse(`That message carries no file called ${name}.`, 404);
    }
    const file = FILES.get(name) ?? { type: `application/octet-stream`, body: sentFiles.get(`${id}/${name}`) ?? `` };
    return new Response(encoded(file.body), { headers: { "content-type": file.type, "content-disposition": `attachment; filename="${name}"` } });
};

// Copied into the workspace's folder, never over a file already there.
export const take = (id: string, { dest, files: only }: S2sTake) => {
    const held = messageOf(id);
    const folder = dest.replace(/\/+$/u, ``);
    const taken = held.attachments.filter((each) => only === undefined || only.includes(each.name));
    for (const file of taken) {
        holdBytes(`${folder}/${file.name}`, encoded(FILES.get(file.name)?.body));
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
