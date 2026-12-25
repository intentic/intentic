import { siteOf } from "../settings.js";
import { disguiseMachine } from "./machine.js";
import { apply, kindOf, Patches } from "./patches.js";
import { disguisePictures } from "./picture.js";
import { disguiseSound } from "./sound.js";
import { digest, domainOf } from "./seed.js";

/** What the app hands over with the script (`blocker/disguise.rs`). */
export interface Given {
    /** For a site nothing was said of. */
    readonly on: boolean;
    /** The others, by host without `www.`. */
    readonly sites: Readonly<Record<string, boolean>>;
    /** The browser's own, new each time it starts. */
    readonly secret: string;
    /** What this script knows itself by. */
    readonly word: string;
    /** The host of the page a worker works for, which it cannot tell; none in a page. */
    readonly page?: string;
}

const hostHere = (): string => {
    const { hostname, origin } = globalThis.location;
    if (hostname !== `` || !URL.canParse(origin)) {
        return hostname;
    }
    return new URL(origin).hostname;
};

/**
 * The page is told that its reader does not want to be sold, and sees a computer like many others. Where this ran before,
 * in this window or with other settings, that is taken back first: a frame takes over the window of the empty page before
 * it, and a tab is given the script anew when something is chosen.
 */
export const disguise = (given: Given): void => {
    const navigator = kindOf(`Navigator`) ?? kindOf(`WorkerNavigator`);
    const cores = navigator === undefined ? undefined : Object.getOwnPropertyDescriptor(navigator, `hardwareConcurrency`)?.get;
    try {
        // The real one takes no word: it throws. Another run's `Patches` are of a class of its own.
        const last = cores === undefined ? undefined : apply(cores, given.word, []);
        last?.undo();
    } catch {
        // allow(silent-catch): nothing ran here before.
    }
    const site = given.page ?? siteOf({ hostname: hostHere(), ancestorOrigins: (globalThis.location as Partial<Location>).ancestorOrigins });
    if (site === `` || !(given.sites[site.replace(/^www\./, ``)] ?? given.on)) {
        return;
    }
    let made: Uint32Array | undefined;
    const seed = (): Uint32Array => (made ??= digest(`${given.secret}\n${domainOf(site)}`));
    const patches = new Patches();
    disguisePictures(patches, seed);
    disguiseSound(patches, seed);
    disguiseMachine(patches, seed);
    // Last, so it is over the one that counts them.
    patches.ask(navigator, `hardwareConcurrency`, (real, self, args) => (self === given.word ? patches : apply(real, self, args)));
    patches.add(navigator, `globalPrivacyControl`, () => true);
};
