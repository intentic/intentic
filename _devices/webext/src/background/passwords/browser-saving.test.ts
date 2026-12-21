import { browserSaving, quietBrowserSaving, restoreBrowserSaving } from "./browser-saving.js";

// The browser's own "Save password?" through the optional `privacy` permission: read, held off, and given back.

type Level = "not_controllable" | "controlled_by_other_extensions" | "controllable_by_this_extension" | "controlled_by_this_extension";

interface Setting {
    value: boolean;
    level: Level;
    readonly sets: boolean[];
}

const install = (value: boolean, level: Level): Setting => {
    const setting: Setting = { value, level, sets: [] };
    Object.assign(globalThis, {
        chrome: {
            privacy: {
                services: {
                    passwordSavingEnabled: {
                        get: async () => ({ value: setting.value, levelOfControl: setting.level }),
                        set: async (details: { value: boolean }) => {
                            setting.sets.push(details.value);
                            setting.value = details.value;
                            setting.level = "controlled_by_this_extension";
                        },
                        clear: async () => {
                            setting.value = true;
                            setting.level = "controllable_by_this_extension";
                        },
                    },
                },
            },
        },
    });
    return setting;
};

test("without the permission nothing is read, and nothing can be held off", async () => {
    Object.assign(globalThis, { chrome: {} });
    expect(await browserSaving()).toBe("unknown");
    expect(await quietBrowserSaving()).toBe(false);
    await restoreBrowserSaving();
});

test("held off, then given back to the person's own setting", async () => {
    const setting = install(true, "controllable_by_this_extension");
    expect(await browserSaving()).toBe("asks");
    expect(await quietBrowserSaving()).toBe(true);
    expect(await browserSaving()).toBe("quieted");
    await restoreBrowserSaving();
    expect(setting).toMatchObject({ value: true, level: "controllable_by_this_extension" });
    expect(await browserSaving()).toBe("asks");
});

test("a setting a policy or another extension decides is left alone", async () => {
    const setting = install(true, "controlled_by_other_extensions");
    expect(await browserSaving()).toBe("managed");
    expect(await quietBrowserSaving()).toBe(false);
    expect(setting.sets).toEqual([]);
    install(false, "not_controllable");
    expect(await browserSaving()).toBe("off");
});

test("turned off by the person themselves reads as off, and giving back leaves it so", async () => {
    const setting = install(false, "controllable_by_this_extension");
    expect(await browserSaving()).toBe("off");
    await restoreBrowserSaving();
    expect(setting.value).toBe(false);
});
