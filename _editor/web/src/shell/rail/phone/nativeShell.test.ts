import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { ICONS } from "@intentic/ui/icons";
import { keepShellPresses, nativeShellPressed } from "../../../app/environments/nativeShellPresses";
import type { SandboxAttentionItem } from "../../../features/sandbox/overview/sandboxAttention";
import type { PresenceMember } from "../../../workbench/presence/usePresence";
import { nativeNeed, nativePath, nativePerson, nativeTile } from "./nativeShell";

// What the web's frame says, as the Android app's own frame is told it. The app draws none of the web's icons by name and
// has none of its words, so a tile's mark goes as its drawing, and each row, press and person as they are read.

it(`tells a tile's badge as its number, its tone, its turning mark and what it is of`, () => {
    expect(nativeTile({ count: 3, tone: `danger`, tooltip: `3 failed`, running: `1 starting` })).toEqual({ count: 3, tone: `danger`, turns: true, says: `3 failed · 1 starting` });
});

it(`tells a mark by its drawing, and nothing of a badge that says nothing`, () => {
    expect(nativeTile({ mark: `cloud-upload`, tone: `info` })).toEqual({ glyph: ICONS[`cloud-upload`] });
    expect(nativeTile({ mark: `arrow-circle-up`, tone: `warning` })).toEqual({ glyph: ICONS[`arrow-up`], tone: `warning` });
    expect(nativeTile({ mark: `exclamation-circle`, tone: `danger` })).toEqual({ glyph: ICONS[`exclamation-circle`], bare: true, tone: `danger` });
    expect(nativeTile({ mark: `no-such-icon` })).toBeUndefined();
    expect(nativeTile({ count: 0 })).toBeUndefined();
    expect(nativeTile(undefined)).toBeUndefined();
});

it(`names a page as an installed app opens one, its place on it kept`, () => {
    expect(nativePath(insidePath(`sbx_1`, page.sandboxSettings(`environment`, { hash: `sandbox-rebuild` })))).toBe(`/sandbox/environment#sandbox-rebuild`);
});

const item = (over: Partial<SandboxAttentionItem>): SandboxAttentionItem => ({
    icon: `exclamation-triangle`,
    tone: `warning`,
    kind: `needs`,
    message: `Rebuild needed`,
    to: insidePath(`sbx_1`, page.sandboxSettings(`environment`)),
    ...over,
});
const still = { busy: false, failure: undefined };

it(`offers a row's press only where it is the whole errand, as the web's menu does`, () => {
    const needs = item({ action: `rebuild` });
    expect(nativeNeed(needs, { rebuild: undefined, clean: still })).toEqual({
        glyph: ICONS[`exclamation-triangle`],
        tone: `warning`,
        says: `Rebuild needed`,
        path: `/sandbox/environment`,
        owed: true,
    });
    expect(nativeNeed(needs, { rebuild: still, clean: still }).press?.id).toBe(`rebuild`);
    expect(nativeNeed(item({ action: `clean`, kind: `note`, tone: `info` }), { rebuild: still, clean: { busy: true, failure: `refused` } })).toMatchObject({
        press: { id: `clean` },
        busy: true,
        failure: `refused`,
    });
});

it(`says who is here by their name and what they are doing`, () => {
    const member: PresenceMember = { email: `mia@example.com`, name: `Mia Holt`, tier: `writer`, idle: true, tabs: [{ id: `t`, email: `mia@example.com`, tier: `writer`, idle: true }] } as unknown as PresenceMember;
    const person = nativePerson(member);
    expect(person).toMatchObject({ name: `Mia Holt`, initials: `MH`, idle: true });
    expect(person.hue).toBeGreaterThanOrEqual(0);
});

it(`runs a press by its id, and says so of one that is gone`, () => {
    const run = jest.fn();
    keepShellPresses(new Map([[`rebuild`, run]]));
    expect(nativeShellPressed(`rebuild`)).toBe(true);
    expect(nativeShellPressed(`clean`)).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
    keepShellPresses(new Map());
});
