import type { Ask, ViewAskAction } from "@intentic/extension-api";
import { type ApprovalFix, type ApprovalSummary, type ApprovalUpsert, beingFixed, blockedGroups, fixable, type HookRequest } from "@intentic/sandbox-contract/schemas/approvals";
import type { QueueSnapshot } from "./owed";
import { nextStepOf, toldOf } from "../failure/failure";
import { hookLine, hookSetAsk, hookSetKind, hookSetNote, moduleSentence } from "../hookSet.js";
import { passkeyCosignOf } from "../passkeyApprove";
import { destinationOf, postOpening, refusedLength } from "../postText";
import { waitingHooksOf } from "../useHookRequests";
import { t } from "../i18n.js";

// What this queue asks of a person, item by item, for the host to draw on its Agents board (api.asks, 2.82.0): a proposal owing a yes, a
// failure nobody is on the cause of, a run stopped on something only they can clear, a hook set owing a yes or a no, and a record that could not be read. Exactly what the tile's
// badge counted (owed.ts), so the number on the Agents tile and the cards agree. Only the decision travels there; editing,
// scheduling, rejecting and the history stay on this extension's board, which each ask opens. Held wakes are not here:
// the host lists those itself, as it does every automation waiting on a person.
// 2026-09-30 to 2026-10-12 the same asks went to the host's Needs you inbox (ViewRegistration.asks); the inbox left,
// and the host's own surface for asks draws them instead (an Asks page until 2026-12-31, the board since), with this
// board as where each is handled in depth.
// Pure: the presses are handed in, so the rules can be tested without a host.

export interface AskPresses {
    // An approval re-posted whole with its status moved (approve, retry): the same upsert the board makes.
    readonly save: (item: ApprovalUpsert) => Promise<void>;
    // The passkey's yes (passkeyApprove.ts), for an action whose filer asked for one.
    readonly saveWithPasskey: (item: ApprovalSummary) => Promise<void>;
    // An agent on what stopped a failed one, on the model a fix runs on by default.
    readonly fix: (id: string) => Promise<void>;
    // The page the sandbox's signed-in browsers are driven on by hand, where a login or a passcode is cleared.
    readonly openBrowsers: () => void;
    readonly letHooksRun: (digest: string) => Promise<void>;
    readonly keepHooksOff: (digest: string) => Promise<void>;
}

// A platform id as a person would say it; the board reads the proper name off the connector's catalog, which a read kept
// outside a component cannot, so this is the same fallback the board uses when no connector is installed.
const platformName = (platform: string): string => `${platform.charAt(0).toUpperCase()}${platform.slice(1)}`;

// What the line leads with: a post's headline, else its opening line cut to a headline's length (the whole post is the
// ask's body right under it, so a first line kept whole only says it twice); an action's summary.
const HEADLINE_CHARS = 80;
const headline = (item: ApprovalSummary): string => {
    if (item.kind === `action`) {
        return item.summary;
    }
    const opening = postOpening(item);
    return opening.length <= HEADLINE_CHARS ? opening : `${opening.slice(0, HEADLINE_CHARS - 1).trimEnd()}…`;
};

// Where it goes and as whom, after the title.
const contextOf = (item: ApprovalSummary): string | undefined => {
    const parts = item.kind === `post` ? [platformName(item.platform), item.target === undefined ? undefined : destinationOf(item.target).label] : [];
    const joined = [...parts, item.actsAs === undefined ? undefined : `${t(`approvalMeta.as`)} ${item.actsAs}`]
        .filter((part) => part !== undefined)
        .join(` · `);
    return joined === `` ? undefined : joined;
};

// The yes, as the board's own Approve control gives it: a passkey's when the filer required one, offered beside the
// plain one when they offered it. `verb` is Approve, or Retry for an item that already broke.
const yesOf = (item: ApprovalSummary, presses: AskPresses, verb: string): readonly ViewAskAction[] => {
    const cosign = passkeyCosignOf(item);
    const passkey: ViewAskAction = {
        label: t(`approvalsView.approveWithPasskey`),
        icon: `key`,
        tone: cosign === `required` ? `primary` : `secondary`,
        run: () => presses.saveWithPasskey(item),
    };
    const plain: ViewAskAction = {
        label: verb,
        icon: item.status === `failed` ? `refresh` : `check`,
        tone: `primary`,
        run: () => presses.save({ ...item, status: `approved` }),
    };
    if (cosign === `required`) {
        return [passkey];
    }
    return cosign === `offered` ? [plain, passkey] : [plain];
};

// A post past its limit has no yes to offer here: why is said in its place, and it is shortened on the board it opens.
const proposalAsk = (item: ApprovalSummary, presses: AskPresses, tooLong: string | undefined): Ask => ({
    id: item.id,
    facet: `actions`,
    kind: item.kind === `post` ? t(`asks.post`) : t(`asks.action`),
    title: headline(item),
    context: contextOf(item),
    // What to read before saying yes: the post as it will go out, or the action's specifics under its summary. A post
    // goes out as the characters it is; an action's specifics are written as Markdown.
    body: item.kind === `post` ? item.content : item.details,
    bodyFormat: item.kind === `post` ? `text` : `markdown`,
    icon: item.kind === `post` ? `send` : `bolt`,
    since: item.createdAt,
    note: tooLong ?? t(`asks.holdNote`),
    actions: tooLong === undefined ? yesOf(item, presses, t(`approvalsView.approve`)) : undefined,
});

// Tried and stopped: why, in the sentence its card says it in, then the step that card lights. `fixes` is what the daemon says
// of the agents on failures, absent from one that can put none on them. The whole report is on the board the ask opens, and
// so is what an action was to do, which the reader has said yes to once.
const failedAsk = (item: ApprovalSummary, presses: AskPresses, tooLong: string | undefined, fixes: Readonly<Record<string, ApprovalFix>> | undefined): Ask => {
    const mended = fixes?.[item.id]?.stance === `landed`;
    const offered = fixes !== undefined && fixable(item) && !mended;
    const retry = yesOf(item, presses, t(`approvalsView.retry`));
    const fix: ViewAskAction = { label: t(`failure.fix`), icon: `sparkles`, tone: `primary`, run: () => presses.fix(item.id) };
    const lit = nextStepOf(fixes?.[item.id], offered);
    const quiet = (action: ViewAskAction): ViewAskAction => ({ ...action, tone: `secondary` });
    const steps = lit === `fix` ? [fix, ...retry.map(quiet)] : [...retry, ...(offered ? [quiet(fix)] : [])];
    const proposal = proposalAsk(item, presses, tooLong);
    return {
        ...proposal,
        body: item.kind === `action` ? undefined : proposal.body,
        broken: !mended,
        note: tooLong ?? (mended ? t(`failure.mended`) : toldOf(item).words),
        since: item.finishedAt ?? item.startedAt ?? item.createdAt,
        actions: tooLong === undefined ? steps : undefined,
    };
};

// Stopped on something only a person can clear, said first. One ask for everything it stopped, since clearing it once
// frees all of them, and going on is a yes to each again.
const blockedAsk = ([first, ...rest]: readonly [ApprovalSummary, ...ApprovalSummary[]], presses: AskPresses): Ask => ({
    id: first.id,
    facet: `actions`,
    kind: t(`approvalsView.needsYou`),
    title: rest.length === 0 ? headline(first) : t(`asks.blockedMany`, { item: headline(first), count: rest.length }),
    context: contextOf(first),
    body: first.error ?? t(`approvalsView.blockedNoReason`),
    bodyFormat: `text`,
    icon: `user`,
    since: first.startedAt ?? first.createdAt,
    actions: [
        {
            label: t(`approvalsView.continue`),
            icon: `play`,
            tone: `primary`,
            run: async () => {
                for (const item of [first, ...rest]) {
                    await presses.save({ ...item, status: `approved` });
                }
            },
        },
        { label: t(`approvalsView.openBrowsers`), icon: `globe`, tone: `secondary`, run: async () => presses.openBrowsers() },
    ],
});

// One line per hook, as the board's own body lists them: when it fires, on what, and what it runs; then one per plugin
// module, in the words the board leads it with.
const hooksBody = (request: HookRequest): string =>
    [
        ...request.hooks
            .filter((hook) => request.plugins === undefined || hook.type !== `module`)
            .map(hookLine),
        ...(request.plugins ?? []).flatMap((plugin) => (plugin.module === undefined ? [] : [`${plugin.name}: ${moduleSentence(plugin.module)}`])),
    ].join(`\n`);

const hooksAsk = (request: HookRequest, presses: AskPresses): Ask => ({
    id: `hooks:${request.digest}`,
    facet: `sandbox`,
    kind: hookSetKind(request),
    title: hookSetAsk(request),
    context: t(`approvalsView.hooksFound`),
    body: hooksBody(request),
    icon: `shield`,
    since: request.seenAt,
    note: hookSetNote(request),
    actions: [
        { label: t(`approvalsView.letThemRun`), icon: `check`, tone: `primary`, run: () => presses.letHooksRun(request.digest) },
        { label: t(`approvalsView.keepOff`), tone: `secondary`, run: () => presses.keepHooksOff(request.digest) },
    ],
});

// The board's slice an ask opens on (its `?scope=`): a post's platform, the actions, the hook sets, or all of it.
export const scopeOfAsk = (snapshot: QueueSnapshot | undefined, id: string): string | undefined => {
    if (id.startsWith(`hooks:`) || id === `hook-ledger`) {
        return `hooks`;
    }
    const item = snapshot?.list?.approvals.find((entry) => entry.id === id);
    if (item === undefined) {
        return undefined;
    }
    return item.kind === `post` ? item.platform : `actions`;
};

// The chat an item came from, said last on its line, as a chat's own ask says it.
const fromChat = (ask: Ask, snapshot: QueueSnapshot | undefined): Ask => {
    const title = snapshot?.list?.madeIn?.[ask.id]?.title;
    return title === undefined ? ask : { ...ask, context: ask.context === undefined ? title : `${ask.context} · ${title}` };
};

export const asksOf = (snapshot: QueueSnapshot | undefined, presses: AskPresses): readonly Ask[] => {
    const approvals = snapshot?.list?.approvals ?? [];
    const invalid = snapshot?.list?.invalid ?? [];
    const limits = snapshot?.list?.postLimits;
    const fixes = snapshot?.list?.fixes;
    return [
        ...blockedGroups(approvals).map((group) => (group.length === 1 ? fromChat(blockedAsk(group, presses), snapshot) : blockedAsk(group, presses))),
        ...approvals.filter((item) => item.status === `failed` && !beingFixed(item, fixes)).map((item) => fromChat(failedAsk(item, presses, refusedLength(item, limits), fixes), snapshot)),
        ...approvals.filter((item) => item.status === `proposed`).map((item) => fromChat(proposalAsk(item, presses, refusedLength(item, limits)), snapshot)),
        // Unparsed files have no row of their own on the board either; one ask names them all.
        ...(invalid.length === 0
            ? []
            : [
                  {
                      id: `invalid`,
                      facet: `actions` as const,
                      kind: t(`asks.files`),
                      title: t(`asks.unreadableTitle`, { count: invalid.length }, invalid.length),
                      body: invalid.join(`\n`),
                      icon: `exclamation-triangle`,
                      broken: true,
                  },
              ]),
        ...waitingHooksOf(snapshot?.hooks).map((request) => hooksAsk(request, presses)),
        // Nothing to approve, but a person is owed the news: with the record unread, no workspace hook runs at all.
        ...(snapshot?.hooks?.ledgerUnreadable === true
            ? [
                  {
                      id: `hook-ledger`,
                      facet: `sandbox` as const,
                      kind: t(`approvalsView.hooks`),
                      title: t(`asks.ledgerTitle`),
                      note: t(`approvalsView.hookLedgerUnreadable`),
                      icon: `shield`,
                      broken: true,
                  },
              ]
            : []),
    ];
};
