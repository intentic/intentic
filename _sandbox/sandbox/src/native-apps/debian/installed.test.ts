import type { DesktopEntry } from "@intentic/desktop-automation/desktop-entries";
import type { CatalogApp } from "./linux-catalog.js";
import { type InstalledInputs, installedApps, listingOfEntry, type ReadApp, runsApp } from "./installed.js";

const listing = (id: string, name: string, debian: string, desktop: readonly string[], flatpak?: string): CatalogApp => ({
    id,
    name,
    summary: name,
    category: "tools",
    mark: { slug: id, color: "#123456" },
    builds: ["linux"],
    packages: { debian, ...(flatpak === undefined ? {} : { flatpak }) },
    sandbox: { desktop },
});

const CATALOG: readonly CatalogApp[] = [
    listing("gimp", "GIMP", "gimp", ["gimp"], "org.gimp.GIMP"),
    listing("calibre", "calibre", "calibre", ["calibre-gui", "calibre-ebook-viewer"], "com.calibre_ebook.calibre"),
];

const read = (id: string, name: string, file = `/usr/share/applications/${id}.desktop`, text = "[Desktop Entry]\n"): ReadApp => {
    const entry: DesktopEntry = { id, name, note: null, icon: null, argv: [`/usr/bin/${id}`] };
    return { entry, file, text, icon: null };
};

const inputs = (apps: readonly ReadApp[], extra: Partial<InstalledInputs> = {}): InstalledInputs => ({
    apps,
    catalog: CATALOG,
    owners: new Map(apps.map(({ entry, file }) => [file, entry.id.split("-")[0] ?? entry.id])),
    packages: new Map([["gimp", { version: "3.0.4-3", sizeBytes: 50_000_000 }]]),
    declared: new Set(),
    sinceBirth: new Set(),
    appImages: { apps: "/opt/intentic-appimages", entries: "/usr/local/share/applications" },
    running: () => false,
    opens: () => "browsers",
    problems: new Map(),
    ...extra,
});

describe("listingOfEntry", () => {
    test("matches a desktop id the catalog names, first being the main window, and a Flathub id", () => {
        expect(listingOfEntry(CATALOG, "gimp")).toMatchObject({ listing: { id: "gimp" }, main: true });
        expect(listingOfEntry(CATALOG, "calibre-ebook-viewer")).toMatchObject({ listing: { id: "calibre" }, main: false });
        expect(listingOfEntry(CATALOG, "org.gimp.GIMP")).toMatchObject({ listing: { id: "gimp" }, main: true });
        expect(listingOfEntry(CATALOG, "xterm")).toBeUndefined();
    });
});

describe("installedApps", () => {
    test("lists each app under its listing's name, with dpkg's version and size", () => {
        const [gimp] = installedApps(inputs([read("gimp", "GNU Image Manipulation Program")]));
        expect(gimp?.app).toMatchObject({
            key: "debian:gimp",
            listing: "gimp",
            name: "GIMP",
            version: "3.0.4-3",
            sizeBytes: 50_000_000,
            mark: { slug: "gimp" },
            opens: "browsers",
            removable: false,
        });
        expect(gimp?.owner).toBe("gimp");
    });

    test("leaves the Windows apps source's entries to it", () => {
        const apps = installedApps(
            inputs([
                read("wine-notepad", "Notepad++", "/srv/project/.intentic/local/windows-apps/share/applications/wine-notepad.desktop"),
                read("winapp-7zip", "7-Zip", "/root/.local/share/applications/winapp-7zip.desktop", "[Desktop Entry]\nX-Intentic-WinApp=7zip\n"),
                read("xterm", "XTerm"),
            ]),
        );
        expect(apps.map(({ app }) => app.key)).toEqual(["debian:xterm"]);
    });

    test("keeps an app's other windows out of the dock while its own is there", () => {
        const both = installedApps(inputs([read("calibre-gui", "calibre"), read("calibre-ebook-viewer", "E-book viewer")]));
        expect(both.map(({ app }) => app.key)).toEqual(["debian:calibre-gui"]);
        const alone = installedApps(inputs([read("calibre-ebook-viewer", "E-book viewer")]));
        expect(alone.map(({ app }) => app.name)).toEqual(["E-book viewer"]);
    });

    test("lets the owner remove what was declared or installed since the sandbox started, never the image's own", () => {
        const apps = [read("gimp", "GIMP"), read("xterm", "XTerm"), read("vim", "Vim")];
        const held = installedApps(inputs(apps, { declared: new Set(["gimp"]), sinceBirth: new Set(["vim"]) }));
        expect(held.map(({ app }) => [app.key, app.removable])).toEqual([
            ["debian:gimp", true],
            ["debian:vim", true],
            ["debian:xterm", false],
        ]);
    });

    test("knows an AppImage this source unpacked by its key, and only under its own folder", () => {
        const entry = "[Desktop Entry]\nX-Intentic-AppImage=kdenlive\n";
        const own = read("intentic-appimage-kdenlive", "Kdenlive", "/usr/local/share/applications/intentic-appimage-kdenlive.desktop", entry);
        const elsewhere = read("fake", "Fake", "/usr/share/applications/fake.desktop", entry);
        const held = installedApps(inputs([own, elsewhere], { owners: new Map() }));
        expect(held.map(({ app, appImage }) => [app.name, appImage, app.removable])).toEqual([
            ["Fake", undefined, false],
            ["Kdenlive", "/opt/intentic-appimages/kdenlive", true],
        ]);
    });

    test("carries the last open's problem and the running test's answer", () => {
        const [gimp] = installedApps(inputs([read("gimp", "GIMP")], { problems: new Map([["debian:gimp", "It ended as it started."]]), running: ({ key }) => key === "debian:gimp" }));
        expect(gimp?.app).toMatchObject({ running: true, problem: "It ended as it started." });
    });
});

describe("runsApp", () => {
    const processes = [
        { pid: 10, parent: 1, group: 10, exe: "/usr/bin/python3.13", argv: ["/usr/bin/python3", "/usr/bin/calibre"] },
        { pid: 20, parent: 1, group: 20, exe: "/opt/intentic-appimages/kdenlive/usr/bin/kdenlive", argv: ["kdenlive"] },
        { pid: 30, parent: 1, group: 30, exe: "/usr/lib/gimp/3.0/gimp", argv: ["gimp"] },
    ];

    test("finds an app by its program, a script's interpreter, its AppImage folder, or a group started here", () => {
        expect(runsApp(processes, { program: "/usr/bin/calibre", groups: new Set(), folder: undefined })).toBe(true);
        expect(runsApp(processes, { program: undefined, groups: new Set(), folder: "/opt/intentic-appimages/kdenlive" })).toBe(true);
        expect(runsApp(processes, { program: "/usr/bin/gimp", groups: new Set([30]), folder: undefined })).toBe(true);
        expect(runsApp(processes, { program: "/usr/bin/inkscape", groups: new Set([99]), folder: "/opt/intentic-appimages/kden" })).toBe(false);
    });
});
