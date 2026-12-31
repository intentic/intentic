import { titleWords } from "./titleWords";

const title = `Remove menu descriptions and mode picker`;
const titleShort = { subject: `Menu`, detail: `descriptions, mode picker` };

test.each<[string, Parameters<typeof titleWords>[0], string, ReturnType<typeof titleWords>]>([
    [`a removal strikes what goes`, { title, titleShort, titleAction: `remove` }, title, { ...titleShort, mark: `gone` }],
    [`a fix marks what is broken`, { title, titleShort, titleAction: `fix` }, title, { ...titleShort, mark: `broken` }],
    [`any other work leaves the detail plain`, { title, titleShort, titleAction: `audit` }, title, titleShort],
    [`a subject alone has nothing to mark`, { title, titleShort: { subject: `Menu` }, titleAction: `remove` }, title, { subject: `Menu` }],
    [`a title nobody shortened is drawn whole`, { title, titleAction: `fix` }, title, undefined],
    [`an automation's run goes by its stack's name`, { title, titleShort, titleAction: `fix` }, `docs-after-land`, undefined],
    [`a chat with no card is drawn whole`, undefined, title, undefined],
])(`%s`, (_name, agent, shown, words) => {
    expect(titleWords(agent, shown)).toEqual(words);
});
