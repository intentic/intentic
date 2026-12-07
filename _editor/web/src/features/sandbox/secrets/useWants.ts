import { KEYRING_NEED_LIFE_MS } from "@intentic/sandbox-contract/schemas/keyring";
import type { SandboxNeed } from "@intentic/sandbox-contract/schemas/sandbox-passwords";
import { computed, type MaybeRefOrGetter, toValue } from "vue";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { pushesDomain } from "../../../client/sandbox/daemon/runtimePushes";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";

// The credentials this sandbox's agents asked the owner's computers for that still wait on an answer (`GET
// /secrets/wants`). The answer is given in Passwords on another computer; the daemon pushes `keyring-needs` when an ask is
// raised or answered, which reads this again, and once more when the oldest ask lapses (the computer lets it go after
// KEYRING_NEED_LIFE_MS, which no push says). A daemon that does not push it is read each minute while something draws it.
// Credentials are the operating tier's, so a reader below it never asks. A daemon older than the route (it named it
// `secrets.passwordNeeds` until 2026-11-11) is not asked at all, and a read that fails anyway leaves the list empty rather
// than drawing an error about a feature it never had.

const EVERY_MS = 60_000;

// How long until the oldest ask waiting lapses, the one moment the list moves with nothing pushed; false with none.
const nextLapseIn = (needs: readonly SandboxNeed[] | undefined, now: number): number | false => {
    const oldest = Math.min(...(needs ?? []).map((need) => need.at));
    return Number.isFinite(oldest) ? Math.max(1_000, oldest + KEYRING_NEED_LIFE_MS - now) : false;
};

export function useWants(enabled: MaybeRefOrGetter<boolean> = true) {
    const asking = computed(() => toValue(enabled) && supportsRoute(`secrets.wants`));
    const { query } = useSandboxQuery({
        ...rpcQuery(`secrets.wants`, undefined, { background: true }),
        enabled: asking,
        // allow(product-polling): a deadline (the oldest ask's lapse) once the daemon pushes `keyring-needs`; every minute only before
        refetchInterval: ({ state }) => (pushesDomain(`keyring-needs`) ? nextLapseIn(state.data?.needs, Date.now()) : EVERY_MS),
    });
    const needs = computed<readonly SandboxNeed[]>(() => (asking.value ? (query.data.value?.needs ?? []) : []));
    return { needs };
}
