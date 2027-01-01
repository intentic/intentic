import type { IntenticOsStatus } from "@intentic/sandbox-contract/schemas/intentic-os";
import type { OsRunEnd, OsRunEvent } from "../../desktopOs";
import {
    KEPT_LINES,
    canRollBack,
    canSwitchChannel,
    checkSaidOf,
    dockOf,
    endSaidOf,
    foldRun,
    graphicsOf,
    isolationOf,
    nextChannelOf,
    restartOf,
    startRun,
    tagOf,
    undrivenOf,
    waitingOf,
    waitingVersionOf,
} from "./systemCard";
import { BOOTED, STAGED } from "./golden.testing";

const UNNAMED = { image: null, version: null, digest: null, timestamp: null };
const ROLLBACK_QUEUED: IntenticOsStatus = { ...BOOTED, rollbackQueued: true, rebootRequired: true };

// A staged update is applied, and a queued rollback only restarted into: it starts next, staged image or not, and
// queueing it again would undo it. While either waits, nothing that would replace it is offered.
it.each<[string, IntenticOsStatus, (string | boolean | undefined)[]]>([
    [`nothing`, BOOTED, [undefined, undefined, undefined, true, true]],
    [`a staged update`, STAGED, [`update`, `2026.10.20.0`, `applyUpdate`, false, true]],
    [`a staged update with no version`, { ...STAGED, staged: UNNAMED }, [`update`, undefined, `applyUpdate`, false, true]],
    [`a queued rollback`, ROLLBACK_QUEUED, [`rollback`, `2026.10.06.0`, `reboot`, false, false]],
    [`both`, { ...STAGED, rollbackQueued: true }, [`rollback`, `2026.10.06.0`, `reboot`, false, false]],
])(`offers for the next boot, with %s waiting, what will not undo it`, (_, status, offers) => {
    expect([waitingOf(status), waitingVersionOf(status), restartOf(status), canRollBack(status), canSwitchChannel(status)]).toEqual(offers);
});

it(`reads the channel the next boot runs from its image's tag, a registry's port being none`, () => {
    expect(
        [
            `https://intentic.dev/os/system:beta@sha256:abc`,
            `localhost:5000/os/system`,
            `intentic.dev/os/system@sha256:abc`,
            `https://intentic.dev/os/system:`,
            null,
        ].map(tagOf),
    ).toEqual([`beta`, undefined, undefined, undefined, undefined]);
    expect(nextChannelOf(BOOTED)).toBe(`stable`);
    expect(nextChannelOf({ ...STAGED, staged: { ...UNNAMED, image: `https://intentic.dev/os/system:beta` } })).toBe(`beta`);
    expect(nextChannelOf({ ...STAGED, staged: UNNAMED })).toBe(`stable`);
});

it(`says when the microVMs the policy asks for are missing, and never for containers`, () => {
    const missing = (isolation: IntenticOsStatus[`isolation`], vmRuntime: boolean) => isolationOf({ ...BOOTED, isolation, vmRuntime })?.vmMissing;
    expect([missing(`auto`, true), missing(`auto`, false), missing(`vm`, false), missing(`container`, false)]).toEqual([false, true, true, false]);
});

it(`offers a newer version to download, unless it is already staged or failed here`, () => {
    const found = { available: true, version: `2026.10.20.0`, digest: `sha256:c`, failed: null };
    const none = { available: false, version: null, digest: null, failed: null };
    expect(checkSaidOf(undefined, BOOTED)).toBeUndefined();
    expect(checkSaidOf(found, BOOTED)).toEqual({ kind: `available`, version: `2026.10.20.0` });
    expect(checkSaidOf(found, STAGED)).toEqual({ kind: `waiting` });
    expect(checkSaidOf({ ...found, version: `2026.10.27.0`, digest: `sha256:d` }, STAGED)).toEqual({ kind: `available`, version: `2026.10.27.0` });
    expect(checkSaidOf(none, BOOTED)).toEqual({ kind: `current` });
    // Not "up to date": this computer went back from it.
    expect(checkSaidOf({ ...none, failed: { version: `2026.10.14.0`, digest: `sha256:b` } }, BOOTED)).toEqual({
        kind: `failed`,
        version: `2026.10.14.0`,
    });
});

const END: OsRunEnd = { verb: `update`, apply: false, outcome: `done`, code: 0, timedOut: false, reason: null, log: `/logs/u.log`, ran: true };
const line = (text: string, verb: `update` | `channel` = `update`): OsRunEvent => ({ kind: `line`, verb, stream: `stdout`, text });

it(`gathers a change's lines from its start, or from where a window joined it, keeping the last of a long download`, () => {
    const begun = foldRun(undefined, { kind: `started`, verb: `channel`, apply: false, channel: `beta` });
    expect(foldRun(foldRun(begun, line(`a`, `channel`)), line(`b`, `channel`))).toEqual({
        verb: `channel`,
        apply: false,
        channel: `beta`,
        lines: [`a`, `b`],
    });
    expect(foldRun(begun, { kind: `exit`, ...END, verb: `channel` })).toBeUndefined();
    expect(foldRun(undefined, line(`40%`))).toEqual({ verb: `update`, apply: false, lines: [`40%`] });
    // A line of another change starts that one's reading rather than joining this one's.
    expect(foldRun(foldRun(startRun(`update`, true), line(`a`)), line(`b`, `channel`))).toEqual({ verb: `channel`, apply: false, lines: [`b`] });

    let run = startRun(`update`, false);
    for (let index = 0; index < KEPT_LINES + 50; index += 1) {
        run = foldRun(run, line(`line ${index}`)) ?? run;
    }
    expect([run.lines.length, run.lines[0], run.lines.at(-1)]).toEqual([KEPT_LINES, `line 50`, `line ${KEPT_LINES + 49}`]);
});

it(`says how a change ended only where the status read after it cannot`, () => {
    const said = (end: Partial<OsRunEnd>) => endSaidOf({ ...END, ...end });
    expect([said({}), said({ apply: true }), said({ verb: `shutdown`, apply: true })]).toEqual([undefined, `restarting`, `shuttingDown`]);
    expect([said({ outcome: `failed`, code: 1 }), said({ outcome: `failed`, code: null, timedOut: true })]).toEqual([`failed`, `timedOut`]);
    expect([said({ outcome: `notOs`, code: 3 }), said({ outcome: `busy`, code: null, ran: false })]).toEqual([`notOs`, `busy`]);
});

it.each<[driver: string, next: string, standing: string, step: string | undefined]>([
    [`nvidia`, `nvidia`, `nvidia`, `nouveau`],
    [`nouveau`, `nvidia`, `toNvidia`, `restart`],
    [`nvidia`, `off`, `toFree`, `restart`],
    [`nouveau`, `missing`, `missing`, undefined],
    [`nouveau`, `failed`, `failed`, `nvidia`],
    [`nouveau`, `battery`, `battery`, `nvidia`],
    [`nouveau`, `off`, `off`, `nvidia`],
    [`nouveau`, `none`, `none`, undefined],
    [`nouveau`, `of a newer system`, `none`, undefined],
])(`with %s running an older NVIDIA card and %s next, its row says %s and offers %s`, (driver, next, standing, step) => {
    const graphics = { card: `NVIDIA GeForce GTX 1060 6GB`, id: `10de:1c03`, driver, next, version: `580.196.11`, bytes: 397_402_112 };
    expect(graphicsOf({ ...BOOTED, graphics })).toEqual({ card: graphics.card, standing, megabytes: 397, step } as ReturnType<typeof graphicsOf>);
    expect(graphicsOf(BOOTED)).toBeUndefined();
});

it.each<[state: string, step: string, onItsWay: boolean]>([
    [`asks`, `accept`, false],
    [`missing`, `remove`, true],
    [`unfetched`, `remove`, false],
    [`starts`, `remove`, true],
    [`runs`, `remove`, false],
    [`failed`, `remove`, false],
    [`rests`, `remove`, false],
])(`with a DisplayLink dock that %s, its row offers %s`, (state, step, onItsWay) => {
    const displaylink = { dock: `Universal Dock`, plugged: true, state, version: `6.4.0`, bytes: 6_760_036, licence: `2026`, terms: `https://a.test/terms` };
    expect(dockOf({ ...BOOTED, displaylink })).toEqual({
        dock: `Universal Dock`,
        standing: state,
        megabytes: 7,
        terms: `https://a.test/terms`,
        step,
        onItsWay,
    } as ReturnType<typeof dockOf>);
    // A state of a newer system's has no words here, and neither has a computer without a dock.
    expect(dockOf({ ...BOOTED, displaylink: { ...displaylink, state: `of a newer system` } })).toBeUndefined();
    expect(dockOf(BOOTED)).toBeUndefined();
});

it(`names what has no driver by what it is for its owner, a kind it does not know being a device, and nothing where the system does not say`, () => {
    const withoutDriver = [
        { kind: `wifi`, name: `Broadcom`, id: `14e4:43ba`, failed: false },
        { kind: `hologram`, name: ``, id: `1234:5678`, failed: true },
    ];
    expect(undrivenOf({ ...BOOTED, withoutDriver })).toEqual([
        { kind: `wifi`, icon: `wifi`, about: `Broadcom · 14e4:43ba`, failed: false },
        { kind: `other`, icon: `cpu`, about: `1234:5678`, failed: true },
    ]);
    expect(undrivenOf(BOOTED)).toEqual([]);
});
