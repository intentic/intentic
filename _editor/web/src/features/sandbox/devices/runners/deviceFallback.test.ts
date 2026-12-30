import { agentFallback, runnerFallback, sandboxFallback, syncFallback } from "./deviceFallback";

// These lines are typed by a person into their own terminal when the app can't reach the machine, so each is asserted
// whole against the CLI surface it has to match (ic's main.blood, the machine agent's AGENT_VERB).

const shape = { memoryGib: 12, cpus: null, privileged: true, gpu: false };
// The machine a line is printed for is often one whose agent (and so its ic) is behind: an ic older than `--set` refuses
// it, so that machine is given the flags it has always taken.
const older = { takesSet: false };

test.each([
    [`ic's own verb, by slug`, sandboxFallback(`update`, `work`), `ic sandbox update work`],
    // The agent passes `-y` because it has no terminal to answer with; a person has one.
    [`a removal, keeping ic's confirmation`, sandboxFallback(`remove`, `work`), `ic sandbox remove work`],
    [`a rollback to an older kept version`, sandboxFallback(`rollback`, `work`, undefined, { to: `1.314.0` }), `ic sandbox rollback work --to 1.314.0`],
    [`a log tail, which ic has no verb for`, sandboxFallback(`logs`, `work`), `docker logs --tail 200 intentic-sandbox-work`],
    [
        `a whole shape`,
        sandboxFallback(`resources`, `work`, { shape, when: `now` }),
        `ic sandbox shape work --set memoryGib=12 --set cpus=null --set privileged=true --set gpu=false --when now`,
    ],
    [`letting a saved shape go`, sandboxFallback(`resources`, `work`, { forget: true }), `ic sandbox shape work --forget`],
    [
        `a shape on an older ic`,
        sandboxFallback(`resources`, `work`, { shape, when: `nextRestart` }, older),
        `ic sandbox reshape work --memory 12g --cpus default --privileged on --gpus off --later`,
    ],
    [`letting a shape go on an older ic`, sandboxFallback(`resources`, `work`, { forget: true }, older), `ic sandbox reshape work --forget`],
    [`the agent's restart`, agentFallback(`restart`), `intentic-machine run`],
    [`a runner's removal`, runnerFallback(`remove`, `rig-1`), `ic runner remove rig-1`],
    [`a switch on one pairing`, syncFallback(`mirror-off`, `s1`), `intentic-machine sync mirror off --sandbox s1`],
    [`the same switch on the whole machine`, syncFallback(`sync-unpair`, undefined), `intentic-machine sync uninstall`],
    // Each redeems a one-time token minted here, so a printed line would be spent before it was typed.
    [`an enrollment`, syncFallback(`sync-install`, `s1`), undefined],
    [`a runner's creation`, runnerFallback(`create`, `rig-1`), undefined],
])(`%s`, (_what, line, typed) => {
    expect(line).toBe(typed);
});
