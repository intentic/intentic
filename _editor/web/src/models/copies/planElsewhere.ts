import type { SandboxSummary } from "@intentic/api-contract";
import { providerSpec } from "@intentic/sandbox-contract/models/provider-specs";
import { HUB_ACCOUNT_PROVIDERS } from "@intentic/sandbox-contract/schemas/connection-hub";
import type { CopyItem } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { t } from "@intentic/ui/i18n";
import { computed, type Ref, watch } from "vue";
import { rpcQuery } from "../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { sleepOfSandbox } from "../../client/sandbox/wake/sandboxAnswer";
import { useOperation } from "../../workbench/operations/operations";
import { refreshConnections } from "../conversations/accounts/useChat-accounts";
import { currentJob, jobGoing } from "./copyJob";
import { daemonCopyCalls, readPlan } from "./readPlan";

// AN AI PLAN THE PERSON ALREADY HAS IN ANOTHER OF THEIR SANDBOXES, brought to this one with one press. Only a plan held by a
// key goes (the daemon's copies/kinds/ai-account-kind.ts): a Claude, ChatGPT or Google sign-in renews itself in one place, and
// a second one would end the first, so for those the press beside this one, a sign-in here, is the way. A sandbox that
// sleeps is not woken to be asked.

/** What of a read plan the press takes: the accounts that work here as they arrive. Pure. */
export const plansThatGo = (items: readonly CopyItem[]): readonly CopyItem[] =>
    items.filter((item) => item.kind === `ai-account` && item.state === `new` && !item.signInAgain);

/** The providers of `HUB_ACCOUNT_PROVIDERS` with an account at `at` that still works, by the names a person knows them by. */
const plansAt = async (at: string): Promise<readonly string[]> => {
    const held = await Promise.all(
        HUB_ACCOUNT_PROVIDERS.map(async (provider) => {
            const { accounts } = await sandboxRpc.accounts.accounts({ provider }, { context: { at, background: true } });
            return accounts.some((account) => account.needsReauth !== true) ? [providerSpec(provider)?.accountLabel ?? provider] : [];
        }),
    );
    return held.flat();
};

export const usePlanElsewhere = (source: Ref<SandboxSummary | undefined>) => {
    const awake = computed(() => (source.value !== undefined && sleepOfSandbox(source.value) === undefined ? source.value : undefined));
    const { query } = useSandboxQuery(
        computed(() => ({
            queryKey: [`plansElsewhere`, awake.value?.id],
            queryFn: () => plansAt(awake.value?.id ?? ``),
            enabled: awake.value !== undefined,
            retry: false,
        })).value,
        () => awake.value?.id,
    );
    const plans = computed(() => (awake.value === undefined ? undefined : query.data.value?.join(`, `)));

    const { query: copies } = useSandboxQuery({ ...rpcQuery(`copies.state`), enabled: computed(() => awake.value !== undefined) });
    const job = computed(() => currentJob(copies.data.value?.jobs ?? []));
    const going = computed(() => job.value !== undefined && jobGoing(job.value));
    // What it brought is an account like any other from then on.
    watch(
        () => job.value !== undefined && !going.value,
        (ended) => ended && void refreshConnections(true),
        { immediate: true },
    );

    const bringing = useOperation(`chat/plan-elsewhere`);
    const bring = (): void => {
        const from = awake.value;
        const plan = plans.value ?? ``;
        if (from === undefined) {
            return;
        }
        bringing.start({
            what: t(`chat.firstPlans.from`, { plan, name: from.name }),
            failed: t(`chat.firstPlans.fromFailed`, { plan }),
            quiet: true,
            task: async ({ signal }) => {
                const read = await readPlan(daemonCopyCalls, { id: from.id, name: from.name, asleep: false }, signal, () => {});
                const items = plansThatGo(read.items);
                if (items.length === 0) {
                    throw new Error(t(`sandbox.copy.couldntStart`));
                }
                await sandboxRpc.copies.start({ token: read.token, items: items.map((item) => item.id), credentials: true });
                await copies.refetch();
            },
        });
    };
    return {
        /** The names of the plans there; none where there is none that can go. */
        plans: computed(() => (plans.value === `` ? undefined : plans.value)),
        from: awake,
        bring,
        busy: computed(() => bringing.busy.value || going.value),
        failure: bringing.failure,
    };
};
