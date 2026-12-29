import { aiAccountKey } from "@intentic/sandbox-contract/schemas/members";
import { mayRunOn } from "../../providers/aiReach";
import { providerAccounts } from "../../providers/providerAccounts";
import type { FleetAgent } from "../useAgents-fleet";
import type { MenuAccount } from "./conversationSettings";

/**
 * The AI accounts a conversation's settings list: its provider's, those the reader may run on, then any of another provider it
 * already keeps off (a parent named it at the spawn), so an account on the list can always be let back on from here.
 */
export const menuAccounts = ({ provider, avoidAccounts = [] }: Pick<FleetAgent, "provider" | "avoidAccounts">): readonly MenuAccount[] => {
    const own = (providerAccounts.value[provider] ?? [])
        .filter((account) => mayRunOn(provider, account.id))
        .map((account) => ({ key: aiAccountKey(provider, account.id), label: account.label }));
    const others = Object.entries(providerAccounts.value).flatMap(([other, accounts]) =>
        other === provider ? [] : (accounts ?? []).map((account) => ({ key: aiAccountKey(other, account.id), label: account.label })),
    );
    const listed = new Set(own.map(({ key }) => key));
    return [...own, ...avoidAccounts.filter((key) => !listed.has(key)).map((key) => others.find((other) => other.key === key) ?? { key, label: key })];
};
