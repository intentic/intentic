import type { EngineMoveEvent, EngineStatus } from "../../desktopEngine";
import { barOf, endOf, foldMove, keptCopiesOf, moveTargetOf, offerOf, startMove, type MoveProgress } from "./engineMove";

// A move between engines as the card reads it, from the lines ic prints (its engine/moves.blood `say`).

const ON_DOCKER_DESKTOP: EngineStatus = {
    engine: `dockerDesktop`,
    chosen: `dockerDesktop`,
    installed: false,
    running: false,
    version: null,
    active: false,
    held: false,
    distro: `intentic-engine`,
    dockerDesktop: true,
    ownEngine: false,
    preferred: null,
    gpu: false,
    bringYourOwn: false,
    canMove: true,
    offerMove: false,
    moves: null,
};
const said = (step: string, fields: Record<string, unknown> = {}): EngineMoveEvent => ({ step, ...fields });
const fold = (from: MoveProgress, ...events: EngineMoveEvent[]): MoveProgress => events.reduce(foldMove, from);

it.each<[Partial<EngineStatus>, ReturnType<typeof offerOf>, ReturnType<typeof moveTargetOf>]>([
    [{}, `optIn`, `intentic`],
    [{ offerMove: true }, `offer`, `intentic`],
    // A sandbox handed the GPU stays, whatever else ic says.
    [{ offerMove: true, gpu: true }, `gpu`, undefined],
    [{ canMove: false }, `none`, undefined],
    [{ engine: `intentic` }, `back`, `docker-desktop`],
    [{ engine: `intentic`, canMove: false }, `none`, undefined],
    [{ engine: `native` }, `none`, undefined],
])(`offers a move by where this PC is: %j`, (status, offer, target) => {
    const at = { ...ON_DOCKER_DESKTOP, ...status };
    expect([offerOf(at), moveTargetOf(at)]).toEqual([offer, target]);
});

it(`goes from the engine's install through each sandbox in turn, with a bar only where the bytes are counted exactly`, () => {
    const installing = fold(startMove(`intentic`, `ours`), said(`engine`, { slug: ``, sentence: `Downloading`, percent: 40 }));
    expect([installing.install, barOf(installing)]).toEqual([{ sentence: `Downloading`, percent: 40 }, 40]);
    const waiting = fold(installing, said(`source`, { slug: ``, starting: `dockerDesktop` }));
    expect([waiting.step, waiting.slug, barOf(waiting)]).toEqual([`source`, undefined, undefined]);

    const begun = fold(waiting, said(`begin`, { slug: `work`, index: 0, count: 2, bytes: 3e9 }));
    expect(begun).toEqual({ source: `ours`, to: `intentic`, slug: `work`, index: 0, count: 2, step: `begin`, moved: 0 });
    // The image's size is ic's estimate: the bytes are said, the bar does not pretend to know how far it is.
    const imaging = fold(begun, said(`stopping`, { slug: `work` }), said(`image`, { slug: `work`, done: 5e8, total: 1e9 }));
    expect(imaging).toMatchObject({ step: `image`, done: 5e8, total: 1e9 });
    expect(barOf(imaging)).toBeUndefined();
    const volume = fold(imaging, said(`volume`, { slug: `work`, volume: `work-data`, total: 2e9 }));
    const copying = fold(volume, said(`volume`, { slug: `work`, done: 1.5e9, total: 2e9 }));
    expect([barOf(volume), barOf(copying)]).toEqual([0, 75]);

    const second = fold(copying, said(`starting`, { slug: `work` }), said(`moved`, { slug: `work` }), said(`begin`, { slug: `notes`, index: 1, count: 2 }));
    expect(second).toEqual({ source: `ours`, to: `intentic`, slug: `notes`, index: 1, count: 2, step: `begin`, moved: 1 });
});

it(`joins a move part way, not saying which of how many a sandbox is when it did not hear it begin`, () => {
    const joined = fold(startMove(undefined, `heard`), said(`volume`, { slug: `notes`, done: 10, total: 40, to: `dockerDesktop` }));
    expect(joined).toEqual({ source: `heard`, to: `dockerDesktop`, slug: `notes`, step: `volume`, done: 10, total: 40, moved: 0 });
    const next = fold(startMove(`intentic`, `heard`), said(`begin`, { slug: `work`, index: 0, count: 2 }), said(`stopping`, { slug: `notes` }));
    expect([next.slug, next.index, next.count]).toEqual([`notes`, undefined, 2]);
});

it(`passes over what it does not read: its ending, steps it does not know, fields of the wrong kind`, () => {
    const begun = fold(startMove(`intentic`, `ours`), said(`begin`, { slug: `work`, index: 0, count: 1 }));
    for (const event of [said(`done`, { slug: `` }), said(`failed`, { reason: `no` }), said(`rewound`, { slug: `work` }), said(`engine`, { percent: 5 })]) {
        expect(fold(begun, event)).toEqual(begun);
    }
    const odd = fold(begun, said(`volume`, { slug: `work`, done: `lots`, total: -1 }));
    expect([odd.done, odd.total]).toEqual([0, undefined]);
    expect(barOf(fold(begun, said(`volume`, { slug: `work`, done: 9, total: 4 })))).toBe(100);
});

it(`reads how it ended from its exit step, and nothing from any other or an outcome it has no words for`, () => {
    const failed = { outcome: `failed`, code: 1, putBack: true, ran: true, engine: null, count: null, reason: `work: no room`, log: `C:\\logs\\m.log` } as const;
    expect(endOf(said(`exit`, failed))).toEqual(failed);
    // An app from before `ran` and `reason`.
    expect(endOf(said(`exit`, { outcome: `moved`, code: 0, engine: `intentic`, count: 2 }))).toMatchObject({ engine: `intentic`, count: 2, ran: true, reason: null });
    expect([said(`done`, { outcome: `moved` }), said(`exit`, { outcome: `halfway` }), said(`exit`)].map(endOf)).toEqual([undefined, undefined, undefined]);
});

it(`counts the copies a move left once for each engine, until the day the last of them goes`, () => {
    const left = (slug: string, on: `dockerDesktop` | `intentic` | `native`, removeAfter: number) => ({ slug, on, removeAfter });
    const leftBehind = [left(`work`, `dockerDesktop`, 1_000), left(`notes`, `dockerDesktop`, 3_000), left(`old`, `intentic`, 2_000), left(`odd`, `native`, 9_000)];
    expect(keptCopiesOf({ ...ON_DOCKER_DESKTOP, moves: { moving: false, to: null, last: null, leftBehind } })).toEqual([
        { on: `dockerDesktop`, until: 3_000, count: 2 },
        { on: `intentic`, until: 2_000, count: 1 },
    ]);
    expect(keptCopiesOf(ON_DOCKER_DESKTOP)).toEqual([]);
});
