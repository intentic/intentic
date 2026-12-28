import { desktopFileId, entryActions, expandFieldCodes, type ReadEntry, readDesktopEntry, shownEntries, splitExec, tryExecOf } from "./desktop-entries.js";

/* What a launcher shows of a computer's desktop entries, and the command it starts each with: the Desktop Entry
   Specification's rules for showing (Type, Hidden, NoDisplay, Terminal, OnlyShowIn, NotShowIn, TryExec), its Exec quoting and
   field codes, and which file of an id wins. The entries are the ones Debian and Flatpak really install, cut down. */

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

    test("an entry made for some desktops, or kept off some, is read against the ones the screen is", () => {
        const on = (desktops: readonly string[], line: string) => {
            const entry = readDesktopEntry(`[Desktop Entry]\nType=Application\nName=A\nExec=a\n${line}`, { id: "a", file: "/a.desktop" }, everything, desktops);
            return entry.shown ? "shown" : entry.why;
        };
        expect(on(["GNOME"], "OnlyShowIn=KDE;")).toBe("OnlyShowIn: made for another desktop");
        expect(on(["ubuntu", "GNOME"], "OnlyShowIn=KDE;GNOME;")).toBe("shown");
        expect(on(["GNOME"], "NotShowIn=GNOME;")).toBe("NotShowIn: kept off this desktop");
        expect(on(["GNOME"], "NotShowIn=KDE;")).toBe("shown");
        // A list that names no desktop keeps the entry from none.
        expect(on([], "OnlyShowIn=")).toBe("shown");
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
        expect(tryExecOf(vim)).toBe("gvim");
        // An action's own is not the app's.
        expect(tryExecOf("[Desktop Entry]\nName=A\n[Desktop Action new]\nTryExec=other")).toBeUndefined();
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

// Thunderbird's own, and LibreOffice's way of writing its groups, cut down.
describe("the other things an entry can be started for", () => {
    const actions = (lines: readonly string[]) =>
        entryActions(["[Desktop Entry]", "Type=Application", "Name=Mail", "Icon=mail", "Exec=/usr/bin/mail %u", ...lines].join("\n"), "/a/mail.desktop");

    test("each is read from its own group, in the order the entry lists them, its command as the app's own is", () => {
        expect(
            actions([
                "Actions=ComposeMessage;OpenAddressBook;",
                "[Desktop Action OpenAddressBook]",
                "Name=Open address book",
                "Name[pl]=Otwórz książkę adresową",
                "Exec=/usr/bin/mail -addressbook %u",
                "[Desktop Action ComposeMessage]",
                "Name=Write new message",
                'Exec=/usr/bin/mail -compose "to=%c" %i',
            ]),
        ).toEqual([
            { id: "ComposeMessage", name: "Write new message", argv: ["/usr/bin/mail", "-compose", "to=Mail", "--icon", "mail"] },
            { id: "OpenAddressBook", name: "Open address book", argv: ["/usr/bin/mail", "-addressbook"] },
        ]);
    });

    test("one that is not listed, has no group, or says no name or no command is none", () => {
        const group = ["[Desktop Action new]", "Name=New", "Exec=mail --new"];
        expect(actions(group)).toEqual([]);
        expect(actions(["Actions=new;gone;", ...group])).toEqual([{ id: "new", name: "New", argv: ["mail", "--new"] }]);
        expect(actions(["Actions=nameless;idle;", "[Desktop Action nameless]", "Exec=mail", "[Desktop Action idle]", "Name=Idle", 'Exec="open'])).toEqual([]);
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
