// No literal control characters (a NUL, etc.) in tracked text: invisible in an editor, but git, grep and every diff
// viewer read the file as binary. Held here and by the `bytes-edit` write rule, both reading
// @intentic/constants/control-bytes.
import { byteName, escapeFor, firstForbiddenByte, isBinaryPath, isForbiddenByte } from "../constants/src/control-bytes.mjs";

// The same bytes as one class, since most files hold none and a regex says so without walking them here.
const FORBIDDEN = new RegExp(`[${Array.from({ length: 128 }, (_, byte) => byte).filter(isForbiddenByte).map(escapeFor).join("")}]`, "u");

export const rules = [
    {
        id: "control-chars",
        subjects: (path) => !isBinaryPath(path),
        allow: false,
        find: (text) => {
            const found = FORBIDDEN.test(text) ? firstForbiddenByte(Buffer.from(text)) : undefined;
            return found === undefined ? [] : [{ line: found.line, why: `literal ${byteName(found.byte)}: write it as an escape (${escapeFor(found.byte)}) so the file stays text` }];
        },
        heading: "a literal control character: git, grep and every diff viewer read the file as binary",
    },
];
