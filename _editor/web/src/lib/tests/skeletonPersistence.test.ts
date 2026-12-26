// The sweep keeps each sandbox's newest imprints of two kinds apart: a view's own (`sandbox.secrets`) or a page's
// (`route:`, `hub:`, `ext:`), and the many of one kind (`diff:${path}`, a transcript per conversation). Pinned: each kind
// keeps exactly its newest `cap`, so a day of opened files can never push the settings pages out; and only views and
// pages are lent to a sandbox that has not drawn them yet.
import "@intentic/testing/dom";
import { lendsAcross, outgrown } from "../skeletonPersistence";

it(`keeps the newest imprints of each kind up to the cap, a page counted with the views`, () => {
    const names = [`sandbox.secrets`, `diff:c.ts`, `route:/s/a/settings/secrets`, `sandbox.areas`, `diff:a.ts`, `diff:b.ts`];
    const { kept, dropped } = outgrown(
        names.map((name, at) => ({ name, at })),
        2,
    );
    expect(kept.map((entry) => entry.name)).toEqual([`sandbox.areas`, `route:/s/a/settings/secrets`, `diff:b.ts`, `diff:a.ts`]);
    expect(dropped.map((entry) => entry.name)).toEqual([`sandbox.secrets`, `diff:c.ts`]);
});

it(`lends another sandbox a view's look and a page's, never one item's`, () => {
    const names = [`sandbox.secrets`, `route:/s/a/settings`, `ext:run/run`, `diff:src/app.ts`, `chat.transcript:c1`];
    expect(names.filter(lendsAcross)).toEqual([`sandbox.secrets`, `route:/s/a/settings`, `ext:run/run`]);
});
