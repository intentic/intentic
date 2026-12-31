// WHERE THE IMAGE'S PROGRAM LIES, which `ic` needs to put it beside a running one (_hosts/ic/src/sandbox/switching). It rides
// the image in the `dev.intentic.program` label, so an `ic` of any age switches to a program laid out as its own release did it.
// Every path the `runtime` stage writes (image-top.mjs `touches`) is one of these, or a command in /usr/local/bin. The
// `system-part` check fails for one that is not, and `ic` recreates the container for it.

export const PROGRAM_LAYOUT = {
    // The daemon's module.
    main: "/opt/sandbox/dist/main.js",
    // Whole folders, which a program that was switched to runs from its own copy of. Code in them finds the others from where it
    // lies itself (_sandbox/sandbox/src/seams/program-root.ts), and an ENV that names one is told again by its new name.
    trees: ["/opt/castd", "/opt/extensions", "/opt/intentic-cli", "/opt/intentic-editor-copy", "/opt/sandbox", "/opt/webq-plugin"],
    // Files other programs read at a fixed place, or the folders that hold them: netd copies them there.
    files: ["/etc/fileq/ripgreprc", "/etc/gitattributes", "/opt/packs/messaging", "/root/.claude/skills"],
    // Only a new container's: they are the system part (_tools/checks/lib/system-part.mjs), or folders of the files above.
    still: [
        "/etc/claude-code/managed-settings.json",
        "/etc/fileq",
        "/opt/intentic-claude-policy",
        "/opt/packs",
        "/usr/local/bin/docker-entrypoint.sh",
    ],
};

const COMMAND = /^\/usr\/local\/bin\/[^/]+$/u;

/** The paths among `touches` that this layout has no place for. */
export const unplaced = (touches, { trees, files, still } = PROGRAM_LAYOUT) =>
    touches.filter(
        (path) => ![...trees, ...files, ...still].includes(path) && !files.some((file) => path.startsWith(`${file}/`)) && !COMMAND.test(path),
    );
