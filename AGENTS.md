# Agent notes

## Architecture

`architecture/*.c4` is the source of truth for the component boundaries of `lib/`. CI runs
`npm run arch` (`archward`), with every strict option on in `architecture/config.json` and an empty
baseline.

- Before adding or moving code, find the owning component (`metadata.paths`) and respect its
  allowed dependencies. New files must be covered by a component's `paths`.
- Fix a failing check by changing the code. Do not add edges to the model or entries to
  `baseline.json` to make it pass, unless the new dependency is intended; then update the `.c4`
  files in the same change and explain why in the PR description.
- Keep `baseline.json` empty; do not add entries.
- Keep component descriptions and the paths they own in sync with the code.
