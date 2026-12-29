import type { SandboxSummary } from "@intentic/api-contract";
import { errorMessage } from "@intentic/base/errors";
import { computed, type Ref, watch } from "vue";
import { directMode } from "../../../client/directory/directState";
import { type SandboxRpc, sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { connectedByAddress } from "../../../client/sandbox/connectedByAddress";

// A SANDBOX CONNECTED BY ITS ADDRESS WEARS ITS OWN LOGO (2026-12-24). Its row here is made by Connect with a name and an
// address, and its logo is set on the platform it is home to, so its tile was a bare letter on every rail that drew it.
// The sandbox keeps a copy of its logo (`GET /system/presentation`); once it is open and its row has none, that copy is
// written on the row, where the phone, the desktop app's windows and everyone it is shared with read it. A row connected
// before this gets one the next time it is opened. A logo picked here is the row's own and stays; taking it off goes back
// to the sandbox's.

/** What the runner talks to: the open sandbox and whether it answers, the daemon, and the platform's row. */
export interface OwnLogoSeams {
    readonly active: Readonly<Ref<SandboxSummary | undefined>>;
    readonly reachable: Readonly<Ref<boolean>>;
    readonly rpc: Pick<SandboxRpc, `system`>;
    readonly supports: (route: string) => boolean;
    readonly update: (sandboxId: string, input: { image: string }) => Promise<unknown>;
}

const liveSeams = (): OwnLogoSeams => {
    const { active, reachable, update } = useSandbox();
    return { active, reachable, rpc: sandboxRpc, supports: supportsRoute, update };
};

export const startOwnLogo = ({ active, reachable, rpc, supports, update }: OwnLogoSeams = liveSeams()): void => {
    // The open sandbox while its row lacks a logo it may take. Not without the platform, which is where the row is.
    const bare = computed(() => {
        const row = active.value;
        return row !== undefined && reachable.value && !directMode.value && row.image === null && connectedByAddress(row) ? row.id : undefined;
    });
    watch(
        bare,
        async (id) => {
            if (id === undefined || !supports(`system.presentation`)) {
                return;
            }
            try {
                const { presentation } = await rpc.system.presentation(undefined, { context: { at: id } });
                // Given a logo here, or left, while the sandbox answered: the row is no longer this read's to write.
                if (presentation?.image && bare.value === id) {
                    await update(id, { image: presentation.image });
                }
            } catch (error) {
                console.warn(`[own-logo] the sandbox's own logo did not reach its row: ${errorMessage(error)}`);
            }
        },
        { immediate: true },
    );
};
