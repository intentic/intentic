import type { PhoneFacts } from "@intentic/sandbox-contract/schemas/phone";
import type { PhoneApps, PhoneSignal } from "@intentic/sandbox-contract/schemas/phone-rules";

// WHAT AN APP IS CALLED. A rule names an app by its package, which nobody reads: the name comes from the phone itself (the
// apps on its facts, and every signal that carried one), then from this short table of apps found on most phones, and only
// then is it the package as it stands.

/** An app a rule may be about. */
export interface PhoneApp {
    readonly package: string;
    readonly label: string;
}

/** Apps found on most phones, for a rule written before any phone has said what it holds (an organisation's, a new phone's). */
export const COMMON_PHONE_APPS: readonly PhoneApp[] = [
    { package: `com.google.android.youtube`, label: `YouTube` },
    { package: `com.instagram.android`, label: `Instagram` },
    { package: `com.zhiliaoapp.musically`, label: `TikTok` },
    { package: `com.facebook.katana`, label: `Facebook` },
    { package: `com.facebook.orca`, label: `Messenger` },
    { package: `com.whatsapp`, label: `WhatsApp` },
    { package: `com.snapchat.android`, label: `Snapchat` },
    { package: `com.twitter.android`, label: `X` },
    { package: `com.instagram.barcelona`, label: `Threads` },
    { package: `com.reddit.frontpage`, label: `Reddit` },
    { package: `com.discord`, label: `Discord` },
    { package: `org.telegram.messenger`, label: `Telegram` },
    { package: `com.pinterest`, label: `Pinterest` },
    { package: `com.linkedin.android`, label: `LinkedIn` },
    { package: `tv.twitch.android.app`, label: `Twitch` },
    { package: `com.netflix.mediaclient`, label: `Netflix` },
    { package: `com.spotify.music`, label: `Spotify` },
    { package: `com.android.chrome`, label: `Chrome` },
    { package: `org.mozilla.firefox`, label: `Firefox` },
    { package: `com.google.android.gm`, label: `Gmail` },
    { package: `com.google.android.apps.maps`, label: `Google Maps` },
    { package: `com.android.vending`, label: `Google Play` },
    { package: `com.roblox.client`, label: `Roblox` },
    { package: `com.mojang.minecraftpe`, label: `Minecraft` },
    { package: `com.supercell.brawlstars`, label: `Brawl Stars` },
];

const COMMON_LABELS: ReadonlyMap<string, string> = new Map(COMMON_PHONE_APPS.map((app) => [app.package, app.label]));

export type AppName = (name: string) => string;

/** The apps a phone has named so far, by its facts and by what it reported, each once and in the order of their names. */
export const toldApps = (facts: PhoneFacts | undefined, signals: readonly PhoneSignal[]): PhoneApp[] => {
    const told = new Map<string, string>();
    const say = (name: string | undefined, label: string | undefined): void => {
        if (name !== undefined && label !== undefined && label !== `` && label !== name) {
            told.set(name, label);
        }
    };
    // Oldest first, so an app renamed since is called what it was called last.
    for (const signal of [...signals].reverse()) {
        for (const use of signal.usage ?? []) {
            say(use.package, use.label);
        }
        say(signal.package, signal.label);
    }
    for (const app of facts?.apps ?? []) {
        say(app.package, app.label);
    }
    return [...told].map(([name, label]) => ({ package: name, label })).sort((left, right) => left.label.localeCompare(right.label));
};

/** The name of each app, by its package: the phone's own word first, then the common one, then the package itself. */
export const appNames = (told: readonly PhoneApp[]): AppName => {
    const labels = new Map(told.map((app) => [app.package, app.label]));
    return (name) => labels.get(name) ?? COMMON_LABELS.get(name) ?? name;
};

/** The packages a choice of apps names, whichever way round it names them. */
export const namedApps = (apps: PhoneApps): readonly string[] => (`only` in apps ? apps.only : apps.except);

const PACKAGE = /^[a-z][\w]*(\.[a-z_][\w]*)+$/i;

/** A package name typed by hand, or nothing while what is typed cannot be one. */
export const typedPackage = (typed: string): string | undefined => {
    const name = typed.trim();
    return name.length <= 255 && PACKAGE.test(name) ? name : undefined;
};
