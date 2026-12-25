import type { S2sContactTask, S2sThreadSummary } from "@intentic/sandbox-contract/schemas/s2s";
import { S2sGrantsSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { fingerprintGroups, givenToAgent, messagesBadge, withGrants } from "./messagesView";

// What the Messages page works out from the daemon's answers before drawing anything: its badge, what an agent may be
// given, a fingerprint read aloud and a contact's grants.

const summary = (id: string, unread: number): S2sThreadSummary => ({
    id,
    contact: `c-${id}`,
    contactName: id,
    scope: { kind: `sandbox` },
    last: { at: 1, direction: `in`, preview: `…` },
    unread,
    messages: 3,
    undelivered: 0,
});
const task = (requestId: string, state: S2sContactTask[`state`]): S2sContactTask => ({
    contact: `research`,
    contactName: `research-desk`,
    requestId,
    conversationId: `link-${requestId}`,
    state,
    askedAt: 1,
    updatedAt: 1,
});

it(`badges threads with something unread, not the messages in them, the requests, and the tasks that wait for the owner`, () => {
    const threads = [summary(`a`, 4), summary(`b`, 0), summary(`c`, 1)];
    const tasks = [task(`a`, `held`), task(`b`, `running`), task(`c`, `held`), task(`d`, `declined`), task(`e`, `finished`)];
    expect(messagesBadge({ threads, requests: 3 }, tasks)).toBe(7);
    // Read before the threads are: the tasks still count.
    expect(messagesBadge(undefined, tasks)).toBe(2);
    expect(messagesBadge(undefined)).toBe(0);
});

it(`offers an agent a contact's received words and reports, nothing sent and nothing the app settles itself`, () => {
    expect(givenToAgent({ direction: `in`, kind: `message` })).toBe(true);
    expect(givenToAgent({ direction: `in`, kind: `report` })).toBe(true);
    expect(givenToAgent({ direction: `out`, kind: `message` })).toBe(false);
    expect(givenToAgent({ direction: `in`, kind: `contact.request` })).toBe(false);
    expect(givenToAgent({ direction: `in`, kind: `task.update` })).toBe(false);
    expect(givenToAgent({ direction: `in`, kind: `attestation.issued` })).toBe(false);
});

it(`groups a fingerprint in fours to compare aloud, and keeps one it does not know whole`, () => {
    const real = `isk1:abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrst`;
    const { prefix, groups } = fingerprintGroups(real);
    expect([prefix, groups.length, groups[0]]).toEqual([`isk1:`, 13, `abcd`]);
    expect(`${prefix}${groups.join(``)}`).toBe(real);
    expect(fingerprintGroups(`nocolon`)).toEqual({ prefix: ``, groups: [`nocolon`] });
});

it(`gives, replaces and takes away the files grant by its presence, keeping the rest`, () => {
    const none = S2sGrantsSchema.parse({ report: true });
    const given = withGrants(none, { files: { folders: [`docs`], write: false } });
    expect(given.files).toEqual({ folders: [`docs`], write: false });
    expect(given.report).toBe(true);
    expect(withGrants(given, { wake: true }).files).toEqual({ folders: [`docs`], write: false });
    expect(withGrants(given, { files: { folders: [`docs`, `specs`], write: true } }).files).toEqual({ folders: [`docs`, `specs`], write: true });
    expect(`files` in withGrants(given, { files: null })).toBe(false);
});
