# Synthetic stress testing

Fictional data for scale and robustness testing. **Nothing here is real, nothing here is ever
published.** The generator (`pipeline/synthetic/stress.ts`) builds on the demo generator, so every
organization and source is fictional, sources use `example.invalid`, the corpus is flagged `isDemo`,
and its approvals are fixture reviews that the compiler refuses outside demo builds.

Isolation:

- the snapshot is written to the gitignored `.stress/public/data/stress/`, never to `public/`;
- only `vite build --mode stress` (reads `.env.stress`) serves that folder, into `dist-stress/`;
- every build removes any dataset folder other than its own (`vite.config.ts`);
- the beta release audit refuses `data/demo` and `data/stress` (`pipeline/release/beta.ts`).

## Commands

```
npm run stress:build -- --companies 3000          # build the snapshot only, print metrics
STRESS_COMPANIES=3000 npm run test:stress          # build, serve and measure the real app
```

The one-off probes behind the 2026-10-14 report (compile, layout, loader, search, workspace timings)
were removed on 2026-12-23; they are in Git history.

Results are merged into `results/<companies>.json`; `results/baseline/` holds the measurements taken
before the 2026-10-14 improvements. Findings and before/after numbers:
`docs/reports/scalability-2026-10-14.md`.
