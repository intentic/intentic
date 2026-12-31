// A module of its own: the extension host's main thread reads it too, and holds none of what answering takes
// (threads/backend-threads-main.test.ts).

/** The extension a request is for, by its path; undefined for the host's own routes. */
export const extensionOfPath = (pathname: string): string | undefined => {
    const [, encoded] = /^\/(?:x|door|tools|approvals|fires|checks|apps|problems)\/([^/]+)/.exec(pathname) ?? [];
    return encoded === undefined ? undefined : decodeURIComponent(encoded);
};
