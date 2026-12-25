import type { MarkdownDecorator } from "@intentic/ui/markdown";
import { inject, type InjectionKey, provide } from "vue";
import type { ControlValue } from "./app/runApp";

/** What a part of a document asks of the place it is shown in. */
export interface DocumentSeam {
    /** Puts an offered reply where the reader writes, for them to send; absent where there is nowhere to write. */
    readonly says?: ((text: string) => void) | undefined;
    /** Opens a picture large. */
    readonly look: (src: string) => void;
    /** Goes over its prose before it is drawn. */
    readonly decorate?: MarkdownDecorator | undefined;
    /** What its fields and buttons reach; absent where no app draws it. */
    readonly controls?: AppControls | undefined;
}

export interface AppControls {
    readonly isRunning: () => boolean;
    /** Whether something its reader did is not yet on the screen the app drew. */
    readonly isBehind: () => boolean;
    readonly press: (id: string) => void;
    readonly change: (id: string, value: ControlValue) => void;
}

const KEY: InjectionKey<DocumentSeam> = Symbol(`document`);

export const provideDocument = (seam: DocumentSeam): void => provide(KEY, seam);
export const useDocument = (): DocumentSeam => inject(KEY, { look: () => {} });
