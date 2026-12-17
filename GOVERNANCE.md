# Governance

FoldGraph is maintained by [@rahulkodes](https://github.com/rahulkodes). This document describes
who can do what in the repository, how the roles map to GitHub repository permissions, and how
people move up (or step down) the ladder.

## Role and permission ladder

GitHub repository permission values are shown in parentheses. The role names follow the
contributor ladder; the API values are what `scripts/setup-repo.sh` passes to GitHub.

| Role | GitHub role (API permission) | Can do | Cannot do |
| --- | --- | --- | --- |
| **Contributor** | None — works from a fork | Open issues, fork, create a branch in their fork, open a pull request, and participate in review discussions | Push branches to this repository, push to `main`, label or close other people's issues, merge pull requests |
| **Triager** | Triage (`triage`) | Label, assign, close, and reopen issues and pull requests; manage issue metadata and reproduce reports | Push code, merge pull requests, change repository settings |
| **Committer** | Write (`push`) | Push topic branches to this repository, create branches, merge approved pull requests (subject to branch protection), and help with review | Change repository settings, rulesets, labels, releases, or collaborator permissions |
| **Maintainer** | Maintain (`maintain`) or Admin (`admin`) | Triage and Committer tasks, plus repository settings, labels, topics, rulesets and branch protection, releases and tags, and—with `admin`—adding or removing collaborators and managing security settings | Delete or rewrite shared history or bypass the rules that protect `main` without an explicit emergency decision |

### Notes on GitHub permissions

- **Contributor** has no repository role. The contribution path is: fork, branch, commit, open a
  pull request against `main`. Branch protection on `main` requires a pull request, at least one
  approval, and a passing `verify` CI check.
- **Triager** (`triage`) can keep the issue tracker healthy without any code write access.
- **Committer** (`write`) is the GitHub "Write" role; the REST API calls it `push`. Committers can
  push branches and merge approved pull requests, but cannot change repository settings or the
  ruleset that protects `main`.
- **Maintainer** covers both GitHub's "Maintain" and "Admin" roles. `maintain` manages
  day-to-day settings, rulesets, and releases. `admin` additionally manages collaborator access and
  roles, security settings, and other sensitive operations. The repository owner
  ([@rahulkodes](https://github.com/rahulkodes)) holds `admin`.

## How someone moves up a level

Role changes are proposed in a repository issue or pull request and recorded in the repository's
access settings. The person's contributions and conduct are the main criteria; there are no
automatic promotions.

1. **Contributor → Triager**
   - **Approval:** any Maintainer.
   - **Expectation:** a sustained record of helpful contributions—well-formed issue reports,
     reproductions, documentation fixes, or thoughtful review comments—and agreement to follow the
     [Code of Conduct](.github/CODE_OF_CONDUCT.md).
   - **Action:** a Maintainer with `admin` runs
     `scripts/setup-repo.sh add-collaborator <username> triage` and notes the decision on the
     nominating issue.

2. **Triager → Committer**
   - **Approval:** one Maintainer, with notice to the owner.
   - **Expectation:** multiple merged pull requests that follow `CONTRIBUTING.md`, include tests,
     respect the security baseline and the `src-tauri/src/core/` purity rule, and show good
     judgment in review.
   - **Action:** a Maintainer with `admin` runs
     `scripts/setup-repo.sh add-collaborator <username> write`.

3. **Committer → Maintainer**
   - **Approval:** the owner ([@rahulkodes](https://github.com/rahulkodes)) in agreement with the
     existing Maintainers.
   - **Expectation:** sustained responsibility for reviews, releases, security response, or
     project direction, demonstrated over time.
   - **Action:** a Maintainer with `admin` runs
     `scripts/setup-repo.sh add-collaborator <username> maintain` (or `admin` only when full
     access is explicitly agreed).

## Stepping down and removal

- Anyone may step down at any time by opening an issue or contacting a Maintainer; the role is
  removed or reduced accordingly.
- Maintainers may remove a collaborator role for prolonged inactivity (generally six months
  without contributions or review activity) after a heads-up, or immediately for Code of Conduct
  violations or security abuse.
- Only a Maintainer with `admin` can change collaborator permissions. Removal is done in the
  GitHub repository settings; the setup script intentionally provides no destructive commands.
- Changes to this document follow the normal pull request review process, with approval from a
  Maintainer.

## Repository settings managed by Maintainers

The baseline settings applied by `scripts/setup-repo.sh` are:

- `main` branch protection: pull request required, at least one approving review, stale approvals
  dismissed on push, required CI check `verify`, force pushes and deletions blocked, merge and
  squash merges allowed (linear history not required).
- Repository metadata: description, website, topics, Issues enabled.
- Security: private vulnerability reporting and Dependabot alerts enabled.
- Labels: `kind/bug`, `kind/feature`, `kind/docs`, `good first issue`, `help wanted`,
  `area/graph`, `area/core`, `area/tests`, `priority/high`, `status/blocked`.

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for the contributor workflow and
[`.github/SECURITY.md`](.github/SECURITY.md) for private vulnerability reporting.
