import { page, toHome } from "../../lib/routes/links";
import { settingsDestinations, settingsGroups, settingsPartHosts, settingsPartPath, settingsSections } from "./settingsNav";

// Which sections the settings index offers: a plan only where the platform sells one, nothing about a keyboard (or the
// wake word, which only a desktop-sized window listens for) on a phone, and nothing about a sandbox in a desktop window
// on a folder, which has none. Rows stand under three headings, and a page too small for a row of its own is drawn at
// the foot of the section it belongs with.

const slugs = (planOffered: boolean, phone?: boolean, noSandbox = false): readonly string[] =>
    settingsSections(planOffered, phone, noSandbox).map((section) => section.slug);

const parts = (planOffered: boolean, phone?: boolean, noSandbox = false): readonly string[] =>
    settingsSections(planOffered, phone, noSandbox).flatMap((section) => (section.within ?? []).map((part) => `${section.slug}#${part.slug}`));

it(`offers every section on a desktop where a plan is sold, account first, then preferences, then a developer's tools`, () => {
    expect(slugs(true)).toEqual([`profile`, `billing`, `organisation`, `access`, `data`, `projects`, `appearance`, `notifications`, `keybindings`, `tokens`]);
    expect(settingsGroups(settingsSections(true, false, false)).map((group) => [group.key, group.sections.map((section) => section.slug)])).toEqual([
        [`account`, [`profile`, `billing`, `organisation`, `access`, `data`, `projects`]],
        [`preferences`, [`appearance`, `notifications`, `keybindings`]],
        [`developer`, [`tokens`]],
    ]);
});

it(`draws dictation and the wake word under Notifications and gives privacy its own page`, () => {
    expect(parts(true)).toEqual([`notifications#dictation`, `notifications#voice`]);
});

it(`leaves billing out where no plan is sold`, () => {
    expect(slugs(false)).toEqual([`profile`, `organisation`, `access`, `data`, `projects`, `appearance`, `notifications`, `keybindings`, `tokens`]);
});

it(`leaves keybindings and the wake word out of a phone's index, but keeps dictation, which a phone's composer does too`, () => {
    expect(slugs(true, true)).toEqual([`profile`, `billing`, `organisation`, `access`, `data`, `projects`, `appearance`, `notifications`, `tokens`]);
    expect(parts(true, true)).toEqual([`notifications#dictation`]);
    const phone = settingsSections(true, true, false).find((section) => section.slug === `notifications`);
    expect(phone?.label).toBe(`Notifications & voice`);
});

it(`leaves notifications, the wake word, project claims and the access map out of a window with no sandbox to push them, hear it or draw`, () => {
    expect(slugs(true, false, true)).toEqual([`profile`, `billing`, `organisation`, `data`, `appearance`, `keybindings`, `tokens`]);
    expect(parts(true, false, true)).toEqual([]);
});

it(`asks the window itself whether it has a sandbox when not told`, () => {
    expect(settingsSections(false).map((section) => section.slug)).toEqual([`profile`, `organisation`, `access`, `data`, `projects`, `appearance`, `notifications`, `keybindings`, `tokens`]);
});

// A reader who does not write code is not shown the developer's tools in the index; a developer's index is unchanged.
it(`leaves the tokens out of a non-coder's index, and their heading with them, but keeps the shortcuts`, () => {
    // An organisation's console is an office administrator's, not a developer's, so it stays; so does the wake word, and
    // so do the keyboard shortcuts, which every keyboard user reads.
    const plain = settingsSections(true, false, false, true);
    expect(plain.map((section) => section.slug)).toEqual([`profile`, `billing`, `organisation`, `access`, `data`, `projects`, `appearance`, `notifications`, `keybindings`]);
    expect(settingsGroups(plain).map((group) => group.key)).toEqual([`account`, `preferences`]);
    expect(settingsSections(true, false, false).map((section) => section.slug)).toContain(`tokens`);
});

// Voice keeps its old address and palette name while drawn under Notifications. No route is on screen here, so each
// address is the account's settings in Home's frame, which need no sandbox.
it(`sends a part's old address and its name to its anchor on the section it is drawn on`, () => {
    const data = toHome(undefined, page.account(`data`));
    const voice = toHome(undefined, page.account(`notifications`, { hash: `voice` }));
    expect(settingsPartHosts()).toEqual([
        { part: `dictation`, host: `notifications` },
        { part: `voice`, host: `notifications` },
    ]);
    expect(settingsDestinations(true).find((place) => place.slug === `data`)?.path).toBe(data);
    expect(settingsDestinations(true).find((place) => place.slug === `profile`)?.path).toBe(toHome(undefined, page.account()));
    expect(settingsPartPath(`voice`)).toBe(voice);
    expect(settingsDestinations(true).map((place) => place.path)).toEqual(expect.arrayContaining([data, voice]));
});
