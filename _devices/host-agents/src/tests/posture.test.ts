import type { SessionModes } from "@intentic/acp-events/modes";
import { hostModesFor } from "../posture.js";

// Which of an agent's own modes a turn on this computer is put in, best first, whatever mode the session was left in.

const modes = (current: string, ...ids: string[]): SessionModes => ({ current, home: current, available: ids.map((id) => ({ id, name: id })) });

describe(`hostModesFor`, () => {
    const claude = modes(`auto`, `default`, `acceptEdits`, `plan`, `auto`, `bypassPermissions`);

    it(`puts a turn that names no posture, or the asking one, in the agent's asking mode`, () => {
        expect(hostModesFor(claude, undefined)).toEqual([`default`]);
        expect(hostModesFor(claude, `default`)).toEqual([`default`]);
    });

    it(`puts a planning turn in the agent's own plan mode`, () => {
        expect(hostModesFor(claude, `plan`)).toEqual([`plan`]);
    });

    it(`runs without asking in the agent's own mode for it, then the ones that ask least`, () => {
        expect(hostModesFor(claude, `bypassPermissions`)).toEqual([`bypassPermissions`, `acceptEdits`, `default`]);
        // Claude Code run as root offers no such mode.
        expect(hostModesFor(modes(`default`, `default`, `acceptEdits`, `plan`), `bypassPermissions`)).toEqual([`acceptEdits`, `default`]);
    });

    it(`falls back to asking where the agent has no such mode, and to its own default where it names none of them`, () => {
        const devin = modes(`smart`, `ask`, `smart`, `bypass`);
        expect(hostModesFor(devin, `bypassPermissions`)).toEqual([`bypass`, `ask`]);
        expect(hostModesFor(devin, `plan`)).toEqual([`ask`]);
        const plain = modes(`code`, `code`, `architect`);
        expect(hostModesFor(plain, `bypassPermissions`)).toEqual([`code`]);
        expect(hostModesFor(plain, undefined)).toEqual([`code`]);
    });

    it(`reads a mode by its name as well as its id`, () => {
        const named: SessionModes = { current: `m2`, home: `m2`, available: [{ id: `m1`, name: `Manual` }, { id: `m2`, name: `Auto` }, { id: `m3`, name: `Accept Edits` }] };
        expect(hostModesFor(named, `default`)).toEqual([`m1`]);
        expect(hostModesFor(named, `bypassPermissions`)).toEqual([`m3`, `m1`]);
    });
});
