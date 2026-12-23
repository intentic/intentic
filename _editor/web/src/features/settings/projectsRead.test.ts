import type { Loaded } from "@intentic/extension-api";
import { projectsRead } from "./projectsRead";

const READY: Loaded<unknown> = { state: `ready`, data: [], refreshing: false, refreshError: undefined };
const WAITING: Loaded<unknown> = { state: `waiting`, since: 0, retry: undefined };
const FAILED: Loaded<unknown> = { state: `failed`, error: `Not found`, retry: undefined };

it(`waits for what the open sandbox's repos could claim, so nothing is called unclaimed before that is known`, () => {
    expect(projectsRead(READY, WAITING)).toBe(WAITING);
    expect(projectsRead(READY, READY)).toBe(READY);
});

it(`does not wait for a sandbox that is asleep or refused, since the claims are the account's own`, () => {
    expect(projectsRead(READY, { ...WAITING, held: true })).toBe(READY);
    expect(projectsRead(READY, FAILED)).toBe(READY);
    expect(projectsRead(READY, { state: `idle` })).toBe(READY);
});

it(`says the claims' own wait and failure`, () => {
    expect(projectsRead(WAITING, READY)).toBe(WAITING);
    expect(projectsRead(FAILED, WAITING)).toBe(FAILED);
});
