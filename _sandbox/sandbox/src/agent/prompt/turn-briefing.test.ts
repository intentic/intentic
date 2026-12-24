import { type Role, TURN_BRIEFING_NOTES } from "@intentic/sandbox-contract/schemas/roles";
import { SETUP_NOTICE_TITLE, STALE_NOTICE_TITLE } from "../../workspace/layout/workspace-setup.js";
import { ROLE_NOTE_TITLE } from "../../roles/roles.js";
import { HANDOFF_STATE_NOTE_TITLE } from "./handoff-state.js";
import { briefingOf } from "./turn-briefing.js";
import { WORKSPACE_MAP_NOTE_TITLE } from "@intentic/agent-context/workspace-map";
import { LANDING_CHECKS_NOTE_TITLE } from "../../sessions/vocabulary/prompt-envelope.js";

const card = (briefing?: Role["briefing"]): Role => ({ id: "lean", capabilities: [], ...(briefing === undefined ? {} : { briefing }) });
const TITLES = [WORKSPACE_MAP_NOTE_TITLE, LANDING_CHECKS_NOTE_TITLE, HANDOFF_STATE_NOTE_TITLE, SETUP_NOTICE_TITLE, STALE_NOTICE_TITLE, ROLE_NOTE_TITLE];

test.each<[string, Role | undefined, readonly string[]]>([
    ["no card sends every note", undefined, TITLES],
    ["a card that named nothing sends every note", card(), TITLES],
    ["a named id drops its own note", card({ omit: ["map", "handoff"] }), [LANDING_CHECKS_NOTE_TITLE, SETUP_NOTICE_TITLE, STALE_NOTICE_TITLE, ROLE_NOTE_TITLE]],
    ["dependencies drops both of its notices", card({ omit: ["dependencies"] }), [WORKSPACE_MAP_NOTE_TITLE, LANDING_CHECKS_NOTE_TITLE, HANDOFF_STATE_NOTE_TITLE, ROLE_NOTE_TITLE]],
    // Who the turn acts as has no id, so no card can drop it.
    ["the most trimmed card still sends the role", card({ omit: TURN_BRIEFING_NOTES.map(({ id }) => id) }), [ROLE_NOTE_TITLE]],
])("%s", (_what, role, kept) => {
    expect(briefingOf(role).keep(TITLES.map((title) => ({ title, text: title }))).map(({ title }) => title)).toEqual([...kept]);
});

test("a note the profile goes without is not composed either", () => {
    const briefing = briefingOf(card({ omit: ["map"] }), ["handoff"]);
    expect([briefing.sends("map"), briefing.sends("handoff"), briefing.sends("checks")]).toEqual([false, false, true]);
});
