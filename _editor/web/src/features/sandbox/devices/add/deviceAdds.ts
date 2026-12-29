import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import { effectScope, onScopeDispose, shallowReactive, shallowRef, watch } from "vue";
import { idFromName } from "../../../../lib/idFromName";
import { machineAway, neverPaired } from "../../../../models/capabilities/connections";
import { isDefaultName } from "../../../../models/capabilities/tiles";
import { useCapabilities } from "../../../../models/capabilities/useCapabilities";
import { computerOwnName, phoneOwnName } from "../../../../models/sandbox/devices/ownName";
import { HOST_DOOR, PHONE_DOOR, usePeerConnect } from "../../../../models/sandbox/devices/usePeerConnect";
import type { RunnerContext } from "../../../../workbench/runtime/runners";

// THE DEVICES BEING ADDED, FOLLOWED TO THEIR END WHEREVER THE READER IS. A command copied to another computer is run after
// the dialog is closed, or the page left, as often as before. So the dialog (useAddDevice.ts) only says how each add
// stands, and this runner (shell/editorRunners.ts) does what is owed to it: names the device once it is in and has said
// what it calls itself, keeps the card of one still on its way, and takes away the card nothing will connect to.

// How long a pairing can be redeemed for, counted from when its dialog was left, which is never before it was minted.
const PAIRING_LIVES_MS = 10 * 60_000;

export interface DeviceAdd {
    readonly entry: CapabilityCatalogEntry;
    /** Its card's name: the tile's, until the device's own takes its place. */
    id: string;
    /** Made for this add, so an add given up takes it away; one found waiting is left as it was. */
    readonly made: boolean;
    /** What it connects with is on its way to the device: a pairing that lapses, or a stick's key, which lasts. */
    handed: `pairing` | `standing` | undefined;
    /** On screen, left by its dialog, its card being taken away, or the device is in. */
    stands: `open` | `left` | `going` | `in`;
    /** The card's last write: what is done to it next waits for that one, or it would make the card again. */
    written: Promise<unknown>;
}

const adds = shallowRef<readonly DeviceAdd[]>([]);

/** The card names an add is still about, which the next add of the same kind keeps off. */
export const addsUnderWay = (): ReadonlySet<string> => new Set(adds.value.map(({ id }) => id));

export const beginAdd = (add: Pick<DeviceAdd, `entry` | `id` | `made`>): DeviceAdd => {
    const begun = shallowReactive<DeviceAdd>({ ...add, handed: undefined, stands: `open`, written: Promise.resolve() });
    adds.value = [...adds.value, begun];
    return begun;
};

/** Its dialog is done with it. */
export const leaveAdd = (add: DeviceAdd): void => {
    if (add.stands === `open`) {
        add.stands = `left`;
    }
};

/** Nothing more is owed to it. */
export const dropAdd = (add: DeviceAdd): void => {
    adds.value = adds.value.filter((each) => each !== add);
};

/** What the doors' rosters say of a device being added. */
export const useAddedPeers = () => {
    const computers = usePeerConnect(HOST_DOOR);
    const phones = usePeerConnect(PHONE_DOOR);
    return {
        isIn: ({ entry, id }: DeviceAdd): boolean => (entry.kind === `phone` ? phones : computers).peerFor(id)?.online === true,
        /** A PC with Intentic OS, whose card starts with agents only looking (sandbox hosts/enrollment/first-meeting.ts). */
        onIntenticOs: ({ entry, id }: DeviceAdd): boolean => entry.kind === `device` && computers.peerFor(id)?.facts?.intenticOs !== undefined,
        ownName: ({ entry, id }: DeviceAdd): string | undefined =>
            entry.kind === `phone` ? phoneOwnName(phones.peerFor(id)?.facts) : computerOwnName(computers.peerFor(id)?.facts),
    };
};

const follow = (): void => {
    const { capabilities, remove, rename, refetch } = useCapabilities();
    const { isIn, ownName } = useAddedPeers();

    // Asked after every wait: a sandbox switched meanwhile emptied the list, and the write would reach the other one's card.
    const underWay = (add: DeviceAdd): boolean => adds.value.includes(add);

    // Without a word: nobody asked for the card by name, and one that could not be taken away is found again by the next
    // add of its kind (deviceKinds.ts draftCard).
    const takeAway = async (add: DeviceAdd): Promise<void> => {
        add.stands = `going`;
        await add.written;
        if (add.made && underWay(add)) {
            await remove.mutateAsync(add.id).catch(() => undefined);
        }
        dropAdd(add);
    };

    const lapses = new Map<DeviceAdd, ReturnType<typeof setTimeout>>();
    const lapse = async (add: DeviceAdd): Promise<void> => {
        await refetch();
        if (!underWay(add) || add.stands !== `left`) {
            return;
        }
        const card = capabilities.value.find(({ id }) => id === add.id);
        if (card === undefined) {
            dropAdd(add);
        } else if (neverPaired(card.kind, card) && !machineAway(card)) {
            await takeAway(add);
        }
        // Redeemed at the last moment and not connected yet: a computer on its way, still waited for.
    };

    // A refusal leaves it the tile's name, which its card changes.
    const naming = new Set<DeviceAdd>();
    const name = async (add: DeviceAdd, said: string): Promise<void> => {
        naming.add(add);
        await add.written;
        if (underWay(add) && isDefaultName(add.entry.id, add.id)) {
            const cards = capabilities.value.map((card) => card.id);
            const to = idFromName(said, cards, add.entry.id);
            const named = await rename.mutateAsync({ id: add.id, to }).then(
                () => true,
                () => false,
            );
            if (named) {
                add.id = to;
            }
        }
        dropAdd(add);
    };

    watch(
        () => adds.value.map((add) => ({ add, stands: add.stands, here: isIn(add), said: ownName(add) })),
        (now) => {
            for (const { add, here, said } of now) {
                if (here && (add.stands === `open` || add.stands === `left`)) {
                    add.stands = `in`;
                }
                // What a device calls itself can follow its connection by a moment.
                if (add.stands === `in` && said !== undefined && !naming.has(add)) {
                    void name(add, said);
                } else if (add.stands === `left` && add.handed === undefined) {
                    void takeAway(add);
                } else if (add.stands === `left` && add.handed === `pairing` && !lapses.has(add)) {
                    lapses.set(
                        add,
                        setTimeout(() => void lapse(add), PAIRING_LIVES_MS),
                    );
                }
            }
        },
        { immediate: true, flush: `post` },
    );
    onScopeDispose(() => lapses.forEach((timer) => clearTimeout(timer)));
};

/** Follows the devices being added to the open sandbox. The cards and rosters are read only while there is one. */
export const startDeviceAdds = ({ app }: Pick<RunnerContext, `app`>): void => {
    watch(
        () => adds.value.length > 0,
        (some, _before, onCleanup) => {
            if (!some) {
                return;
            }
            const scope = effectScope(true);
            app.runWithContext(() => scope.run(follow));
            onCleanup(() => scope.stop());
        },
        { immediate: true },
    );
    onScopeDispose(() => (adds.value = []));
};
