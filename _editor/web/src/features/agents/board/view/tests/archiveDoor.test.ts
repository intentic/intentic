import { t } from "@intentic/ui/i18n";
import { type EffectScope, effectScope, ref, shallowRef } from "vue";
import { useBoardView } from "../boardView";
import { forgetOperations } from "../../../../../workbench/operations/operations";
import { useArchiveDoor } from "../archiveDoor";

// The archive's door re-reads the pile at every opening, and emptying it holds its press until the daemon has answered,
// on whichever board is up by then.

const running: EffectScope[] = [];
afterEach(() => {
    for (const effects of running.splice(0)) {
        effects.stop();
    }
    forgetOperations();
});

const doorOf = () => {
    const archived = shallowRef<readonly unknown[]>([`a`, `b`, `c`]);
    const deletes: { settle: () => void; refuse: (error: Error) => void }[] = [];
    const agents = {
        archived,
        loadArchived: jest.fn(async () => undefined),
        purgeArchived: jest.fn(
            () =>
                new Promise<void>((resolve, reject) => {
                    deletes.push({ settle: resolve, refuse: reject });
                }),
        ),
        archivedFlash: ref(0),
        undoable: shallowRef<readonly string[]>([]),
    };
    const effects = effectScope();
    running.push(effects);
    const { view, door } = effects.run(() => {
        const board = useBoardView(ref(``));
        return { ...board, door: useArchiveDoor({ ...board, agents }) };
    })!;
    return { view, agents, door, deletes, effects };
};

it(`re-reads the pile at every opening, and reads nothing on the way out`, async () => {
    const { agents, door } = doorOf();
    await door.toggleArchive();
    await door.toggleArchive();
    expect(agents.loadArchived).toHaveBeenCalledTimes(1);
    await door.toggleArchive();
    expect(agents.loadArchived).toHaveBeenCalledTimes(2);
});

it(`closes the dialog at once, holds the button while the daemon deletes, then says how many went`, async () => {
    const { view, agents, door, deletes } = doorOf();
    door.pendingPurge.value = true;
    const purge = door.confirmPurge();
    expect([door.pendingPurge.value, door.purging.value]).toEqual([false, true]);
    // One arrived meanwhile, so what is left is not what went.
    agents.archived.value = [`c`];
    deletes[0]!.settle();
    await purge;
    expect([door.purging.value, view.value.purged]).toEqual([false, true]);
    expect(door.announcement.value).toBe(t(`agents.archiveDoor.deleted`, { count: 2 }, 2));
});

it(`marks nothing emptied and says nothing when the daemon refuses`, async () => {
    const { view, door, deletes } = doorOf();
    const purge = door.confirmPurge();
    deletes[0]!.refuse(new Error(`the daemon went away`));
    await purge;
    expect([door.purging.value, view.value.purged, door.announcement.value]).toEqual([false, false, ``]);
});

// The deletes are the sandbox's, not the board's: one opened again before the daemon answers still holds the press.
it(`holds Delete all on a board opened again while the daemon deletes`, async () => {
    const first = doorOf();
    const purge = first.door.confirmPurge();
    first.effects.stop();
    const back = doorOf();
    expect(back.door.purging.value).toBe(true);
    first.deletes[0]!.settle();
    await purge;
    expect(back.door.purging.value).toBe(false);
});
