import { stubEnv, unstubAllEnvs } from "@intentic/testing/bun";
import { fakeTools } from "../fake-tools.testing.js";
import { portalTypingCaveat } from "./layouts.js";

/* Before the Remote Desktop portal types: a fake gsettings on PATH stands for GNOME's keyboard settings. */

const gsettings = (sources: string): void => {
    const listing = `org.gnome.desktop.input-sources sources ${sources}\norg.gnome.desktop.input-sources xkb-options @as []`;
    stubEnv("PATH", `${fakeTools({ gsettings: `cat <<'END'\n${listing}\nEND` })}:/usr/bin:/bin`);
};

beforeEach(() => stubEnv("XDG_CURRENT_DESKTOP", "ubuntu:GNOME"));
afterEach(() => unstubAllEnvs());

test("on GNOME with US its only layout, text it has no key for is refused before anything is typed", async () => {
    gsettings("[('xkb', 'us')]");
    await expect(portalTypingCaveat("zażółć")).rejects.toThrow(
        /^Nothing was typed: this computer's only keyboard layout is English \(US\), which has no key for "ż", "ó", "ł", "ć".*clipboard tool/,
    );
});

test("with more than one layout, the characters are typed and named after, with what to check", async () => {
    gsettings("[('xkb', 'us'), ('xkb', 'pl')]");
    expect(await portalTypingCaveat("zażółć")).toMatch(/^The desktop types only characters its active keyboard layout has keys for.*check on screen that "ż", "ó", "ł", "ć" went in/);
});

test("with a layout that may have no Latin letters, plain words are at risk too, and said so", async () => {
    gsettings("[('xkb', 'us'), ('xkb', 'ru')]");
    expect(await portalTypingCaveat("hello")).toMatch(/: ru may be the layout in use, and may have no Latin letters, so check on screen that the text went in/);
    expect(await portalTypingCaveat("café")).toMatch(/check on screen that "é" went in, and the Latin letters too \(ru may be the layout in use/);
    // Greek letters alone: the Greek layout is no risk to them.
    gsettings("[('xkb', 'gr'), ('xkb', 'us')]");
    expect(await portalTypingCaveat("αβγ δ")).toMatch(/check on screen that "α", "β", "γ", "δ" went in, or put/);
});
