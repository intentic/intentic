import { useQueryClient } from "@tanstack/vue-query";
import { type Loaded, mapLoaded } from "@intentic/extension-api";
import type { CapabilityContribution } from "@intentic/extension-manifest";
import { traitsOf } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { computed, type ComputedRef, type Ref } from "vue";
import { rpcKey } from "../../lib/queryKeys";
import { connectionTell, neverPaired, rebuildStep, signsInByHand } from "../../models/capabilities/connections";
import { capabilitiesKey, useCapabilities } from "../../models/capabilities/useCapabilities";
import { useCapabilityIcons } from "../../models/capabilities/useCapabilityIcons";
import { useExtensions } from "../../models/extensions/useExtensions";

// Logged-in browser accounts dressed for display: a capability's id is the account (`reddit-work`), its `platform` is
// the site (`reddit`), and only the site has a logo. Brand comes from the same contributed cards /capabilities uses, so
// an account wears one mark everywhere; everything falls back safely to a glyph or initials.

// What every browser capability falls back to on /capabilities when its card names no glyph of its own.
const BROWSER_GLYPH = `globe`;
// The card for a site with none of its own: the address such an account opens names the site, not the card.
const ANY_SITE = `website`;

/** What an account that cannot act is waiting for: its sign-in, the browser in the image, its pairing, or its return. */
export type AccountStep = `sign-in` | `rebuild` | `pair` | `away`;

export interface BrowserAccount {
    /** The capability id, the account; unique, and what an identity card names. */
    readonly id: string;
    /** The site slug (`reddit`). Shared by every account of that site. */
    readonly platform: string;
    /** The site as a person would name it (`Reddit`), falling back to its address, then the slug. */
    readonly site: string;
    readonly logo: string | undefined;
    readonly icon: string;
    /** What its own name leaves out: the site, whose account it is, or both. Nothing where the name says it all. */
    readonly detail?: string | undefined;
    /** What stands between it and acting, whenever it is not signed in. */
    readonly step?: AccountStep | undefined;
}

const hostOf = (url: unknown): string | undefined => {
    try {
        return new URL(String(url)).hostname.replace(/^www\./, ``);
    } catch {
        return undefined;
    }
};

const compact = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, ``);
// `reddit-work` says Reddit and `linkedin-ada` says linkedin.com, so neither needs its site said again beside it.
const saysSite = (id: string, platform: string, site: string): boolean =>
    [...(platform === ANY_SITE ? [] : [platform]), site, ...site.split(`.`).slice(0, -1).filter((label) => label.length > 3)].some((name) =>
        compact(id).startsWith(compact(name)),
    );

const stepOf = (capability: CapabilitySummary): AccountStep => {
    if (signsInByHand(capability.kind)) {
        return rebuildStep(capability.kind, capability) ? `rebuild` : `sign-in`;
    }
    return neverPaired(capability.kind, capability) ? `pair` : `away`;
};

export const browserAccountOf = (capability: CapabilitySummary, card: CapabilityContribution["catalog"] | undefined): BrowserAccount => {
    const { id, config } = capability;
    const platform = typeof config[`platform`] === `string` ? config[`platform`] : id;
    const address = platform === ANY_SITE ? (hostOf(config[`homeUrl`]) ?? hostOf(config[`loginUrl`])) : undefined;
    const site = address ?? card?.name ?? platform;
    const facts = [id === platform || saysSite(id, platform, site) ? undefined : site, connectionTell(capability)].filter((fact) => fact !== undefined);
    return {
        id,
        platform,
        site,
        logo: card?.logo,
        icon: card?.icon ?? BROWSER_GLYPH,
        detail: facts.length === 0 ? undefined : facts.join(` · `),
        step: stepOf(capability),
    };
};

export function useBrowserAccounts() {
    const queryClient = useQueryClient();
    const { capabilities, loaded } = useCapabilities();
    const { contributionOf } = useExtensions();

    // The owner's own browser (a `webext` card) is listed beside the site accounts: a role reaches it only by naming
    // it, the way it names an account (policy/role-capability.ts), so the picker has to offer it. Both are signed-in
    // accounts an extension's card supplies; an identity, from the built-in catalog, is not listed here.
    const accounts = computed<BrowserAccount[]>(() =>
        capabilities.value
            .filter((capability) => traitsOf(capability.kind)?.signedInAccount === true && traitsOf(capability.kind)?.tile === `card`)
            .map((capability) => {
                const platform = typeof capability.config[`platform`] === `string` ? capability.config[`platform`] : capability.id;
                return browserAccountOf(capability, contributionOf(capability.kind === `webext` ? `webext` : `browser`, platform)?.catalog);
            }),
    );

    return {
        accounts,
        // For surfaces that only hold an id and need the account object back.
        accountOf: (id: string): BrowserAccount | undefined => accounts.value.find((account) => account.id === id),
        // Whether the list has been read: until it has, an id it does not hold is unknown rather than gone.
        loaded: computed<Loaded<readonly BrowserAccount[]>>(() => mapLoaded(loaded.value, () => accounts.value)),
        // The icon a site serves, by account, for one with no brand of its own; asked for only while `shown`.
        iconsWhile: (shown: Readonly<Ref<boolean>>): ComputedRef<ReadonlyMap<string, string>> => useCapabilityIcons(capabilities, shown),
        // After a sign-in: the accounts themselves, and which of them a role can act through.
        refresh: async (): Promise<void> => {
            await Promise.all([capabilitiesKey, rpcKey(`roles.list`)].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
        },
    };
}
