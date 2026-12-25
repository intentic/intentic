import { readFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";

const here = (path: string): string => readFileSync(join(packageRoot(import.meta.url), path), `utf8`);

// A command left out of a window's list is refused by the app with no word on screen, and no dev server refuses any.
it(`may call from the browser's own window every command its page calls`, () => {
    const called = [...here(`src/browser/browserHost.ts`).matchAll(/`(browser_[a-z_]+)`/gu)].map(([, name = ``]) => `allow-${name.replaceAll(`_`, `-`)}`);
    // SAFETY: the app's own file, whose build refuses it in another shape.
    const { permissions } = JSON.parse(here(`src-tauri/capabilities/browser.json`)) as { permissions: readonly string[] };
    expect(called.length).toBeGreaterThan(40);
    expect(called.filter((name) => !permissions.includes(name))).toEqual([]);
});
