import type { ShotPictures } from "@intentic/web/features/chat/transcript/shots/shotPictures";

// Where a shared conversation's pictures and pages are: files decrypted in the reader's browser, which the page that holds
// them names by blob: URL and frames itself (ConversationView.vue).
export interface ConversationHost {
    readonly pictures: ShotPictures;
    // What a page the agent showed loads in its frame, and what the host does once that frame has loaded.
    readonly page: {
        readonly src: (path: string) => string | undefined;
        readonly loaded: (frame: HTMLIFrameElement, path: string) => void;
    };
}
