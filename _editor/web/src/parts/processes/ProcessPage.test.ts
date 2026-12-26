import "@intentic/testing/dom";
import { realYield, stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { nextTick, reactive } from "vue";
import type { ProcessAction, ProcessReport } from "../../app/environments/processes/processReport";
import { mounting } from "../../testing/mounting";

// A process's page: every answer it takes goes to the run it was drawn for, and a page whose run is gone says how it
// ended only where that is known.

const { default: ProcessPage } = await import("./ProcessPage.vue");

const mount = mounting();

const MADE: ProcessReport = {
    id: `sandbox-setup:sbx_7`,
    kind: `sandbox-setup`,
    state: `done`,
    origin: `app`,
    subject: `shop`,
    sandboxId: `sbx_7`,
    percent: 100,
    actions: [`open`, `dismiss`],
};

const pageOf = (report: ProcessReport, id = report.id) => {
    const acts: [act: ProcessAction, need: string | undefined, sandboxId: string | undefined][] = [];
    const props = reactive<{ report: ProcessReport | undefined; id: string; onAct: (act: ProcessAction, need?: string, on?: ProcessReport) => void }>(
        {
            report,
            id,
            onAct: (act, need, on) => void acts.push([act, need, on?.sandboxId]),
        },
    );
    const el = mount(ProcessPage, props);
    return {
        el,
        acts,
        press: (label: string): void => [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === label)?.click(),
        goes: async (): Promise<void> => {
            props.report = undefined;
            await nextTick();
        },
        ending: () => [`done`, `gone`].find((end) => el.querySelector(`[data-process-${end}]`) !== null),
    };
};

it(`takes the answer to each thing a run asks, and to the run itself`, () => {
    const { acts, press } = pageOf({
        id: `pc-setup:this`,
        kind: `pc-setup`,
        state: `waiting`,
        origin: `app`,
        waitingFor: `consent`,
        needs: [{ id: `drive`, label: `Allow the D: drive`, actions: [`allow`, `deny`] }],
        actions: [`consent`, `use-hosted`, `stop`],
    });
    press(`Allow`);
    press(`Go ahead`);
    press(`Use a machine of ours instead`);
    expect(acts.map(([act, need]) => [act, need])).toEqual([
        [`allow`, `drive`],
        [`consent`, undefined],
        [`use-hosted`, undefined],
    ]);
});

it(`keeps a finished run's page once the app puts the run away, and its Open still carries the run`, async () => {
    const page = pageOf(MADE);
    await page.goes();
    expect(page.ending()).toBe(`done`);
    page.press(`Open shop`);
    expect(page.acts).toEqual([[`open`, undefined, `sbx_7`]]);
});

it.each([
    [`a run that left the list still running`, pageOf.bind(undefined, { ...MADE, state: `running`, actions: [`stop`] })],
    [`another run`, pageOf.bind(undefined, MADE, `sandbox-setup:sbx_8`)],
])(`does not claim %s ended well`, async (_which, open) => {
    const page = open();
    await page.goes();
    expect(page.ending()).toBe(`gone`);
    page.press(`Close`);
    expect(page.acts[0]?.[0]).toBe(`dismiss`);
});

it(`copies a need's note itself, never sending the press to the run`, async () => {
    const writeText = jest.fn(async (_text: string) => undefined);
    stubGlobal(`navigator`, { clipboard: { writeText } });
    try {
        const note = `Please allow Intentic on this PC.\nFile: intentic-machine 1.410.1`;
        const { acts, press } = pageOf({
            id: `agent-install:this`,
            kind: `agent-install`,
            state: `failed`,
            origin: `app`,
            failure: `Windows refused to save intentic-machine.exe.`,
            needs: [{ id: `security-software`, label: `Bitdefender is blocking it`, detail: note, actions: [`copy`] }],
            actions: [`retry`, `dismiss`],
        });
        press(`Copy the note`);
        await realYield();
        expect(writeText.mock.calls).toEqual([[note]]);
        expect(acts).toEqual([]);
    } finally {
        unstubAllGlobals();
    }
});
