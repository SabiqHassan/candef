---
name: research-company
description: Researches one Canadian defence, security, space or dual-use company for CANDEF and drafts its record. Use when asked to research, add, draft or update a company in research/. Checks identity, headquarters and eligibility first, cites a source and locator for every claim, and leaves everything proposed for the owner to approve.
---

# Research one company

Read [docs/RESEARCH_PROTOCOL.md](../../../docs/RESEARCH_PROTOCOL.md) in full before the first step, then follow it in order: identity, headquarters, eligibility, everything else. Record formats and commands are in [research/README.md](../../../research/README.md).

These rules hold at every step:

1. **Never invent anything.** What you cannot find is "not found", "undisclosed" or "not researched".
2. **Cite only pages you opened.** Search results, summaries and AI answers are clues, not evidence. The leads tools (`mcp/`) give clues too: open the government row before citing it.
3. **Match on two identifiers.** A government row belongs to a company only when the name and a business number or postal code agree.
4. **Read a site's robots.txt and terms before reading or saving its pages.** Never commit copied text.
5. **Everything stays `proposed`.** Never run `candef review`, `apply-decisions`, `retract` or `gov-accept`, and never write a `review` block.
6. **Stop when the company is not eligible.** Record the decision and why, and research no further.

Finish with `npm run candef -- validate`, then report: what is recorded, what was not found, where sources disagree, and what the owner has to decide.
