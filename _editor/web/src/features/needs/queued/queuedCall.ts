import type { OutsideHop, QueuedCall, QueuedNeed } from "@intentic/sandbox-contract/schemas/needs";
import type { IconName } from "@intentic/ui";
import { formatMoney } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import type { HintLane, LaneStep } from "../../../components/hint/hintLanes";
import { commandEnvironment } from "../../../components/card/commandPlace";
import { purchaseAmount } from "../../wallet/cards/cardPurchase";

// A queued call as its card reads it (NeedQueuedCall, NeedQueuedBody, QueuedWhy): the exact text it would carry out, the
// facts its title cannot carry as a glyph and a few words each, why it waited, and the drawing behind that. Pure.

/** A payment's figure the reader's way: dollars as formatMoney says them, the challenge's own text where it is no number. */
const queuedAmount = (usd: string): string => {
    const value = Number(usd);
    return usd.trim() !== `` && Number.isFinite(value) ? formatMoney(value) : `$${usd}`;
};

/** The call's exact text, and whether a shell would read it (coloured as one) rather than words typed, an app or a request line. */
export const queuedText = (call: QueuedCall): { readonly text: string; readonly shell: boolean } | undefined => {
    switch (call.gate) {
        case `device-command`:
            return { text: call.program, shell: call.how === `command` || call.how === `phone-command` };
        case `secret-send`:
            return call.text === undefined ? undefined : { text: call.text, shell: true };
        case `outward`:
        case `manage`:
            return { text: call.text, shell: true };
        case `payment`:
            return { text: `${call.method} ${call.url}`, shell: false };
        // The merchant's page the card would be bound to, whole: its host is what the card may be spent on.
        case `card`:
            return { text: call.merchantUrl, shell: false };
    }
};

/**
 * One fact under the quoted call: a glyph and a few words, with `code` for what is written as typed (a folder, an
 * address), shown whole. `tone` marks what widens access, which stays in sight.
 */
export interface CallFact {
    readonly key: string;
    readonly icon: IconName;
    readonly text?: string;
    readonly code?: string;
    readonly tone?: `warning`;
}

// A distro the icon set has a mark for wears it; any other wears Linux's.
const DISTRO_MARKS = new Map<string, IconName>([
    [`archlinux`, `archlinux`],
    [`ubuntu`, `ubuntu`],
    [`debian`, `debian`],
    [`fedora`, `fedora`],
]);
const distroMark = (distro: string | undefined): IconName => DISTRO_MARKS.get((distro ?? ``).toLowerCase().replace(/[^a-z]/g, ``)) ?? `linux`;

// The environment on that computer, where the call named one: the yes is kept for exactly it.
const environmentFact = (named: string): CallFact => {
    const place = commandEnvironment(named);
    if (place.kind === `wsl`) {
        return { key: `in`, icon: distroMark(place.distro), text: place.distro ?? t(`needs.queued.wslDefault`) };
    }
    return place.kind === `windows`
        ? { key: `in`, icon: `windows`, text: t(`needs.queued.windowsSide`) }
        : { key: `in`, icon: `server`, text: place.name };
};

/**
 * What the call's title stops short of, each in a glyph and a few words: where a command runs (the phone behind a
 * computer, the environment, the folder, as administrator), who a payment pays and on which network, the card a purchase
 * would make and its limit, where a secret typed into a window would go. Empty where the title and the quote say it all.
 */
export const callFacts = (call: QueuedCall): CallFact[] => {
    switch (call.gate) {
        case `device-command`:
            return [
                ...(call.how === `phone-command`
                    ? [{ key: `phone`, icon: `mobile`, text: t(`needs.queued.phoneOn`, { device: call.device }) } as const]
                    : []),
                ...(call.in === undefined || call.in === `` ? [] : [environmentFact(call.in)]),
                ...(call.cwd === undefined || call.cwd === `` ? [] : [{ key: `cwd`, icon: `folder`, code: call.cwd } as const]),
                ...(call.admin === true ? [{ key: `admin`, icon: `shield`, text: t(`needs.queued.admin`), tone: `warning` } as const] : []),
            ];
        case `payment`:
            return [
                { key: `pays`, icon: `wallet`, text: t(`needs.queued.payTo`), code: call.payTo },
                { key: `network`, icon: `link`, text: t(`needs.queued.network`, { network: call.network }) },
            ];
        case `card`:
            return [
                {
                    key: `card`,
                    icon: `credit-card`,
                    text: t(call.rail === `link` ? `needs.queued.cardLink` : `needs.queued.cardIssuing`, {
                        limit: `${call.limit} ${call.currency.toUpperCase()}`,
                    }),
                },
            ];
        // With no text to quote (a value typed into a window or an app), where it goes is the one thing left to show.
        case `secret-send`:
            return call.text === undefined ? [{ key: `place`, icon: `key`, text: call.place }] : [];
        case `outward`:
        case `manage`:
            return [];
    }
};

/** The words a payment's or a card purchase's yes says, naming what it spends; every other call's says once. */
export const approveWords = (call: QueuedCall): string => {
    switch (call.gate) {
        case `payment`:
            return t(`needs.queued.approvePay`, { amount: queuedAmount(call.amountUsd) });
        case `card`:
            return t(`needs.queued.approveCard`, { amount: purchaseAmount(call) });
        default:
            return t(`needs.queued.approve`);
    }
};

const sentenceCase = (words: string): string => `${words.charAt(0).toUpperCase()}${words.slice(1)}`;

// The labels the daemon files a tool result's source under (guard/outside-results.ts `outsideSourceOf`, the outside servers
// of reserved-servers.ts), said as what came in. Prose sources ("a fetched web page") read as they are.
const SOURCE_LABELS = new Map<string, { readonly icon: IconName; readonly key: string }>([
    [`web`, { icon: `globe`, key: `web` }],
    [`WebFetch`, { icon: `globe`, key: `web` }],
    [`web-search`, { icon: `search`, key: `webSearch` }],
    [`WebSearch`, { icon: `search`, key: `webSearch` }],
    [`shell-fetch`, { icon: `terminal`, key: `shellFetch` }],
    [`code-fetch`, { icon: `code`, key: `codeFetch` }],
    [`browser`, { icon: `browsers`, key: `browser` }],
    [`devices`, { icon: `desktop`, key: `devices` }],
    [`inbox`, { icon: `inbox`, key: `inbox` }],
]);

// Where outside content first came in: a known label in words, another one-word label as the connection it names, else the
// daemon's own words.
const sourceStep = (words: string): LaneStep => {
    const known = SOURCE_LABELS.get(words);
    if (known !== undefined) {
        return { icon: known.icon, text: t(`needs.queued.source.${known.key}`) };
    }
    return /\s/.test(words.trim()) ? { icon: `globe`, text: sentenceCase(words) } : { icon: `plug`, text: words, mono: true };
};

// A hop as a box of the drawing and as words: a conversation by its handle, a subagent by its runtime, else where it came in.
const hopStep = (hop: OutsideHop): LaneStep => {
    switch (hop.kind) {
        case `conversation`:
            return { icon: `comments`, text: hop.handle, mono: true };
        case `runtime`:
            return { icon: `subagents`, text: t(`needs.queued.subagentOn`, { runtime: hop.runtime }) };
        case `source`:
            return sourceStep(hop.words);
    }
};

/** Why a call waited, as the line under it says it. */
export interface QueuedWhy {
    readonly icon: IconName;
    readonly text: string;
    /** The daemon's whole sentence, for the hover card, where the line's few words leave something out (a payment's cap). */
    readonly told?: string;
}

/**
 * Why it waited, as one glyph and a few words: where outside content came from (its first source, and how many
 * conversations carried it), a payment's own reason (its cap, or the wallet's allow list), or the owner's guardrail.
 */
export const queuedWhy = (subject: Pick<QueuedNeed, `source` | `because` | `outsideFrom`>): QueuedWhy => {
    if (subject.source === `outside`) {
        const hops = subject.outsideFrom ?? [];
        const first = hops.at(-1);
        // One queued before the chain was kept (2026-12-27): the daemon's sentence still names it, behind the hover.
        if (first === undefined) {
            return { icon: `globe`, text: t(`needs.queued.outside`), told: subject.because };
        }
        const carriers = hops.slice(0, -1).filter((hop) => hop.kind === `conversation`).length;
        const { icon = `globe`, text: origin } = hopStep(first);
        return { icon, text: carriers === 0 ? origin : t(`needs.queued.via`, { origin, count: carriers }, carriers) };
    }
    if (subject.source === `cap`) {
        return { icon: `wallet`, text: t(`needs.queued.overCap`), told: subject.because };
    }
    if (subject.source === `allow-list`) {
        return { icon: `wallet`, text: t(`needs.queued.offAllowList`), told: subject.because };
    }
    return { icon: `clock`, text: t(`needs.queued.held`) };
};

/**
 * The hover card's drawing: how outside content reached this agent, where it did (first source on the left, this agent
 * on the right), then what a yes lets through, and what it does not.
 */
export const queuedLanes = (subject: Pick<QueuedNeed, `source` | `outsideFrom`>): HintLane[] => {
    const hops = subject.source === `outside` ? (subject.outsideFrom ?? []) : [];
    return [
        ...(hops.length === 0
            ? []
            : [
                  {
                      name: t(`needs.queued.hint.cameIn`),
                      steps: [...hops.toReversed().map(hopStep), { icon: `robot`, text: t(`needs.queued.hint.thisAgent`) } as const],
                  },
              ]),
        {
            name: t(`needs.queued.approve`),
            steps: [
                { icon: `check`, text: t(`needs.queued.hint.thisCall`) },
                { text: t(`needs.queued.hint.runsOnce`), tone: `good` },
            ],
        },
        {
            name: t(`needs.queued.hint.after`),
            steps: [{ text: t(`needs.queued.hint.anythingElse`) }, { icon: `clock`, text: t(`needs.queued.hint.afresh`), tone: `faded` }],
        },
    ];
};
