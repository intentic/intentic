// Pins what starting and ending a skill's test writes: the settings' own list of them, every other test left as it stands,
// and the page's row moved at once and put back where the sandbox refuses.
import "@intentic/testing/dom";
import type { SkillTrial } from "@intentic/sandbox-contract/schemas/results";
import { type SandboxSettings, SandboxSettingsSchema, type SkillSummary } from "@intentic/sandbox-contract/schemas/settings";
import { QueryClient } from "@tanstack/vue-query";
import { stubGlobal, waitFor } from "@intentic/testing/bun";
import { computed } from "vue";
import { inSetup } from "../../../testing/inSetup";

stubGlobal(`localStorage`, { getItem: () => null, setItem: () => {}, removeItem: () => {} });

const { rpcKey } = await import("../../../lib/queryKeys");
const { useSkillTest } = await import("./skillTest");

const OTHER: SkillTrial = { skill: `motion`, since: `2026-12-01T00:00:00.000Z` };
const row = (over: Partial<SkillSummary>): SkillSummary => ({
    id: `notes`,
    name: `notes`,
    description: `Use when the user asks for notes.`,
    origin: `own`,
    enabled: true,
    switchable: true,
    editable: true,
    removable: true,
    testable: true,
    ...over,
});
const ended = { since: `2026-11-01T00:00:00.000Z`, outcome: `same` as const, with: { judged: 150, right: 120, failed: 3 }, without: { judged: 150, right: 121, failed: 3 }, side: 150 };

const saveTrials = jest.fn<(skillTrials: SkillTrial[]) => Promise<void>>();
let stop: (() => void) | undefined;

const pressed = (settings: SandboxSettings | undefined, skill: SkillSummary) => {
    const client = new QueryClient();
    client.setQueryData(rpcKey(`skills.list`), [skill, row({ id: `motion`, name: `motion` })]);
    const setUp = inSetup(() => useSkillTest({ settings: computed(() => settings), saveTrials, client }));
    stop = setUp.stop;
    const trialOf = (id: string): SkillSummary[`trial`] => client.getQueryData<SkillSummary[]>(rpcKey(`skills.list`))?.find((entry) => entry.id === id)?.trial;
    return { ...setUp.result, trialOf };
};

afterEach(() => {
    stop?.();
    saveTrials.mockReset();
});

test("a test started again is a new one, from nothing, and leaves the others as they stand", async () => {
    saveTrials.mockResolvedValue();
    const skill = row({ trial: ended });
    const { setTested, trialOf } = pressed(SandboxSettingsSchema.parse({ skillTrials: [{ skill: `notes`, since: ended.since }, OTHER] }), skill);
    setTested(skill, true);
    await waitFor(() => expect(saveTrials).toHaveBeenCalledTimes(1));
    const [kept, started] = saveTrials.mock.calls[0]?.[0] ?? [];
    expect(kept).toEqual(OTHER);
    expect(started?.skill).toBe(`notes`);
    expect(Date.parse(started?.since ?? ``)).toBeGreaterThan(Date.parse(ended.since));
    expect(trialOf(`notes`)).toMatchObject({ outcome: `running`, since: started?.since, with: { judged: 0 }, without: { judged: 0 } });
});

test("a refused stop puts the test back on the page and says why", async () => {
    saveTrials.mockRejectedValue(new Error(`The settings file is read-only.`));
    const skill = row({ trial: { ...ended, outcome: `running` } });
    const { setTested, testRefusal, trialOf } = pressed(SandboxSettingsSchema.parse({ skillTrials: [{ skill: `notes`, since: ended.since }] }), skill);
    setTested(skill, false);
    await waitFor(() => expect(testRefusal.value).toMatchObject({ detail: expect.any(String) }));
    expect(saveTrials).toHaveBeenCalledWith([]);
    expect(trialOf(`notes`)).toMatchObject({ outcome: `running`, since: ended.since });
});

test("nothing is written before the settings are read", () => {
    const { setTested } = pressed(undefined, row({}));
    setTested(row({}), true);
    expect(saveTrials).not.toHaveBeenCalled();
});
