import type { SandboxSummary } from "@intentic/api-contract";
import { formatList } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, shallowRef } from "vue";
import { useAuth } from "../../../../client/auth/useAuth";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { useTier } from "../../../../client/sandbox/useTier";
import { sleepOfSandbox } from "../../../../client/sandbox/wake/sandboxAnswer";
import { pairContact, useContactPairingApi } from "../../../../components/contactPairing";
import { pairableSandboxes } from "../../../../components/ownSandboxes";
import { type Reach, reachAsks, reachOf } from "../../../../models/contacts/reach";
import { contactsChanged, useContacts } from "../../../../models/contacts/useMessages";
import { joinLater, joinNoMore, joinWaits } from "../../../../models/home/assistantJoins";
import { assistantSandbox, ownSandboxes } from "../../../../models/home/assistantSandbox";
import { useOperations } from "../../../../workbench/operations/operations";

type Row = Reach<SandboxSummary & { readonly daemonUrl: string }>;

/** The reader's other sandboxes with whether this one directs them, and the press that changes it on both sides. */
export const useReach = () => {
    const t = useT();
    const { user } = useAuth();
    const { sandboxes, activeSandboxId } = useSandbox();
    const { canShip, isGuest } = useTier();
    const api = useContactPairingApi();
    const { list } = useContacts(() => !isGuest.value);

    /** Whether the reader's assistant lives in the sandbox on screen. */
    const livesHere = computed(() => assistantSandbox.value !== undefined && assistantSandbox.value.id === activeSandboxId.value);
    const mine = computed(() => new Set(ownSandboxes(sandboxes.value).map(({ id }) => id)));
    // Their own first: another person's is there to turn on, and never is by itself.
    const others = computed(() =>
        pairableSandboxes(sandboxes.value, activeSandboxId.value).toSorted((a, b) => Number(mine.value.has(b.id)) - Number(mine.value.has(a.id))),
    );
    // Undefined until the contacts are read: a sandbox not known to be directed is not one that is not.
    const reach = computed(() => (list.value === undefined || user.value === null ? undefined : reachOf(others.value, list.value, user.value.email)));

    const changes = useOperations(`home/reach`);
    // What each switch was pressed to, until both sandboxes have it.
    const pressed = shallowRef<ReadonlyMap<string, boolean>>(new Map());
    const press = (id: string, on: boolean | undefined): void => {
        const next = new Map(pressed.value);
        if (on === undefined) {
            next.delete(id);
        } else {
            next.set(id, on);
        }
        pressed.value = next;
    };

    /** Said yes to and not connected yet: it is asleep, or did not answer (models/home/assistantJoining.ts goes on asking). */
    const waits = (each: Row): boolean => livesHere.value && each.by.length === 0 && joinWaits(each.sandbox.id);
    const directs = (each: Row): boolean => pressed.value.get(each.sandbox.id) ?? (each.by.length > 0 || waits(each));
    const change = async (each: Row, on: boolean): Promise<void> => {
        const { id, name } = each.sandbox;
        joinNoMore(id);
        if ((each.by.length > 0) === on) {
            return;
        }
        if (on && livesHere.value && mine.value.has(id) && sleepOfSandbox(each.sandbox) !== undefined) {
            joinLater([id]);
            return;
        }
        const tooOld = t(`home.reach.tooOld`, { name });
        const manages = canShip.value;
        press(id, on);
        await changes.start(id, {
            tag: id,
            what: on ? t(`sandbox.contacts.pair.connectTo`, { name }) : t(`home.reach.disconnect`, { name }),
            failed: t(`home.reach.failed`, { name }),
            task: async () => {
                for (const ask of reachAsks(each, on)) {
                    const made = await pairContact(api, ask, manages, { tooOld });
                    // One from before a sandbox could be directed files the rest and drops this.
                    if (on && made.theirGrants?.task?.control !== true) {
                        throw new Error(tooOld);
                    }
                }
            },
        });
        // A half-made change is read back too: the switch says what the contacts do, not what was pressed.
        await contactsChanged();
        press(id, undefined);
    };

    /** What a sandbox is, by its own word for it (told to the one that directs it), or why it is not connected yet. */
    const note = (each: Row): string | undefined => {
        if (waits(each)) {
            return t(`home.reach.waits`);
        }
        const { description = ``, projects = [] } = each.by.find(({ about }) => about !== undefined)?.about ?? {};
        if (description !== `` || projects.length > 0) {
            return description === `` ? formatList(projects) : description;
        }
        return mine.value.has(each.sandbox.id) ? undefined : t(`home.reach.notYours`);
    };

    return {
        reach,
        livesHere,
        directs,
        note,
        changing: (id: string): boolean => changes.at(id)?.state === `running`,
        notice: computed(() => changes.all.value.findLast((run) => run.state === `failed`)?.failure),
        change,
    };
};
