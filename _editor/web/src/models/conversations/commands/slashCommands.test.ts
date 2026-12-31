import type { AgentCommand } from "@intentic/sandbox-contract/events/requests";
import { LOCAL_COMMANDS, localRunOf, offeredCommands, slashRows, slashRunOf } from "./slashCommands";

// Pins which `/` names the composer answers itself, how a clash with the agent's list settles (Claude Code's rule: a
// command somebody wrote keeps its name, the agent's built-in gives it up, an alias stays ours), and which drafts are
// prose after all.

const EVERY = offeredCommands({ guest: false, maintainer: true });
const AGENT: AgentCommand[] = [
    { name: `compact`, description: `Free up context.`, builtin: true },
    { name: `usage`, description: `The CLI's own usage panel.`, builtin: true },
    { name: `color`, description: `Set the prompt bar color.`, builtin: true },
    { name: `__remote-workflow`, description: `Plumbing.`, builtin: true },
    { name: `code-review`, description: `Review the diff.`, builtin: true },
    { name: `todo`, description: `The owner's own todo skill.`, builtin: false },
];
const names = (rows: readonly { readonly name: string }[]): string[] => rows.map((row) => row.name);

describe(`the / list`, () => {
    it(`puts ours first and keeps the agent's commands that no name of ours replaces`, () => {
        const rows = slashRows(EVERY, AGENT);
        expect(names(rows)).toEqual([...LOCAL_COMMANDS.map((spec) => spec.name), `compact`, `code-review`, `todo`]);
        expect(rows.find((row) => row.name === `usage`)?.local).toBe(`usage`);
    });

    it(`gives a name to a command somebody wrote, while the alias stays ours`, () => {
        const rows = slashRows(EVERY, [...AGENT, { name: `usage`, description: `The team's usage skill.`, builtin: false }]);
        expect(rows.filter((row) => row.name === `usage`)).toEqual([{ name: `usage`, description: `The team's usage skill.`, builtin: false }]);
        expect(localRunOf(`/usage`, rows, EVERY)).toBeUndefined();
        expect(localRunOf(`/cost`, rows, EVERY)).toEqual({ kind: `run`, name: `usage`, args: ``, typed: `cost` });
    });
});

describe(`a draft`, () => {
    const rows = slashRows(EVERY, AGENT);

    it(`runs here when its whole first word is one of ours, its words after it the arguments`, () => {
        expect(localRunOf(`  /model  opus 4  `, rows, EVERY)).toEqual({ kind: `run`, name: `model`, args: `opus 4`, typed: `model` });
        expect(localRunOf(`/new`, rows, EVERY)).toEqual({ kind: `run`, name: `clear`, args: ``, typed: `new` });
    });

    it(`goes to the agent as before when it is the agent's command, a path, prose or a bare slash`, () => {
        expect(localRunOf(`/compact keep the API notes`, rows, EVERY)).toBeUndefined();
        expect(localRunOf(`/todo buy milk`, rows, EVERY)).toBeUndefined();
        expect(slashRunOf(`/todo buy milk`, rows)?.name).toBe(`todo`);
        expect(localRunOf(`/ext/deployments looks off`, rows, EVERY)).toBeUndefined();
        expect(localRunOf(`/usages are spiking`, rows, EVERY)).toBeUndefined();
        expect(localRunOf(`what does /usage show?`, rows, EVERY)).toBeUndefined();
        expect(localRunOf(`/`, rows, EVERY)).toBeUndefined();
    });

    it(`offers a guest /clear only where it starts a topic in their own chat, and says which of the two it does`, () => {
        const guest = { guest: true, maintainer: false };
        expect([offeredCommands(guest).has(`clear`), offeredCommands({ ...guest, topics: true }).has(`clear`)]).toEqual([false, true]);
        const said = (topics: boolean) => slashRows(EVERY, AGENT, topics).find((row) => row.name === `clear`)?.description;
        expect([said(false), said(true)]).toEqual([expect.stringContaining(`new chat`), expect.stringContaining(`new topic`)]);
    });

    it(`is answered as unavailable when it names one of ours this reader is not offered`, () => {
        const guest = offeredCommands({ guest: true, maintainer: false });
        expect(localRunOf(`/model sonnet`, slashRows(guest, AGENT), guest)).toEqual({ kind: `unavailable`, typed: `model` });
        expect(localRunOf(`/settings`, slashRows(guest, AGENT), guest)).toEqual({ kind: `unavailable`, typed: `settings` });
    });
});

