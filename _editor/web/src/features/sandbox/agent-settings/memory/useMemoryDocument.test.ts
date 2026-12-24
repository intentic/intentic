import "@intentic/testing/dom";
import { inSetup, provided } from "../../../../testing/inSetup";
import { DOCUMENT_FILES, type DocumentFiles, useMemoryDocument } from "./useMemoryDocument";

const saveText = jest.fn<DocumentFiles[`saveText`]>();
const workspace: DocumentFiles = { readFile: async () => ``, saveText };
const page = () => inSetup(() => useMemoryDocument(`project/AGENTS.md`), { provides: [provided(DOCUMENT_FILES, workspace)] });

it(`keeps an unwatched save refusal and holds a remounted tab until its retry lands without losing later edits`, async () => {
    const { result: opened, stop: leave } = page();
    await opened.load();
    opened.draft.value = `first edit`;
    const refused = Promise.withResolvers<void>();
    saveText.mockImplementationOnce(() => refused.promise);
    const pending = opened.commit(opened.draft.value);
    leave();
    refused.reject(new Error(`disk full`));
    await pending;

    const { result: retry, stop: leaveAgain } = page();
    await retry.load();
    expect(retry.error.value?.detail).toContain(`disk full`);
    expect(retry.draft.value).toBe(`first edit`);
    const writing = Promise.withResolvers<void>();
    saveText.mockImplementationOnce(() => writing.promise);
    const written = retry.commit(retry.draft.value);
    leaveAgain();
    const { result: current } = page();
    expect(current.saving.value).toBe(true);
    await current.commit(`duplicate`);
    current.draft.value = `later edit`;
    writing.resolve();
    await written;
    expect(current.onDisk.value).toBe(`first edit`);
    expect(current.draft.value).toBe(`later edit`);
    expect(current.error.value).toBeUndefined();
    expect(current.saving.value).toBe(false);
});
