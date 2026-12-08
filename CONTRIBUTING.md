# Contributing

## Commits and PR titles

This repo uses [Conventional Commits](https://www.conventionalcommits.org/), enforced in CI by commitlint (`commitlint.config.js`).

```
type(scope): subject
```

- Types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
- Scope is optional and free-form. Examples from the history: `server`, `web`, `format`, `deploy`, `auth`.
- The subject must not end with a period; the whole header is at most 100 characters.
- Breaking changes: add `!` after the type or scope (`feat(server)!: ...`) or a `BREAKING CHANGE:` footer.
- Bodies and trailers such as `Co-Authored-By:` are fine; there is no line-length limit on them.

PR titles must follow the same format, because squash-merge uses the title as the commit message. CI checks both the PR's commits and its title.

## Checking locally

```sh
git fetch origin main
pnpm lint:commits    # lints origin/main..HEAD; needs origin/main fetched
```

Optional commit-msg hook (not installed for you):

```sh
printf '#!/bin/sh\nexec pnpm exec commitlint --edit "$1"\n' > .git/hooks/commit-msg
chmod +x .git/hooks/commit-msg
```
