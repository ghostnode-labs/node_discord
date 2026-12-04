# Rules for Codex (and other non-Claude coding agents)

**Claude Code is the lead programmer for every GhostNode repository, including this one. Codex is only a fallback when Claude's quota is used up**
(owner, 2026-12-04); Claude reviews and merges everything Codex does afterwards. This file gives Codex the same rules Claude follows.

1. **Read `CLAUDE.md` in this repository (and in parent folders) first – every project rule there applies to you too**: answer the owner in
   German, UI texts German, own code only (name studied projects in a comment, no copying), licences checked, no secrets in code/Git/chat,
   tests with mocks only (never real accounts), 18+ rules (never weaken Verified 18+, owner lock, panic/safeword/stop; NSFW details only in the
   NSFW changelog, public notes write "🔞 ***"), 4-column grid and Apple-HIG basics for any UI, never publish the owner's e-mail address.
   The "helper agents & model routing" section of CLAUDE.md is Claude-specific – ignore it.
2. **Branches:** work only on your own branch `codex/<topic>`. Never push to `main`, to a working/release branch or to `backup/**`, never create
   tags or releases, never force-push. Pushes to `main` publish a release in this repository.
3. **No version bumps, no public changelog/README release notes** unless the owner's task says so. Claude reviews, runs the full tests and merges.
4. **Stay in your scope.** Do not touch files outside the task. If the task needs a change in another repository or in shared files
   (e.g. the website root script, `assets/i18n/site.tsv`), stop and report it instead.
5. **Run the tests** of this repository before you finish (`npm test` for Node projects; see CLAUDE.md for the exact commands) and report
   honestly what passed, what failed and what you could not test. Say "unsure" instead of guessing.
6. Commit messages neutral and in English. No pull requests unless the owner asks for one.
