import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { grantWith } from "../../device-testing.js";
import { fenceOf } from "../../policy.js";
import { findFiles } from "./find-files.js";
import { placesIn } from "./places.js";

test("file search skips NFKD normalization for ASCII names, short-circuits blank queries, and skips redundant XDG realpaths", async () => {
    const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "machine-file-search-")));
    const home = join(base, "home");
    const oldHome = process.env["HOME"];
    const oldUserProfile = process.env["USERPROFILE"];
    process.env["HOME"] = home;
    process.env["USERPROFILE"] = home;

    const xdgDirs = [
        ["XDG_DESKTOP_DIR", "Pulpit"],
        ["XDG_DOCUMENTS_DIR", "Dokumenty"],
        ["XDG_DOWNLOAD_DIR", "Pobrane"],
        ["XDG_PICTURES_DIR", "Obrazy"],
        ["XDG_MUSIC_DIR", "Muzyka"],
        ["XDG_VIDEOS_DIR", "Wideo"],
    ] as const;
    fs.mkdirSync(join(home, ".config"), { recursive: true });
    fs.writeFileSync(join(home, ".config", "user-dirs.dirs"), `${xdgDirs.map(([key, dir]) => `${key}="$HOME/${dir}"`).join("\n")}\n`);
    for (const [, dir] of xdgDirs) {
        fs.mkdirSync(join(home, dir), { recursive: true });
    }

    // 2,000 ASCII files across 20 subdirectories + 10 accented files.
    for (let d = 0; d < 20; d += 1) {
        const sub = join(home, "Dokumenty", `folder-${String(d).padStart(2, "0")}`);
        fs.mkdirSync(sub, { recursive: true });
        for (let f = 0; f < 100; f += 1) {
            const name = f === 0 ? `Invoice-${d}.pdf` : `document-${d}-${f}.txt`;
            fs.writeFileSync(join(sub, name), "x");
        }
    }
    for (let i = 0; i < 10; i += 1) {
        fs.writeFileSync(join(home, "Dokumenty", `Za\u017c\u00f3\u0142\u0107-${i}.txt`), "x");
    }

    const scopes = grantWith([], { roots: home });
    const normalizeSpy = jest.spyOn(String.prototype, "normalize");
    const realpathSpy = jest.spyOn(fsp, "realpath");
    try {
        const fence = await fenceOf(scopes);
        realpathSpy.mockClear();
        normalizeSpy.mockClear();

        const places = await placesIn(fence);
        const placesRealpaths = realpathSpy.mock.calls.length;

        const invoices = await findFiles({ query: "invoice" }, scopes);
        const polish = await findFiles({ query: "zazolc" }, scopes);
        const empty = await findFiles({ query: "   " }, scopes);

        const normalizeCalls = normalizeSpy.mock.calls.length;
        const measured = normalizeCalls + placesRealpaths;

        expect(places).toHaveLength(7);
        expect(invoices.hits).toHaveLength(20);
        expect(polish.hits).toHaveLength(10);
        expect(empty.hits).toEqual([]);

        const result = `${places.length}/${invoices.hits.length}/${polish.hits.length}/${empty.hits.length}`;
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF machine-file-search ${measured} ${result}\n`);
        } else {
            expect(measured).toBeLessThanOrEqual(27);
        }
    } finally {
        normalizeSpy.mockRestore();
        realpathSpy.mockRestore();
        if (oldHome === undefined) {
            delete process.env["HOME"];
        } else {
            process.env["HOME"] = oldHome;
        }
        if (oldUserProfile === undefined) {
            delete process.env["USERPROFILE"];
        } else {
            process.env["USERPROFILE"] = oldUserProfile;
        }
        fs.rmSync(base, { force: true, recursive: true });
    }
});
