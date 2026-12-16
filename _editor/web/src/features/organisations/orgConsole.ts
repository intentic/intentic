import type { OrgDetail, OrgList } from "@intentic/api-contract";
import { useQuery } from "@tanstack/vue-query";
import { computed, type MaybeRefOrGetter, toValue } from "vue";
import { ACCOUNT_ORGS, ORG_DETAIL, ORG_LIST } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";
import { apiClient } from "../../lib/useApi";
import { runOperation } from "../../workbench/operations/operations";

// SETTINGS ▸ ORGANISATION'S STATE, OUTSIDE ITS PANELS (2026-12-16). The list and each organisation's detail are reads of
// the platform's, and every change an admin makes is a ledger run of the account's (`account/org/<id>/…`), whose task
// writes its answer into the detail it changed and asks the list again. The console's panel is keyed by the organisation
// it shows, and a press there used to hand its answer up by an event once the platform replied: picking another
// organisation, or leaving Settings, dropped it, so the list's counts went stale and a refusal went unsaid. The run now
// outlives the panel, and a refusal no panel shows reaches the reader as the ledger's receipt.

const detailKey = (orgId: string): readonly unknown[] => [...ORG_DETAIL.every, orgId];

/** The organisations the account is in, and whether it may start one. */
export const useOrgList = (enabled: MaybeRefOrGetter<boolean>) =>
    useQuery(
        {
            queryKey: ORG_LIST.every,
            queryFn: (): Promise<OrgList> => apiClient.org.list(),
            enabled: computed(() => toValue(enabled)),
        },
        queryClient,
    );

/** One organisation in detail; `null` once the reader left it (a departing admin's answer). */
export const useOrgDetail = (orgId: MaybeRefOrGetter<string | undefined>) =>
    useQuery(
        {
            queryKey: computed(() => detailKey(toValue(orgId) ?? ``)),
            queryFn: (): Promise<OrgDetail | null> => apiClient.org.get({ orgId: toValue(orgId) ?? `` }),
            enabled: computed(() => toValue(orgId) !== undefined),
        },
        queryClient,
    );

/** Where one organisation's changes are filed: one at a time, and read by any panel showing it. */
export const orgScope = (orgId: string): string => `account/org/${orgId}`;

// The answer is the organisation as it now stands: kept as its detail, and the list (its counts, its names) asked again.
const settle = async (orgId: string, detail: OrgDetail | null): Promise<void> => {
    queryClient.setQueryData(detailKey(orgId), detail);
    await Promise.all([queryClient.invalidateQueries({ queryKey: ORG_LIST.every }), queryClient.invalidateQueries({ queryKey: ACCOUNT_ORGS.every })]);
};

export interface OrgChange {
    /** Present tense, for the hub row and the receipt: "Saving the policy". */
    readonly what: string;
    /** The sentence a refusal is said in. */
    readonly failed: string;
    readonly call: () => Promise<OrgDetail | null>;
}

/** Changes organisation `orgId` (`act` names which change, under its scope); answers the organisation as it now stands, or undefined when it failed or another change was under way. */
export const changeOrg = async (orgId: string, act: string, change: OrgChange): Promise<OrgDetail | null | undefined> => {
    const started = await runOperation<OrgDetail | null>(`${orgScope(orgId)}/${act}`, {
        what: change.what,
        failed: change.failed,
        // The panel on screen shows the change itself; away from it, only a refusal is news.
        quietWhen: () => true,
        task: async () => {
            const detail = await change.call();
            await settle(orgId, detail);
            return detail;
        },
    });
    return started.kind === `ran` && started.run.state === `done` ? started.run.value : undefined;
};

/** Starts an organisation; answers it, or undefined when the platform refused (said where `account/org/new` is read). */
export const createOrg = async (name: string, what: string, failed: string): Promise<OrgDetail | undefined> => {
    const started = await runOperation<OrgDetail>(`account/org/new`, {
        what,
        failed,
        quietWhen: () => true,
        task: async () => {
            const created = await apiClient.org.create({ name });
            await settle(created.id, created);
            return created;
        },
    });
    return started.kind === `ran` && started.run.state === `done` ? started.run.value : undefined;
};
