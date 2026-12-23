# webq

A CLI that fetches web pages for an agent as trimmed markdown cut to a token budget, and crawls a site into files, over one shared cache.

It does not handle pages behind a sign-in. The sandbox gives agents [its skill](plugin/skills/webq/SKILL.md), which says when to use it.

## Rules

- An empty app shell is rendered in Chromium only if that image pack is installed; otherwise the plain HTML is served and said so.
- Crawls stay on the start origin, obey `robots.txt` and report every skipped page.
- [fileq](../fileq) uses the `./dom` and `./markdown` exports.

## Usage

```sh
webq fetch https://docs.example.com/guide --query "rate limits"
webq crawl https://docs.example.com --max-pages 30
```

## Key files

- [src/app.ts](src/app.ts): the commands and their help.
- [src/lib/page.ts](src/lib/page.ts): one URL to one result: cache, fetch, browser.
- [src/lib/prune.ts](src/lib/prune.ts): drops navigation and page chrome.
- [src/lib/markdown.ts](src/lib/markdown.ts): HTML to markdown.
- [src/lib/crawl.ts](src/lib/crawl.ts): the bounded crawl.
