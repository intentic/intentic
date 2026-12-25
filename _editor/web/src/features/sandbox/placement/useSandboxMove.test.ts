// What is staged and the plan beside it always belong together: a plan answered late, for a move the reader has since
// replaced or put away, is never drawn as the one on screen.
import { useStaged } from "./useSandboxMove";

it("drops a plan answered after its ask was replaced or cancelled", async () => {
    const answers = new Map<string, (plan: string) => void>();
    const { staged, plan, stage, cancel } = useStaged((ask: string) => new Promise<string>((resolve) => answers.set(ask, resolve)));
    const first = stage(`omen`);
    const second = stage(`rog`);
    answers.get(`rog`)!(`rog fits`);
    await second;
    answers.get(`omen`)!(`omen is full`);
    await first;
    expect([staged.value, plan.value]).toEqual([`rog`, { state: `ready`, answer: `rog fits` }]);

    const third = stage(`marta`);
    cancel();
    answers.get(`marta`)!(`marta fits`);
    await third;
    expect([staged.value, plan.value]).toEqual([undefined, undefined]);
});
