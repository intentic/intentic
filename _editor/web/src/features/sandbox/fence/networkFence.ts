import type { EgressOwnerKeysRead, EgressPolicy, EgressStatus } from "@intentic/sandbox-contract/schemas/egress";
import { t } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { useSandboxScope } from "../../../client/sandbox/scope/useSandboxScope";
import { queryClient } from "../../../lib/queryPersistence";
import { rpcKey, rpcKeyAt } from "../../../lib/queryKeys";
import { operationKey, useOperation } from "../../../workbench/operations/operations";
import { assertPasskey, browserSupportsPasskeys } from "../../../client/session/passkeySignIn";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { type ChangeTarget, changeToSign, heldPolicy, heldRevision, loosens } from "../../../models/sandbox/devices/egressFlow";
import { manageDeviceSandbox } from "../../../models/sandbox/devices/useDevices";

// THE NETWORK FENCE'S ONE WRITE, from the press to the machine. Tightening goes as it is. Loosening first reads the owner
// keys the daemon will hand the machine (so the document names exactly them), has the owner's passkey sign the change
// in this browser (the ceremony the passkey sign-in runs, `assertPasskey`, with the change's hash as its challenge), and
// sends the signature with the policy. The daemon relays both; the machine agent checks the signature against the keys
// it pinned and refuses anything else, so nothing here is trusted beyond carrying the owner's yes.

/** What the owner keys read says about signing a loosening from here, before anything is pressed. */
export type SignStanding = `ready` | `not-owner` | `no-passkey` | `no-webauthn`;

export const signStanding = (read: EgressOwnerKeysRead | undefined, webauthn: boolean = browserSupportsPasskeys()): SignStanding => {
    if (read !== undefined && !read.owner) {
        return `not-owner`;
    }
    if (read?.ownerKeys === undefined || read.ownerKeys.keys.length === 0) {
        return `no-passkey`;
    }
    return webauthn ? `ready` : `no-webauthn`;
};

/** Where the change goes, and the machine's sentence once it took it. Throws the machine's refusal, or the ceremony's. */
export const sendFence = async (
    door: { readonly hostId: string; readonly target: ChangeTarget },
    status: EgressStatus | undefined,
    next: EgressPolicy,
    onLine?: (line: string) => void,
    at?: string,
): Promise<string> => {
    const { hostId, target } = door;
    if (!loosens(heldPolicy(status), next)) {
        return await manageDeviceSandbox(hostId, target.slug, `set-egress`, { egress: next, onLine, at });
    }
    // Read now, not when the page opened: the owner may have added a passkey since, and the hash must match what goes.
    const read = await sandboxRpc.system.egressOwnerKeys(undefined, { context: { at } });
    const keys = read.ownerKeys;
    if (signStanding(read) !== `ready` || keys === undefined) {
        throw new Error(t(`sandbox.networkFence.cannotSign`));
    }
    const { text, challenge } = await changeToSign(target, heldRevision(status), next, keys);
    const assertion = await assertPasskey({
        rpId: keys.rpId,
        challenge,
        timeout: 120_000,
        userVerification: `required`,
        allowCredentials: read.credentials.map((credential) => ({ type: `public-key`, id: credential.id, transports: credential.transports })),
        available: true,
    });
    return await manageDeviceSandbox(hostId, target.slug, `set-egress`, { egress: next, egressProof: { document: text, assertion }, onLine, at });
};

const FENCE = operationKey<string>()((slug: string) => `sandbox/${slug}/fence`);

// Both Devices and Overview draw the same result. The host can take a passkey prompt and a network round trip to
// answer, so the refresh belongs to the send even if both rows have gone away.
export const useFenceSave = (slug: () => string | undefined) => {
    const scope = useSandboxScope();
    const run = useOperation(() => FENCE(slug() ?? ``));
    const opened = ref(false);
    const show = (): void => {
        run.dismiss();
        opened.value = true;
    };
    watch(() => run.operation.value?.state, (state) => {
        if (state === `done`) {
            opened.value = false;
        }
    });
    const submit = (door: Parameters<typeof sendFence>[0], status: EgressStatus | undefined, next: EgressPolicy) => {
        const at = scope.id.value;
        return run.run({
            what: t(`sandbox.networkFence.title`),
            failed: t(`sandbox.networkFence.refused`),
            done: (message) => message,
            task: async () => {
                const message = await sendFence(door, status, next, undefined, at);
                void queryClient.invalidateQueries({ queryKey: at === undefined ? rpcKey(`system.devices`) : rpcKeyAt(at, `system.devices`) });
                return message;
            },
        });
    };
    const failure = computed(() => run.failure.value?.detail ?? run.failure.value?.title);
    return { opened, show, said: run.value, failure, saving: run.busy, submit };
};
