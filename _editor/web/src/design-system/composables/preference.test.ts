import "@intentic/testing/dom";
import {
    adoptPreference,
    boolPreference,
    choosePreference,
    definePreference,
    enumPreference,
    holdPreferenceWrites,
    numberPreference,
    onPreferenceWrite,
    type PreferenceNote,
    receivePreferenceChange,
} from "@intentic/ui/preference";

// Pins the defect this primitive exists for: a popped-out panel is a whole other window with its own modules and
// `<html>`, so a setting change on one window used to repaint only that window. There was no shared "account
// preference": each composable owned its own read, write and apply, and cross-window propagation had been solved once,
// by hand, for one key.
//
// Tests speak in the two things that cross a window boundary: a note arriving (`receivePreferenceChange`, the same seam
// the channel and the browser's `storage` event both use), and a choice made here, which must persist but must not be
// re-persisted when it was somebody else's choice being adopted (since `read` normalizes, and echoing a reading back
// would overwrite the value a window was just given).

beforeEach(() => {
    localStorage.clear();
});

describe(`a change made in another window`, () => {
    it(`is adopted rather than written back, so this window cannot overwrite what it was told`, () => {
        // The clamp stands in for every `read` that normalizes, such as a column width bounded by this window's own
        // viewport. A window that echoed its reading back would ratchet a wide window's column down to fit a screen it
        // isn't on.
        const width = definePreference<number>({
            key: `ui-width`,
            read: (raw) => Math.min(400, Number.parseInt(raw ?? `400`, 10)),
            write: String,
        });

        receivePreferenceChange({ key: `ui-width`, raw: `2000` });

        expect(width.value).toBe(400); // This window shows what it can hold…
        expect(localStorage.getItem(`ui-width`)).toBeNull(); // …and did not write its own reading over the stored value.
    });

    it(`takes every preference back to what it reads with nothing stored, when the whole store went`, () => {
        localStorage.setItem(`ui-skin`, `sanctum`);
        localStorage.setItem(`ui-text-size`, `large`);
        const skin = definePreference<string>({ key: `ui-skin`, read: (raw) => raw ?? `none`, write: (value) => value });
        const textSize = definePreference<string>({ key: `ui-text-size`, read: (raw) => raw ?? `compact`, write: (value) => value });

        // What `localStorage.clear()` reports, and what the self-heal path produces.
        receivePreferenceChange({ key: null, raw: null });

        expect(skin.value).toBe(`none`);
        expect(textSize.value).toBe(`compact`);
    });
});

// The account keeps a copy of some preferences (web's app/accountPreferences.ts). Its value arrives from outside every
// window, so it must land as another window's change does and reach the other windows too, and the account must hear
// only the choices made here: one it was handed back would have gone through this window's `read`.
describe(`a value kept beyond this browser`, () => {
    it(`is worn, stored, and told to the other windows`, async () => {
        const applied: string[] = [];
        const wallpaper = definePreference<string>({
            key: `ui-wallpaper`,
            read: (raw) => raw ?? `mist`,
            write: (value) => value,
            apply: (v) => applied.push(v),
        });
        const another = new BroadcastChannel(`intentic.preferences`);
        const told = new Promise<PreferenceNote>((resolve) => {
            another.addEventListener(`message`, (event: MessageEvent<PreferenceNote>) => {
                if (event.data.key === `ui-wallpaper`) {
                    resolve(event.data);
                }
            });
        });

        adoptPreference(`ui-wallpaper`, `valley`);

        expect(wallpaper.value).toBe(`valley`);
        expect(applied).toEqual([`mist`, `valley`]);
        expect(localStorage.getItem(`ui-wallpaper`)).toBe(`valley`);
        expect(await told).toEqual({ key: `ui-wallpaper`, raw: `valley` });
        another.close();
    });

    it(`is never heard as a choice made here, and a choice made here always is`, () => {
        const heard: (readonly [string, string | null])[] = [];
        const stop = onPreferenceWrite((key, raw) => heard.push([key, raw]));
        const motion = definePreference<string>({
            key: `ui-motion`,
            read: (raw) => raw ?? `system`,
            write: (value) => (value === `system` ? null : value),
        });

        adoptPreference(`ui-motion`, `off`);
        receivePreferenceChange({ key: `ui-motion`, raw: `on` });
        receivePreferenceChange({ key: null, raw: null });
        expect(heard).toEqual([]);

        motion.value = `off`;
        // `system` is stored as nothing: the account hears the removal as one.
        motion.value = `system`;
        stop();
        motion.value = `on`;

        expect(heard).toEqual([
            [`ui-motion`, `off`],
            [`ui-motion`, null],
        ]);
    });
});

// A value from outside this window that is still the reader's choice: one made in the desktop app's window on a folder,
// whose page reaches no account, handed to the workspace's page to keep (app/preferences/desktopPreferences.ts).
describe(`a choice made elsewhere, taken as made here`, () => {
    it(`is worn, stored, told to the other windows, and heard as a choice`, async () => {
        const heard: (readonly [string, string | null])[] = [];
        const stop = onPreferenceWrite((key, raw) => heard.push([key, raw]));
        const another = new BroadcastChannel(`intentic.preferences`);
        const told = new Promise<PreferenceNote>((resolve) => {
            another.addEventListener(`message`, (event: MessageEvent<PreferenceNote>) => resolve(event.data), { once: true });
        });
        const rail = definePreference<string>({ key: `ui-rail-chosen`, read: (raw) => raw ?? `compact`, write: (value) => value });

        choosePreference(`ui-rail-chosen`, `comfortable`);
        stop();

        expect(rail.value).toBe(`comfortable`);
        expect(localStorage.getItem(`ui-rail-chosen`)).toBe(`comfortable`);
        expect(heard).toEqual([[`ui-rail-chosen`, `comfortable`]]);
        expect(await told).toEqual({ key: `ui-rail-chosen`, raw: `comfortable` });
        another.close();
    });
});

// A drag of a resize handle holds writes (resizeGesture.ts): a width it passes through on every frame used to be stored,
// broadcast to every other window and handed to the account each time.
describe(`a choice made while writes are held`, () => {
    it(`is worn at once, and stored, told and heard once, as it stands when the hold lets go`, () => {
        const applied: number[] = [];
        const writes: (string | null)[] = [];
        const stop = onPreferenceWrite((key, raw) => key === `ui-held-width` && writes.push(raw));
        const width = definePreference<number>({
            key: `ui-held-width`,
            read: (raw) => Number(raw ?? 300),
            write: String,
            apply: (v) => applied.push(v),
        });

        const release = holdPreferenceWrites();
        width.value = 310;
        width.value = 320;
        width.value = 330;
        expect(applied).toEqual([300, 310, 320, 330]);
        expect(localStorage.getItem(`ui-held-width`)).toBeNull();
        expect(writes).toEqual([]);

        release();
        release();
        stop();
        expect(localStorage.getItem(`ui-held-width`)).toBe(`330`);
        expect(writes).toEqual([`330`]);
    });

    it(`gives way to what another window says meanwhile, which is never told back as this window's`, () => {
        const writes: (string | null)[] = [];
        const stop = onPreferenceWrite((key, raw) => key === `ui-held-skin` && writes.push(raw));
        const skin = definePreference<string>({ key: `ui-held-skin`, read: (raw) => raw ?? `none`, write: (value) => value });

        const release = holdPreferenceWrites();
        skin.value = `silver`;
        receivePreferenceChange({ key: `ui-held-skin`, raw: `sanctum` });
        release();
        stop();

        expect(skin.value).toBe(`sanctum`);
        expect(writes).toEqual([]);
    });
});

describe(`storage that is not there at all`, () => {
    it(`still holds the reader's choice for the life of the window`, () => {
        // Private mode / disabled site data, where merely touching the store throws.
        const boom = (): never => {
            throw new Error(`site data is off`);
        };
        jest.spyOn(Storage.prototype, `getItem`).mockImplementation(boom);
        jest.spyOn(Storage.prototype, `setItem`).mockImplementation(boom);

        const size = definePreference<string>({ key: `ui-size`, read: (raw) => raw ?? `compact`, write: (value) => value });
        size.value = `large`;

        expect(size.value).toBe(`large`);
        jest.restoreAllMocks();
    });
});

// The shapes nearly every preference takes: what a stored string means, said once in the kit instead of per caller.
describe(`the shaped preferences`, () => {
    it(`an on/off reads its fallback only while unset, and only the exact 1 it writes as on`, () => {
        expect([boolPreference(`ui-b-unset`).value, boolPreference(`ui-b-unset-on`, true).value]).toEqual([false, true]);
        localStorage.setItem(`ui-b-off`, `0`);
        localStorage.setItem(`ui-b-junk`, `yes`);
        expect([boolPreference(`ui-b-off`, true).value, boolPreference(`ui-b-junk`, true).value]).toEqual([false, false]);
        const on = boolPreference(`ui-b-write`);
        on.value = true;
        expect(localStorage.getItem(`ui-b-write`)).toBe(`1`);
    });

    it(`a choice reads anything it does not list as its fallback`, () => {
        localStorage.setItem(`ui-e`, `middle`);
        expect(enumPreference(`ui-e`, [`left`, `right`] as const, `left`).value).toBe(`left`);
        localStorage.setItem(`ui-e`, `right`);
        expect(enumPreference(`ui-e`, [`left`, `right`] as const, `left`).value).toBe(`right`);
    });

    it(`a number is clamped on reading, falls back when unreadable, and is not written back clamped`, () => {
        const clamp = (px: number): number => Math.min(px, 500);
        localStorage.setItem(`ui-n`, `900`);
        expect(numberPreference(`ui-n`, clamp, () => 300).value).toBe(500);
        expect(localStorage.getItem(`ui-n`)).toBe(`900`);
        localStorage.setItem(`ui-n`, `wide`);
        expect(numberPreference(`ui-n`, clamp, () => 300).value).toBe(300);
    });
});
