/* WHAT A VISITOR MAY SEND, AND HOW FAST: one list for the widget, which says so before anything leaves the page, and the
   backend, which holds it. Imported by the widget's bundles, so nothing here may import anything.

   Generous in size and strict in pace (2026-12-31, the owner): people send long error logs and heavy pictures, and one of
   them costs a sandbox little. A thousand small messages, or somebody else's film collection, is what overloads it. */

/** The longest message kept whole. Anything longer joins the message as a text file, which the widget does by itself. */
export const VISITOR_TEXT_MAX = 20_000;

/** One file, and how many go with one message. */
export const FILE_BYTES_MAX = 50 * 1024 * 1024;
export const FILES_MAX = 10;
/** A file travels in parts, since a public door takes a megabyte at most (extension-manifest PUBLIC_ROUTE_BODY_MAX). */
export const PART_BYTES_MAX = 1024 * 1024;

/** The reactions either side may leave. */
export const REACTIONS = [`👍`, `❤️`, `😂`, `🎉`, `😮`, `😢`, `🙏`, `👎`] as const;

/** How long "is writing" stands after the last word of it. */
export const WRITING_MS = 7_000;
