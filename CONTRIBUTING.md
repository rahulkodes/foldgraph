# Contributing to FoldGraph

Thanks for your interest in FoldGraph. This guide covers local setup, the checks your change must
pass, and how to open an issue or pull request. By participating you agree to follow our
[Code of Conduct](.github/CODE_OF_CONDUCT.md).

FoldGraph is built on **Tauri 2 + Rust + vanilla JavaScript** (plain ES modules, no bundler, no
React, no TypeScript). The product source of truth is
[`docs/design/PROMPT.md`](docs/design/PROMPT.md) and the architecture is recorded in
[`docs/decisions/0002-tauri-rewrite.md`](docs/decisions/0002-tauri-rewrite.md).

## Prerequisites

- **Rust** stable, at least 1.92 (`rust-version` in `src-tauri/Cargo.toml`), with `rustfmt` and
  `clippy`:
  ```bash
  rustup toolchain install stable --component rustfmt,clippy
  ```
- **Tauri CLI 2**:
  ```bash
  cargo install tauri-cli --version "^2"
  ```
- **Node.js 20+** for the pure layout regression harness. There are no npm dependencies and no
  `npm install` step; `package.json` only defines the `test:layout` script.

## Local development

```bash
cd src-tauri
cargo tauri dev      # compile and open the FoldGraph window
```

The first build compiles the Tauri dependency tree and can take several minutes. Stopping it with
Ctrl+C closes the app. Building a local bundle (`APPLE_SIGNING_IDENTITY="-" cargo tauri build`) is
documented in [`docs/packaging.md`](docs/packaging.md).

## Verification

Run these before opening a pull request; CI runs the same checks on `macos-latest` for every push
to `main` and every pull request.

From the repository root:

```bash
npm run test:layout   # equivalent to: node --test scripts/layout-test.mjs
bash -n scripts/setup-repo.sh
```

From `src-tauri/`:

```bash
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

Tests create temporary trees only; they never touch real user folders. The renderer has no
separate lint or build step because it is plain ES modules served as-is.

## Architecture pointers

- [`docs/decisions/0001-product-shape-and-design.md`](docs/decisions/0001-product-shape-and-design.md)
  — branch-group layout and design decisions.
- [`docs/decisions/0002-tauri-rewrite.md`](docs/decisions/0002-tauri-rewrite.md) — Tauri/Rust
  architecture and the retired Electron implementation.
- [`docs/agent-adapter.md`](docs/agent-adapter.md) — the command bus, plan lifecycle, approval
  rules, and security boundary.
- `src-tauri/src/core/` — pure core (scan, plan, apply, undo, journal, settings). **It must not
  import `tauri`**; a unit test enforces this so the core stays testable and portable. Keep Tauri
  wiring in `commands.rs` / `state.rs` and the UI in `src/`.
- [`README.md`](README.md#security-baseline) — security baseline: resolve every path against the
  canonical root, treat filenames as untrusted data, and never use `innerHTML` for user content.

Avoid unrelated refactors, drive-by formatting, or changes to product behavior in a docs or
tooling pull request.

## Branch naming and commits

- Work on a branch and open a pull request against `main`. Do not push directly to `main`.
- Human branches use `feat/<slug>` or `fix/<slug>` (for example `feat/search-shortcut` or
  `fix/rename-conflict`). Automation branches use `agent/<role>/<ticket>`.
- Use [Conventional Commits](https://www.conventionalcommits.org/) with a short scope where it
  helps: `feat(graph): ...`, `fix(core): ...`, `docs: ...`, `test: ...`, `chore: ...`.
- Sign off every commit under the [Developer Certificate of Origin](https://developercertificate.org/):

  ```bash
  git commit -s -m "fix(core): reject escaping symlink targets"
  ```

  `-s` adds `Signed-off-by: Your Name <you@example.com>` using your Git identity. By signing off
  you certify you have the right to submit the contribution. If you forgot, run
  `git commit --amend -s --no-edit` before pushing.

FoldGraph's current `LICENSE` is proprietary; do not add third-party code, assets, or dependencies
unless their licence is compatible and you disclose it in the pull request.

## Pull requests

Open an issue first for larger bugs, features, or behavior changes so the approach can be discussed
before you write code. Small fixes and documentation improvements can go straight to a pull request.
Use the issue forms when opening issues and fill in the pull request template.

Keep each pull request focused on one change and make sure that:

- [ ] `npm run test:layout`, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, and
      `cargo test` pass locally.
- [ ] New behavior has tests, and existing tests were not weakened to make a change pass.
- [ ] Documentation (`README.md`, `docs/`, command tables) is updated when commands or behavior
      change.
- [ ] Commits follow Conventional Commits and carry a DCO sign-off (`git commit -s`).
- [ ] No secrets, credentials, `.env` files, or generated build output are committed.
- [ ] Security-sensitive behavior follows the repository's security baseline.

## Review expectations

- CI must be green: the required check is the `verify` job in
  [`.github/workflows/ci.yml`](.github/workflows/ci.yml).
- `main` is protected: a pull request, at least one approving review, and a passing CI check are
  required before merge. Stale approvals are dismissed when new commits are pushed. Force pushes
  and branch deletion are blocked.
- [@rahulkodes](https://github.com/rahulkodes) is the CODEOWNER and is requested automatically.
  Reviewers check correctness, tests, security (path handling, untrusted names, CSP), and the
  `src-tauri/src/core/` purity rule.
- Address review comments with new commits rather than force-pushing over history. Keep replies
  focused, and re-request review when ready.
- Merge strategy follows the existing history: merge commits and squash merges are allowed; linear
  history is not required. Do not merge your own pull request unless you are a Maintainer handling
  an approved external contribution.

## Issues and community

- Use the issue forms for [bug reports](.github/ISSUE_TEMPLATE/bug_report.yml) and
  [feature requests](.github/ISSUE_TEMPLATE/feature_request.yml).
- Report security vulnerabilities privately as described in [`SECURITY.md`](.github/SECURITY.md);
  do not open public issues for them.
- Roles, permissions, and how to become a Triager, Committer, or Maintainer are documented in
  [`GOVERNANCE.md`](GOVERNANCE.md).
