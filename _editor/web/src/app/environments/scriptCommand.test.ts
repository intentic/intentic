import { existsSync } from "node:fs";
import { join } from "node:path";
import { repoRoot as findRepoRoot } from "@intentic/constants/node";
import type { WebEnvironment } from "./environment";

// environment.ts reads `window.env` once, at import; this is the same object under the same name, and the module
// under test reads `production` through it on every call, so a case sets the mode it wants here.
const environment: WebEnvironment = {
    production: false,
    api: { url: `` },
    auth: { googleClientId: `` },
    analytics: { posthogKey: ``, posthogHost: `` },
    afterSignOut: ``,
};
jest.doMock("./environment", () => ({ environment }));

const { SCRIPT_PATHS, bashCommand, oneLiner, psCommand, scriptSource } = await import("./scriptCommand");

// The delivery preference is a dev-only knob the cases below set for themselves; `checkout` is what an empty store
// reads as.
const load = (production: boolean): void => {
    environment.production = production;
    scriptSource.value = `checkout`;
};

// Commands a reader pastes into a shell. A dev build runs the checkout's script by path, unless its developer asks for the
// published form, to paste on a machine without the checkout; a deployed build only ever has the published one.
test.each([
    [`a dev build`, false, `checkout`, false],
    [`a dev build asked for the published form`, false, `published`, true],
    [`a deployed build`, true, `checkout`, true],
] as const)("%s", (_build, production, source, published) => {
    load(production);
    scriptSource.value = source;
    // `irm | iex` cannot forward parameters, so a script with arguments is invoked as a scriptblock.
    expect([
        bashCommand(`cleanup`, `sudo `, ``),
        psCommand(`devicePs1`, `$env:PAIR_TOKEN='t'; `),
        psCommand(`cleanupPs1`, ``, `-Slug sandbox-abc123 -Yes`),
    ]).toEqual(
        published
            ? [
                  `curl -fsSL https://intentic.dev/cleanup | sudo sh`,
                  `$env:PAIR_TOKEN='t'; irm https://intentic.dev/device.ps1 | iex`,
                  `& ([scriptblock]::Create((irm https://intentic.dev/cleanup.ps1))) -Slug sandbox-abc123 -Yes`,
              ]
            : [
                  `sudo sh _site/site/public/scripts/cleanup.sh`,
                  `$env:PAIR_TOKEN='t'; & ./_site/site/public/scripts/device.ps1`,
                  `& ./_site/site/public/scripts/cleanup.ps1 -Slug sandbox-abc123 -Yes`,
              ],
    );
});

test("every script key points at a file that exists in the repo", () => {
    const repoRoot = findRepoRoot(import.meta.url);
    expect(Object.values(SCRIPT_PATHS).filter((path) => !existsSync(join(repoRoot, path)))).toEqual([]);
});

describe(`the one-liner`, () => {
    test(`production hands out the verb route in each shell`, () => {
        load(true);
        expect(oneLiner(`remove`, [`sandbox-abc123`], `unix`)).toBe(`curl -fsSL https://intentic.dev/remove/sandbox-abc123 | sh`);
        expect(oneLiner(`rollback`, [`sandbox-abc123`], `windows`)).toBe(`irm https://intentic.dev/rollback/sandbox-abc123 | iex`);
        expect(oneLiner(`rebuild`, [`sandbox-abc123`, `0123abcd`], `unix`)).toBe(
            `curl -fsSL https://intentic.dev/rebuild/sandbox-abc123/0123abcd | sh`,
        );
        expect(oneLiner(`remove`, [], `windows`)).toBe(`irm https://intentic.dev/remove | iex`);
        expect(oneLiner(`update`, [`sandbox-abc123`], `unix`, `checkout`)).toBe(`curl -fsSL https://intentic.dev/update/sandbox-abc123 | sh`);
    });

    test(`a dev build on the checkout runs the same script by path with the verb's arguments`, () => {
        load(false);
        expect(oneLiner(`restart`, [`sandbox-abc123`], `unix`)).toBe(`sh _site/site/public/scripts/recreate.sh 'sandbox-abc123' '--restart'`);
        expect(oneLiner(`restart`, [`sandbox-abc123`], `windows`)).toBe(`& ./_site/site/public/scripts/recreate.ps1 -Slug 'sandbox-abc123' -Restart`);
        expect(oneLiner(`device`, [`box.example.com`, `AB12CD34`], `windows`)).toBe(
            `& ./_site/site/public/scripts/device.ps1 -Sandbox 'box.example.com' -Code 'AB12CD34'`,
        );
        expect(oneLiner(`remove`, [], `unix`)).toBe(`sh _site/site/public/scripts/cleanup.sh`);
        expect(oneLiner(`fix`, [`Q7XK2M9P`], `unix`, `published`)).toBe(`curl -fsSL https://intentic.dev/fix/Q7XK2M9P | sh`);
    });

    test(`an argument the verb cannot carry is refused rather than handed out`, () => {
        load(true);
        expect(() => oneLiner(`update`, [`Not A Slug`], `unix`)).toThrow();
    });
});
