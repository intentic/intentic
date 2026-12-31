import "@intentic/testing/dom";
import { messageDraftsKey, storedValue, storeJson } from "../../app/storage/browserStorage";
import { type AnsweredMessage, draftLine, keepMessageDraft, messageDraft } from "./messageDrafts";

// A message half written to a contact comes back after a reload, which this page's storage stands in for: each case
// writes under a sandbox of its own, and reads what a page opened later would.

const NONE = { subject: ``, files: [] };
const answered: AnsweredMessage = { id: `0190a5b2-0000-7000-8000-000000000001`, thread: `t1`, direction: `in`, text: `Which two? `.repeat(100), attachments: [] };
// The drafts of `from` as a page that never wrote them finds them.
const reloaded = (from: string, contact: string) => {
    storeJson(messageDraftsKey(`${from}-reloaded`), JSON.parse(storedValue(messageDraftsKey(from)) ?? `{}`));
    return messageDraft({ sandbox: `${from}-reloaded`, contact });
};

it(`brings back the words, the subject and what they answer, and leaves the files to be picked again`, () => {
    keepMessageDraft({ sandbox: `s1`, contact: `ada` }, { text: `Both of them`, subject: `October`, files: [new File([`a`], `a.csv`)], answers: answered });
    expect(reloaded(`s1`, `ada`)).toEqual({ text: `Both of them`, subject: `October`, files: [], answers: { ...answered, text: answered.text.slice(0, 240) } });
    expect(reloaded(`s1`, `bob`)).toBeUndefined();
});

it(`keeps the chat a message is for, picked before a word is written, and the chat it answers`, () => {
    const from = { ...answered, text: `Which two?`, fromChat: `quiet-finch` };
    keepMessageDraft({ sandbox: `s3`, contact: `ada` }, { text: ``, ...NONE, chat: `brisk-wren`, answers: from });
    expect(reloaded(`s3`, `ada`)).toMatchObject({ chat: `brisk-wren`, answers: { fromChat: `quiet-finch` } });
    keepMessageDraft({ sandbox: `s3`, contact: `ada` }, { text: ``, ...NONE, chat: `brisk-wren` });
    expect(messageDraft({ sandbox: `s3`, contact: `ada` })?.chat).toBe(`brisk-wren`);
    // A pick alone is nothing the list calls a draft.
    expect(draftLine(messageDraft({ sandbox: `s3`, contact: `ada` }))).toBeUndefined();
});

it(`keeps another window's draft to another contact, and leaves nothing behind once all are sent`, () => {
    const ada = { sandbox: `s2`, contact: `ada` };
    keepMessageDraft(ada, { text: `Hello`, ...NONE });
    // Written by another window since.
    storeJson(messageDraftsKey(`s2`), { ada: { text: `Hello`, subject: `` }, bob: { text: `Later`, subject: `` } });
    keepMessageDraft(ada, { text: `Hello there`, ...NONE });
    expect([reloaded(`s2`, `ada`)?.text, messageDraft({ sandbox: `s2-reloaded`, contact: `bob` })?.text]).toEqual([`Hello there`, `Later`]);

    keepMessageDraft({ sandbox: `s2`, contact: `bob` }, undefined);
    keepMessageDraft(ada, { text: ``, ...NONE });
    expect([messageDraft(ada), storedValue(messageDraftsKey(`s2`))]).toEqual([undefined, undefined]);
});

it(`says a draft in one line: its words, else its subject, else its files`, () => {
    const files = [new File([`a`], `a.csv`), new File([`b`], `b.csv`)];
    expect([
        draftLine({ text: ` Yes,\n keep it `, subject: `Total`, files }),
        draftLine({ text: `  `, subject: `Total`, files }),
        draftLine({ text: ``, subject: ``, files }),
        draftLine(undefined),
    ]).toEqual([`Yes, keep it`, `Total`, `a.csv, b.csv`, undefined]);
});
