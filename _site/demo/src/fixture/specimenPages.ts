import type { TranscriptRow, TranscriptTool } from "@intentic/sandbox-contract/events/transcript";

// Pages an agent left as files, for the specimen's turn that hands over several at once: three ways one page could look,
// each an `index.html` in a folder of its own, which is how they come. Two in a look of their own, one in the chat's.

const FOLDER = `.intentic/records/artifacts/install-page`;

const QUIET = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Install page: one command, nothing else</title><style>
body{margin:0;background:#0f1514;color:#e6efe9;font:16px/1.5 ui-sans-serif,system-ui,sans-serif}
main{max-width:560px;margin:0 auto;padding:110px 32px;text-align:center}
h1{font-size:44px;line-height:1.05;letter-spacing:-.03em;margin:0 0 14px}
p{color:#9fb3a9;margin:0 0 30px}
code{display:block;background:#1a2422;border:1px solid #2c3b37;border-radius:10px;padding:16px 20px;font:15px ui-monospace,monospace;text-align:left}
b{color:#7fe0b4;font-weight:500}
</style></head><body><main><h1>One command.</h1><p>It checks your machine, installs, and tells you what it did.</p><code><b>$</b> curl -fsSL get.acme.dev | sh</code></main></body></html>
`;

const STEPS = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Install page: three steps with what you should see</title><style>
body{margin:0;background:#f7f3ec;color:#26211b;font:15px/1.5 Georgia,serif}
header{padding:34px 48px 20px}h1{margin:0;font-size:32px;letter-spacing:-.02em}
ol{list-style:none;margin:0;padding:0 48px;display:grid;grid-template-columns:repeat(3,1fr);gap:18px}
li{background:#fff;border:1px solid #e2d8c8;border-radius:12px;padding:18px}
i{display:grid;place-items:center;width:30px;height:30px;border-radius:50%;background:#c2562e;color:#fff;font:600 15px ui-sans-serif,sans-serif}
h2{font-size:18px;margin:12px 0 6px}p{margin:0;color:#6d6254}
pre{margin:14px 0 0;background:#26211b;color:#f1e7d6;border-radius:8px;padding:12px;font:12px/1.5 ui-monospace,monospace}
</style></head><body><header><h1>Up and running in three steps</h1></header><ol>
<li><i>1</i><h2>Get it</h2><p>Paste one line into a terminal.</p><pre>curl -fsSL
  get.acme.dev | sh</pre></li>
<li><i>2</i><h2>Sign in</h2><p>Your browser opens by itself.</p><pre>acme login
✓ hello, priya</pre></li>
<li><i>3</i><h2>Ship</h2><p>From any folder with a project in it.</p><pre>acme up
✓ live in 41 s</pre></li></ol></body></html>
`;

const COMPARED = `<h1>The three side by side</h1>
<style>h1{font-size:22px;letter-spacing:-.01em;margin:0 0 16px}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:11px 10px;border-bottom:1px solid var(--border)}th{color:var(--muted-foreground);font-weight:500}td b{color:var(--accent)}.bar{height:8px;border-radius:4px;background:var(--chart-2)}</style>
<table><tr><th>Layout</th><th>Words before the command</th><th>Finished, of 20</th><th style="width:34%"></th></tr>
<tr><td>Today's page</td><td>214</td><td>9</td><td><div class="bar" style="width:45%"></div></td></tr>
<tr><td>Three steps</td><td>11</td><td>16</td><td><div class="bar" style="width:80%"></div></td></tr>
<tr><td><b>One command</b></td><td>12</td><td>18</td><td><div class="bar" style="width:90%"></div></td></tr></table>
<p style="color:var(--muted-foreground)">Twenty people, one try each, on a machine that had never seen the tool.</p>
`;

/** Their text, by path (daemon/workspace/seed.ts). */
export const SPECIMEN_PAGES: readonly (readonly [string, string])[] = [
    [`${FOLDER}/one-command/index.html`, QUIET],
    [`${FOLDER}/three-steps/index.html`, STEPS],
    [`${FOLDER}/compared.html`, COMPARED],
];

const written = ([path, text]: readonly [string, string], index: number): TranscriptTool => ({
    id: `tc_spec_page_${index}`,
    name: `Write`,
    category: `edit`,
    status: `completed`,
    target: path,
    locations: [{ path }],
    content: [{ type: `diff`, path, newText: text }],
});

// The project's own pages the same turn touched, which nobody asked to be handed.
const touched = (path: string, index: number): TranscriptTool => ({
    id: `tc_spec_shell_${index}`,
    name: `Edit`,
    category: `edit`,
    status: `completed`,
    target: path,
    locations: [{ path }],
    content: [{ type: `diff`, path, oldText: `<title>Install</title>`, newText: `<title>Install Acme</title>` }],
});

export const SPECIMEN_PAGES_TURN: readonly TranscriptRow[] = [
    { role: `user`, text: `Show me two ways the install page could look, and how they compare.` },
    {
        role: `assistant`,
        text: `Two layouts and a comparison. One command wins on every count; the numbers are in the sheet too.`,
        tools: [
            ...SPECIMEN_PAGES.map(written),
            ...[`web/index.html`, `docs/install/index.html`].map(touched),
            {
                id: `tc_spec_sheet`,
                name: `Bash`,
                category: `execute`,
                status: `completed`,
                target: `python runs_to_sheet.py`,
                locations: [{ path: `install-runs.xlsx` }],
                content: [{ type: `text`, text: `` }],
            },
        ],
    },
];
