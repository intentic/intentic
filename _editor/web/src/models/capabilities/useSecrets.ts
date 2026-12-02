import type {
    CredentialGate,
    CredentialGateKind,
    SecretInventoryEntry,
    SecretHostMode,
    CredentialPolicySet,
    SecretProgramGuard,
    SecretPrograms,
} from "@intentic/sandbox-contract/schemas/secrets";
import { useMutation, useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { devFillSet } from "../../app/devFill";
import { rpcQuery } from "../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { rpcKey } from "../../lib/queryKeys";
import type { MembersRoster } from "@intentic/sandbox-contract/schemas/members";
import { useAccess } from "../../client/sandbox/access/useAccess";
import { useMembers } from "../../client/sandbox/useMembers";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { useSandboxScope } from "../../client/sandbox/scope/useSandboxScope";
import { useSandboxSession } from "../../client/session/sandboxSession";

// User-supplied env-var secrets, written straight to the daemon's /secrets routes, split by consumer so each
// surface only observes the server state it reads (an observer mount refetches its query). `reveal` is for whoever runs
// secrets, and deliberately not a query, so a value never enters the cache.

// The owner, Full access, or someone given Secrets, and of a gated secret only its approvers; anyone else gets the
// daemon's 403 message as a thrown Error. Plain async on purpose (no cache).
export const reveal = async (key: string): Promise<string> => (await sandboxRpc.secrets.reveal({ key })).value;

export function useSecretInventory() {
    const queryClient = useQueryClient();
    const { query, loaded } = useSandboxQuery(rpcQuery(`secrets.inventory`));
    const inventory = computed<SecretInventoryEntry[]>(() => query.data.value?.entries ?? []);
    return {
        inventory,
        // Waited for until the first answer lands, so the page never shows a fake empty state.
        loaded,
        refreshInventory: (): void => void queryClient.invalidateQueries({ queryKey: rpcKey(`secrets.inventory`) }),
    };
}

// Who may be offered as an approver, first to last: the owner (the answer people reach for most), then the roster, then
// the reader, then everybody a gate already names. Without the roster, which only whoever runs people and access reads,
// the reader and the names already on a gate are all there is: enough to name oneself, and to take somebody off. Compared
// lowercased, since the roster normalizes on write but a Google claim may preserve case; the first spelling stays.
export const approverChoicesOf = (roster: MembersRoster | undefined, reader: string | undefined, gates: readonly CredentialGate[]): string[] => {
    const named = [
        ...(roster?.owner === undefined ? [] : [roster.owner]),
        ...(roster?.members ?? []).map((member) => member.email),
        ...(reader === undefined ? [] : [reader]),
        ...gates.flatMap((gate) => gate.approvers),
    ];
    const seen = new Set<string>();
    return named.filter((email) => {
        const key = email.toLowerCase();
        if (seen.has(key)) {
            return false;
        }
        seen.add(key);
        return true;
    });
};

// Who may release what, and who could be named: the approval editor needs both, so one hook covers policy
// (`/secrets/gates`) and roster (`/members`). Whoever runs secrets writes them (the owner, Full access, or someone given
// Secrets; the daemon enforces it); `runsSecrets` just renders the editors read-only for anyone else, instead of offering
// controls that would be refused.
export function useCredentialGates() {
    const queryClient = useQueryClient();
    // An unwritten policy answers an empty list; anything else is a real error, surfaced rather than drawing a sandbox
    // with no gates.
    const { query: gatesQuery } = useSandboxQuery(rpcQuery(`secrets.gates`));
    const { holds } = useAccess();
    // The roster is read only by whoever runs people and access; anyone else would be refused, so is not asked.
    const namesEveryone = computed(() => holds(`people`));
    const { roster } = useMembers({ enabled: namesEveryone });
    const { presentedEmail } = useSandboxSession();
    // The inventory too: a closed row says who must release it from the gate the inventory carries.
    const invalidate = (): void => {
        void queryClient.invalidateQueries({ queryKey: rpcKey(`secrets.gates`) });
        void queryClient.invalidateQueries({ queryKey: rpcKey(`secrets.inventory`) });
    };
    const setGate = useMutation({
        mutationFn: (gate: CredentialGate) => sandboxRpc.secrets.setGate(gate),
        onSuccess: invalidate,
    });
    const removeGate = useMutation({
        mutationFn: (subject: string) => sandboxRpc.secrets.removeGate({ subject }),
        onSuccess: invalidate,
    });
    const gates = computed<CredentialGate[]>(() => gatesQuery.data.value?.gates ?? []);
    return {
        gates,
        gateFor: (subject: string): CredentialGate | undefined => gates.value.find((gate) => gate.subject === subject),
        approverChoices: computed<string[]>(() =>
            approverChoicesOf(namesEveryone.value ? roster.value : undefined, presentedEmail.value?.toLowerCase(), gates.value),
        ),
        // Whether the choices hold everybody who could be named, or only the reader and the names already on a gate.
        namesEveryone,
        runsSecrets: computed<boolean>(() => holds(`secrets`)),
        setGate,
        removeGate,
    };
}

// Each secret's host guard. The row reads it off the inventory, so an edit writes and refreshes that; the daemon decides
// whether the caller may make it (whoever runs secrets loosens, anybody tightens).
export function useSecretHosts() {
    const queryClient = useQueryClient();
    const setHosts = useMutation({
        mutationFn: (input: { subject: string; kind: CredentialGateKind; guard: boolean; hosts: string[] }) => sandboxRpc.secrets.setHosts(input),
        onSuccess: () => void queryClient.invalidateQueries({ queryKey: rpcKey(`secrets.inventory`) }),
    });
    return { setHosts };
}

// (2026-12-02) The owner's one setting over every host guard: off, no secret is held for where it goes, the ones stored
// now and every one added later, while each one's own setting is kept for switching back. Read off the guards' own
// route; whoever runs secrets sets it (the daemon refuses anybody else), and the inventory reads again, since its rows
// say what the mode does to them.
export function useSecretHostMode() {
    const queryClient = useQueryClient();
    const scope = useSandboxScope();
    const { query } = useSandboxQuery(scope.query(`secrets.hosts`), scope.at);
    const setMode = useMutation({
        mutationFn: (mode: SecretHostMode) => scope.rpc.secrets.setHostMode({ mode }),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: scope.key(`secrets.hosts`) });
            void queryClient.invalidateQueries({ queryKey: scope.key(`secrets.inventory`) });
        },
    });
    return { mode: computed<SecretHostMode | undefined>(() => query.data.value?.mode), setMode };
}

// Each sandbox-held secret's program guard: which windows on the owner's computers, and which phone apps, it is typed
// into unasked. Read from its own route, since a secret whose list was never set is simply absent there; an edit writes
// and refreshes that and the inventory, whose rows carry the same list. A keyring's own entries are not here: their list
// is the keyring's, on its row.
export function useSecretPrograms() {
    const queryClient = useQueryClient();
    const { query } = useSandboxQuery(rpcQuery(`secrets.programs`));
    const setPrograms = useMutation({
        mutationFn: (input: SecretProgramGuard) => sandboxRpc.secrets.setPrograms(input),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: rpcKey(`secrets.programs`) });
            void queryClient.invalidateQueries({ queryKey: rpcKey(`secrets.inventory`) });
        },
    });
    return {
        programsFor: (subject: string): Omit<SecretPrograms, `source`> | undefined =>
            (query.data.value?.guards ?? []).find((guard) => guard.subject === subject),
        setPrograms,
    };
}

// How a connection's credential reaches the agent, and the rules the credential gateway enforces on it. Changed by whoever
// runs secrets; the row reads it off the inventory, so an edit writes and refreshes that.
export function useCredentialPolicy() {
    const queryClient = useQueryClient();
    const setPolicy = useMutation({
        mutationFn: (input: CredentialPolicySet) => sandboxRpc.secrets.setPolicy(input),
        onSuccess: () => void queryClient.invalidateQueries({ queryKey: rpcKey(`secrets.inventory`) }),
    });
    return { setPolicy };
}

export function useSecrets() {
    const queryClient = useQueryClient();

    const invalidate = (): void => {
        void queryClient.invalidateQueries({ queryKey: rpcKey(`secrets.list`) });
        void queryClient.invalidateQueries({ queryKey: rpcKey(`secrets.inventory`) });
    };

    const set = useMutation({
        mutationFn: (input: { key: string; value: string }) => sandboxRpc.secrets.set(input),
        // Every .env secret write funnels through here, so this one hook feeds the dev autofill for all of them.
        onSuccess: (_data, input) => {
            invalidate();
            devFillSet(`secret.${input.key}`, input.value);
        },
    });

    const remove = useMutation({
        mutationFn: (key: string) => sandboxRpc.secrets.remove({ key }),
        onSuccess: invalidate,
    });

    // A value a person set, replaced with a random one where it is kept; the daemon answers only its length.
    const regenerate = useMutation({
        mutationFn: (key: string) => sandboxRpc.secrets.regenerate({ key }),
        onSuccess: invalidate,
    });

    return { set, remove, regenerate };
}
