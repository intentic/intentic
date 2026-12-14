import type { ExtensionServerApi, ToolArguments, ToolCallContext, ToolResult } from "@intentic/extension-api";

/* THE KIT IN THE PERSON'S OWN BROWSER (2026-11-26, moved from the daemon's peer door). The browser extension they
   installed runs the kit itself (_devices/webext, kits/chatgpt), so a call here is that browser's own tool, reached
   through `api.ownerBrowser.call`, the door the agent's own calls take, where the browser's site switches and asks apply
   and the daemon adds the tickets its `files` are collected with. A slow answer (Deep research, agent mode, a picture)
   is collected with chatgpt_read, as in a sandbox account's browser.
   Until 2026-12-14 the kit's picture tool was filed here as a background job (`api.jobs.start`) in a lane of two per
   browser, since four calls averaged 345 s (the shinobi-society audit); it was retired with that lane for the images
   server's make_image, so nothing here is a job any more. */

type OwnerApi = Pick<ExtensionServerApi, "ownerBrowser">;

/** One call of the browser's own ChatGPT tool, answered as it answered. */
export const inOwnerBrowser = async (api: OwnerApi, context: ToolCallContext, browser: string, tool: string, args: ToolArguments): Promise<ToolResult> =>
    await api.ownerBrowser.call(context, { browser, tool, args });
