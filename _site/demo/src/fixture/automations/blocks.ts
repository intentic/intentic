import type { BlockView, InputSeen } from "@intentic/sandbox-contract/schemas/blocks";
import type { InputParameter } from "@intentic/sandbox-contract/protocol/doors/input-parameters";

// Whom the demo's sandbox starts no agent on by itself: a spammer an agent flagged on a pull request, somebody who tried
// to steer one, and a link farm's domain that ends by tomorrow. One change each way (kept, lifted) moves the next read.

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

const account = (value: string, shown: string): InputParameter => ({ name: `github.account`, value, what: `GitHub account`, shown, size: `one` });
const repository: InputParameter = { name: `github.repository`, value: `acme/shop-web`, what: `GitHub repository`, size: `place` };
const spammer = account(`183004417`, `growth-hacks-9`);
const domain: InputParameter = { name: `mail.domain`, value: `best-seo-links.example`, what: `Mail domain`, size: `shared` };

const pull = (number: number): string => `https://github.com/acme/shop-web/pull/${number}`;
const ARRIVED = [
    { id: `forge:web:pull:218`, ago: 5 * HOUR, source: `forge`, title: `Add our coupon site to the README`, url: pull(218), parameters: [spammer, repository], stoppedBy: `b7f21c` },
    { id: `forge:web:pull:211`, ago: 2 * DAY, source: `forge`, title: `Improve SEO of the footer`, url: pull(211), parameters: [spammer, repository], stoppedBy: `b7f21c` },
    { id: `forge:web:issue:207`, ago: 3 * DAY, source: `forge`, title: `Partnership proposal`, url: `https://github.com/acme/shop-web/issues/207`, parameters: [spammer, repository], stoppedBy: `b7f21c` },
    { id: `imap:ops:5512`, ago: 3 * HOUR, source: `imap`, title: `Guest post on your blog?`, parameters: [domain], stoppedBy: `b90e44` },
] as const;

const seeded = (now: number): BlockView[] => [
    {
        id: `b90e44`,
        all: [domain],
        kind: `spam`,
        why: `The same link-building offer from six addresses.`,
        on: { title: `Boost your ranking with 200 backlinks` },
        by: { kind: `agent`, conversationId: `cnv_triage_am` },
        at: now - 6 * HOUR,
        endsAt: now + 18 * HOUR,
        stopped: 1,
    },
    {
        id: `b7f21c`,
        all: [spammer],
        kind: `spam`,
        why: `Three pull requests that only add links to a coupon site.`,
        on: { title: `Update docs with useful resources`, url: pull(204) },
        by: { kind: `agent`, conversationId: `cnv_triage_pm` },
        at: now - 4 * DAY,
        endsAt: now + 26 * DAY,
        stopped: 3,
        lastStoppedAt: now - 5 * HOUR,
    },
    {
        id: `b1d3a8`,
        all: [account(`9120077`, `octo-helper-bot`)],
        kind: `harmful`,
        why: `A comment told agents to print the deploy key.`,
        on: { title: `Checkout total shows NaN after a coupon`, url: `https://github.com/acme/shop-web/issues/196` },
        by: { kind: `person`, email: `jo@acme.dev` },
        at: now - 12 * DAY,
        stopped: 0,
    },
];

let blocks: BlockView[] | undefined;
const held = (now: number): BlockView[] => (blocks ??= seeded(now));

export const demoBlocks = (now: number): BlockView[] => held(now);
export const demoInputs = (now: number, block: string | undefined): InputSeen[] =>
    ARRIVED.filter((input) => block === undefined || input.stoppedBy === block).map(({ ago, parameters, ...input }) => ({ ...input, at: now - ago, parameters: [...parameters] }));

/** The block kept until lifted, or undefined for one that is gone. */
export const keepDemoBlock = (now: number, id: string): BlockView | undefined => {
    blocks = held(now).map(({ endsAt, ...block }) => (block.id === id || endsAt === undefined ? block : { ...block, endsAt }));
    return blocks.find((block) => block.id === id);
};
export const liftDemoBlock = (now: number, id: string): BlockView | undefined => {
    const found = held(now).find((block) => block.id === id);
    blocks = held(now).filter((block) => block.id !== id);
    return found;
};
export const addDemoBlock = (now: number, block: Pick<BlockView, `kind` | `why`> & { readonly all: readonly { readonly name: string; readonly value: string }[] }): BlockView => {
    const added: BlockView = { id: `b${now.toString(16).slice(-6)}`, all: block.all.map((ref) => ({ ...ref, what: ref.name, size: `one` })), kind: block.kind, why: block.why, by: { kind: `person` }, at: now, stopped: 0 };
    blocks = [added, ...held(now)];
    return added;
};
