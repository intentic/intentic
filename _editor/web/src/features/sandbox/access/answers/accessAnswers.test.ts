import { memberAccess } from "@intentic/sandbox-contract/schemas/members";
import { profileAccess } from "@intentic/sandbox-contract/schemas/access-profiles";
import { type AccessAnswers, type AccessProblem, accessProblem, accessWord, facetsOf, withAgents, withFolders } from "./accessAnswers";

describe(`facetsOf`, () => {
    it(`asks each way of working only what means something to it`, () => {
        expect(facetsOf({ agents: `off` }, false)).toEqual([`folders`, `edit`]);
        expect(facetsOf({ agents: `run` }, true)).toEqual([`folders`, `edit`, `connections`, `ai`, `tools`, `extensions`]);
        expect(facetsOf({ agents: `chat` }, true)).toEqual([`folders`, `assistants`, `connections`, `ai`, `tools`, `extensions`]);
        expect(facetsOf({ agents: `home` }, false)).toEqual([`folders`]);
    });
});

describe(`a change to one answer`, () => {
    it(`takes editing by hand from a chat, and holds it to folders`, () => {
        expect(withAgents({ agents: `run`, edit: `all` }, `chat`)).toEqual({ agents: `chat`, assistants: undefined, edit: undefined, areas: [] });
        expect(withAgents({ agents: `run`, areas: [`web/`] }, `chat`).areas).toEqual([`web/`]);
    });

    it(`keeps the assistants listed where the way of working is picked again`, () => {
        expect(withAgents({ agents: `chat`, areas: [`web/`], assistants: [`maya`] }, `chat`)).not.toHaveProperty(`assistants`);
    });

    it(`never leaves editing outside the folders seen, nor a chat an assistant who works elsewhere`, () => {
        expect(withFolders({ edit: [`web/site/`, `docs/`] }, [`web/`], new Set())).toEqual({ areas: [`web/`], edit: [`web/site/`] });
        expect(withFolders({ edit: `all` }, [`web/`], new Set())).toEqual({ areas: [`web/`], edit: [`web/`] });
        expect(withFolders({ agents: `chat`, assistants: [`maya`, `owen`] }, [`web/`], new Set([`owen`])).assistants).toEqual([`owen`]);
        expect(withFolders({ edit: [`docs/`] }, undefined, new Set())).toEqual({ areas: undefined });
    });
});

describe(`accessProblem`, () => {
    // One rule for a person, a shared access and a role; until 2026-12-27 a shared access could be saved with nobody to talk to.
    it.each<[string, AccessAnswers, number | undefined, AccessProblem | undefined]>([
        [`a chat with no folder`, { agents: `chat`, areas: [] }, 0, `chatNeedsArea`],
        [`a chat nobody answers`, { agents: `chat`, areas: [`finance/`] }, 0, `chatReachesNobody`],
        [`a chat whose folders an older sandbox names`, { agents: `chat`, areas: [`finance`] }, undefined, undefined],
        [`folders narrowed to none`, { areas: [] }, undefined, `pickSeeArea`],
        [`editing narrowed to none`, { edit: [] }, undefined, `pickEditArea`],
        [`editing past what is seen`, { areas: [`web/`], edit: [`docs/`] }, undefined, `editOutsideSee`],
        [`agents on no account`, { agents: `run`, aiAccounts: [] }, undefined, `pickAiAccount`],
        [`nobody's agents on no account`, { agents: `off`, aiAccounts: [] }, undefined, undefined],
        [`no limit at all`, {}, undefined, undefined],
    ])(`reads %s`, (_, answers, reaches, problem) => {
        expect(accessProblem(answers, reaches)).toBe(problem);
    });
});

describe(`accessWord`, () => {
    it(`names an access by what its people can do`, () => {
        expect(accessWord(profileAccess({ agents: `off` }))).toBe(`sees`);
        expect(accessWord(profileAccess({}))).toBe(`runsAgents`);
        expect(accessWord(profileAccess({ agents: `off`, edit: [`web/`] }))).toBe(`edits`);
        expect(accessWord(profileAccess({ agents: `chat`, areas: [`support/`] }))).toBe(`chats`);
        expect(accessWord(profileAccess({ agents: `home` }))).toBe(`homeOnly`);
        expect(accessWord(memberAccess({ tier: `maintainer` }))).toBe(`manages`);
    });
});
