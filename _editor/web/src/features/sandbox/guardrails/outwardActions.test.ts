// What Guardrails' outward-action rows are made of: one row per service an enabled extension declares actions for (an
// older daemon's fixed list for the extensions on) or that an answer still names, each answered by one guardrails item
// for the whole service, with the actions set apart from it.
import type { OutwardAction } from "@intentic/sandbox-contract/schemas/data-protection";
import { apartActions, legacyOutwardActions, outwardItems, serviceItem, serviceRows } from "./outwardActions";

const none: readonly OutwardAction[] = [];
// What a daemon serves for an enabled Slack extension: its declared actions that are more than reads.
const slack: readonly OutwardAction[] = [`slack.message.send`, `slack.message.edit`, `slack.reaction.add`, `slack.reaction.remove`].map((key) => ({
    key,
    extension: `intentic.slack`,
}));

it(`offers a service its enabled extension declares actions for, and nothing for one nobody declares`, () => {
    expect(serviceRows(none, [])).toEqual([]);
    const rows = serviceRows(slack, []);
    expect(rows.map((row) => row.service)).toEqual([`slack`]);
    expect(rows[0]?.keys).toEqual([`slack.message.send`, `slack.message.edit`, `slack.reaction.add`, `slack.reaction.remove`]);
});

it(`keeps offering a service an answer outlived its extension for, over the actions the answers name`, () => {
    expect(serviceRows(none, [`discord.message.send`])).toEqual([{ service: `discord`, keys: [`discord.message.send`] }]);
    // An answer for every action of a service names none of them: its row covers the whole service.
    expect(serviceRows(none, [`telegram.*`])).toEqual([{ service: `telegram`, keys: [] }]);
    // An answer on an action its extension no longer declares rides that extension's row only when the extension is gone.
    expect(serviceRows(slack, [`slack.messages.read`])[0]?.keys).not.toContain(`slack.messages.read`);
});

it(`never makes starting subagents a service row: it is a use case of its own`, () => {
    expect(serviceRows(none, [`agents.spawn`, `agents.spawn.codex`])).toEqual([]);
});

it(`offers an older daemon's fixed list for the extensions switched on, e-urzad's two services under the one extension`, () => {
    const older = legacyOutwardActions(new Set([`intentic.e-urzad`, `intentic.whatsapp`]));
    expect(serviceRows(older, []).map((row) => row.service)).toEqual([`whatsapp`, `ezdrp`, `edoreczenia`]);
    expect(legacyOutwardActions(new Set())).toEqual([]);
});

it(`answers a whole service with one guardrails item, and reads only outward actions' items`, () => {
    const [row] = serviceRows(slack, []);
    expect(serviceItem(row!)).toBe(`slack.*`);
    expect(
        outwardItems({ "outward.actions:slack.*": `queue`, "outward.actions:slack.reaction.add": `never`, "secrets.newHost:GITHUB_TOKEN": `ask` }),
    ).toEqual({ "slack.*": `queue`, "slack.reaction.add": `never` });
});

it(`says which actions were given an answer apart from their service's`, () => {
    const [row] = serviceRows(slack, []);
    expect(apartActions({ "slack.*": `queue`, "slack.reaction.add": `never` }, row!)).toEqual([{ key: `slack.reaction.add`, rule: `never` }]);
    expect(apartActions({ "slack.*": `queue` }, row!)).toEqual([]);
});
