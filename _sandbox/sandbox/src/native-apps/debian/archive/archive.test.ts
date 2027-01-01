import { AppFitSchema, AppListingSchema } from "@intentic/sandbox-contract/schemas/native-apps";
import { archivePage, catalogAppOf, coveredBy, exclusionOf, hitOf, installedFromArchive, listingIdOf, parseDep11, searchArchive, textOf, type CuratedRef } from "./archive.js";

const doc = (fields: string): string => `---\nType: desktop-application\n${fields}`;

const app = (id: string, pkg: string, name: string, summary: string, extra = ""): string =>
    doc(`ID: ${id}\nPackage: ${pkg}\nName:\n  C: ${name}\nSummary:\n  C: ${summary}\nCategories:\n- Utility\nLaunchable:\n  desktop-id:\n  - ${pkg}.desktop\n${extra}`);

const YAML = [
    app("org.videolan.VLC", "vlc", "VLC media player", "Plays video and audio"),
    app("org.example.VideoTrimmer", "videotrimmer", "Video Trimmer", "Cuts a video"),
    app("org.kde.kdenlive", "kdenlive", "Kdenlive", "Video editor"),
    doc(`ID: Org_Foo.Bar\nPackage: foobar\nName:\n  C: Foo Bar\n  de: Fußleiste\nSummary:\n  C: ${"A".repeat(120)}\n  de: Deutsche Kurzinfo\nCategories:\n- Graphics\n- 2DGraphics\nLaunchable:\n  desktop-id:\n  - foobar.desktop\nUrl:\n  homepage: http://example.com/foo\nDeveloper:\n  name:\n    C: Foo Authors\n`),
    doc(`ID: engauge-digitizer.desktop\nPackage: engauge-digitizer\nName:\n  C: Engauge Digitizer\nSummary:\n  C: Convert a graph into numbers\nCategories:\n- Science\nLaunchable:\n  desktop-id:\n  - engauge-digitizer.desktop\nUrl:\n  homepage: https://example.com/engauge\n`),
    app("org.gnome.Shell", "gnome-shell", "GNOME Shell", "The shell"),
    app("org.gnome.Shell.Extensions", "gnome-shell-extension-appindicator", "AppIndicator", "A shell extension"),
    app("org.xfce.terminal", "xfce4-terminal", "Xfce Terminal", "A terminal"),
    app("org.freedesktop.IBus", "ibus", "IBus", "Input method"),
    app("org.gnome.Settings", "gnome-control-center", "Settings", "System settings"),
    app("org.gnome.gdm", "gdm3", "GDM", "Display manager"),
    app("org.nvidia.Settings", "nvidia-settings", "NVIDIA Settings", "A driver panel"),
    doc(`ID: org.gimp.GIMP\nPackage: gimp\nName:\n  C: GNU Image Manipulation Program\nSummary:\n  C: Create images and edit photographs\nCategories:\n- Graphics\nLaunchable:\n  desktop-id:\n  - gimp.desktop\n`),
    app("org.example.Twice", "twice", "Twice", "The first"),
    app("org.example.Twice", "twice-again", "Twice again", "The second"),
    "---\nType: generic\nID: org.kde.plasma\nPackage: plasma-desktop\nName:\n  C: Plasma\nSummary:\n  C: A shell\n",
].join("\n");

const GIMP: CuratedRef = { id: "gimp", name: "GNU Image Manipulation Program", packages: ["gimp"] };

const parsed = () => parseDep11(YAML, [GIMP]);

test("a listing id is the AppStream id in lower case, with _ written as -", () => {
    expect(listingIdOf("Org_Foo.Bar")).toBe("org-foo.bar");
    expect(listingIdOf("engauge-digitizer.desktop")).toBe("engauge-digitizer");
    expect(listingIdOf("")).toBeUndefined();
});

test("each excluded package has one reason, and a terminal is kept", () => {
    expect(exclusionOf("gnome-shell-extension-appindicator")).toBe("A desktop shell or one of its parts.");
    expect(exclusionOf("xfce4-panel")).toBe("A desktop shell or one of its parts.");
    expect(exclusionOf("xfce4-terminal")).toBeUndefined();
    expect(exclusionOf("gdm3")).toBe("The sandbox already has its display.");
    expect(exclusionOf("gparted")).toBe("System settings for hardware or partitions.");
    expect(exclusionOf("ibus-gtk")).toBe("Would take over the keyboard.");
    expect(exclusionOf("nvidia-driver-550")).toBe("Hardware the sandbox does not own.");
    expect(exclusionOf("pavucontrol")).toBeUndefined();
});

test("parse keeps desktop apps a sandbox can open, and says what it dropped", () => {
    const { index, stats } = parsed();
    expect(index.apps.map((app) => app.pkg).toSorted()).toEqual(["engauge-digitizer", "foobar", "kdenlive", "twice", "videotrimmer", "vlc", "xfce4-terminal"]);
    expect(stats).toMatchObject({ excluded: 6, curated: 1, duplicate: 1, notApp: 1 });
    const foo = index.byId.get("org-foo.bar");
    expect(foo?.name.de).toBe("Fußleiste");
    expect(foo?.homepage).toBeUndefined();
    expect(foo?.publisher).toBe("Foo Authors");
    expect(foo?.category).toBe("design");
    expect(index.byId.get("engauge-digitizer")?.homepage).toBe("https://example.com/engauge");
    expect(index.byId.get("org.xfce.terminal")?.category).toBe("tools");
    expect(coveredBy(index.apps.find((app) => app.pkg === "vlc")!, [GIMP])).toBe(false);
});

test("a hit names Debian's version and looks like nobody tried it", () => {
    const app = parsed().index.byId.get("org-foo.bar")!;
    expect(textOf(app.name, "de")).toBe("Fußleiste");
    expect(textOf(app.name, "fr")).toBe("Foo Bar");
    const hit = hitOf(app, "1.2.3-4", "de");
    expect(hit?.listing.name).toBe("Fußleiste");
    expect(hit?.listing.summary).toBe("Deutsche Kurzinfo");
    expect(hitOf(app, "1.2.3-4", "en")?.listing.summary).toHaveLength(80);
    expect(hit?.listing.packages.debian).toBe("foobar");
    expect(AppListingSchema.safeParse(hit?.listing).success).toBe(true);
    expect(hit?.fit).toMatchObject({ verdict: "untested", how: "Debian package", archive: { version: "1.2.3-4" }, facts: [], shots: [] });
    expect(hit?.fit.checked).toBeUndefined();
    expect(hit?.fit.note).toBeUndefined();
    expect(AppFitSchema.safeParse(hit?.fit).success).toBe(true);
    expect(hitOf(app, undefined, "en")?.fit.archive).toEqual({});
    expect(catalogAppOf(app, "en")?.sandbox).toEqual({ debian: "foobar", desktop: ["foobar"] });
});

test("search ranks an exact name, then a prefix, then the package, and ignores a one-letter query", () => {
    const { index } = parsed();
    expect(searchArchive(index, "v", "en")).toEqual([]);
    expect(searchArchive(index, "VLC media player", "en").map((app) => app.pkg)).toEqual(["vlc"]);
    expect(searchArchive(index, "video", "en").map((app) => app.pkg)).toEqual(["videotrimmer", "kdenlive", "vlc"]);
    expect(searchArchive(index, "Fußleiste", "de").map((app) => app.id)).toEqual(["org-foo.bar"]);
    expect(searchArchive(index, "media player", "en").map((app) => app.pkg)).toEqual(["vlc"]);
});

test("an installed Debian app is listed from memory, and one that is not installed is not", () => {
    const { index } = parsed();
    const row = index.catalog.find((app) => app.packages.debian === "vlc");
    const extra = installedFromArchive([], [{ listing: row, version: "3.0.21" }, { listing: undefined, version: "1" }], { gpu: false, arch: "amd64" });
    expect(extra.listings.map((listing) => listing.id)).toEqual(["org.videolan.vlc"]);
    expect(extra.fits[0]).toMatchObject({ verdict: "untested", archive: { version: "3.0.21" } });
    expect(extra.fits[0]?.checked).toBeUndefined();
    const hidden = installedFromArchive([{ ...row!, id: row!.id }], [{ listing: row, version: "3.0.21" }], { gpu: true, arch: "amd64" });
    expect(hidden.listings).toEqual([]);
});

test("a broad search ranks once across pages and exposes the last partial page", () => {
    const docs = Array.from({ length: 83 }, (_, n) => app(`tool${n}`, `tool${n}`, `Tool ${n}`, "Music editor"));
    docs.push(app("best", "best", "Editor", "An exact match"));
    const { index } = parseDep11(docs.join("\n"), []);
    const page = (offset: number) => archivePage(index, { q: "editor", offset });
    expect(page(0).apps[0]?.pkg).toBe("best");
    expect(page(0).total).toBe(84);
    expect(page(40).apps).toHaveLength(40);
    expect(page(80).apps).toHaveLength(4);
    expect(new Set([0, 40, 80].flatMap((offset) => page(offset).apps.map((each) => each.id))).size).toBe(84);
    expect(page(84)).toEqual({ apps: [], total: 84 });
});

test("only the icon name for the chosen size is kept, and a missing PNG leaves a letter", () => {
    const yaml = app("edit", "edit", "Editor", "Edit text", `Icon:
  cached:
  - name: small.png
    width: 48
    height: 48
  - name: edit.png
    width: 64
    height: 64
  remote:
  - url: https://example.com/remote.png
`);
    const entry = parseDep11(yaml, []).index.apps[0]!;
    expect(entry.icon).toBe("edit.png");
    expect(hitOf(entry, undefined, "en")?.listing.mark.image).toBeUndefined();
    expect(hitOf(entry, undefined, "en", Buffer.from("abc"))?.listing.mark.image).toBe("data:image/png;base64,YWJj");
});

test("console-only programs and Terminal=true entries are left out without hiding the package's GUI", () => {
    const gui = app("emacs", "emacs-lucid", "Emacs (GUI)", "Edit text");
    const tty = app("emacs-term", "emacs-lucid", "Emacs (Terminal)", "Edit text").replace("emacs-lucid.desktop", "emacs-term.desktop");
    const consoleOnly = app("shell", "shell", "Shell", "A command line").replace("- Utility", "- ConsoleOnly");
    const { index, stats } = parseDep11([gui, tty, consoleOnly].join("\n"), []);
    expect(index.apps.map((each) => each.id)).toEqual(["emacs"]);
    expect(stats.excluded).toBe(2);
});
