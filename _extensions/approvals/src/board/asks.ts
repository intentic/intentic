import type { AnsweredAsk, Ask } from "@intentic/extension-api";
import { type ApprovalFix, type ApprovalsList, type ApprovalSummary, beingFixed, blockedGroups, type HookRequest, type HookRequests, waitsBehind } from "@intentic/sandbox-contract/schemas/approvals";
import { fixStanceWords } from "@intentic/extension-ui/tone";
import { toldOf } from "../failure/failure";
import { hookLine, hookSetAsk, hookSetKind, hookSetName, moduleSentence } from "../hookSet.js";
import { postAct, postOpening } from "../postText";
import { waitingHooksOf } from "../useHookRequests";
import { t } from "../i18n.js";
import { aheadOf, isHeld, type JustApproved, movementOf } from "./queue";

// THIS QUEUE AS THE AGENTS BOARD DRAWS IT (api.asks, 2.114.0): what waits on a person is a card in Attention (a proposal owing a
// yes, a failure nobody is on the cause of, a run stopped on something only they can clear, a hook set owing a yes or a no, a
// record that could not be read), what they said yes to and is still to happen a row of Up next, and what was done a row at
// Finished's foot. Each opens to this extension's own card (Whole.vue), which edits, schedules, answers and rejects it, so
// here is only what a line says. Held wakes are not here: the board draws those itself, as it does every automation waiting on
// a person. Until 2027-01-01 the editing, the dates and the history were a page's, Posts & actions, which drew these same
// decisions a second time.
// Pure, so the rules can be tested without a host.

/** The reads it is drawn from (reads.ts), as last answered. Absent hooks and wakes: not a maintainer's, or not read. */
export interface QueueSnapshot {
    readonly list?: ApprovalsList | undefined;
    readonly hooks?: HookRequests | undefined;
    /** Held wakes the sandbox cannot read, by file: they never run, and no card of the board can name them. */
    readonly unreadableWakes?: readonly string[] | undefined;
}

/** The asks that are no item's: files that could not be read, and the unread record of approved hooks. */
export const UNREADABLE = `unreadable`;
export const LEDGER = `hook-ledger`;
const HOOKS = `hooks:`;
export const hooksId = (digest: string): string => `${HOOKS}${digest}`;

// A platform id as a person would say it; the card reads the proper name off the connector's catalog, which a read kept
// outside a component cannot, so this is the same fallback the card uses when no connector is installed.
const platformName = (platform: string): string => `${platform.charAt(0).toUpperCase()}${platform.slice(1)}`;

// What the line leads with: a post's headline, else its opening line cut to a headline's length (the whole post is read
// right under it, so a first line kept whole only says it twice); an action's summary.
const HEADLINE_CHARS = 80;
const headline = (item: ApprovalSummary): string => {
    if (item.kind === `action`) {
        return item.summary;
    }
    const opening = postOpening(item);
    return opening.length <= HEADLINE_CHARS ? opening : `${opening.slice(0, HEADLINE_CHARS - 1).trimEnd()}…`;
};

const actOf = (item: ApprovalSummary): string | undefined => (item.kind === `post` ? postAct(platformName(item.platform), item.target) : undefined);
const whoOf = (item: ApprovalSummary): string | undefined => (item.actsAs === undefined ? undefined : `${t(`approvalMeta.as`)} ${item.actsAs}`);

/** What a yes to it does, and as whom: "Reply in r/webdev · as social". */
export const placeOf = (item: ApprovalSummary): string | undefined => {
    const joined = [actOf(item), whoOf(item)].filter((part) => part !== undefined).join(` · `);
    return joined === `` ? undefined : joined;
};

const iconOf = (item: ApprovalSummary): string => (item.kind === `post` ? `send` : `bolt`);

const itemAsk = (item: ApprovalSummary): Ask => ({
    id: item.id,
    facet: `actions`,
    kind: actOf(item) ?? t(`asks.action`),
    title: headline(item),
    context: whoOf(item),
    // What the board's search reads, and an older host's card: the post as it will go out, or the action's specifics.
    body: item.kind === `post` ? item.content : item.details,
    bodyFormat: item.kind === `post` ? `text` : `markdown`,
    icon: iconOf(item),
    since: item.createdAt,
});

// Tried and stopped: why, in the sentence its card says it in.
const failedAsk = (item: ApprovalSummary, fix: ApprovalFix | undefined): Ask => ({
    ...itemAsk(item),
    broken: fix?.stance !== `landed`,
    body: toldOf(item).words,
    since: item.finishedAt ?? item.startedAt ?? item.createdAt,
});

// Stopped on something only a person can clear, said first. One ask for everything it stopped, since clearing it once
// frees all of them, and going on is a yes to each again.
const blockedAsk = ([first, ...rest]: readonly [ApprovalSummary, ...ApprovalSummary[]]): Ask => ({
    ...itemAsk(first),
    kind: t(`approvalsView.needsYou`),
    title: rest.length === 0 ? headline(first) : t(`asks.blockedMany`, { item: headline(first), count: rest.length }),
    body: first.error ?? t(`approvalsView.blockedNoReason`),
    bodyFormat: `text`,
    context: placeOf(first),
    icon: `user`,
    since: first.startedAt ?? first.createdAt,
});

// One line per hook: when it fires, on what, and what it runs; then one per plugin module, in the words its card leads it with.
const hooksBody = (request: HookRequest): string =>
    [
        ...request.hooks
            .filter((hook) => request.plugins === undefined || hook.type !== `module`)
            .map(hookLine),
        ...(request.plugins ?? []).flatMap((plugin) => (plugin.module === undefined ? [] : [`${plugin.name}: ${moduleSentence(plugin.module)}`])),
    ].join(`\n`);

const hooksAsk = (request: HookRequest): Ask => ({
    id: hooksId(request.digest),
    facet: `sandbox`,
    kind: hookSetKind(request),
    title: hookSetAsk(request),
    context: t(`approvalsView.hooksFound`),
    body: hooksBody(request),
    icon: `shield`,
    since: request.seenAt,
});

// The chat an item came from, said last on its line, as a chat's own ask says it.
const fromChat = (ask: Ask, { list }: QueueSnapshot): Ask => {
    const title = list?.madeIn?.[ask.id]?.title;
    return title === undefined ? ask : { ...ask, context: ask.context === undefined ? title : `${ask.context} · ${title}` };
};

/** Every file here that could not be read, whichever store it is in. */
export const unreadableIn = ({ list, unreadableWakes = [] }: QueueSnapshot): readonly string[] => [...(list?.invalid ?? []), ...unreadableWakes];

/** What waits on a person, and what one said yes to just now, whose card stays for its hold. */
export const asksOf = (snapshot: QueueSnapshot, at: number, just: JustApproved): readonly Ask[] => {
    const approvals = snapshot.list?.approvals ?? [];
    const fixes = snapshot.list?.fixes;
    const unreadable = unreadableIn(snapshot);
    return [
        ...blockedGroups(approvals).map((group) => (group.length === 1 ? fromChat(blockedAsk(group), snapshot) : blockedAsk(group))),
        ...approvals.filter((item) => item.status === `failed` && !beingFixed(item, fixes)).map((item) => fromChat(failedAsk(item, fixes?.[item.id]), snapshot)),
        ...approvals.filter((item) => item.status === `proposed` || isHeld(item, approvals, at, just)).map((item) => fromChat(itemAsk(item), snapshot)),
        // Unparsed files have no card of their own; one ask names them all.
        ...(unreadable.length === 0
            ? []
            : [
                  {
                      id: UNREADABLE,
                      facet: `actions` as const,
                      kind: t(`asks.files`),
                      title: t(`asks.unreadableTitle`, { count: unreadable.length }, unreadable.length),
                      body: unreadable.join(`\n`),
                      icon: `exclamation-triangle`,
                      broken: true,
                  },
              ]),
        ...waitingHooksOf(snapshot.hooks).map(hooksAsk),
        // Nothing to approve, but a person is owed the news: with the record unread, no workspace hook runs at all.
        ...(snapshot.hooks?.ledgerUnreadable === true
            ? [
                  {
                      id: LEDGER,
                      facet: `sandbox` as const,
                      kind: t(`approvalsView.hooks`),
                      title: t(`asks.ledgerTitle`),
                      icon: `shield`,
                      broken: true,
                  },
              ]
            : []),
    ];
};

const line = (item: ApprovalSummary): AnsweredAsk => ({ id: item.id, title: headline(item), context: placeOf(item), icon: iconOf(item) });

/** What a person said yes to and is still to happen. */
export const aheadRows = ({ list }: QueueSnapshot, at: number, just: JustApproved): readonly AnsweredAsk[] => {
    const approvals = list?.approvals ?? [];
    return aheadOf(approvals, at, just, list?.fixes).map((item) => {
        const fix = list?.fixes?.[item.id];
        if (item.status === `failed`) {
            return { ...line(item), says: fix === undefined ? undefined : fixStanceWords(fix).label };
        }
        switch (movementOf(item, approvals, at)) {
            case `running`:
                return { ...line(item), says: t(`approvalsView.running`) };
            case `behind`:
                return { ...line(item), says: waitsBehind(item, approvals)?.status === `blocked` ? t(`approvalsView.heldBehindBlocked`) : t(`approvalsView.heldBehindRunning`) };
            default:
                return { ...line(item), at: item.scheduledAt };
        }
    });
};

/** What was done on a person's yes, the newest first; then the hook sets they keep off, a no that can still become a yes. */
export const settledRows = ({ list, hooks }: QueueSnapshot): readonly AnsweredAsk[] => [
    ...(list?.approvals ?? [])
        .filter((item) => item.status === `done`)
        .toSorted((left, right) => (right.finishedAt ?? 0) - (left.finishedAt ?? 0))
        .map((item) => ({ ...line(item), at: item.finishedAt })),
    ...(hooks?.requests ?? [])
        .filter((request) => request.dismissed === true)
        .map((request) => ({ id: hooksId(request.digest), title: hookSetName(request), context: t(`approvalsView.hooksFound`), icon: `shield`, says: t(`approvalsView.hooksKeptOff`) })),
];
