// Whether this page is built from code no release holds: a dev server, or a production build of a checkout, a branch or
// main between releases (vite.shared's RELEASE is null for those). Such a page can be ahead of every sandbox release,
// so a sandbox missing its parts may have nothing newer to update to. Under bun test RELEASE is absent and DEV is set.
export const pageIsUnreleased = (): boolean => Boolean(import.meta.env.DEV) || import.meta.env.RELEASE === null;
