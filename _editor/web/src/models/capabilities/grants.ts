import { t } from "@intentic/ui/i18n";
import type { IconName } from "@intentic/ui/icons";

// What a device, a browser or a phone tile lets the agent do, as effects.ts lists it: English phrases, since the
// daemon and the agents read the same effects. These are the screen's words for them, filed under the package's
// phrase; a phrase with no entry (one the package gains later) is shown as the package spells it. grants.test.ts
// holds every phrase effects.ts can produce to an entry here.
const GRANT_WORDS: ReadonlyMap<string, () => string> = new Map([
    [`run commands`, () => t(`capabilities.grants.runCommands`)],
    [`read files`, () => t(`capabilities.grants.readFiles`)],
    [`write and trash files`, () => t(`capabilities.grants.writeAndTrashFiles`)],
    [`capture the screen`, () => t(`capabilities.grants.captureScreen`)],
    [`use the mouse and keyboard`, () => t(`capabilities.grants.useMouseAndKeyboard`)],
    [`start and stop its sandboxes`, () => t(`capabilities.grants.startAndStopSandboxes`)],
    [`read the pages you allow`, () => t(`capabilities.grants.readPagesYouAllow`)],
    [`click and type on them`, () => t(`capabilities.grants.clickAndType`)],
    [`take screenshots`, () => t(`capabilities.grants.takeScreenshots`)],
    [`hand a site's session to this sandbox`, () => t(`capabilities.grants.handSession`)],
    [`run scripts it writes on the sites you allow`, () => t(`capabilities.grants.runScripts`)],
    [`see the screen`, () => t(`capabilities.grants.seeScreen`)],
    [`tap, swipe and type in the apps you allow`, () => t(`capabilities.grants.tapSwipeType`)],
    [`read the folders you pick`, () => t(`capabilities.grants.readFoldersYouPick`)],
    [`change files in them`, () => t(`capabilities.grants.changeFilesInThem`)],
    [`read notifications`, () => t(`capabilities.grants.readNotifications`)],
    [`open apps and links`, () => t(`capabilities.grants.openAppsAndLinks`)],
    [`install apps it builds and read their logs`, () => t(`capabilities.grants.installAppsItBuilds`)],
]);

/** One grant in the reader's language. */
export const grantWords = (phrase: string): string => GRANT_WORDS.get(phrase)?.() ?? phrase;

/** A tile's grants as one run of words, for "Lets the agent …" and "Once connected, the agent may: …". */
export const grantList = (grants: readonly string[]): string => grants.map(grantWords).join(`, `);

/** One grant drawn as a chip: its glyph and a word or two, lit while it is granted and dim while it is not. */
export interface GrantChip {
    readonly key: string;
    readonly icon: IconName;
    readonly word: string;
    readonly on: boolean;
}

// A phone's switches, in its form's order, each found by the phrase effects.ts grants it with. All seven are drawn
// whatever is on, so two phones read alike and an off switch is seen to be off rather than missing.
const PHONE_CHIPS = [
    { key: `screen`, phrase: `see the screen`, icon: `screen`, word: () => t(`capabilities.phoneGrant.screen`) },
    { key: `control`, phrase: `tap, swipe and type in the apps you allow`, icon: `pointer`, word: () => t(`capabilities.phoneGrant.control`) },
    { key: `files`, phrase: `read the folders you pick`, icon: `folder`, word: () => t(`capabilities.phoneGrant.files`) },
    { key: `write`, phrase: `change files in them`, icon: `pencil`, word: () => t(`capabilities.phoneGrant.write`) },
    { key: `notifications`, phrase: `read notifications`, icon: `bell`, word: () => t(`capabilities.phoneGrant.notifications`) },
    { key: `apps`, phrase: `open apps and links`, icon: `external-link`, word: () => t(`capabilities.phoneGrant.apps`) },
    { key: `debug`, phrase: `install apps it builds and read their logs`, icon: `download`, word: () => t(`capabilities.phoneGrant.debug`) },
] as const satisfies readonly { key: string; phrase: string; icon: IconName; word: () => string }[];

/** A phone's grants, as effects.ts lists them, as its seven chips. */
export const phoneGrantChips = (grants: readonly string[]): GrantChip[] =>
    PHONE_CHIPS.map((chip) => ({ key: chip.key, icon: chip.icon, word: chip.word(), on: grants.includes(chip.phrase) }));
