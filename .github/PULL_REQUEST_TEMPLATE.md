## Summary

<!-- What does this change do, and why? -->

## Related issue

<!-- Link the issue, e.g. Closes #123 -->

## Changes

<!-- Bullet list of the notable changes, especially anything user-visible or security-sensitive. -->

## Testing

<!-- List the commands you ran and their results. Add screenshots or recordings for UI changes. -->

- [ ] `npm run test:layout`
- [ ] `cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test`
- [ ] Manual check (describe below, or attach screenshots for UI changes)

## Checklist

- [ ] Commits follow Conventional Commits and are DCO signed off with `git commit -s`
- [ ] No secrets, credentials, `.env` files, or generated build output are included
- [ ] Documentation is updated if commands or behavior changed
- [ ] `src-tauri/src/core/` still has no `tauri` imports (if core was touched)
- [ ] Security-sensitive changes follow the repository's security baseline
- [ ] Any third-party code or assets are compatible with the repository licence and disclosed
