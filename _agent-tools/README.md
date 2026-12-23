# Agent tools

The tools an agent runs inside a sandbox: compiler-backed rename and diagnostics, binary files and web pages read as short markdown, the CLI framework those share, and the ripgrep searches behind the editor's search box.

| Package | Role |
| --- | --- |
| [lsp](lsp) | TypeScript rename and type errors. |
| [fileq](fileq) | Reads documents, PDFs, images and archives. |
| [webq](webq) | Fetches web pages. |
| [agent-cli](agent-cli) | What `fileq` and `webq` share. |
| [text-search](text-search) | The search box's text and file-name search. |
