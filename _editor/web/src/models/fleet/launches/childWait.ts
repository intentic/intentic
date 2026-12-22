import type { SubagentWait, SubagentWaitAccount } from "@intentic/sandbox-contract/schemas/subagent-wait";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { formatBinaryBytes, formatElapsed } from "@intentic/ui/format";
import type { Tip, TipRow } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";

// WHY A SPAWNED CHILD HAS NOT STARTED, IN ONE SHORT LINE: always what it starts on ("Starts when an account has room"),
// since that is both the reason and what happens next. The figures behind it are drawn (ChildWait) or are a tip's rows
// here, never put in words: the sandbox's own paragraph is for the parent agent, and is not shown to a person.

export const waitLine = (wait: SubagentWait): string => {
    switch (wait.on) {
        case `allowance`:
            return wait.at === undefined ? t(`agents.childWait.account`) : t(`agents.childWait.allowance`);
        case `siblings`:
            return t(`agents.childWait.siblings`, {}, Math.max(1, wait.ids.length));
        case `seat`:
            return t(`agents.childWait.seat`);
        case `memory`:
            return t(`agents.childWait.memory`);
        case `disk`:
            return t(`agents.childWait.disk`);
        case `owner`:
            return wait.sandbox === undefined ? t(`agents.childWait.owner`) : t(`agents.childWait.ownerThere`, { sandbox: wait.sandbox });
        case `turn`:
            return t(`agents.childWait.turn`);
        case `restart`:
            return t(`agents.childWait.restart`);
    }
};

/** An account by its name; a provider whose accounts are spent as one pool is named by the provider. */
export const waitAccountName = (account: SubagentWaitAccount, provider: AgentProvider): string =>
    account.name === provider ? providerLabel(provider) : account.name;

/** How long until an instant ahead, in its two largest units; undefined once it has passed. */
export const waitLeft = (at: number | undefined, now: number): string | undefined =>
    at === undefined || at <= now ? undefined : formatElapsed((at - now) / 1000);

const placeRow = (place: { readonly at: number; readonly of: number } | undefined): TipRow[] =>
    place === undefined ? [] : [{ label: t(`agents.childWait.inLine`), value: `${place.at}/${place.of}` }];

const accountFigure = (account: SubagentWaitAccount): string => {
    if (account.most !== undefined) {
        return t(`agents.childWait.agents`, { count: `${account.running}/${account.most}` });
    }
    return account.leftPercent === undefined
        ? t(`agents.childWait.agents`, { count: account.running })
        : t(`chat.usageStatus.percentLeft`, { percent: `${account.leftPercent}%` });
};

const waitRows = (wait: SubagentWait, provider: AgentProvider, now: number): TipRow[] => {
    switch (wait.on) {
        case `allowance`: {
            const back = waitLeft(wait.at, now);
            return [
                ...wait.accounts.map((account) => ({ label: waitAccountName(account, provider), value: accountFigure(account) })),
                ...(back === undefined ? [] : [{ label: t(`agents.childWait.reopens`), value: back }]),
            ];
        }
        case `seat`:
            return wait.running === undefined || wait.most === undefined ? [] : [{ label: t(`agents.childWait.running`), value: `${wait.running}/${wait.most}` }];
        case `memory`:
            return [
                ...(wait.freeBytes === undefined ? [] : [{ label: t(`agents.childWait.free`), value: formatBinaryBytes(wait.freeBytes) }]),
                { label: t(`agents.childWait.needed`), value: formatBinaryBytes(wait.needBytes) },
                ...placeRow(wait.place),
            ];
        case `disk`:
            return placeRow(wait.place);
        default:
            return [];
    }
};

/** The waiting row's hover: the line, and its figures a row apiece. */
export const waitTip = (wait: SubagentWait, provider: AgentProvider, now: number): Tip => ({ title: waitLine(wait), rows: waitRows(wait, provider, now) });
