# CANDEF

A map of **Canadian companies in defence, security, space and dual-use technology**, for investors and analysts. It shows who funded them, which federal contracts and grants they hold, and where each fact comes from.

**Live site:** https://sabiqhassan.github.io/candef/

![The 3D map: companies, investors and government bodies, joined only where a record documents the link](docs/map.png)

## What it does

- **Explorer.** A 3D or 2D map and a list, seen by capital, government money or industry, with a page for every company. Every published fact links to its source.
- **Leads.** A search over about 8,100 companies found in 2.6 million federal grant and contract records. These are **unverified leads** and are labelled that way.
- **Ask in plain language.** A question box on the Leads page. It uses your own Anthropic API key, which goes only from your browser to Anthropic and is gone when you reload.
- **MCP server.** [`mcp/`](mcp/README.md) lets any MCP-compatible AI app search the same leads.

## How I built it

I'm a commerce student, not a software engineer. I decided what CANDEF covers, what counts as proof and what gets published. AI agents wrote the code: Claude Code did most of it, and Codex built some separate parts and reviewed others. Automated tests run on every change.

The full history, the research records and my approvals are in a private repository. This one gets a copy of the code when I publish, which is why it has so few commits.

## Where AI is trusted, and where it isn't

| AI may                                                  | AI may not                                            |
| ------------------------------------------------------- | ----------------------------------------------------- |
| Draft a company's record, with a source for every claim | Approve or publish anything                           |
| Suggest leads and possible errors                       | Count as a source; the original page has to be opened |
| Turn a question into search filters                     | Answer from its own memory                            |

A government record is matched to a company by name **and** a second identifier, such as a business number or postal code. What isn't known is shown as undisclosed, not found or not yet researched.

## What I got wrong

- **I counted contracts more than once.** The government lists a contract again each time it changes, and the Leads page added up every listing. One company showed $34.1M in defence contracts; the right figure was $12.9M. About 2,700 leads were too high.
- **I dropped contracts without noticing.** When a contract fitted two entries for the same company, the code skipped it. That hid a company with $11.2M in National Defence contracts.
- **I took a contract at face value.** One that looked like proof of defence work was for turning old tanks into monuments. The answer was in the comments column.
- **I overbuilt the checking.** Three overlapping review systems became one, and the code shrank by about 30%.

## Run it

```
npm ci
npm run dev        # the app, on fictional demo data
npm test
npm run build
```

React, TypeScript, Vite, Three.js and Zod, tested with Vitest and Playwright.

**Corrections and takedowns:** sabiqhassan1234@gmail.com
