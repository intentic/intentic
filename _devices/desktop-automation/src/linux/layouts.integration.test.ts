import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { portalTypingCaveat } from "./layouts.js";

/* Before the Remote Desktop portal types: a fake gsettings on PATH stands for GNOME's keyboard settings. */

const ENV_KEYS = ["PATH", "XDG_CURRENT_DESKTOP"] as const;
const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

let dir = "";

const gsettings = async (sources: string): Promise<void> => {
    const listing = `org.gnome.desktop.input-sources sources ${sources}\norg.gnome.desktop.input-sources xkb-options @as []`;
    await writeFile(join(dir, "gsettings"), `#!/bin/sh\necho "$*" >> "${join(dir, "calls")}"\ncat <<'END'\n${listing}\nEND\n`);
    await chmod(join(dir, "gsettings"), 0o755);
};

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "layouts-"));
    process.env["PATH"] = `${dir}:/usr/bin:/bin`;
    process.env["XDG_CURRENT_DESKTOP"] = "ubuntu:GNOME";
});

afterEach(() => {
    for (const key of ENV_KEYS) {
        if (saved[key] === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = saved[key];
        }
    }
});

test("on GNOME with US its only layout, text it has no key for is refused before anything is typed", async () => {
    await gsettings("[('xkb', 'us')]");
    await expect(portalTypingCaveat("zażółć")).rejects.toThrow(
        /^Nothing was typed: this computer's only keyboard layout is English \(US\), which has no key for "ż", "ó", "ł", "ć".*clipboard tool/,
    );
});

test("with more than one layout, the characters are typed and named after, with what to check", async () => {
    await gsettings("[('xkb', 'us'), ('xkb', 'pl')]");
    expect(await portalTypingCaveat("zażółć")).toMatch(/^The desktop types only characters its active keyboard layout has keys for.*check on screen that "ż", "ó", "ł", "ć" went in/);
});

test("plain words need no word where every layout has Latin letters, and digits and symbols ask nothing of gsettings", async () => {
    await gsettings("[('xkb', 'us'), ('xkb', 'pl')]");
    expect(await portalTypingCaveat("12 + 30 = {42}\n")).toBeUndefined();
    expect(await readFile(join(dir, "calls"), "utf8").catch(() => "")).toBe("");
    expect(await portalTypingCaveat("plain ASCII ~{}\n")).toBeUndefined();
});

test("with a layout that may have no Latin letters, plain words are at risk too, and said so", async () => {
    await gsettings("[('xkb', 'us'), ('xkb', 'ru')]");
    expect(await portalTypingCaveat("hello")).toMatch(/: ru may be the layout in use, and may have no Latin letters, so check on screen that the text went in/);
    expect(await portalTypingCaveat("café")).toMatch(/check on screen that "é" went in, and the Latin letters too \(ru may be the layout in use/);
    // Greek letters alone: the Greek layout is no risk to them.
    await gsettings("[('xkb', 'gr'), ('xkb', 'us')]");
    expect(await portalTypingCaveat("αβγ δ")).toMatch(/check on screen that "α", "β", "γ", "δ" went in, or put/);
});

test("where GNOME's settings cannot be read, the characters are still named after typing", async () => {
    await expect(portalTypingCaveat("café")).resolves.toMatch(/check on screen that "é" went in/);
    process.env["XDG_CURRENT_DESKTOP"] = "KDE";
    await gsettings("[('xkb', 'us')]");
    await expect(portalTypingCaveat("café")).resolves.toMatch(/check on screen that "é" went in/);
});
