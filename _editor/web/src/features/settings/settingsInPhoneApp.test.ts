// The account's settings inside the Android app: what the app draws or decides itself has no row, and no answer in the
// search, on a page that could change nothing about it.
const realNativeApp = await import(`../../app/environments/nativeApp`);
let setsLanguage = true;
jest.doMock(`../../app/environments/nativeApp`, () => ({ ...realNativeApp, embedded: () => true, nativeSetsLanguage: () => setsLanguage }));
const { settingsSections } = await import(`./settingsNav`);
const { SETTINGS_CARDS } = await import(`./settingsIndex`);

const READER = { phone: true, maker: false, canShip: false, app: false };
const answers = (): readonly string[] => SETTINGS_CARDS.filter((card) => card.shown?.(READER) ?? true).map((card) => card.id);

it(`leaves out dictation, which the app hears in a box of its own, and calls the section by what is left`, () => {
    const notifications = settingsSections(false, true, false).find((section) => section.slug === `notifications`);
    expect(notifications?.within).toBeUndefined();
    expect(notifications?.label).toBe(`Notifications`);
    expect(answers()).not.toContain(`voice-send`);
});

it(`answers a search with the look the app wears, and not with what only a browser's page draws`, () => {
    expect(answers()).toEqual(expect.arrayContaining([`language`, `theme`, `changes-list`]));
    for (const id of [`wallpaper`, `text-size`, `tool-calls`]) {
        expect(answers()).not.toContain(id);
    }
    setsLanguage = false;
    expect(answers()).not.toContain(`language`);
});
