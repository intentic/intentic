import { heldReach } from "./heldReach";

describe(`heldReach`, () => {
    it(`reaches everything with no access holding it`, () => {
        expect(heldReach([])).toEqual({});
    });

    it(`reads one access as it is`, () => {
        const access = { areas: [`web/site/`, `gone`], credentials: { capabilities: [`github`], secrets: [] }, tools: { shell: false } };
        expect(heldReach([access])).toEqual(access);
    });

    it(`keeps only what every access allows when several hold it`, () => {
        const reach = heldReach([
            {
                areas: [`web/`, `docs/`],
                credentials: { capabilities: [`github`, `sentry`], secrets: [`DSN`] },
                aiAccounts: [`claude:a`, `openai:b`],
            },
            { areas: [`web/site/`], credentials: { capabilities: [`sentry`], secrets: [] }, aiAccounts: [`claude:a`], tools: { files: `read` } },
        ]);
        expect(reach).toEqual({
            areas: [`web/site/`],
            credentials: { capabilities: [`sentry`], secrets: [] },
            aiAccounts: [`claude:a`],
            tools: { files: `read` },
        });
    });

    it(`leaves nothing where two accesses share no folder`, () => {
        expect(heldReach([{ areas: [`web/`] }, { areas: [`docs/`] }]).areas).toEqual([]);
    });
});
