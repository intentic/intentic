import { farSandboxNote, pairableSandboxes, preferredSandbox } from "../ownSandboxes";

const SANDBOXES = [
    { id: `7e8d0ffa8bed`, name: `Ops box`, daemonUrl: `https://sandbox-7e8d0ffa8bed.example.com` },
    { id: `da29324afede`, name: `client`, daemonUrl: `https://sandbox-da29324afede.example.com` },
    { id: `ca724a4618f7`, name: `Client`, daemonUrl: null },
];

// The sandbox an agent's contact ask names, however the agent spelled it, and none when more than one answers to it.
it.each([
    [`Ops box`, `7e8d0ffa8bed`],
    [`ops-box`, `7e8d0ffa8bed`],
    [`7E8D0FFA8BED`, `7e8d0ffa8bed`],
    [`https://sandbox-da29324afede.example.com/`, `da29324afede`],
    [`sandbox-da29324afede.example.com`, `da29324afede`],
    [`client`, undefined],
    [`staging`, undefined],
    [` `, undefined],
    [undefined, undefined],
])(`finds %j as %p`, (asked, id) => {
    expect(preferredSandbox(SANDBOXES, asked)?.id).toBe(id);
});

it.each<[string, Partial<Parameters<typeof farSandboxNote>[0]>, string]>([
    [`asleep on its machine`, { sleep: { heardAt: `2026-11-11T11:59:00Z`, wakeable: true } }, `asleep`],
    [`asleep past waking`, { sleep: { heardAt: `2026-11-10T11:59:00Z`, wakeable: false } }, `asleep, its machine is off`],
    [`hosted`, { hosted: { state: `asleep`, region: `fra`, warm: true } }, `Intentic cloud · asleep`],
    [`hosted in a state this page cannot read`, { hosted: { state: `unknown`, region: `fra`, warm: true } }, `Intentic cloud`],
])(`says a sandbox is %s`, (_state, facts, note) => {
    expect(farSandboxNote({ hosted: null, hostReport: null, sleep: null, lastSeenAt: null, ...facts }, Date.parse(`2026-11-11T12:00:00Z`))).toBe(
        note,
    );
});

// Offered only where the reader may make a contact there as that sandbox: a maintainer's, on both sides.
it(`pairs with the reader's others they own or maintain, with an address, and never this one`, () => {
    const rows = [
        { id: `here`, tier: `owner`, daemonUrl: `https://here.test` },
        { id: `mine`, tier: `owner`, daemonUrl: `https://mine.test` },
        { id: `ops`, tier: `maintainer`, daemonUrl: `https://ops.test` },
        { id: `shared`, tier: `collaborator`, daemonUrl: `https://shared.test` },
        { id: `unfinished`, tier: `owner`, daemonUrl: null },
    ];
    expect(pairableSandboxes(rows, `here`).map((row) => row.id)).toEqual([`mine`, `ops`]);
});
