// Pins what a switch of mode says before it is saved: each rule the sandbox would take over, in acting order, what it
// does besides them, then who reads plain words; nothing to take over is said too; back to hands-on changes nothing at once
// but what a turn cut short does, which follows the mode unless each ending was answered apart.
import "@intentic/testing/dom";
import { managedRule } from "@intentic/sandbox-contract/schemas/sandbox-mode";

const { modeSwitchLines } = await import(`./useSandboxMode`);

test(`taking over names each rule it would switch on, then the words`, () => {
    expect(modeSwitchLines(`hands-on`, `hands-off`, [managedRule(`version`)])).toEqual([
        `Finished work goes in by itself.`,
        `Saved versions are backed up wherever this project has a remote.`,
        `A turn cut short by a usage limit, an outage or a stop is sent on by itself, a few tries at most.`,
        `Changes made elsewhere are brought in as they arrive.`,
        `Your own edits are saved after a quiet moment.`,
        `Everyone who hasn't picked their own words here sees plain ones.`,
    ]);
});

test(`a sandbox already doing all three is told it stays that way`, () => {
    const lines = modeSwitchLines(`hands-on`, `hands-off`, [managedRule(`land`), managedRule(`version`), managedRule(`push`)]);
    expect(lines[0]).toContain(`stays that way`);
    expect(lines).toHaveLength(5);
});

test(`going back to hands-on changes nothing at once, and no switch says nothing`, () => {
    expect(modeSwitchLines(`hands-off`, `hands-on`, [])).toEqual([
        `Nothing changes right away: what happens to finished work stays as it is, and is yours to change from now on.`,
        `A turn cut short by a usage limit, an outage or a stop waits for you to send it on.`,
    ]);
    expect(modeSwitchLines(`hands-off`, `hands-off`, [])).toEqual([]);
});

test(`endings answered apart from the mode leave the turn-break line out`, () => {
    const lines = modeSwitchLines(`hands-off`, `hands-on`, [], { limit: `move`, outage: `retry`, stopped: `retry` });
    expect(lines).toHaveLength(1);
    expect(modeSwitchLines(`hands-off`, `hands-on`, [], { limit: `move` })).toHaveLength(2);
});
