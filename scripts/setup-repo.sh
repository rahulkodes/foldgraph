#!/usr/bin/env bash
# Repository setup for rahulkodes/foldgraph.
#
# Applies GitHub repository metadata, labels, security toggles, and `main` branch protection.
# Also documents how to grant collaborator roles on the Contributor/Triager/Committer/Maintainer
# ladder described in GOVERNANCE.md.
#
# REQUIREMENTS
#   * GitHub CLI (`gh`) installed and authenticated: https://cli.github.com/
#   * The authenticated account must have ADMIN permission on the repository. Without admin,
#     calls fail with HTTP 403/404; ask a repository admin (or the owner) to run the script.
#
# USAGE
#   scripts/setup-repo.sh
#       Apply repository settings (safe to re-run; no destructive calls).
#
#   scripts/setup-repo.sh add-collaborator <username> <triage|write|maintain>
#       Invite or update a collaborator at the given role. `write` maps to the GitHub API
#       permission `push`. Requires admin on the repository.
#
# EXAMPLES
#   scripts/setup-repo.sh
#   scripts/setup-repo.sh add-collaborator alice triage     # label/assign/close issues & PRs
#   scripts/setup-repo.sh add-collaborator bob write        # push branches, merge approved PRs
#   scripts/setup-repo.sh add-collaborator carol maintain   # settings, rulesets, releases
#
# OPTIONAL ENVIRONMENT
#   REPO=rahulkodes/foldgraph   Repository in OWNER/NAME form
#   BRANCH=main                 Protected branch
#   REQUIRED_CHECK=verify       Required status check context (the CI job name in ci.yml)
#
# The script is idempotent: it updates values in place and never deletes branches, tags,
# labels, issues, or other repository content.
set -euo pipefail

REPO="${REPO:-rahulkodes/foldgraph}"
BRANCH="${BRANCH:-main}"
REQUIRED_CHECK="${REQUIRED_CHECK:-verify}"

DESCRIPTION="See a folder as an interactive directory graph."
DEFAULT_TOPICS=(
  desktop-app
  directory-graph
  file-manager
  folder-visualization
  macos
  rust
  tauri
  vanilla-javascript
)

# name|color|description — existing labels are updated, missing labels are created.
LABELS=(
  "kind/bug|d73a4a|Something isn't working"
  "kind/feature|a2eeef|New feature or request"
  "kind/docs|0075ca|Improvements or additions to documentation"
  "good first issue|7057ff|Good for newcomers"
  "help wanted|008672|Extra attention is needed"
  "area/graph|1d76db|Graph layout, renderer, and UI interactions"
  "area/core|5319e7|Rust core: scanning, planning, apply, undo, journal"
  "area/tests|0e8a16|Tests, fixtures, and test harnesses"
  "priority/high|b60205|High priority"
  "status/blocked|fbca04|Blocked on another issue or external dependency"
)

log() {
  printf '==> %s\n' "$*"
}

die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

usage() {
  sed -n '2,36p' "$0" | sed 's/^# \{0,1\}//'
}

ensure_gh() {
  command -v gh >/dev/null 2>&1 || die "GitHub CLI (gh) is required: https://cli.github.com/"
  gh auth status >/dev/null 2>&1 || die "gh is not authenticated. Run: gh auth login"
}

ensure_admin() {
  local admin
  ensure_gh
  admin="$(gh api "repos/$REPO" --jq '.permissions.admin // false')"
  if [ "$admin" != "true" ]; then
    die "the authenticated gh account does not have admin permission on $REPO. Ask a repository admin to run this script, or grant admin access first."
  fi
}

upsert_topics() {
  local existing combined topic topic_args=() final=""
  existing="$(gh api "repos/$REPO/topics" --jq '.names[]?' 2>/dev/null || true)"
  combined="${existing}"$'\n'"$(printf '%s\n' "${DEFAULT_TOPICS[@]}")"
  while IFS= read -r topic; do
    [ -n "$topic" ] || continue
    if printf '%s\n' "$final" | grep -Fxq -- "$topic"; then
      continue
    fi
    final="${final}${final:+$'\n'}${topic}"
  done <<EOF
$combined
EOF
  while IFS= read -r topic; do
    [ -n "$topic" ] || continue
    topic_args+=(-f "names[]=$topic")
  done <<EOF
$final
EOF
  log "Setting repository topics: $(printf '%s' "$final" | tr '\n' ' ')"
  gh api --method PUT "repos/$REPO/topics" "${topic_args[@]}" >/dev/null
}

upsert_labels() {
  local entry name color description encoded
  for entry in "${LABELS[@]}"; do
    IFS='|' read -r name color description <<<"$entry"
    # Encode the path segment without external helpers (labels contain '/' and spaces).
    encoded="${name//\//%2F}"
    encoded="${encoded// /%20}"
    if gh api "repos/$REPO/labels/$encoded" >/dev/null 2>&1; then
      gh api --method PATCH "repos/$REPO/labels/$encoded" \
        -f color="$color" \
        -f description="$description" >/dev/null
    else
      gh api --method POST "repos/$REPO/labels" \
        -f name="$name" \
        -f color="$color" \
        -f description="$description" >/dev/null
    fi
  done
  log "Labels upserted (${#LABELS[@]} labels)"
}

apply_branch_protection() {
  log "Applying branch protection on $BRANCH (required check: $REQUIRED_CHECK)"
  gh api --method PUT "repos/$REPO/branches/$BRANCH/protection" --input - >/dev/null <<JSON
{
  "required_status_checks": {
    "strict": false,
    "contexts": ["$REQUIRED_CHECK"]
  },
  "enforce_admins": false,
  "required_pull_request_reviews": {
    "dismiss_stale_reviews": true,
    "require_code_owner_reviews": false,
    "required_approving_review_count": 1,
    "require_last_push_approval": false
  },
  "restrictions": null,
  "required_linear_history": false,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "block_creations": false,
  "lock_branch": false,
  "allow_fork_syncing": false
}
JSON
}

add_collaborator() {
  if [ "$#" -ne 2 ]; then
    die "usage: $0 add-collaborator <username> <triage|write|maintain>"
  fi
  local username="$1" role="$2" api_role
  case "$role" in
    triage) api_role="triage" ;;
    write|push) api_role="push" ;;
    maintain) api_role="maintain" ;;
    *) die "unsupported role '$role' (expected triage, write, or maintain)" ;;
  esac
  ensure_admin
  log "Setting @$username as collaborator with role $role (API permission: $api_role)"
  gh api --method PUT "repos/$REPO/collaborators/$username" -f permission="$api_role" >/dev/null
  log "Invitation sent or updated. Access applies once the invitation is accepted."
}

apply_repo_settings() {
  local current_homepage homepage pvr
  ensure_admin

  gh api "repos/$REPO/branches/$BRANCH" >/dev/null 2>&1 \
    || die "branch '$BRANCH' was not found in $REPO"

  current_homepage="$(gh api "repos/$REPO" --jq '.homepage // ""')"
  if [ -z "$current_homepage" ]; then
    homepage="https://github.com/$REPO"
  else
    homepage="$current_homepage"
  fi

  log "Updating repository metadata (description, homepage, Issues, merge options)"
  gh api --method PATCH "repos/$REPO" \
    -f description="$DESCRIPTION" \
    -f homepage="$homepage" \
    -F has_issues=true \
    -F allow_merge_commit=true \
    -F allow_squash_merge=true >/dev/null

  upsert_topics

  pvr="$(gh api "repos/$REPO/private-vulnerability-reporting" --jq '.enabled' 2>/dev/null || printf 'false')"
  if [ "$pvr" != "true" ]; then
    log "Enabling private vulnerability reporting"
    gh api --method PUT "repos/$REPO/private-vulnerability-reporting" -F enabled=true >/dev/null
  else
    log "Private vulnerability reporting already enabled"
  fi

  if gh api "repos/$REPO/vulnerability-alerts" >/dev/null 2>&1; then
    log "Dependabot alerts already enabled"
  else
    log "Enabling Dependabot alerts"
    gh api --method PUT "repos/$REPO/vulnerability-alerts" >/dev/null
  fi

  upsert_labels
  apply_branch_protection

  log "Done. Applied repository settings to $REPO."
  printf '\nVerify with:\n'
  printf '  gh repo view %s --json description,homepageUrl,repositoryTopics,hasIssuesEnabled\n' "$REPO"
  printf '  gh label list -R %s --limit 100\n' "$REPO"
  printf '  gh api repos/%s/branches/%s/protection\n' "$REPO" "$BRANCH"
  printf '  gh api repos/%s/private-vulnerability-reporting\n' "$REPO"
  printf '  gh api repos/%s/vulnerability-alerts -i\n' "$REPO"
}

case "${1:-}" in
  "")
    apply_repo_settings
    ;;
  add-collaborator)
    shift
    add_collaborator "$@"
    ;;
  -h|--help)
    usage
    ;;
  *)
    usage >&2
    exit 2
    ;;
esac
