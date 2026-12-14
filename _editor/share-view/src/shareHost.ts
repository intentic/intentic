import { shareSurface } from "./shareSurface";

// Where a conversation's pictures and pages come from. Published into `public/`, they sit beside the page under
// `files/`, so a path is its own address; opened from a shared link (share-viewer), they are files decrypted in the
// reader's browser, and the page that holds them names each one's blob: URL and frames each page itself.
export interface ShareHost {
    // A picture's address for a path the conversation names (an attachment, a tool card's image), or undefined to
    // draw none.
    readonly picture: (path: string) => string | undefined;
    // What a page the agent showed loads in its frame, and what the host does once that frame has loaded.
    readonly page: {
        readonly src: (path: string) => string | undefined;
        readonly loaded?: (frame: HTMLIFrameElement, path: string) => void;
    };
    // Whether the page draws its own "Shared from Intentic" footer: a host with its own attribution says no.
    readonly footer: boolean;
}

// Published beside the page: a relative path is the address, anything absolute-looking is refused (shareSurface.ts).
export const publishedHost: ShareHost = {
    picture: (path) => shareSurface.imageUrl(path),
    page: { src: (path) => shareSurface.imageUrl(path) },
    footer: true,
};
