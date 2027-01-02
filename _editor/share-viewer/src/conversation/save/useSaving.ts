import { within } from "@intentic/base/async";
import type { SharePayload } from "@intentic/sandbox-contract/events/transcript";
import { t } from "@intentic/ui/i18n";
import { highlightsSettled } from "@intentic/ui/markdown";
import type { ChatTurn } from "@intentic/web/models/conversations/transcript/transcript";
import { onBeforeUnmount, onMounted, type Ref } from "vue";
import { saveBytes } from "../../download";
import type { ConversationHost } from "../host";
import { type ArticleFiles, articleOf, type SavedConversation } from "./article";
import { askedLine, askedTurns, entriesOf, pictureName } from "./entries";
import type { SavedFile } from "./files";
import { conversationMarkdown, entryMarkdown } from "./markdown";
import { createPaper, picturesReady } from "./paper";
import { createPaperPages } from "./paperPages";

/* WHAT A READER CAN TAKE AWAY. All of it is made here, in the page, from what it already decrypted: nothing is sent
   anywhere to be converted. What the page shows is what a file holds: with the steps folded they are left out of it. The
   data is the exception, and says so. */

export const FORMATS = [`pdf`, `word`, `page`, `markdown`, `json`] as const;
export type Format = (typeof FORMATS)[number];

export interface SavingSource {
    readonly payload: SharePayload;
    readonly host: ConversationHost;
    readonly turns: Ref<readonly ChatTurn[]>;
    readonly steps: Ref<boolean>;
    readonly facts: Ref<string>;
}

// How long a file waits for its code's colours and a print for the agent's pages: past it, it goes without.
const PATIENCE_MS = 4000;
const patiently = (work: Promise<unknown>): Promise<unknown> => within(work, PATIENCE_MS, undefined);

export const useSaving = ({ payload, host, turns, steps, facts }: SavingSource) => {
    const { pictures } = host;
    const called = (path: string): string => pictureName(path, pictures);
    const url = (path: string): string | undefined => pictures.picture(path, `view`)?.url;

    const conversation = (): SavedConversation => ({
        title: payload.title,
        facts: facts.value,
        entries: entriesOf(turns.value, { pictures, steps: steps.value }),
        asked: askedTurns(turns.value).map((turn) => askedLine(turn, pictures)),
    });

    const article = async (files: ArticleFiles): Promise<HTMLElement> => {
        const made = conversation();
        // Built once to ask for its code's colours, and again to keep once they are in.
        if (articleOf(made, { called, picture: () => undefined }).querySelector(`pre[data-lang]`) !== null) {
            await patiently(highlightsSettled());
        }
        return articleOf(made, files);
    };

    // The files that stand beside the words: every picture and page they name.
    const beside = (): readonly SavedFile[] =>
        conversation().entries.flatMap((entry) =>
            entry.parts.flatMap((part) => {
                const paths = part.kind === `pictures` ? part.paths : part.kind === `page` ? [part.path] : [];
                return paths.flatMap((path) => {
                    const held = host.file(path);
                    return held === undefined ? [] : [{ name: path, bytes: held.bytes }];
                });
            }),
        );

    const named = async (ending: string): Promise<string> => {
        const { fileStem } = await import(`./files`);
        return `${fileStem(payload.title, t(`viewer.save.untitled`))}.${ending}`;
    };

    const markdown = (options: { readonly beside?: (path: string) => string | undefined } = {}): string => conversationMarkdown(conversation(), { called, ...options });

    const saveMarkdown = async (): Promise<void> => {
        const files = beside();
        const text = new TextEncoder().encode(markdown(files.length === 0 ? {} : { beside: (path) => (host.file(path) === undefined ? undefined : path) }));
        const name = await named(`md`);
        if (files.length === 0) {
            saveBytes(name, `text/markdown`, text);
            return;
        }
        const { zipped } = await import(`./files`);
        saveBytes(await named(`zip`), `application/zip`, zipped([{ name, bytes: text }, ...files]));
    };

    const savePage = async (): Promise<void> => {
        const { dataAddress, pageInside, webPageOf } = await import(`./page`);
        const made = await article({
            called,
            picture: (path) => {
                const held = host.file(path);
                return held === undefined ? undefined : dataAddress(held.bytes, held.type);
            },
            page: (path, title, height) => {
                const held = host.file(path);
                return held === undefined ? undefined : pageInside(new TextDecoder().decode(held.bytes), title, height);
            },
        });
        saveBytes(await named(`html`), `text/html`, new TextEncoder().encode(webPageOf(made, payload.title)));
    };

    const saveWord = async (): Promise<void> => {
        const [{ wordDocumentOf }, { wordPicture }] = await Promise.all([import(`./word`), import(`./wordPictures`)]);
        const made = await article({ called, picture: url });
        const paths = new Set([...made.querySelectorAll(`img`)].map((picture) => picture.dataset[`path`] ?? ``));
        const drawn = await Promise.all(
            [...paths].map(async (path) => {
                const held = host.file(path);
                const address = url(path);
                return [path, held === undefined || address === undefined ? undefined : await wordPicture(address, held.type, held.bytes)] as const;
            }),
        );
        const bytes = wordDocumentOf(made, payload.title, new Map(drawn.flatMap(([path, picture]) => (picture === undefined ? [] : [[path, picture] as const]))));
        saveBytes(await named(`docx`), `application/vnd.openxmlformats-officedocument.wordprocessingml.document`, bytes);
    };

    const paper = createPaper();
    // From the article being laid out until the browser is done with it: some print only after the call has returned.
    let printing = false;

    const print = async (): Promise<void> => {
        const pages = createPaperPages(host.page);
        const sheet = await article({ called, picture: url, page: pages.frameOf });
        paper.lay(sheet, payload.title);
        await patiently(Promise.all([picturesReady(sheet), pages.ready()]));
        printing = true;
        window.print();
    };

    // The browser's own Print: the key press takes the way above, and its menu, which waits for nothing, gets the same
    // article with the agent's pages named.
    const onKey = (event: KeyboardEvent): void => {
        if (event.key.toLowerCase() === `p` && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) {
            event.preventDefault();
            void print();
        }
    };
    const onPrint = (): void => {
        if (!printing) {
            paper.lay(articleOf(conversation(), { called, picture: url }), payload.title);
        }
    };
    const onPrinted = (): void => {
        printing = false;
        paper.rest();
    };
    onMounted(() => {
        window.addEventListener(`keydown`, onKey);
        window.addEventListener(`beforeprint`, onPrint);
        window.addEventListener(`afterprint`, onPrinted);
    });
    onBeforeUnmount(() => {
        window.removeEventListener(`keydown`, onKey);
        window.removeEventListener(`beforeprint`, onPrint);
        window.removeEventListener(`afterprint`, onPrinted);
        paper.clear();
    });

    const SAVES: Readonly<Record<Format, () => Promise<void>>> = {
        pdf: print,
        word: saveWord,
        page: savePage,
        markdown: saveMarkdown,
        json: async () => saveBytes(await named(`json`), `application/json`, new TextEncoder().encode(`${JSON.stringify(payload, undefined, 2)}\n`)),
    };

    return {
        /** Makes the file and hands it to the browser; rejects where it could not be made. */
        save: (format: Format): Promise<void> => SAVES[format](),
        /** Whether Markdown brings files along, and so comes as an archive. */
        hasFiles: (): boolean => beside().length > 0,
        markdown: (): string => markdown(),
        /** What the agent answered in one turn, without who said it. */
        answer: (turn: ChatTurn): string =>
            entriesOf([turn], { pictures, steps: steps.value })
                .filter((entry) => entry.speaker === `agent`)
                .map((entry) => entryMarkdown(entry, { called }))
                .join(`\n\n`),
    };
};
