import { codeLangForPath } from "@intentic/code-read";
import { formatOf } from "@intentic/ui/file-format";
import { onScopeDispose, type Ref, watch } from "vue";
import { useMonaco } from "../../files/useMonaco";

const REST_MS = 1_000;

interface Reads {
    /** The file on screen, which asks for the editor itself where it needs it. */
    readonly open: Ref<string | undefined>;
    /** The file whose diff is on screen, or on its way there. */
    readonly diff: Ref<string | undefined>;
    /** The language the next file is likely in. */
    readonly lang: () => string | undefined;
}

/**
 * When a phone loads the code editor (Monaco and its Shiki bridge): once the reader has reached into the files and rests,
 * rather than up front (useMonaco.ts warmMonaco) or at the touch, since it holds a phone's page for half a second, just as
 * what was touched is drawn. The one press that cannot wait for a rest is one on a diff.
 */
export const useEditorWarmth = ({ open, diff, lang }: Reads) => {
    const { warmEditor } = useMonaco();
    let resting: ReturnType<typeof setTimeout> | undefined;
    const warmAtRest = (): void => {
        clearTimeout(resting);
        resting = setTimeout(() => {
            if (open.value === undefined) {
                warmEditor(lang());
            }
        }, REST_MS);
    };
    onScopeDispose(() => clearTimeout(resting));

    // Loaded while the file's two sides are read, as soon as the press that asked for them has been drawn. Left to the
    // viewer, which is there only once they are, a diff tapped straight after Changes opened came 0.3 s later (2026-12-26).
    watch(
        diff,
        (path) => {
            const needed = path === undefined || formatOf(path).reads !== undefined ? undefined : codeLangForPath(path);
            if (needed !== undefined) {
                requestAnimationFrame(() => setTimeout(() => warmEditor(needed)));
            }
        },
        { immediate: true },
    );
    return { warmAtRest };
};
