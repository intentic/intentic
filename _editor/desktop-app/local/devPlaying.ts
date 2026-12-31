import type { InvokeArgs } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import type { LocalBrowserPlay, LocalBrowserPlaying } from "@intentic/web/local-host";

/* WHAT PLAYS IN THE TABS, STOOD IN FOR ON A DEV SERVER (src-tauri/src/browser/playing.rs): `?playing` has a track of a music
   service's in the first site's tab and a talk that was stopped in another window's; `?playing=radio` a broadcast, which has no end
   and nothing after it, `?playing=private` something in a private tab, `?playing=broke` a track its site gave up in the middle. */

const TRACKS = [
    { title: `Harbour Lights`, artist: `The Tidewater Trio`, length: 214, hue: 18 },
    { title: `Every Lamp Along the Long Breakwater Is Lit Again Tonight`, artist: `Marta Quay & the Night Ferries`, length: 341, hue: 205 },
    { title: `Slack Water`, artist: `Pier 9`, length: 168, hue: 140 },
] as const;
const cover = (hue: number): string =>
    `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="hsl(${hue} 45% 32%)"/><circle cx="62" cy="36" r="20" fill="hsl(${hue + 28} 80% 68%)"/><path d="M0 70q24-14 48 0t48 0v26H0Z" fill="hsl(${hue} 50% 18%)"/></svg>`)}`;

const asked = new URLSearchParams(location.search).get(`playing`);
let at = 0;
let playing: LocalBrowserPlaying[] = [];
const track = (id: number): LocalBrowserPlaying => {
    const { title, artist, length, hue } = TRACKS[at] ?? TRACKS[0];
    const base = { id, going: true, at: 0, since: Date.now(), rate: 1, muted: false };
    if (asked === `private`) {
        return { ...base, private: true, can: [`seek`], length };
    }
    if (asked === `broke`) {
        return { ...base, title, artist, length, art: cover(hue), site: `music.youtube.com`, going: false, broke: true, at: 46, can: [`next`] };
    }
    return asked === `radio`
        ? { ...base, title: `Night Watch`, site: `radio.example`, can: [] }
        : { ...base, title, artist, length, art: cover(hue), site: `music.youtube.com`, can: [`previous`, `next`, `seek`] };
};

const tell = (): void => void emit(`browser://playing`, playing);
/** Tab `id` has it, from the first time it is asked for. */
export const beginPlaying = (id: number): void => {
    if (asked === null || playing.length > 0) {
        return;
    }
    const talk = { id: 9001, going: false, title: `Tides, explained`, site: `youtube.com`, at: 754, since: Date.now(), length: 2710, rate: 1, muted: false };
    playing = [{ ...track(id), at: asked === `` ? 71 : asked === `broke` ? 46 : 0 }, ...(asked === `` ? [{ ...talk, can: [`seek`] as const }] : [])];
    tell();
};
const farOf = (one: LocalBrowserPlaying): number => (one.going ? one.at + (Date.now() - one.since) / 1000 : one.at);
const does = (id: number, act: LocalBrowserPlay): void => {
    playing = playing.map((one) => {
        if (one.id !== id) {
            return one;
        }
        const here = { ...one, at: farOf(one), since: Date.now() };
        switch (act.do) {
            case `play`:
            case `pause`:
                return { ...here, going: act.do === `play` };
            case `seek`:
                return { ...here, at: act.to };
            case `mute`:
                return { ...here, muted: act.on };
            case `next`:
            case `previous`:
                at = (at + (act.do === `next` ? 1 : TRACKS.length - 1)) % TRACKS.length;
                return track(id);
        }
    });
    playing = [...playing.filter((one) => one.going), ...playing.filter((one) => !one.going)];
    tell();
};

export const playingVerbs = (args: InvokeArgs | undefined): Readonly<Record<string, () => unknown>> => {
    // SAFETY: the dev server's own calls, each made by src/browser/browserHost.ts with exactly these fields.
    const { id, does: act } = (args ?? {}) as { readonly id: number; readonly does: LocalBrowserPlay };
    return { browser_playing: () => playing, browser_play: () => does(id, act) };
};
