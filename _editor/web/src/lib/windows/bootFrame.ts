// THE BOOT FRAME, TAKEN DOWN WHEN THE FIRST SCREEN IS UP (2026-12-14). index.html draws a frame of its own, the mark and
// "Opening your workspace…", with a Reload under it once the start has run past 10 s. It used to stand inside the
// element Vue mounts on, so the mount took it down. The first route still had its guards to pass then (the platform's
// session check, the sandbox list, the cache read back from disk), and while it waited the app drew nothing: a phone
// whose platform was slow to answer showed a bare canvas, with no word and nothing to press, for as long as the wait
// lasted. The frame now stands beside the mount and stays until App.vue says the first route has drawn, whether that
// navigation landed or failed.

/** index.html's frame, by its id there. */
export const BOOT_FRAME_ID = `boot`;

/** Takes the boot frame down, once: the first screen is drawn and stands in its place. */
export const dismissBootFrame = (): void => {
    globalThis.document?.getElementById(BOOT_FRAME_ID)?.remove();
};
