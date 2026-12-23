import { faceOfHash, identityHash } from "@intentic/sandbox-contract/ids/key-face";
import type { Alert, AlertPerson } from "@intentic/sandbox-contract/schemas/alerts";

// What the demo's alerts are about (alerts.handler.ts raises them): one of each shape the card draws.

export type DemoAlert = Omit<Alert, `state` | `raisedAt` | `expiresAt`>;

const person = (name: string, handle: string): AlertPerson => ({ name, handle, avatar: faceOfHash(identityHash(handle)) });

const GRACE = person(`Grace Hopper`, `@gracehopper`);

// Pull requests a night, over two weeks: the picture the long post is about, so a reader sees why it must be on the card.
const NIGHTS = [4, 5, 4, 7, 9, 8, 12, 15, 14, 19, 24, 27, 33, 41];
const bars = NIGHTS.map(
    (count, night) =>
        `<rect x="${60 + night * 77}" y="${540 - count * 11}" width="52" height="${count * 11}" rx="6" fill="${night === NIGHTS.length - 1 ? `#f97316` : `#64748b`}"/>`,
).join(``);
const CHART = `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="620"><rect width="1200" height="620" fill="#0f172a"/><text x="60" y="70" font-family="sans-serif" font-size="34" fill="#e2e8f0">Pull requests opened between midnight and 6am</text>${bars}<text x="1062" y="${525 - 41 * 11}" font-family="sans-serif" font-size="30" font-weight="700" fill="#f97316">41</text></svg>`,
)}`;

const REPLIES = [
    { id: `night-shift`, text: `The night shift writes, the day shift reads. We invented the newspaper.` },
    { id: `reviewer`, text: `Another agent, obviously. The humans are busy reviewing the reviewer.` },
    { id: `small`, text: `Whoever made them small enough to read. A 40-line PR at 3am is a gift, a 4,000-line one is a hostage note.` },
];
const onX = { action: `Reply`, limit: 280, otherwise: `nothing is posted` };

export const launchAlert = (at: number): DemoAlert => ({
    id: `alert_launch`,
    title: `Grace Hopper posted on X`,
    source: {
        logo: `x`,
        url: `https://x.com/`,
        quote: `Every team I talk to has the same backlog now: not features, but pull requests an agent opened at 3am.\n\nWho reads all of them?`,
        at,
        author: GRACE,
        counts: { replies: 7, likes: 33 },
    },
    choices: REPLIES,
    ...onX,
});

export const richAlert = (at: number): DemoAlert => ({
    id: `alert_rich`,
    title: `Grace Hopper posted on X`,
    source: {
        logo: `x`,
        url: `https://x.com/`,
        quote: `Two weeks of night shifts, counted.\n\nThe agents did not get faster. We got better at leaving them something to do before bed, and nobody got better at reading what they left behind.\n\nThe last bar is last night. I read nine of them. @adalovelace read eleven and says she is fine. She is not fine.\n\nNobody here can say which of these bars they trust, and that is the number I would like to plot next.\n\nSo: who reads the rest? #codereview`,
        at,
        author: GRACE,
        media: [{ kind: `picture`, url: CHART, alt: `Bar chart: pull requests opened at night, from 4 to 41 in two weeks` }],
        quoted: {
            author: person(`Ada Lovelace`, `@adalovelace`),
            text: `Merged eleven pull requests before breakfast. I wrote none of them and I could explain eight.`,
        },
        counts: { replies: 12, likes: 1480 },
    },
    choices: REPLIES,
    ...onX,
    otherwise: `the first reply above goes out for you, unless 10 people have replied by then`,
});

export const chatAlert = (at: number): DemoAlert => ({
    id: `alert_chat`,
    title: `Marta Nowak is asking in the shop's chat`,
    source: {
        quote: `Hi! Do the linen shirts come in 3XL? The page says sold out but your story yesterday showed one.`,
        at,
        author: person(`Marta Nowak`, `Shop chat`),
    },
    as: { name: `Loom & Co` },
    choices: [
        { id: `restock`, text: `They do! The 3XL is back on Friday. Shall I put one aside for you?` },
        { id: `check`, text: `Good eye. Let me check the shelf and come back to you in five minutes.` },
    ],
    action: `Send`,
    otherwise: `she gets the away message`,
});

export const priceAlert = (at: number): DemoAlert => ({
    id: `alert_stock`,
    title: `The supplier's price drops for ten minutes`,
    source: { quote: `Linen shirts, 400 pieces, $6.10 instead of $8.40.`, at },
    choices: [{ id: `order`, text: `Order all 400 at $6.10.` }],
    action: `Order`,
    otherwise: `the order goes out at the usual price tomorrow`,
});
