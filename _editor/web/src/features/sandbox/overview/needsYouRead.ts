import { type NeedsYouClient, readNeedsYou } from "@intentic/sandbox-contract/models/needs-you/needs-rule";
import type { NeedsYou } from "@intentic/sandbox-contract/schemas/needs-you";
import { sandboxSlugOf } from "@intentic/sandbox-run/slug";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useTier } from "../../../client/sandbox/useTier";
import { apiClient } from "../../../lib/useApi";
import { queryClient } from "../../../lib/queryPersistence";
import { capabilitiesKey, fetchCapabilities } from "../../../models/capabilities/useCapabilities";

// What the active sandbox needs, as its daemon answers it (GET /system/needs-you).

// compat(daemon<1.470.0): the daemon does not judge the list itself, so its rule (the contract's models/needs-you/needs-rule.ts) is run
// here over that daemon's own routes.
const readForOlderDaemon = async (): Promise<NeedsYou> => {
    const { active } = useSandbox();
    const { canShip } = useTier();
    const sandbox = active.value;
    const { providers, environment, settings, peers, desktopSync, extensions, members, messages, system, git } = sandboxRpc;
    const client: NeedsYouClient = {
        providers,
        environment,
        settings,
        peers,
        desktopSync,
        extensions,
        members,
        messages,
        system,
        git: {
            // compat(daemon<1.449.0): it keeps no backups, so it has none to report.
            backup: async () => (supportsRoute(`git.backup`) ? git.backup() : { repos: [] }),
            remoteRepos: () => git.remoteRepos(),
            log: (input) => git.log(input),
            changes: () => git.changes(),
        },
    };
    const rows = await readNeedsYou({
        client,
        maintains: canShip.value,
        hosted: sandbox?.hosted != null,
        slug: (overlay) => sandboxSlugOf(overlay?.container),
        hostedBuild: async () => {
            const { build, applied } = await apiClient.sandbox.hostedBuildStatus({ sandboxId: sandbox?.id ?? `` });
            return { build: build ?? null, applied: applied ?? null };
        },
        topLevel: async () => (await sandboxRpc.workspace.tree({})).tree.map((entry) => entry.name),
        // As the Connections page last read it, until a push says it moved: each read has every card's status probed again.
        movedExtension: async () => {
            const { recommendations } = await queryClient.fetchQuery({ queryKey: capabilitiesKey, queryFn: fetchCapabilities, staleTime: Infinity, retry: false });
            return recommendations.find((recommendation) => recommendation.entry === `extension`)?.reason;
        },
    });
    return { rows };
};

export const readNeeds = (): Promise<NeedsYou> => (supportsRoute(`system.needsYou`) ? sandboxRpc.system.needsYou() : readForOlderDaemon());
