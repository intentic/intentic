import type { SandboxSummary } from "@intentic/api-contract";
import type { S2sContact } from "@intentic/sandbox-contract/schemas/s2s";
import { usePoll } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed, shallowRef, watch } from "vue";
import { useAuth } from "../../client/auth/useAuth";
import { sandboxScopeOf } from "../../client/sandbox/scope/sandboxScopeOf";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { sleepOfSandbox } from "../../client/sandbox/wake/sandboxAnswer";
import { contactPairingApiAt, pairContact } from "../../components/contactPairing";
import { S2S_CONTACTS } from "../../lib/queryKeys";
import { onScreen } from "../../workbench/window/onScreen";
import { type Reach, reachAsks, reachOf } from "../contacts/reach";
import { contactsChanged } from "../contacts/useMessages";
import { homeIsLeft, homesLeft, joinNoMore, joinsWaiting } from "./assistantJoins";
import { assistantSandbox, type OwnSandbox, ownSandboxes } from "./assistantSandbox";

// CONNECTS WHAT THE PERSON SAID YES TO, whichever screen they are on (shell/editorRunners.ts). Two sandboxes are paired by an
// editor signed in to both, so the yes itself cannot do it for one asleep or still being made: this looks at what waits
// (assistantJoins.ts) as the list of sandboxes changes, and every so often while the reader is here. One asleep is left
// asleep. It also connects the sandboxes the assistant made itself, which its own daemon remembers, and has a sandbox the
// assistant moved out of let go of the others.

const LOOK_MS = 60_000;

type Named = Pick<SandboxSummary, `id` | `name` | `daemonUrl`>;

/** Turns directing on or off between a sandbox and one it reaches, on both sides. */
const directFrom = async (sandboxId: string, each: Reach<Pick<Named, `id` | `name`>>, on: boolean): Promise<void> => {
    const tooOld = t(`home.reach.tooOld`, { name: each.sandbox.name });
    for (const ask of reachAsks(each, on)) {
        const made = await pairContact(contactPairingApiAt(sandboxId), ask, true, { tooOld });
        // One from before a sandbox could be directed files the rest and drops this.
        if (on && made.theirGrants?.task?.control !== true) {
            throw new Error(tooOld);
        }
    }
};

const awake = (row: SandboxSummary): boolean => sleepOfSandbox(row) === undefined;

const contactsAt = async (sandboxId: string): Promise<readonly S2sContact[]> => (await sandboxScopeOf(sandboxId).rpc.contacts.list()).contacts;

// What the assistant made for itself, of its own accord; a daemon from before it remembered them names none.
const madeByAssistant = async (sandboxId: string): Promise<readonly string[]> => {
    const { rpc, supportsRoute } = sandboxScopeOf(sandboxId);
    return supportsRoute(`contacts.toConnect`) ? (await rpc.contacts.toConnect()).sandboxes : [];
};

// the ones being connected this moment, by id: every sandbox of the person's, whichever is open
const underWay = shallowRef<ReadonlySet<string>>(new Set());

/** Whether a sandbox that waits is being connected right now, rather than waiting to be on. */
export const isJoining = (sandboxId: string): boolean => underWay.value.has(sandboxId);

const connectWaiting = async (home: SandboxSummary, own: readonly OwnSandbox[], person: string): Promise<boolean> => {
    // asked first and failing alone: what a person said yes to does not wait on it
    const made = await madeByAssistant(home.id).catch(() => []);
    const wanted = new Set([...joinsWaiting(), ...made]);
    const due = own.filter((row) => row.id !== home.id && wanted.has(row.id) && awake(row));
    if (due.length === 0) {
        return false;
    }
    let changed = false;
    underWay.value = new Set(due.map(({ id }) => id));
    try {
        for (const each of reachOf(due, await contactsAt(home.id), person)) {
            try {
                if (each.by.length === 0) {
                    await directFrom(home.id, each, true);
                    changed = true;
                }
                joinNoMore(each.sandbox.id);
            } catch {
                // it does not answer yet, or is too old to be directed: it waits, and says so where it is listed (HomeReach.vue)
            }
            underWay.value = new Set([...underWay.value].filter((id) => id !== each.sandbox.id));
        }
    } finally {
        underWay.value = new Set();
    }
    return changed;
};

// Every sandbox it still directs is asked, one asleep on a later look; it is let go of once there is none.
const letGo = async (left: OwnSandbox, own: readonly OwnSandbox[], person: string): Promise<boolean> => {
    const directed = reachOf(own.filter((row) => row.id !== left.id), await contactsAt(left.id), person).filter(({ by }) => by.length > 0);
    let kept = 0;
    for (const each of directed) {
        try {
            if (!awake(each.sandbox)) {
                kept += 1;
                continue;
            }
            await directFrom(left.id, each, false);
        } catch {
            // it does not answer yet
            kept += 1;
        }
    }
    if (kept === 0) {
        homeIsLeft(left.id);
    }
    return kept < directed.length;
};

/** One look at everything that waits. */
const look = async (rows: readonly SandboxSummary[], person: string): Promise<void> => {
    const home = assistantSandbox.value;
    if (home === undefined || !awake(home)) {
        return;
    }
    const own = ownSandboxes(rows);
    let changed = await connectWaiting(home, own, person);
    // Only once it lives somewhere else: until then nothing it reaches is taken from it.
    for (const id of homesLeft()) {
        const left = own.find((row) => row.id === id);
        if (left === undefined || id === home.id) {
            homeIsLeft(id);
        } else if (awake(left)) {
            changed = (await letGo(left, own, person)) || changed;
        }
    }
    if (changed) {
        await contactsChanged();
    }
};

export const startAssistantJoining = (): void => {
    const { sandboxes, activeSandboxId } = useSandbox();
    const { user } = useAuth();
    // While its sandbox is open, that daemon's push says when it has made one: only then is there anything to connect to.
    const { query: made } = useSandboxQuery({
        queryKey: S2S_CONTACTS.of(`to-connect`),
        queryFn: () => madeByAssistant(activeSandboxId.value ?? ``),
        enabled: computed(() => assistantSandbox.value !== undefined && assistantSandbox.value.id === activeSandboxId.value),
    });
    // One given up before it was made, or removed since, is nothing to look for.
    const waits = computed(
        () => assistantSandbox.value !== undefined && [...joinsWaiting(), ...homesLeft(), ...(made.data.value ?? [])].some((id) => sandboxes.value.some((row) => row.id === id)),
    );

    // Which sandboxes there are and which are awake: what decides whether a look could find anything new.
    const standing = computed(() => {
        const home = assistantSandbox.value;
        const own = home === undefined ? [] : ownSandboxes(sandboxes.value).map((row) => `${row.id}${awake(row) ? `` : `~`}`);
        return JSON.stringify([user.value?.email, home?.id, own, joinsWaiting(), homesLeft(), made.data.value]);
    });
    let looking: Promise<void> = Promise.resolve();
    const again = (): Promise<void> => {
        const person = user.value?.email;
        if (person !== undefined) {
            // one at a time, so two looks never pair the same two at once; a failed one is asked again by the next
            looking = looking.then(() => look(sandboxes.value, person)).catch(() => undefined);
        }
        return looking;
    };
    watch(standing, () => void again(), { immediate: true });
    // allow(product-polling): a sandbox starting for the first time says so to nobody but whoever asks it
    usePoll({ everyMs: LOOK_MS, check: () => again(), immediate: false, visible: () => waits.value && onScreen.value }).start();
};
