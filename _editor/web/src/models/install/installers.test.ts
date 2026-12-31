import type { DownloadedFile } from "@intentic/sandbox-contract/schemas/sends";
import { arrivedInstallers } from "./arrivedInstallers";
import { foreignKind, isDownloadedInstaller, isInstaller, isScript } from "./installers";

// Which files a press installs an app from, and which of them just arrived.

it(`takes a file for an installer by its ending, and a script only among what was downloaded`, () => {
    const names = [`DiscordSetup.exe`, `putty.MSI`, `code.deb`, `Obsidian-1.8.AppImage`, `tool.rpm`, `install.sh`, `app.snap`, `plan.pdf`, `photos.zip`, `exe`, `.deb`];
    expect(names.filter(isInstaller)).toEqual([`DiscordSetup.exe`, `putty.MSI`, `code.deb`, `Obsidian-1.8.AppImage`, `tool.rpm`]);
    expect(names.filter(isDownloadedInstaller)).toEqual([...names.filter(isInstaller), `install.sh`, `app.snap`]);
});

it(`says who the rest are for`, () => {
    expect([`a.rpm`, `a.flatpakref`, `a.dmg`, `a.msix`, `a.run`, `a.exe`, `a.deb`].map(foreignKind)).toEqual([`rpm`, `flatpak`, `mac`, `store`, `script`, undefined, undefined]);
    // The other script kinds carry a program behind their first lines.
    expect([`a.sh`, `a.run`].map(isScript)).toEqual([true, false]);
});

const file = (over: Partial<DownloadedFile> & Pick<DownloadedFile, `id` | `name`>): DownloadedFile => ({ state: `here`, path: over.id, at: 0, from: { kind: `web`, host: `kiln.test` }, ...over });

it(`tells of an installer once it is whole, and never of one that was here before`, () => {
    const old = file({ id: `downloads/old.exe`, name: `old.exe` });
    const coming = file({ id: `browser:1`, name: `new.exe`, state: `arriving`, path: undefined });
    const landed = file({ id: `downloads/new.exe`, name: `new.exe` });
    // The list's first answer is no arrival.
    expect(arrivedInstallers([old, landed], [])).toEqual([]);
    expect(arrivedInstallers([old, coming], [old])).toEqual([]);
    expect(arrivedInstallers([old, landed], [old, coming])).toEqual([landed]);
    expect(arrivedInstallers([old, landed], [old, landed])).toEqual([]);
    // Another kind of file, and a download that was stopped.
    expect(arrivedInstallers([old, file({ id: `downloads/plan.pdf`, name: `plan.pdf` })], [old, coming])).toEqual([]);
    expect(arrivedInstallers([old], [old, coming])).toEqual([]);
});
