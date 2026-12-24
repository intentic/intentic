import "@intentic/testing/dom";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { effectScope } from "vue";
import { stubGlobal, unstubAllGlobals, advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { FloatingNote } from "./floating";
import * as desktopOriginal from "../../app/environments/desktop";

// Pins the note protocol windows exchange to arbitrate a floating panel, not any one window's bookkeeping:
//
// 1. `here`: a window claims the panel, once it holds the claim's Web Lock; every other window collapses its place for
//    it and waits on that lock.
// 2. `gone`: that window handed the panel back on purpose; it lands here at once, and visibly.
// 3. `unloading`: that window is closing or reloading. A reload's successor says `booting` from index.html's first
//    script, and only then is the place held for it to claim; a close's panel comes back in a moment. A claim that says
//    nothing ends when its Web Lock drops, or, where there are no Web Locks, when its beat goes silent.
// 4. Two `here` claims for the same panel: the older one wins.

// What the floating window does to ITSELF goes through one seam (browser: the DOM; desktop app: a link, desktop.test.ts);
// here only that it is asked, and when.
jest.doMock(`../../app/environments/desktop`, () => ({
    ...desktopOriginal,
    closeOwnWindow: jest.fn(),
    raiseOwnWindow: jest.fn(),
    widenOwnWindow: jest.fn(),
}));

// What this window says to the others; the channel never delivers a window's own notes back to it.
const posted: FloatingNote[] = [];

// The channel every window's floating notes travel on; index.html's first script has to post on it too.
const FLOATING_CHANNEL = `intentic.floating`;

class FakeChannel {
    constructor(private readonly name: string) {}
    postMessage(note: FloatingNote): void {
        if (this.name === FLOATING_CHANNEL) {
            posted.push(note);
        }
    }
    addEventListener(): void {
        // Notes arrive through receiveFloatingNote instead, not this listener.
    }
}

stubGlobal(`BroadcastChannel`, FakeChannel);

const { claimFloating, createFloatingSurface, floatingOwner, floatingWindowPanel, receiveFloatingNote } = await import(`./floating`);

const size = () => ({ width: 800, height: 600 });

// The note a floating window beats out; `since` (claim start) is what settles a race between two of them.
const here = (panel: `chat` | `terminal` | `browsers`, id: string, since = 1_000) => ({ kind: `here` as const, panel, id, since });

// What a floating window's pagehide says, for a reload and a close alike.
const unloading = (panel: `chat` | `terminal` | `browsers`, id: string) => ({ kind: `unloading` as const, panel, id });

// What a reload's successor says from index.html's first script, before any of the app has loaded; a close has none.
const booting = (panel: `chat` | `terminal` | `browsers`) => ({ kind: `booting` as const, panel });

// A surface's dock reactions, held in a scope the way PoppablePanels holds them.
const watchDocks = (surface: ReturnType<typeof createFloatingSurface>) => {
    const docked = jest.fn();
    const scope = effectScope();
    scope.run(() => surface.onDocked(docked));
    return { docked, stop: () => scope.stop() };
};

// Web Locks as another window's realm holds them: a request for a held name waits until that window lets go (or the
// asker gives up), which is how the browser tells every other window that one has gone. jsdom has none, so a test that
// skips this runs the lockless path, where a claim beats and its silence is what ends it.
let dropAll: (() => void) | undefined;

const stubLocks = (held: readonly string[]) => {
    const waiting = new Map<string, (() => void)[]>(held.map((name) => [name, []]));
    // The module under test only ever waits on a lock (its grant returns nothing) or holds one (its grant is pending).
    type Granted = () => void | Promise<void>;
    const request = async (name: string, ...rest: [Granted] | [LockOptions, Granted]): Promise<void> => {
        const [granted, signal] = rest.length === 1 ? [rest[0], undefined] : [rest[1], rest[0].signal];
        const queue = waiting.get(name);
        if (queue === undefined) {
            return granted();
        }
        return new Promise<void>((resolve, reject) => {
            queue.push(() => void Promise.resolve(granted()).then(resolve));
            signal?.addEventListener(`abort`, () => reject(new DOMException(`aborted`, `AbortError`)));
        });
    };
    Object.defineProperty(navigator, `locks`, { value: { request }, configurable: true });
    const drop = (name: string): void => {
        const queue = waiting.get(name) ?? [];
        waiting.delete(name);
        for (const grant of queue) {
            grant();
        }
    };
    // That window taking its lock again, as one back from bfcache does: a request from here on waits for it.
    const hold = (name: string): void => {
        waiting.set(name, waiting.get(name) ?? []);
    };
    dropAll = () => [...waiting.keys()].forEach(drop);
    return { drop, hold };
};

// Web Locks as this window's own realm meets them: its request is granted only once the browser gets to it, which can be
// after anything else this window does, a note to every other window included.
const deferLocks = () => {
    const pending: (() => void)[] = [];
    const request = (_name: string, hold: () => Promise<void>): Promise<void> =>
        new Promise<void>((resolve) => {
            pending.push(() => void hold().then(resolve));
        });
    Object.defineProperty(navigator, `locks`, { value: { request }, configurable: true });
    return { grant: () => pending.splice(0).forEach((grant) => grant()) };
};

// Web Locks present but saying no to every request, as where the site may keep no data.
const refuseLocks = () => {
    Object.defineProperty(navigator, `locks`, {
        value: { request: () => Promise.reject(new DOMException(`refused`, `SecurityError`)) },
        configurable: true,
    });
};

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(1_000_000);
    localStorage.clear();
    posted.length = 0;
});

afterEach(async () => {
    // Ends every test with the arrangement empty, like a fresh window. Locks go first, then the clock runs out fully,
    // so the module's one timer has retired every claim before the next test's.
    dropAll?.();
    await advanceTimersByTimeAsync(10_000);
    jest.useRealTimers();
    unstubAllGlobals();
    jest.restoreAllMocks();
    jest.clearAllMocks();
    Reflect.deleteProperty(navigator, `locks`);
    dropAll = undefined;
});

describe(`a panel nobody floats`, () => {
    it(`is drawn by this window and offers to open one`, () => {
        const surface = createFloatingSurface(`browsers`, size);
        const open = jest.fn((_url: string, _target: string, _features: string) => ({ focus: jest.fn() }) as unknown as Window);
        stubGlobal(`open`, open);

        expect(surface.floats.value).toBe(false);
        expect(surface.here.value).toBe(false);
        expect(surface.shows.value).toBe(true);

        surface.open();

        // A route of the app, not a standalone page: the window boots a copy of the app and renders the panel there.
        expect(open.mock.calls[0]?.[0]).toBe(`/floating/browsers`);
        expect(open.mock.calls[0]?.[2]).toContain(`popup=1`);
    });

    // Null outside the desktop app is the popup blocker's answer, which the caller has to hear to ask for a press.
    it(`says so when the browser refuses the window`, () => {
        const surface = createFloatingSurface(`chat`, size);
        stubGlobal(
            `open`,
            jest.fn(() => null),
        );

        expect(surface.open({ left: 0, top: 0 })).toBe(false);
        expect(surface.floats.value).toBe(false);
    });
});

describe(`a panel floating in another window`, () => {
    // A reload out there says `unloading`, its successor says `booting` at once, spends a page load booting, then claims
    // again as a new realm. The successor can say so a moment before the page it replaces says it is unloading.
    it.each([
        [`in the usual order`, [unloading(`chat`, `w-1`), booting(`chat`)]],
        [`its successor heard first`, [booting(`chat`), unloading(`chat`, `w-1`)]],
    ])(`rides out a reload out there without handing the panel back, %s`, (_how, order) => {
        const surface = createFloatingSurface(`chat`, size);
        const owner = floatingOwner(`chat`);
        const { docked, stop } = watchDocks(surface);
        receiveFloatingNote(here(`chat`, `w-1`));
        jest.advanceTimersByTime(700);
        for (const note of order) {
            receiveFloatingNote(note);
        }

        jest.advanceTimersByTime(2_000);
        expect(surface.shows.value).toBe(false);

        // Younger than the claim it replaces, but live: it holds the panel from its first beat.
        receiveFloatingNote(here(`chat`, `w-2`, 5_000));
        expect(owner.value).toBe(`w-2`);

        for (let beat = 0; beat < 5; beat++) {
            jest.advanceTimersByTime(750);
            receiveFloatingNote(here(`chat`, `w-2`, 5_000));
        }

        expect(surface.shows.value).toBe(false);
        expect(owner.value).toBe(`w-2`);
        expect(docked).not.toHaveBeenCalled();
        stop();
    });

    // A close says `unloading` exactly as a reload does, and then nothing boots at its address: no reason to wait out a
    // reload's hold, which is what kept a closed window's panel away for seconds.
    it(`takes the panel back quietly, within a moment, when that window closed`, () => {
        const surface = createFloatingSurface(`chat`, size);
        const { docked, stop } = watchDocks(surface);
        receiveFloatingNote(here(`chat`, `w-1`));
        receiveFloatingNote(unloading(`chat`, `w-1`));

        // The moment a reload's successor takes to say it is booting.
        jest.advanceTimersByTime(400);
        expect(surface.shows.value).toBe(false);

        jest.advanceTimersByTime(200);

        expect(surface.shows.value).toBe(true);
        // A close is not a dock: the panel is back, and nothing moves the reader to it.
        expect(docked).not.toHaveBeenCalled();
        stop();
    });

    it(`takes the panel back quietly, once its hold has passed, when the window booting there never claims it`, () => {
        const surface = createFloatingSurface(`chat`, size);
        const { docked, stop } = watchDocks(surface);
        receiveFloatingNote(here(`chat`, `w-1`));
        jest.advanceTimersByTime(740);
        receiveFloatingNote(unloading(`chat`, `w-1`));
        receiveFloatingNote(booting(`chat`));

        // Past the deadline w-1's last beat would have set; the hold, taken at the unload, still runs.
        jest.advanceTimersByTime(2_900);
        expect(surface.shows.value).toBe(false);

        jest.advanceTimersByTime(200);

        expect(surface.shows.value).toBe(true);
        expect(docked).not.toHaveBeenCalled();
        stop();
    });

    it(`asks a live window to dock and lands the panel when that window hands it back`, () => {
        const surface = createFloatingSurface(`chat`, size);
        const { docked, stop } = watchDocks(surface);
        receiveFloatingNote(here(`chat`, `w-1`));

        surface.dock();

        expect(posted).toEqual([{ kind: `dock`, panel: `chat` }]);
        expect(surface.shows.value).toBe(false);

        receiveFloatingNote({ kind: `gone`, panel: `chat`, id: `w-1` });

        expect(surface.shows.value).toBe(true);
        expect(docked).toHaveBeenCalledTimes(1);
        stop();
    });

    // An unloading window hears nothing, so every window answers a dock request for it rather than wait out its deadline.
    it(`answers a dock for an unloading window itself, whichever window asked`, () => {
        const surface = createFloatingSurface(`chat`, size);
        const { docked, stop } = watchDocks(surface);
        receiveFloatingNote(here(`chat`, `w-1`));
        receiveFloatingNote(unloading(`chat`, `w-1`));

        surface.dock();

        expect(surface.shows.value).toBe(true);
        expect(docked).toHaveBeenCalledTimes(1);

        receiveFloatingNote(here(`chat`, `w-2`));
        receiveFloatingNote(unloading(`chat`, `w-2`));
        receiveFloatingNote({ kind: `dock`, panel: `chat` });

        expect(surface.shows.value).toBe(true);
        expect(docked).toHaveBeenCalledTimes(2);
        stop();
    });

    // A minimized window is not a closed one: the browser throttles a hidden page's timers, so its beat can go as
    // silent as a killed window's. The lock token is what tells them apart.
    it(`leaves the panel out there while that window is only minimized`, async () => {
        const surface = createFloatingSurface(`chat`, size);
        const locks = stubLocks([`intentic.floating.chat.w-1`]);
        receiveFloatingNote(here(`chat`, `w-1`));

        // Many deadlines' worth of silence with no beat; the realm (lock) is still held, though.
        await advanceTimersByTimeAsync(60_000);

        expect(surface.floats.value).toBe(true);
        expect(surface.shows.value).toBe(false);

        // When that window really goes, the browser drops the lock with it, and this window, queued on it, hears so.
        locks.drop(`intentic.floating.chat.w-1`);
        await advanceTimersByTimeAsync(600);

        expect(surface.shows.value).toBe(true);
    });

    // The browser can drop a reloading window's lock a moment before its `unloading` arrives; that moment must not read
    // as a close, or the panel flashes back here between the two realms.
    it(`hears a reload whose lock dropped before it said it was unloading`, async () => {
        const surface = createFloatingSurface(`chat`, size);
        // The realm the reload boots holds a lock of its own, as every window saying `here` does.
        const locks = stubLocks([`intentic.floating.chat.w-1`, `intentic.floating.chat.w-2`]);
        receiveFloatingNote(here(`chat`, `w-1`));

        locks.drop(`intentic.floating.chat.w-1`);
        await advanceTimersByTimeAsync(100);
        receiveFloatingNote(unloading(`chat`, `w-1`));
        receiveFloatingNote(booting(`chat`));
        await advanceTimersByTimeAsync(2_000);
        expect(surface.shows.value).toBe(false);

        receiveFloatingNote(here(`chat`, `w-2`, 5_000));
        await advanceTimersByTimeAsync(5_000);
        expect([surface.shows.value, floatingOwner(`chat`).value]).toEqual([false, `w-2`]);
    });

    // Back from bfcache, that window lets its lock go and takes it again before saying `here` once more; the moment
    // between must not end the claim, nor leave it with nobody waiting on the lock it took again.
    it(`waits anew on a claim whose window took its lock again`, async () => {
        const surface = createFloatingSurface(`chat`, size);
        const locks = stubLocks([`intentic.floating.chat.w-1`]);
        receiveFloatingNote(here(`chat`, `w-1`));

        locks.drop(`intentic.floating.chat.w-1`);
        locks.hold(`intentic.floating.chat.w-1`);
        receiveFloatingNote(here(`chat`, `w-1`));
        await advanceTimersByTimeAsync(10_000);
        expect(surface.shows.value).toBe(false);

        // When that window really goes, this window, waiting on the lock again, hears so.
        locks.drop(`intentic.floating.chat.w-1`);
        await advanceTimersByTimeAsync(600);
        expect(surface.shows.value).toBe(true);
    });

    // Where there are no Web Locks at all, and where this window is refused them: it cannot see that window's lock, and that window,
    // beating instead, ends its claim by its silence.
    it.each([
        [`has none`, () => undefined],
        [`is refused them`, refuseLocks],
    ])(`ends a claim on its silence where this window %s`, async (_how, locks) => {
        locks();
        const surface = createFloatingSurface(`chat`, size);
        receiveFloatingNote(here(`chat`, `w-1`));
        await advanceTimersByTimeAsync(2_000);
        receiveFloatingNote(here(`chat`, `w-1`));
        await advanceTimersByTimeAsync(2_000);
        expect(surface.shows.value).toBe(false);

        await advanceTimersByTimeAsync(1_000);
        expect(surface.shows.value).toBe(true);
    });

    it(`ignores a farewell from a window that is not the one it is watching`, () => {
        const surface = createFloatingSurface(`chat`, size);
        receiveFloatingNote(here(`chat`, `winner`, 1_000));
        // A loser's stale farewell landing right after the winner's claim; retiring on it would flash the panel back.
        receiveFloatingNote({ kind: `gone`, panel: `chat`, id: `loser` });

        expect(surface.shows.value).toBe(false);
    });
});

describe(`the floating window itself`, () => {
    // The window's own half: claim the panel, beat, and act on what it hears. Held in a scope, since the claim
    // releases with the route component that took it.
    const claim = (panel: `chat` | `terminal`, onDock: () => void, since = 1_000) => {
        jest.setSystemTime(since);
        const scope = effectScope();
        scope.run(() => claimFloating(panel, onDock));
        return () => scope.stop();
    };

    // Every other window queues on the claim's lock the moment it hears `here`. Said before this window holds that lock,
    // a listener's request can reach it first and be granted it, which reads there as this window gone, and the panel
    // is then drawn in both windows. In Chromium the listener usually got there first.
    it(`says it is there only once it holds its lock, back from bfcache too`, () => {
        const locks = deferLocks();
        const release = claim(`chat`, jest.fn());
        receiveFloatingNote({ kind: `roll` });
        expect(posted).toEqual([]);

        locks.grant();
        const said: FloatingNote[] = [{ kind: `here`, panel: `chat`, id: expect.any(String), since: 1_000 }];
        expect(posted).toEqual(said);

        // A trip into bfcache may have taken the lock with it, so the window takes it again before saying anything.
        posted.length = 0;
        window.dispatchEvent(Object.assign(new Event(`pageshow`), { persisted: true }));
        expect(posted).toEqual([]);

        locks.grant();
        expect(posted).toEqual(said);
        release();
    });

    // The window's close would unload it, which says nothing final; the hand-back has to be heard before that.
    const closeAfterHandBack = () =>
        jest.fn(() => {
            expect(posted.filter((note) => note.kind === `gone`)).toHaveLength(1);
            expect(floatingWindowPanel.value).toBeUndefined();
        });

    it(`hands the panel back, then closes, when any window asks it to dock`, () => {
        const close = closeAfterHandBack();
        const release = claim(`chat`, close);

        receiveFloatingNote({ kind: `dock`, panel: `chat` });

        expect(close).toHaveBeenCalledTimes(1);
        release();
        expect(posted.filter((note) => note.kind === `gone`)).toHaveLength(1);
    });

    // A reload, a close and a trip into bfcache all fire pagehide, and only the last comes back as this same realm.
    it(`holds its claim through pagehide, saying only that it is unloading`, () => {
        const release = claim(`chat`, jest.fn());
        const [announced] = posted;
        if (announced?.kind !== `here`) {
            throw new Error(`a claim announces itself before anything else`);
        }

        window.dispatchEvent(new Event(`pagehide`));

        expect(posted.filter((note) => note.kind !== `here`)).toEqual([{ kind: `unloading`, panel: `chat`, id: announced.id }]);
        expect(floatingWindowPanel.value).toBe(`chat`);
        release();
    });

    // Both windows independently reach the same verdict about the same pair, so exactly one of them goes: the younger
    // claim, or on the same millisecond the higher id.
    it.each([
        [`an older claim`, here(`chat`, `older`, 4_000), 5_000, 1],
        [`a younger claim`, here(`chat`, `younger`, 5_000), 4_000, 0],
        [`a claim of the same millisecond with a lower id`, here(`chat`, `00000000-0000-0000-0000-000000000000`, 4_000), 4_000, 1],
    ])(`settles a race with %s`, (_other, note, since, stoodDown) => {
        const onDock = jest.fn();
        const release = claim(`chat`, onDock, since);
        receiveFloatingNote(note);
        expect(onDock).toHaveBeenCalledTimes(stoodDown);
        release();
    });
});

describe(`where the window comes back`, () => {
    it(`reopens on the frame the floating window last reported`, () => {
        const surface = createFloatingSurface(`terminal`, size);
        const open = jest.fn((_url: string, _target: string, _features: string) => ({ focus: jest.fn() }) as unknown as Window);
        stubGlobal(`open`, open);
        // The floating window's own record of where it was, written from its own realm, not measured while closing.
        localStorage.setItem(`intentic.floating.frame.terminal`, `2200,180,900,1100`);

        surface.open();

        expect(open.mock.calls[0]?.[2]).toBe(`popup=1,width=900,height=1100,left=2200,top=180`);
    });

    it(`ignores a frame stranded on a screen that is no longer attached`, () => {
        const surface = createFloatingSurface(`terminal`, size);
        const open = jest.fn((_url: string, _target: string, _features: string) => ({ focus: jest.fn() }) as unknown as Window);
        stubGlobal(`open`, open);
        // One screen, with a frame far off its right edge: unreachable, so the panel opens centred instead.
        Object.defineProperty(window.screen, `isExtended`, { value: false, configurable: true });
        Object.defineProperty(window.screen, `availWidth`, { value: 1440, configurable: true });
        localStorage.setItem(`intentic.floating.frame.terminal`, `4000,100,900,700`);

        surface.open();

        expect(open.mock.calls[0]?.[2]).toContain(`width=800`);
    });
});

// index.html's first script says a popped-out window is booting before any module has loaded, so it cannot import the
// note it speaks. This runs that very script at the addresses a window can boot at, and hands what it says to this
// module the way the channel would.
describe(`the first script of a window booting at a panel's address`, () => {
    const html = readFileSync(join(packageRoot(import.meta.url), `index.html`), `utf8`);
    const script = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script[^>]*>/giu)]
        .map((found) => found[1] ?? ``)
        .find((body) => body.includes(`booting`));

    // What the script posts, and on which channel, run by a window at `pathname`.
    const boot = (pathname: string) => {
        if (script === undefined) {
            throw new Error(`index.html has no script saying a floating window is booting`);
        }
        const said: { channel: string; note: FloatingNote }[] = [];
        class Channel {
            constructor(private readonly name: string) {}
            postMessage(note: FloatingNote): void {
                said.push({ channel: this.name, note });
            }
        }
        // running our own checked-in script, not input
        new Function(`location`, `BroadcastChannel`, script)({ pathname }, Channel);
        return said;
    };

    it(`is heard as a reload, so the page it replaces keeps the panel's place for it`, () => {
        const surface = createFloatingSurface(`chat`, size);
        receiveFloatingNote(here(`chat`, `w-1`));
        receiveFloatingNote(unloading(`chat`, `w-1`));
        for (const { note } of boot(`/floating/chat`)) {
            receiveFloatingNote(note);
        }

        jest.advanceTimersByTime(2_000);

        expect(surface.shows.value).toBe(false);
    });
});
