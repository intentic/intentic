import { homeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { t } from "@intentic/ui/i18n";
import { homeWords, titleWords } from "./titleWords";

const id = `c1`;
const title = `Remove menu descriptions and mode picker`;
const titleShort = { subject: `Menu`, detail: `descriptions, mode picker` };

test.each<[string, Parameters<typeof titleWords>[0], string, ReturnType<typeof titleWords>]>([
    [`a removal strikes what goes`, { id, title, titleShort, titleAction: `remove` }, title, { ...titleShort, mark: `gone` }],
    [`a fix marks what is broken`, { id, title, titleShort, titleAction: `fix` }, title, { ...titleShort, mark: `broken` }],
    [`any other work leaves the detail plain`, { id, title, titleShort, titleAction: `audit` }, title, titleShort],
    [`a subject alone has nothing to mark`, { id, title, titleShort: { subject: `Menu` }, titleAction: `remove` }, title, { subject: `Menu` }],
    [`a title nobody shortened is drawn whole`, { id, title, titleAction: `fix` }, title, undefined],
    [`an automation's run goes by its stack's name`, { id, title, titleShort, titleAction: `fix` }, `docs-after-land`, undefined],
    [`a chat with no card is drawn whole`, undefined, title, undefined],
])(`%s`, (_name, agent, shown, words) => {
    expect(titleWords(agent, shown)).toEqual(words);
});

test(`a home says whose it is: your assistant for its own person, their name to anyone else, and a rename as it was given`, () => {
    const home = { id: homeConversationId(`ada@example.com`), home: true, title: `Home of Ada Lovelace`, titleShort: { subject: `Home`, detail: `Ada Lovelace` } } as const;
    const subject = t(`home.title`);
    const words = (me?: string) => titleWords(home, home.title, me);
    expect(words(`Ada@example.com`)).toEqual({ subject, detail: t(`agents.titleWords.yourAssistant`) });
    expect(words(`bo@example.com`)).toEqual({ subject, detail: `Ada Lovelace` });
    expect(words()).toEqual({ subject, detail: `Ada Lovelace` });
    expect(titleWords({ id: home.id, home: true, title: `My workshop` }, `My workshop`, `ada@example.com`)).toBeUndefined();
    expect(homeWords({ id, title, titleShort }, title, `ada@example.com`)).toBeUndefined();
});
