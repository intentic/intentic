// The dock's page, declared for the reason the editor's entry is (editor-entry.d.ts): _editor/web type-checks what is
// behind it.
import type { DockHost } from "@intentic/web/local-host";

export declare const openDock: (host: DockHost) => Promise<void>;
