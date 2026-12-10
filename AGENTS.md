# herdr-git-graph

Source of truth for the `git-graph` Herdr mod: a visual Git graph viewer with topological branch lanes, commit history, working tree inspection, a hierarchical file tree, full-size diff tabs, branch filtering, right-click context menu actions, and modal dialogs built natively with GPUI.

## Rule: Always Update the Herdr Live Folder

Herdr reads active mods from `~/.config/herdr-app/mods/<name>`. After **any** code change in this repository, run:

```sh
./sync.sh
```

The script copies `mods/git-graph` to `~/.config/herdr-app/mods/git-graph` and runs `herdr-app check`. Never edit files in `~/.config/herdr-app/mods/` directly.

## How It Works

- **Theme-First Dynamic Colors**: Lane and status colors are computed dynamically from `theme()` (`[t.accent, t.ansi2, t.ansi4, t.ansi5, t.ansi3, t.ansi6, t.ansi1, t.working, t.done]`), ensuring crisp contrast and native styling across all light and dark Herdr themes (`graphite`, `ink`, `moss`, `paper`, `atom-one-dark`).
- **Rendering Rules**:
  - Never pass `null` or `undefined` to `.child()`: a re-render aborts with `child(value) expects an element…` and Herdr keeps the last good frame behind an error banner. Use `.when(cond, (el) => el.child(...))` for optional children.
  - Never use an event handler's `cx` after an `await`: that `Context` is valid only for the host call that delivered the event, and using it later throws (leaving `busy` flags stuck). Do the synchronous reads first, then wrap every awaited operation in `cx.spawn(async (cx) => …)` and use the `AsyncContext` it provides.
- **Stable Location Resolution**:
  - Uses `props().folder || props().repo || props().cwd` when provided.
  - Retains user-selected repositories via `this.manualRoot` from `pickFolder()` or a successful clone, so clicking into the graph never resets the repository view. `this.manualOn` keeps the machine for a cloned remote folder; the local picker clears it.
  - A **pinned space is anchored to its pinned location** (`spaces.pinned_locations`): terminals inside the space may `cd` anywhere, but the graph stays on the pinned project — except a terminal inside a linked checkout nested in the pinned project (`.worktrees/<slug>`), which resolves to that checkout instead (`isNestedCheckoutPath` in `git-logic.js`, fed by the instance's known `git worktree list` checkouts); a focused diff tab there keeps that nested checkout rather than flipping back to the pin.
  - Unpinned spaces follow the focused terminal's cwd, the active file editor's directory, the terminal in this mod's own tab (the split partner), the space's folder, any terminal in the space, then the root already resolved. The file editor lookup matches a live editor pane and the tab ID in `file-editor.openTabs`. A focused terminal inside a linked checkout nested in the displayed root resolves to that checkout too (`computeEffectiveRoot` with the known checkout paths), instead of being treated as a subdirectory of the outer checkout; until the first `git worktree list` loads, the previous collapse-to-root behaviour applies.
  - A focused mod pane with no cwd (a diff tab, for example) keeps the repository that same space resolved last (`rootBySpace`), so switching to a diff tab never retargets the graph. The file editor is excluded from that shortcut so its active file still selects the repository. Roots are keyed by space, so one space's target never leaks into another.
  - A focus left behind in the previous space (when the selected space has no pane) is ignored, so the panel never reads another space's folder.
  - The resolved location is checked every 100 ms (in memory only): switching spaces reloads the panel at once instead of waiting for the 10 s refresh.
  - A space switch can start a new Git scan while a previous one is pending. Superseded results are ignored. A scan that takes 30 s releases the loading state so polling or a manual refresh can retry.
  - Opening the Changes tab or panel (transitioning from hidden or another panel tab to visible) triggers an immediate automatic refresh so git status is fresh on reveal.
  - `space.folder` is only a fallback, because Herdr sets it when the space is created and never updates it.
- **Worktree-Only Watch Filtering**:
  - `watchFolder(root)` is recursive on macOS and reports Git's own metadata too. An active fsmonitor daemon writes cookie files under `.git/fsmonitor--daemon/cookies` several times a second; refreshing for those would feed the next refresh and leave the toolbar spinning forever.
  - The graph and working-tree diff watchers ignore batches whose paths are all inside a `.git` directory (`hasWorktreeWatchChange` in `git-logic.js`). Explicit refreshes after graph actions and the 10 s poll still pick up ref changes made by other tools.
- **No-Repository Start Screen**:
  - When `git rev-parse --show-toplevel` fails, the graph shows the resolved folder with two actions instead of only a folder picker: **Initialize Repository** runs `git init` there, and **Clone Repository…** opens a URL modal.
  - Cloning into an empty folder checks out directly there; a folder with files gets a subfolder derived from the URL (`repoNameFromUrl` / `cloneDestination` in `git-logic.js`). The graph then anchors to the clone destination and refreshes.
  - Clone failures stay in the modal with git's message, use `NETWORK` flags to avoid credential hangs, and allow up to 10 minutes. Other error states keep the **Open Repository Folder…** fallback.
- **Safe Git Log Parsing & Unborn Branch Handling**:
  - Detects unborn branches via `git branch --show-current` with fallback to `HEAD`.
  - Checks `git rev-parse --verify HEAD` before attempting log extraction, providing a friendly empty state for fresh repositories without crashing.
  - Uses ASCII Unit Separator `%x1f` (`--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s`) to safely preserve commit subjects containing pipes `|` or special characters.
  - Detects in-progress Git operations (`MERGE_HEAD`, `rebase-merge/` or `rebase-apply/`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`) and renders a prominent status banner with direct **Continue** and **Abort** actions.
- **Topological DAG Lane Allocation & Clean Termination**:
  - Modularized in `mods/git-graph/git-logic.js` for pure logic testability.
  - `computeLanes(commits)` allocates lanes without duplicate parent hashes in `activeLanes` and assigns stable colors via `colorIdx`.
  - `computeLanes` also records, per row, the edges crossing its top and bottom (`edgesUp` / `edgesDown`: `{ from, to, colorIdx }` lanes). Every edge runs node-row center to node-row center as one cosine S-curve; `renderGraphLanes` draws its upper half in the row it leaves and its lower half in the row it enters, so splits and merges bend over a full row.
  - A first-parent edge keeps the child's color while it bends, so a side branch rejoins its base in its own color. Edges from the working tree are dotted.
  - Commits are solid dots (merges included), HEAD gets a halo ring, and the working tree is a hollow ring.
  - Unresolved parents in paginated slices keep their lanes open so parallel branch streams pass through smoothly without premature termination or lane stealing; missing parents in search-filtered views gracefully terminate at the row edge (`terminated: true`, enabled via `terminateMissingParents`) without leaving zombie rails across unrelated search results.
  - Dynamically recalculates lanes on filtered commit subsets when searching or switching branch reachability.
- **Virtualized High-Performance Commit Table**:
  - Uses `uniform_list` with `Scrollbar.vertical` for smooth 60fps scrolling across repositories with thousands of commits.
  - **Never register event handlers inside the row renderer** (`on_click`, `on_size_change`, `on_hover`, …): the runtime throws and the whole visible slice disappears, leaving a blank list. Use `on_item_click` / `on_item_secondary_click` on the list and compute per-badge hit boxes from the fixed widths the rows are laid out with.
  - Every row carries a 1px bottom rule and a vertical rule closes the graph column; the header mirrors those columns (`Graph / Description / Date / Author / Commit`).
  - HEAD folds into the checked-out branch pill (a check icon plus the branch name) instead of a separate badge. A local branch and its matching remote share one neon pill (`⎇ main | origin`); a remote without its local branch keeps its full `origin/main` label. Tags keep the tag icon.
  - Implements pagination with a "Load 100 more commits..." button and commit count status in the toolbar.
  - Caches inspected commit details (`commitDetailsCache`, up to 200 commits) for zero-latency instant commit selection without refetching or UI blanking.
  - Fast branch switching path: switching branch filters or loading more commits executes only `git log` and lane recalculation without re-scanning unchanged working tree status, remotes, or stashes.
  - Concurrent repository discovery: `refresh()` fires all independent git status, branch, remote, and log checks simultaneously with `Promise.all`.
  - Ref display memoization: `resolveDisplayRefs` precomputes folded HEAD and paired remote badges once per commit, eliminating per-frame allocations during table scrolling.
  - The **All branches** log excludes `refs/stash`, so Git's internal stash WIP/index/untracked commits never appear as graph rows. Each stash instead renders as one dedicated row.
- **Stash Rows**:
  - `git stash list` refreshes with the graph. Each stash sits above the working tree as a standalone row: a hollow stash node, a `stash@{n}` pill, the reflog subject, relative date, author, and stash commit.
  - Clicking a stash selects it like a commit and shows its changed files in the details tree; diffs open in normal diff tabs. Right-click offers **Unstash (Pop)…**, **Apply Stash (Keep)**, **Drop Stash…**, **Copy Stash Ref**, and **Copy Stash SHA**.
  - Right-clicking the WIP row offers **Stash All Changes…** (optional message, include-untracked toggle), **Stash Staged Changes…**, and **Unstash Latest…**.
- **Branch Selection Filter & Ref Context Menu**:
  - Toolbar dropdown allows selecting "All branches" (`--all`), "Current branch" (`HEAD`), or any specific local/remote branch (`git log <branch>`).
  - Clicking any branch badge in the commit table instantly filters the DAG to that branch's reachable history.
  - Right-clicking any branch badge (or a branch in the toolbar dropdown) opens a dedicated ref context menu: **Checkout Branch**, **Merge into Current Branch…** (disabled for the checked-out branch, confirmed before `git merge --no-edit`), **Rename Branch…** (renames the local ref and optionally its paired remote), **Rename Remote Branch…** (pushes the new name, deletes the old one, and updates local tracking), **Delete Branch...** (with safe/force delete confirmation), **Delete Remote Branch…** (for remote branches or branches with a paired remote, confirmed before `git push <remote> --delete`), and **Copy Branch Name**.
  - Rename uses a single modal prefilled with the current name, validates it with `git check-ref-format --branch`, rejects collisions, and toggles the counterpart ref. A remote rename is not in-place: it pushes `refs/remotes/<remote>/<old>` as `<remote>/<new>`, deletes the old remote branch, renames the same-named local branch when asked, and rewrites the local upstream only when it tracked the old remote ref. Partial failures keep the modal open, report exactly what changed, and refresh the graph.
- **Tag Management**:
  - Right-clicking a tag badge opens a context menu with **Publish Tag to Remote…**, **Rename Tag…**, **Delete Tag…**, and **Copy Tag Name**.
  - A tag badge shows the remote it also lives on (`v1 | origin`). Presence comes from a cached `git ls-remote --tags --refs` map: it is loaded once per repository/remote set, refreshed on manual refresh (`r`) and successful fetch/pull, and updated in place after publish/delete without touching the 10 s Git poll.
  - Publish pushes `refs/tags/<tag>:refs/tags/<tag>` to the selected remote and never force-updates; a conflicting remote tag makes git reject the push. With several remotes, the modal lets the person choose one.
  - Delete checks the local ref and every remote with `git ls-remote --tags --refs`, then offers **Local only**, **Remote only**, or **Local and remote** when both copies exist. Remote deletion is permanent; a failed remote check still allows deleting the local tag.
  - Rename validates the new name with `git check-ref-format`, rejects an existing tag, recreates the tag at the same commit (keeping an annotated tag's message), then deletes the old ref. It is local-only: a remote copy keeps its old name.
- **One-Click Fetch / Pull / Push**:
  - Three icon buttons sit next to the branch selector: **Fetch** (`git fetch --all --prune`), **Pull** (`git pull --no-edit`), and **Push** (sets the upstream automatically when the branch has none).
  - With no remote configured, **Push** turns into **Publish to GitHub**: after `gh auth status` confirms a login, a modal asks for the repository name (prefilled from the folder name, sanitized) and Private / Public visibility, then runs `gh repo create <name> --source <root> --remote origin --private|--public` followed by `git push --set-upstream origin <branch>`.
  - A missing `gh` binary or an unauthenticated CLI produces an actionable toast instead of silently disabling the button.
  - The selector shows ahead/behind counts (`↑n` / `↓n`) and the dropdown shows the tracked upstream. Tooltips state the exact command and target.
  - A push rejected as non-fast-forward opens a confirmation modal offering **Force Push**: it refreshes the target ref, then runs `git push --force-with-lease`. Plain `--force` is never used, server-hook rejections are not offered as forceable, and the lease still aborts if the remote moves again.
  - Fetch disables without a remote; Pull needs an upstream, Push needs a commit and a branch, and all three wait for an in-progress merge/rebase/cherry-pick or another git operation.
  - Remote commands run with `credential.interactive=false` and an HTTP low-speed cutoff so a missing prompt or stalled transfer fails loudly instead of hanging the toolbar.
- **Background AI Commit Worker**:
  - A sparkles AI button beside the branch controls (and a matching action in the branch dropdown when the tree is dirty) starts **OpenCode Mini** in a background Herdr terminal with `hc run --bg --keep`. From the click until the worker settles, its sparkles glyph becomes a native spinning arc (`.spin(900)` in `treeAgentGlyph`), so the toolbar itself shows the cleanup is running.
  - It runs the `build` agent and always prefers free models: `opencode models` is consulted at launch and the first available entry from a curated free list (DeepSeek V4.1 Flash Free `#low`, GLM-5.3-Flash Free, MiMo-V2.6-Flash Free, …) is used. A saved choice in `shared("git-graph.cleanAgentModel")` wins only while it is still listed.
  - Every resolved model is forced to the `#low` reasoning variant (`withLowReasoning` in `git-logic.js`), including saved choices, picker picks and the free fallback. When OpenCode rejects that variant (`provider.no-route` · "Variant unavailable"), the worker retries once with the model's default variant and remembers the model for the rest of the session, so later starts skip the rejected variant.
  - When a worker stops on a usage limit (`provider.free-limit` / `provider.rate-limit`, `isCleanAgentLimitError` in `git-logic.js`), the failed model is remembered for the rest of the session (`cleanModelExhausted`, passed as `exclude` to `resolveCleanAgentModelLogic`) and skipped by the saved/preference/free tiers. The recovery picker therefore preselects and pins the next model instead of re-offering the exhausted one as the retry; deliberately re-picking it in the picker still works, and the skip never persists beyond the session.
  - Right-clicking the toolbar button, or **AI commit model…** in the branch dropdown, opens a scrollable model picker with provider tabs (each provider's icon), a search field, free models first and a **Show all** toggle. The currently active model is pinned at the top with an `ACTIVE` badge, displayed in the header pill and button tooltip, and preselected so clicking **Start agent** or clicking the toolbar button directly always executes with the exact same model. If no free model is available, or the worker exits before the tree is clean, the picker opens automatically so the person can choose another model and retry.
  - It names the terminal `clean-<branch>` and starts it with no `herdr.space` / `herdr.tab` labels, so it stays a hidden background worker instead of being adopted into the current tab as a split pane.
  - Starting it posts a persistent **spinning toast** with the chosen model; the GIF spinner animates natively and the toast stays up (and click-to-peeks the worker) until the worker settles, then the mod dismisses it.
  - The first message carries the repository, current branch, dirty paths, and any in-progress merge/rebase/cherry-pick/revert. The agent must resolve conflicts and complete the operation, then make atomic Conventional Commits on the current branch using the `git-change-workflow` skill. Nested repositories and linked worktrees are never staged: the prompt forbids it because Git would record a gitlink instead of the worktree's files.
  - A file is not a commit slice. When one file carries several features (the usual case for `main.js`), the worker stages hunks with `git add -p` or `git apply --cached`, keeps each feature's imports/call sites in its own commit, validates every slice with the repository's quick check, and splits any commit whose subject needs "and" for unrelated features. It reviews `git log --stat` before reporting success.
  - The task explicitly forbids pushing, fetching, force-pushing, history rewriting, `reset --hard`, and `git clean`. The button disables on a clean tree, detached HEAD, while another git action runs, or while the launched agent is still working; the progress toast can peek at its terminal.
  - Once the session goes idle **and** `git status` is clean, the worker is done: the graph dismisses the progress toast, reports how many commits were created, kills the background terminal, and closes its tab/pane. The cleanliness check ignores linked worktrees nested in the checkout, so an intentionally untracked `.worktrees/` does not keep the worker running. If the largest new commit exceeds 1,000 changed lines, the toast becomes a warning that names it for review, because the worker may have bundled unrelated changes. A dirty tree with a dead terminal instead dismisses the progress toast, shows an error, and opens the model picker.
  - Workers are independent per checkout: the shared key is `git-graph.activeTreeAgent.<encoded machine + checkout>` (the bare key stays as a fallback and drains a worker started before a reload), so every space can clean its own repository while another space already runs. Views of the same checkout share one worker, so a second start is refused while one exists and two agents never race over one working tree.
  - Every open copy of the mod polls every recorded worker through shared state, so a run that finishes while another repository is selected still closes its toast and terminal. The worker state is read from shared state each time (never cached per copy). Only the copy that wins `claimTreeAgent` for that checkout reports the outcome, so one run yields one toast. A poll lease (`pollUntil`) lets one copy query each session per interval. A failure detected by a hidden copy or another repository stops the spinner, reports the error, and leaves the retry picker for the visible view of that checkout.
  - A hidden copy skips its 10 s git refresh; the visibility watcher refreshes it when it is shown again.
  - **AI message** (in the commit box) is the message-only variant of the same worker. It runs under `git-graph.activeCommitMessageAgent.<encoded machine + checkout>` (its own key and recorded-key index, separate from the clean worker): the model reads `git diff --cached` and writes one Conventional Commit message to `<gitdir>/herdr-commit-message-<session>.txt`, and is forbidden from touching the index, the working tree, branches or remotes. The visible view reads that file (falling back to `extractCommitMessage` over the final reply), turns Amend off, fills the commit box, closes the toast and terminal, and reports failures without opening the clean model picker. If no free model is available, the same picker opens in message mode, so choosing a model starts the message run instead of a cleanup. The button is disabled until something is staged or while another AI worker owns the checkout. It is an icon-only square at the Commit button's height, with the tooltip carrying the full meaning.
- **Working Tree Inspection**:
  - Inspects uncommitted changes via `git status --porcelain=v1 -z --no-renames --untracked-files=all` and diff stats.
  - Linked worktrees nested inside the checkout (for example `.worktrees/<slug>`) are excluded from the status list using the `git worktree list` checkouts already loaded for the refresh (`linkedWorktreePrefixes` / `isLinkedWorktreePath` in `git-logic.js`). Git reports each one as a single untracked embedded repository; showing or staging it would only record a gitlink, not the worktree's files.
  - Displays a top "WIP" row with `+add` / `−del` badges connected directly to HEAD in lane 0.
  - Inspects modified, added, deleted, and untracked files; each diff opens in its own tab.
  - Right-clicking the WIP row opens a context menu: **Stage All Changes**, **Unstage All**, **Discard All Changes…**, **Stash All Changes…** (optional message, include-untracked toggle), **Stash Staged Changes…**, and **Unstash Latest…** when a stash exists.
  - Each status entry keeps its porcelain sides in `file.state` (`workingTreeState(xy)` in `git-logic.js`: `staged`, `unstaged`, `fresh`, `conflict`, `inHead`, `indexStatus`, `worktreeStatus`) plus per-side counts from `git diff --cached --numstat` / `git diff --numstat` (`stagedAdd`/`stagedDel`, `unstagedAdd`/`unstagedDel`). The combined `add`/`del` from `git diff HEAD` still feed the WIP row badges.
- **Staging, Discarding & Committing**:
  - All git argument lists live in `git-logic.js` (`stageArgs`, `unstageArgs`, `discardFileArgs`, `stageAllPlan`, `unstageAllArgs`, `discardAllPlan`, `commitArgs`) and run through `exec("git", [...NON_INTERACTIVE, ...args], { cwd: this.root, on: this.on })`. Per-path commands use `--literal-pathspecs` and `--`; no command relies on the ambient current directory. The status list keeps every entry in `workingTreeEntries`; `workingTreeFiles` is only the 1000-row visual slice, so Stage All and Discard All never act on a truncated list.
  - With the working tree selected, `renderTreeList` renders `workingTreeGroups()`: **Staged Changes** (`state.staged`, index letter, staged counts) and **Changes** (`state.unstaged`, worktree letter, unstaged counts; untracked and conflicted files keep their combined counts). A partly staged file is in both groups, so `renderTreeRow(row, t, cx, group)` prefixes ids, the hover key and folder-collapse keys with the group id. Group headers collapse via `collapsedGroups`. Each header also carries its bulk shortcut: **+** on Changes runs `stageAll`, **−** on Staged Changes runs `unstageAll`, and Changes adds a red discard icon left of the **+** that opens the same confirmed Discard All modal as the WIP menu; every click stops propagation so the header still toggles the group.
  - The file context menu shows **Stage** (when `state.unstaged`), **Unstage** (when `state.staged`) and exactly one **Discard Changes…**, only on an unstaged **Changes** row (`state.unstaged` outside the `staged` group); commit, stash and **Staged Changes** rows never show discard. Stage/Unstage and Discard act on the index, so one divider closes their group before the read-only Show Diff / Show File / Copy File Path items. Hovering a working-tree file also reveals a +/− shortcut beside its name (`renderStageToggleButton`): Changes rows stage it, Staged Changes rows unstage it, the click stops propagation so the diff never opens, and the slot keeps its width when hidden so file names never shift.
  - Unstage uses `git restore --staged`, or `git rm --cached --quiet -f` when there is no HEAD. The `-f` is required for an AM path (index content differs from the worktree) and, with `--cached`, it still leaves every current byte on disk. Both per-file and Unstage All handle that unborn-HEAD case.
  - Per-file Discard checks the real HEAD copy with `git ls-tree`; porcelain `AA`/`AU` letters are merge-base hints, not proof that HEAD has the path. Untracked → `git clean -f`; no HEAD copy → `git rm -f`; otherwise `git restore --source=HEAD --staged --worktree`. It refuses when another untracked path occupies the path it would restore. The modal states which applies only after that check.
  - The `discard-all` modal builds `discardAllPlan` from the complete `git status --ignored=matching` output before it can run, and `prepareDiscardAll` binds it to the current `root`/`on`; submit aborts with an error if the checkout or machine changed. With the **Also delete N untracked files** toggle off, untracked and ignored bytes are kept; if an untracked path collides with a path that must be restored, the whole plan blocks before the index or disk changes, so `restore` can never overwrite untracked bytes. With the toggle on, the plan holds the exact confirmed untracked file list and deletes only those paths with explicit `git clean -f -d -- <paths>` calls (never a repository-wide clean). Ignored files, gitlinks, nested worktrees and paths that became tracked/reclassified after confirmation are never deleted: the submit recomputes the plan and compares its signature, aborting on any change.
  - Intent-to-add (` A`) is removed from the index with `git rm --cached --quiet -f` while keeping every worktree byte. `DA` (a tracked path removed from the index, recreated and marked `git add -N`) is also an intent overlay: when its path exists in HEAD, the whole `discardAllPlan` blocks before changing index or disk instead of restoring over the person's bytes.
  - Stage All loads a fresh full status (`loadStageContext`, not the cached display), excludes linked worktrees, gitlinks and embedded repository roots, and plans explicit commands (`stageAllPlan`). Worktree deletions (` D`, including a file replaced by a directory) use `git rm --cached --quiet -- <path>` so Git never walks the new directory and records a gitlink; additions use `git add -- <paths>`. It never falls back to `git add --all`.
  - Stage/unstage go through `runWorkingTreeSteps`, which toasts only on failure; discard and commit toast on success.
  - The commit box (`renderCommitBox`) replaces the commit message area when the WIP row is selected. `this.commitInput` is a `TextareaState` created in `init`; `commitTyping` (focus/blur) makes `handleKeyDown` ignore graph shortcuts and arrows while typing. `commitBlocker()` uses `commitBoxState`/`commitBlockerReason`, which keep the button disabled while Amend is loading HEAD's message. Amend is bound to `{root, on, headHash}`: `syncCommitContext` cancels it and restores the typed draft when the checkout, machine or HEAD changes, and a stale async response is rejected by its token. Turning Amend off while loading is allowed. `headIsPushed()` (`upstream && ahead === 0`) drives the yellow force-push warning. `commitArgs` passes the message as one `-m` argument. Failures keep the message and show stderr in `commitError`; success calls `resetCommitBox()`, refocuses the graph and refreshes.
  - `git stash list` is loaded on every refresh. The branch dropdown lists every stash, so an unstash stays reachable after the dirty row disappears; choosing one runs `git stash pop --index` after confirmation.
- **Docked Panel Mode**:
  - `props: { panel: true }` renders the graph as the Files-style card inside a layout panel, such as Herdr's Changes slot.
  - The toolbar stays compact: the brand text is dropped, the branch selector flexes into the free width, and an expand button opens the same repository full size in a tab.
- **Commit Details Tree View & Diff Tabs**:
  - Changed files use a VS Code Source Control-style tree (the working tree uses the Staged Changes / Changes groups above instead): a fixed **Changes** header with a count badge and collapse-all chevron, nested folder rows with indent guide lines, and the Material folder icon. A commit may replace a folder with a file at the same path (for example a deleted `skills/computer-use/SKILL.md` beside a new `skills/computer-use` symlink); `buildFileTree` keeps both visible as sibling rows instead of crashing.
  - Git reports an embedded repository (a linked worktree or a submodule) as one status path ending in `/`. `buildFileTree` renders it as a single non-diffable row named after its last segment and never creates an empty-named child. The open-in-editor button is hidden for that row, and the context menu explains that a nested repository cannot be diffed or opened as a file.
  - File rows show the full-color Material Icon Theme icon chosen by exact name or extension (`fileIconPath` in `git-logic.js`), using `_light` variants on light themes, with the porcelain status letter (`M`/`A`/`D`/`U`) on the right. This matches the `herdr-file-editor` icon pattern; icons live in `mods/git-graph/icons/` under the Material Icon Theme MIT license (`icons/LICENSE.txt`).
  - Hovering a file row reveals an **Open in file editor** button beside its name. The slot stays reserved so names never shift; it opens the current file in the optional `file-editor` mod and reuses that mod's live tab from `shared("file-editor.openTabs")`. Without the mod the button is disabled, its tooltip names the missing dependency, and clicking it posts the install hint instead of opening an unusable tab.
  - Right-clicking a file row opens a file context menu with **Show Diff**, **Show File**, and **Copy File Path**. **Show Diff** is disabled with an explanatory hint for non-diffable binary files (`isDiffable`). Show File follows the same `file-editor` availability rule (disabled with the install hint when missing); Copy File Path copies the absolute path built by `resolveRepoPath`.
  - For working-tree files the menu adds **Discard Changes…** behind a confirmation modal, once per row and only on a **Changes** row; **Staged Changes** rows keep just Unstage, so discarding a partly staged file happens from its Changes row. `discardFileArgs` in `git-logic.js` picks the command from the raw porcelain `xy` kept on each working-tree entry: `git clean -f` for untracked files (the modal says **Delete File**), `git rm -f` for files only added to the index (or with no HEAD yet), and `git restore --source=HEAD --staged --worktree` for modified, deleted and conflicted files. Commit and stash file lists never show it, and nested repositories are disabled.
  - The diff tab header also shows the file's Material icon instead of the generic tinted glyph.
  - Folders with changes are expanded by default; the header collapses or expands all of them. File rows show colored `+added` / `−deleted` counts (green/red) beside the status; untracked diffable text files get their line count from `wc -l` so they show `+N` too, while binary files avoid line count scanning.
  - The bottom details pane is split from the commit list by a divider the mod draws itself (`git-graph-split-box` / `git-graph-split-handle`), not by Herdr's `v_resizable` group. That group lays its first frame out half and half whenever it is rebuilt (the panel coming back from Files, for example) and only then jumps to the size it keeps; here the details pane has its height from the first frame because the box is always mounted and measured (`updateSplitHeight`, with `lastSplitHeight` covering the gap while the mod reloads). The pane's share persists in the app-wide shared store (`git-graph.detailsShare`), **not** the mod's `localStorage` — that storage is per space, so a share saved in one space is simply absent in the next — and `clampDetailsShare` in `git-logic.js` keeps either pane at 5–95%, with `detailsPaneHeight` owning the geometry. `syncSplitState` re-reads the share on every render (never mid-drag) so switching spaces shows what the other space left. Closing the pane with **✕ Close** (or Esc) is a state of its own: `clearSelection` sets `git-graph.detailsClosed`, and while it is set the refresh's auto-select never picks the working-tree row or the newest commit — otherwise every refresh and every space switch reopened what the person had just closed. Selecting a commit or the working-tree row clears it. The header has no collapse chevron: Close is the only way to hide the pane.
  - At 700px or wider the details body switches to two columns (`detailsColumns` in `git-logic.js`): the commit message on the left and the Changes tree on the right, separated by a vertical rule. The message column takes 40% of the pane, clamped to 260–440px, and scrolls independently; narrower panes keep the stacked layout.
  - In the stacked layout the commit message wraps and grows to its content, up to 200px (150px in compact mode), then scrolls instead of clipping the description.
  - Clicking any diffable file opens its diff in a dedicated Herdr tab (`Diff · <file>`) rendered with `v_virtual_list`: old/new line gutters, `+`/`−` backgrounds from `t.ansi2`/`t.ansi1`, styled hunk headers, and horizontal scrolling for long lines. Non-diffable binary files (`.png`, images, audio, video, archives, compiled binaries, etc.) do not open diff tabs when clicked, selecting the file instead without spawning an erroring diff tab.
  - The toolbar matches `file-editor`'s visual language with uniform 24×24 buttons and segmented controls: switches between **Inline** (unified), **Split** (side by side) and **Stacked** (old above new) using native layout icons (`diff-inline.svg`, `diff-split.svg`, `diff-stacked.svg`). The choice persists in `shared("git-graph.diffView")`. Both split panes use one `VirtualListScrollHandle`, so vertical scrolling stays in lockstep while each pane keeps its own horizontal scrollbar.
  - **Wrap** toggles soft wrapping for long lines in every layout using the standard `wrap.svg` icon button and persists in `shared("git-graph.diffWrap")`. Wrapped lines are expanded by `wrapInlineRows` / `wrapSplitRows` into consecutive 22px display rows, so both panes stay aligned; line numbers stay on the first chunk, and syntax spans plus intra-line change ranges carry into continuations (a range sliced at a chunk edge drops the wrap whitespace there, so boxes end on glyphs instead of overshooting by one cell). The diff tab's own `on_size_change` feeds `this.width`, which sets the wrap column count.
  - Action buttons beside the layout controls provide **Open in file editor** (`open-file.svg`), **Copy diff** (`copy.svg`), and **Refresh diff** (`refresh.svg`, animated with `.spin(900)` while reloading).
  - `git-logic.js` pairs each removed line with its added counterpart and computes character-level change ranges (`intraLineDiff`): word-level LCS first, character refinement inside changed words, and a whole-middle fallback for rewrites. A range covering most of a word snaps to the whole word (`for` → `per` highlights `per`, not `pe`), minority refinements stay (`updateScore` → `updateScores` marks only `s`), and range edges drop separating whitespace. `lineSegments` overlays those ranges on the syntax spans, which the renderer paints with a stronger `ansi1`/`ansi2` background. `highlightRows` resets block-comment/template tokenizer state at each hunk header, so a state opened in one slice (e.g. an unclosed `/**`) cannot leak gray comment spans into later hunks.
  - A diff tab is a second mode of the same mod (`props: { folder, diffFile, diffKind: "worktree" | "commit", diffHash?, diffSide?: "staged" | "unstaged", on?, diffView?, diffWrap? }`). Reopening the exact same diff (same machine, repository, kind, commit, full path and side) selects its live tab; a different file is never reused just because it shares a basename. Tabs are tracked in `shared("git-graph.diffTabs")` by that identity (`diffTabKey` includes `on` and the side), and a taken `Diff · <file>` name falls back to `Diff · <dir>/<file>` and then a numeric suffix; a staged diff is named `Diff · <file> (staged)` so the two sides can coexist (`diffTabTarget` in `git-logic.js`).
  - Clicking a **Staged Changes** row opens HEAD↔index (`git diff --cached [HEAD] -- <path>`); clicking a **Changes** row opens index↔worktree (`git diff -- <path>`). Untracked files have no index entry, so only their unstaged diff is synthesized as all-added. The file context menu's **Show Diff** uses the row's group, and the graph never resolves a diff tab from the active editor/space: a diff tab is pinned to its `folder`/`on` props, while the graph keeps one last repository per space.
  - Working-tree diffs watch the repository and refresh; untracked files are shown as synthesized all-added diffs.
- **Commit Right-Click Context Menu & Interactive Modals**:
  - Right-clicking any commit row opens an in-component context menu with 10 native Git operations:
    1. **Checkout Commit...** (confirmation modal warning of detached HEAD or dirty working tree)
    2. **Create Branch here...** (prompts for branch name with "Checkout after creating" toggle and `git check-ref-format` validation)
    3. **Add Tag here...** (prompts for tag name and optional annotated tag message)
    4. **Cherry Pick...** (confirmation modal before cherry-picking)
    5. **Revert Commit...** (confirmation modal before reverting)
    6. **Reset Current Branch to this Commit...** (prompts for Mixed / Soft / Hard)
    7. **Merge into Current Branch...** (confirmation modal before merging)
    8. **Rebase Current Branch on this Commit...** (confirmation modal before rebasing)
    9. **Copy Commit SHA** (copies 40-char hash to clipboard)
    10. **Copy Commit Subject** (copies subject line to clipboard)
  - All git arguments are protected with `--end-of-options` to prevent command injection.
  - Interactive inline modal dialogs with Enter (submit) and Esc (cancel) keyboard handling.
  - Provides feedback via Herdr `notify({...})` toast notifications and automatically refreshes repository state upon mutation.
- **Keyboard Navigation & Responsive Layout**:
  - `Up` / `Down` (or `k` / `j` when search input is not focused) navigates commit and working tree selection.
  - `Escape` dismisses modals, context menus, branch dropdowns, search focus, or commit selection hierarchically. Diff tabs are regular Herdr tabs and are closed from the tab bar.
  - `Enter` submits active dialog prompts.
  - `r` refreshes repository state, `b` toggles current branch vs. all branches.

## Tests

Run the test suite:

```sh
node --test test/
```

## How to Open in Herdr

### Split beside an active terminal
```sh
herdr-app do pane.split --direction right --mod git-graph
```

Or target an explicit repository folder:
```sh
herdr-app do pane.split --direction right --mod git-graph --props '{"folder":"/path/to/repo"}'
```

### Open in a dedicated tab
```sh
herdr-app do tab.new --name "Git Graph" --mod git-graph --props '{"folder":"/path/to/repo"}'
```

### Replace the Changes panel

Herdr's **Changes** panel is a stack child in the layout. Point that slot at
`git-graph` and pass `panel: true`:

```json
{
  "id": "changes",
  "type": "block",
  "content": {
    "mod": "git-graph",
    "props": { "panel": true }
  }
}
```

`panel: true` draws the rounded card used by the Files panel, keeps the toolbar
compact, and adds an expand button that opens the repository full size in a tab.
The tab-bar Changes button then toggles the graph instead of the old changes list.

## Skill

The `herdr-publish` skill is located in `.agents/skills/herdr-publish/SKILL.md`. It provides local preflight checks (`preflight.sh`), sync guidelines, and publishing steps for `herdr.dev/mods` under topic `herdr-mod`.
