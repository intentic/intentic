import { heldReach } from "./heldReach";

const AREAS = [
    { id: `site`, folders: [`web/site`] },
    { id: `web`, folders: [`web`] },
    { id: `docs`, folders: [`docs`] },
];

describe(`heldReach`, () => {
    it(`reaches everything with no access holding it`, () => {
        expect(heldReach([], AREAS)).toEqual({ folders: undefined, credentials: undefined, aiAccounts: undefined, tools: undefined });
    });

    it(`reads one access as it is, its areas as their folders`, () => {
        expect(
            heldReach([{ areas: [`site`, `gone`], credentials: { capabilities: [`github`], secrets: [] }, tools: { shell: false } }], AREAS),
        ).toEqual({
            folders: [`web/site`],
            credentials: { capabilities: [`github`], secrets: [] },
            aiAccounts: undefined,
            tools: { shell: false },
        });
    });

    it(`keeps only what every access allows when several hold it`, () => {
        const reach = heldReach(
            [
                {
                    areas: [`web`, `docs`],
                    credentials: { capabilities: [`github`, `sentry`], secrets: [`DSN`] },
                    aiAccounts: [`claude:a`, `openai:b`],
                },
                { areas: [`site`], credentials: { capabilities: [`sentry`], secrets: [] }, aiAccounts: [`claude:a`], tools: { files: `read` } },
            ],
            AREAS,
        );
        expect(reach).toEqual({
            folders: [`web/site`],
            credentials: { capabilities: [`sentry`], secrets: [] },
            aiAccounts: [`claude:a`],
            tools: { files: `read` },
        });
    });
});
