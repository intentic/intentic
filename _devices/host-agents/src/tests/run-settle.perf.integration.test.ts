import { waitFor } from "@intentic/testing/bun";
import { createRun } from "../run.js";
import { CALL, said, watch, world } from "./world.js";

const TURNS = 4;

test(`settling and interrupting finished turns do not deep-clone frozen run rows`, async () => {
    const at = await world();
    const cloneSpy = jest.spyOn(globalThis, `structuredClone`);
    const arrayClones = (): number => cloneSpy.mock.calls.filter(([value]) => Array.isArray(value)).length;
    try {
        const procedures = () => at.agents.proceduresFor(at.folder);
        for (let turn = 1; turn <= TURNS; turn += 1) {
            await procedures().agent.run?.({ conversationId: `otter-k7mq`, prompt: `Hello ${turn}` }, CALL);
            await waitFor(async () => expect((await procedures().agents.get?.({ id: `otter-k7mq` }, CALL))?.turns).toBe(turn));
        }

        // Interrupt a live turn on close so interruptAll's settle path is measured alongside normal settlement.
        await procedures().agent.run?.({ conversationId: `otter-k7mq`, prompt: `wait` }, CALL);
        const beforeAttach = arrayClones();
        await watch(at.agents, at.folder, `otter-k7mq`, (watched) => said(watched.rows) === `waiting`);
        const attachClones = arrayClones() - beforeAttach;
        at.restarted();
        const measured = arrayClones() - attachClones;

        const kept = await procedures().agents.transcript?.({ id: `otter-k7mq` }, CALL);
        expect(kept?.messages.filter((row) => row.role === `user`).map((row) => row.text)).toEqual([`Hello 1`, `Hello 2`, `Hello 3`, `Hello 4`, `wait`]);
        expect(kept?.messages.filter((row) => row.role === `assistant`).map((row) => row.text)).toEqual([
            `Hi there`,
            `Hi there`,
            `Hi there`,
            `Hi there`,
            `waiting`,
        ]);

        // Verify attach still isolates emitted rows from the run's internal fold state.
        cloneSpy.mockRestore();
        const run = createRun(`run-check`, `otter-k7mq`, [{ role: `user`, text: `ping` }], () => 1_000);
        run.publish({ kind: `delta`, text: `pong` });
        run.finish(`settled`);
        let attachedText = ``;
        run.attach({
            emit: (frame) => {
                if (frame.kind === `attached` && frame.rows[1] !== undefined) {
                    frame.rows[1].text = `mutated`;
                    attachedText = frame.rows[1].text;
                }
            },
            close: () => undefined,
            closed: false,
        });
        expect(attachedText).toBe(`mutated`);
        expect(run.rows()[1]?.text).toBe(`pong`);

        const result = `turns=${TURNS + 1} rows=${kept?.messages.length ?? 0} isolated=${run.rows()[1]?.text ?? ``}`;
        if (process.env[`INTENTIC_PERF_PROBE`]) {
            process.stdout.write(`PERF host-agents-run-settle ${measured} ${result}\n`);
        } else {
            expect(measured).toBe(0);
        }
    } finally {
        cloneSpy.mockRestore();
        await at.dispose();
    }
});
