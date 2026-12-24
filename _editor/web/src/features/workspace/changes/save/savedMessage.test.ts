import type { GitChange, RepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { savedMessage } from "./savedMessage";

const change = (path: string, status: GitChange[`status`] = `modified`): GitChange => ({ path, status });
const repo = (name: string, sides: Partial<Pick<RepoChanges, `conflicted` | `staged` | `unstaged` | `origins` | `truncated`>>): RepoChanges => ({
    repo: name,
    conflicted: [],
    staged: [],
    unstaged: [],
    ...sides,
});

const agents = { "a.md": [`agent-1`] };
const sentence = { subject: `Raise the price`, note: `Prices changed` };

it(`spends a landing's own sentence, trailers and all, when the whole tree is that one landing`, () => {
    const repos = [repo(`root`, { unstaged: [change(`a.md`)], origins: agents }), repo(`site`, { staged: [change(`b.md`)], origins: { "b.md": [`agent-1`] } })];
    expect(savedMessage(repos, () => sentence)).toEqual({ message: `Raise the price\n\nRelease-Note: Prices changed`, from: `agent-1` });
    // A rename out of the landing is still the landing's.
    const renamed = repo(`root`, { staged: [{ path: `new.md`, from: `a.md`, status: `renamed` }], origins: agents });
    expect(savedMessage([renamed], () => sentence).from).toBe(`agent-1`);
    // Still being drafted, refused, or never asked for.
    expect(savedMessage(repos, () => undefined).from).toBeUndefined();
});

it.each([
    [`two assistants' work`, { unstaged: [change(`a.md`), change(`b.md`)], origins: { ...agents, "b.md": [`agent-2`] } }],
    [`a file the owner edited`, { unstaged: [change(`a.md`), change(`mine.md`)], origins: agents }],
    [`a list the daemon cut, whose missing rows could be anyone's`, { unstaged: [change(`a.md`)], origins: agents, truncated: { staged: 0, unstaged: 40 } }],
    [`a clean tree`, {}],
])(`credits nobody for %s`, (_, sides) => {
    expect(savedMessage([repo(`root`, sides)], () => sentence).from).toBeUndefined();
});
