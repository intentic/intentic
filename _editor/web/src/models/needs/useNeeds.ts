import { isOpenNeed, type Need, type NeedAnswer } from "@intentic/sandbox-contract/schemas/needs";
import type { KeyringShareMode } from "@intentic/sandbox-contract/schemas/keyring";
import { useMutation, useQueryClient } from "@tanstack/vue-query";
import { computed, type MaybeRefOrGetter, toValue } from "vue";
import { rpcKey, rpcPrefix } from "../../lib/queryKeys";
import { sandboxRpc, type SandboxRpc } from "../../client/sandbox/sandboxRpc";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";

// What agents are waiting on people for (docs/architecture/needs.md), read once for the whole sandbox and kept fresh by
// the daemon's push of `.intentic/records/needs.json` (the `needs` key). One read serves every card, the conversation's
// strip, the board and the inbox, so answering a need in any of them moves it in all.

// Asked with the calls a gate asks about, which are drawn as cards of their own in their chats (policy/guardrails/gate-card.ts).
const QUERY = { asks: `true` } as const;
export const needsKey = rpcKey(`needs.list`, QUERY);

const drawnAsCard = (need: Need): boolean => need.subject.kind === `asked`;

// `client` is the daemon as this reads and answers through it: the app's own, or a suite's.
export function useNeeds(client: Pick<SandboxRpc, `needs`> = sandboxRpc) {
    const queryClient = useQueryClient();
    const { query, error } = useSandboxQuery({ queryKey: needsKey, queryFn: async (): Promise<readonly Need[]> => (await client.needs.list(QUERY)).needs });
    const needs = computed<readonly Need[]>(() => (query.data.value ?? []).filter((need) => !drawnAsCard(need)));
    // Every answer moves the one list; the card that answered it reads the new state from there. A refused one reads it too:
    // the need may have been answered elsewhere (another window, the owner's guardrails), and its card is still offering
    // buttons the daemon will only refuse again.
    const settled = (): Promise<void> => queryClient.invalidateQueries({ queryKey: rpcPrefix(`needs.list`) });

    const answer = useMutation({
        mutationFn: ({ id, answer: reply }: { id: string; answer: NeedAnswer }) => client.needs.answer({ id, answer: reply }),
        onSettled: settled,
    });
    // A release need's own answer, from the approvers its gate names, whatever their tier (needs.contract.ts `release`).
    const release = useMutation({
        mutationFn: ({ id, answer: reply }: { id: string; answer: `release` | `decline` }) => client.needs.release({ id, answer: reply }),
        onSettled: settled,
    });
    // The value goes to the daemon's secret store through its own route and is never kept here past the call. With
    // `keepOn` it is kept in the keyring on one of the owner's computers instead, and the sandbox holds a pointer; with
    // `hosts`, its host guard starts on with them.
    const provideSecret = useMutation({
        mutationFn: ({
            id,
            value,
            keepOn,
            hosts,
        }: {
            id: string;
            value: string;
            keepOn?: { device: string; mode: KeyringShareMode } | undefined;
            hosts?: readonly string[] | undefined;
        }) => {
            const given = keepOn === undefined ? { id, value } : { id, value, keepOn };
            return client.needs.provideSecret(hosts === undefined ? given : { ...given, hosts: [...hosts] });
        },
        onSettled: settled,
    });

    return {
        needs,
        /** What a gate asked on a card of its own, answered there; how each stands, for the card nobody streams any more. */
        asks: computed(() => (query.data.value ?? []).filter(drawnAsCard)),
        error,
        release,
        isLoading: query.isLoading,
        byId: (id: string): Need | undefined => needs.value.find((need) => need.id === id),
        /** One need as the daemon holds it now, read again rather than as the last push left it. */
        fresh: async (id: string): Promise<Need | undefined> => {
            await settled();
            return needs.value.find((need) => need.id === id);
        },
        open: computed(() => needs.value.filter(isOpenNeed)),
        openFor: (conversationId: MaybeRefOrGetter<string | undefined>) =>
            computed(() => needs.value.filter((need) => need.conversationId === toValue(conversationId) && isOpenNeed(need)).sort((left, right) => left.createdAt - right.createdAt)),
        answer,
        provideSecret,
    };
}
