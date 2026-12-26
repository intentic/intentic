import { onScopeDispose, type Ref } from "vue";
import { useMonaco } from "../../files/useMonaco";
import { useEditorFor } from "../../viewers/diffReady";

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

    useEditorFor(() => diff.value);
    return { warmAtRest };
};
