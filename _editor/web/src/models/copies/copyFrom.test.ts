import type { SandboxSummary } from "@intentic/api-contract";
import { sandboxSummary } from "../../testing/sandboxSummary";
import { copyAsk, copyPage, copySources, usualSource } from "./copyFrom";

const row = (id: string, more: Partial<SandboxSummary> = {}) =>
    sandboxSummary({ id, name: id, tier: `owner`, daemonUrl: `https://${id}.example`, lastSeenAt: `2026-12-01T00:00:00.000Z`, ...more });

describe(`the sandboxes to copy from`, () => {
    it(`offers the reader's own and the ones they fully run, never this one or one never set up`, () => {
        const rows = [
            row(`here`),
            row(`home`),
            row(`team`, { tier: `maintainer` }),
            row(`theirs`, { tier: `collaborator` }),
            row(`new`, { lastSeenAt: null }),
            row(`nowhere`, { daemonUrl: null }),
        ];
        expect(copySources(rows, `here`).map((each) => each.id)).toEqual([`home`, `team`]);
    });

    it(`offers a new sandbox the one the person pinned first, or their only other one, and guesses among none`, () => {
        const team = row(`team`, { tier: `maintainer` });
        const rows = [row(`here`), row(`b`), row(`a`), team];
        expect(usualSource(rows, `here`, [`gone`, `b`])?.id).toBe(`b`);
        expect(usualSource(rows, `here`, [`team`])).toBeUndefined();
        expect(usualSource([row(`here`), row(`a`), team], `here`, [])?.id).toBe(`a`);
        expect(usualSource([row(`here`), team], `here`, [])).toBeUndefined();
    });
});

describe(`the copy page's address`, () => {
    it(`carries the sandbox and the things, a comma in a name included`, () => {
        const pick = [`app:discord`, `files:a, b%2C.txt`];
        const { query } = copyPage({ from: `home`, pick });
        expect(query[`pick`]).toStartWith(`app:discord,`);
        expect(copyAsk(query)).toEqual({ from: `home`, pick });
    });

    it(`asks nothing where it names nothing`, () => {
        expect(copyAsk(copyPage().query)).toEqual({ from: undefined, pick: [] });
    });
});
