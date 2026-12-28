import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { FOLDER_LISTED_MAX } from "@intentic/sandbox-contract/schemas/computer-files";
import { grantWith } from "../../device-testing.js";
import { ScopeError } from "../../policy.js";
import { findFiles } from "./find-files.js";
import { listFolder } from "./list-folder.js";

// A person's look through this computer's folders, on a real home folder of a temp tree: `home` is HOME, with keys, a
// browser profile and links in it, and `outside` a sibling nothing may reach.

const base = realpathSync(mkdtempSync(join(tmpdir(), "device-browse-")));
const home = join(base, "home");
const outside = join(base, "outside");
const oldHome = process.env["HOME"];

const DAY = 24 * 60 * 60_000;
const put = (path: string, ago = 0, text = "x"): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    const at = new Date(Date.now() - ago * DAY);
    utimesSync(path, at, at);
};

const grant = (...roots: string[]): DeviceScopes => grantWith([], { roots: roots.join("\n") });
const names = (entries: readonly { readonly name: string }[]): string[] => entries.map((entry) => entry.name);

beforeAll(() => {
    process.env["HOME"] = home;
    put(join(home, "Documents", "Invoices", "Invoice 2026-11 Acme.pdf"), 30);
    put(join(home, "Documents", "Invoices", "Invoice 2026-12 Acme.pdf"), 1);
    put(join(home, "Documents", "acme invoice template.docx"), 400);
    put(join(home, "Documents", "acme.txt"), 500, "twelve bytes");
    put(join(home, "Documents", "Za\u017c\u00f3\u0142\u0107 umow\u0119.txt"));
    put(join(home, "Downloads", "setup.exe"));
    put(join(home, "code", "shop", "invoice.ts"), 3);
    put(join(home, "code", "shop", "node_modules", "invoice", "invoice.js"));
    put(join(home, "code", "shop", ".git", "invoice"));
    put(join(home, "code", "shop", "target", "CACHEDIR.TAG"));
    put(join(home, "code", "shop", "target", "invoice.o"));
    put(join(home, ".cache", "invoice.tmp"));
    put(join(home, ".ssh", "invoice_key"));
    put(join(home, ".profile"));
    put(join(outside, "invoice-secret.pdf"));
    symlinkSync(outside, join(home, "Documents", "elsewhere"));
    symlinkSync(join(outside, "invoice-secret.pdf"), join(home, "Documents", "invoice-link.pdf"));
    symlinkSync(join(home, "Documents", "acme.txt"), join(home, "Documents", "acme-link.txt"));
    symlinkSync(home, join(home, "Documents", "round"));
});

afterAll(() => {
    if (oldHome === undefined) {
        delete process.env["HOME"];
    } else {
        process.env["HOME"] = oldHome;
    }
    rmSync(base, { recursive: true, force: true });
});

test("with nothing asked, the first allowed folder opens, with the usual places inside it", async () => {
    const listing = await listFolder({}, grant());
    expect(listing.path).toBe(home);
    expect(listing.places.map(({ kind, path }) => [kind, path])).toEqual([
        ["home", home],
        ["documents", join(home, "Documents")],
        ["downloads", join(home, "Downloads")],
    ]);
    expect(listing.trail).toEqual([{ name: "home", path: home }]);
    expect(listing.entries.filter((entry) => entry.hidden !== true).map(({ name, kind }) => [name, kind])).toEqual([
        ["code", "folder"],
        ["Documents", "folder"],
        ["Downloads", "folder"],
    ]);
});

test("a Linux desktop's own names for the usual folders are read, and one outside the allowed folders is no place", async () => {
    const polish = join(base, "polish");
    put(join(polish, "Pulpit", "a.txt"));
    put(join(polish, "Pobrane", "b.txt"));
    put(
        join(polish, ".config", "user-dirs.dirs"),
        0,
        `# written by xdg\nXDG_DESKTOP_DIR="$HOME/Pulpit"\nXDG_DOWNLOAD_DIR="$HOME/Pobrane"\nXDG_MUSIC_DIR="$HOME/"\nXDG_PICTURES_DIR="${outside}"\n`,
    );
    process.env["HOME"] = polish;
    try {
        expect((await listFolder({}, grant())).places.map(({ kind, name }) => [kind, name])).toEqual([
            ["home", "polish"],
            ["desktop", "Pulpit"],
            ["downloads", "Pobrane"],
        ]);
        expect((await listFolder({}, grant(join(polish, "Pulpit")))).places.map(({ kind, name }) => [kind, name])).toEqual([["desktop", "Pulpit"]]);
    } finally {
        process.env["HOME"] = home;
    }
});

test("a folder says each file's size and age and the way down, and names what is closed without saying more", async () => {
    const listing = await listFolder({ path: join(home, "Documents") }, grant());
    expect(names(listing.trail)).toEqual(["home", "Documents"]);
    const at = (name: string) => listing.entries.find((entry) => entry.name === name);
    expect(at("acme.txt")).toEqual({
        name: "acme.txt",
        path: join(home, "Documents", "acme.txt"),
        kind: "file",
        size: 12,
        modifiedAt: expect.any(Number),
    });
    expect(at("acme-link.txt")).toMatchObject({ kind: "file", size: 12 });
    for (const name of ["elsewhere", "invoice-link.pdf"]) {
        expect(at(name)).toEqual({ name, path: join(home, "Documents", name), kind: "other", closed: true });
    }
    const keys = (await listFolder({}, grant())).entries.find((entry) => entry.name === ".ssh");
    expect(keys).toEqual({ name: ".ssh", path: join(home, ".ssh"), kind: "folder", hidden: true, closed: true });
});

test("a folder outside, one a link leads out to, and a protected one are refused; one that is gone is said to be", async () => {
    for (const path of [outside, join(home, "Documents", "elsewhere"), join(home, "Documents", "..", "..", "outside"), join(home, ".ssh")]) {
        await expect(listFolder({ path }, grant())).rejects.toThrow(ScopeError);
    }
    await expect(listFolder({ path: join(home, "nope") }, grant())).rejects.toThrow("is not there any more");
    await expect(listFolder({ path: join(home, "Documents", "acme.txt") }, grant())).rejects.toThrow("is not a folder");
    await expect(listFolder({}, grant(join(base, "never")))).rejects.toThrow("None of the folders this device allows is here");
});

test("a listing is cut to its bound and says how many there are", async () => {
    const full = join(base, "full");
    mkdirSync(join(full, "zz-folder"), { recursive: true });
    for (let n = 0; n < FOLDER_LISTED_MAX + 5; n += 1) {
        writeFileSync(join(full, `shot-${n}.png`), "");
    }
    const listing = await listFolder({}, grant(full));
    expect(listing.total).toBe(FOLDER_LISTED_MAX + 6);
    expect(listing.entries).toHaveLength(FOLDER_LISTED_MAX);
    expect(names(listing.entries).slice(0, 3)).toEqual(["zz-folder", "shot-0.png", "shot-1.png"]);
});

test("every word must be in the name, whatever its case or accents; best match first, then newest", async () => {
    const found = await findFiles({ query: "ACME invoice" }, grant());
    expect(names(found.hits)).toEqual(["acme invoice template.docx", "Invoice 2026-12 Acme.pdf", "Invoice 2026-11 Acme.pdf"]);
    expect(found.hits[1]).toMatchObject({
        kind: "file",
        size: 1,
        folder: join("Documents", "Invoices"),
        folderPath: join(home, "Documents", "Invoices"),
    });
    expect(found.stopped).toBeUndefined();
    expect(names((await findFiles({ query: "zazolc umowe" }, grant())).hits)).toHaveLength(1);
});

test("a search passes by dependencies, caches, hidden folders, protected places and every link out", async () => {
    const paths = (await findFiles({ query: "invoice" }, grant())).hits.map((hit) => hit.path);
    expect(paths.toSorted()).toEqual(
        [
            join(home, "Documents", "Invoices"),
            join(home, "Documents", "Invoices", "Invoice 2026-11 Acme.pdf"),
            join(home, "Documents", "Invoices", "Invoice 2026-12 Acme.pdf"),
            join(home, "Documents", "acme invoice template.docx"),
            join(home, "code", "shop", "invoice.ts"),
        ]
            .filter((path) => path.includes("nvoice"))
            .toSorted(),
    );
});

test("only the allowed folders are searched, each once, and a hidden one the owner named is", async () => {
    const twice = await findFiles({ query: "invoice.ts" }, grant(join(home, "code"), join(home, "code", "shop")));
    expect(twice.hits).toHaveLength(1);
    expect(twice.hits[0]?.folder).toBe(join("code", "shop"));
    expect(names((await findFiles({ query: "invoice" }, grant(join(home, ".cache")))).hits)).toEqual(["invoice.tmp"]);
    expect((await findFiles({ query: "secret" }, grant())).hits).toEqual([]);
});

test("a search stops at its hits, its matches and its time, and says which", async () => {
    expect(await findFiles({ query: "invoice" }, grant(), { hits: 2 })).toMatchObject({ stopped: "many", hits: { length: 2 } });
    expect((await findFiles({ query: "invoice" }, grant(), { matched: 1 })).stopped).toBe("many");
    // A level is read only after the one above it, so this many outlast any clock that has run out already.
    const deep = join(base, "deep");
    mkdirSync(join(deep, ...Array.from({ length: 500 }, () => "d")), { recursive: true });
    expect((await findFiles({ query: "invoice" }, grant(deep), { ms: 0 })).stopped).toBe("time");
    const stopped = new AbortController();
    stopped.abort();
    expect((await findFiles({ query: "invoice" }, grant(), { signal: stopped.signal })).stopped).toBe("time");
});
