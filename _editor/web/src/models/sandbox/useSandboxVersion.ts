import { sandboxSlugOf } from "@intentic/sandbox-run/slug";
import { computed, type Ref } from "vue";
import { rpcPrefix } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";
import { rpcQuery } from "../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { useEnvironment } from "./environment/useEnvironment";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { t } from "@intentic/ui/i18n";
import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { pairHealthKey } from "@intentic/sandbox-contract/models/agent-catalog";

// Sandbox daemon's self-report (`system.info`): running `version`, and once checked, `latest` and `updateAvailable`. One shared
// query feeds both the hub card and the chip's attention list. The update itself runs on the host (HostRecreate), never
// the sandbox; no per-version dismiss, since the fact just badges the chip and clears itself.

// `poll` is the update card's own re-read while a download it draws is under way (updateDownload.ts); every other reader
// leaves it out, so only an open card ever polls.
export function useSandboxVersion(poll?: Ref<number | false>) {
    const { state: envState, localImage } = useEnvironment();

    const read = rpcQuery(`system.info`);
    // allow(product-polling): a download's progress is a marker the host's `ic` writes, which the daemon reads only when asked; only the open update card passes `poll`
    const { query } = useSandboxQuery(poll === undefined ? read : { ...read, refetchInterval: poll });
    const info = computed(() => query.data.value);
    const installed = computed(() => info.value?.version);
    const latest = computed(() => info.value?.latest);
    const updateAvailable = computed(() => info.value?.updateAvailable === true);
    // What the update contains; the daemon caps the list (see MAX_UPDATE_NOTES) and reports the overflow. Empty is
    // ordinary for a release with nothing user-visible.
    const updateNotes = computed<readonly string[]>(() => info.value?.updateNotes ?? []);
    const moreUpdateNotes = computed(() => info.value?.moreUpdateNotes ?? 0);
    // What the update takes away, uncapped: their presence turns the card from an offer into a warning.
    const breakingNotes = computed<readonly string[]>(() => info.value?.breakingNotes ?? []);

    // Whether the update is already downloaded, which decides what taking it costs (a restart, not a download). A
    // staged update with no version still counts ready; one a newer release has overtaken doesn't (`stagedBehind` names
    // it).
    const staged = computed(() => info.value?.staged);
    const updateStaged = computed(() => {
        const ready = staged.value;
        return ready !== undefined && (ready.version === undefined || latest.value === undefined || ready.version === latest.value);
    });
    const stagedBehind = computed(() => (staged.value !== undefined && !updateStaged.value ? staged.value.version : undefined));
    // What the staged build's first boot converts in this sandbox's stored files, pre-flighted when it was downloaded;
    // only for the build actually on offer, since an overtaken one's plan describes an update nobody is being offered.
    const stagedPlan = computed(() => (updateStaged.value ? staged.value?.plan : undefined));
    // A download of the next update running on the machine right now, with its step and how far it got; the daemon
    // passes it on only while the machine keeps saying so.
    const preparing = computed(() => info.value?.preparing);

    // Whether a runtime can serve a turn right now. `unknown` or absent means unverified and is never shown as a
    // problem; only an explicit `unavailable` is, with the daemon's own sentence.
    const runtimeIssue = (runtime: string): string | undefined => {
        const health = info.value?.runtimes?.[runtime];
        return health?.state === `unavailable` ? (health.detail ?? t(`sandbox.useSandboxVersion.runtimeCantServeTurn`)) : undefined;
    };
    // The same for one provider on one runtime, where the daemon answers per pair (a loop hosting other providers'
    // routes: Codex ready on ChatGPT says nothing of Grok on Codex). A daemon older than the pair keys answers per
    // runtime alone, which is then the best word there is.
    const pairIssue = (runtime: AgentCapabilities[`runtime`], provider: AgentProvider): string | undefined => {
        const key = pairHealthKey(runtime, provider);
        // compat(daemon<1.335.0): per-pair runtime health keys (pairHealthKey)
        return info.value?.runtimes?.[key] === undefined ? runtimeIssue(runtime) : runtimeIssue(key);
    };

    // Container name a recreate would target, from /environment; HostRecreate turns it into a button or command. A name
    // that is not a sandbox container's gives no slug, rather than the whole name aimed at as if it were one.
    const slug = computed(() => sandboxSlugOf(envState.value?.container));
    // Docker Compose runs this container (SANDBOX_MANAGER): it updates from the folder holding its compose file, never
    // through `ic`, which would recreate the container behind Compose's back.
    const composeManaged = computed(() => envState.value?.manager === `compose`);

    // The owner's "not this one" (`null` offers the newest release again). Read back through /info, which the daemon
    // answers from the same record, so the card redraws from the daemon's word rather than a local guess.
    const skipServed = computed(() => supportsRoute(`system.skipUpdate`));
    const skipVersion = async (version: string | null): Promise<void> => {
        await sandboxRpc.system.skipUpdate({ version });
        await queryClient.invalidateQueries({ queryKey: rpcPrefix(`system.info`) });
    };

    return {
        info,
        installed,
        latest,
        updateAvailable,
        updateNotes,
        moreUpdateNotes,
        breakingNotes,
        updateStaged,
        stagedBehind,
        stagedPlan,
        preparing,
        runtimeIssue,
        pairIssue,
        slug,
        skipServed,
        skipVersion,
        // A checkout-built base: the published release is not this sandbox's update, so the card offers the rebuild
        // that is.
        localImage,
        composeManaged,
    };
}
