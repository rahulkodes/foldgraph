# Security Policy

## Supported versions

Security fixes target the latest `main` branch and the latest released `0.1.x` build. Older
commits and unmaintained forks are not supported.

## Reporting a vulnerability

**Do not open a public issue to report a security vulnerability.**

Please use GitHub's private vulnerability reporting:

1. Go to the [Security tab](https://github.com/rahulkodes/foldgraph/security) of the repository.
2. Click **Report a vulnerability** (direct link:
   [new security advisory](https://github.com/rahulkodes/foldgraph/security/advisories/new)).
3. Include the affected version or commit, platform, a description of the issue, steps to
   reproduce, and the impact you expect. Proof-of-concept files or logs are welcome.

The report stays private between you and the maintainers until an advisory is published. We aim to
acknowledge reports within three business days and will keep you updated on remediation and
coordinated disclosure. This is a volunteer-run project; there is no bug bounty program.

Please do not access, modify, or exfiltrate data that is not yours while testing, and give the
maintainers a reasonable opportunity to release a fix before public disclosure.

## Scope

In scope:

- The FoldGraph desktop app (`src/`, `src-tauri/`), including the pure core in
  `src-tauri/src/core/`, Tauri commands, and the renderer.
- Local filesystem safety: path traversal or symlink escapes, moves/copies outside the chosen
  root, unsafe trash/rename/undo behavior, and command or input injection.
- The security baseline described in [`README.md`](../README.md#security-baseline): CSP,
  capabilities, treating filenames as untrusted data, and safe DOM insertion.
- CI workflows, release configuration, and repository automation in `.github/` and `scripts/`.

Out of scope:

- Vulnerabilities requiring physical access to an unlocked machine or a compromised local OS
  account.
- Social engineering, spam, or denial-of-service against GitHub itself.
- Issues in third-party dependencies without a demonstrated impact on FoldGraph; please report
  those upstream (Dependabot alerts are enabled for this repository).
