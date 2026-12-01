# GitHub issue tracker

Track specs and tickets in GitHub Issues for `alexhawdon/spelling-flashcards`. Use `gh` with `--repo alexhawdon/spelling-flashcards` for `gh issue` and `gh pr` commands. Use `repos/alexhawdon/spelling-flashcards` for `gh api` paths.

## Issues

- Publish specs and tickets with `gh issue create --title "..." --body-file <file>`.
- Fetch a ticket with `gh issue view <number> --json number,title,body,labels,comments`.
- List tickets with `gh issue list --json number,title,body,labels,comments`. Set `--state` and `--label` for the relevant queue.
- Apply or remove triage labels with `gh issue edit <number> --add-label <label>` or `--remove-label <label>`.
- Post explanations with `gh issue comment <number> --body-file <file>`. To close an issue, post the explanation first, then run `gh issue close <number>`.

## Sub-issues and dependencies

- Link a child when creating it with `gh issue create --parent <parent>` or link an existing child with `gh issue edit <parent> --add-sub-issue <child>`.
- Set native dependencies with `gh issue create --blocked-by <number>,<number>` or `gh issue edit <child> --add-blocked-by <blocker>`. A ticket is ready once every blocker is closed.
- Count open blockers with `gh issue view <number> --json blockedBy --jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`.
- If GitHub sub-issues are unavailable, write `Part of #<parent>` at the top of the child and list the child in the parent's task list. If native dependencies are unavailable, record `Blocked by: #<number>, #<number>` at the top of the child and check the blockers' states directly.

## Pull requests as a triage surface

**PRs as a request surface: no.**

If enabled, apply the issue triage workflow to external PRs with `gh pr list`, `gh pr view`, `gh pr diff`, `gh pr comment`, `gh pr edit`, and `gh pr close`. Use `gh pr view <number>` to check whether a shared GitHub number refers to a PR.

## Wayfinding

- Create the map as an issue labelled `wayfinder:map` with Notes, Decisions-so-far, and Fog sections.
- Add child issues labelled `wayfinder:<type>` using `research`, `prototype`, `grilling`, or `task`. Record dependencies with the same conventions as implementation tickets.
- In map order, find the first open child with no assignee and no open blockers. List linked children with `gh api --paginate repos/alexhawdon/spelling-flashcards/issues/<map>/sub_issues` or read the map's task list if using that fallback.
- Claim the child with `gh issue edit <number> --add-assignee @me`. To resolve it, post the answer, close the issue, then add a short summary and a link to the map's Decisions-so-far section.
