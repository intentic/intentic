import { readFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";

const here = (path: string): string => readFileSync(join(packageRoot(import.meta.url), path), `utf8`);

// A command left out of a window's list is refused by the app with no word on screen, and no dev server refuses any.
it(`may call from the browser's own window every command its page calls`, () => {
    const called = [...here(`src/browser/browserHost.ts`).matchAll(/`(browser_[a-z_]+)`/gu)].map(
        ([, name = ``]) => `allow-${name.replaceAll(`_`, `-`)}`,
    );
    // SAFETY: the app's own file, whose build refuses it in another shape.
    const { permissions } = JSON.parse(here(`src-tauri/capabilities/browser.json`)) as { permissions: readonly string[] };
    expect(called.length).toBeGreaterThan(40);
    expect(called.filter((name) => !permissions.includes(name))).toEqual([]);
});

// The panels under the signs are drawn over the browser's page and over This computer alike (src/systemPanel).
it(`may call from both pages that draw the strip what the panels under its signs call`, () => {
    const called = [
        ...[`Status`, `Update`, `Reboot`, `Shutdown`].map((verb) => [`src/desktopOs.ts`, `os${verb}`] as const),
        ...`PowerState PowerRest PowerSleep NetworkStatus WifiList WifiConnect WifiForget WifiRadio SoundStatus SoundSet SoundOutputs SoundOutput BrightnessStatus BrightnessSet`
            .split(` `)
            .map((verb) => [`src/osSettings.ts`, `os${verb}`] as const),
        ...[`Status`, `Switch`, `Look`, `LookEnd`, `Pair`, `PairNext`, `PairStop`, `Connect`, `Disconnect`, `Forget`].map(
            (verb) => [`src/osSettings.ts`, `osBluetooth${verb}`] as const,
        ),
    ].map(([file, verb]) => {
        const command = new RegExp(`export const ${verb} = [\\s\\S]*?\\(\`(os_[a-z_]+)\``, `u`).exec(here(file))?.[1];
        return `allow-${command?.replaceAll(`_`, `-`)}`;
    });
    for (const window of [`browser`, `local`]) {
        // SAFETY: as above.
        const { permissions } = JSON.parse(here(`src-tauri/capabilities/${window}.json`)) as { permissions: readonly string[] };
        expect(called.filter((name) => !permissions.includes(name))).toEqual([]);
    }
});
