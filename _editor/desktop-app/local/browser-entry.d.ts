// Intentic Browser's own window, declared for the reason the editor's entry is (editor-entry.d.ts): _editor/web type-checks
// what is behind it.
import type { LocalBrowserHost } from "@intentic/web/local-host";

export declare const openBrowserWindow: (host: LocalBrowserHost) => Promise<void>;
