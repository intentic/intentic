import { desktopFileId, drivableBrowser, expandFieldCodes, type ReadEntry, readDesktopEntry, shownEntries, splitExec } from "./desktop-entries.js";

/* What a launcher shows of a sandbox's desktop entries, and the command it starts each with: the Desktop Entry
   Specification's rules for showing (Type, Hidden, NoDisplay, Terminal, OnlyShowIn, TryExec), its Exec quoting and field
   codes, and which file of an id wins. The entries are the ones Debian and Flatpak really install, cut down. */

const everything = (): boolean => true;
const read = (text: string, id = "app", installed: (program: string) => boolean = everything): ReadEntry =>
    readDesktopEntry(text, { id, file: `/usr/share/applications/${id}.desktop` }, installed);
const shownAs = (text: string, id = "app") => {
    const entry = read(text, id);
    return entry.shown ? entry.entry : entry.why;
};

describe("which entries a launcher shows", () => {
    test("a graphical app is shown with its name, what it is, its icon and its command", () => {
        expect(
            shownAs(
                [
                    "[Desktop Entry]",
                    "Name=ImageMagick (color depth=q16)",
                    "Name[pl]=ImageMagick po polsku",
                    "Comment=Display and edit image files",
                    "Exec=/usr/bin/display-im7.q16 -nostdin %F",
                    "Terminal=false",
                    "Icon=display-im7.q16",
                    "Type=Application",
                ].join("\n"),
                "display-im7.q16",
            ),
        ).toEqual({
            id: "display-im7.q16",
            name: "ImageMagick (color depth=q16)",
            note: "Display and edit image files",
            icon: "display-im7.q16",
            argv: ["/usr/bin/display-im7.q16", "-nostdin"],
        });
    });

    test("GenericName says what it is before Comment does, and an entry saying neither has no note", () => {
        const both = shownAs("[Desktop Entry]\nType=Application\nName=Firefox\nGenericName=Web Browser\nComment=Browse the Web\nExec=firefox %u");
        expect(both).toMatchObject({ note: "Web Browser", icon: null, argv: ["firefox"] });
        expect(shownAs("[Desktop Entry]\nType=Application\nName=Bare\nExec=bare")).toMatchObject({ note: null });
    });

    test("terminal programs, entries that ask not to be shown, and other desktops' entries are left out, saying why", () => {
        const app = (lines: string): string => `[Desktop Entry]\nType=Application\nName=Htop\nExec=htop\n${lines}`;
        expect(shownAs(app("Terminal=true"))).toBe("Terminal: a terminal program, with no window of its own");
        expect(shownAs(app("NoDisplay=true"))).toBe("NoDisplay: not for a launcher");
        expect(shownAs(app("Hidden=true"))).toBe("Hidden: deleted by whoever installed it");
        expect(shownAs(app("OnlyShowIn=GNOME;Unity;"))).toBe("OnlyShowIn: made for another desktop");
        // Only `true` is true: a value the spec does not know is not.
        expect(shownAs(app("NoDisplay=TRUE\nTerminal=0"))).toMatchObject({ name: "Htop" });
        expect(shownAs(app("NotShowIn=KDE;"))).toMatchObject({ name: "Htop" });
    });

    test("only applications with a name and a command are shown", () => {
        expect(shownAs("[Desktop Entry]\nType=Link\nName=Docs\nURL=https://example.com")).toBe("not an application");
        expect(shownAs("[Desktop Entry]\nType=Application\nName=No command")).toBe("no Name or no Exec");
        expect(shownAs("[Desktop Entry]\nType=Application\nExec=nameless")).toBe("no Name or no Exec");
        expect(shownAs('[Desktop Entry]\nType=Application\nName=Broken\nExec="unclosed quote')).toBe("Exec: not a command line");
        expect(shownAs("[Desktop Entry]\nType=Application\nName=Only codes\nExec=%U")).toBe("Exec: not a command line");
    });

    test("TryExec hides an entry whose program is not installed", () => {
        const vim = "[Desktop Entry]\nType=Application\nName=GVim\nTryExec=gvim\nExec=gvim -f %F";
        expect(read(vim, "gvim", (program) => program === "gvim")).toMatchObject({ shown: true });
        expect(read(vim, "gvim", () => false)).toEqual({ shown: false, id: "gvim", why: "TryExec: its program is not installed" });
    });

    test("an action's keys are not the app's, and comments, blank lines and CRLF are read through", () => {
        const text = [
            "# a comment",
            "[Desktop Entry]",
            "Type=Application",
            "Name=Chromium",
            "Exec=/usr/bin/chromium %U",
            "Actions=new-window;",
            "",
            "[Desktop Action new-window]",
            "Name=New Window",
            "Exec=/usr/bin/chromium --new-window",
            "NoDisplay=true",
        ].join("\r\n");
        expect(shownAs(text, "chromium")).toMatchObject({ name: "Chromium", argv: ["/usr/bin/chromium"] });
        // A key before the group is not the app's either.
        expect(shownAs("NoDisplay=true\n[Desktop Entry]\nType=Application\nName=X\nExec=x")).toMatchObject({ name: "X" });
    });
});

describe("the command an entry starts", () => {
    test("Exec splits on spaces, groups in double quotes and unescapes inside them", () => {
        expect(splitExec('"/opt/My App/run" --title "a \\"quoted\\" \\$HOME" plain')).toEqual(["/opt/My App/run", "--title", 'a "quoted" $HOME', "plain"]);
        expect(splitExec('app ""  "two  spaces"')).toEqual(["app", "", "two  spaces"]);
        expect(splitExec('app "open')).toBeUndefined();
    });

    test("the general escapes come off before Exec's own quoting", () => {
        expect(shownAs("[Desktop Entry]\nType=Application\nName=Spaced\\sName\nExec=app\\sname --flag")).toMatchObject({
            name: "Spaced Name",
            argv: ["app", "name", "--flag"],
        });
    });

    test("field codes for files are dropped, %c is the name, %k the file, %i the icon, %% a percent", () => {
        const fields = { name: "Calc", icon: "calc", file: "/usr/share/applications/calc.desktop" };
        expect(expandFieldCodes(["calc", "%f", "%F", "%u", "%U", "%d", "%m"], fields)).toEqual(["calc"]);
        expect(expandFieldCodes(["calc", "--class=%c", "%k", "%i", "100%%", "--url=%u"], fields)).toEqual([
            "calc",
            "--class=Calc",
            "/usr/share/applications/calc.desktop",
            "--icon",
            "calc",
            "100%",
            "--url=",
        ]);
        expect(expandFieldCodes(["calc", "%i"], { ...fields, icon: null })).toEqual(["calc"]);
    });

    test("a Flatpak export's command keeps its own markers around the dropped files", () => {
        const flatpak =
            "[Desktop Entry]\nType=Application\nName=GIMP\nExec=/usr/bin/flatpak run --branch=stable --arch=x86_64 --command=gimp-3.0 --file-forwarding org.gimp.GIMP @@ %U @@\nX-Flatpak=org.gimp.GIMP";
        expect(shownAs(flatpak, "org.gimp.GIMP")).toMatchObject({
            argv: ["/usr/bin/flatpak", "run", "--branch=stable", "--arch=x86_64", "--command=gimp-3.0", "--file-forwarding", "org.gimp.GIMP", "@@", "@@"],
        });
    });
});

describe("which file of an id wins, and the order shown", () => {
    test("a desktop file id is its path under applications/, slashes as dashes", () => {
        expect(desktopFileId("org.gnome.Calculator.desktop")).toBe("org.gnome.Calculator");
        expect(desktopFileId("kde/okular.desktop")).toBe("kde-okular");
    });

    test("the first file of an id decides it, so the user's own copy hides or renames the system's", () => {
        const app = (name: string, more = ""): string => `[Desktop Entry]\nType=Application\nName=${name}\nExec=x\n${more}`;
        const entries = shownEntries([
            read(app("Hidden by the user", "Hidden=true"), "editor"),
            read(app("Zeta (user's)"), "zeta"),
            read(app("Editor"), "editor"),
            read(app("Zeta"), "zeta"),
            read(app("alpha"), "alpha"),
        ]);
        expect(entries.map((entry) => [entry.id, entry.name])).toEqual([
            ["alpha", "alpha"],
            ["zeta", "Zeta (user's)"],
        ]);
    });
});

test("the browsers on-screen starts drivable are the Chromium family, by the command's file name", () => {
    for (const command of [
        "/root/.cache/ms-playwright/chromium-1200/chrome-linux/chrome",
        "/usr/bin/chromium",
        "chromium-browser",
        "google-chrome-stable",
        "/opt/brave.com/brave/brave-browser",
        "microsoft-edge",
    ]) {
        expect(drivableBrowser([command, "--new-window"])).toBe(true);
    }
    for (const command of ["firefox", "/usr/bin/flatpak", "chrome-sandbox", "electron", "my-chromium-fork"]) {
        expect(drivableBrowser([command])).toBe(false);
    }
    expect(drivableBrowser([])).toBe(false);
});
