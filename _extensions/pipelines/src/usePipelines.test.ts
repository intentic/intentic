import { pipelineRun } from "./testing";
import { fixParams } from "./usePipelines";

// What a Fix press asks of the daemon, which holds no chat pick of its own: a plain press once opened an unpinned fix on
// Claude for an owner whose only provider was Z.ai, while the button named the model a new chat would open on.
const run = pipelineRun({ runId: 41 });
const standing = { provider: `zai`, model: `glm-4.6`, label: `GLM-4.6` };
const pick = { provider: `codex`, model: `gpt-5.1-codex`, label: `GPT-5.1 Codex`, effort: `high` };
const booking = { sendAt: 1_900_000_000_000, sendAtReopen: true as const };

it.each<[string, Omit<Parameters<typeof fixParams>[0], "run">, object]>([
    [`the button's model as a fallback, which a pinned one outranks`, { standing }, { fallback: { agent: `zai`, model: `glm-4.6` } }],
    // An empty model is bad input the sandbox refuses the whole press for.
    [`no fallback while the chat default names no model`, { standing: { ...standing, model: `` } }, {}],
    [
        `the caret's model as the pick`,
        { standing, pick, mode: `start-over` },
        { pick: { agent: `codex`, model: `gpt-5.1-codex`, effort: `high` }, mode: `start-over` },
    ],
    [
        `a booked press's model outright, since it waits for that model's allowance`,
        { standing, booking },
        { pick: { agent: `zai`, model: `glm-4.6` }, ...booking },
    ],
    [`force only when pressed over the verdict`, { standing: { ...standing, model: `` }, force: true }, { force: true }],
    [`the step an agent is to take, in the words the reader said yes to`, { standing: { ...standing, model: `` }, step: `Renew the key.` }, { step: `Renew the key.` }],
])(`a press sends %s`, (_, press, sent) => {
    expect(fixParams({ run, ...press })).toEqual({ repo: `web`, runId: 41, ...sent } as ReturnType<typeof fixParams>);
});
