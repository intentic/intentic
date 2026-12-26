import { useT } from "@intentic/ui/i18n";
import { computed, shallowRef } from "vue";
import { useAuth } from "../../../../client/auth/useAuth";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { useTier } from "../../../../client/sandbox/useTier";
import { pairContact, useContactPairingApi } from "../../../../components/contactPairing";
import { pairableSandboxes } from "../../../../components/ownSandboxes";
import { contactsChanged, useContacts } from "../../../../models/messages/useMessages";
import { useOperations } from "../../../../workbench/operations/operations";
import { type Reach, reachAsks, reachOf } from "./reach";

/** The reader's other sandboxes with whether this one directs them, and the press that changes it on both sides. */
export const useReach = () => {
    const t = useT();
    const { user } = useAuth();
    const { sandboxes, activeSandboxId } = useSandbox();
    const { canShip, isGuest } = useTier();
    const api = useContactPairingApi();
    const { list } = useContacts(() => !isGuest.value);

    const others = computed(() => pairableSandboxes(sandboxes.value, activeSandboxId.value));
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

    const directs = (each: Reach<{ readonly id: string }>): boolean => pressed.value.get(each.sandbox.id) ?? each.by.length > 0;
    const change = async (each: Reach<{ readonly id: string; readonly name: string }>, on: boolean): Promise<void> => {
        const { id, name } = each.sandbox;
        const tooOld = t(`home.reach.tooOld`, { name });
        const manages = canShip.value;
        press(id, on);
        await changes.start(id, {
            tag: id,
            what: on ? t(`sandbox.messages.pair.connectTo`, { name }) : t(`home.reach.disconnect`, { name }),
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

    return {
        reach,
        directs,
        changing: (id: string): boolean => changes.at(id)?.state === `running`,
        notice: computed(() => changes.all.value.findLast((run) => run.state === `failed`)?.failure),
        change,
    };
};
