import { inject, type InjectionKey, provide } from "vue";

/** What a part of a document asks of the view it is in. */
export interface ReadingSeam {
    /** A link was pressed. */
    readonly follow: (url: string, event: MouseEvent) => void;
    /** A picture as an address this window may draw; nothing where its site has none there. */
    readonly picture: (url: string) => Promise<string | undefined>;
}

const KEY: InjectionKey<ReadingSeam> = Symbol(`reading`);

export const provideReading = (seam: ReadingSeam): void => provide(KEY, seam);

export const useReading = (): ReadingSeam => {
    const seam = inject(KEY);
    if (seam === undefined) {
        throw new Error(`A part of a document is drawn in ReadingView.vue alone.`);
    }
    return seam;
};
