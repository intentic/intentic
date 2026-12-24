import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import { NO_ATTENTION } from "../../agent-status/agentStatus-lanes";
import type { FleetAgent } from "../useAgents-fleet";
import { providerAccounts } from "../../providers/providerAccounts";
import { childLook, runLook } from "./childLook";

// Pins what a child says it runs on: the model by name and the tier on that model's own ladder, drawn in words on the
// row and the bar rather than behind a hover; and nothing at all where nothing was recorded, rather than a guess.

const spawned = (over: Partial<FleetAgent> = {}): FleetAgent => ({
    id: `c`,
    title: `child`,
    status: `running`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 1_000,
    attention: NO_ATTENTION,
    open: false,
    unread: false,
    unsent: false,
    startedBy: `agent:p`,
    ...over,
});
const inProcess = (over: Partial<SubagentSession> = {}): SubagentSession => ({
    id: `task-1`,
    kind: `subagent`,
    conversationId: `p`,
    agentType: `Explore`,
    status: `running`,
    startedAt: 1_000,
    activityAt: 1_000,
    ...over,
});

describe(`what a child says it runs on`, () => {
    it(`places its tier on the model's ladder, as the composer draws it`, () => {
        // Claude's floor ladder: low, medium, high, xhigh, max.
        expect(runLook(`claude`, `claude-custom-model`, `high`, undefined)).toMatchObject({
            provider: `claude`,
            modelId: `claude-custom-model`,
            effort: { label: `High`, rung: 2, rungs: 5 },
        });
        expect(runLook(`claude`, `claude-custom-model`, `max`, undefined)?.effort).toMatchObject({ label: `Max`, rung: 4 });
    });

    it(`names the model alone when no tier was recorded, and says nothing when no model was`, () => {
        expect(runLook(`claude`, `claude-custom-model`, undefined, undefined)?.effort).toBeUndefined();
        expect(runLook(`claude`, undefined, `high`, undefined)).toBeUndefined();
    });

    it(`reads a spawned child's own turn, on its own provider`, () => {
        const look = childLook(spawned({ provider: `codex`, model: `gpt-x`, effort: `low` }), `claude`);
        expect(look.run).toMatchObject({ provider: `codex`, modelId: `gpt-x`, effort: { label: `Low`, rung: 0 } });
        expect(look.titleHint).toEqual({ title: providerLabel(`codex`) });
        expect(childLook(spawned({ provider: `claude` }), `claude`).titleHint).toBeUndefined();
    });

    it(`names the account that pays: a spawned child its own, an in-process one its parent's`, () => {
        const none = providerAccounts.value;
        const run = { model: `claude-custom-model` };
        // An id this window has no name for is left out: it would name nothing to a person.
        expect(childLook(spawned({ ...run, account: `acct-1` }), `claude`).run?.account).toBeUndefined();
        providerAccounts.value = {
            ...none,
            claude: [
                { id: `acct-1`, label: `Work`, connectedAt: 1 },
                { id: `parent-acct`, label: `Home`, connectedAt: 2 },
            ],
        };
        expect(childLook(spawned({ ...run, account: `acct-1` }), `claude`).run?.account).toBe(`Work`);
        expect(childLook(spawned(run), `claude`, `parent-acct`).run?.account).toBeUndefined();
        expect(childLook(inProcess(run), `claude`, `parent-acct`).run?.account).toBe(`Home`);
        providerAccounts.value = none;
    });

    it(`names only a chosen subagent type, and only in the title's hover`, () => {
        expect(childLook(inProcess({ description: `Scan`, agentType: `general-purpose` }), `claude`).titleHint?.title).toBe(`In-process`);
        expect(childLook(inProcess({ description: `Scan` }), `claude`).titleHint?.title).toBe(`In-process · Explore`);
    });

    it(`reads an in-process subagent's served model and tier on its parent's provider, keeping the note on where it opens`, () => {
        const look = childLook(inProcess({ model: `claude-opus-x`, effort: `max` }), `claude`);
        expect(look.run).toMatchObject({ provider: `claude`, modelId: `claude-opus-x`, effort: { label: `Max` } });
        expect(look.titleHint).toMatchObject({ note: expect.any(String) });
        expect(childLook(inProcess(), `claude`).run).toBeUndefined();
    });
});

// A spawned child the roster holds before the fleet does: its dashed row and the bar its press opens read it from here.
describe(`what a spawned child still waiting for its first turn says`, () => {
    const waiting = (over: Partial<SubagentSession> = {}): SubagentSession => inProcess({ id: `sub-1`, kind: `spawned`, agentType: `Codex`, status: `pending`, ...over });

    it(`runs on its own provider, at the tier it was told, and names it where its parent's differs`, () => {
        const look = childLook(waiting({ provider: `codex`, model: `gpt-x`, effort: `low` }), `claude`);
        expect(look.run).toMatchObject({ provider: `codex`, modelId: `gpt-x`, effort: { label: `Low` } });
        expect(look.titleHint).toEqual({ title: providerLabel(`codex`) });
        expect(childLook(waiting({ provider: `claude` }), `claude`).titleHint).toBeUndefined();
    });

    it(`says in one line what it starts on, never the sandbox's paragraph, else that its turn is about to begin`, () => {
        const said = `Waiting for a seat: 6 of your children are running, the most that may run at once (6).`;
        expect(childLook(waiting({ summary: said, waits: { on: `seat`, running: 6, most: 6 } }), `claude`)).toMatchObject({ hint: `Starts when a seat frees up`, glyph: { label: `Queued` }, working: false, since: 1_000 });
        // A sandbox older than the figures says nothing drawable, and its paragraph still stays off the screen.
        expect(childLook(waiting({ summary: said }), `claude`).hint).toBe(`Waiting for the sandbox to start its first turn`);
        expect(childLook(waiting({ status: `running`, summary: `` }), `claude`)).toMatchObject({
            hint: `Waiting for the sandbox to start its first turn`,
            glyph: { label: `Starting`, spin: true },
        });
    });

    it(`says why a start that never ran ended`, () => {
        const look = childLook(waiting({ status: `failed`, error: `Not started: the owner declined.`, endedAt: 2_000 }), `claude`);
        expect(look).toMatchObject({ hint: `Not started: the owner declined.`, at: 2_000, glyph: { class: `text-subtle` } });
    });
});

describe(`how a settled child stands`, () => {
    it(`keeps the ready ink while its work waits for its parent, among siblings drawn in the ledger's`, () => {
        expect(childLook(spawned({ status: `ready` }), `claude`).glyph).toMatchObject({ icon: `download`, label: `Ready to land`, class: `text-link` });
        expect(childLook(spawned({ status: `landed` }), `claude`).glyph).toMatchObject({ class: `text-subtle` });
    });
});

describe(`what a fresh session on the parent's work says it is`, () => {
    it(`names its kind, and what its review found once it reported`, () => {
        expect(childLook(spawned(), `claude`).fresh).toBeUndefined();
        expect(childLook(spawned({ fresh: { of: `p`, kind: `test`, at: 1 } }), `claude`).fresh).toMatchObject({ icon: `flask`, result: undefined, tone: `neutral` });
        const reviewed = spawned({ fresh: { of: `p`, kind: `review`, at: 1 }, review: { at: 2, source: `claude`, findings: 3, open: 2 } });
        expect(childLook(reviewed, `claude`).fresh).toMatchObject({ label: undefined, icon: `list-check`, result: `3 findings`, tone: `warning` });
        // Titled by its kind, its own title (which repeats the origin's name) in the hover.
        expect(childLook(reviewed, `claude`)).toMatchObject({ title: `Code review`, titleHint: { title: `child` } });
        const asked = spawned({ fresh: { of: `p`, kind: `ask`, at: 1 } });
        expect(childLook(asked, `claude`)).toMatchObject({ title: `child`, fresh: { label: `Fresh` } });
        const clean = spawned({ fresh: { of: `p`, kind: `review`, at: 1 }, review: { at: 2, source: `codex`, findings: 0, open: 0 } });
        expect(childLook(clean, `claude`).fresh).toMatchObject({ result: `no findings`, tone: `neutral` });
        expect(childLook(inProcess(), `claude`).fresh).toBeUndefined();
    });
});
