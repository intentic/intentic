import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { shortModelLabel } from "@intentic/sandbox-contract/models/model-label";
import { formatMoney, type Signal } from "@intentic/ui";
import { formatCompact, formatCount } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, type ComputedRef } from "vue";
import { branchLabel } from "../../../../app/workspaceScope";
import { useAuth } from "../../../../client/auth/useAuth";
import { contextPct } from "../../../../models/agent-status/agentStatus-meta";
import { useOriginSources } from "../../../../models/agent-status/originSources";
import { sessionMark } from "../../../../models/agent-status/ownership";
import { fullName, isSealed, sealAuthor } from "../../../../models/agent-status/sealView";
import { sessionKind, type SessionKindName } from "../../../../models/agent-status/sessionKind";
import { runLook } from "../../../../models/fleet/board/childLook";
import { boxNameOf } from "../../../../models/fleet/fleetScope";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { bareBranch } from "../../../../models/fleet/presses/agentMenu";
import { providerAccounts } from "../../../../models/providers/providerAccounts";
import { apiKeyName } from "../../../../models/providers/providerCatalog";
import { presenceOthers } from "../../../../workbench/presence/usePresence";
import type { useCardReading } from "../cards/cardReading";
import { keyBadge, sessionLogin } from "../session/accountChip";
import { useParentTitle } from "../session/parentTitle";

// THE PEEK'S FIGURES: first what the circle draws (the kind of session, its steps, the agents it started, how full its
// context is), then what no part of a card says (its effort, its cost), then whatever this card had no room for. A fact the
// card shows whole is left out, and so is one not known.

export interface PeekFigure {
    readonly fact: string;
    readonly label: string;
    readonly value: string;
    readonly tone?: Signal | undefined;
    readonly mono?: boolean;
}

interface PeekedCard {
    // Whether the card already says these words whole (shownWords.ts).
    readonly says: (words: string) => boolean;
    // Whether it is a row of the tray of the card that started it.
    readonly riding: () => boolean;
}

type Figure = Omit<PeekFigure, `value`> & { readonly value: string | undefined };

// The kinds a figure says nothing new about: the everyday agent, and those told by a figure of their own (its subagents, its
// parent).
const PLAIN_KINDS: ReadonlySet<SessionKindName> = new Set([`solo`, `orchestrator`, `child`]);

// Less than half of one reads as $0.00, which says nothing.
const A_CENT = 0.01;

export const usePeekFigures = (
    agentOf: () => FleetAgent,
    { parent, family }: ReturnType<typeof useCardReading>,
    { says, riding }: PeekedCard,
): ComputedRef<readonly PeekFigure[]> => {
    const t = useT();
    const { user } = useAuth();
    const sources = useOriginSources();
    const parentTitle = useParentTitle(() => parent.value, () => agentOf().sandboxId);
    const whose = computed(() => sessionMark(agentOf(), user.value?.email, presenceOthers.value));

    // `short` is how the card spells it, where that is not how it is said here.
    const unless = (value: string | undefined, short = value): string | undefined => (short === undefined || short === `` || says(short) ? undefined : value);

    const circle = (agent: FleetAgent): Figure[] => {
        const kind = sessionKind(agent, sources.value);
        const { checklist: list } = agent;
        const percent = contextPct(agent.contextTokens, agent.contextWindow);
        const count = family.value;
        // An automation's card counts its earlier runs in the disc, any other the agents it started (childCount.ts).
        const started = count?.runs === true ? t(`agents.peek.runs`) : t(`agents.sessionKind.subagents`);
        const tally = count === undefined || count.running === 0 ? count?.total : t(`agents.childRows.workingCount`, { running: count.running, total: count.total });
        return [
            { fact: `kind`, label: t(`agents.peek.kind`), value: PLAIN_KINDS.has(kind.name) ? undefined : unless(kind.label) },
            { fact: `progress`, label: t(`agents.agentCard.steps`), value: list === undefined ? undefined : `${Math.min(list.done, list.total)}/${list.total}` },
            { fact: `progress`, label: started, value: typeof tally === `number` ? formatCount(tally) : tally },
            { fact: `progress`, label: t(`agents.agentCard.context`), value: percent === undefined ? undefined : `${percent}%` },
        ];
    };

    const runs = (agent: FleetAgent): Figure[] => {
        const run = runLook(agent.provider, agent.model, agent.effort, agent.thinking);
        const model = shortModelLabel(run?.model ?? providerLabel(agent.provider));
        const effort = run?.effort?.label;
        const { own, badge = keyBadge(apiKeyName(agent.provider)) } = sessionLogin(providerAccounts.value[agent.provider] ?? [], agent.account, whose.value);
        const spent = agent.costUsd;
        return [
            // The tier goes with the model where that has to be named as well.
            ...(says(model)
                ? [{ fact: `effort`, label: t(`shared.effort`), value: effort === undefined ? undefined : unless(effort) }]
                : [{ fact: `model`, label: t(`shared.model`), value: effort === undefined ? model : `${model} · ${effort}` }]),
            { fact: `cost`, label: t(`agents.agentCard.cost`), value: spent === undefined || spent < A_CENT / 2 ? undefined : formatMoney(spent) },
            { fact: `package`, label: t(`agents.sessionKind.package`), value: agent.modules?.[0] },
            // An API key is what pays where an account would, and is named as one (keyBadge).
            {
                fact: `account`,
                label: own === undefined ? (badge?.hint.title ?? t(`shared.account`)) : t(`shared.account`),
                value: own === undefined ? unless(String(badge?.hint.rows?.[0]?.value ?? badge?.label ?? ``), badge?.label) : unless(own),
            },
            { fact: `machine`, label: t(`agents.agentCard.machine`), value: unless(agent.runner) },
        ];
    };

    const came = (agent: FleetAgent): Figure[] => {
        const mark = whose.value;
        const { workflow, origin, sandboxId } = agent;
        return [
            {
                fact: `owner`,
                label: mark?.kind === `person` ? t(`agents.ownerMark.owner`) : t(`agents.ownerMark.controlToken`),
                value: mark?.kind === `person` ? unless(mark.look.name, mark.look.short) : unless(mark?.label),
            },
            {
                fact: `sandbox`,
                label: t(`agents.words.sandbox`),
                value: sandboxId === undefined ? undefined : unless(boxNameOf.value.get(sandboxId) ?? t(`agents.agentCard.anotherSandbox`)),
            },
            { fact: `origin`, label: t(`common.originMark.author`), value: unless(origin?.author) },
            { fact: `starter`, label: t(`agents.childRows.viaTitle`), value: riding() ? undefined : unless(parentTitle.value) },
            { fact: `workflow`, label: t(`agents.peek.chain`), value: workflow === undefined || says(workflow.name) ? undefined : `${workflow.name} ${workflow.index}/${workflow.total}` },
        ];
    };

    const work = (agent: FleetAgent): Figure[] => {
        const { diff } = agent;
        const from = (agent.branches ?? []).map(branchLabel).join(`, `);
        return [
            { fact: `branch`, label: t(`agents.sessionIdentity.branch`), value: agent.branch === undefined || riding() ? undefined : unless(bareBranch(agent.branch)), mono: true },
            { fact: `branch`, label: t(`agents.peek.from`), value: unless(from), mono: true },
            {
                fact: `changes`,
                label: t(`shared.changes`),
                value: diff === undefined || diff.insertions + diff.deletions === 0 ? undefined : unless(`+${formatCount(diff.insertions)} −${formatCount(diff.deletions)}`, `+${formatCompact(diff.insertions)}`),
            },
            // Files a tool wrote, whose lines are not counted, so a card with no others has no number at all.
            { fact: `changes`, label: t(`agents.peek.generated`), value: diff?.generated === undefined || diff.insertions + diff.deletions > 0 ? undefined : formatCount(diff.generated) },
        ];
    };

    // A private conversation the reader cannot open says whose it is and what it changed, and no more: what else its summary
    // happens to carry is not theirs to be told (SealedCard).
    const sealed = (agent: FleetAgent): Figure[] => {
        const author = sealAuthor(agent.seal);
        return [
            { fact: `owner`, label: t(`agents.ownerMark.owner`), value: unless(fullName(author)) },
            { fact: `owner`, label: t(`agents.words.email`), value: author?.email === fullName(author) ? undefined : author?.email },
            ...work(agent).filter((figure) => figure.fact === `changes`),
        ];
    };

    return computed(() => {
        const agent = agentOf();
        const all = isSealed(agent) ? sealed(agent) : [...circle(agent), ...runs(agent), ...came(agent), ...work(agent)];
        return all.flatMap(({ value, ...figure }) => (value === undefined || value === `` ? [] : [{ ...figure, value }]));
    });
};
