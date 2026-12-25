import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { isFamily, type PickEntry } from "../../../../components/pick/multiPick";
import type { Connection } from "../../access/useConnections";
import type { FacetMark } from "./FacetMarks.vue";

// The marks a role's facets are drawn with, one per thing a reader tells apart: a service however many accounts of it
// are connected, a model provider however many plans. Lit while the role reaches any of it, in the order they are
// listed everywhere else. Pure, so what stands lit is tested here rather than in a template.

/** One mark per connected service; `held` undefined is every connection. */
export const connectionMarks = (connections: readonly Connection[], held: readonly string[] | undefined): FacetMark[] => {
    const services = new Map<string, Connection[]>();
    for (const connection of connections) {
        const key = connection.family ?? connection.id;
        services.set(key, [...(services.get(key) ?? []), connection]);
    }
    return [...services].map(([name, accounts]) => ({
        key: name,
        name,
        on: held === undefined || accounts.some((account) => held.includes(account.id)),
        brand: { logo: accounts[0]?.logo, icon: accounts[0]?.icon },
    }));
};

/** One mark per provider with an account here; `held` undefined is every account. */
export const providerMarks = (
    entries: readonly PickEntry[],
    providerOf: ReadonlyMap<string, AgentProvider>,
    labelOf: (provider: AgentProvider) => string,
    held: readonly string[] | undefined,
): FacetMark[] => {
    const lit = new Map<AgentProvider, boolean>();
    for (const value of entries.flatMap((entry) => (isFamily(entry) ? entry.options.map((option) => option.value) : [entry.value]))) {
        const provider = providerOf.get(value);
        if (provider !== undefined) {
            lit.set(provider, lit.get(provider) === true || held === undefined || held.includes(value));
        }
    }
    return [...lit].map(([provider, on]) => ({ key: provider, name: labelOf(provider), on, provider }));
};

/** The names picked, as one line: each by the label the picker lists it under, an id it no longer has as itself. */
export const namesPicked = (entries: readonly PickEntry[], picked: readonly string[]): string => {
    const labels = new Map(entries.flatMap((entry) => (isFamily(entry) ? entry.options : [entry])).map((option) => [option.value, option.label]));
    return picked.map((value) => labels.get(value) ?? value).join(`, `);
};
