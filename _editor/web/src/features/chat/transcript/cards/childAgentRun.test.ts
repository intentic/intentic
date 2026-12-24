import type { ChildAgentAsk, ChildRun } from "@intentic/sandbox-contract/events/requests";
import type { ModelChoice } from "../../../../models/conversations/accounts/hostModelPicker";
import { advertisedLoops } from "../../../../models/providers/offeredLoops";
import { DEFAULT_EFFORT, DEFAULT_THINKING } from "../../../../models/providers/pickerRunSettings";
import { childRunFacts, childRunLine, childWordsGist, pickedChildRun } from "./childAgentRun";

const asked: ChildAgentAsk = { move: `spawn`, provider: `claude`, model: `claude-opus-4-6` };
const OPUS = { provider: `claude`, model: `claude-opus-4-6` } as const;

// The picker opens every knob at a state, never at "unset", so what it hands back for a child whose agent named no effort
// already carries the picker's default. Only what the owner moved counts, or opening it and pressing its bar would
// re-point the child and announce a change nobody made.
it.each<[string, Omit<ModelChoice, `label`>, Partial<ChildAgentAsk>, ChildRun | undefined]>([
    [`no change, for its opening state pressed as it stood`, { ...OPUS, effort: DEFAULT_EFFORT, thinking: DEFAULT_THINKING }, {}, undefined],
    [`the model alone, a knob the agent left to it staying so`, { provider: `claude`, model: `claude-sonnet-4-6`, effort: DEFAULT_EFFORT, thinking: DEFAULT_THINKING }, {}, { provider: `claude`, model: `claude-sonnet-4-6` }],
    [`the knobs the owner moved`, { ...OPUS, effort: `low`, thinking: false }, {}, { ...OPUS, effort: `low`, thinking: false }],
    [`the default, where the agent had named something else`, { ...OPUS, effort: DEFAULT_EFFORT }, { effort: `low` }, { ...OPUS, effort: DEFAULT_EFFORT }],
    [`the account the owner chose`, { ...OPUS, account: `second` }, {}, { ...OPUS, account: `second` }],
])(`reads the picker's answer as %s`, (_name, choice, ask, run) => {
    expect(pickedChildRun({ ...choice, label: `` }, { ...asked, ...ask })).toEqual(run);
});

it(`says what a run leaves unsaid only where somebody chose it: the account, the machine, a loop that is not the default`, () => {
    expect(childRunLine({ ...OPUS, fast: true })).toBe(`Opus 4.6 · Fast`);
    expect(childRunFacts(asked, asked)).toEqual([]);
    expect(childRunFacts({ ...asked, on: `here` }, { ...asked, account: `work` })).toEqual([`Account: work`, `In this sandbox`]);
    expect(childRunFacts(asked, { ...asked, harness: `claude-code` })).toEqual([]);
    expect(childRunFacts(asked, { provider: `codex`, model: `gpt-5.5`, harness: `claude-code` })).toEqual([`Through Claude Code`]);
    // A loop this daemon does not offer runs as the default, so it is not named.
    advertisedLoops.value = { codex: [`codex`, `opencode`] };
    try {
        expect(childRunFacts(asked, { provider: `codex`, model: `gpt-5.5`, harness: `opencode` })).toEqual([`Through OpenCode`]);
        expect(childRunFacts(asked, { provider: `codex`, model: `gpt-5.5`, harness: `claude-code` })).toEqual([]);
    } finally {
        advertisedLoops.value = undefined;
    }
});

it(`folds the parent's words to their section names, else their first line without its marks`, () => {
    expect(childWordsGist({ ...asked, message: `## Background\nThe repo…`, headings: [`Background`, `Goal`] })).toBe(`Background · Goal`);
    expect(childWordsGist({ ...asked, message: `\n- Port the \`parser\` **now**\nmore` })).toBe(`Port the parser now`);
});
