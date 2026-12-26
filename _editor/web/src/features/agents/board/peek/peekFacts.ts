import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { formatMoney, type Signal, timeAgo } from "@intentic/ui";
import { formatCount } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, type ComputedRef } from "vue";
import { branchLabel } from "../../../../app/workspaceScope";
import { useAuth } from "../../../../client/auth/useAuth";
import { computerAgents } from "../../../../client/sandbox/useDaemonRoutes";
import { contextPct } from "../../../../models/agent-status/agentStatus-meta";
import { useOriginSources } from "../../../../models/agent-status/originSources";
import { sessionMark } from "../../../../models/agent-status/ownership";
import { fullName, isSealed, sealAuthor } from "../../../../models/agent-status/sealView";
import { sessionKind, type SessionKindName } from "../../../../models/agent-status/sessionKind";
import { runLook } from "../../../../models/fleet/board/childLook";
import { boxNameOf } from "../../../../models/fleet/fleetScope";
import { providerAccounts } from "../../../../models/providers/providerAccounts";
import { apiKeyName } from "../../../../models/providers/providerCatalog";
import { useVocabulary } from "../../../../workbench/views/vocabulary";
import { presenceOthers } from "../../../../workbench/presence/usePresence";
import type { useCardReading } from "../cards/cardReading";
import { keyBadge, sessionLogin } from "../session/accountChip";
import { useParentTitle } from "../session/parentTitle";

// THE PEEK'S LIST: everything a card says about its session in a glyph, a short word or not at all, each as a name and what
// it comes to, whole. Whose it is and where it came from first, then what runs it, then its work, then how far it got. A
// fact not known is left out rather than drawn empty.

export interface PeekWord {
    readonly text: string;
    readonly tone?: Signal | undefined;
    // Said beside the one before it, quieter: an address after a name.
    readonly aside?: boolean;
}

export interface PeekRow {
    // The mark on the card that stands for it (`data-fact`), which lights it.
    readonly fact: string;
    readonly label: string;
    readonly words: readonly PeekWord[];
    readonly mono?: boolean;
}

// The kinds a row says nothing new about: the everyday agent, and those a row of their own names (its family, its parent).
const PLAIN_KINDS: ReadonlySet<SessionKindName> = new Set([`solo`, `orchestrator`, `child`]);

// Less than half of one reads as $0.00, which says nothing.
const A_CENT = 0.01;

const said = (...texts: readonly (string | undefined)[]): PeekWord[] =>
    [...new Set(texts)].flatMap((text, at) => (text === undefined || text === `` ? [] : [{ text, aside: at > 0 }]));

export const usePeekRows = (agentOf: () => FleetAgent, { parent, family, chip, unsentWords }: ReturnType<typeof useCardReading>): ComputedRef<readonly PeekRow[]> => {
    const t = useT();
    const { user } = useAuth();
    const words = useVocabulary();
    const sources = useOriginSources();
    const parentTitle = useParentTitle(() => parent.value, () => agentOf().sandboxId);
    const whose = computed(() => sessionMark(agentOf(), user.value?.email, presenceOthers.value));

    const came = (agent: FleetAgent): PeekRow[] => {
        const kind = sessionKind(agent, sources.value);
        const mark = whose.value;
        const { workflow, origin } = agent;
        return [
            ...(mark === undefined
                ? []
                : [
                      mark.kind === `person`
                          ? { fact: `owner`, label: t(`agents.ownerMark.owner`), words: said(mark.look.name, mark.look.email) }
                          : { fact: `owner`, label: t(`agents.ownerMark.controlToken`), words: said(mark.label) },
                  ]),
            { fact: `sandbox`, label: t(`agents.words.sandbox`), words: said(agent.sandboxId === undefined ? undefined : (boxNameOf.value.get(agent.sandboxId) ?? t(`agents.agentCard.anotherSandbox`))) },
            { fact: `kind`, label: t(`agents.peek.kind`), words: said(PLAIN_KINDS.has(kind.name) ? undefined : kind.label) },
            { fact: `origin`, label: t(`common.originMark.author`), words: said(origin?.author) },
            { fact: `origin`, label: t(`common.originMark.channel`), words: said(origin?.channelId) },
            { fact: `starter`, label: t(`agents.childRows.viaTitle`), words: said(parentTitle.value) },
            {
                fact: `workflow`,
                label: t(`agents.peek.chain`),
                words: workflow === undefined ? [] : said(workflow.name, `${workflow.index}/${workflow.total}`, workflow.step),
            },
        ];
    };

    const runs = (agent: FleetAgent): PeekRow[] => {
        const run = runLook(agent.provider, agent.model, agent.effort, agent.thinking);
        const login = sessionLogin(providerAccounts.value[agent.provider] ?? [], agent.account, whose.value);
        const badge = login.badge ?? keyBadge(apiKeyName(agent.provider));
        return [
            { fact: `model`, label: t(`shared.model`), words: said(run?.model ?? providerLabel(agent.provider), run?.effort?.label) },
            {
                fact: `account`,
                // An API key is what pays where an account would, and is named as one (keyBadge).
                label: badge?.hint.title ?? t(`shared.account`),
                words: login.own === undefined ? said(...(badge?.hint.rows ?? []).map((row) => String(row.value))) : said(login.own),
            },
            { fact: `machine`, label: t(`agents.agentCard.machine`), words: said(agent.runner) },
        ];
    };

    const work = (agent: FleetAgent): PeekRow[] => {
        const { diff } = agent;
        const counted = diff === undefined || diff.insertions + diff.deletions === 0 ? undefined : diff;
        return [
            { fact: `branch`, label: t(`agents.sessionIdentity.branch`), words: said(agent.branch), mono: true },
            { fact: `branch`, label: t(`agents.peek.from`), words: said((agent.branches ?? []).map(branchLabel).join(`, `)), mono: true },
            {
                fact: `changes`,
                label: t(`shared.changes`),
                words:
                    counted === undefined
                        ? []
                        : [
                              { text: `+${formatCount(counted.insertions)}`, tone: `success` },
                              { text: `−${formatCount(counted.deletions)}`, tone: `danger` },
                              // Work its next turn lands by itself has no press on the card, so the peek says where it is headed.
                              ...(agent.landsWithNextTurn === true ? [{ text: words.value.landsWithNextTurn, aside: true }] : []),
                          ],
            },
            { fact: `changes`, label: t(`agents.peek.generated`), words: said(diff?.generated === undefined ? undefined : formatCount(diff.generated)) },
        ];
    };

    const tally = (): string | undefined => {
        const count = family.value;
        if (count === undefined || count.running === 0) {
            return count === undefined ? undefined : formatCount(count.total);
        }
        return t(`agents.childRows.workingCount`, { running: count.running, total: count.total });
    };
    const progress = (agent: FleetAgent): PeekRow[] => {
        const { checklist: list, costUsd: spent } = agent;
        const percent = contextPct(agent.contextTokens, agent.contextWindow);
        const seenAt = chip.value?.seenAt;
        const waiting = agent.unsent ? [unsentWords(), agent.draftAt === undefined ? undefined : timeAgo(agent.draftAt, { days: true })] : [];
        return [
            { fact: `progress`, label: t(`agents.agentCard.steps`), words: said(list === undefined ? undefined : `${Math.min(list.done, list.total)}/${list.total}`) },
            // An automation's card counts its earlier runs in the disc, any other the agents it started (childCount.ts).
            { fact: `progress`, label: family.value?.runs === true ? t(`agents.peek.runs`) : t(`agents.sessionKind.subagents`), words: said(tally()) },
            { fact: `progress`, label: t(`agents.agentCard.context`), words: said(percent === undefined ? undefined : `${percent}%`) },
            { fact: `cost`, label: t(`agents.agentCard.cost`), words: said(spent === undefined || spent < A_CENT / 2 ? undefined : formatMoney(spent)) },
            { fact: `package`, label: t(`agents.sessionKind.package`), words: said(agent.modules?.[0]) },
            { fact: `standing`, label: t(`agents.agentCard.lastOpened`), words: said(seenAt === undefined ? undefined : timeAgo(seenAt, { days: true })) },
            { fact: `draft`, label: t(`common.unsentMark.draft`), words: said(...waiting) },
            { fact: `autoApprove`, label: t(`agents.autoApprove.label`), words: said(autoApproveWords(agent)) },
        ];
    };
    // Whether everything it asks is approved unseen, and where that comes off.
    const autoApproveWords = (agent: FleetAgent): string | undefined => {
        if (!agent.autoApprove) {
            return undefined;
        }
        if (agent.autoApprove === `inherited`) {
            return t(`agents.autoApprove.inheritedTip`);
        }
        return computerAgents.value ? t(`agents.autoApprove.ownTipComputer`) : t(`agents.autoApprove.ownTip`);
    };

    // A private conversation the reader cannot open says whose it is and what it changed, and no more: what else its summary
    // happens to carry is not theirs to be told (SealedCard).
    const sealed = (agent: FleetAgent): PeekRow[] => {
        const author = sealAuthor(agent.seal);
        return [
            { fact: `owner`, label: t(`agents.ownerMark.owner`), words: said(fullName(author), author?.email) },
            ...work(agent).filter((row) => row.fact === `changes`),
        ];
    };

    return computed(() => {
        const agent = agentOf();
        const rows = isSealed(agent) ? sealed(agent) : [...came(agent), ...runs(agent), ...work(agent), ...progress(agent)];
        return rows.filter((row) => row.words.length > 0);
    });
};
