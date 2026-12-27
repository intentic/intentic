import type { AppsState, InstalledApp } from "@intentic/sandbox-contract/schemas/native-apps";
import { appsElsewhere } from "./appsElsewhere";

// The apps of the reader's other sandboxes, offered where one is got here.

const installed = (key: string, name: string, over: Partial<InstalledApp> = {}): InstalledApp => ({
    key,
    place: `sandbox`,
    source: `debian`,
    build: `linux`,
    name,
    mark: { color: `#123456` },
    running: false,
    opens: `browsers`,
    removable: true,
    ...over,
});
const having = (...apps: InstalledApp[]): AppsState => ({ places: [], listings: [], fits: [], installed: apps, jobs: [], sources: [] });
const MARTA = { id: `marta`, name: `Marta`, image: null };
const SHOP = { id: `shop`, name: `Shop`, image: null };

it(`offers what this sandbox lacks, once, from the first that has it`, () => {
    const here = having(installed(`debian:gimp`, `GIMP`, { listing: `gimp` }), installed(`device:pc:discord`, `Discord`, { place: `device:pc` }));
    const found = appsElsewhere(here, [
        {
            from: MARTA,
            state: having(
                // Another source's build of what is here.
                installed(`flatpak:org.gimp.GIMP`, `GNU Image Manipulation Program`, { listing: `gimp` }),
                installed(`debian:discord`, `Discord`),
                // Came with the sandbox, as it did with this one.
                installed(`debian:firefox`, `Firefox`, { removable: false }),
                // On a computer beside that sandbox: nothing of it is there to copy.
                installed(`device:mac:figma`, `Figma`, { place: `device:mac` }),
            ),
        },
        { from: SHOP, state: having(installed(`debian:discord`, `discord`), installed(`debian:slack`, `Slack`)) },
    ]);
    expect(found.map(({ app, from }) => [app.name, from.id])).toEqual([
        [`Discord`, `marta`],
        [`Slack`, `shop`],
    ]);
});
