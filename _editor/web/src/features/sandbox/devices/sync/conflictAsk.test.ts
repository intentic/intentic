import type { DeviceConflict } from "@intentic/sandbox-contract/schemas/devices";
import { conflictAsk, type ConflictSubject } from "./conflictAsk";

// A turn started from a button is unwatched, so what it's told is the whole feature: each assertion is a way
// the turn would waste itself without that fact.

const subject = (over: Partial<ConflictSubject> = {}): ConflictSubject => ({
    machine: `radarsu-rog`,
    card: `radarsu-rog`,
    environment: `native`,
    localDir: `/home/radarsu/intentic/radarsu-local-0738cd6b5027`,
    conflicts: 2,
    conflictedPaths: [
        { path: `src/app.ts`, local: `modified`, sandbox: `modified` },
        { path: `docs/notes.md`, local: `deleted`, sandbox: `modified` },
    ],
    ...over,
});

describe(`conflictAsk`, () => {
    // A distro's folder is reached through its PC's own tools, with the crossing named.
    it(`sends a turn about a distro's folder through the card's tools, crossing into that distro`, () => {
        const { prompt } = conflictAsk(subject({ card: `ada-laptop`, environment: `wsl:archlinux` }));
        expect(prompt).toContain(`device: "ada-laptop"`);
        expect(prompt).toContain(`in: "wsl:archlinux"`);
    });

    // A turn sent to read both copies of a `node_modules` proves only that nobody wrote either. The button beside this
    // one clears those, and the machine's own agent clears them unprompted, so they are kept out of the prompt.
    it(`leaves out a directory stuck only on this device's build output`, () => {
        const { prompt } = conflictAsk(
            subject({
                conflicts: 2,
                conflictedPaths: [
                    { path: `src/app.ts`, local: `modified`, sandbox: `modified`, nature: `both-edited` },
                    { path: `intentic/_extensions/acceptance`, local: `untracked`, sandbox: `deleted`, nature: `derived-leftover` },
                ],
            }),
        );
        expect(prompt).toContain(`src/app.ts`);
        expect(prompt).not.toContain(`intentic/_extensions/acceptance`);
    });

    // An agent older than the classification reports no nature at all, and everything it sends must still reach a
    // person: absence of evidence is never read as "this one is only build output".
    it(`keeps an unclassified conflict, since nothing may be dropped on the strength of silence`, () => {
        const { prompt } = conflictAsk(subject({ conflicts: 1, conflictedPaths: [{ path: `src/app.ts`, local: `created`, sandbox: `created` }] }));
        expect(prompt).toContain(`src/app.ts`);
    });

    it(`counts what the report could not carry, so the turn does not stop at the paths it was given`, () => {
        const conflictedPaths: DeviceConflict[] = Array.from({ length: 6 }, (_, at) => ({ path: `f-${at}.ts` }));
        const { prompt } = conflictAsk(subject({ conflicts: 40, conflictedPaths }));
        expect(prompt).toContain(`40 file-sync conflicts`);
        expect(prompt).toContain(`…and 34 more`);
        expect(prompt).toContain(`mutagen sync list`);
        expect(prompt).not.toContain(`intentic-machine status`);
    });
});
