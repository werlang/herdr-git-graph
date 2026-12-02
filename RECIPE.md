# Git Graph

A native, interactive Git graph viewer inside Herdr featuring topological branch lanes, commit history, working tree inspection, hierarchical file tree view, and full-size diff tabs powered directly by GPUI.

![Git Graph](preview.png)

## What you see

Inside any Herdr split pane, dedicated tab, or sidebar panel, you see a full visual Git graph interface:

- **Toolbar**: Shows the mod brand with vector branch icon, branch selector dropdown (`All branches`, `Current branch`, or specific branch) with ahead/behind counts, one-click **Fetch** / **Pull** / **Push** buttons, a background **Clean tree** agent button, search filter input, commit counter, and refresh button.
- **Commit Table**:
  - **Graph column**: Multi-color topological DAG lanes with smooth node-to-node S-curves that span a full row, side branches that keep their color when they rejoin, pass-through rails, clean edge termination, solid commit dots, and a HEAD halo ring. Virtualized with `uniform_list` and vertical scrollbar for fluid performance.
  - **Commit & Refs column**: Rounded, tinted, clickable ref pills: local branches (`⎇ main`), remote branches without a local counterpart (`⎇ origin/main`), and a local branch paired with its matching remote in one pill (`⎇ main | origin`). Tags keep the tag icon, and the checked-out branch is a `✓ branch` pill. Commit subject follows the pills. Right-clicking a branch badge or a branch in the toolbar dropdown allows checkout, merging it into the current branch, renaming (locally with an optional paired remote, or remote-only by pushing the new name and deleting the old one), deletion, or copying its name.
  - **Date column**: Compact relative commit timestamp (`now`, `5m`, `2d`); the details panel spells out the `ago` form.
  - **Author column**: Commit author name (collapses on compact screens).
  - **Commit column**: Monospace short hash (collapses on compact screens).
  - The list is a ruled table: a 1px vertical rule closes the graph column and every row carries a bottom separator, with `Graph / Description / Date / Author / Commit` headers.
- **Stash Rows**: `git stash list` refreshes with the graph. Each stash renders above the working tree as its own row: hollow stash node, `stash@{n}` pill, reflog subject, relative date, author, and stash commit. Clicking selects it and shows the stashed files with normal diff tabs; right-click offers **Unstash (Pop)**, **Apply Stash (Keep)**, **Drop Stash**, **Copy Stash Ref**, and **Copy Stash SHA**. The **All branches** log excludes `refs/stash`, so Git's internal WIP/index/untracked commits never appear as separate graph rows.
- **Working Tree Row**: If uncommitted changes exist, a top "WIP" row displays with added/deleted counters and connects directly downwards to HEAD in lane 0. Right-clicking it opens **Stage All Changes**, **Unstage All**, **Discard All Changes…** (red), then **Stash All Changes…** (optional message, include-untracked toggle), **Stash Staged Changes…**, and **Unstash Latest…**; existing stashes are also listed in the branch dropdown and restore with `git stash pop --index` after confirmation, so unstash remains reachable after the row disappears.
- **In-Progress Banner**: Displays an alert banner during ongoing merges, rebases, cherry-picks, or reverts with one-click Continue and Abort buttons.
- **Details & Diff Tabs**:
  - **Header**: Selected commit subject, full commit hash with one-click Copy SHA button, author email, relative date, and close button.
  - **Changes Tree**: VS Code-style fixed **Changes** header with a count badge and collapse-all chevron, indentation guide lines, folder chevrons and the Material folder icon, full-color Material Icon Theme file icons (name/extension based, with light-theme variants), right-aligned status letters (`M`, `A`, `D`, `U`), and colored per-file `+added` / `−deleted` counts (green/red). Untracked files get `+N` from their line count. This is the same icon pattern as `herdr-file-editor`. Hovering a file shows an **Open in file editor** button that opens it in `file-editor` (reusing its tab); without that mod the button is disabled with an install hint. Right-clicking a file opens **Show Diff**, **Show File**, and **Copy File Path**.
  - **Working Tree Details**: Selecting the WIP row shows a commit box instead of a commit message: a three-row message field, an **Amend** checkbox, a hint (`2 staged files`, `Stage changes to commit`, `Enter a commit message`, …) and a **Commit** button (**Amend** while amending), greyed out while it cannot run. Below it, the files split into a **Staged Changes** group (green count badge) and a **Changes** group, each a collapsible raised header over the same folder tree; a partly staged file is listed in both, each row with that side's status letter and counts. Right-clicking a working-tree file adds **Stage** and/or **Unstage** (both for a partly staged file) and a red **Discard Changes…** above Show Diff / Show File / Copy File Path.
  - **Diff Tab**: Clicking a file opens its diff full size in a `Diff · <file>` tab with old/new line gutters, colored additions and deletions, hunk headers, horizontal scrolling, and character-level intra-line highlights. The same diff reuses its live tab; files that only share a basename get their own tab, qualified as `Diff · <dir>/<file>` when needed. Toolbar buttons switch between **Inline**, **Split** (side by side), and **Stacked** (old above new); the choice is remembered, and both split panes scroll together vertically. **Wrap** soft-wraps long lines in every layout and is remembered too. Working-tree diffs refresh automatically.
  - **Compact Mode**: The details panel shows the file tree full width when the container is below 560px, and `panel: true` renders the graph as a Files-style card with the compact toolbar.
  - **Wide Details**: At 700px or wider, the commit message and the Changes tree split into two columns with a vertical rule; the message keeps its own scrollbar and the tree takes the remaining width.
- **Commit Context Menu & Modals**:
  - Right-click any commit row to open a context menu with Checkout, Create Branch, Add Tag, Cherry Pick, Revert, Reset, Merge, Rebase, Copy SHA, and Copy Subject.
  - Interactive modal dialogs with auto-focused inputs and Enter/Esc keyboard navigation for creating branches, adding tags, or selecting reset modes (Soft, Mixed, Hard).

## How it behaves

- Resolves repository location from `props().folder` or the active space. Pinned spaces use their pinned folder. Unpinned spaces follow the focused terminal or active file-editor tab when available. While a diff tab or another mod pane has focus, it keeps the repository it last found in that space instead of falling back to the space folder.
- Pass `panel: true` when the mod sits in a layout panel (for example Herdr's `changes` slot, so the tab-bar Changes button opens the graph instead of the old changes list). The panel gets the Files-style card, a flexing compact toolbar, and an expand button that opens the same repository in a full-size tab.
- Selecting a folder with "Open Repository Folder…" overrides the auto-detected location, ensuring clicks inside the git-graph pane never switch or reset the active repository.
- When the folder is not a repository, a VS Code-style start screen offers **Initialize Repository** (`git init` in place) and **Clone Repository…** (URL modal). An empty folder is cloned into directly; a folder with files gets a subfolder named after the repository, and the graph follows the new checkout. Failures stay in the modal with git's message.
- Live updates when files change via `watchFolder` and periodic 10-second polling.
- Clicking any commit or working tree row opens the details panel and loads the hierarchical file tree. The details pane is a native `v_resizable` split: drag its divider to trade height with the commit list. A wide pane puts the commit message and the file tree in two columns; a narrow one stacks them. In the stacked layout the commit message wraps and expands up to a readable cap, then scrolls instead of clipping.
- Clicking a file in the tree opens its diff in a dedicated Herdr tab with diff syntax highlighting and line numbers; the same file selects its existing tab instead of opening a duplicate. Diff tabs switch between inline, side-by-side and stacked layouts and highlight the exact changed characters.
- Selecting branches via the toolbar dropdown or clicking branch badges in the commit table filters the view to that branch's reachable history, cleanly terminating missing parent connections at the row edge.
- The Fetch / Pull / Push toolbar buttons run the matching git command; push sets the upstream automatically, the selector shows `↑n` / `↓n` against the tracked upstream, and unavailable actions explain why in their tooltip. With no remote, Push offers a **Publish to GitHub** modal after `gh auth status` succeeds: repository name suggested from the folder, Private / Public choice, then `gh repo create --source … --remote origin` and an upstream-setting push.
- The sparkles AI button beside the branch controls launches `opencode mini` through `hc run --bg`. While the worker starts or runs, its sparkles glyph becomes a native spinning arc, so the toolbar shows the cleanup is in progress. It reads `opencode models` and always starts with the best available free model (DeepSeek V4.1 Flash Free `#low` first, then other free entries), forcing the `#low` reasoning variant on every model and retrying once with the model's default variant if that variant is unavailable, sending the current branch, dirty paths, and in-progress operation. Right-clicking the button or choosing **AI commit model…** in the branch dropdown opens a scrollable, searchable picker with provider tabs (each provider's icon, free models first, **Show all** toggle); the picker also opens automatically when no free model can start or the worker stops before finishing. While the worker runs, a persistent toast with an animated GIF spinner shows the chosen model and stays until the worker settles; clicking it peeks at the worker. The agent follows `git-change-workflow`, resolves merge/rebase/cherry-pick conflicts, completes the operation, and makes atomic commits on the current branch; it slices hunks when one file mixes features, keeping each feature's integration in its own commit, and it is told never to push. If one new commit exceeds 1,000 changed lines, the finish toast warns and names it for review. When the session is idle and `git status` is clean, the mod dismisses the progress toast, reports the commit count, kills the worker terminal, and closes its tab/pane. Worker state is independent per checkout (`git-graph.activeTreeAgent.<encoded checkout>`), so every space can clean its own repository at the same time; views of one checkout share a worker and a second start is refused while it runs. A failure in another repository stops that worker's spinner and terminal immediately and reports the error, leaving the retry picker for when that checkout is shown again.
- Typing in the search input filters commits in real time by subject, author, email, hash, or ref name, and dynamically recalculates graph lanes on the filtered subset.
- Right-clicking any commit opens a native in-component context menu with 10 Git commands.
- Mutating actions (checkout, branch, tag, cherry-pick, revert, reset, merge, rebase) show toast notifications and automatically refresh the graph.
- Staging and committing run in the repository root the graph resolved, so they work the same in linked worktrees; paths are passed with `--literal-pathspecs` (a file named `*.js` touches only itself) and no shell is involved. Every action refreshes the graph and the file list.
  - **Stage** runs `git add -- <path>` (this also stages a deletion, or marks a conflict resolved). **Unstage** runs `git restore --staged -- <path>`, or `git rm --cached -- <path>` before the first commit. Neither shows a toast on success, since the file moves between groups; a failure shows git's message in an error toast.
  - **Stage All Changes** runs `git add --all`; **Unstage All** runs `git restore --staged -- .` (`git rm -r --cached -- .` before the first commit). Each is disabled with a hint when there is nothing to stage or unstage.
  - **Discard Changes…** opens a confirmation naming the file and saying it cannot be undone. A tracked file runs `git restore --source=HEAD --staged --worktree -- <path>`. An untracked file is described as deleted and runs `git clean -f -- <path>`. A file staged as new (not in HEAD) is described as removed from the index and deleted, and runs `git rm -f -- <path>`.
  - **Discard All Changes…** opens a confirmation with the file count and **Also delete N untracked files** (off by default; only shown when there are untracked or newly added files). It unstages everything, then restores tracked files with `git restore --worktree -- .`; newly added files therefore become untracked and are kept. Only with the toggle on does it finish with `git clean -fd -- .`; ignored files are never deleted. With only untracked files and the toggle off, it refuses with an explanation.
  - **Commit** runs `git commit -m <message>` with the whole message as one argument (line breaks kept), so only staged changes are committed. **Amend** fills the field with HEAD's message (unchecking it brings back the earlier draft), runs `git commit --amend -m <message>`, and shows a yellow warning when HEAD is already on its upstream (the branch is not ahead), because the amended commit then needs a force push. On success the box clears and amend turns off, a toast shows the new short SHA and subject, and the graph refreshes; on failure (a pre-commit hook, for example) git's stderr appears in red under the field and in an error toast.
  - While the message field has focus, letters and arrow keys type into it instead of driving the graph shortcuts; `Esc` leaves the field.
- Supports comprehensive keyboard navigation:
  - `↑` / `↓` or `k` / `j` (when not typing in search) moves selection across commits and working tree.
  - `Esc` dismisses dialogs, menus, search focus, or commit details hierarchically. Diff tabs close from the tab bar.
  - `Enter` submits active dialog forms.
  - `r` triggers manual refresh.
  - `b` toggles branch scope (`--all` vs. current branch).

## Built from

- `mods/git-graph/` — the GPUI mod component:
  - `main.js`: Main view component, file tree view, diff editor, branch selector, context menu, and dialogs.
  - `git-logic.js`: Pure functions for topological DAG lane allocation, ref parsing, file tree construction, and diff processing.
  - `mod.json`: Herdr mod manifest (`"place": "none"`, `"focusable": true`).
  - `icons/`: Clean vector SVG icons for the toolbar and graph (`branch.svg`, `tag.svg`, `commit.svg`, `merge.svg`, `refresh.svg`, `copy.svg`, `folder.svg`, `fetch.svg`, `pull.svg`, `push.svg`, `search.svg`, `expand.svg`, `chevron-down.svg`, `chevron-right.svg`, `plus.svg`, `minus.svg`, `discard.svg`) plus the bundled Material Icon Theme file/folder set (`folder-base.svg`, `typescript.svg`, `document.svg`, …; MIT, see `icons/LICENSE.txt`).
- `gpui-kit` & `gpui-base` — native GPU elements, flex layouts, virtual lists, focus handles, and text inputs.
- `herdr` module — `exec` (git commands), `hc` (background terminals), `terminals`, `readTextFile`, `watchFolder`, `theme()`, `settings()`, `shared()`, `notify()`, and `nextCommand()`.
- `preview.png` — real window capture showing `git-graph` running in Herdr.

## Watch out

- Keep the mod name `git-graph` stable: asset paths refer to `mods/git-graph/icons/...`.
- Unborn branches (new repositories with no commits yet) display a friendly empty state without failing git execution.
- Large diffs are truncated at 500,000 characters to ensure smooth GPU rendering.
- Lane colors and file status colors are derived dynamically from `theme()` so both dark and light modes maintain high visual contrast.
- Discarding cannot be undone: restored edits and deleted untracked files are gone (a file staged as new survives only as an unreachable blob until `git gc`).
- The commit box needs the WIP row, which only exists while the tree has changes; with a clean tree there is nowhere to amend just a message.
- Commit hooks run without a terminal. A hook that prompts, or a signing setup that needs a passphrase prompt, fails and shows its stderr.
- Clicking a file in **Staged Changes** opens the same working-tree diff (HEAD vs working tree) as in **Changes**, not the staged-only diff.
- The pushed-HEAD warning compares HEAD with its configured upstream only; a commit pushed to some other remote branch is not detected.

## Done when

- `herdr-app check` passes for `mods/git-graph` with zero errors.
- Running `./sync.sh` synchronizes the mod to `~/.config/herdr-app/mods/git-graph`.
- Opening in Herdr via `herdr-app do tab.new --name "Git Graph" --mod git-graph --props '{"folder":"/tmp/git-graph-demo"}'` renders the graph and working tree cleanly.
- `herdr-app status` reports `errors: []`.
- In a scratch repository with a modified, a partly staged, a newly added and an untracked file: Stage, Unstage, Discard Changes… and the WIP row's Stage All / Unstage All / Discard All (with and without deleting untracked files) leave `git status` as described above, and Commit / Amend create the expected commit with the typed message.
- `preflight.sh` passes all required checks (`README.md`, `RECIPE.md`, `preview.png`, `mods/git-graph`).
