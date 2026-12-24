import { icPassArgs, withKeeper } from "./sandbox-cli.js";

// `intentic-machine sandbox …` decides nothing: each verb's flags reach ic spelled the way ic spells them, one not given
// or given off is not passed, and a missing slug is left for ic to resolve or refuse.
test.each([
    ["rollback", "work", { to: "1.4.1", skipPreflight: true }, ["sandbox", "rollback", "work", "--to", "1.4.1", "--skip-preflight"]],
    ["fix", undefined, { auto: true, yes: false, code: undefined }, ["sandbox", "fix", "--auto"]],
])("%s of %p with %p", (verb, slug, flags, argv) => {
    expect(icPassArgs(verb, slug, flags)).toEqual(argv);
});

// On is the key's absence, as every switch of this agent's; off is written down, and nothing else is touched.
test("the keeper's switch writes only an explicit off, and leaves the rest of the file alone", () => {
    const config = { agentUpdates: false, children: ["Ubuntu"] };
    expect(withKeeper(config, false)).toEqual({ ...config, sandboxKeeper: false });
    expect(withKeeper({ ...config, sandboxKeeper: false }, true)).toEqual(config);
});
