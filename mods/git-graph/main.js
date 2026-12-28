// Herdr mod: git-graph
// A visual Git graph viewer with topological branch lanes, commit history,
// working tree inspection, hierarchical file tree, and interactive diff viewer.

import { View, div, svg, image, uniform_list, PathBuilder } from "gpui-kit";
import {
  v_flex,
  h_flex,
  InputState,
  Input,
  TextareaState,
  Textarea,
  v_virtual_list,
  Scrollbar,
  VirtualListScrollHandle,
} from "gpui-base";
import {
  spaces,
  panes,
  focused,
  props,
  exec,
  hc,
  pickFolder,
  watchFolder,
  theme,
  settings,
  shared,
  setShared,
  notify,
  nextCommand,
  readTextFile,
  run,
  terminals,
  layout,
  closeOverlay,
  appHome,
  window as herdrWindow,
} from "herdr";
import {
  countLines,
  formatRelativeTime,
  getLaneColor,
  getStatusColor,
  parseRefs,
  parseCommitLog,
  resolveDisplayRefs,
  prioritizeDisplayRefs,
  isWipCommit,
  badgeTooltip,
  extraRefsTooltip,
  computeLanes,
  buildFileTree,
  flattenFileTree,
  VIRTUAL_TREE_THRESHOLD,
  buildVirtualWorkingTreeItems,
  buildVirtualCommitTreeItems,
  workingTreeGroupHeaderAction,
  detailsColumns,
  tagArgs,
  deleteTagArgs,
  pushTagArgs,
  deleteRemoteTagArgs,
  lsRemoteTagArgs,
  remoteTagExists,
  parseRemoteTags,
  logArgs,
  diffRows,
  isDiffable,
  isBinaryDiff,
  parseTreeAgentSession,
  extractCommitMessage,
  highlightRows,
  buildDiffView,
  lineSegments,
  computeEffectiveRoot,
  isNestedCheckoutPath,
  wrapInlineRows,
  wrapSplitRows,
  isLayoutNodeVisible,
  isFreeModel,
  isLightColor,
  fileIconPath,
  FOLDER_ICON_PATH,
  FILE_EDITOR_MOD,
  FILE_EDITOR_INSTALL_HINT,
  fileEditorTabTarget,
  DIFF_TABS_KEY,
  diffTabTarget,
  resolveRepoPath,
  cleanModelLabel,
  modelBaseId,
  cleanAgentVariantFallback,
  isCleanAgentLimitError,
  resolveCleanAgentModelLogic,
  filterVisibleCleanModels,
  findLargeCommit,
  splitRemoteBranch,
  pushArgs,
  isPushRejection,
  deleteRemoteBranchArgs,
  fetchRemoteBranchArgs,
  renameRemoteBranchPushArgs,
  parseWorktreeList,
  linkedWorktreePrefixes,
  isLinkedWorktreePath,
  worktreeBranchMap,
  findBranchCheckout,
  markWorktreeRefs,
  findCheckoutSpace,
  mergedCheckArgs,
  removeWorktreeArgs,
  normalizeCheckoutPath,
  cloneDestination,
  SPACE_ACTIONS_MOD,
  OPENCODE_INSTALL_CMD,
  OPENCODE_DOCS_URL,
  contextMenuPosition,
  isPeekingTerminal,
  resolvePeekTransition,
  workingTreeState,
  parseStatusEntries,
  parseNumstat,
  parseGitlinks,
  isGitlinkPath,
  unstageArgs,
  discardFileArgs,
  stageAllPlan,
  unstageAllArgs,
  discardAllPlan,
  discardDialogMatches,
  worktreeDiffArgs,
  amendTarget,
  amendTargetMatches,
  commitBoxState,
  commitArgs,
  hasWorktreeWatchChange,
  clampDetailsShare,
  detailsPaneHeight,
  checkoutFailureMessage,
} from "./git-logic.js";

// The details pane and the commit list above it can each be dragged down to this
// height, so either one can take nearly the whole split.
const SPLIT_PANE_MIN = 40;
// The split's state lives in the app-wide shared store, not the mod's localStorage: that
// storage is per space, so a share saved in one space was simply absent in the next.
const DETAILS_SHARE_KEY = "git-graph.detailsShare";
// Whether the details pane was closed entirely (✕ Close or Esc): its own state, because
// a refresh must not select the working-tree row again and reopen what was closed.
const DETAILS_CLOSED_KEY = "git-graph.detailsClosed";
// The split's last measured height, for the panel and for a full tab, kept while the mod
// is loaded: a view built again when the panel comes back starts from it, so its first
// frame already has the details pane at its height.
const lastSplitHeight = { panel: 0, tab: 0 };
const splitPlace = () => (props()?.panel ? "panel" : "tab");
// The divider between the commit list and the details pane: what it takes to grab it.
const SPLIT_HANDLE = 6;

/** The details pane's share of the split from the shared store every copy reads; half when unset. */
function readDetailsShare() {
  const saved = shared(DETAILS_SHARE_KEY);
  return clampDetailsShare(saved == null ? 0.5 : Number(saved));
}

/** Whether the details pane was left closed (no commit selected); open when the key is unset. */
function readDetailsClosed() {
  return shared(DETAILS_CLOSED_KEY) === true;
}

const GRAPH_LOAD_TIMEOUT_MS = 30000;
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const NON_INTERACTIVE = ["-c", "core.editor=true", "-c", "core.pager=cat"];
// Remote operations may need the network: never wait for a terminal credential
// prompt, and abort transfers that stall instead of hanging the toolbar.
const NETWORK = [
  ...NON_INTERACTIVE,
  "-c",
  "credential.interactive=false",
  "-c",
  "http.lowSpeedLimit=1000",
  "-c",
  "http.lowSpeedTime=30",
];

// Background tree-cleanup agent. OpenCode's "mini" interface keeps the session
// watchable and steerable. Free models are always preferred; the stored choice
// is only used when it is still present in `opencode models`.
const CLEAN_AGENT_MODEL_PREFERENCE = [
  "opencode/deepseek-v4.1-flash-free#low",
  "opencode/glm-5.3-flash-free#low",
  "opencode/mimo-v2.6-flash-free",
  "opencode/pulse-alpha-free#low",
  "opencode/flint-40b-free#low",
  "opencode/beam-free#low",
  "opencode/crouton-alpha-free#low",
  "opencode/nemotron-3.5-lightning-free",
  "opencode-go/beam-free#low",
  "opencode-go/iceman-contributor-free",
  "opencode/big-pickle",
];
const CLEAN_AGENT_MODEL = CLEAN_AGENT_MODEL_PREFERENCE[0];
const CLEAN_AGENT_MODEL_KEY = "git-graph.cleanAgentModel";
// One worker per checkout: the machine and repository root are appended to
// this base key so several spaces can clean different repositories at the same
// time. The bare key stays as the fallback when no repository is resolved (and
// drains a worker started by an older copy of this mod before it was reloaded).
const CLEAN_AGENT_WORKER_KEY = "git-graph.activeTreeAgent";
// The keys that may hold a worker. Polling this index keeps a run settle-able
// even when no view of that checkout is open.
const CLEAN_AGENT_WORKER_KEYS_KEY = "git-graph.activeTreeAgentKeys";
const CLEAN_AGENT_LABEL = "AI commit worker";
// A message-only AI run uses the same worker machinery but its own keys: it reads
// the staged diff and writes one commit message, never the tree. Keeping it apart
// from the clean-worker key means the clean button's status cannot mask a message
// run (or the other way around) while both share the terminal/toast lifecycle.
const COMMIT_MSG_AGENT_KEY = "git-graph.activeCommitMessageAgent";
const COMMIT_MSG_AGENT_KEYS_KEY = "git-graph.activeCommitMessageAgentKeys";
const COMMIT_MSG_AGENT_LABEL = "AI commit message";
// A new commit above this many changed lines is worth a second look: the
// worker may have bundled several features into one file instead of slicing
// the hunks. The finish toast names it for review instead of claiming success.
const CLEAN_AGENT_LARGE_COMMIT_LINES = 1000;
// How long one copy of the mod holds the shared poll lease (milliseconds).
// Longer than a slow `opencode api` call, shorter than a stalled poll's wait.
const CLEAN_AGENT_POLL_LEASE_MS = 30 * 1000;
// The progress toast stays spinning until the worker settles; the timeout is
// only a safety net (milliseconds). finishTreeAgent closes it as soon as the
// commits land or the worker fails. GIF icons animate natively in the toast,
// so the ring turns without a redraw timer.
const CLEAN_AGENT_TOAST_TIMEOUT = 12 * 60 * 60 * 1000;
const CLEAN_AGENT_SPINNER_ON_DARK = "mods/git-graph/icons/spinner-on-dark.gif";
const CLEAN_AGENT_SPINNER_ON_LIGHT = "mods/git-graph/icons/spinner-on-light.gif";
const CLEAN_AGENT_SPINNER_SVG = "mods/git-graph/icons/spinner.svg";
// When no curated preference matches, free models from these families are
// listed first: they are the strongest at code edits and commit slicing.
const CLEAN_AGENT_FAMILY_RANK = [
  "deepseek",
  "glm",
  "qwen",
  "kimi",
  "mimo",
  "minimax",
  "mistral",
  "gemma",
  "nemotron",
  "flint",
  "beam",
  "pulse",
  "crouton",
  "iceman",
  "big-pickle",
];

/** Lower is better; unknown families come last. */
function cleanModelRank(id) {
  const name = String(id || "").split("/").pop() || "";
  const idx = CLEAN_AGENT_FAMILY_RANK.findIndex((family) => name.includes(family));
  return idx < 0 ? CLEAN_AGENT_FAMILY_RANK.length : idx;
}

// Provider tabs in the model picker. Icons are copied into this mod so the
// picker keeps them when published; unknown providers get the generic icon.
const CLEAN_PROVIDER_ORDER = ["opencode", "opencode-go", "github-copilot", "google", "deepseek"];
const CLEAN_PROVIDER_ICONS = {
  opencode: "mods/git-graph/icons/opencode.svg",
  "opencode-go": "mods/git-graph/icons/opencode.svg",
  "github-copilot": "mods/git-graph/icons/copilot.svg",
  google: "mods/git-graph/icons/gemini.svg",
  deepseek: "mods/git-graph/icons/deepseek.svg",
};
const CLEAN_PROVIDER_NAMES = {
  opencode: "OpenCode",
  "opencode-go": "OpenCode Go",
  "github-copilot": "Copilot",
  google: "Google",
  deepseek: "DeepSeek",
};

/** A short, human-readable provider name. */
function cleanProviderName(id) {
  const key = String(id || "other");
  if (CLEAN_PROVIDER_NAMES[key]) return CLEAN_PROVIDER_NAMES[key];
  return key
    .split(/[-_]/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(" ");
}

/** The icon for a provider, with a generic fallback. */
function cleanProviderIcon(id) {
  return CLEAN_PROVIDER_ICONS[String(id || "")] || "mods/git-graph/icons/provider.svg";
}

/** @param {any} c @returns {`#${string}`} */
const color = (c) => /** @type {`#${string}`} */ (c);

/** Human label for a porcelain status code. */
function statusLabel(status) {
  return { M: "Modified", A: "Added", D: "Deleted", U: "Conflict", R: "Renamed" }[status] || "Changed";
}

// The repository each space last resolved. A diff tab (any mod pane) has no
// cwd, so while one is focused the graph keeps the repository it found in
// that same space instead of falling back to the space's own folder. Keying
// by space keeps one space's target from leaking into another.
const rootBySpace = new Map();

/**
 * Chooses the directory and machine for Git commands using the active Herdr context.
 * @param {string | null} manualRoot Repository selected explicitly in the graph.
 * @param {string | null} currentRoot Last repository resolved by Git.
 * @param {string | null} manualOn Machine for the explicitly selected repository.
 * @param {string[]} [checkoutPaths] Known checkout roots of the current
 *   repository, so a terminal inside a linked checkout nested in
 *   `currentRoot` (or in a pinned location) resolves to that checkout
 *   instead of being treated as a subdirectory of the outer checkout.
 * @returns {{ cwd: string | null, on: string | null }}
 */
function resolveLocation(manualRoot, currentRoot, manualOn = null, checkoutPaths = []) {
  if (manualRoot) {
    return { cwd: manualRoot, on: manualOn };
  }
  const p = props();
  if (p?.repo || p?.cwd || p?.folder) {
    return { cwd: p.repo || p.cwd || p.folder, on: p.on || null };
  }
  const space = spaces().find((s) => s.active);
  const f = focused();
  // Herdr can keep focus in the previous space when the selected one has no
  // pane to focus (a pinned placeholder, say). Never read that pane's folder
  // as this space's: fall through to the space's own folder or terminals.
  const mine = Boolean(f && f.space === space?.id);
  const on =
    mine && f?.pane === null
      ? f.terminal?.includes("/")
        ? f.terminal.split("/")[0]
        : null
      : space?.machine ?? null;

  const found = (cwd) => {
    if (space?.id) rootBySpace.set(space.id, cwd);
    return { cwd, on };
  };

  const allPanes = panes();
  const focusedPane = mine && f?.pane ? allPanes.find((p) => p.pane === f.pane) : null;
  const focusedCwd = focusedPane?.cwd || (mine && f?.terminal ? f?.cwd : null);

  // A pinned space is anchored to its project. Terminals inside it may cd
  // anywhere; they must not move the graph off the pin — except into a
  // linked checkout nested in the pinned project (`.worktrees/<slug>`),
  // which is a different checkout of that same project, not a subdirectory
  // of it. A focused mod pane (a diff tab) has no cwd of its own, so there
  // the repository this space resolved last is kept when it is such a
  // nested checkout, instead of flipping back to the pin.
  const pinnedLoc = (shared("spaces.pinned_locations") ?? {})[space?.id];
  if (pinnedLoc) {
    const remembered = space?.id ? rootBySpace.get(space.id) : null;
    if (focusedCwd && isNestedCheckoutPath(focusedCwd, pinnedLoc, checkoutPaths)) {
      return found(focusedCwd);
    }
    if (!focusedCwd && remembered && isNestedCheckoutPath(remembered, pinnedLoc, checkoutPaths)) {
      return found(remembered);
    }
    return found(pinnedLoc);
  }

  // 1. The terminal you are looking at: the graph follows it, unless it is
  //    already inside the repo on screen. A linked checkout nested inside
  //    that repo counts as a different checkout, not as a subdirectory.
  // A focused mod pane (a diff tab, for example) has no folder of its own.
  // Keep the repository this space resolved last, never another space's. The
  // file editor is the exception: its active file still selects the repo.
  if (focusedPane?.mod && focusedPane.mod !== FILE_EDITOR_MOD && space?.id && rootBySpace.has(space.id)) {
    return { cwd: rootBySpace.get(space.id), on };
  }
  if (focusedCwd) {
    return found(computeEffectiveRoot(currentRoot, focusedCwd, checkoutPaths));
  }

  // 2. Editor panes have no cwd. Use the active tab's registered file so Git
  //    can find its repository even when the workspace was opened at home.
  const editorTab = space?.tabs?.find((tab) => tab.active);
  if (editorTab && allPanes.some((pane) => pane.tab === editorTab.id && pane.mod === FILE_EDITOR_MOD)) {
    const openTabs = shared("file-editor.openTabs") ?? {};
    const entry = Object.values(openTabs).find((tab) => tab?.tabId === editorTab.id);
    if (entry) {
      const filePath = resolveRepoPath(entry.root, entry.file);
      if (entry.file && filePath.startsWith("/")) {
        const fileFolder = filePath.slice(0, Math.max(1, filePath.lastIndexOf("/")));
        return found(computeEffectiveRoot(currentRoot, fileFolder, checkoutPaths));
      }
    }
  }

  // 3. The terminal in this mod's own tab: the pane it was split beside.
  const activeTabPane = mine ? allPanes.find((p) => p.tab === f?.tab && p.cwd && !p.mod) : null;
  if (activeTabPane?.cwd) {
    return found(computeEffectiveRoot(currentRoot, activeTabPane.cwd, checkoutPaths));
  }

  // 4. The space itself.
  if (space?.folder) return found(space.folder);

  // 5. Any terminal in the space.
  const tabIds = new Set((space?.tabs ?? []).map((t) => t.id));
  const activeSpacePane = allPanes.find((p) => tabIds.has(p.tab) && p.cwd && !p.mod);
  if (activeSpacePane?.cwd) return found(activeSpacePane.cwd);

  // 6. Last resort: a root already resolved for this view.
  if (currentRoot) return found(currentRoot);

  return { cwd: null, on };
}

async function detectInProgress(root, on) {
  const git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
  try {
    const mergeP = await git(["rev-parse", "--git-path", "MERGE_HEAD"]);
    if (mergeP.code === 0 && mergeP.stdout.trim()) {
      const chk = await exec("test", ["-e", mergeP.stdout.trim()], { cwd: root, on });
      if (chk.code === 0) return "merge";
    }
    const rebaseMergeP = await git(["rev-parse", "--git-path", "rebase-merge"]);
    if (rebaseMergeP.code === 0 && rebaseMergeP.stdout.trim()) {
      const chk = await exec("test", ["-d", rebaseMergeP.stdout.trim()], { cwd: root, on });
      if (chk.code === 0) return "rebase";
    }
    const rebaseApplyP = await git(["rev-parse", "--git-path", "rebase-apply"]);
    if (rebaseApplyP.code === 0 && rebaseApplyP.stdout.trim()) {
      const chk = await exec("test", ["-d", rebaseApplyP.stdout.trim()], { cwd: root, on });
      if (chk.code === 0) return "rebase";
    }
    const cherryP = await git(["rev-parse", "--git-path", "CHERRY_PICK_HEAD"]);
    if (cherryP.code === 0 && cherryP.stdout.trim()) {
      const chk = await exec("test", ["-e", cherryP.stdout.trim()], { cwd: root, on });
      if (chk.code === 0) return "cherry-pick";
    }
    const revertP = await git(["rev-parse", "--git-path", "REVERT_HEAD"]);
    if (revertP.code === 0 && revertP.stdout.trim()) {
      const chk = await exec("test", ["-e", revertP.stdout.trim()], { cwd: root, on });
      if (chk.code === 0) return "revert";
    }
  } catch {}
  return null;
}

export default class GitGraph extends View {
  init(_props, cx) {
    const p = props() || {};
    // A diff viewer tab: the mod is opened with { diffFile, diffKind, diffHash? }
    // and renders that one diff full size instead of the graph.
    this.diffMode = typeof p.diffFile === "string" && p.diffFile.length > 0;
    this.diffFile = this.diffMode ? p.diffFile : null;
    this.diffKind = p.diffKind === "commit" ? "commit" : "worktree";
    this.diffHash = typeof p.diffHash === "string" ? p.diffHash : null;
    this.diffSide = this.diffKind === "worktree" && p.diffSide === "staged" ? "staged" : this.diffKind === "worktree" ? "unstaged" : null;
    this.diffOn = typeof p.on === "string" ? p.on : null;
    this.diffText = null;
    this.diffError = null;
    const savedDiffView = shared("git-graph.diffView");
    const requestedDiffView = typeof p.diffView === "string" ? p.diffView : null;
    const diffView =
      requestedDiffView === "inline" || requestedDiffView === "split" || requestedDiffView === "stacked"
        ? requestedDiffView
        : savedDiffView === "split" || savedDiffView === "stacked"
          ? savedDiffView
          : "inline";
    this.diffView = diffView;
    const requestedDiffWrap = typeof p.diffWrap === "boolean" ? p.diffWrap : null;
    this.diffWrap = requestedDiffWrap ?? (shared("git-graph.diffWrap") === true);
    this.diffDisplay = null;
    this.diffDisplayKey = null;

    this.commits = [];
    this.filteredCommits = [];
    // Every stageable status entry; `workingTreeFiles` is the visible 1000-row
    // slice. Batch Stage/Discard always use the complete list.
    this.workingTreeEntries = [];
    this.workingTreeFiles = [];
    this.worktreePrefixes = [];
    this.gitlinks = new Set();
    this.stageAllPreparing = false;
    this.branchFilter = "all"; // 'all' | 'current' | explicit branch name
    this.currentBranch = "";
    this.availableBranches = [];
    this.hasHead = true;
    this.commitLimit = 100;
    this.commitDetailsCache = new Map();

    this.selectedCommit = null;
    this.commitDetails = null;
    this.commitFiles = [];
    this.selectedFile = null;
    this.hoveredFilePath = null;
    // null while the live mods folder is checked, then true/false.
    this.fileEditorAvailable = null;
    // null while the worktree-plus (space-actions) mod is checked, then true/false.
    this.spaceActionsAvailable = null;
    // Every checkout of this repo from `git worktree list` (see parseWorktreeList).
    this.checkouts = [];
    // Checkout paths last loaded from `git worktree list`, kept for location
    // resolution across loads. `this.checkouts` is cleared while a load
    // switches roots; resolving locations from that transient empty list
    // would flip the location key back to the outer checkout mid-load, then
    // flip again when the list repopulates — an endless refresh loop when a
    // terminal sits in a nested checkout.
    this.knownCheckoutPaths = [];
    this.collapsedFolders = new Set();
    this.collapsedGroups = new Set(); // "staged" / "changes" in the working-tree list
    this.treeListWidth = 0;
    this.lastTreeLeftClickEvent = null;
    this.treeCacheVersion = 0;
    this._treeCache = null;
    this.diffRows = [];
    this.diffLeft = [];
    this.diffRight = [];
    this.diffWidth = 0;
    this.diffLeftWidth = 0;
    this.diffRightWidth = 0;
    this.diffAdd = 0;
    this.diffDel = 0;
    this.diffLoading = false;
    this.diffScroll = null;

    this.maxLane = 0;
    this.loading = false;
    this.graphLoad = null;
    this.pendingRefresh = false;
    this.pendingRemoteTags = false;
    this.busy = false;
    this.error = null;
    // True when the resolved folder is not inside a Git worktree, so the
    // empty state can offer `git init` / `git clone` instead of a plain error.
    this.noRepository = false;
    this.root = this.diffMode && typeof p.folder === "string" && p.folder ? p.folder : null;
    this.context = null;
    this.watched = null;
    this.watchToken = null;
    this.wasVisible = false;

    this.searchQuery = "";
    this.searchOpen = false;
    this.typing = false;
    this.lastLeftClickEvent = null;
    this.lastListLeftClickEvent = null;
    this.lastRightClickRootPos = null;
    this.lastRightClickEvent = null;
    this.rootOrigin = null;
    this.rootBounds = null;
    this.width = 0;
    this.height = 0;
    // Height of the commit list + details split, measured, and the details pane's share
    // of it: half to start, then whatever was left last, read from the shared store so
    // it outlives a restart and follows the person from space to space.
    this.splitHeight = lastSplitHeight[splitPlace()];
    this.detailsShare = readDetailsShare();
    this.detailsClosed = readDetailsClosed();
    this.splitDrag = null;
    this.manualRoot = null;
    // Machine that owns `manualRoot`. A folder picked locally runs git here,
    // while a clone keeps the machine the graph resolved.
    this.manualOn = null;

    this.branchDropdownOpen = false;
    this.contextMenu = null; // { type: 'commit' | 'branch' | 'stash' | 'working-tree', commit?, ref?, x: number, y: number }
    this.modalDialog = null; // { type: string, commit?: any, ref?: any, resetMode?: string, ... }
    this.modalInput = null;
    this.modalTagMessageInput = null;
    this.inProgressOp = null; // { type: string, conflicts: number }

    // Saved stashes. Each one becomes a dedicated graph row above the working
    // tree instead of leaking Git's internal WIP/index/untracked commits.
    this.stashes = []; // [{ ref, hash, baseHash, subject, author, email, timestamp }]
    this.stashNodes = []; // pseudo-commits rendered in the table
    this.stagedCount = 0;

    // Remote tracking state for the fetch / pull / push toolbar buttons.
    this.upstream = null; // e.g. "origin/main"
    this.remotes = [];
    this.ahead = 0;
    this.behind = 0;
    this.detached = false;
    this.remoteAction = null; // "fetch" | "pull" | "push" while one is running

    // Remote tag presence for the tag badges (`v1 | origin`). This costs a
    // network round trip, so it is cached per repository + remote set and only
    // refreshed on load, manual refresh, and successful remote actions.
    this.remoteTagMap = new Map(); // tag name -> Set of remotes
    this.remoteTagsSignature = null;
    this.remoteTagsLoading = null;
    this.remoteTagsToken = null;

    // Background AI commit worker, independent per checkout. The terminal it
    // runs in is closed as soon as its commits land and the tree is clean.
    this.treeAgentStartingKeys = new Set(); // space keys whose launch is in flight
    this.treeAgentChecks = new Map(); // space key -> { sessionId, at, inFlight }
    this.treeAgentModel = null; // last resolved model id
    this.commitMsgStartingKeys = new Set(); // checkout keys whose message launch is in flight
    this.commitMsgChecks = new Map(); // checkout key -> { sessionId, at, inFlight }
    this.cleanModelsCache = null; // { at, root, on, models } from `opencode models`
    this.cleanModelNoLow = new Set(); // model ids whose low variant this session rejected
    this.cleanModelExhausted = new Set(); // model ids this session's worker hit a usage limit on
    this.opencodeInstalled = props()?.noOpencode ? false : null; // boolean | null when unknown

    if (props()?.openModelPicker) {
      cx.timer.after(300, (cx) => {
        this.openCleanAgentModelPicker(cx);
      });
    }

    this.handle = cx.focus_handle();

    // Opening a changed file needs the optional file-editor mod, and worktree
    // switching the optional worktree-plus mod. Keep re-checking both, so
    // installing or turning one off applies without reopening the tab.
    this.detectFileEditor(cx);
    this.detectSpaceActions(cx);
    cx.timer.every(60000, (cx) => {
      if (herdrWindow()?.visible === false) return;
      this.detectFileEditor(cx);
      this.detectSpaceActions(cx);
    });

    if (this.diffMode) {
      this.diffScroll = VirtualListScrollHandle.new();
      this.loadDiffTab(cx);
      this._cx = cx;
    this._visCheckPending = false;
    this.wasVisible = this.isViewVisible();
      // Only a working-tree diff can change under us; a commit's cannot.
      if (this.diffKind === "worktree") {
        cx.timer.every(10000, (cx) => {
          if (this.isViewVisible()) this.loadDiffTab(cx);
        });
        // Every open diff tab runs this, shown or not, and each check copies
        // Herdr's spaces and panes into JavaScript: keep it slow.
        cx.timer.every(1000, (cx) => {
          if (herdrWindow()?.visible === false) {
            this.wasVisible = false;
            return;
          }
          const visible = this.isViewVisible();
          const justOpened = visible && !this.wasVisible;
          this.wasVisible = visible;
          if (justOpened) this.loadDiffTab(cx);
        });
      }
      return;
    }

    // Scroll position of the commit list, so a branch-filter change can jump
    // back to the top where the selected branch's tip commit sits.
    this.commitListScroll = VirtualListScrollHandle.new();
    this.treeListScroll = VirtualListScrollHandle.new();
    this.scrollToTopOnLoad = false;
    this.searchInput = InputState.new({ placeholder: "Filter commits, authors, hashes, refs…" });
    // Commit box shown with the working tree. Enter makes a new line; only the
    // button commits.
    this.commitInput = TextareaState.new({ placeholder: "Commit message", rows: 3 });
    this.commitMessage = "";
    this.commitTyping = false;
    this.commitAmend = false;
    this.commitDraft = ""; // the message typed before Amend replaced it
    this.commitError = null;
    this.commitAmendLoading = false;
    this.commitAmendTarget = null; // { root, on, hash } the loaded message belongs to
    this.commitAmendPending = null; // { root, on, hash } while the message loads
    this.commitAmendToken = 0;
    this.commitRequestToken = 0;
    this.headHash = null;
    this.commitInput.on("change", (_e, cx) => {
      this.commitMessage = this.commitInput.value();
      this.commitError = null;
      cx.notify();
    });
    this.commitInput.on("focus", (_e, cx) => {
      this.commitTyping = true;
      cx.notify();
    });
    this.commitInput.on("blur", (_e, cx) => {
      this.commitTyping = false;
      cx.notify();
    });
    // OpenCode Mini does not report agent status; follow its session instead.
    // A worker may already be running, so settle it once right away.
    if (this.hasTreeAgent() || this.hasMessageAgent()) {
      cx.timer.after(500, (cx) => this.pollTreeAgents(cx));
    }
    cx.timer.every(10000, (cx) => this.pollTreeAgents(cx));
    this.searchInput.on("change", (_e, cx) => {
      this.searchQuery = this.searchInput.value().toLowerCase().trim();
      this.applyFilter();
      cx.notify();
    });
    this.searchInput.on("focus", (_e, cx) => {
      this.typing = true;
      cx.notify();
    });
    this.searchInput.on("blur", (_e, cx) => {
      this.typing = false;
      cx.notify();
    });

    // Herdr command listener
    cx.spawn(async (cx) => {
      while (true) {
        const cmd = await nextCommand();
        if (cmd === "focus") {
          this.focusActiveInput(cx);
          cx.notify();
        }
      }
    });

    this._cx = cx;
    this._visCheckPending = false;
    this.wasVisible = this.isViewVisible();
    cx.timer.after(1, (cx) => {
      if (this.context === null) this.refresh(cx);
    });
    // Hidden copies (other tabs or spaces) skip the git sweep: the visibility
    // watcher below refreshes them as soon as they are shown again.
    cx.timer.every(30000, (cx) => {
      if (this.isViewVisible()) this.refresh(cx);
    });
    // Switching spaces or opening the Changes panel does not re-render the
    // panel by itself: watch visibility and location (in memory only, no git)
    // so the graph reloads automatically as soon as it opens or changes.
    cx.timer.every(2000, (cx) => {
      const visible = this.isViewVisible();
      if (!visible) {
        this.wasVisible = false;
        if (this.hasTreeAgent()) this.syncTreeAgentPeek(cx);
        return;
      }
      const justOpened = !this.wasVisible;
      this.wasVisible = true;
      if (justOpened || this.getKey() !== this.context) {
        this.refresh(cx);
      } else if (this.graphLoad && Date.now() >= this.graphLoad.deadline) {
        this.error = "Git graph refresh timed out. Press r to retry.";
        this.finishGraphLoad(this.graphLoad, cx);
      }
      if (this.hasTreeAgent()) this.syncTreeAgentPeek(cx);
    });
  }

  /**
   * Releases watchers and resources on tab close.
   *
   * @param {import("./gpui-kit.js").Context} _cx
   */
  async close(_cx) {
    this.watched = null;
    this.watchToken = null;
    this.graphLoad = null;
    // A diff tab never owns the AI worker's toast.
    if (this.diffMode) return;
    // A closed graph tab must not leave a 12-hour progress toast behind.
    // Its poll timer dies with it, so the toast cannot be left for later.
    // Only this copy's space is touched; other spaces keep their own workers.
    const worker = this.getTreeAgent();
    if (worker?.toastId) {
      this.closeTreeAgentToast(worker);
      this.setTreeAgent({ ...worker, toastId: null, peekOpen: false });
    }
  }

  /**
   * Checks the live mods folder for the file-editor mod. Herdr loads mods from
   * this machine even when the repository lives in a remote space.
   *
   * @param {import("./gpui-kit.js").Context} cx
   */
  detectFileEditor(cx) {
    cx.spawn(async (cx) => {
      let available = false;
      try {
        const manifest = await readTextFile(`${appHome()}/mods/${FILE_EDITOR_MOD}/mod.json`);
        available = typeof manifest === "string";
      } catch {
        available = false;
      }
      if (this.fileEditorAvailable !== available) {
        this.fileEditorAvailable = available;
        cx.notify();
      }
    });
  }

  /**
   * Checks the live mods folder for the worktree-plus (space-actions) mod. The
   * branch menu switches to a branch's worktree space and removes worktree
   * branches only while that mod is present; otherwise it keeps plain git.
   *
   * @param {import("./gpui-kit.js").Context} cx
   */
  detectSpaceActions(cx) {
    cx.spawn(async (cx) => {
      let available = false;
      try {
        const manifest = await readTextFile(`${appHome()}/mods/${SPACE_ACTIONS_MOD}/mod.json`);
        available = typeof manifest === "string";
      } catch {
        available = false;
      }
      if (this.spaceActionsAvailable !== available) {
        this.spaceActionsAvailable = available;
        cx.notify();
      }
    });
  }

  /**
   * Opens one changed file in the file-editor mod. Reuses a live file-editor
   * tab recorded in shared state, and explains the dependency when the mod is
   * missing instead of asking Herdr to open a tab that cannot render.
   *
   * @param {string} path Repository-relative file path.
   * @param {import("./gpui-kit.js").ViewContext} cx
   */
  openFileInEditor(path, cx) {
    if (this.fileEditorAvailable !== true) {
      notify({
        title: "file-editor mod required",
        body: FILE_EDITOR_INSTALL_HINT,
        level: "warning",
      });
      return;
    }
    const root = this.root;
    if (!root) return;
    const normPath = path.startsWith(root + "/") ? path.slice(root.length + 1) : path;

    const activeTabs = spaces().find((space) => space.active)?.tabs ?? [];
    const editorTabIds = new Set(
      panes()
        .filter((pane) => pane.mod === FILE_EDITOR_MOD)
        .map((pane) => pane.tab)
    );
    const sharedTabs = shared("file-editor.openTabs");
    const openTabs = sharedTabs && typeof sharedTabs === "object" ? sharedTabs : {};
    const target = fileEditorTabTarget(root, normPath, activeTabs, openTabs, editorTabIds);

    if (target.existingTabId) {
      run("tab.select", { id: target.existingTabId });
      cx.notify();
      return;
    }
    if (target.entry) {
      setShared("file-editor.openTabs", { ...openTabs, [target.fileKey]: target.entry });
    }

    /** @type {Record<string, any>} */
    const tabProps = { folder: root, file: normPath };
    const on = this.on ?? this.diffOn;
    if (on) tabProps.on = on;
    run("tab.new", { name: target.tabName, mod: FILE_EDITOR_MOD, props: tabProps });
    cx.notify();
  }

  /** Reads the one diff this tab was opened for, as a unified diff string. */
  async readDiff(root) {
    let path = this.diffFile;
    const on = this.diffOn;

    if (path && root && path.startsWith(root + "/")) {
      path = path.slice(root.length + 1);
    }

    if (!isDiffable(path)) {
      return "Binary file · cannot be diffed";
    }

    if (this.diffKind === "commit") {
      if (!this.diffHash) throw new Error("No commit for this diff");
      const r = await exec(
        "git",
        [
          ...READ,
          "show",
          "-m",
          "--first-parent",
          "--root",
          "--format=",
          "--no-ext-diff",
          "--no-textconv",
          "--no-color",
          this.diffHash,
          "--",
          path,
        ],
        { cwd: root, on }
      );
      if (r.code !== 0) throw new Error(r.stderr.trim() || "git show failed");
      if (isBinaryDiff(r.stdout)) {
        return "Binary file · cannot be diffed";
      }
      const text = r.stdout.trim() ? r.stdout : "No differences found";
      return text.length > 500000 ? text.slice(0, 500000) + "\n… (diff truncated)" : text;
    }

    // Staged Changes reads HEAD→index; Changes reads index→worktree. An
    // untracked file only exists in the working tree, so its unstaged diff is
    // synthesized from the contents instead.
    const side = this.diffSide === "staged" ? "staged" : "unstaged";
    if (side === "unstaged") {
      const tracked = await exec("git", [...READ, "--literal-pathspecs", "ls-files", "--error-unmatch", "--", path], { cwd: root, on });
      if (tracked.code !== 0) {
        const fullPath = path.startsWith("/") ? path : `${root}/${path}`;
        const text = await readTextFile(fullPath, { on }).catch(() => null);
        if (text === null) return "Cannot preview this file (binary, too large, or unreadable)";
        if (text.includes("\0")) return "Binary file · cannot be diffed";
        const lines = text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 1500);
        const header = `--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n`;
        return header + lines.map((l) => `+${l}`).join("\n");
      }
    }

    const head = await exec("git", [...READ, "rev-parse", "--verify", "HEAD"], { cwd: root, on });
    const r = await exec(
      "git",
      [...READ, ...worktreeDiffArgs(path, { side, hasHead: head.code === 0 })],
      { cwd: root, on }
    );
    if (r.code !== 0) throw new Error(r.stderr.trim() || "git diff failed");
    if (isBinaryDiff(r.stdout)) {
      return "Binary file · cannot be diffed";
    }
    const text = r.stdout.trim() ? r.stdout : "No differences found";
    return text.length > 500000 ? text.slice(0, 500000) + "\n… (diff truncated)" : text;
  }

  /** Loads the tab's diff and rebuilds the editor only when the text changed. */
  loadDiffTab(cx) {
    if (this.diffLoading || !this.diffFile) return;
    if (!isDiffable(this.diffFile)) {
      this.diffLoading = false;
      this.diffText = "Binary file · cannot be diffed";
      this.diffRows = [];
      this.diffError = null;
      cx.notify();
      return;
    }
    this.diffLoading = true;
    cx.notify();

    // A diff tab is pinned to the folder it was opened with. Never resolve it
    // from the active editor or space: that would retarget the tab when the
    // person switches tabs or spaces.
    const cwd =
      this.root ||
      (this.diffFile && this.diffFile.startsWith("/")
        ? this.diffFile.slice(0, this.diffFile.lastIndexOf("/")) || "/"
        : null);

    cx.spawn(async (cx) => {
      try {
        if (!cwd) throw new Error("No folder for this diff");
        const top = await exec("git", [...READ, "rev-parse", "--show-toplevel"], { cwd, on: this.diffOn });
        if (top.code !== 0) throw new Error(top.stderr.trim() || "Not a git repository");
        const root = top.stdout.trim();
        this.root = root;
        if (this.diffFile && this.diffFile.startsWith(root + "/")) {
          this.diffFile = this.diffFile.slice(root.length + 1);
        }

        const text = await this.readDiff(root);
        this.diffError = null;
        if (text !== this.diffText) {
          this.diffText = text;
          const highlighted = highlightRows(diffRows(text), this.diffFile);
          const view = buildDiffView(highlighted);
          this.diffRows = view.inline;
          this.diffLeft = view.left;
          this.diffRight = view.right;
          this.diffDisplayKey = null;
          this.diffAdd = this.diffRows.filter((row) => row.kind === "+").length;
          this.diffDel = this.diffRows.filter((row) => row.kind === "-").length;
          const longest = this.diffRows.reduce((n, row) => Math.max(n, row.text.length), 0);
          this.diffWidth = Math.max(320, 132 + Math.ceil(longest * 7.6));
          const leftLongest = this.splitLongest(view.left, "old");
          const rightLongest = this.splitLongest(view.right, "new");
          this.diffLeftWidth = Math.max(240, 76 + Math.ceil(leftLongest * 7.6));
          this.diffRightWidth = Math.max(240, 76 + Math.ceil(rightLongest * 7.6));
        }
        // A working-tree diff goes stale as files change; a commit's does not.
        if (this.diffKind === "worktree") this.watchDiff(cx, root);
      } catch (err) {
        this.diffError = err instanceof Error ? err.message : String(err);
      } finally {
        this.diffLoading = false;
        cx.notify();
      }
    });
  }

  /** Keeps a working-tree diff tab live while files are edited. */
  watchDiff(cx, root) {
    if (this.watched === root) return;
    this.watched = root;
    cx.spawn(async (cx) => {
      try {
        while (this.watched === root) {
          const changed = await watchFolder(root);
          if (this.watched === root && hasWorktreeWatchChange(root, changed)) {
            this.loadDiffTab(cx);
          }
        }
      } catch {
        if (this.watched === root) this.watched = null;
      }
    });
  }

  /** Longest line in one split column, used as that pane's scroll width. */
  splitLongest(rows, side) {
    let longest = 0;
    for (const row of rows) {
      const text =
        row.kind === "pair"
          ? side === "old"
            ? row.left?.text ?? ""
            : row.right?.text ?? ""
          : row.text ?? "";
      if (text.length > longest) longest = text.length;
    }
    return longest;
  }

  /** Switches between the inline, side-by-side and stacked diff layouts. */
  setDiffView(mode, cx) {
    if (this.diffView === mode) return;
    this.diffView = mode;
    setShared("git-graph.diffView", mode);
    cx.notify();
  }

  /** Turns soft wrapping on or off for diff lines. */
  setDiffWrap(wrap, cx) {
    if (this.diffWrap === wrap) return;
    this.diffWrap = wrap;
    setShared("git-graph.diffWrap", wrap);
    cx.notify();
  }

  /** Approximate code-point width available to one wrapped diff line. */
  diffColumns(panes) {
    const width = this.width > 0 ? this.width : 1200;
    const paneWidth = width / panes;
    const gutter = this.diffView === "inline" ? 132 : 76;
    return Math.max(1, Math.floor((paneWidth - gutter) / 7.6));
  }

  /**
   * The rows the visible diff list draws: the parsed rows when wrapping is
   * off, or their wrapped display rows when it is on. Cached per layout, row
   * set and width so scrolling and repainting do not re-wrap every frame.
   */
  diffDisplayRows() {
    const panes = this.diffView === "split" ? 2 : 1;
    const columns = this.diffColumns(panes);
    const key = `${this.diffWrap ? "wrap" : "scroll"}|${this.diffView}|${columns}|${this.diffRows.length}|${this.diffLeft.length}`;
    if (this.diffDisplayKey === key) return this.diffDisplay;

    /** @type {Record<string, any>} */
    let display;
    if (this.diffView === "inline") {
      display = {
        inline: this.diffWrap ? wrapInlineRows(this.diffRows, columns) : this.diffRows,
      };
    } else {
      const split = this.diffWrap
        ? wrapSplitRows(this.diffLeft, this.diffRight, columns)
        : { left: this.diffLeft, right: this.diffRight };
      display = { left: split.left, right: split.right };
    }

    this.diffDisplayKey = key;
    this.diffDisplay = display;
    return display;
  }

  /** Theme color for a token kind emitted by the diff highlighter. */
  tokenColor(kind, t) {
    switch (kind) {
      case "keyword":
        return t.ansi5;
      case "string":
        return t.ansi2;
      case "number":
        return t.ansi3;
      case "comment":
        return t.dim;
      case "function":
        return t.ansi4;
      case "property":
        return t.ansi6;
      case "type":
        return t.ansi4;
      default:
        return null;
    }
  }

  /** One row of the unified diff: both gutters, a sign, and the line. */
  diffRow(row, t) {
    const mono = String(settings().font_family ?? "JetBrains Mono");

    if (row.kind === "@") {
      return h_flex()
        .w_full()
        .h(22)
        .flex_none()
        .px(12)
        .items_center()
        .bg(color(t.raised))
        .font_family(mono)
        .text_size(10.5)
        .text_color(color(t.ansi4))
        .child(div().truncate().child(row.text));
    }

    if (row.kind === "\\") {
      return h_flex()
        .w_full()
        .h(22)
        .flex_none()
        .px(12)
        .items_center()
        .font_family(mono)
        .text_size(10.5)
        .text_color(color(t.dim))
        .child(div().truncate().child(row.text));
    }

    const add = row.kind === "+";
    const del = row.kind === "-";
    const changeBg = color((add ? t.ansi2 : t.ansi1) + "55");
    return h_flex()
      .w_full()
      .h(22)
      .flex_none()
      .when(add, (e) => e.bg(color(t.ansi2 + "18")))
      .when(del, (e) => e.bg(color(t.ansi1 + "18")))
      .child(
        div()
          .w(44)
          .flex_none()
          .pr(8)
          .text_right()
          .text_size(10)
          .text_color(color(t.dim))
          .child(row.oldNum != null ? String(row.oldNum) : "")
      )
      .child(
        div()
          .w(44)
          .flex_none()
          .pr(8)
          .text_right()
          .text_size(10)
          .text_color(color(add || del ? t.muted : t.dim))
          .child(row.newNum != null ? String(row.newNum) : "")
      )
      .child(
        div()
          .w(18)
          .flex_none()
          .text_center()
          .font_semibold()
          .text_color(color(add ? t.ansi2 : del ? t.ansi1 : t.muted))
          .child(add ? "+" : del ? "−" : " ")
      )
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .items_center()
          .overflow_hidden()
          .children(
            lineSegments(row.spans, row.changes).map((span) =>
              div()
                .flex_none()
                .text_color(color(this.tokenColor(span.kind, t) ?? (add || del ? t.foreground : t.muted)))
                .when(span.changed, (e) => e.bg(changeBg))
                .child(span.text)
            )
          )
      );
  }

  /** One line cell in a split pane: gutter, sign, and character-level spans. */
  splitLineCell(cell, t) {
    const add = cell.kind === "+";
    const del = cell.kind === "-";
    const changeBg = color((add ? t.ansi2 : t.ansi1) + "55");
    return h_flex()
      .w_full()
      .h(22)
      .flex_none()
      .when(add, (e) => e.bg(color(t.ansi2 + "18")))
      .when(del, (e) => e.bg(color(t.ansi1 + "18")))
      .child(
        div()
          .w(44)
          .flex_none()
          .pr(8)
          .text_right()
          .text_size(10)
          .text_color(color(t.dim))
          .child(cell.num != null ? String(cell.num) : "")
      )
      .child(
        div()
          .w(18)
          .flex_none()
          .text_center()
          .font_semibold()
          .text_color(color(add ? t.ansi2 : del ? t.ansi1 : t.muted))
          .child(add ? "+" : del ? "−" : " ")
      )
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .items_center()
          .overflow_hidden()
          .child(
            h_flex()
              .flex_none()
              .children(
                lineSegments(cell.spans, cell.changes).map((span) =>
                  div()
                    .flex_none()
                    .text_color(color(this.tokenColor(span.kind, t) ?? (add || del ? t.foreground : t.muted)))
                    .when(span.changed, (e) => e.bg(changeBg))
                    .child(span.text)
                )
              )
          )
      );
  }

  /** The hatched-looking filler on the side where a paired line has no counterpart. */
  splitFillerCell(t) {
    return h_flex().w_full().h(22).flex_none().bg(color(t.raised + "40"));
  }

  /** One row of a split pane; both panes get the same row count and heights. */
  splitRow(row, side, t) {
    if (row.kind === "pair") {
      const cell = side === "old" ? row.left : row.right;
      return cell ? this.splitLineCell(cell, t) : this.splitFillerCell(t);
    }

    if (row.kind === "@") {
      return h_flex()
        .w_full()
        .h(22)
        .flex_none()
        .px(12)
        .items_center()
        .bg(color(t.raised))
        .text_size(10.5)
        .text_color(color(t.ansi4))
        .child(div().truncate().child(row.text));
    }

    return h_flex()
      .w_full()
      .h(22)
      .flex_none()
      .px(12)
      .items_center()
      .text_size(10.5)
      .text_color(color(t.dim))
      .child(div().truncate().child(row.text ?? ""));
  }

  /**
   * One half of a split diff. Both halves are virtual lists tracking the same
   * scroll handle, so a wheel, trackpad or scrollbar drag in either pane moves
   * them together; each keeps its own horizontal scrollbar.
   */
  renderSplitPane(side, t) {
    const display = this.diffDisplayRows();
    const rows = side === "old" ? display.left : display.right;
    const width = side === "old" ? this.diffLeftWidth : this.diffRightWidth;
    const id = side === "old" ? "diff-split-old" : "diff-split-new";

    return v_flex()
      .size_full()
      .min_w(0)
      .min_h(0)
      .relative()
      .font_family(String(settings().font_family ?? "JetBrains Mono"))
      .text_size(11.5)
      .child(
        div()
          .id(`${id}-x`)
          .size_full()
          .min_w(0)
          .overflow_hidden()
          .child(
            div()
              .size_full()
              .min_w(0)
              .when(!this.diffWrap, (e) => e.overflow_x_scrollbar())
              .when(this.diffWrap, (e) => e.overflow_hidden())
              .child(
                div()
                  .w_full()
                  .when(!this.diffWrap, (e) => e.min_w(width))
                  .h_full()
                  .child(
                    v_virtual_list(id, rows.length, 22, (i) => String(i), (range) =>
                      rows.slice(range.start, range.end).map((row) => this.splitRow(row, side, t))
                    )
                      .track_scroll(this.diffScroll)
                      .size_full()
                  )
              )
          )
      )
      .child(Scrollbar.vertical(id).viewport_from_layout().absolute().inset_0());
  }

  /** The inline diff, as a single virtualized column with full-width scrolling. */
  renderInlineDiff(t) {
    const rows = this.diffDisplayRows().inline;
    return div()
      .flex_1()
      .min_h(0)
      .relative()
      .font_family(String(settings().font_family ?? "JetBrains Mono"))
      .text_size(11.5)
      .child(
        div()
          .id("diff-scroll-x")
          .size_full()
          .when(!this.diffWrap, (e) => e.overflow_x_scrollbar())
          .when(this.diffWrap, (e) => e.overflow_hidden())
          .child(
            div()
              .w_full()
              .when(!this.diffWrap, (e) => e.min_w(this.diffWidth))
              .h_full()
              .child(
                v_virtual_list(
                  "diff-rows",
                  rows.length,
                  22,
                  (i) => String(i),
                  (range) => rows.slice(range.start, range.end).map((row) => this.diffRow(row, t))
                ).size_full()
              )
          )
      )
      .child(Scrollbar.vertical("diff-rows").viewport_from_layout().absolute().inset_0());
  }

  /** Side-by-side or stacked panes, both scrolled to the same row. */
  renderSplitDiff(t) {
    const stacked = this.diffView === "stacked";
    const container = div().flex_1().min_h(0).w_full().relative();

    if (stacked) {
      return container
        .child(
          div()
            .absolute()
            .left(0)
            .right(0)
            .top(0)
            .h("50%")
            .child(this.renderSplitPane("old", t))
        )
        .child(
          div()
            .absolute()
            .left(0)
            .right(0)
            .top("50%")
            .bottom(0)
            .child(this.renderSplitPane("new", t))
        )
        .child(div().absolute().left(0).right(0).top("50%").h(1).bg(color(t.border)));
    }

    return container
      .child(
        div()
          .absolute()
          .left(0)
          .top(0)
          .bottom(0)
          .w("50%")
          .child(this.renderSplitPane("old", t))
      )
      .child(
        div()
          .absolute()
          .left("50%")
          .right(0)
          .top(0)
          .bottom(0)
          .child(this.renderSplitPane("new", t))
      )
      .child(div().absolute().left("50%").top(0).bottom(0).w(1).bg(color(t.border)));
  }
  /** One icon button of the diff layout switcher. */
  diffViewButton(mode, iconSvg, tooltip, t, cx) {
    const active = this.diffView === mode;
    return h_flex()
      .id(`diff-view-${mode}`)
      .w(20)
      .h(20)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(4)
      .cursor_pointer()
      .when(active, (e) => e.bg(color(t.selected)).text_color(color(t.foreground)))
      .when(!active, (e) => e.text_color(color(t.dim)))
      .hover((s) => s.bg(color(active ? t.selected : t.hover)))
      .tooltip(tooltip)
      .on_click((_e, cx) => this.setDiffView(mode, cx))
      .child(svg(iconSvg).size(12));
  }

  /** The wrap toggle that sits beside the layout switcher. */
  diffWrapButton(t, cx) {
    const active = this.diffWrap;
    return h_flex()
      .id("diff-wrap")
      .flex_none()
      .w(24)
      .h(24)
      .items_center()
      .justify_center()
      .rounded(4)
      .cursor_pointer()
      .when(active, (e) => e.bg(color(t.selected)).text_color(color(t.foreground)))
      .when(!active, (e) => e.text_color(color(t.dim)))
      .hover((s) => s.bg(color(active ? t.selected : t.hover)))
      .tooltip(active ? "Wrap long lines to pane width" : "Scroll lines horizontally")
      .on_click((_e, cx) => this.setDiffWrap(!this.diffWrap, cx))
      .child(svg("mods/git-graph/icons/wrap.svg").size(12));
  }

  /** Records the view size; wrapping needs the current pane width. */
  updateSize(size, cx) {
    const zoom = Number(settings()?.zoom) || 1;
    const w = size && typeof size.width === "number" ? Math.round(size.width / zoom) : 0;
    const h = size && typeof size.height === "number" ? Math.round(size.height / zoom) : 0;
    if (w !== this.width || h !== this.height) {
      this.width = w;
      this.height = h;
      cx.notify();
    }
  }

  /** Records the commit list + details split's height, for the details pane's opening size. */
  updateSplitHeight(size, cx) {
    const zoom = Number(settings()?.zoom) || 1;
    const h = size && typeof size.height === "number" ? Math.round(size.height / zoom) : 0;
    if (h > 0) lastSplitHeight[splitPlace()] = h;
    if (h !== this.splitHeight) {
      this.splitHeight = h;
      cx.notify();
    }
  }

  /** The details pane's height: its share of the split. */
  detailsHeight() {
    return detailsPaneHeight(this.splitHeight, this.detailsShare, SPLIT_HANDLE, SPLIT_PANE_MIN);
  }

  /**
   * Keeps the split the way it was left: the share goes to the shared store, so every
   * space's copy opens it unchanged.
   */
  saveSplitState(cx) {
    // Only write what changed: every setShared re-renders every copy of the mod, and a
    // drag ends on each hover-out of the split.
    if (shared(DETAILS_SHARE_KEY) !== this.detailsShare) setShared(DETAILS_SHARE_KEY, this.detailsShare);
    if (cx) cx.notify();
  }

  /**
   * Re-reads the split every copy of the mod shares. Another space's copy keeps the same
   * pane, so switching back reads what was left there instead of this view's stale fields.
   * A drag in progress owns the values until it ends.
   */
  syncSplitState() {
    if (this.splitDrag) return;
    this.detailsShare = readDetailsShare();
    this.detailsClosed = readDetailsClosed();
  }

  /**
   * Remembers that the details pane is closed (✕ Close, Esc) or open again (a commit or
   * the working-tree row was selected), for every space and across restarts.
   */
  setDetailsClosed(closed) {
    if (this.detailsClosed === closed) return;
    this.detailsClosed = closed;
    setShared(DETAILS_CLOSED_KEY, closed);
  }

  /** A press on the divider: the drag follows the pointer from here. */
  startSplitDrag(e, cx) {
    cx.stop_propagation();
    this.splitDrag = { y: e.position.y, share: this.detailsShare };
    cx.notify();
  }

  /** The pointer moving over the split while the divider is held: up gives the details pane more. */
  dragSplit(e, cx) {
    const drag = this.splitDrag;
    const room = this.splitHeight - SPLIT_HANDLE;
    if (!drag || !(room > 0)) return;
    const zoom = Number(settings()?.zoom) || 1;
    const raw = drag.share - (e.position.y - drag.y) / zoom / room;
    const share = clampDetailsShare(raw);
    if (share !== this.detailsShare) {
      this.detailsShare = share;
      cx.notify();
    }
  }

  /** The divider let go (or the pointer left the split): the share and the state are kept. */
  endSplitDrag(cx) {
    if (!this.splitDrag) return;
    this.splitDrag = null;
    this.saveSplitState(cx);
  }

  /** Tracks the window-relative origin and bounds of the mod view. */
  updateRootOrigin(e) {
    if (e.bounds && typeof e.bounds.width === "number" && typeof e.bounds.height === "number") {
      this.rootBounds = e.bounds;
    }
    if (e.position && e.local_position) {
      this.rootOrigin = {
        x: e.position.x - e.local_position.x,
        y: e.position.y - e.local_position.y,
      };
    }
  }

  /** The full-size diff view a "Diff · <file>" tab renders. */
  renderDiffTab(cx) {
    const t = theme();
    let path = this.diffFile || "";
    if (this.root && path.startsWith(this.root + "/")) {
      path = path.slice(this.root.length + 1);
    }
    const base = path.split("/").pop() || "Diff";
    const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    const kind =
      this.diffKind === "commit"
        ? `commit ${(this.diffHash || "").slice(0, 7)}`
        : this.diffSide === "staged"
          ? "staged · HEAD → index"
          : "changes · index → worktree";
    const hasRows = this.diffRows.length > 0;

    return v_flex()
      .id("diff-tab")
      .size_full()
      .min_h(0)
      .bg(color(t.background))
      .text_color(color(t.foreground))
      .text_size(13)
      .on_size_change((size, cx) => this.updateSize(size, cx))
      .child(
        h_flex()
          .h(38)
          .flex_none()
          .px(12)
          .gap(8)
          .items_center()
          .bg(color(t.chrome))
          .border_b(1)
          .border_color(color(t.border))
          .child(image(fileIconPath(base, isLightColor(t.background))).size(14).flex_none())
          .child(div().font_semibold().text_size(12.5).truncate().child(base))
          .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(color(t.dim)).child(dir))
          .when(this.diffAdd > 0, (e) =>
            e.child(div().flex_none().text_size(10).text_color(color(t.ansi2)).child(`+${this.diffAdd}`))
          )
          .when(this.diffDel > 0, (e) =>
            e.child(div().flex_none().text_size(10).text_color(color(t.ansi1)).child(`−${this.diffDel}`))
          )
          .child(
            div()
              .flex_none()
              .px(6)
              .py(1)
              .rounded(4)
              .bg(color(t.raised))
              .text_size(10)
              .text_color(color(t.muted))
              .child(kind)
          )
          .child(
            h_flex()
              .flex_none()
              .items_center()
              .gap(1)
              .p(2)
              .rounded(6)
              .bg(color(t.raised))
              .child(this.diffViewButton("inline", "mods/git-graph/icons/diff-inline.svg", "Inline view", t, cx))
              .child(this.diffViewButton("split", "mods/git-graph/icons/diff-split.svg", "Side-by-side view", t, cx))
              .child(this.diffViewButton("stacked", "mods/git-graph/icons/diff-stacked.svg", "Stacked view", t, cx))
          )
          .child(this.diffWrapButton(t, cx))
          .child(
            h_flex()
              .id("diff-tab-open-file")
              .flex_none()
              .w(24)
              .h(24)
              .items_center()
              .justify_center()
              .rounded(4)
              .when(this.fileEditorAvailable === true, (btn) =>
                btn
                  .cursor_pointer()
                  .hover((s) => s.bg(color(t.hover)))
                  .text_color(color(t.dim))
                  .tooltip("Open in file editor")
                  .on_click((_e, cx) => this.openFileInEditor(path, cx))
              )
              .when(this.fileEditorAvailable !== true, (btn) =>
                btn
                  .cursor_not_allowed()
                  .text_color(color(t.dim))
                  .opacity(0.5)
                  .tooltip(FILE_EDITOR_INSTALL_HINT)
                  .on_click((_e, _cx) => {
                    notify({
                      title: "file-editor mod required",
                      body: FILE_EDITOR_INSTALL_HINT,
                      level: "warning",
                    });
                  })
              )
              .child(svg("mods/git-graph/icons/open-file.svg").size(12))
          )
          .child(
            h_flex()
              .id("diff-tab-copy")
              .flex_none()
              .w(24)
              .h(24)
              .items_center()
              .justify_center()
              .rounded(4)
              .cursor_pointer()
              .hover((s) => s.bg(color(t.hover)))
              .text_color(color(t.muted))
              .tooltip("Copy diff content")
              .on_click((_e, cx) => {
                cx.write_to_clipboard(this.diffText ?? "");
                notify({ title: "Diff copied", body: base, level: "success", timeout: 1500 });
              })
              .child(svg("mods/git-graph/icons/copy.svg").size(12))
          )
          .child(
            h_flex()
              .id("diff-tab-refresh")
              .flex_none()
              .w(24)
              .h(24)
              .items_center()
              .justify_center()
              .rounded(4)
              .cursor_pointer()
              .hover((s) => s.bg(color(t.hover)))
              .text_color(color(t.accent))
              .tooltip(this.diffLoading ? "Refreshing diff…" : "Refresh diff")
              .on_click((_e, cx) => this.loadDiffTab(cx))
              .child(
                svg("mods/git-graph/icons/refresh.svg")
                  .size(12)
                  .when(this.diffLoading, (el) => el.spin(900))
              )
          )
      )
      .child(
        hasRows
          ? this.diffView === "inline"
            ? this.renderInlineDiff(t)
            : this.renderSplitDiff(t)
          : v_flex()
              .flex_1()
              .min_h(0)
              .p(24)
              .gap(8)
              .items_center()
              .justify_center()
              .child(
                div()
                  .max_w(620)
                  .text_size(12)
                  .text_color(color(t.dim))
                  .child(this.diffLoading ? "Loading diff…" : this.diffError || this.diffText || "No diff to show")
              )
      );
  }

  /**
   * Opens a file's diff in its own Herdr tab, so the editor gets the whole
   * pane instead of the small slice at the bottom of the graph.
   */
  openDiffTab(path, cx, options = {}) {
    const c = this.selectedCommit;
    if (!c || !this.root) return;
    const normPath = this.root && path.startsWith(this.root + "/") ? path.slice(this.root.length + 1) : path;
    const fileObj = (c.isWorkingTree ? this.workingTreeEntries ?? this.workingTreeFiles : this.commitFiles)?.find(
      (f) => f.path === normPath || f.path === path
    );
    const nestedRepo =
      fileObj?.nestedRepo === true ||
      normPath.endsWith("/") ||
      isGitlinkPath(normPath, this.gitlinks ?? []);
    if (nestedRepo || !isDiffable(normPath, fileObj)) {
      this.selectedFile = normPath;
      notify({
        title: "Cannot show diff",
        body: nestedRepo
          ? `${normPath.replace(/\/+$/, "")} is a separate repository and cannot be diffed from this checkout.`
          : `${normPath.split("/").pop() || normPath} is a binary file and cannot be diffed.`,
        level: "warning",
      });
      cx.notify();
      return;
    }
    const kind = c.isWorkingTree ? "worktree" : "commit";
    const hash = kind === "commit" ? c.hash : null;
    const side = kind === "worktree" ? (options.side === "staged" ? "staged" : "unstaged") : null;
    const on = this.on ?? null;

    this.selectedFile = normPath;
    const activeTabs = spaces().find((s) => s.active)?.tabs ?? [];
    const gitGraphTabIds = new Set(
      panes()
        .filter((pane) => pane.mod === "git-graph")
        .map((pane) => pane.tab)
    );
    const sharedTabs = shared(DIFF_TABS_KEY);
    const openTabs = sharedTabs && typeof sharedTabs === "object" ? sharedTabs : {};
    const target = diffTabTarget(this.root, normPath, {
      kind,
      hash,
      side,
      on,
      activeTabs,
      openTabs,
      gitGraphTabIds,
    });
    if (target.existingTabId) {
      run("tab.select", { id: target.existingTabId });
      cx.notify();
      return;
    }
    if (target.entry) {
      setShared(DIFF_TABS_KEY, { ...openTabs, [target.diffKey]: target.entry });
    }

    /** @type {Record<string, any>} */
    const tabProps = { folder: this.root, diffFile: normPath, diffKind: kind };
    if (hash) tabProps.diffHash = hash;
    if (side) tabProps.diffSide = side;
    if (on) tabProps.on = on;
    run("tab.new", { name: target.tabName, mod: "git-graph", props: tabProps });
    cx.notify();
  }

  /**
   * Opens the full graph for this repository in its own tab. The docked panel
   * keeps the compact view; this gives the wide, multi-column one.
   */
  openGraphTab(cx) {
    const loc = this.getLocation();
    const folder = this.root || loc.cwd;
    if (!folder) {
      notify({ title: "No repository", body: "Open a folder inside a Git repository first.", level: "error" });
      return;
    }
    /** @type {Record<string, any>} */
    const tabProps = { folder };
    if (loc.on) tabProps.on = loc.on;
    run("tab.new", { name: "Git Graph", mod: "git-graph", props: tabProps });
    cx.notify();
  }

  getLocation() {
    return resolveLocation(this.manualRoot, this.root, this.manualOn, this.knownCheckoutPaths);
  }

  getKey() {
    const loc = this.getLocation();
    const effectiveRoot = computeEffectiveRoot(this.root, loc.cwd, this.knownCheckoutPaths);
    return JSON.stringify({ root: effectiveRoot, on: loc.on });
  }

  isViewVisible() {
    if (herdrWindow()?.visible === false) return false;
    const p = props();
    if (p?.panel) {
      const root = layout();
      return isLayoutNodeVisible(root, (n) => n?.id === "changes" || n?.content?.mod === "git-graph");
    }
    const space = spaces().find((s) => s.active);
    if (!space) return false;
    const activeTab = (space.tabs ?? []).find((t) => t.active);
    if (!activeTab) return false;
    const allPanes = panes();
    if (p?.pane) {
      const myPane = allPanes.find((pane) => pane.pane === p.pane);
      if (myPane) return myPane.tab === activeTab.id;
    }
    return allPanes.some((pane) => pane.tab === activeTab.id && pane.mod === "git-graph");
  }

  /**
   * Watches the repository root folder for filesystem changes and triggers refresh.
   * Uses a per-loop token to prevent orphaned loops from piling up across repo switches.
   *
   * @param {string} root
   * @param {import("./gpui-kit.js").Context} cx
   */
  watch(root, cx) {
    if (this.on || this.watched === root) return;
    this.watched = root;
    const token = (this.watchToken = {});
    cx.spawn(async (cx) => {
      try {
        while (this.watchToken === token && this.watched === root) {
          const changed = await watchFolder(root);
          if (
            this.watchToken === token &&
            this.watched === root &&
            hasWorktreeWatchChange(root, changed)
          ) {
            this.refresh(cx);
          }
        }
      } catch {
        if (this.watchToken === token) {
          this.watched = null;
          this.watchToken = null;
        }
      }
    });
  }

  shouldShowWorkingTree() {
    if (!this.workingTreeFiles.length) return false;
    if (!this.searchQuery) return true;
    const q = this.searchQuery;
    return (
      "working tree".includes(q) ||
      "uncommitted changes".includes(q) ||
      "dirty".includes(q) ||
      this.workingTreeFiles.some((f) => f.path.toLowerCase().includes(q))
    );
  }

  /** Turns saved stashes into pseudo-commit rows for the table. */
  buildStashNodes() {
    const q = this.searchQuery;
    return this.stashes
      .map((st) => ({
        hash: st.hash,
        shortHash: st.hash.slice(0, 7),
        isStash: true,
        stashRef: st.ref,
        stashHash: st.hash,
        baseHash: st.baseHash,
        parents: [],
        subject: st.subject,
        author: st.author,
        email: st.email,
        timestamp: st.timestamp,
        refs: [{ kind: "stash", text: st.ref }],
        // Standalone row: no lane edges into the DAG.
        lane: 0,
        colorIdx: 0,
        edgesUp: [],
        edgesDown: [],
        parentConnections: [],
        maxLaneAtRow: 0,
      }))
      .filter(
        (node) =>
          !q ||
          "stash".includes(q) ||
          "stashes".includes(q) ||
          node.stashRef.toLowerCase().includes(q) ||
          node.subject.toLowerCase().includes(q)
      );
  }

  applyFilter() {
    // Runs on every path that replaces commits (refresh and the branch-filter
    // fast path), so the worktree badge flags follow the rebuilt display refs.
    markWorktreeRefs(this.commits, this.checkouts);
    let matched = this.commits;
    if (this.searchQuery) {
      const q = this.searchQuery;
      matched = this.commits.filter(
        (c) =>
          c.subject.toLowerCase().includes(q) ||
          c.author.toLowerCase().includes(q) ||
          (c.email && c.email.toLowerCase().includes(q)) ||
          c.hash.toLowerCase().includes(q) ||
          c.refs.some((r) => r.text.toLowerCase().includes(q))
      );
    }
    this.filteredCommits = matched;
    this.stashNodes = this.buildStashNodes();

    // Q4: If working tree is active, prepend virtual WT node with HEAD commit as parent
    const laneItems = [];
    if (this.shouldShowWorkingTree()) {
      const headCommit = this.commits.find((c) => c.isHead);
      const headHash = headCommit ? headCommit.hash : (this.commits[0]?.hash ?? null);
      this.workingTreeNode = {
        hash: "__WORKING_TREE__",
        isWorkingTree: true,
        parents: headHash ? [headHash] : [],
        subject: `Working Tree · ${this.workingTreeFiles.length} uncommitted file${this.workingTreeFiles.length === 1 ? "" : "s"}`,
        author: "Local Workspace",
        email: "local",
        timestamp: Math.floor(Date.now() / 1000),
        shortHash: "Unsaved",
        refs: [],
      };
      laneItems.push(this.workingTreeNode);
    } else {
      this.workingTreeNode = null;
    }
    this.maxLane = computeLanes([...laneItems, ...matched], {
      terminateMissingParents: Boolean(this.searchQuery),
    });
  }

  getVisibleItems() {
    /** @type {Array<any>} */
    const items = [];
    for (const stash of this.stashNodes) {
      items.push(stash);
    }
    if (this.shouldShowWorkingTree() && this.workingTreeNode) {
      items.push(this.workingTreeNode);
    }
    for (const c of this.filteredCommits) {
      items.push(c);
    }
    return items;
  }

  maintainSelection(cx) {
    if (this.selectedCommit) {
      if (this.selectedCommit.isWorkingTree) {
        if (this.workingTreeFiles.length > 0) {
          this.selectedCommit.subject = `Working Tree · ${this.workingTreeFiles.length} uncommitted file${this.workingTreeFiles.length === 1 ? "" : "s"}`;
          this.commitFiles = this.workingTreeFiles;
          if (this.selectedFile) {
            const stillExists = this.workingTreeFiles.some((f) => f.path === this.selectedFile);
            if (!stillExists) {
              this.selectedFile = null;
            }
          }
        } else {
          this.clearSelection(cx);
        }
      } else {
        const stillThere =
          this.commits.find((c) => c.hash === this.selectedCommit.hash) ||
          this.stashNodes.find((c) => c.hash === this.selectedCommit.hash);
        if (stillThere) {
          this.selectedCommit = stillThere;
        } else if (this.workingTreeFiles.length > 0) {
          this.selectWorkingTree(cx);
        } else if (this.commits.length > 0) {
          this.selectCommit(this.commits[0], cx);
        } else {
          this.clearSelection(cx);
        }
      }
    } else if (!this.detailsClosed) {
      // A closed pane stays closed: a refresh must not select the working-tree row (or
      // the newest commit) and reopen what the person closed.
      if (this.workingTreeFiles.length > 0) {
        this.selectWorkingTree(cx);
      } else if (this.commits.length > 0) {
        this.selectCommit(this.commits[0], cx);
      }
    }
  }

  /** Starts a bounded read. A late result from an abandoned load cannot update the view. */
  runGraphLoad(cx, context, read) {
    const load = { context, deadline: Date.now() + GRAPH_LOAD_TIMEOUT_MS };
    const isCurrent = () => this.graphLoad === load && this.getKey() === context;
    const reportError = (err) => {
      if (isCurrent()) this.error = err instanceof Error ? err.message : String(err);
    };
    this.graphLoad = load;
    this.loading = true;
    try {
      cx.spawn(async (cx) => {
        try {
          cx.notify();
          await read(cx, isCurrent);
        } catch (err) {
          reportError(err);
        } finally {
          this.finishGraphLoad(load, cx);
        }
      });
    } catch (err) {
      reportError(err);
      this.finishGraphLoad(load, cx);
    }
  }

  /** Only the current load can release the spinner and run a queued refresh. */
  finishGraphLoad(load, cx) {
    if (this.graphLoad !== load) return;
    this.graphLoad = null;
    this.loading = false;
    if (this.pendingRefresh) {
      this.pendingRefresh = false;
      const remoteTags = this.pendingRemoteTags;
      this.pendingRemoteTags = false;
      this.refresh(cx, { remoteTags });
    } else {
      cx.notify();
    }
  }

  /** Reloads just the commit list when changing the branch filter or page. */
  loadBranchCommits(cx) {
    const context = this.getKey();
    if (context !== this.context) {
      this.refresh(cx);
      return;
    }
    if (this.loading) {
      this.pendingRefresh = true;
      return;
    }
    const root = this.root;
    const on = this.on;
    if (!root) return;

    this.runGraphLoad(cx, context, async (cx, isCurrent) => {
      const logRes = await exec("git", [...READ, ...logArgs(this.branchFilter, this.commitLimit)], { cwd: root, on });
      if (!isCurrent()) return;

      this.commits = logRes.code === 0 ? parseCommitLog(logRes.stdout) : [];
      this.error = logRes.code === 0 ? null : logRes.stderr?.trim() || `git log failed with code ${logRes.code}`;
      this.applyFilter();
      this.consumeScrollToTop();
      this.maintainSelection(cx);
    });
  }

  /** Refreshes the repository in view, even if an earlier space still has a read pending. */
  refresh(cx, options = {}) {
    const { cwd, on } = this.getLocation();
    const context = this.getKey();
    if (context !== this.context || (this.graphLoad && this.graphLoad.context !== context)) {
      this.graphLoad = null;
      this.loading = false;
      this.pendingRefresh = false;
      this.pendingRemoteTags = false;
      this.context = context;
    }
    if (this.loading) {
      if (options.manual || options.remoteTags) {
        this.pendingRefresh = true;
        if (options.remoteTags) this.pendingRemoteTags = true;
      }
      return;
    }
    if (!cwd) {
      cx.notify();
      return;
    }

    this.runGraphLoad(
      cx,
      context,
      async (cx, isCurrent) => {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
        if (!isCurrent()) return;
        if (top.code !== 0) {
          this.root = null;
          this.noRepository = true;
          this.context = this.getKey();
          this.commits = [];
          this.filteredCommits = [];
          this.workingTreeEntries = [];
          this.workingTreeFiles = [];
          this.worktreePrefixes = [];
          this.gitlinks = new Set();
          this.headHash = null;
          this.selectedCommit = null;
          this.commitDetails = null;
          this.commitFiles = [];
          this.selectedFile = null;
          this.error = "Not a git repository";
          this.upstream = null;
          this.remotes = [];
          this.ahead = 0;
          this.behind = 0;
          this.detached = false;
          this.stashes = [];
          this.stashNodes = [];
          this.stagedCount = 0;
          this.remoteTagMap = new Map();
          this.remoteTagsSignature = null;
          this.remoteTagsLoading = null;
          this.remoteTagsToken = null;
          return;
        }
        const root = top.stdout.trim();
        this.noRepository = false;
        if (this.root && root !== this.root) {
          // Switched to a DIFFERENT repository!
          this.commits = [];
          this.filteredCommits = [];
          this.workingTreeEntries = [];
          this.workingTreeFiles = [];
          this.worktreePrefixes = [];
          this.gitlinks = new Set();
          this.headHash = null;
          this.selectedCommit = null;
          this.commitDetails = null;
          this.commitFiles = [];
          this.selectedFile = null;
          this.watched = null;
          this.watchToken = null;
          this.contextMenu = null;
          this.modalDialog = null;
          this.upstream = null;
          this.remotes = [];
          this.ahead = 0;
          this.behind = 0;
          this.detached = false;
          this.stashes = [];
          this.stashNodes = [];
          this.stagedCount = 0;
          this.remoteTagMap = new Map();
          this.remoteTagsSignature = null;
          this.remoteTagsLoading = null;
          this.remoteTagsToken = null;
          this.commitDetailsCache.clear();
          this.checkouts = [];
          this.resetCommitBox();
          cx.notify();
        }
        const git = (args) => exec("git", [...READ, ...args], { cwd: root, on });

        // Phase 1: Fire all independent repo inspections and git log concurrently
        const [
          op,
          branchRes,
          headRes,
          branchesRes,
          remotesRes,
          stashRes,
          statusRes,
          logRes,
          checkoutsRes,
          gitlinksRes,
        ] = await Promise.all([
          detectInProgress(root, on),
          git(["branch", "--show-current"]),
          git(["rev-parse", "--verify", "HEAD"]),
          git(["branch", "--list", "--all", "--format=%(refname:short)"]),
          git(["remote"]),
          git(["stash", "list", "--format=%gd%x1f%H%x1f%P%x1f%gs%x1f%at%x1f%an%x1f%ae"]),
          git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]),
          git(logArgs(this.branchFilter, this.commitLimit)),
          git(["worktree", "list", "--porcelain"]),
          git(["ls-files", "--stage", "-z"]),
        ]);
        if (!isCurrent()) return;

        const branchName = branchRes.code === 0 ? branchRes.stdout.trim() : "";
        let currentBranch = branchName;
        const hasHead = headRes.code === 0;
        const detached = hasHead && !branchName;

        // Phase 2: Upstream, diff, and short HEAD (if detached) concurrently
        let upstream = null;
        let ahead = 0;
        let behind = 0;
        let diffResults = [];
        // Per-side counts for the Staged Changes / Changes groups.
        let stagedRes = null;
        let unstagedRes = null;

        if (hasHead) {
          const secondary = [
            git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]),
            git(["diff", "HEAD", "--numstat", "-z", "--no-renames"]),
            git(["diff", "--cached", "--numstat", "-z", "--no-renames"]),
            git(["diff", "--numstat", "-z", "--no-renames"]),
          ];
          if (!currentBranch) {
            secondary.push(git(["rev-parse", "--short", "HEAD"]));
          }
          const [upstreamRes, headDiffRes, cachedRes, worktreeRes, shortHeadRes] = await Promise.all(secondary);
          if (!isCurrent()) return;

          if (!currentBranch) {
            currentBranch = shortHeadRes?.code === 0 ? shortHeadRes.stdout.trim() : "HEAD";
          }
          diffResults = [headDiffRes];
          stagedRes = cachedRes;
          unstagedRes = worktreeRes;

          if (upstreamRes.code === 0 && upstreamRes.stdout.trim()) {
            upstream = upstreamRes.stdout.trim();
            const countsRes = await git(["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]);
            if (!isCurrent()) return;
            if (countsRes.code === 0 && countsRes.stdout.trim()) {
              const [a, b] = countsRes.stdout.trim().split(/\s+/);
              ahead = Number(a) || 0;
              behind = Number(b) || 0;
            }
          }
        } else {
          currentBranch = "main (unborn)";
          diffResults = await Promise.all([
            git(["diff", "--cached", "--numstat", "-z", "--no-renames"]),
            git(["diff", "--numstat", "-z", "--no-renames"]),
          ]);
          if (!isCurrent()) return;
          [stagedRes, unstagedRes] = diffResults;
        }

        // Available local and remote branches
        const availableBranches = [];
        if (branchesRes.code === 0 && branchesRes.stdout) {
          for (const b of branchesRes.stdout.split("\n")) {
            const trimmed = b.trim();
            if (trimmed && !trimmed.endsWith("/HEAD") && trimmed !== "HEAD") {
              availableBranches.push(trimmed);
            }
          }
        }

        // Configured remotes
        const remotes =
          remotesRes.code === 0
            ? remotesRes.stdout
                .split("\n")
                .map((r) => r.trim())
                .filter(Boolean)
            : [];

        // Stash entries
        const stashes = [];
        if (stashRes.code === 0 && stashRes.stdout) {
          for (const line of stashRes.stdout.split("\n")) {
            if (!line) continue;
            const [ref, hash, parentStr, subject, at, author, email] = line.split("\x1f");
            const stashRef = (ref || "").trim();
            if (!stashRef || !hash) continue;
            stashes.push({
              ref: stashRef,
              hash: hash.trim(),
              baseHash: (parentStr || "").trim().split(" ").filter(Boolean)[0] || null,
              subject: (subject || "").trim() || stashRef,
              timestamp: Number(at) || 0,
              author: (author || "").trim() || "Stash",
              email: (email || "").trim(),
            });
          }
        }

        // Working tree status & numstat. Linked worktrees created inside this
        // checkout are separate repositories: Git lists their root as one
        // untracked embedded repo, and staging it would record a gitlink.
        // Keep them out of the working tree so the AI worker cannot commit them.
        const checkouts = checkoutsRes.code === 0 ? parseWorktreeList(checkoutsRes.stdout) : [];
        const worktreePrefixes = linkedWorktreePrefixes(root, checkouts);
        const gitlinks = parseGitlinks(gitlinksRes.code === 0 ? gitlinksRes.stdout : "");
        const workingTreeEntries = [];
        let stagedCount = 0;
        if (statusRes.code === 0 && statusRes.stdout) {
          const stats = {};
          for (const res of diffResults) {
            if (res.code === 0 && res.stdout) {
              const entries = res.stdout.split("\0");
              for (const entry of entries) {
                if (!entry) continue;
                const parts = entry.split("\t");
                if (parts.length < 3) continue;
                const [add, del, ...pParts] = parts;
                const filePath = pParts.join("\t");
                const old = stats[filePath] ?? { add: 0, del: 0, binary: false };
                stats[filePath] = {
                  add: old.add + (Number(add) || 0),
                  del: old.del + (Number(del) || 0),
                  binary: add === "-",
                };
              }
            }
          }

          const stagedStats = parseNumstat(stagedRes?.code === 0 ? stagedRes.stdout : "");
          const unstagedStats = parseNumstat(unstagedRes?.code === 0 ? unstagedRes.stdout : "");
          // The complete status keeps Stage All and Discard All correct past
          // the 1000-row visual slice.
          for (const entry of parseStatusEntries(statusRes.stdout)) {
            const { xy, path: filePath } = entry;
            if (isLinkedWorktreePath(filePath, worktreePrefixes)) continue;
            const fresh = entry.state.fresh;
            const conflict = entry.state.conflict;
            if (!conflict && xy[0] !== " " && xy[0] !== "?") stagedCount++;
            const s = conflict ? "U" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M";
            const stat = stats[filePath] ?? { add: 0, del: 0, binary: false };
            const staged = stagedStats.get(filePath);
            const unstaged = unstagedStats.get(filePath);
            workingTreeEntries.push({
              path: filePath,
              status: s,
              xy,
              fresh,
              nestedRepo: isGitlinkPath(filePath, gitlinks) || filePath.endsWith("/"),
              ...stat,
              state: entry.state,
              stagedAdd: staged?.add ?? 0,
              stagedDel: staged?.del ?? 0,
              unstagedAdd: unstaged?.add ?? 0,
              unstagedDel: unstaged?.del ?? 0,
            });
          }
        }

        // Only the visible slice is capped at 1000 rows; every other consumer
        // (Stage All, Discard All, counts) uses the complete list above.
        const wtFiles = workingTreeEntries.slice(0, 1000);
        if (statusRes.code === 0 && statusRes.stdout) {
          // Untracked files line count: count lines only for diffable text files.
          const freshPaths = wtFiles.filter((f) => f.fresh && isDiffable(f.path)).map((f) => f.path);
          if (freshPaths.length) {
            const wcRes = await exec("wc", ["-l", "--", ...freshPaths], { cwd: root, on });
            if (!isCurrent()) return;
            if (wcRes.code === 0 && wcRes.stdout) {
              const counts = {};
              for (const line of wcRes.stdout.split("\n")) {
                const m = /^\s*(\d+)\s+(.*)$/.exec(line);
                if (m) counts[m[2]] = Number(m[1]) || 0;
              }
              for (const f of wtFiles) {
                if (f.fresh && counts[f.path] !== undefined) {
                  f.add = counts[f.path];
                  f.binary = false;
                }
              }
            }
          }
          for (const f of wtFiles) {
            if (f.fresh && !isDiffable(f.path)) {
              f.binary = true;
              f.add = 0;
              f.del = 0;
            }
          }
        }

        // In-progress operation state
        if (op) {
          const conflictCount = workingTreeEntries.filter((f) => f.status === "U").length;
          this.inProgressOp = { type: op, conflicts: conflictCount };
        } else {
          this.inProgressOp = null;
        }

        // Commit Log Parsing
        let commits = [];
        let logError = null;
        if (hasHead) {
          if (logRes.code === 0) {
            commits = parseCommitLog(logRes.stdout);
          } else {
            logError = logRes.stderr?.trim() || `git log failed with code ${logRes.code}`;
          }
        }

        this.root = root;
        this.checkouts = checkouts;
        this.knownCheckoutPaths = checkouts.map((c) => c.path);
        this.context = this.getKey();
        this.on = on;
        this.hasHead = hasHead;
        this.currentBranch = currentBranch;
        this.availableBranches = availableBranches;
        this.upstream = upstream;
        this.remotes = remotes;
        this.ahead = ahead;
        this.behind = behind;
        this.detached = detached;
        this.workingTreeEntries = workingTreeEntries;
        this.workingTreeFiles = wtFiles;
        this.worktreePrefixes = worktreePrefixes;
        this.gitlinks = gitlinks;
        this.stagedCount = stagedCount;
        this.stashes = stashes;
        this.commits = commits;
        this.error = logError;
        // A new HEAD, checkout or machine invalidates a loaded Amend message.
        // The typed draft comes back instead of leaking into another commit.
        this.syncCommitContext(root, on, hasHead ? headRes.stdout.trim() : null);
        this.applyFilter();
        this.consumeScrollToTop();
        this.maintainSelection(cx);
        this.loadRemoteTagMap(cx, { force: Boolean(options.remoteTags) });

        const p = props();
        const preview = p?.preview;
        if (preview === "branch-menu" || preview === "dropdown" || p?.openBranchDropdown) {
          this.branchDropdownOpen = true;
        } else if ((preview === "context-menu" || p?.openContextMenu) && this.commits.length > 0) {
          this.contextMenu = { type: "commit", commit: this.commits[0], x: 180, y: 100 };
        } else if ((preview === "branch-context-menu" || p?.openBranchContextMenu) && this.commits.length > 0) {
          const branchName =
            this.availableBranches.find((b) => b !== this.currentBranch) ||
            this.currentBranch ||
            this.availableBranches[0] ||
            "my-test-branch";
          this.contextMenu = {
            type: "branch",
            ref: { kind: this.branchRefKind(branchName), text: branchName },
            x: 180,
            y: 70,
          };
        } else if (preview === "remote-branch-context-menu" && this.commits.length > 0) {
          const remoteBranch =
            this.availableBranches.find((b) => this.branchRefKind(b) === "remote") ||
            "origin/feat/sample";
          this.contextMenu = {
            type: "branch",
            ref: { kind: "remote", text: remoteBranch },
            x: 180,
            y: 70,
          };
        } else if (preview === "modal-delete-remote-branch" && this.commits.length > 0) {
          const remoteBranch =
            this.availableBranches.find((b) => this.branchRefKind(b) === "remote") ||
            "origin/feat/sample";
          this.openModal("confirm-delete-remote-branch", { ref: { kind: "remote", text: remoteBranch } }, cx);
        } else if (preview === "modal-rename-branch" && this.commits.length > 0) {
          const branchName =
            this.availableBranches.find(
              (b) => this.branchRefKind(b) === "local" && b !== this.currentBranch
            ) ||
            this.currentBranch ||
            "my-test-branch";
          this.openModal("rename-branch", { ref: { kind: "local", text: branchName } }, cx);
        } else if (preview === "modal-rename-remote-branch" && this.commits.length > 0) {
          const remoteBranch =
            this.availableBranches.find((b) => this.branchRefKind(b) === "remote") ||
            "origin/feat/sample";
          this.openModal("rename-branch", { ref: { kind: "remote", text: remoteBranch } }, cx);
        } else if (preview === "modal-merge-branch" && this.commits.length > 0) {
          const branchName =
            this.availableBranches.find((b) => b !== this.currentBranch) ||
            this.currentBranch ||
            "my-test-branch";
          this.openModal("confirm-merge-branch", { ref: { kind: this.branchRefKind(branchName), text: branchName } }, cx);
        } else if (preview === "modal-branch" && this.commits.length > 0) {
          this.openModal("branch", this.commits[0], cx);
        } else if (preview === "modal-tag" && this.commits.length > 0) {
          this.openModal("tag", this.commits[0], cx);
        } else if (preview === "modal-reset" && this.commits.length > 0) {
          this.openModal("reset", this.commits[0], cx);
        } else if (preview === "modal-clean-model") {
          this.openCleanAgentModelPicker(
            cx,
            null,
            typeof p?.previewProvider === "string" ? p.previewProvider : null
          );
        } else if ((preview === "confirm-merge" || preview === "modal-confirm") && this.commits.length > 0) {
          this.openModal("confirm-merge", this.commits[0], cx);
        } else if (preview === "file-diff" && this.workingTreeFiles.length > 0) {
          this.selectWorkingTree(cx);
          this.selectedFile = this.workingTreeFiles[0].path;
        } else if (p?.openModal && this.commits.length > 0) {
          this.openModal(p.openModal, this.commits[0], cx);
        }

        this.watch(root, cx);
      }
    );
  }

  /** Human label for a remote action. */
  remoteLabel(kind) {
    return kind === "fetch" ? "Fetch" : kind === "pull" ? "Pull" : "Push";
  }

  /** Remote used when pushing a branch that has no upstream yet. */
  pushRemote() {
    return this.remotes.includes("origin") ? "origin" : this.remotes[0] || null;
  }

  /** Repository name suggested for a new GitHub repo: the folder name, sanitized. */
  suggestRepoName() {
    const root = (this.root || "").replace(/[\\/]+$/, "");
    const base = root.split(/[\\/]/).pop() || "repository";
    const cleaned = base
      .replace(/\s+/g, "-")
      .replace(/[^A-Za-z0-9._-]/g, "-")
      .replace(/-{2,}/g, "-")
      .replace(/^[-.]+|[-.]+$/g, "");
    return cleaned || "repository";
  }

  /**
   * Push requested with no remotes: publish the repository to GitHub instead.
   * `gh` must exist and be authenticated; the create form opens only then.
   */
  startPublishFlow(cx) {
    if (!this.root || this.busy || this.remoteAction) return;
    const root = this.root;
    const on = this.on;
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      // The toolbar can render before the first refresh finishes; confirm with
      // git before offering to create a repository that may already exist.
      let remotes = [];
      try {
        const remotesRes = await exec("git", [...READ, "remote"], { cwd: root, on });
        if (remotesRes.code === 0) {
          remotes = remotesRes.stdout
            .split("\n")
            .map((r) => r.trim())
            .filter(Boolean);
        }
      } catch {
        // Git failed unexpectedly; fall through to the GitHub CLI check.
      }

      let auth = null;
      let available = false;
      if (!remotes.length) {
        try {
          auth = await exec("gh", ["auth", "status"], { cwd: root, on });
          available = true;
        } catch {
          // `gh` is not installed (or cannot start on this machine).
        }
      }

      this.busy = false;
      if (remotes.length) {
        this.remotes = remotes;
        this.runRemoteAction("push", cx);
        return;
      }
      if (!available) {
        notify({
          title: "GitHub CLI not found",
          body: "Install gh (https://cli.github.com) to publish this repository, or add a remote manually.",
          level: "error",
        });
        cx.notify();
        return;
      }
      if (auth.code !== 0) {
        notify({
          title: "Not signed in to GitHub",
          body: 'Run "gh auth login" in a terminal, then push again.',
          level: "error",
        });
        cx.notify();
        return;
      }
      const account = /account\s+(\S+)/i.exec(`${auth.stdout}\n${auth.stderr}`)?.[1] || null;
      this.openModal("publish", { account }, cx);
    });
  }

  /** Runs `git fetch`, `git pull` or `git push` for the current repository. */
  runRemoteAction(kind, cx, options = {}) {
    if (!this.root || this.busy || this.remoteAction) return;
    const force = kind === "push" && Boolean(options.force);
    // A confirmation modal is tied to the checkout and branch it described.
    // Never force a different branch that became current while it was open.
    if (force && options.expectBranch && options.expectBranch !== this.currentBranch) {
      notify({
        title: "Push cancelled",
        body: `The checked-out branch changed to '${this.currentBranch || "HEAD"}'. Push again to confirm.`,
        level: "error",
      });
      return;
    }
    if (kind === "pull" && !this.upstream) {
      notify({
        title: "Nothing to pull",
        body: "The current branch has no upstream. Push it first to set one.",
        level: "error",
      });
      return;
    }
    if (kind === "push" && !this.hasHead) {
      notify({ title: "Nothing to push", body: "This repository has no commits yet.", level: "error" });
      return;
    }
    if (kind === "push" && this.detached) {
      notify({ title: "Cannot push", body: "HEAD is detached. Check out a branch first.", level: "error" });
      return;
    }
    if (kind === "fetch" && !this.remotes.length) {
      notify({ title: "No remote", body: "Add a git remote before fetching.", level: "error" });
      return;
    }
    if (kind === "push" && !this.remotes.length) {
      if (force) {
        notify({ title: "Cannot force push", body: "This repository has no remote configured.", level: "error" });
        return;
      }
      this.startPublishFlow(cx);
      return;
    }

    const label = this.remoteLabel(kind);
    const root = this.root;
    const on = this.on;
    const branch = this.currentBranch;
    const upstream = this.upstream;
    const remotes = this.remotes.slice();
    const pushRemote = this.pushRemote();

    this.remoteAction = kind;
    cx.notify();

    cx.spawn(async (cx) => {
      let ok = false;
      let body = "";
      let detail = "";
      let rejected = false;
      let target = upstream;
      try {
        let args;
        // Refresh the target ref before a forced retry. When the remote
        // advanced since the last fetch, a stale remote-tracking ref makes
        // --force-with-lease refuse the very push that was just confirmed.
        // The lease still aborts if the remote moves again after this fetch.
        if (force) {
          const { remote: forceRemote, branch: forceBranch } = splitRemoteBranch(
            upstream || `${pushRemote}/${branch}`,
            remotes
          );
          const fetched = await exec(
            "git",
            [...NETWORK, ...fetchRemoteBranchArgs(forceRemote, forceBranch)],
            { cwd: root, on }
          );
          if (fetched.code !== 0) {
            detail = (fetched.stderr || fetched.stdout).trim() || `git fetch exited with code ${fetched.code}`;
            body = detail.length > 600 ? `${detail.slice(0, 600)}…` : detail;
            return;
          }
        }
        if (kind === "fetch") {
          args = [...NETWORK, "fetch", "--all", "--prune"];
          target = remotes.length === 1 ? remotes[0] : `${remotes.length} remotes`;
        } else if (kind === "pull") {
          args = [...NETWORK, "pull", "--no-edit"];
        } else {
          args = [
            ...NETWORK,
            ...pushArgs({ hasUpstream: Boolean(upstream), remote: pushRemote, branch, force }),
          ];
          target = upstream || `${pushRemote}/${branch}`;
        }

        const r = await exec("git", args, { cwd: root, on });
        ok = r.code === 0;
        if (ok) {
          body =
            kind === "fetch"
              ? `Updated remote refs from ${target}.`
              : kind === "pull"
                ? `Updated ${branch} from ${target}.`
                : upstream
                  ? `Pushed ${branch} to ${target}.`
                  : `Pushed ${branch} and set upstream to ${target}.`;
        } else {
          detail = (r.stderr || r.stdout).trim() || `git exited with code ${r.code}`;
          body = detail.length > 600 ? `${detail.slice(0, 600)}…` : detail;
          // Only a normal push opens the force dialog. A failed
          // --force-with-lease retry is reported directly, because the remote
          // moved since the last fetch and forcing again would be wrong.
          rejected = kind === "push" && !force && isPushRejection(detail);
        }
      } catch (err) {
        detail = err instanceof Error ? err.message : String(err);
        body = detail;
      } finally {
        this.remoteAction = null;
        if (rejected) {
          this.openModal("force-push", { branch, upstream, remote: pushRemote, detail: body }, cx);
        } else {
          notify({
            title: `${label} ${ok ? "complete" : "failed"}`,
            body,
            level: ok ? "success" : "error",
            ...(ok ? { timeout: 2000 } : {}),
          });
        }
        this.refresh(cx);
        if (ok && (kind === "fetch" || kind === "pull")) {
          this.loadRemoteTagMap(cx, { force: true });
        }
        cx.notify();
      }
    });
  }

  openFolder(cx) {
    cx.spawn(async (cx) => {
      const picked = await pickFolder({ prompt: "Select a Git repository" });
      if (picked) {
        this.manualRoot = picked;
        this.manualOn = null;
        this.context = this.getKey();
        this.root = picked;
        this.refresh(cx);
      }
    });
  }

  /**
   * Initialises a repository in the folder the graph resolved to. The folder
   * is the current context, so the user does not have to pick it again.
   */
  initRepository(cx) {
    const { cwd, on } = this.getLocation();
    if (!cwd || this.busy) return;
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("git", [...NON_INTERACTIVE, "init"], { cwd, on });
        if (r.code !== 0) {
          notify({
            title: "git init failed",
            body: (r.stderr || r.stdout).trim() || "Unknown error",
            level: "error",
          });
          return;
        }
        this.root = cwd;
        this.noRepository = false;
        this.error = null;
        notify({
          title: "Repository initialized",
          body: `Created a Git repository in ${cwd}`,
          level: "success",
        });
        this.refresh(cx, { manual: true });
      } catch (err) {
        notify({
          title: "git init failed",
          body: err instanceof Error ? err.message : String(err),
          level: "error",
        });
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  /** Opens the URL dialog that clones into the graph's current folder. */
  openCloneModal(cx) {
    this.openModal("clone", null, cx);
  }

  setBranchFilter(branch, cx) {
    if (this.branchFilter === branch) {
      this.branchDropdownOpen = false;
      if (cx) cx.notify();
      return;
    }
    this.branchFilter = branch;
    this.branchDropdownOpen = false;
    // The newly selected branch's tip is the first row of its log; if the
    // list stays scrolled where it was, that tip (and the branch itself)
    // is above the viewport and the selection looks like it did nothing.
    this.scrollToTopOnLoad = true;
    try {
      this.commitListScroll?.scroll_to_item(0);
    } catch {
      // No layout yet; the flag re-issues the jump once commits land.
    }
    if (this.root && !this.loading) {
      this.loadBranchCommits(cx);
    } else {
      this.refresh(cx);
    }
  }

  /** Jumps the commit list to the top once, after a branch-filter load lands. */
  consumeScrollToTop() {
    if (!this.scrollToTopOnLoad) return;
    this.scrollToTopOnLoad = false;
    try {
      this.commitListScroll?.scroll_to_item(0);
    } catch {
      // Handle released or not laid out yet; the next filter change retries.
    }
  }

  setSearch(query, cx) {
    this.searchQuery = (query || "").toLowerCase().trim();
    this.searchInput?.set_value(query || "");
    this.searchOpen = Boolean(query);
    this.applyFilter();
    if (cx) cx.notify();
  }

  clearSearch(cx) {
    this.searchQuery = "";
    this.searchInput?.set_value("");
    this.searchOpen = false;
    this.applyFilter();
    if (cx) cx.notify();
  }

  clearSelection(cx) {
    this.selectedCommit = null;
    this.commitDetails = null;
    this.commitFiles = [];
    this.selectedFile = null;
    this.collapsedFolders.clear();
    this.treeCacheVersion++;
    // Closing the pane is a state of its own, so it survives refreshes and space
    // switches; picking a commit again opens it.
    this.setDetailsClosed(true);
    if (cx) cx.notify();
  }

  selectWorkingTree(cx) {
    this.selectedCommit = {
      hash: "__WORKING_TREE__",
      isWorkingTree: true,
      subject: `Working Tree · ${this.workingTreeFiles.length} uncommitted file${this.workingTreeFiles.length === 1 ? "" : "s"}`,
      author: "Local Workspace",
      email: "local",
      timestamp: Math.floor(Date.now() / 1000),
      shortHash: "Unsaved",
      refs: [],
    };
    this.commitDetails = {
      fullMessage: "Uncommitted changes in local working tree",
    };
    this.commitFiles = this.workingTreeFiles;
    this.selectedFile = null;
    this.collapsedFolders.clear();
    this.treeCacheVersion++;
    this.setDetailsClosed(false);
    cx.notify();
  }

  selectCommit(commit, cx) {
    if (this.selectedCommit?.hash === commit.hash && !this.selectedCommit.isWorkingTree) {
      return;
    }
    this.selectedCommit = commit;
    this.setDetailsClosed(false);
    this.selectedFile = null;
    this.collapsedFolders.clear();
    this.treeCacheVersion++;

    const hash = commit.hash;
    const cached = this.commitDetailsCache.get(hash);
    if (cached) {
      this.commitDetails = { fullMessage: cached.fullMessage };
      this.commitFiles = cached.files;
      if (cx) cx.notify();
      return;
    }

    this.commitDetails = null;
    this.commitFiles = [];
    if (cx) cx.notify();

    const root = this.root,
      on = this.on;
    cx.spawn(async (cx) => {
      try {
        const [showRes, numRes, nameStatusRes] = await Promise.all([
          exec("git", [...READ, "show", "-s", "--format=%B", hash], { cwd: root, on }),
          exec("git", [...READ, "show", "-m", "--first-parent", "--root", "--numstat", "-z", "--no-renames", "--format=", hash], {
            cwd: root,
            on,
          }),
          exec("git", [...READ, "show", "-m", "--first-parent", "--root", "--name-status", "-z", "--no-renames", "--format=", hash], {
            cwd: root,
            on,
          }),
        ]);

        const fullMessage = showRes.code === 0 ? showRes.stdout.trim() : commit.subject;

        const statusMap = {};
        if (nameStatusRes.code === 0 && nameStatusRes.stdout) {
          const parts = nameStatusRes.stdout.split("\0");
          let i = 0;
          while (i < parts.length) {
            const code = parts[i++];
            if (!code) continue;
            const path = parts[i++];
            if (path) statusMap[path] = code[0];
          }
        }

        const files = [];
        if (numRes.code === 0 && numRes.stdout) {
          const entries = numRes.stdout.split("\0");
          for (const entry of entries) {
            if (!entry) continue;
            const parts = entry.split("\t");
            if (parts.length < 3) continue;
            const [add, del, ...pathParts] = parts;
            const path = pathParts.join("\t");
            const s = statusMap[path] || (add === "-" ? "M" : "M");
            files.push({
              path,
              status: s,
              add: Number(add) || 0,
              del: Number(del) || 0,
              binary: add === "-",
            });
          }
        }

        if (this.commitDetailsCache.size >= 200) {
          const firstKey = this.commitDetailsCache.keys().next().value;
          this.commitDetailsCache.delete(firstKey);
        }
        this.commitDetailsCache.set(hash, { fullMessage, files });

        if (this.selectedCommit?.hash === hash) {
          this.commitDetails = { fullMessage };
          this.commitFiles = files;
        }
      } catch {
        if (this.selectedCommit?.hash === hash) {
          this.commitDetails = { fullMessage: commit.subject };
          this.commitFiles = [];
        }
      } finally {
        cx.notify();
      }
    });
  }

  toggleFolder(path, cx) {
    if (this.collapsedFolders.has(path)) {
      this.collapsedFolders.delete(path);
    } else {
      this.collapsedFolders.add(path);
    }
    this.treeCacheVersion++;
    cx.notify();
  }

  openCommitContextMenu(commit, e, cx, overrideX, overrideY) {
    const zoom = Number(settings()?.zoom) || 1;
    // Wide enough for "Rebase Current Branch on this Commit…"; a narrow panel caps it.
    const narrow = this.width > 0 && this.width < 400;
    const menuWidth = narrow ? Math.max(240, Math.min(300, this.width - 20)) : 300;
    const menuHeight = 310;
    const { x, y } = contextMenuPosition({
      origin: this.rootOrigin,
      bounds: this.rootBounds,
      width: this.width,
      height: this.height,
      zoom,
      event: e,
      menuWidth,
      menuHeight,
      overrideX,
      overrideY,
    });
    this.contextMenu = {
      type: "commit",
      commit,
      x,
      y,
      menuWidth,
      menuHeight,
      overrideX,
      overrideY,
      rawEvent: e,
    };
    cx.notify();
  }

  /** Classify a `git branch --all` name as a remote-tracking ref. */
  branchRefKind(name) {
    return this.remotes.some((remote) => name.startsWith(`${remote}/`)) ? "remote" : "local";
  }

  /** Remote-tracking branch that mirrors a local branch name, if any. */
  findPairedRemote(branchName) {
    if (!branchName || !Array.isArray(this.availableBranches)) return null;
    return (
      this.availableBranches.find(
        (b) =>
          this.branchRefKind(b) === "remote" &&
          (b.endsWith("/" + branchName) || (this.remotes?.length && b === `${this.remotes[0]}/${branchName}`))
      ) || null
    );
  }

  /** Local branch with exactly this name (remote-prefixed names excluded). */
  findLocalCounterpart(branchName) {
    if (!branchName || !Array.isArray(this.availableBranches)) return null;
    return (
      this.availableBranches.find((b) => b === branchName && this.branchRefKind(b) === "local") || null
    );
  }

  /**
   * Selects the space that shows a branch's checkout in another worktree (or in
   * the main checkout), or opens one when none exists. Git would refuse a second
   * checkout of the same branch, so no `git checkout` runs here.
   *
   * @param {{ path: string, main: boolean }} checkout the checkout that holds the branch
   * @param {string} branch
   */
  switchToCheckoutSpace(checkout, branch) {
    const space = findCheckoutSpace(
      checkout.path,
      spaces(),
      panes(),
      this.on ?? null,
      this.checkouts.map((c) => c.path)
    );
    if (space) run("space.select", { id: space.id });
    else run("space.new", { folder: checkout.path, machine: this.on ?? null });
    notify({
      title: "Switched space",
      body: `'${branch}' is checked out in ${checkout.path}`,
      level: "success",
    });
  }

  /**
   * Starts "Delete Branch and Worktree" for a branch checked out in a linked
   * worktree. Git refuses to delete an unmerged branch, so the merge check runs
   * first: an unmerged branch gets an error toast and no dialog.
   *
   * @param {{ kind: string, text: string }} ref
   * @param {import("./gpui-kit.js").ViewContext} cx
   */
  startWorktreeBranchDelete(ref, cx) {
    this.closeContextMenu(cx);
    const name = ref.text;
    const root = this.root;
    const on = this.on;
    const headLabel = this.currentBranch || "HEAD";
    const worktreePath = worktreeBranchMap(this.checkouts).get(name);
    if (!root || !worktreePath) return;
    // The current branch is always checked out in this root, so it is never removed here.
    if (name === this.currentBranch || normalizeCheckoutPath(root) === normalizeCheckoutPath(worktreePath)) {
      notify({
        title: "Worktree in use",
        body: "Open the main checkout to delete this worktree branch.",
        level: "error",
      });
      return;
    }

    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const merged = await exec("git", mergedCheckArgs(name), { cwd: root, on });
        if (merged.code === 1) {
          notify({
            title: "Worktree not merged",
            body: `'${name}' is not merged into ${headLabel}. Merge it first.`,
            level: "error",
          });
          return;
        }
        if (merged.code !== 0) {
          notify({
            title: "Git Error",
            body: (merged.stderr || merged.stdout).trim() || "Could not check the merge status",
            level: "error",
          });
          return;
        }
        this.openModal(
          "confirm-delete-worktree-branch",
          { ref: { kind: "local", text: name }, worktreePath, headBranch: headLabel },
          cx
        );
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  openBranchContextMenu(ref, e, cx, overrideX, overrideY) {
    const normRef = typeof ref === "string" ? { kind: this.branchRefKind(ref), text: ref } : { ...ref };
    if (normRef.kind === "local" && !normRef.pairedRemote) {
      const matchRemote = this.findPairedRemote(normRef.text);
      if (matchRemote) {
        normRef.pairedRemote = { kind: "remote", text: matchRemote };
      }
    }
    const menuWidth = 260;
    const menuHeight = normRef.pairedRemote ? 270 : 240;
    const zoom = Number(settings()?.zoom) || 1;
    const { x, y } = contextMenuPosition({
      origin: this.rootOrigin,
      bounds: this.rootBounds,
      width: this.width,
      height: this.height,
      zoom,
      event: e,
      menuWidth,
      menuHeight,
      overrideX,
      overrideY,
    });
    this.contextMenu = {
      type: "branch",
      ref: normRef,
      x,
      y,
      menuWidth,
      menuHeight,
      overrideX,
      overrideY,
      rawEvent: e,
    };
    cx.notify();
  }

  /** Right-click menu for a tag badge: publish, rename, delete, or copy. */
  openTagContextMenu(ref, e, cx, overrideX, overrideY) {
    const tag = typeof ref === "string" ? { kind: "tag", text: ref } : { ...ref, kind: "tag" };
    const menuWidth = 240;
    const menuHeight = 180;
    const zoom = Number(settings()?.zoom) || 1;
    const { x, y } = contextMenuPosition({
      origin: this.rootOrigin,
      bounds: this.rootBounds,
      width: this.width,
      height: this.height,
      zoom,
      event: e,
      menuWidth,
      menuHeight,
      overrideX,
      overrideY,
    });
    this.contextMenu = {
      type: "tag",
      ref: tag,
      x,
      y,
      menuWidth,
      menuHeight,
      overrideX,
      overrideY,
      rawEvent: e,
    };
    cx.notify();
  }

  /** Cache key for the remote tag map: repository, machine, and remote set. */
  remoteTagsKey() {
    return `${this.root || ""}|${this.on || ""}|${this.remotes.slice().sort().join(",")}`;
  }

  /** Remotes that currently have a tag, from the cached remote tag map. */
  tagRemotes(name) {
    const set = this.remoteTagMap.get(name);
    return set ? [...set] : [];
  }

  /** Short remote label shown inside a tag badge; origin wins when present. */
  tagRemoteLabel(name) {
    const remotes = this.tagRemotes(name);
    if (!remotes.length) return "";
    return remotes.includes("origin") ? "origin" : remotes[0];
  }

  /** Updates one cached tag/remote pair after a publish or remote delete. */
  rememberRemoteTag(name, remote, present = true, cx = null) {
    const set = new Set(this.remoteTagMap.get(name) || []);
    if (present) set.add(remote);
    else set.delete(remote);
    if (set.size) this.remoteTagMap.set(name, set);
    else this.remoteTagMap.delete(name);
    if (cx) cx.notify();
  }

  /**
   * Reads tag names from every remote once per repository/remote set. It never
   * runs on the 10s Git poll: manual refresh and successful fetch/pull actions
   * force a new round trip, while publish/delete update the cache in place.
   *
   * @param {import("./gpui-kit.js").ViewContext} cx
   * @param {{ force?: boolean }} [options]
   */
  loadRemoteTagMap(cx, { force = false } = {}) {
    if (!this.root || !this.remotes.length) {
      this.remoteTagsToken = null;
      this.remoteTagsLoading = null;
      this.remoteTagsSignature = null;
      if (this.remoteTagMap.size) {
        this.remoteTagMap = new Map();
        cx.notify();
      }
      return;
    }
    const signature = this.remoteTagsKey();
    if (!force && (this.remoteTagsSignature === signature || this.remoteTagsLoading === signature)) return;
    const root = this.root;
    const on = this.on;
    const remotes = this.remotes.slice();
    const token = Symbol("remote-tags");
    if (this.remoteTagsSignature !== signature) this.remoteTagMap = new Map();
    this.remoteTagsToken = token;
    this.remoteTagsLoading = signature;
    cx.spawn(async (cx) => {
      const map = new Map();
      let successes = 0;
      await Promise.all(
        remotes.map(async (remote) => {
          try {
            const r = await exec("git", [...NETWORK, "ls-remote", "--tags", "--refs", remote], {
              cwd: root,
              on,
            });
            if (r.code !== 0) return;
            successes++;
            for (const tag of parseRemoteTags(r.stdout)) {
              if (!map.has(tag)) map.set(tag, new Set());
              map.get(tag).add(remote);
            }
          } catch {
            // An unreachable remote simply contributes no tag badges.
          }
        })
      );
      if (this.remoteTagsToken !== token) return;
      this.remoteTagsToken = null;
      this.remoteTagsLoading = null;
      if (this.remoteTagsKey() !== signature) return;
      // Keep the last good map when every remote check failed; a temporary
      // network error must not erase the origin labels the person already saw.
      if (successes > 0 || !this.remoteTagMap.size) this.remoteTagMap = map;
      this.remoteTagsSignature = signature;
      cx.notify();
    });
  }

  /**
   * Resolves where a tag currently exists before the delete dialog offers its
   * targets. Remote checks run in parallel; a failed remote is reported without
   * blocking deletion of the local tag.
   *
   * @param {any} dialog
   * @param {import("./gpui-kit.js").ViewContext} cx
   */
  loadTagDeleteTargets(dialog, cx) {
    const root = this.root;
    const on = this.on;
    const tagName = dialog.tag;
    const remotes = this.remotes.slice();
    if (!root || !tagName) {
      dialog.checking = false;
      dialog.error = "No tag selected";
      return;
    }
    cx.spawn(async (cx) => {
      const localRes = await exec("git", ["show-ref", "--verify", "--quiet", `refs/tags/${tagName}`], {
        cwd: root,
        on,
      });
      const results = await Promise.all(
        remotes.map(async (remote) => {
          try {
            const r = await exec("git", [...NETWORK, ...lsRemoteTagArgs(remote, tagName)], { cwd: root, on });
            if (r.code !== 0) {
              return {
                name: remote,
                exists: false,
                error:
                  (r.stderr || r.stdout).trim() || `git ls-remote exited with code ${r.code}`,
              };
            }
            return { name: remote, exists: remoteTagExists(r.stdout, tagName), error: null };
          } catch (err) {
            return {
              name: remote,
              exists: false,
              error: err instanceof Error ? err.message : String(err),
            };
          }
        })
      );
      if (this.modalDialog !== dialog) return;
      dialog.local = localRes.code === 0;
      dialog.remotes = results;
      dialog.availableRemotes = results.filter((r) => r.exists).map((r) => r.name);
      dialog.remote = dialog.availableRemotes.includes(dialog.remote)
        ? dialog.remote
        : dialog.availableRemotes[0] || this.pushRemote() || remotes[0] || null;
      dialog.target = dialog.local ? "local" : dialog.availableRemotes.length ? "remote" : null;
      dialog.checking = false;
      if (!dialog.local && !dialog.availableRemotes.length) {
        dialog.error = `Tag '${tagName}' is no longer present locally or on the checked remotes`;
      }
      cx.notify();
    });
  }

  /** Right-click menu for a saved stash row. */
  openStashContextMenu(stash, e, cx, overrideX, overrideY) {
    const menuWidth = 240;
    const menuHeight = 190;
    const zoom = Number(settings()?.zoom) || 1;
    const { x, y } = contextMenuPosition({
      origin: this.rootOrigin,
      bounds: this.rootBounds,
      width: this.width,
      height: this.height,
      zoom,
      event: e,
      menuWidth,
      menuHeight,
      overrideX,
      overrideY,
    });
    this.contextMenu = {
      type: "stash",
      stash,
      x,
      y,
      menuWidth,
      menuHeight,
      overrideX,
      overrideY,
      rawEvent: e,
    };
    cx.notify();
  }

  /** Right-click menu for the Working Tree row: stage, discard, stash and restore changes. */
  openWorkingTreeContextMenu(e, cx, overrideX, overrideY) {
    const menuWidth = 260;
    const menuHeight = 240;
    const zoom = Number(settings()?.zoom) || 1;
    const { x, y } = contextMenuPosition({
      origin: this.rootOrigin,
      bounds: this.rootBounds,
      width: this.width,
      height: this.height,
      zoom,
      event: e,
      menuWidth,
      menuHeight,
      overrideX,
      overrideY,
    });
    this.contextMenu = {
      type: "working-tree",
      x,
      y,
      menuWidth,
      menuHeight,
      overrideX,
      overrideY,
      rawEvent: e,
    };
    cx.notify();
  }

  /** Right-click menu for one file in the changed-files tree. */
  openFileContextMenu(file, e, cx, overrideX, overrideY) {
    if (!file || file.isDir) return;
    const narrow = this.width > 0 && this.width < 400;
    const menuWidth = narrow ? Math.max(200, Math.min(260, this.width - 20)) : 280;
    // Working-tree files add Stage and/or Unstage, the Discard item and a
    // separator; commit and stash files keep the original three items.
    const state = this.selectedCommit?.isWorkingTree ? file.file?.state : null;
    const stageItems = state ? Number(state.staged) + Number(state.unstaged) + 1 : 0;
    const discardExtra = this.selectedCommit?.isWorkingTree ? 39 : 0;
    const menuHeight = 135 + (stageItems ? stageItems * 26 + 7 : 0) + discardExtra;
    const zoom = Number(settings()?.zoom) || 1;
    const { x, y } = contextMenuPosition({
      origin: this.rootOrigin,
      bounds: this.rootBounds,
      width: this.width,
      height: this.height,
      zoom,
      event: e,
      menuWidth,
      menuHeight,
      overrideX,
      overrideY,
    });
    this.selectedFile = file.path;
    this.contextMenu = {
      type: "file",
      file,
      x,
      y,
      menuWidth,
      menuHeight,
      overrideX,
      overrideY,
      rawEvent: e,
    };
    cx.notify();
  }

  closeContextMenu(cx) {
    if (this.contextMenu) {
      this.contextMenu = null;
      if (cx) cx.notify();
    }
  }

  /**
   * Gives the keyboard to whatever should own it: an open modal's input, or
   * the graph itself. Herdr sends "focus" when a popup over this copy closes,
   * and that must not pull the keyboard out of a dialog that is still open.
   */
  focusActiveInput(cx) {
    if (this.modalDialog && this.modalInput) {
      this.focusModalInput(cx);
    } else {
      this.handle.focus();
    }
  }

  /** Focus a modal input now and again over the next few frames. */
  focusModalInput(cx) {
    this.modalInput?.focus();
    if (cx?.timer?.after) {
      cx.timer.after(60, () => this.modalInput?.focus());
      cx.timer.after(180, () => this.modalInput?.focus());
      cx.timer.after(500, () => this.modalInput?.focus());
    }
  }

  openModal(type, target, cx) {
    this.closeContextMenu();
    if (type === "branch") {
      this.modalDialog = { type, commit: target, checkoutAfterCreate: true, error: null };
      this.modalInput = InputState.new({ placeholder: "Branch name (e.g. feat/new-feature)" });
      this.modalInput.on("change", (_e, cx) => {
        if (this.modalDialog?.error) {
          this.modalDialog.error = null;
        }
        cx.notify();
      });
      this.modalInput.on("submit", (_e, cx) => this.submitModal(cx));
      this.focusModalInput(cx);
    } else if (type === "tag") {
      this.modalDialog = { type, commit: target, error: null };
      this.modalInput = InputState.new({ placeholder: "Tag name (e.g. v1.0.0)" });
      this.modalTagMessageInput = InputState.new({ placeholder: "Tag message (optional)" });
      this.modalInput.on("change", (_e, cx) => {
        if (this.modalDialog?.error) {
          this.modalDialog.error = null;
        }
        cx.notify();
      });
      this.modalInput.on("submit", (_e, cx) => this.submitModal(cx));
      this.focusModalInput(cx);
    } else if (type === "publish") {
      const suggested = this.suggestRepoName();
      this.modalDialog = {
        type,
        visibility: "private",
        account: target?.account || null,
        error: null,
      };
      this.modalInput = InputState.new({ placeholder: "Repository name", value: suggested });
      this.modalInput.on("change", (_e, cx) => {
        if (this.modalDialog?.error) {
          this.modalDialog.error = null;
        }
        cx.notify();
      });
      this.modalInput.on("submit", (_e, cx) => this.submitModal(cx));
      this.focusModalInput(cx);
    } else if (type === "clone") {
      this.modalDialog = { type, error: null };
      this.modalInput = InputState.new({ placeholder: "https://github.com/user/repo.git" });
      this.modalInput.on("change", (_e, cx) => {
        if (this.modalDialog?.error) {
          this.modalDialog.error = null;
        }
        cx.notify();
      });
      this.modalInput.on("submit", (_e, cx) => this.submitModal(cx));
      this.focusModalInput(cx);
    } else if (type === "stash") {
      this.modalDialog = {
        type,
        stashStaged: Boolean(target?.staged),
        includeUntracked: true,
        error: null,
      };
      this.modalInput = InputState.new({ placeholder: "Stash message (optional)" });
      this.modalInput.on("change", (_e, cx) => {
        if (this.modalDialog?.error) {
          this.modalDialog.error = null;
        }
        cx.notify();
      });
      this.modalInput.on("submit", (_e, cx) => this.submitModal(cx));
      this.focusModalInput(cx);
    } else if (type === "discard-file") {
      const file = target?.file ?? target;
      if (!file?.path || !file?.state) return;
      this.modalDialog = {
        type,
        file,
        // REPLACED_BY_PREPARE
        deletes: file.state.fresh || !file.state.inHead,
        checking: true,
        error: null,
      };
      this.modalInput = null;
      this.prepareDiscardFile(cx);
    } else if (type === "discard-all") {
      const states = (this.workingTreeEntries ?? this.workingTreeFiles).map((f) => f.state).filter(Boolean);
      const entries = this.workingTreeEntries ?? this.workingTreeFiles;
      this.modalDialog = {
        type,
        fileCount: entries.length,
        trackedCount: states.filter((s) => s.inHead).length,
        newCount: states.filter((s) => !s.inHead).length,
        addedCount: states.filter((s) => !s.inHead && !s.fresh).length,
        hasStaged: states.some((s) => s.staged || s.conflict),
        deleteUntracked: false,
        checking: true,
        plan: null,
        signature: null,
        error: null,
      };
      this.modalInput = null;
      this.prepareDiscardAll(cx);
    } else if (type === "unstash" || type === "drop-stash") {
      this.modalDialog = {
        type,
        stashRef: target?.stashRef || target?.ref || "stash@{0}",
        stashSubject: target?.subject || "",
        error: null,
      };
      this.modalInput = null;
    } else if (type === "force-push") {
      this.modalDialog = {
        type,
        branch: target?.branch || this.currentBranch,
        upstream: target?.upstream || this.upstream,
        remote: target?.remote || this.pushRemote(),
        detail: target?.detail || "",
        error: null,
      };
      this.modalInput = null;
    } else if (type === "reset") {
      this.modalDialog = { type, commit: target, resetMode: "mixed", error: null };
      this.modalInput = null;
    } else if (type === "rename-tag") {
      const ref = target?.ref || target;
      const oldTag = ref?.text || "";
      this.modalDialog = {
        type,
        ref: { kind: "tag", text: oldTag },
        oldTag,
        error: null,
      };
      this.modalInput = InputState.new({ placeholder: "New tag name", value: oldTag });
      this.modalInput.on("change", (_e, cx) => {
        if (this.modalDialog?.error) {
          this.modalDialog.error = null;
        }
        cx.notify();
      });
      this.modalInput.on("submit", (_e, cx) => this.submitModal(cx));
      this.focusModalInput(cx);
    } else if (type === "rename-branch") {
      const ref = target?.ref || target;
      const isRemote = ref?.kind === "remote";
      const oldBranch = isRemote
        ? splitRemoteBranch(ref?.text || "", this.remotes).branch
        : ref?.text || "";
      const counterpartText = isRemote
        ? this.findLocalCounterpart(oldBranch)
        : ref?.pairedRemote?.text || this.findPairedRemote(oldBranch);
      this.modalDialog = {
        type,
        ref: { kind: isRemote ? "remote" : "local", text: ref?.text || "" },
        oldBranch,
        counterpartText,
        counterpartKind: counterpartText ? (isRemote ? "local" : "remote") : null,
        renameCounterpart: Boolean(counterpartText),
        error: null,
      };
      this.modalInput = InputState.new({
        placeholder: isRemote ? "New branch name on the remote" : "New branch name",
        value: oldBranch,
      });
      this.modalInput.on("change", (_e, cx) => {
        if (this.modalDialog?.error) {
          this.modalDialog.error = null;
        }
        cx.notify();
      });
      this.modalInput.on("submit", (_e, cx) => this.submitModal(cx));
      this.focusModalInput(cx);
    } else if (type === "confirm-merge-branch" || type === "confirm-delete-remote-branch") {
      this.modalDialog = { type, ref: target?.ref || target, error: null };
      this.modalInput = null;
    } else if (type === "push-tag") {
      const ref = target?.ref || target;
      const tag = ref?.text || "";
      this.modalDialog = {
        type,
        ref: { kind: "tag", text: tag },
        tag,
        remote: this.pushRemote(),
        error: null,
      };
      this.modalInput = null;
    } else if (type === "delete-tag") {
      const ref = target?.ref || target;
      const tag = ref?.text || "";
      this.modalDialog = {
        type,
        ref: { kind: "tag", text: tag },
        tag,
        local: true,
        remotes: [],
        availableRemotes: [],
        remote: this.pushRemote(),
        target: "local",
        checking: this.remotes.length > 0,
        error: null,
      };
      this.modalInput = null;
      if (this.remotes.length) this.loadTagDeleteTargets(this.modalDialog, cx);
    } else if (type === "confirm-delete-worktree-branch") {
      // Keeps the checkout path so confirm can remove that worktree.
      this.modalDialog = {
        type,
        ref: target?.ref,
        worktreePath: target?.worktreePath ?? null,
        headBranch: target?.headBranch ?? null,
        worktreeRemoved: false,
        error: null,
      };
      this.modalInput = null;
    } else if (type.startsWith("confirm-")) {
      this.modalDialog = { type, commit: target?.commit || target, ref: target?.ref, error: null };
      this.modalInput = null;
    } else {
      this.modalDialog = null;
      this.modalInput = null;
    }
    cx.notify();
  }

  closeModal(cx) {
    this.modalDialog = null;
    this.modalInput = null;
    this.modalTagMessageInput = null;
    this.handle.focus();
    if (cx) cx.notify();
  }

  submitModal(cx) {
    if (!this.modalDialog || this.busy || this.modalDialog.checking) return;
    const dialog = this.modalDialog;
    const { type, commit, ref } = dialog;
    const root = this.root;
    const on = this.on;
    const branchName = this.currentBranch;

    // A Discard All dialog is bound to the checkout/machine it opened on. If a
    // space or repository switch moved this.root, discard nothing.
    if (type === "discard-all" && !discardDialogMatches(dialog, root, on)) {
      dialog.error =
        "The repository or machine changed while this dialog was open. Review the discard plan again.";
      cx.notify();
      return;
    }

    // Choosing a model is a local preference change, not a git mutation.
    if (type === "clean-model") {
      if (dialog.opencodeInstalled === false) {
        this.installOpencode(cx);
        return;
      }
      const chosen = dialog.selected;
      if (!chosen) {
        dialog.error = "Choose a model first";
        cx.notify();
        return;
      }
      setShared(CLEAN_AGENT_MODEL_KEY, chosen);
      this.treeAgentModel = chosen;
      this.closeModal(cx);
      if (dialog.intent === "commit-message") {
        this.startCommitMessageAgent(cx, chosen);
      } else if (this.workingTreeFiles.length || this.inProgressOp) {
        this.startTreeAgent(cx, chosen);
      } else {
        notify({
          title: "AI model saved",
          body: `${cleanModelLabel(chosen)} will clean the next dirty tree.`,
          level: "success",
        });
      }
      return;
    }

    // Confirming a rejected push re-runs the push with --force-with-lease. The
    // modal collected no input, so only the branch guard and the action remain.
    if (type === "force-push") {
      const expectedBranch = dialog.branch;
      this.closeModal(cx);
      this.runRemoteAction("push", cx, { force: true, expectBranch: expectedBranch });
      return;
    }

    // The delete dialog is still discovering remote copies; nothing to submit.
    if (type === "delete-tag" && dialog.checking) return;

    // The handler's Context is valid only until it returns, so the name is
    // read and checked synchronously; everything after the first await runs
    // in a spawned task with an AsyncContext.
    let name = null;
    let stashMessage = null;
    if (type === "branch" || type === "tag" || type === "publish") {
      name = this.modalInput?.value().trim();
      const what = type === "branch" ? "Branch" : type === "tag" ? "Tag" : "Repository";
      if (!name) {
        dialog.error = `${what} name cannot be empty`;
        cx.notify();
        return;
      }
      if (name.startsWith("-") || name.startsWith("/")) {
        dialog.error = `${what} name cannot start with '-' or '/'`;
        cx.notify();
        return;
      }
      if (type === "publish" && !/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?$/.test(name)) {
        dialog.error = "Use letters, digits, dots, dashes, underscores, or owner/name";
        cx.notify();
        return;
      }
    }
    if (type === "rename-branch") {
      name = this.modalInput?.value().trim();
      if (!name) {
        dialog.error = "Branch name cannot be empty";
        cx.notify();
        return;
      }
      if (name.startsWith("-") || name.startsWith("/")) {
        dialog.error = "Branch name cannot start with '-' or '/'";
        cx.notify();
        return;
      }
      if (name === dialog.oldBranch) {
        dialog.error = "The new name must differ from the current name";
        cx.notify();
        return;
      }
      const renameIsRemote = dialog.ref?.kind === "remote";
      if (renameIsRemote) {
        const { remote } = splitRemoteBranch(dialog.ref?.text || "", this.remotes);
        if (this.availableBranches.includes(`${remote}/${name}`)) {
          dialog.error = `Remote branch '${remote}/${name}' already exists`;
          cx.notify();
          return;
        }
      } else if (this.findLocalCounterpart(name)) {
        dialog.error = `Local branch '${name}' already exists`;
        cx.notify();
        return;
      }
      if (dialog.renameCounterpart && dialog.counterpartKind === "remote") {
        const { remote } = splitRemoteBranch(dialog.counterpartText, this.remotes);
        if (this.availableBranches.includes(`${remote}/${name}`)) {
          dialog.error = `Remote branch '${remote}/${name}' already exists`;
          cx.notify();
          return;
        }
      } else if (dialog.renameCounterpart && dialog.counterpartKind === "local" && this.findLocalCounterpart(name)) {
        dialog.error = `Local branch '${name}' already exists`;
        cx.notify();
        return;
      }
    }
    if (type === "rename-tag") {
      name = this.modalInput?.value().trim();
      if (!name) {
        dialog.error = "Tag name cannot be empty";
        cx.notify();
        return;
      }
      if (name.startsWith("-") || name.startsWith("/")) {
        dialog.error = "Tag name cannot start with '-' or '/'";
        cx.notify();
        return;
      }
      if (name === dialog.oldTag) {
        dialog.error = "The new name must differ from the current name";
        cx.notify();
        return;
      }
    }
    if (type === "stash") {
      stashMessage = this.modalInput?.value().trim() || "";
      if (dialog.stashStaged && this.stagedCount === 0) {
        dialog.error = "There are no staged changes to stash.";
        cx.notify();
        return;
      }
    }
    if (type === "publish" && (!this.hasHead || this.detached)) {
      dialog.error = this.hasHead ? "Cannot push from a detached HEAD" : "This repository has no commits yet";
      cx.notify();
      return;
    }
    if (type === "confirm-merge-branch" && !ref?.text) {
      dialog.error = "No branch selected";
      cx.notify();
      return;
    }
    if (type === "discard-all" && !dialog.trackedCount && !dialog.hasStaged && !dialog.deleteUntracked) {
      dialog.error = "Only untracked files changed; they are kept unless you delete untracked.";
      cx.notify();
      return;
    }

    // Cloning starts outside any repository: the destination comes from the
    // folder the graph resolved, which is either empty or receives a new
    // subfolder named after the repository.
    const cloneLocation = type === "clone" ? this.getLocation() : null;
    let cloneUrl = null;
    if (type === "clone") {
      cloneUrl = this.modalInput?.value().trim() || "";
      if (!cloneUrl) {
        dialog.error = "Repository URL cannot be empty";
        cx.notify();
        return;
      }
      if (cloneUrl.startsWith("-")) {
        dialog.error = "Repository URL cannot start with '-'";
        cx.notify();
        return;
      }
      if (!cloneLocation?.cwd) {
        dialog.error = "No folder is available to clone into";
        cx.notify();
        return;
      }
    }

    this.busy = true;
    cx.notify();

    cx.spawn(async (cx) => {
      /** Only touch the dialog if it is still the one this task started on. */
      const fail = (message) => {
        if (this.modalDialog === dialog) dialog.error = message;
      };
      try {
        if (type === "clone") {
          const folder = cloneLocation?.cwd || "";
          const cloneOn = cloneLocation?.on || null;
          try {
            const listing = await exec("ls", ["-A"], { cwd: folder, on: cloneOn });
            const hasEntries = listing.code === 0 && Boolean(listing.stdout.trim());
            const destination = cloneDestination(folder, cloneUrl, hasEntries);
            const r = await exec("git", [...NETWORK, "clone", "--", cloneUrl, destination], {
              cwd: folder,
              on: cloneOn,
              timeout: 600000,
            });
            if (r.code !== 0) {
              fail((r.stderr || r.stdout).trim() || "Failed to clone repository");
              return;
            }
            this.manualRoot = destination;
            this.manualOn = cloneOn;
            this.root = destination;
            this.noRepository = false;
            this.error = null;
            this.closeModal(cx);
            notify({
              title: "Repository cloned",
              body: `Cloned into ${destination}`,
              level: "success",
            });
            this.refresh(cx, { manual: true });
          } catch (err) {
            fail(err instanceof Error ? err.message : String(err));
          }
        } else if (type === "branch") {
          const val = await exec("git", ["check-ref-format", "--branch", name], { cwd: root, on });
          if (val.code !== 0) {
            fail(`'${name}' is not a valid branch name`);
            return;
          }
          const doCheckout = Boolean(dialog.checkoutAfterCreate);
          const r = await exec("git", [...NON_INTERACTIVE, "branch", "--end-of-options", name, commit.hash], { cwd: root, on });
          if (r.code === 0) {
            if (doCheckout) {
              try {
                const checkout = await exec("git", [...NON_INTERACTIVE, "checkout", "--end-of-options", name], { cwd: root, on });
                if (checkout.code !== 0) throw checkout;
              } catch (error) {
                this.closeModal(cx);
                notify({
                  title: "Branch created; checkout failed",
                  body: checkoutFailureMessage(error),
                  level: "error",
                });
                this.refresh(cx);
                return;
              }
            }
            this.closeModal(cx);
            notify({ title: "Branch created", body: `Created '${name}' at ${commit.shortHash}`, level: "success" });
            this.refresh(cx);
          } else {
            fail((r.stderr || r.stdout).trim() || "Failed to create branch");
          }
        } else if (type === "tag") {
          const val = await exec("git", ["check-ref-format", `refs/tags/${name}`], { cwd: root, on });
          if (val.code !== 0) {
            fail(`'${name}' is not a valid tag name`);
            return;
          }
          const msg = this.modalTagMessageInput?.value().trim();
          const r = await exec("git", [...NON_INTERACTIVE, ...tagArgs(name, msg, commit.hash)], { cwd: root, on });
          if (r.code === 0) {
            this.closeModal(cx);
            notify({ title: "Tag added", body: `Created tag '${name}' at ${commit.shortHash}`, level: "success" });
            this.refresh(cx);
          } else {
            fail((r.stderr || r.stdout).trim() || "Failed to add tag");
          }
        } else if (type === "rename-tag") {
          const oldTag = dialog.oldTag;
          const val = await exec("git", ["check-ref-format", `refs/tags/${name}`], { cwd: root, on });
          if (val.code !== 0) {
            fail(`'${name}' is not a valid tag name`);
            return;
          }
          const exists = await exec("git", ["show-ref", "--verify", "--quiet", `refs/tags/${name}`], {
            cwd: root,
            on,
          });
          if (exists.code === 0) {
            fail(`Tag '${name}' already exists`);
            return;
          }
          const target = await exec("git", ["rev-parse", "--verify", `refs/tags/${oldTag}^{commit}`], {
            cwd: root,
            on,
          });
          if (target.code !== 0) {
            fail(`Tag '${oldTag}' no longer exists or does not point to a commit`);
            return;
          }
          const hash = target.stdout.trim();
          const kind = await exec("git", ["cat-file", "-t", `refs/tags/${oldTag}`], { cwd: root, on });
          const annotated = kind.code === 0 && kind.stdout.trim() === "tag";
          let message = "";
          if (annotated) {
            const msg = await exec("git", ["for-each-ref", "--format=%(contents)", `refs/tags/${oldTag}`], {
              cwd: root,
              on,
            });
            if (msg.code !== 0) {
              fail((msg.stderr || msg.stdout).trim() || `Could not read the message of '${oldTag}'`);
              return;
            }
            message = msg.stdout.replace(/\n$/, "");
          }
          const create = await exec("git", [...NON_INTERACTIVE, ...tagArgs(name, message, hash, { annotated })], {
            cwd: root,
            on,
          });
          if (create.code !== 0) {
            fail((create.stderr || create.stdout).trim() || `Failed to create '${name}'`);
            return;
          }
          const del = await exec("git", [...NON_INTERACTIVE, ...deleteTagArgs(oldTag)], { cwd: root, on });
          if (del.code !== 0) {
            fail(
              `Created '${name}', but could not delete '${oldTag}': ${
                (del.stderr || del.stdout).trim() || "git tag -d failed"
              }`
            );
            this.refresh(cx);
            return;
          }
          this.closeModal(cx);
          notify({ title: "Tag renamed", body: `Renamed '${oldTag}' to '${name}'`, level: "success" });
          this.refresh(cx);
        } else if (type === "push-tag") {
          const tagName = dialog.tag;
          const remote = dialog.remote || this.pushRemote();
          if (!tagName) {
            fail("No tag selected");
            return;
          }
          if (!remote) {
            fail("No remote configured");
            return;
          }
          const exists = await exec("git", ["show-ref", "--verify", "--quiet", `refs/tags/${tagName}`], {
            cwd: root,
            on,
          });
          if (exists.code !== 0) {
            fail(`Tag '${tagName}' no longer exists locally`);
            return;
          }
          const r = await exec("git", [...NETWORK, ...pushTagArgs(remote, tagName)], { cwd: root, on });
          if (r.code === 0) {
            this.rememberRemoteTag(tagName, remote, true, cx);
            this.closeModal(cx);
            notify({
              title: "Tag published",
              body: `Pushed tag '${tagName}' to ${remote}`,
              level: "success",
            });
            this.refresh(cx);
          } else {
            fail((r.stderr || r.stdout).trim() || `Could not push tag '${tagName}' to ${remote}`);
          }
        } else if (type === "delete-tag") {
          const tagName = dialog.tag;
          const target = dialog.target;
          const remote = dialog.remote;
          if (!tagName) {
            fail("No tag selected");
            return;
          }
          if (!target) {
            fail("Choose where to delete the tag");
            return;
          }

          let deletedLocal = false;
          if (target === "local" || target === "both") {
            const del = await exec("git", [...NON_INTERACTIVE, ...deleteTagArgs(tagName)], { cwd: root, on });
            if (del.code !== 0) {
              fail((del.stderr || del.stdout).trim() || `Failed to delete local tag '${tagName}'`);
              return;
            }
            deletedLocal = true;
          }

          let deletedRemote = false;
          if (target === "remote" || target === "both") {
            if (!remote) {
              fail("No remote selected");
              if (deletedLocal) this.refresh(cx);
              return;
            }
            const del = await exec("git", [...NETWORK, ...deleteRemoteTagArgs(remote, tagName)], {
              cwd: root,
              on,
            });
            if (del.code !== 0) {
              const why = (del.stderr || del.stdout).trim() || "git push --delete failed";
              fail(
                deletedLocal
                  ? `Deleted local tag '${tagName}', but could not delete it from '${remote}': ${why}`
                  : why
              );
              if (deletedLocal) this.refresh(cx);
              return;
            }
            deletedRemote = true;
          }

          this.closeModal(cx);
          if (deletedLocal) this.remoteTagMap.delete(tagName);
          else if (deletedRemote) this.rememberRemoteTag(tagName, remote, false, cx);
          notify({
            title: "Tag deleted",
            body:
              deletedLocal && deletedRemote
                ? `Deleted '${tagName}' locally and from ${remote}`
                : deletedRemote
                  ? `Deleted '${tagName}' from ${remote}`
                  : `Deleted local tag '${tagName}'`,
            level: "success",
          });
          if (this.searchQuery === tagName.toLowerCase()) this.clearSearch(cx);
          this.refresh(cx);
        } else if (type === "publish") {
          const visibility = dialog.visibility === "public" ? "--public" : "--private";
          const create = await exec(
            "gh",
            ["repo", "create", name, "--source", root, "--remote", "origin", visibility],
            { cwd: root, on }
          );
          if (create.code !== 0) {
            const detail = (create.stderr || create.stdout).trim();
            fail(detail.length > 800 ? `${detail.slice(0, 800)}…` : detail || "gh repo create failed");
            return;
          }

          const url =
            create.stdout
              .split("\n")
              .map((line) => line.trim())
              .find((line) => line.startsWith("http")) || null;
          this.remotes = ["origin"];
          const push = await exec(
            "git",
            [...NETWORK, "push", "--set-upstream", "--end-of-options", "origin", branchName],
            { cwd: root, on }
          );
          if (push.code !== 0) {
            this.closeModal(cx);
            notify({
              title: "Repository created, push failed",
              body: (push.stderr || push.stdout).trim().slice(0, 600) || "git push failed",
              level: "error",
            });
            this.refresh(cx);
            return;
          }
          this.closeModal(cx);
          notify({
            title: "Published to GitHub",
            body: `Created ${url || name} and pushed '${branchName}'.`,
            level: "success",
            timeout: url ? 6000 : 2500,
          });
          this.refresh(cx);
        } else if (type === "stash") {
          const args = [...NON_INTERACTIVE, "stash", "push"];
          if (dialog.stashStaged) args.push("--staged");
          else if (dialog.includeUntracked) args.push("--include-untracked");
          if (stashMessage) args.push("-m", stashMessage);
          const count = this.workingTreeFiles.length;
          const r = await exec("git", args, { cwd: root, on });
          if (r.code === 0) {
            this.closeModal(cx);
            notify({
              title: "Changes stashed",
              body: dialog.stashStaged
                ? "Saved staged changes to a new stash."
                : `Saved ${count} uncommitted file${count === 1 ? "" : "s"} to a new stash.`,
              level: "success",
            });
            this.refresh(cx);
          } else {
            fail((r.stderr || r.stdout).trim().slice(0, 800) || "git stash failed");
          }
        } else if (type === "unstash") {
          const stashRef = dialog.stashRef || "stash@{0}";
          const r = await exec(
            "git",
            [...NON_INTERACTIVE, "stash", "pop", "--index", "--end-of-options", stashRef],
            { cwd: root, on }
          );
          if (r.code === 0) {
            this.closeModal(cx);
            notify({ title: "Stash restored", body: `Applied ${stashRef}.`, level: "success" });
            this.refresh(cx);
          } else {
            fail((r.stderr || r.stdout).trim().slice(0, 800) || `Failed to restore ${stashRef}`);
            this.refresh(cx);
          }
        } else if (type === "drop-stash") {
          const stashRef = dialog.stashRef || "stash@{0}";
          const r = await exec("git", [...NON_INTERACTIVE, "stash", "drop", "--end-of-options", stashRef], {
            cwd: root,
            on,
          });
          if (r.code === 0) {
            this.closeModal(cx);
            notify({ title: "Stash dropped", body: `Removed ${stashRef}.`, level: "success" });
            this.refresh(cx);
          } else {
            fail((r.stderr || r.stdout).trim().slice(0, 800) || `Failed to drop ${stashRef}`);
          }
        } else if (type === "discard-file") {
          const file = dialog.file;
          const context = await this.loadDiscardContext(root, on);
          const entry =
            context.entries.find((item) => item.path === file.path && item.xy === file.xy) ||
            context.entries.find((item) => item.path === file.path);
          if (!entry) {
            dialog.error = "This file no longer has pending changes. Refresh and retry.";
            cx.notify();
            return;
          }
          if (entry.xy !== file.xy) {
            dialog.error = "This file changed since the dialog opened. Review it and retry.";
            cx.notify();
            return;
          }
          const inHead = context.headPaths.has(entry.path);
          const blockers = context.entries.filter(
            (item) =>
              item.state.fresh &&
              (item.path === entry.path ||
                item.path.startsWith(entry.path + "/") ||
                entry.path.startsWith(item.path + "/"))
          );
          if (inHead && !entry.state.fresh && blockers.length > 0) {
            dialog.error =
              "An untracked file occupies this path. Move it away or discard it from its own row first.";
            cx.notify();
            return;
          }
          const { args, deletes } = discardFileArgs(entry.path, entry.state, { inHead });
          const r = await exec("git", [...NON_INTERACTIVE, ...args], { cwd: root, on });
          if (r.code === 0) {
            this.closeModal(cx);
            if (this.selectedFile === entry.path) this.selectedFile = null;
            notify({
              title: deletes ? "File deleted" : "Changes discarded",
              body: deletes ? `Deleted ${entry.path}.` : `Restored ${entry.path} to HEAD.`,
              level: "success",
            });
          } else {
            fail((r.stderr || r.stdout).trim().slice(0, 800) || `Failed to discard ${entry.path}`);
          }
          this.refresh(cx);
        } else if (type === "discard-all") {
          // Recompute the exact plan against the current index, disk, HEAD,
          // gitlinks and nested worktrees. If anything changed since the
          // dialog was confirmed, do not touch either index or disk.
          const context = await this.loadDiscardContext(root, on);
          if (!discardDialogMatches(dialog, this.root, this.on)) {
            dialog.error =
              "The repository or machine changed while this dialog was open. Review the discard plan again.";
            cx.notify();
            return;
          }
          const plan = discardAllPlan(context.entries, {
            hasHead: context.hasHead,
            headPaths: context.headPaths,
            linkedWorktreePrefixes: context.prefixes,
            gitlinks: context.gitlinks,
            deleteUntracked: dialog.deleteUntracked,
          });
          if (plan.signature !== dialog.signature) {
            dialog.plan = plan;
            dialog.signature = plan.signature;
            this.applyDiscardPlanCounts(dialog, plan);
            dialog.error =
              "The working tree changed since this dialog opened. Review the counts and confirm again.";
            cx.notify();
            return;
          }
          if (plan.blocked) {
            dialog.error = plan.blocked;
            cx.notify();
            return;
          }
          if (!plan.steps.length) {
            dialog.error = "Nothing can be discarded without deleting untracked files.";
            cx.notify();
            return;
          }
          const confirmed = plan;
          let error = null;
          for (const args of confirmed.steps) {
            const r = await exec("git", [...NON_INTERACTIVE, ...args], { cwd: root, on });
            if (r.code !== 0) {
              error = (r.stderr || r.stdout).trim().slice(0, 800) || `git ${args.join(" ")} failed`;
              break;
            }
          }
          if (error) {
            fail(error);
          } else {
            this.closeModal(cx);
            notify({
              title: "Changes discarded",
              body: confirmed.delete.length
                ? `${confirmed.restore.length + confirmed.unstage.length} tracked change${confirmed.restore.length + confirmed.unstage.length === 1 ? "" : "s"} discarded; ${confirmed.delete.length} confirmed untracked file${confirmed.delete.length === 1 ? "" : "s"} deleted.`
                : confirmed.unstage.length
                  ? `Tracked changes discarded; ${confirmed.unstage.length} new file${confirmed.unstage.length === 1 ? " was" : "s were"} unstaged and kept.`
                  : "All changes discarded.",
              level: "success",
            });
          }
          this.refresh(cx);
        } else if (type === "reset") {
          const mode = dialog.resetMode || "mixed";
          const r = await exec("git", [...NON_INTERACTIVE, "reset", `--${mode}`, "--end-of-options", commit.hash], { cwd: root, on });
          if (r.code === 0) {
            this.closeModal(cx);
            notify({
              title: "Branch reset",
              body: `Reset '${this.currentBranch}' to ${commit.shortHash} (--${mode})`,
              level: "success",
            });
            this.refresh(cx);
          } else {
            fail((r.stderr || r.stdout).trim() || "Failed to reset branch");
          }
        } else if (type === "confirm-checkout") {
          let checkoutError = null;
          try {
            const r = await exec("git", [...NON_INTERACTIVE, "checkout", "--end-of-options", commit.hash], { cwd: root, on });
            if (r.code !== 0) checkoutError = checkoutFailureMessage(r);
          } catch (error) {
            checkoutError = checkoutFailureMessage(error);
          }
          if (checkoutError) {
            fail(checkoutError);
            notify({ title: "Checkout failed", body: checkoutError, level: "error" });
          } else {
            this.closeModal(cx);
            notify({ title: "Checked out", body: `Switched to ${commit.shortHash}`, level: "success" });
            this.refresh(cx);
          }
        } else if (type === "confirm-cherry-pick") {
          const r = await exec("git", [...NON_INTERACTIVE, "cherry-pick", "--end-of-options", commit.hash], { cwd: root, on });
          if (r.code === 0) {
            this.closeModal(cx);
            notify({ title: "Cherry-pick complete", body: `Applied ${commit.shortHash}`, level: "success" });
            this.refresh(cx);
          } else {
            this.closeModal(cx);
            notify({ title: "Cherry-pick conflict/error", body: (r.stderr || r.stdout).trim(), level: "error" });
            this.refresh(cx);
          }
        } else if (type === "confirm-revert") {
          const r = await exec("git", [...NON_INTERACTIVE, "revert", "--no-edit", "--end-of-options", commit.hash], { cwd: root, on });
          if (r.code === 0) {
            this.closeModal(cx);
            notify({ title: "Revert complete", body: `Reverted ${commit.shortHash}`, level: "success" });
            this.refresh(cx);
          } else {
            this.closeModal(cx);
            notify({ title: "Revert conflict/error", body: (r.stderr || r.stdout).trim(), level: "error" });
            this.refresh(cx);
          }
        } else if (type === "confirm-merge") {
          const r = await exec("git", [...NON_INTERACTIVE, "merge", "--end-of-options", commit.hash], { cwd: root, on });
          if (r.code === 0) {
            this.closeModal(cx);
            notify({ title: "Merge complete", body: `Merged into ${this.currentBranch}`, level: "success" });
            this.refresh(cx);
          } else {
            this.closeModal(cx);
            notify({ title: "Merge conflict/error", body: (r.stderr || r.stdout).trim(), level: "error" });
            this.refresh(cx);
          }
        } else if (type === "confirm-merge-branch") {
          const r = await exec("git", [...NON_INTERACTIVE, "merge", "--no-edit", "--end-of-options", ref.text], { cwd: root, on });
          if (r.code === 0) {
            this.closeModal(cx);
            notify({
              title: "Merge complete",
              body: `Merged '${ref.text}' into ${this.currentBranch}`,
              level: "success",
            });
            this.refresh(cx);
          } else {
            this.closeModal(cx);
            notify({ title: "Merge conflict/error", body: (r.stderr || r.stdout).trim(), level: "error" });
            this.refresh(cx);
          }
        } else if (type === "confirm-rebase") {
          const r = await exec("git", [...NON_INTERACTIVE, "rebase", "--end-of-options", commit.hash], { cwd: root, on });
          if (r.code === 0) {
            this.closeModal(cx);
            notify({ title: "Rebase complete", body: `Rebased ${this.currentBranch} on ${commit.shortHash}`, level: "success" });
            this.refresh(cx);
          } else {
            this.closeModal(cx);
            notify({ title: "Rebase conflict/error", body: (r.stderr || r.stdout).trim(), level: "error" });
            this.refresh(cx);
          }
        } else if (type === "rename-branch") {
          const oldBranch = dialog.oldBranch;
          const isRemote = dialog.ref?.kind === "remote";
          /** Abbreviated upstream of a branch, or null when it has none. */
          const upstreamOf = async (branch) => {
            // Branch names come from Git and can never start with '-', so the
            // revision is safe here; rev-parse would echo --end-of-options as a
            // separate output line and corrupt the upstream comparison.
            const r = await exec("git", ["rev-parse", "--abbrev-ref", `${branch}@{upstream}`], {
              cwd: root,
              on,
            });
            return r.code === 0 ? r.stdout.trim() : null;
          };
          const warnings = [];
          const setTrackedUpstream = async (branch, upstreamRef) => {
            const r = await exec(
              "git",
              ["branch", "--set-upstream-to", upstreamRef, "--end-of-options", branch],
              { cwd: root, on }
            );
            if (r.code !== 0) {
              warnings.push((r.stderr || r.stdout).trim() || `could not set upstream to ${upstreamRef}`);
            }
          };

          if (isRemote) {
            // Remote branches cannot be renamed in place: push the tracked ref
            // under the new name, delete the old one, then move the local copy.
            const { remote, branch: remoteOld } = splitRemoteBranch(ref.text, this.remotes);
            if (!remote || !remoteOld) {
              fail(`Could not determine remote and branch from '${ref.text}'`);
              return;
            }
            const oldRemoteText = `${remote}/${remoteOld}`;
            const newRemoteText = `${remote}/${name}`;
            const localName = dialog.counterpartText;

            // Refresh the tracked ref first: pushing a stale view and then
            // deleting the old branch would discard remote-only commits.
            const refresh = await exec(
              "git",
              [...NETWORK, ...fetchRemoteBranchArgs(remote, remoteOld)],
              { cwd: root, on }
            );
            if (refresh.code !== 0) {
              fail(
                `Could not refresh '${oldRemoteText}' before renaming: ${
                  (refresh.stderr || refresh.stdout).trim() || "git fetch failed"
                }`
              );
              return;
            }

            // The local branch tracks the old remote ref only while it still exists.
            const tracksOld = localName ? (await upstreamOf(localName)) === oldRemoteText : false;

            const push = await exec(
              "git",
              [...NETWORK, ...renameRemoteBranchPushArgs(remote, remoteOld, name)],
              { cwd: root, on }
            );
            if (push.code !== 0) {
              fail((push.stderr || push.stdout).trim() || `Failed to create '${newRemoteText}'`);
              this.refresh(cx);
              return;
            }
            const del = await exec(
              "git",
              [...NETWORK, ...deleteRemoteBranchArgs(remote, remoteOld)],
              { cwd: root, on }
            );
            if (del.code !== 0) {
              fail(
                `Created '${newRemoteText}', but could not delete '${oldRemoteText}': ${
                  (del.stderr || del.stdout).trim() || "git push --delete failed"
                }`
              );
              this.refresh(cx);
              return;
            }

            let renamedLocal = false;
            if (localName && dialog.renameCounterpart) {
              const r = await exec("git", ["branch", "-m", "--end-of-options", localName, name], {
                cwd: root,
                on,
              });
              if (r.code !== 0) {
                fail(
                  `Remote branch renamed to '${newRemoteText}', but the local branch rename failed: ${
                    (r.stderr || r.stdout).trim() || "git branch -m failed"
                  }`
                );
                this.refresh(cx);
                return;
              }
              renamedLocal = true;
              if (tracksOld) await setTrackedUpstream(name, newRemoteText);
              if (this.branchFilter === localName) this.branchFilter = name;
            } else if (localName && tracksOld) {
              // Keep the local name, but follow the renamed remote branch.
              await setTrackedUpstream(localName, newRemoteText);
            }
            if (this.branchFilter === oldRemoteText) this.branchFilter = newRemoteText;

            this.closeModal(cx);
            notify({
              title: "Remote branch renamed",
              body: `${oldRemoteText} → ${newRemoteText}${
                renamedLocal ? ` (local '${localName}' → '${name}')` : ""
              }`,
              level: "success",
            });
            for (const warning of warnings) {
              notify({ title: "Upstream not updated", body: warning, level: "warning" });
            }
            this.refresh(cx);
          } else {
            const pairText = dialog.counterpartText;
            const renameRemote = Boolean(dialog.renameCounterpart && pairText);
            let tracksOld = false;
            let renamedRemoteText = null;

            if (renameRemote) {
              const { remote, branch: remoteOld } = splitRemoteBranch(pairText, this.remotes);
              if (!remote || !remoteOld) {
                fail(`Could not determine remote and branch from '${pairText}'`);
                return;
              }
              // Refresh the tracked ref first: pushing a stale view and then
              // deleting the old branch would discard remote-only commits.
              const refresh = await exec(
                "git",
                [...NETWORK, ...fetchRemoteBranchArgs(remote, remoteOld)],
                { cwd: root, on }
              );
              if (refresh.code !== 0) {
                fail(
                  `Could not refresh '${pairText}' before renaming: ${
                    (refresh.stderr || refresh.stdout).trim() || "git fetch failed"
                  }`
                );
                return;
              }

              tracksOld = (await upstreamOf(oldBranch)) === pairText;
              renamedRemoteText = `${remote}/${name}`;

              const push = await exec(
                "git",
                [...NETWORK, ...renameRemoteBranchPushArgs(remote, remoteOld, name)],
                { cwd: root, on }
              );
              if (push.code !== 0) {
                fail((push.stderr || push.stdout).trim() || `Failed to create '${renamedRemoteText}'`);
                this.refresh(cx);
                return;
              }
              const del = await exec(
                "git",
                [...NETWORK, ...deleteRemoteBranchArgs(remote, remoteOld)],
                { cwd: root, on }
              );
              if (del.code !== 0) {
                fail(
                  `Created '${renamedRemoteText}', but could not delete '${pairText}': ${
                    (del.stderr || del.stdout).trim() || "git push --delete failed"
                  }`
                );
                this.refresh(cx);
                return;
              }
            }

            const r = await exec("git", ["branch", "-m", "--end-of-options", oldBranch, name], {
              cwd: root,
              on,
            });
            if (r.code !== 0) {
              fail(
                renamedRemoteText
                  ? `Remote branch renamed to '${renamedRemoteText}', but the local rename failed: ${
                      (r.stderr || r.stdout).trim() || "git branch -m failed"
                    }`
                  : (r.stderr || r.stdout).trim() || "Failed to rename branch"
              );
              if (renamedRemoteText) this.refresh(cx);
              return;
            }

            if (renamedRemoteText && tracksOld) await setTrackedUpstream(name, renamedRemoteText);
            if (this.branchFilter === oldBranch) this.branchFilter = name;
            if (renamedRemoteText && this.branchFilter === pairText) {
              this.branchFilter = renamedRemoteText;
            }

            this.closeModal(cx);
            notify({
              title: "Branch renamed",
              body: `${oldBranch} → ${name}${
                renamedRemoteText ? ` (remote ${pairText} → ${renamedRemoteText})` : ""
              }`,
              level: "success",
            });
            for (const warning of warnings) {
              notify({ title: "Upstream not updated", body: warning, level: "warning" });
            }
            this.refresh(cx);
          }
        } else if (type === "confirm-delete-branch") {
          const bName = ref.text;
          const modal = /** @type {any} */ (dialog);
          const force = Boolean(modal.forceDelete);
          const r = await exec("git", ["branch", force ? "-D" : "-d", "--end-of-options", bName], { cwd: root, on });
          if (r.code === 0) {
            this.closeModal(cx);
            if (this.branchFilter === bName) {
              this.branchFilter = "all";
            }
            notify({ title: "Branch deleted", body: `Deleted branch '${bName}'`, level: "success" });
            this.refresh(cx);
          } else {
            const errStr = (r.stderr || r.stdout).trim();
            if (!force && errStr.includes("not fully merged")) {
              modal.forceDelete = true;
              fail("Branch is not fully merged. Delete with force (-D)?");
            } else {
              fail(errStr || "Failed to delete branch");
            }
          }
        } else if (type === "confirm-delete-worktree-branch") {
          const bName = ref?.text || "";
          const wtPath = dialog.worktreePath || "";
          const headLabel = dialog.headBranch || "HEAD";
          if (!bName || !wtPath) {
            fail("No worktree branch selected");
            return;
          }
          if (bName === branchName || normalizeCheckoutPath(root) === normalizeCheckoutPath(wtPath)) {
            fail("Open the main checkout to delete this worktree branch.");
            return;
          }
          if (!dialog.worktreeRemoved) {
            // Re-check the merge: the branch may have moved since the dialog
            // opened, and nothing is removed unless it is still merged.
            const merged = await exec("git", mergedCheckArgs(bName), { cwd: root, on });
            if (merged.code !== 0) {
              fail(
                merged.code === 1
                  ? `'${bName}' is not merged into ${headLabel}. Merge it first.`
                  : (merged.stderr || merged.stdout).trim() || "Could not check the merge status"
              );
              return;
            }
            const space = findCheckoutSpace(
              wtPath,
              spaces(),
              panes(),
              on ?? null,
              this.checkouts.map((c) => c.path)
            );
            // The space closes first: a terminal left in the folder keeps it busy.
            if (space) run("space.close", { id: space.id, confirmed: true });
            const rm = await exec("git", [...NON_INTERACTIVE, ...removeWorktreeArgs(wtPath)], { cwd: root, on });
            if (rm.code !== 0) {
              const why = (rm.stderr || rm.stdout).trim() || "git worktree remove failed";
              fail(
                space
                  ? `${why} (its Herdr space was already closed; the worktree and branch are kept)`
                  : why
              );
              this.refresh(cx);
              return;
            }
            dialog.worktreeRemoved = true;
          }
          const del = await exec("git", [...NON_INTERACTIVE, "branch", "-d", "--end-of-options", bName], { cwd: root, on });
          if (del.code !== 0) {
            const why = (del.stderr || del.stdout).trim() || "git branch -d failed";
            fail(`Worktree at ${wtPath} was removed, but branch '${bName}' was kept: ${why}`);
            this.refresh(cx);
            return;
          }
          this.closeModal(cx);
          if (this.branchFilter === bName) {
            this.branchFilter = "all";
          }
          notify({
            title: "Worktree branch deleted",
            body: `Deleted worktree branch '${bName}' and its worktree`,
            level: "success",
          });
          this.refresh(cx);
        } else if (type === "confirm-delete-remote-branch") {
          const bName = typeof ref === "string" ? ref : ref?.text || "";
          if (!bName) {
            fail("No branch selected");
            return;
          }
          const { remote, branch: rBranch } = splitRemoteBranch(bName, this.remotes);
          if (!remote || !rBranch) {
            fail(`Could not determine remote and branch from '${bName}'`);
            return;
          }
          const r = await exec("git", [...NETWORK, ...deleteRemoteBranchArgs(remote, rBranch)], { cwd: root, on });
          if (r.code === 0) {
            this.closeModal(cx);
            if (this.branchFilter === bName) {
              this.branchFilter = "all";
            }
            notify({ title: "Remote branch deleted", body: `Deleted remote branch '${bName}' from ${remote}`, level: "success" });
            this.refresh(cx);
          } else {
            const errStr = (r.stderr || r.stdout).trim();
            fail(errStr || "Failed to delete remote branch");
          }
        }
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  abortOperation(cx) {
    if (!this.inProgressOp || this.busy) return;
    const op = this.inProgressOp.type;
    const root = this.root,
      on = this.on;
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("git", [...NON_INTERACTIVE, op, "--abort"], { cwd: root, on });
        if (r.code === 0) {
          notify({ title: "Operation aborted", body: `${op} was cleanly aborted`, level: "success" });
          this.inProgressOp = null;
          this.refresh(cx);
        } else {
          notify({ title: "Abort failed", body: (r.stderr || r.stdout).trim(), level: "error" });
        }
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  continueOperation(cx) {
    if (!this.inProgressOp || this.busy) return;
    const op = this.inProgressOp.type;
    const root = this.root,
      on = this.on;
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("git", [...NON_INTERACTIVE, op, "--continue"], { cwd: root, on });
        if (r.code === 0) {
          notify({ title: "Operation continued", body: `${op} completed`, level: "success" });
          this.inProgressOp = null;
          this.refresh(cx);
        } else {
          notify({ title: "Continue failed", body: (r.stderr || r.stdout).trim(), level: "error" });
        }
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  /** Applies a stash without dropping it. */
  applyStash(stash, cx) {
    if (!this.root || this.busy) return;
    const root = this.root;
    const on = this.on;
    const stashRef = stash.stashRef || stash.ref || "stash@{0}";
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      let ok = false;
      let body = "";
      try {
        const r = await exec(
          "git",
          [...NON_INTERACTIVE, "stash", "apply", "--index", "--end-of-options", stashRef],
          { cwd: root, on }
        );
        ok = r.code === 0;
        body = ok
          ? `Applied ${stashRef} and kept it in the stash list.`
          : (r.stderr || r.stdout).trim().slice(0, 800) || "git stash apply failed";
      } catch (err) {
        body = err instanceof Error ? err.message : String(err);
      } finally {
        this.busy = false;
        notify({
          title: ok ? "Stash applied" : "Stash apply failed",
          body,
          level: ok ? "success" : "error",
        });
        this.refresh(cx);
        cx.notify();
      }
    });
  }

  /**
   * Runs git commands one after another in the repository root, stopping at
   * the first failure, then refreshes the graph and file list. Stage and
   * unstage only toast on failure: the file moving between groups is the
   * feedback.
   *
   * @param {string[][]} steps
   * @param {{ failTitle: string, success?: { title: string, body: string } }} messages
   */
  runWorkingTreeSteps(steps, { failTitle, success }, cx) {
    if (!this.root || this.busy || !steps.length) return;
    const root = this.root;
    const on = this.on;
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      let error = null;
      try {
        for (const args of steps) {
          const r = await exec("git", [...NON_INTERACTIVE, ...args], { cwd: root, on });
          if (r.code !== 0) {
            error = (r.stderr || r.stdout).trim().slice(0, 800) || `git ${args.join(" ")} failed`;
            break;
          }
        }
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      } finally {
        this.busy = false;
        if (error) notify({ title: failTitle, body: error, level: "error" });
        else if (success) notify({ ...success, level: "success" });
        this.refresh(cx);
        cx.notify();
      }
    });
  }

  stageFile(file, cx) {
    if (!file?.path) return;
    if (file.nestedRepo || file.path.endsWith("/") || isGitlinkPath(file.path, this.gitlinks ?? [])) {
      notify({
        title: "Cannot stage nested repository",
        body: `${file.path.replace(/\/+$/, "")} is a separate repository. Stage it from its own checkout.`,
        level: "warning",
      });
      return;
    }
    // A single-file Stage must also avoid `git add -- ancestor` when the
    // tracked file was deleted and a directory now occupies its name.
    const plan = stageAllPlan([{ path: file.path, xy: file.xy, state: file.state }], {
      gitlinks: this.gitlinks ?? [],
    });
    if (!plan.steps.length) return;
    this.runWorkingTreeSteps(plan.steps, { failTitle: "Stage failed" }, cx);
  }

  unstageFile(file, cx) {
    this.runWorkingTreeSteps([unstageArgs(file.path, this.hasHead)], { failTitle: "Unstage failed" }, cx);
  }

  /**
   * Reads a fresh status for Stage All. The cached display list can be stale
   * and, more importantly, must not be trusted to distinguish a tracked
   * deletion from a directory that replaced it.
   *
   * @param {string} root
   * @param {string | null} on
   */
  async loadStageContext(root, on) {
    const [statusRes, worktreesRes, gitlinksRes] = await Promise.all([
      exec(
        "git",
        [...READ, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"],
        { cwd: root, on }
      ),
      exec("git", [...READ, "worktree", "list", "--porcelain"], { cwd: root, on }),
      exec("git", [...READ, "ls-files", "--stage", "-z"], { cwd: root, on }),
    ]);
    return {
      entries: parseStatusEntries(statusRes.code === 0 ? statusRes.stdout : ""),
      prefixes: linkedWorktreePrefixes(
        root,
        worktreesRes.code === 0 ? parseWorktreeList(worktreesRes.stdout) : []
      ),
      gitlinks: parseGitlinks(gitlinksRes.code === 0 ? gitlinksRes.stdout : ""),
    };
  }

  stageAll(cx) {
    if (!this.root || this.busy || this.stageAllPreparing) return;
    const root = this.root;
    const on = this.on ?? null;
    this.stageAllPreparing = true;
    cx.spawn(async (cx) => {
      try {
        const context = await this.loadStageContext(root, on);
        if (this.root !== root || (this.on ?? null) !== on || this.busy) return;
        const plan = stageAllPlan(context.entries, {
          linkedWorktreePrefixes: context.prefixes,
          gitlinks: context.gitlinks,
        });
        if (!plan.steps.length) {
          notify({ title: "Nothing to stage", body: "No stageable changes found.", level: "info" });
          return;
        }
        // Deletions use `git rm --cached`, additions use `git add --`;
        // both are explicit path chunks from the fresh status.
        this.runWorkingTreeSteps(plan.steps, { failTitle: "Stage all failed" }, cx);
      } catch (err) {
        notify({
          title: "Stage all failed",
          body: err instanceof Error ? err.message : String(err),
          level: "error",
        });
      } finally {
        this.stageAllPreparing = false;
        cx.notify();
      }
    });
  }

  unstageAll(cx) {
    this.runWorkingTreeSteps([unstageAllArgs(this.hasHead)], { failTitle: "Unstage all failed" }, cx);
  }

  /**
   * Reads the exact state Discard needs: full porcelain status (ignored files
   * included), nested worktrees, gitlinks and real HEAD paths.
   *
   * @param {string} root
   * @param {string | null} on
   */
  async loadDiscardContext(root, on) {
    const [statusRes, worktreesRes, gitlinksRes, headRes] = await Promise.all([
      exec(
        "git",
        [
          ...READ,
          "status",
          "--porcelain=v1",
          "-z",
          "--no-renames",
          "--untracked-files=all",
          "--ignored=matching",
        ],
        { cwd: root, on }
      ),
      exec("git", [...READ, "worktree", "list", "--porcelain"], { cwd: root, on }),
      exec("git", [...READ, "ls-files", "--stage", "-z"], { cwd: root, on }),
      exec("git", [...READ, "rev-parse", "--verify", "HEAD"], { cwd: root, on }),
    ]);
    const entries = parseStatusEntries(statusRes.code === 0 ? statusRes.stdout : "");
    const prefixes = linkedWorktreePrefixes(
      root,
      worktreesRes.code === 0 ? parseWorktreeList(worktreesRes.stdout) : []
    );
    const gitlinks = parseGitlinks(gitlinksRes.code === 0 ? gitlinksRes.stdout : "");
    const hasHead = headRes.code === 0;
    const changed = [...new Set(entries.filter((entry) => !entry.state.ignored).map((entry) => entry.path))];
    const headPaths = hasHead ? await this.loadHeadPaths(root, on, changed) : new Set();
    return { entries, prefixes, gitlinks, hasHead, headPaths };
  }

  /**
   * Resolves which changed paths exist in HEAD. Restoring AA/AU/UU conflicts
   * must use HEAD's real copy, never the porcelain letters, which describe
   * both merge parents.
   *
   * @param {string} root
   * @param {string | null} on
   * @param {string[]} paths
   * @returns {Promise<Set<string>>}
   */
  async loadHeadPaths(root, on, paths) {
    const headPaths = new Set();
    const unique = [...new Set(paths ?? [])].filter((path) => path && !path.endsWith("/"));
    for (let i = 0; i < unique.length; i += 100) {
      const chunk = unique.slice(i, i + 100);
      const r = await exec(
        "git",
        [...READ, "--literal-pathspecs", "ls-tree", "-r", "-z", "--name-only", "HEAD", "--", ...chunk],
        { cwd: root, on }
      );
      if (r.code !== 0) continue;
      for (const path of r.stdout.split("\0")) {
        if (path) headPaths.add(path);
      }
    }
    return headPaths;
  }

  /** Updates the Discard All dialog from a plan without touching Git or disk. */
  applyDiscardPlanCounts(dialog, plan) {
    dialog.plan = plan;
    dialog.fileCount = plan.counts.tracked + plan.counts.stagedNew + plan.counts.untracked + plan.counts.intent;
    dialog.trackedCount = plan.counts.tracked;
    dialog.stagedNewCount = plan.counts.stagedNew;
    dialog.newCount = plan.untracked.length;
    dialog.addedCount = plan.unstage.length;
    dialog.hasStaged =
      plan.restore.length > 0 || plan.unstage.length > 0 || plan.intent.length > 0;
    dialog.deletedCount = plan.delete.length;
  }

  /**
   * Checks one file's real HEAD copy before the per-file discard dialog says
   * whether it will restore or delete it.
   */
  prepareDiscardFile(cx) {
    const dialog = this.modalDialog;
    if (!dialog || dialog.type !== "discard-file" || !this.root) return;
    const root = this.root;
    const on = this.on;
    const file = dialog.file;
    cx.spawn(async (cx) => {
      let inHead = false;
      if (this.hasHead) {
        const r = await exec(
          "git",
          [...READ, "--literal-pathspecs", "ls-tree", "-r", "-z", "--name-only", "HEAD", "--", file.path],
          { cwd: root, on }
        );
        inHead = r.code === 0 && r.stdout.split("\0").includes(file.path);
      }
      if (this.modalDialog !== dialog) return;
      dialog.inHead = inHead;
      dialog.deletes = discardFileArgs(file.path, file.state, { inHead }).deletes;
      dialog.checking = false;
      cx.notify();
    });
  }

  /**
   * Builds the initial Discard All plan from the full status, HEAD, gitlinks
   * and nested worktrees. The plan is required before the button enables, so
   * collisions are known before the confirmation can run.
   */
  prepareDiscardAll(cx) {
    const dialog = this.modalDialog;
    if (!dialog || dialog.type !== "discard-all" || !this.root) return;
    const root = this.root;
    const on = this.on ?? null;
    // Bind the confirmation to the exact repository and machine it opened on.
    // submitModal refuses to run it after a space/repository switch.
    dialog.root = root;
    dialog.on = on;
    cx.spawn(async (cx) => {
      try {
        const context = await this.loadDiscardContext(root, on);
        if (this.modalDialog !== dialog) return;
        dialog.context = context;
        this.refreshDiscardAllPlan(dialog);
      } catch (err) {
        if (this.modalDialog === dialog) {
          dialog.error = err instanceof Error ? err.message : String(err);
        }
      } finally {
        if (this.modalDialog === dialog) {
          dialog.checking = false;
          cx.notify();
        }
      }
    });
  }

  /** Recomputes the plan when the untracked-deletion toggle changes. */
  refreshDiscardAllPlan(dialog = this.modalDialog) {
    if (!dialog || dialog.type !== "discard-all" || !dialog.context) return;
    const plan = discardAllPlan(dialog.context.entries, {
      hasHead: dialog.context.hasHead,
      headPaths: dialog.context.headPaths,
      linkedWorktreePrefixes: dialog.context.prefixes,
      gitlinks: dialog.context.gitlinks,
      deleteUntracked: dialog.deleteUntracked,
    });
    this.applyDiscardPlanCounts(dialog, plan);
    dialog.signature = plan.signature;
  }

  /** True when HEAD is already contained in its upstream, so amending it rewrites pushed history. */
  headIsPushed() {
    return Boolean(this.upstream) && this.hasHead && this.ahead === 0;
  }

  /** The current commit context, used to invalidate stale Amend responses. */
  commitContext() {
    return { root: this.root, on: this.on ?? null, hash: this.headHash ?? null };
  }

  /** The commit box presentation derived from the current state. */
  currentCommitBoxState() {
    return commitBoxState({
      busy: this.busy,
      amend: this.commitAmend,
      amendLoading: this.commitAmendLoading,
      amendTarget: this.commitAmendTarget,
      context: this.commitContext(),
      hasHead: this.hasHead,
      stagedCount: this.stagedCount,
      message: this.commitMessage,
    });
  }

  /**
   * Drops Amend when the checkout, machine or HEAD changed. The typed draft
   * comes back, so a repository switch never leaves HEAD's old message in the
   * box and never loses what the person typed.
   */
  syncCommitContext(root, on, hash) {
    if (this.commitAmend || this.commitAmendLoading) {
      // A load still in flight is bound to the HEAD seen when it started. A
      // later refresh for the same checkout/commit must not cancel it, but a
      // different repository, machine or HEAD must.
      const target = this.commitAmendTarget ?? this.commitAmendPending;
      const matches =
        target &&
        target.root === (root ?? null) &&
        target.on === (on ?? null) &&
        (target.hash ? target.hash === (hash ?? null) : true);
      if (!matches) {
        this.commitAmendToken = (this.commitAmendToken ?? 0) + 1;
        this.commitAmend = false;
        this.commitAmendLoading = false;
        this.commitAmendTarget = null;
        this.commitAmendPending = null;
        this.commitError = null;
        this.commitInput?.set_value(this.commitDraft);
        this.commitMessage = this.commitDraft;
      }
    }
    this.headHash = hash ?? null;
    this.commitAmendLoading = Boolean(this.commitAmendLoading && this.commitAmend);
  }

  resetCommitBox() {
    this.commitAmendToken = (this.commitAmendToken ?? 0) + 1;
    this.commitRequestToken = (this.commitRequestToken ?? 0) + 1;
    this.commitTyping = false;
    this.commitAmend = false;
    this.commitAmendLoading = false;
    this.commitAmendTarget = null;
    this.commitAmendPending = null;
    this.commitDraft = "";
    this.commitError = null;
    this.commitMessage = "";
    this.commitInput?.set_value("");
  }

  /** Amend on loads HEAD's message; amend off brings back the draft. */
  toggleCommitAmend(cx) {
    if (this.busy) return;
    if (this.commitAmend) {
      this.commitAmendToken = (this.commitAmendToken ?? 0) + 1;
      this.commitAmend = false;
      this.commitAmendLoading = false;
      this.commitAmendTarget = null;
      this.commitAmendPending = null;
      this.commitError = null;
      this.commitInput.set_value(this.commitDraft);
      this.commitMessage = this.commitDraft;
      cx.notify();
      return;
    }
    if (!this.hasHead || !this.root) return;
    const root = this.root;
    const on = this.on ?? null;
    const token = (this.commitAmendToken ?? 0) + 1;
    this.commitAmendToken = token;
    this.commitDraft = this.commitInput.value();
    this.commitAmend = true;
    this.commitAmendLoading = true;
    this.commitAmendTarget = null;
    this.commitAmendPending = { root, on, hash: this.headHash ?? null };
    this.commitError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      // Hash and message in one read so the loaded message is bound to the
      // exact commit the Amend will rewrite.
      const r = await exec("git", [...READ, "log", "-1", "--format=%H%x1f%B", "HEAD"], { cwd: root, on });
      if (
        token !== this.commitAmendToken ||
        !this.commitAmend ||
        this.root !== root ||
        (this.on ?? null) !== on
      ) {
        return;
      }
      if (r.code !== 0) {
        this.commitAmend = false;
        this.commitAmendLoading = false;
        this.commitAmendTarget = null;
        this.commitAmendPending = null;
        this.commitInput.set_value(this.commitDraft);
        this.commitMessage = this.commitDraft;
        this.commitError = (r.stderr || r.stdout).trim() || "Could not read the HEAD commit message";
        cx.notify();
        return;
      }
      const separator = r.stdout.indexOf("\x1f");
      const hash = separator >= 0 ? r.stdout.slice(0, separator).trim() : "";
      const message = (separator >= 0 ? r.stdout.slice(separator + 1) : r.stdout).replace(/\s+$/, "");
      if (!hash || (this.headHash && this.headHash !== hash)) {
        this.commitAmend = false;
        this.commitAmendLoading = false;
        this.commitAmendTarget = null;
        this.commitAmendPending = null;
        this.commitInput.set_value(this.commitDraft);
        this.commitMessage = this.commitDraft;
        this.commitError = "HEAD changed while loading the commit message. Turn Amend on again.";
        cx.notify();
        return;
      }
      this.commitAmendTarget = amendTarget(root, on, hash);
      this.commitAmendPending = null;
      this.commitAmendLoading = false;
      this.commitInput.set_value(message);
      this.commitMessage = message;
      cx.notify();
    });
  }

  /** Why the Commit button is disabled, or null when it can run. */
  commitBlocker() {
    return commitBoxState({
      busy: this.busy,
      amend: this.commitAmend,
      amendLoading: this.commitAmendLoading,
      amendTarget: this.commitAmendTarget,
      context: this.commitContext(),
      hasHead: this.hasHead,
      stagedCount: this.stagedCount,
      message: this.commitMessage,
    }).blocker;
  }

  /** Commits the staged changes (or amends the exact HEAD the box loaded). */
  commitChanges(cx) {
    const box = this.currentCommitBoxState();
    if (this.busy || !this.root || box.blocker) return;
    const root = this.root;
    const on = this.on ?? null;
    const amend = this.commitAmend;
    const target = this.commitAmendTarget;
    if (amend && !amendTargetMatches(target, this.commitContext())) return;
    const message = this.commitInput.value().trim();
    const token = (this.commitRequestToken ?? 0) + 1;
    this.commitRequestToken = token;
    this.busy = true;
    this.commitError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("git", [...NON_INTERACTIVE, ...commitArgs(message, amend)], { cwd: root, on });
        // A response for a checkout the person already left must not write
        // into the new repository's box.
        if (token !== this.commitRequestToken) return;
        if (r.code !== 0) {
          this.commitError = (r.stderr || r.stdout).trim().slice(0, 2000) || `git commit failed with code ${r.code}`;
          notify({ title: amend ? "Amend failed" : "Commit failed", body: this.commitError.slice(0, 300), level: "error" });
          return;
        }
        const head = await exec("git", [...READ, "log", "-1", "--format=%h%x1f%s", "HEAD"], { cwd: root, on });
        if (token !== this.commitRequestToken) return;
        const [shortHash, subject] = head.code === 0 ? head.stdout.trim().split("\x1f") : ["", message.split("\n")[0]];
        if (this.root === root && (this.on ?? null) === on) {
          this.resetCommitBox();
          // A clean tree removes the commit box, and its blur never arrives.
          this.handle.focus();
        }
        notify({
          title: amend ? "Commit amended" : "Committed",
          body: shortHash ? `${shortHash} ${subject}` : subject,
          level: "success",
        });
        this.refresh(cx);
      } catch (err) {
        if (token === this.commitRequestToken) {
          this.commitError = err instanceof Error ? err.message : String(err);
        }
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  handleKeyDown(e, cx) {
    if (e.key === "escape") {
      if (this.modalDialog) {
        this.closeModal(cx);
        return;
      }
      if (this.contextMenu) {
        this.closeContextMenu(cx);
        return;
      }
      if (this.branchDropdownOpen) {
        this.branchDropdownOpen = false;
        cx.notify();
        return;
      }
      if (this.typing || this.commitTyping) {
        this.typing = false;
        this.commitTyping = false;
        this.handle.focus();
        cx.notify();
        return;
      }
      if (this.selectedFile) {
        this.selectedFile = null;
        cx.notify();
        return;
      }
      if (this.selectedCommit) {
        this.clearSelection(cx);
        return;
      }
    }

    if (e.key === "enter") {
      if (this.modalDialog) {
        this.submitModal(cx);
        return;
      }
    }

    if (this.modalDialog) return;
    // Letters and arrows belong to the commit message while it is focused.
    if (this.commitTyping) return;

    if (e.key === "r" && !this.typing) {
      this.refresh(cx, { remoteTags: true, manual: true });
      return;
    }

    if (e.key === "b" && !this.typing) {
      this.setBranchFilter(this.branchFilter === "all" ? "current" : "all", cx);
      return;
    }

    const isDown = e.key === "down" || (!this.typing && e.key === "j");
    const isUp = e.key === "up" || (!this.typing && e.key === "k");

    if (isDown || isUp) {
      const visible = this.getVisibleItems();
      if (!visible.length) return;

      let currentIndex = -1;
      if (this.selectedCommit) {
        currentIndex = visible.findIndex((item) =>
          item.isWorkingTree
            ? this.selectedCommit?.isWorkingTree
            : item.hash === this.selectedCommit?.hash
        );
      }

      let nextIndex = currentIndex;
      if (isDown) {
        nextIndex = currentIndex + 1 < visible.length ? currentIndex + 1 : 0;
      } else if (isUp) {
        nextIndex = currentIndex - 1 >= 0 ? currentIndex - 1 : visible.length - 1;
      }

      const nextItem = visible[nextIndex];
      if (nextItem) {
        if (nextItem.isWorkingTree) {
          this.selectWorkingTree(cx);
        } else {
          this.selectCommit(nextItem, cx);
        }
      }
    }
  }

  loadMoreCommits(cx) {
    this.commitLimit += 100;
    if (this.root && !this.loading) {
      this.loadBranchCommits(cx);
    } else {
      this.refresh(cx);
    }
  }

  // --- Rendering Helpers ---

  renderWorkingTreeLanes(t) {
    const laneWidth = 16;
    const height = 30;
    const centerY = 15;
    const startX = 12;
    const wtColor = color(t.working || t.ansi3 || t.accent);

    const elements = [
      div()
        .id("wt-lane-line")
        .absolute()
        .left(startX - 1)
        .top(centerY)
        .w(2)
        .h(height - centerY)
        .bg(wtColor),
      div()
        .id("wt-node")
        .absolute()
        .left(startX - 4)
        .top(centerY - 4)
        .size(8)
        .rounded_full()
        .bg(wtColor)
        .border_1()
        .border_color(color(t.background)),
    ];

    const totalGraphWidth = startX + (this.maxLane + 1) * laneWidth + 12;
    return div().relative().w(totalGraphWidth).h(height).flex_none().children(elements);
  }

  renderGraphLanes(commit, t) {
    const laneWidth = 16;
    const height = 30;
    const centerY = 15;
    const startX = 12;
    const strokeW = 2;
    const totalGraphWidth = Math.max(64, startX + (this.maxLane + 1) * laneWidth + 12);
    const elements = [];
    const laneX = (lane) => startX + lane * laneWidth;
    const laneColor = (idx) => color(getLaneColor(idx, t));
    const wtColor = color(t.working || t.ansi3 || t.accent);
    const stashColor = color(t.ansi3 || t.accent);

    // Every edge runs node-row center to node-row center as one smooth S-curve
    // (vertical at both ends), split across the two rows it crosses: the upper
    // half is drawn in the row it leaves, the lower half in the row it enters.
    // Curves are rendered via PathBuilder with cubic Bezier curves for smooth,
    // anti-aliased detours.
    const edge = (id, e, half) => {
      const c = e.fromWorkingTree ? wtColor : laneColor(e.colorIdx);
      const x1 = laneX(e.from);
      const x2 = laneX(e.to);
      const dx = x2 - x1;

      // Row-local y range and the matching span of the full curve (0..1).
      const y0 = half === "down" ? centerY : 0;
      const y1 = half === "down" ? height : centerY;

      if (dx === 0 && !e.fromWorkingTree) {
        return [
          div()
            .id(id)
            .absolute()
            .left(x1 - strokeW / 2)
            .top(y0)
            .w(strokeW)
            .h(y1 - y0)
            .bg(c),
        ];
      }

      const builder = PathBuilder.stroke(strokeW);
      if (e.fromWorkingTree) {
        builder.dash_array([3, 2]);
      }

      if (dx === 0) {
        builder.move_to(x1, y0).line_to(x1, y1);
      } else if (half === "down") {
        builder.move_to(x1, 15).cubic_bezier_to(
          x1 + 0.5 * dx, 30,
          x1, 22.5,
          x1 + 0.25 * dx, 26.25
        );
      } else {
        builder.move_to(x1 + 0.5 * dx, 0).cubic_bezier_to(
          x2, 15,
          x1 + 0.75 * dx, 3.75,
          x2, 7.5
        );
      }

      return [
        window.paint_path(builder.build(), c)
          .id(id)
          .absolute()
          .left(0)
          .top(0)
          .w(totalGraphWidth)
          .h(height),
      ];
    };

    (commit.edgesUp || []).forEach((e, i) => {
      elements.push(...edge(`up-${commit.hash}-${i}`, e, "up"));
    });
    (commit.edgesDown || []).forEach((e, i) => {
      elements.push(...edge(`down-${commit.hash}-${i}`, e, "down"));
    });

    const myColor = commit.isWorkingTree
      ? wtColor
      : commit.isStash
      ? stashColor
      : laneColor(commit.colorIdx ?? commit.lane);
    const cx0 = laneX(commit.lane);

    // Parents outside the loaded view: a fading stub to the row bottom.
    commit.parentConnections.forEach((conn, idx) => {
      if (!conn.terminated) return;
      elements.push(
        div()
          .id(`term-${commit.hash}-${idx}`)
          .absolute()
          .left(cx0 - strokeW / 2)
          .top(centerY)
          .w(strokeW)
          .h(height - centerY)
          .bg(myColor)
          .opacity(0.5)
      );
    });

    // Node: a solid dot; the working tree is a hollow ring; HEAD adds a halo.
    const node = (size) =>
      div()
        .id(`node-${commit.hash}`)
        .absolute()
        .left(cx0 - size / 2)
        .top(centerY - size / 2)
        .size(size)
        .rounded_full();
    if (commit.isStash) {
      elements.push(node(9).rounded(2).bg(color(t.background)).border_2().border_color(stashColor));
    } else if (commit.isWorkingTree) {
      elements.push(node(11).bg(color(t.background)).border_2().border_color(wtColor));
    } else {
      if (commit.isHead) {
        elements.push(
          div()
            .id(`head-ring-${commit.hash}`)
            .absolute()
            .left(cx0 - 8)
            .top(centerY - 8)
            .size(16)
            .rounded_full()
            .border_2()
            .border_color(myColor)
        );
      }
      elements.push(node(10).bg(myColor));
    }

    return div().relative().w(totalGraphWidth).h(height).flex_none().children(elements);
  }

  renderWorkingTreeRow(item, t, isCompact, cx) {
    const isSelected = this.selectedCommit?.isWorkingTree;
    let totalAdd = 0,
      totalDel = 0;
    for (const f of this.workingTreeFiles) {
      totalAdd += f.add || 0;
      totalDel += f.del || 0;
    }
    const count = this.workingTreeFiles.length;

    return h_flex()
      .id("commit-working-tree")
      .relative()
      .w_full()
      .h(30)
      .flex_none()
      .items_center()
      .cursor_pointer()
      .when(isSelected, (e) => e.bg(color(t.selected)))
      .hover((s) => s.bg(color(isSelected ? t.selected : t.hover)))
      .child(
        div()
          .id("wt-row-separator")
          .absolute()
          .left(0)
          .right(0)
          .bottom(0)
          .h(1)
          .bg(color(t.border))
      )
      .child(this.renderGraphLanes(item, t))
      .child(div().id("wt-graph-divider").w(1).h_full().flex_none().bg(color(t.border)))
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .items_center()
          .gap(10)
          .pr(10)
          .child(
            div()
              .id("wt-badge")
              .tooltip("Working Tree (WIP)")
              .px(5)
              .py(1)
              .rounded(4)
              .bg(color((t.ansi3 || t.accent) + "26"))
              .border_1()
              .border_color(color((t.ansi3 || t.accent) + "77"))
              .text_color(color(t.ansi3 || t.accent))
              .text_size(10)
              .font_semibold()
              .child("WIP")
          )
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(12)
              .font_medium()
              .text_color(color(t.foreground))
              .child(`Working Tree · ${count} uncommitted file${count === 1 ? "" : "s"}`)
          )
          .when(totalAdd > 0, (e) =>
            e.child(div().text_size(10).font_semibold().text_color(color(t.ansi2)).child(`+${totalAdd}`))
          )
          .when(totalDel > 0, (e) =>
            e.child(div().text_size(10).font_semibold().text_color(color(t.ansi1)).child(`−${totalDel}`))
          )
          .child(div().w(56).flex_none().pl(4).truncate().text_size(11).text_color(color(t.muted)).child("now"))
          .when(!isCompact, (e) =>
            e.child(
              div().w(130).flex_none().truncate().text_size(11).text_color(color(t.muted)).child("Local Workspace")
            )
          )
          .when(!isCompact, (e) =>
            e.child(
              div()
                .w(70)
                .flex_none()
                .text_center()
                .text_size(11)
                .font_family(String(settings().font_family ?? "JetBrains Mono"))
                .text_color(color(t.dim))
                .child("Unsaved")
            )
          )
      );
  }

  /** One saved stash, rendered as a standalone row above the working tree. */
  renderStashRow(item, t, isCompact, cx) {
    const isSelected = this.selectedCommit?.hash === item.hash && !this.selectedCommit.isWorkingTree;
    const base = item.baseHash ? item.baseHash.slice(0, 7) : null;
    const showBase = Boolean(base && !item.subject.includes(base));

    return h_flex()
      .id(`commit-stash-${item.hash}`)
      .relative()
      .w_full()
      .h(30)
      .flex_none()
      .items_center()
      .cursor_pointer()
      .when(isSelected, (e) => e.bg(color(t.selected)))
      .when(!isSelected, (e) => e.bg(color((t.ansi3 || t.accent) + "0d")))
      .hover((s) => s.bg(color(isSelected ? t.selected : t.hover)))
      .child(
        div()
          .id(`stash-row-separator-${item.hash}`)
          .absolute()
          .left(0)
          .right(0)
          .bottom(0)
          .h(1)
          .bg(color(t.border))
      )
      .child(this.renderGraphLanes(item, t))
      .child(div().id("stash-graph-divider").w(1).h_full().flex_none().bg(color(t.border)))
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .items_center()
          .gap(10)
          .pr(10)
          .child(
            h_flex()
              .id(`stash-badge-${item.hash}`)
              .tooltip(item.stashRef)
              .gap(4)
              .items_center()
              .px(5)
              .py(1)
              .rounded(4)
              .bg(color((t.ansi3 || t.accent) + "26"))
              .border_1()
              .border_color(color((t.ansi3 || t.accent) + "77"))
              .child(svg("mods/git-graph/icons/stash.svg").size(9).text_color(color(t.ansi3 || t.accent)))
              .child(
                div()
                  .text_color(color(t.ansi3 || t.accent))
                  .text_size(10)
                  .font_semibold()
                  .child(item.stashRef)
              )
          )
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(12)
              .font_medium()
              .text_color(color(t.foreground))
              .child(item.subject)
          )
          .when(showBase, (e) =>
            e.child(div().flex_none().text_size(9).text_color(color(t.muted)).child(`on ${base}`))
          )
          .child(
            div()
              .w(56)
              .flex_none()
              .pl(4)
              .truncate()
              .text_size(11)
              .text_color(color(t.muted))
              .child(formatRelativeTime(item.timestamp))
          )
          .when(!isCompact, (e) =>
            e.child(
              div()
                .w(130)
                .flex_none()
                .truncate()
                .text_size(11)
                .text_color(color(t.muted))
                .child(item.author)
            )
          )
          .when(!isCompact, (e) =>
            e.child(
              div()
                .w(70)
                .flex_none()
                .text_center()
                .text_size(11)
                .font_family(String(settings().font_family ?? "JetBrains Mono"))
                .text_color(color(t.dim))
                .child(item.shortHash)
            )
          )
      );
  }

  renderCommitRow(commit, t, isCompact, cx) {
    const isSelected = this.selectedCommit?.hash === commit.hash && !this.selectedCommit.isWorkingTree;
    // The selected branch's badge always comes first, so the "+N" cap below
    // can never hide the very branch the graph is filtered to.
    const displayRefs = prioritizeDisplayRefs(
      commit.displayRefs || resolveDisplayRefs(commit.refs || []),
      this.branchFilter
    );

    // Q5 & Q1: Cap badges to max 2 + "+N" chip if > 3 (or > 2 in compact)
    const maxVisibleRefs = isCompact ? 2 : 3;
    let visibleRefs = displayRefs;
    let extraRefCount = 0;
    if (displayRefs.length > maxVisibleRefs) {
      visibleRefs = displayRefs.slice(0, 2);
      extraRefCount = displayRefs.length - 2;
    }

    commit._badgeBoxes = [];
    const laneWidth = 16;
    const startX = 12;
    const graphWidth = Math.max(64, startX + (this.maxLane + 1) * laneWidth + 12);
    // The graph column is closed by a 1px rule; badges start after it.
    let curX = graphWidth + 1;

    const charWidth = (str) => {
      let w = 0;
      for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if ("ijl|!':.,; -_".includes(ch)) w += 3.2;
        else if ("frt".includes(ch)) w += 4.0;
        else if ("mwMW@".includes(ch)) w += 7.8;
        else if (ch >= "A" && ch <= "Z") w += 6.2;
        else if (ch >= "0" && ch <= "9") w += 5.5;
        else w += 5.2;
      }
      return Math.ceil(w);
    };

    // Badges are laid out at an accurate estimated width so the hit boxes recorded
    // in `_badgeBoxes` match the painted boxes exactly, without lopsided padding.
    const badgeWidth = (ref) => {
      const maxBadgeW = isCompact ? 118 : 190;
      if (ref.kind === "head") return 46;
      const textWidth = charWidth(ref.text);
      if (ref.pairedRemote) {
        const remoteW = charWidth(ref.pairedRemote.text.split("/")[0] || "");
        return Math.min(maxBadgeW, 37 + textWidth + remoteW);
      }
      if (ref.kind === "tag") {
        const remoteLabel = this.tagRemoteLabel(ref.text);
        if (remoteLabel) return Math.min(maxBadgeW, 37 + textWidth + charWidth(remoteLabel));
      }
      return Math.min(maxBadgeW, 28 + textWidth);
    };

    const renderedBadges = visibleRefs.map((ref, idx) => {
      const badgeW = badgeWidth(ref);
      const tagRemotes = ref.kind === "tag" ? this.tagRemotes(ref.text) : [];
      const tagRemote = ref.kind === "tag" ? this.tagRemoteLabel(ref.text) : "";
      const tip = tagRemotes.length
        ? `${badgeTooltip(ref)} · on ${tagRemotes.join(", ")}`
        : badgeTooltip(ref);

      // Combined pills store two hit boxes (branch and remote) so clicking
      // either side still filters to that ref.
      if (ref.pairedRemote) {
        const branchW = charWidth(ref.text);
        const splitAt = Math.max(12, Math.min(badgeW - 2, 23 + branchW));
        commit._badgeBoxes.push({ ref, xStart: curX, xEnd: curX + splitAt });
        commit._badgeBoxes.push({ ref: ref.pairedRemote, xStart: curX + splitAt, xEnd: curX + badgeW });
      } else {
        commit._badgeBoxes.push({ ref, xStart: curX, xEnd: curX + badgeW });
      }
      curX += badgeW + 5;

      if (ref.kind === "head") {
        return h_flex()
          .id(`ref-head-${commit.hash}-${idx}`)
          .w(badgeW)
          .tooltip(badgeTooltip(ref))
          .flex_none()
          .gap(4)
          .items_center()
          .px(6)
          .py(1.5)
          .rounded(5)
          .bg(color(t.accent))
          .text_color(color(t.accent_foreground))
          .text_size(10)
          .font_semibold()
          .overflow_hidden()
          .child(svg("mods/git-graph/icons/check.svg").size(10).flex_none())
          .child(div().min_w(0).truncate().child("HEAD"));
      }

      const isTag = ref.kind === "tag";
      const isRemote = ref.kind === "remote";
      // A branch checked out in a linked worktree gets its own colour (ansi6),
      // distinct from local (ansi4), tag (ansi3) and remote (ansi5).
      const isWorktree = Boolean(ref.isWorktree);
      const bColor = isTag ? t.ansi3 : isRemote ? t.ansi5 : isWorktree ? t.ansi6 : t.ansi4;
      const isFilteredThis = this.branchFilter === ref.text;
      const fg = isFilteredThis ? t.background : bColor;

      // Local branch + its remote: one neon pill, [⎇ main | origin].
      if (ref.pairedRemote) {
        const remoteName = ref.pairedRemote.text.split("/")[0] || ref.pairedRemote.text;
        const head = Boolean(ref.isHead);
        const remoteFiltered = this.branchFilter === ref.pairedRemote.text;

        return h_flex()
          .id(`ref-pair-${commit.hash}-${idx}-${ref.text}`)
          .w(badgeW)
          .tooltip(badgeTooltip(ref))
          .flex_none()
          .gap(4)
          .items_center()
          .px(6)
          .py(1.5)
          .rounded(5)
          .bg(color(bColor + "26"))
          .border_1()
          .border_color(color(bColor + "77"))
          .text_color(color(bColor))
          .text_size(10)
          .overflow_hidden()
          .child(
            svg(`mods/git-graph/icons/${head ? "check" : isWorktree ? "worktree" : "branch"}.svg`)
              .size(10)
              .flex_none()
          )
          .child(div().min_w(0).truncate().font_medium().child(ref.text))
          .child(div().w(1).h(9).flex_none().bg(color(bColor + "66")))
          .child(
            div()
              .flex_none()
              .text_color(color(remoteFiltered ? bColor : bColor + "b3"))
              .child(remoteName)
          );
      }

      return h_flex()
        .id(`ref-${ref.kind}-${commit.hash}-${idx}-${ref.text}`)
        .w(badgeW)
        .tooltip(tip)
        .flex_none()
        .gap(4)
        .items_center()
        .px(6)
        .py(1.5)
        .rounded(5)
        .bg(color(isFilteredThis ? bColor : bColor + "26"))
        .border_1()
        .border_color(color(bColor + "77"))
        .text_color(color(fg))
        .text_size(10)
        .overflow_hidden()
        .child(
          svg(`mods/git-graph/icons/${isTag ? "tag" : ref.isHead ? "check" : isWorktree ? "worktree" : "branch"}.svg`)
            .size(10)
            .flex_none()
        )
        .child(div().min_w(0).truncate().child(ref.text))
        .when(Boolean(tagRemote), (e) =>
          e
            .child(div().w(1).h(9).flex_none().bg(color(bColor + "66")))
            .child(div().flex_none().text_color(color(bColor + "b3")).child(tagRemote))
        );
    });

    if (extraRefCount > 0) {
      const extraW = Math.min(60, 20 + String(extraRefCount).length * 7);
      commit._badgeBoxes.push({
        ref: { kind: "extra", text: `+${extraRefCount}` },
        xStart: curX,
        xEnd: curX + extraW,
      });
      curX += extraW + 5;

      const extraRefs = displayRefs.slice(2);
      const extraTip = extraRefsTooltip(extraRefs);

      renderedBadges.push(
        div()
          .id(`ref-extra-${commit.hash}`)
          .w(extraW)
          .tooltip(extraTip)
          .flex_none()
          .overflow_hidden()
          .text_center()
          .px(4)
          .py(1)
          .rounded(4)
          .bg(color(t.raised))
          .border_1()
          .border_color(color(t.border))
          .text_color(color(t.dim))
          .text_size(9)
          .font_semibold()
          .truncate()
          .child(`+${extraRefCount}`)
      );
    }

    return h_flex()
      .id(`commit-${commit.hash}`)
      .relative()
      .w_full()
      .h(30)
      .flex_none()
      .items_center()
      .cursor_pointer()
      .when(isSelected, (e) => e.bg(color(t.selected)))
      .hover((s) => s.bg(color(isSelected ? t.selected : t.hover)))
      .child(
        div()
          .id(`row-separator-${commit.hash}`)
          .absolute()
          .left(0)
          .right(0)
          .bottom(0)
          .h(1)
          .bg(color(t.border))
      )
      .child(this.renderGraphLanes(commit, t))
      .child(div().id(`graph-divider-${commit.hash}`).w(1).h_full().flex_none().bg(color(t.border)))
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .items_center()
          .gap(10)
          .pr(10)
          // Ref Badges with Vector Icons and stable IDs
          .when(renderedBadges.length > 0, (e) =>
            e.child(
              h_flex()
                .id(`ref-badges-group-${commit.hash}`)
                .max_w(isCompact ? 150 : 300)
                .flex_shrink(1)
                .overflow_hidden()
                .items_center()
                .gap(5)
                .children(renderedBadges)
            )
          )
          // Merge Commit icon indicator
          .when(commit.parents.length > 1, (e) =>
            e.child(
              div()
                .id(`merge-icon-${commit.hash}`)
                .flex_none()
                .text_color(color(t.muted))
                .child(svg("mods/git-graph/icons/merge.svg").size(12))
            )
          )
          // Commit Subject
          .child(
            div()
              .id(`subject-${commit.hash}`)
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(12)
              .text_color(color(isWipCommit(commit.subject) ? t.muted : t.foreground))
              .when(isWipCommit(commit.subject), (e) => e.italic().tooltip("Work-in-progress snapshot"))
              .child(commit.subject)
          )
          // Relative Date
          .child(
            div()
              .w(56)
              .flex_none()
              .pl(4)
              .truncate()
              .text_size(11)
              .text_color(color(t.muted))
              .child(formatRelativeTime(commit.timestamp, true))
          )
          // Author
          .when(!isCompact, (e) =>
            e.child(
              div().w(130).flex_none().truncate().text_size(11).text_color(color(t.muted)).child(commit.author)
            )
          )
          // Commit SHA
          .when(!isCompact, (e) =>
            e.child(
              div()
                .w(70)
                .flex_none()
                .text_center()
                .text_size(11)
                .font_family(String(settings().font_family ?? "JetBrains Mono"))
                .text_color(color(t.dim))
                .child(commit.shortHash)
            )
          )
      );
  }

  /** Every directory path in a built file tree, for the collapse-all header. */
  allFolderPaths(node, paths = []) {
    for (const child of node.children.values()) {
      if (child.isDir) {
        paths.push(child.path);
        this.allFolderPaths(child, paths);
      }
    }
    return paths;
  }

  /** Collapse every folder, or expand them all when they are already collapsed. */
  toggleAllFolders(folderPaths, allCollapsed, cx) {
    this.collapsedFolders = allCollapsed ? new Set() : new Set(folderPaths);
    this.treeCacheVersion++;
    cx.notify();
  }

  /** Vertical guide lines for one tree row, one per ancestor level. */
  treeIndentGuides(depth, t) {
    return Array.from({ length: depth }, () =>
      div()
        .w(14)
        .h_full()
        .flex_none()
        .border_l(1)
        .border_color(color(t.border))
        .opacity(0.7)
    );
  }

  /**
   * Hover action that opens one changed file in the file-editor mod. The slot
   * always occupies its width, so revealing it does not shift the file name.
   * Without the mod it stays visibly disabled and explains what to install in
   * both its tooltip and a click toast.
   */
  renderOpenFileButton(path, t, cx, revealed, key = path) {
    const available = this.fileEditorAvailable === true;
    return h_flex()
      .id(`open-file-${key}`)
      .flex_none()
      .p(3)
      .rounded(4)
      .opacity(revealed ? (available ? 1 : 0.45) : 0)
      .when(available, (e) =>
        e
          .cursor_pointer()
          .hover((s) => s.bg(color(this.selectedFile === path ? t.hover : t.selected)))
          .text_color(color(t.accent))
      )
      .when(!available, (e) => e.cursor_not_allowed().text_color(color(t.dim)))
      .tooltip(available ? "Open in file editor" : FILE_EDITOR_INSTALL_HINT)
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.openFileInEditor(path, cx);
      })
      .child(svg("mods/git-graph/icons/open-file.svg").size(12));
  }

  /**
   * Hover action that stages or unstages one working-tree file. A Changes row
   * shows + and a Staged Changes row shows −, so the same slot always moves the
   * file between the two groups. The slot occupies its width even when hidden,
   * so revealing it does not shift the file name.
   */
  renderStageToggleButton(row, t, cx, revealed, group, key) {
    const staged = group === "staged";
    const path = row.path;
    const file = { ...row.file, path };
    const tip = staged
      ? "Unstage changes"
      : row.file?.state?.conflict
      ? "Stage changes (marks the conflict as resolved)"
      : "Stage changes";
    return h_flex()
      .id(`stage-toggle-${key}`)
      .flex_none()
      .p(3)
      .rounded(4)
      .opacity(revealed ? 1 : 0)
      .cursor_pointer()
      .hover((s) => s.bg(color(this.selectedFile === path ? t.hover : t.selected)))
      .text_color(color(staged ? t.muted : t.ansi2))
      .tooltip(tip)
      .on_click((_e, cx) => {
        // The row's own click would open the diff; the button only moves the file.
        cx.stop_propagation();
        if (staged) this.unstageFile(file, cx);
        else this.stageFile(file, cx);
      })
      .child(svg(staged ? "mods/git-graph/icons/minus.svg" : "mods/git-graph/icons/plus.svg").size(12));
  }

  /**
   * One VS Code-style folder or file row in the changes tree. `group` keeps
   * ids, hover and folder collapse apart when a path is listed under both
   * Staged Changes and Changes. When `virtual` is true (rendered inside
   * `uniform_list`), event handlers and inline action buttons are omitted so
   * the list's `on_item_click` / `on_item_secondary_click` own interaction.
   */
  renderTreeRow(row, t, cx, group = null, { virtual = false } = {}) {
    const key = group ? `${group}:${row.path}` : row.path;
    const isFileSelected = !row.isDir && this.selectedFile === row.path;
    const iconPath = row.isDir ? FOLDER_ICON_PATH : fileIconPath(row.name, isLightColor(t.background));
    const status = row.status || "M";
    const diffable = row.isDir || isDiffable(row.path, row.file);
    const notDiffable = row.file?.nestedRepo ? "Nested repository (not diffable)" : "Binary file (not diffable)";
    const tip = row.isDir
      ? `${row.path}\n${row.add} added · ${row.del} removed\nClick to ${row.isExpanded ? "collapse" : "expand"}`
      : diffable
      ? `${row.path}\n${statusLabel(status)} · ${row.add} added · ${row.del} removed\nClick to open the diff`
      : `${row.path}\n${statusLabel(status)} · ${notDiffable}`;

    return h_flex()
      .id(`${row.isDir ? "dir" : "file"}-${key}`)
      .h(24)
      .flex_none()
      .w_full()
      .pl(6)
      .pr(8)
      .items_center()
      .when(isFileSelected, (e) => e.bg(color(t.selected)))
      .hover((s) => s.bg(color(isFileSelected ? t.selected : t.hover)))
      .when(!this.contextMenu, (e) => e.tooltip(tip))
      .cursor_pointer()
      .when(!virtual, (e) =>
        e
          .on_hover((hovered, cx) => {
            if (hovered) {
              if (this.hoveredFilePath !== key) {
                this.hoveredFilePath = key;
                cx.notify();
              }
            } else if (this.hoveredFilePath === key) {
              this.hoveredFilePath = null;
              cx.notify();
            }
          })
          .on_click((_e, cx) => {
            if (row.isDir) this.toggleFolder(key, cx);
            else if (diffable) {
              this.openDiffTab(row.path, cx, {
                side: group === "staged" ? "staged" : group === "changes" ? "unstaged" : null,
              });
            } else {
              this.selectedFile = row.path;
              cx.notify();
            }
          })
          .when(!row.isDir, (el) =>
            el.on_mouse_down("right", (event, cx) => {
              this.openFileContextMenu(row, event, cx);
            })
          )
      )
      .children(this.treeIndentGuides(row.depth, t))
      .child(
        div()
          .w(16)
          .h_full()
          .flex_none()
          .flex()
          .items_center()
          .justify_center()
          .when(row.isDir, (e) =>
            e.child(
              svg(
                row.isExpanded
                  ? "mods/git-graph/icons/chevron-down.svg"
                  : "mods/git-graph/icons/chevron-right.svg"
              )
                .size(11)
                .text_color(color(t.dim))
            )
          )
      )
      .child(image(iconPath).size(14).flex_none())
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .items_center()
          .gap(3)
          .child(
            div()
              .min_w(0)
              .flex_shrink(1)
              .pl(4)
              .truncate()
              .text_size(11)
              .when(row.isDir, (e) => e.font_medium())
              .text_color(color(t.foreground))
              .child(row.name)
          )
          .when(
            !virtual &&
              Boolean(this.selectedCommit?.isWorkingTree) &&
              !row.isDir &&
              Boolean(row.file?.state) &&
              !row.file?.nestedRepo,
            (e) =>
              e.child(
                this.renderStageToggleButton(row, t, cx, this.hoveredFilePath === key, group, key)
              )
          )
          .when(!virtual && !row.isDir && !row.file?.nestedRepo, (e) =>
            e.child(this.renderOpenFileButton(row.path, t, cx, this.hoveredFilePath === key, key))
          )
          // Keep the status letter and line counts right-aligned even though the
          // open-file button now hugs the file name instead of floating right.
          .child(div().flex_1().min_w(0))
      )
      .when(!row.isDir, (e) =>
        e.child(
          div()
            .w(16)
            .flex_none()
            .text_center()
            .font_semibold()
            .text_size(10)
            .text_color(color(getStatusColor(status, t)))
            .child(status)
        )
      )
      .when(row.isDir, (e) =>
        e.child(
          div()
            .w(16)
            .flex_none()
            .flex()
            .items_center()
            .justify_center()
            .child(div().w(4).h(4).rounded_full().bg(color(t.muted)).opacity(0.8))
        )
      )
      // VS Code-style line counts: green additions, red deletions.
      .when(!row.isDir && (row.add > 0 || row.del > 0), (e) =>
        e.child(
          h_flex()
            .flex_none()
            .gap(4)
            .items_center()
            .pl(6)
            .when(row.add > 0, (r) =>
              r.child(
                div()
                  .text_size(10)
                  .font_medium()
                  .text_color(color(t.ansi2))
                  .child(`+${row.add}`)
              )
            )
            .when(row.del > 0, (r) =>
              r.child(
                div()
                  .text_size(10)
                  .font_medium()
                  .text_color(color(t.ansi1))
                  .child(`−${row.del}`)
              )
            )
        )
      );
  }

  /**
   * The working tree's files split like VS Code's Source Control view: a
   * Staged Changes group (index vs HEAD) above a Changes group (working tree
   * vs index, plus untracked files). A partly staged file is listed in both,
   * each with that side's status letter and line counts.
   */
  workingTreeGroups() {
    const staged = [];
    const changes = [];
    for (const f of this.workingTreeFiles) {
      const state = f.state;
      if (!state) continue;
      if (state.staged) {
        staged.push({ ...f, group: "staged", status: state.indexStatus, add: f.stagedAdd, del: f.stagedDel });
      }
      if (state.unstaged) {
        const counts = state.fresh || state.conflict ? {} : { add: f.unstagedAdd, del: f.unstagedDel };
        changes.push({ ...f, group: "changes", status: state.worktreeStatus, ...counts });
      }
    }
    return [
      { id: "staged", label: "Staged Changes", files: staged },
      { id: "changes", label: "Changes", files: changes },
    ].filter((g) => g.files.length > 0);
  }

  /**
   * Memoizes the flattened working-tree groups and virtual item list so typing
   * in the commit box or hovering does not rebuild a 1,000-file tree every frame.
   */
  getWorkingTreeData() {
    const c = this._treeCache;
    if (c && c.kind === "wt" && c.files === this.workingTreeFiles && c.version === this.treeCacheVersion) {
      return c;
    }
    const groups = this.workingTreeGroups();
    const { groupRows, items } = buildVirtualWorkingTreeItems(
      groups,
      this.collapsedGroups,
      this.collapsedFolders
    );
    const itemByKey = new Map(items.map((it) => [it.key, it]));
    const next = {
      kind: "wt",
      files: this.workingTreeFiles,
      version: this.treeCacheVersion,
      groups,
      groupRows,
      items,
      itemByKey,
    };
    this._treeCache = next;
    return next;
  }

  /**
   * Memoizes the flattened commit/stash file tree across unrelated re-renders.
   */
  getCommitTreeData() {
    const c = this._treeCache;
    if (c && c.kind === "commit" && c.files === this.commitFiles && c.version === this.treeCacheVersion) {
      return c;
    }
    const tree = buildFileTree(this.commitFiles);
    const rows = flattenFileTree(tree, 0, this.collapsedFolders, []);
    const folderPaths = this.allFolderPaths(tree);
    const allCollapsed = folderPaths.length > 0 && folderPaths.every((p) => this.collapsedFolders.has(p));
    const add = this.commitFiles.reduce((n, f) => n + (f.add || 0), 0);
    const del = this.commitFiles.reduce((n, f) => n + (f.del || 0), 0);
    const items = buildVirtualCommitTreeItems(rows);
    const itemByKey = new Map(items.map((it) => [it.key, it]));
    const next = {
      kind: "commit",
      files: this.commitFiles,
      version: this.treeCacheVersion,
      rows,
      folderPaths,
      allCollapsed,
      add,
      del,
      items,
      itemByKey,
    };
    this._treeCache = next;
    return next;
  }

  renderWorkingTreeGroupHeader(group, open, t, cx, { virtual = false } = {}) {
    const count = group.files.length;
    return h_flex()
      .id(`tree-group-header-${group.id}`)
      .h(24)
      .flex_none()
      .w_full()
      .px(8)
      .gap(6)
      .items_center()
      .bg(color(t.raised))
      .border_b(1)
      .border_color(color(t.border))
      .cursor_pointer()
      .hover((s) => s.bg(color(t.hover)))
      .tooltip(
        group.id === "staged"
          ? `${count} file${count === 1 ? "" : "s"} staged for the next commit\nClick to ${open ? "collapse" : "expand"}`
          : `${count} file${count === 1 ? "" : "s"} with unstaged changes\nClick to ${open ? "collapse" : "expand"}`
      )
      .when(!virtual, (e) =>
        e.on_click((_e, cx) => {
          if (open) this.collapsedGroups.add(group.id);
          else this.collapsedGroups.delete(group.id);
          this.treeCacheVersion++;
          cx.notify();
        })
      )
      .child(
        svg(open ? "mods/git-graph/icons/chevron-down.svg" : "mods/git-graph/icons/chevron-right.svg")
          .size(10)
          .flex_none()
          .text_color(color(t.dim))
      )
      .child(div().text_size(11).font_semibold().text_color(color(t.foreground)).child(group.label))
      .child(div().flex_1())
      // Discard All mirrors the WIP row's action: it confirms first and can
      // also delete untracked files. It sits left of the group's +/− so the
      // destructive action is never adjacent to the count badge.
      .when(group.id === "changes", (e) =>
        e.child(
          h_flex()
            .id("tree-group-discard-all")
            .flex_none()
            .p(3)
            .rounded(4)
            .cursor_pointer()
            .hover((s) => s.bg(color(t.selected)))
            .text_color(color(t.ansi1))
            .tooltip("Discard all changes… (cannot be undone)")
            .when(!virtual, (el) =>
              el.on_click((_e, cx) => {
                cx.stop_propagation();
                this.openModal("discard-all", null, cx);
              })
            )
            .child(svg("mods/git-graph/icons/discard.svg").size(12))
        )
      )
      // Group shortcut: Changes stages everything, Staged Changes unstages it.
      // Stopping propagation keeps the header's collapse toggle untouched.
      .child(
        h_flex()
          .id(`tree-group-action-${group.id}`)
          .flex_none()
          .p(3)
          .rounded(4)
          .cursor_pointer()
          .hover((s) => s.bg(color(t.selected)))
          .text_color(color(group.id === "staged" ? t.muted : t.ansi2))
          .tooltip(group.id === "staged" ? "Unstage all changes" : "Stage all changes")
          .when(!virtual, (el) =>
            el.on_click((_e, cx) => {
              cx.stop_propagation();
              if (group.id === "staged") this.unstageAll(cx);
              else this.stageAll(cx);
            })
          )
          .child(
            svg(group.id === "staged" ? "mods/git-graph/icons/minus.svg" : "mods/git-graph/icons/plus.svg")
              .size(12)
          )
      )
      .child(
        div()
          .min_w(18)
          .h(16)
          .px(5)
          .rounded_full()
          .flex()
          .items_center()
          .justify_center()
          .bg(color(group.id === "staged" ? t.ansi2 + "33" : t.border))
          .text_size(9)
          .font_medium()
          .text_color(color(group.id === "staged" ? t.ansi2 : t.muted))
          .child(String(count))
      );
  }

  renderWorkingTreeGroup(group, rows, t, cx) {
    const open = !this.collapsedGroups.has(group.id);
    return v_flex()
      .id(`tree-group-${group.id}`)
      .flex_none()
      .w_full()
      .child(this.renderWorkingTreeGroupHeader(group, open, t, cx))
      .children(rows.map((row) => this.renderTreeRow(row, t, cx, group.id)));
  }

  /**
   * Virtualized file tree used when the flattened row count exceeds
   * `VIRTUAL_TREE_THRESHOLD`, keeping render time O(viewport) so large
   * working trees or commits never hit QuickJS's per-frame interrupt budget.
   */
  renderVirtualTreeList(items, itemByKey, t, cx) {
    return v_flex()
      .id("tree-virtual-wrap")
      .relative()
      .flex_1()
      .min_h(0)
      .w_full()
      .on_size_change((size) => {
        if (typeof size?.width === "number" && size.width > 0) {
          this.treeListWidth = size.width;
        }
      })
      .on_mouse_down("left", (event) => {
        this.lastTreeLeftClickEvent = event;
      })
      .child(
        uniform_list(
          "tree-virtual-list",
          items.length,
          (i) => items[i]?.key || String(i),
          (range, cx) =>
            items.slice(range.start, range.end).map((item) => {
              if (item.kind === "group") {
                return this.renderWorkingTreeGroupHeader(item.group, item.open, t, cx, { virtual: true });
              }
              return this.renderTreeRow(item.row, t, cx, item.group, { virtual: true });
            })
        )
          .size_full()
          .track_scroll(this.treeListScroll)
          .on_item_click((key, cx) => {
            const item = itemByKey.get(key);
            if (!item) return;
            if (item.kind === "group") {
              const zoom = Number(settings()?.zoom) || 1;
              const ev = this.lastTreeLeftClickEvent;
              const clickX = typeof ev?.local_position?.x === "number" ? ev.local_position.x / zoom : null;
              const action = workingTreeGroupHeaderAction(clickX, this.treeListWidth, item.group.id, item.count);
              if (action === "discard-all") {
                this.openModal("discard-all", null, cx);
              } else if (action === "stage-all") {
                this.stageAll(cx);
              } else if (action === "unstage-all") {
                this.unstageAll(cx);
              } else {
                if (item.open) this.collapsedGroups.add(item.group.id);
                else this.collapsedGroups.delete(item.group.id);
                this.treeCacheVersion++;
                cx.notify();
              }
              return;
            }
            const { row, group, rowKey } = item;
            if (row.isDir) {
              this.toggleFolder(rowKey, cx);
              return;
            }
            const diffable = isDiffable(row.path, row.file);
            if (diffable) {
              this.openDiffTab(row.path, cx, {
                side: group === "staged" ? "staged" : group === "changes" ? "unstaged" : null,
              });
            } else {
              this.selectedFile = row.path;
              cx.notify();
            }
          })
          .on_item_secondary_click((key, event, cx) => {
            const item = itemByKey.get(key);
            if (!item || item.kind !== "row" || item.row.isDir) return;
            this.openFileContextMenu(item.row, event, cx);
          })
      )
      .child(Scrollbar.vertical("tree-virtual-list").absolute().inset_0());
  }

  renderTreeList(t, cx) {
    if (this.selectedCommit?.isWorkingTree) {
      const { groups, groupRows, items, itemByKey } = this.getWorkingTreeData();
      if (items.length > VIRTUAL_TREE_THRESHOLD) {
        return v_flex()
          .id("tree-file-list")
          .flex_1()
          .min_h(0)
          .w_full()
          .child(this.renderVirtualTreeList(items, itemByKey, t, cx));
      }
      return v_flex()
        .id("tree-file-list")
        .flex_1()
        .min_h(0)
        .w_full()
        .child(
          v_flex()
            .id("tree-file-rows")
            .flex_1()
            .min_h(0)
            .overflow_y_scrollbar()
            .pb(3)
            .children(groups.map((g) => this.renderWorkingTreeGroup(g, groupRows.get(g.id) || [], t, cx)))
        );
    }
    const { rows, folderPaths, allCollapsed, add, del, items, itemByKey } = this.getCommitTreeData();
    const count = this.commitFiles.length;

    return v_flex()
      .id("tree-file-list")
      .flex_1()
      .min_h(0)
      .w_full()
      // Fixed "Changes" group header, like VS Code's Source Control tree.
      .child(
        h_flex()
          .id("tree-changes-header")
          .h(28)
          .flex_none()
          .px(8)
          .gap(6)
          .items_center()
          .bg(color(t.raised))
          .border_b(1)
          .border_color(color(t.border))
          .when(folderPaths.length > 0, (e) => e.cursor_pointer().hover((s) => s.bg(color(t.hover))))
          .tooltip(
            `${count} changed file${count === 1 ? "" : "s"} · ${add} added · ${del} removed${
              folderPaths.length ? "\nClick to collapse or expand every folder" : ""
            }`
          )
          .on_click((_e, cx) => {
            if (folderPaths.length) this.toggleAllFolders(folderPaths, allCollapsed, cx);
          })
          .child(
            svg(
              allCollapsed
                ? "mods/git-graph/icons/chevron-right.svg"
                : "mods/git-graph/icons/chevron-down.svg"
            )
              .size(10)
              .flex_none()
              .text_color(color(t.dim))
          )
          .child(div().text_size(11).font_semibold().text_color(color(t.foreground)).child("Changes"))
          .child(div().flex_1())
          .child(
            div()
              .min_w(18)
              .h(16)
              .px(5)
              .rounded_full()
              .flex()
              .items_center()
              .justify_center()
              .bg(color(t.border))
              .text_size(9)
              .font_medium()
              .text_color(color(t.muted))
              .child(String(count))
          )
      )
      .child(
        !rows.length
          ? div()
              .flex_1()
              .p(12)
              .text_size(11)
              .text_color(color(t.dim))
              .child("No changed files in this commit")
          : items.length > VIRTUAL_TREE_THRESHOLD
          ? this.renderVirtualTreeList(items, itemByKey, t, cx)
          : v_flex()
              .id("tree-file-rows")
              .flex_1()
              .min_h(0)
              .overflow_y_scrollbar()
              .py(3)
              .children(rows.map((row) => this.renderTreeRow(row, t, cx)))
      );
  }

  /**
   * Start screen for a folder that is not a Git repository yet: initialise it
   * in place, or clone a remote repository into it (VS Code's two actions).
   */
  renderNoRepositoryState(t, cx) {
    const folder = this.getLocation().cwd || "";
    const action = (id, icon, title, subtitle, onPick) =>
      h_flex()
        .id(id)
        .w_full()
        .gap(10)
        .items_center()
        .px(12)
        .py(9)
        .rounded(8)
        .border_1()
        .border_color(color(t.border))
        .bg(color(t.background))
        .cursor_pointer()
        .hover((s) => s.bg(color(t.hover)).border_color(color(t.accent)))
        .on_click((_e, cx) => onPick(cx))
        .child(svg(icon).size(18).flex_none().text_color(color(t.accent)))
        .child(
          v_flex()
            .gap(2)
            .min_w(0)
            .child(div().text_size(12).font_semibold().text_color(color(t.foreground)).child(title))
            .child(div().text_size(10).text_color(color(t.muted)).child(subtitle))
        );

    return v_flex()
      .p(24)
      .gap(12)
      .items_center()
      .justify_center()
      .child(
        div()
          .font_semibold()
          .text_size(14)
          .text_color(color(t.foreground))
          .child("No Git repository here")
      )
      .when(Boolean(folder), (e) =>
        e.child(
          div()
            .max_w(420)
            .truncate()
            .text_size(10.5)
            .text_color(color(t.muted))
            .tooltip(folder)
            .child(folder)
        )
      )
      .child(
        v_flex()
          .w(300)
          .max_w_full()
          .gap(8)
          .child(
            action(
              "init-repo-btn",
              "mods/git-graph/icons/branch.svg",
              "Initialize Repository",
              "Run git init in this folder",
              (cx) => this.initRepository(cx)
            )
          )
          .child(
            action(
              "clone-repo-btn",
              "mods/git-graph/icons/fetch.svg",
              "Clone Repository…",
              "Clone a remote URL into this folder",
              (cx) => this.openCloneModal(cx)
            )
          )
      )
      .when(Boolean(folder), (e) =>
        e.child(
          div()
            .max_w(420)
            .text_size(9.5)
            .text_color(color(t.muted))
            .child(
              "git init creates a repository here. Cloning asks for a URL and creates a subfolder when this one already has files."
            )
        )
      );
  }

  /** Commit table plus its load-more bar, shared by both detail layouts. */
  renderCommitArea(t, isCompact, cx) {
    const visibleItems = this.getVisibleItems();
    return v_flex()
      .id("commits-container")
      .relative()
      .flex_1()
      .min_h(0)
      .on_mouse_down("left", (e, _cx) => {
        this.lastLeftClickEvent = e;
        this.lastListLeftClickEvent = e;
      })
      .on_mouse_down("right", (e, _cx) => {
        this.lastRightClickEvent = e;
      })
      // Empty or Error states
      .when(Boolean(this.error), (e) =>
        e.child(
          this.noRepository
            ? this.renderNoRepositoryState(t, cx)
            : v_flex()
                .p(30)
                .gap(12)
                .items_center()
                .justify_center()
                .child(div().text_size(13).text_color(color(t.dim)).child(this.error || ""))
                .child(
                  h_flex()
                    .id("open-folder-btn")
                    .gap(6)
                    .items_center()
                    .px(12)
                    .py(5)
                    .rounded(6)
                    .bg(color(t.solid))
                    .text_color(color(t.solid_foreground))
                    .text_size(12)
                    .cursor_pointer()
                    .on_click((_e, cx) => this.openFolder(cx))
                    .child(svg("mods/git-graph/icons/folder.svg").size(14))
                    .child("Open Repository Folder…")
                )
        )
      )
      .when(!this.loading && !this.error && !visibleItems.length, (e) =>
        e.child(
          v_flex()
            .p(30)
            .gap(10)
            .items_center()
            .justify_center()
            .child(
              div()
                .text_color(color(t.dim))
                .text_size(13)
                .child(
                  !this.hasHead
                    ? "No commits yet in this repository"
                    : this.searchQuery
                    ? "No commits match your filter"
                    : "No commits found on this branch"
                )
            )
            .when(!this.hasHead, (el) =>
              el.child(
                div()
                  .text_size(11)
                  .text_color(color(t.muted))
                  .child(`Current branch is '${this.currentBranch}'. Make your first commit to see the graph.`)
              )
            )
        )
      )
      // Virtual list when items exist
      .when(visibleItems.length > 0, (e) =>
        e
          .child(
            uniform_list(
              "commits-virtual-list",
              visibleItems.length,
              (i) => (visibleItems[i]?.isWorkingTree ? "__WORKING_TREE__" : visibleItems[i]?.hash || String(i)),
              (range, cx) => {
                const slice = visibleItems.slice(range.start, range.end);
                return slice.map((item) => {
                  if (item.isStash) {
                    return this.renderStashRow(item, t, isCompact, cx);
                  }
                  if (item.isWorkingTree) {
                    return this.renderWorkingTreeRow(item, t, isCompact, cx);
                  }
                  return this.renderCommitRow(item, t, isCompact, cx);
                });
              }
            )
              .size_full()
              .track_scroll(this.commitListScroll)
              .on_item_click((key, cx) => {
                const event = this.lastListLeftClickEvent || this.lastLeftClickEvent;
                if (key === "__WORKING_TREE__") {
                  this.selectWorkingTree(cx);
                } else {
                  const item =
                    this.commits.find((c) => c.hash === key) ||
                    this.stashNodes.find((c) => c.hash === key);
                  if (item) {
                    if (item.isStash) {
                      this.selectCommit(item, cx);
                      return;
                    }
                    const zoom = Number(settings()?.zoom) || 1;
                    const clickX = typeof event?.local_position?.x === "number" ? event.local_position.x / zoom : null;
                    if (typeof clickX === "number" && item._badgeBoxes) {
                      const hit = item._badgeBoxes.find((b) => clickX >= b.xStart && clickX <= b.xEnd);
                      if (hit) {
                        if (hit.ref.kind === "local" || hit.ref.kind === "remote" || hit.ref.kind === "branch") {
                          if (this.branchFilter === hit.ref.text) {
                            this.setBranchFilter("all", cx);
                          } else {
                            this.setBranchFilter(hit.ref.text, cx);
                          }
                          return;
                        }
                        if (hit.ref.kind === "tag") {
                          this.setSearch(hit.ref.text, cx);
                          return;
                        }
                      }
                    }
                    this.selectCommit(item, cx);
                  }
                }
              })
              .on_item_secondary_click((key, event, cx) => {
                if (key === "__WORKING_TREE__") {
                  this.openWorkingTreeContextMenu(event, cx);
                  return;
                }
                const item =
                  this.commits.find((c) => c.hash === key) ||
                  this.stashNodes.find((c) => c.hash === key);
                if (item) {
                  if (item.isStash) {
                    this.openStashContextMenu(item, event, cx);
                    return;
                  }
                  const zoom = Number(settings()?.zoom) || 1;
                  const clickX = typeof event?.local_position?.x === "number" ? event.local_position.x / zoom : null;
                  if (typeof clickX === "number" && item._badgeBoxes) {
                    const hit = item._badgeBoxes.find((b) => clickX >= b.xStart && clickX <= b.xEnd);
                    if (hit?.ref.kind === "tag") {
                      this.openTagContextMenu(hit.ref, event, cx);
                      return;
                    }
                    if (hit && (hit.ref.kind === "local" || hit.ref.kind === "remote" || hit.ref.kind === "branch")) {
                      this.openBranchContextMenu(hit.ref, event, cx);
                      return;
                    }
                  }
                  this.openCommitContextMenu(item, event, cx);
                }
              })
          )
          .child(Scrollbar.vertical("commits-virtual-list").absolute().inset_0())
      )
      // Load more bar if at commit limit
      .when(this.commits.length >= this.commitLimit, (e) =>
        e.child(
          h_flex()
            .id("load-more-btn")
            .h(28)
            .flex_none()
            .justify_center()
            .items_center()
            .bg(color(t.raised))
            .border_t(1)
            .border_color(color(t.border))
            .cursor_pointer()
            .hover((s) => s.bg(color(t.hover)))
            .on_click((_e, cx) => this.loadMoreCommits(cx))
            .child(
              div()
                .text_size(11)
                .text_color(color(t.accent))
                .child(`Showing ${this.commits.length} commits · Load 100 more…`)
            )
        )
      );
  }

  /**
   * Pixel height for a wrapped commit message: grows with its line count and
   * stops at a readable cap, where the body becomes scrollable.
   */
  commitMessageHeight(message, isCompact) {
    const text = String(message || "");
    const width = Math.max(160, this.width - 24);
    // 11px UI text averages ~6.2px per glyph; keep room for the scrollbar.
    const charsPerLine = Math.max(20, Math.floor((width - 20) / 6.2));
    const lines = text
      .split("\n")
      .reduce((total, line) => total + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);
    const natural = lines * 16 + 16;
    return Math.max(32, Math.min(natural, isCompact ? 150 : 200));
  }

  /**
   * The commit body. It sits above the changed-file tree in the stacked
   * layout and becomes its own full-height column once the pane is wide
   * enough for both to stay readable side by side.
   */
  renderCommitMessage(message, t, isCompact, layout) {
    return div()
      .id("commit-message")
      .flex_none()
      .p(8)
      .overflow_y_scrollbar()
      .whitespace_normal()
      .border_color(color(t.border))
      .text_size(11)
      .text_color(color(t.dim))
      .when(layout.columns, (e) => e.w(layout.messageWidth).h_full().min_h(0).border_r(1))
      .when(!layout.columns, (e) =>
        e.h(this.commitMessageHeight(message, isCompact)).border_b(1)
      )
      .child(message);
  }

  /** Message field, Amend toggle and Commit button above the working-tree files. */
  renderCommitBox(t, cx) {
    const box = this.currentCommitBoxState();
    const blocker = box.blocker;
    const enabled = box.enabled;
    const amend = this.commitAmend;
    const pushed = amend && this.headIsPushed();
    const staged = this.stagedCount;
    const generating = this.commitMessageBusy();
    const canGenerate =
      staged > 0 && !this.busy && !generating && !this.treeAgentBusy() && !this.treeAgentStartingKeys.size;
    const hint = blocker
      ? blocker
      : amend
        ? staged > 0
          ? `Adds ${staged} staged file${staged === 1 ? "" : "s"} to HEAD and replaces its message`
          : "Replaces HEAD's message"
        : `${staged} staged file${staged === 1 ? "" : "s"}`;
    return v_flex()
      .id("commit-box")
      .flex_none()
      .p(8)
      .gap(6)
      .border_b(1)
      .border_color(color(t.border))
      .child(
        Textarea.new(this.commitInput)
          .id("commit-message-input")
          .w_full()
          .h(64)
          .px(8)
          .py(6)
          .rounded(6)
          .border_1()
          .border_color(color(this.commitTyping ? t.accent : t.border))
          .bg(color(t.background))
          .text_size(11)
          .text_color(color(t.foreground))
      )
      .when(pushed, (e) =>
        e.child(
          div()
            .id("commit-amend-pushed-warning")
            .p(6)
            .rounded(6)
            .bg(color(t.ansi3 + "18"))
            .border_1()
            .border_color(color(t.ansi3 + "44"))
            .text_size(10.5)
            .text_color(color(t.ansi3))
            .whitespace_normal()
            .child(
              `⚠️ HEAD is already on ${this.upstream}. Amending rewrites a pushed commit; publishing it afterwards needs a force push.`
            )
        )
      )
      .when(Boolean(this.commitError), (e) =>
        e.child(
          div()
            .id("commit-error")
            .max_h(120)
            .overflow_y_scrollbar()
            .p(6)
            .rounded(6)
            .bg(color(t.ansi1 + "18"))
            .border_1()
            .border_color(color(t.ansi1 + "44"))
            .text_size(10.5)
            .text_color(color(t.ansi1))
            .font_family(String(settings().font_family ?? "JetBrains Mono"))
            .whitespace_normal()
            .child(this.commitError || "")
        )
      )
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(
            h_flex()
              .id("commit-amend-toggle")
              .flex_none()
              .gap(5)
              .items_center()
              .when(this.hasHead && !this.busy, (e) =>
                e.cursor_pointer().on_click((_e, cx) => this.toggleCommitAmend(cx))
              )
              .when(!this.hasHead || this.busy, (e) => e.opacity(0.45).cursor_not_allowed())
              .tooltip(
                this.commitAmendLoading
                  ? "Loading HEAD's commit message…"
                  : this.hasHead
                    ? "Amend the last commit: loads its message, and adds any staged changes to it"
                    : "Nothing to amend before the first commit"
              )
              .child(
                div()
                  .size(14)
                  .rounded(3)
                  .border_1()
                  .border_color(color(amend ? t.accent : t.border))
                  .bg(color(amend ? t.accent : t.background))
                  .flex()
                  .items_center()
                  .justify_center()
                  .when(amend, (box) =>
                    box.child(svg("mods/git-graph/icons/check.svg").size(10).text_color(color(t.accent_foreground)))
                  )
              )
              .child(div().text_size(11).text_color(color(t.dim)).child("Amend"))
          )
          .child(div().flex_1().min_w(0).truncate().text_size(10).text_color(color(t.muted)).child(hint))
          .child(
            h_flex()
              .id("gen-commit-message-btn")
              .flex_none()
              .w(26)
              .h(26)
              .items_center()
              .justify_center()
              .rounded(6)
              .bg(color(t.raised))
              // Keep the sparkles recognizable when disabled: the shape and
              // icon stay, only the button fades and stops responding.
              .opacity(canGenerate || generating ? 1 : 0.55)
              .border_1()
              .border_color(color(generating ? t.accent : t.border))
              .text_color(color(canGenerate || generating ? t.accent : t.muted))
              .when(canGenerate, (e) =>
                e
                  .cursor_pointer()
                  .hover((s) => s.bg(color(t.hover)))
                  .on_click((_e, cx) => this.startCommitMessageAgent(cx))
              )
              .when(!canGenerate, (e) => e.cursor_not_allowed())
              .tooltip(
                generating
                  ? "Generating a commit message from the staged diff…"
                  : staged === 0
                    ? "Stage changes first: the message is generated from the staged diff"
                    : this.treeAgentBusy()
                      ? "The AI commit worker is running"
                      : "Generate a commit message from the staged diff"
              )
              .child(this.treeAgentGlyph(11, generating, t.accent))
          )
          .child(
            h_flex()
              .id("commit-btn")
              .flex_none()
              .h(26)
              .px(12)
              .py(4)
              .gap(5)
              .items_center()
              .rounded(6)
              .bg(color(enabled ? t.solid : t.raised))
              .border_1()
              .border_color(color(enabled ? t.solid : t.border))
              .text_size(11)
              .font_semibold()
              .text_color(color(enabled ? t.solid_foreground : t.muted))
              .when(enabled, (e) => e.cursor_pointer().on_click((_e, cx) => this.commitChanges(cx)))
              .when(!enabled, (e) => e.cursor_not_allowed())
              .tooltip(
                blocker ||
                  (amend
                    ? "git commit --amend with this message"
                    : `git commit: ${staged} staged file${staged === 1 ? "" : "s"}, unstaged changes stay`)
              )
              .child(svg("mods/git-graph/icons/commit.svg").size(11))
              .child(box.label)
          )
      );
  }

  /** The divider between the commit list and the details pane: drag it to trade height. */
  renderSplitHandle(t) {
    return div()
      .id("git-graph-split-handle")
      .h(SPLIT_HANDLE)
      .w_full()
      .flex_none()
      .flex()
      .items_center()
      .cursor_row_resize()
      .on_mouse_down("left", (ev, cx) => this.startSplitDrag(ev, cx))
      .child(div().h(1).w_full().bg(color(this.splitDrag ? t.accent : t.border)));
  }

  renderDetailsPanel(t, isCompact, cx) {
    const c = this.selectedCommit;
    if (!c) return null;

    const fullMsg = this.commitDetails?.fullMessage || c.subject;
    const layout = detailsColumns(this.width);

    return v_flex()
      .id("commit-details-panel")
      .size_full()
      .min_h(0)
      .border_t(1)
      .border_color(color(t.border))
      .bg(color(t.background))
      // Panel Header
      .child(
        h_flex()
          .h(38)
          .flex_none()
          .px(12)
          .gap(8)
          .items_center()
          .border_b(1)
          .border_color(color(t.border))
          .child(div().font_semibold().text_size(12).truncate().child(c.subject))
          .child(div().flex_1())
          // Copy SHA button
          .when(!c.isWorkingTree, (e) =>
            e.child(
              h_flex()
                .id("copy-sha-btn")
                .gap(4)
                .items_center()
                .px(6)
                .py(2)
                .rounded(4)
                .bg(color(t.raised))
                .border_1()
                .border_color(color(t.border))
                .cursor_pointer()
                .hover((s) => s.bg(color(t.hover)))
                .font_family(String(settings().font_family ?? "JetBrains Mono"))
                .text_size(11)
                .text_color(color(t.foreground))
                .on_click((_e, cx) => {
                  cx.write_to_clipboard(c.hash);
                  notify({
                    title: "Commit SHA copied",
                    body: c.shortHash,
                    level: "success",
                    timeout: 1500,
                  });
                })
                .child(svg("mods/git-graph/icons/copy.svg").size(11))
                .child(c.shortHash)
            )
          )
          .when(!isCompact, (e) =>
            e.child(
              div()
                .text_size(11)
                .text_color(color(t.muted))
                .child(`${c.author} · ${formatRelativeTime(c.timestamp)}`)
            )
          )
          .child(
            div()
              .id("close-details-btn")
              .px(8)
              .py(3)
              .rounded(6)
              .cursor_pointer()
              .hover((s) => s.bg(color(t.hover)))
              .text_size(11)
              .text_color(color(t.dim))
              .on_click((_e, cx) => this.clearSelection(cx))
              .child("✕ Close")
          )
      )
      // Panel Body: the commit message and the changed-file tree. They stack in
      // a narrow pane and share two columns in a wide one. With the working tree
      // selected, the commit box takes the message's place. Files open their
      // diff in a dedicated tab instead of a cramped inline editor.
      .when(layout.columns, (e) =>
        e.child(
          h_flex()
            .flex_1()
            .min_h(0)
            // h_flex centers its children on the cross axis; the tree column
            // needs the row's full height so its scroll region can resolve.
            .items_stretch()
            .child(
              c.isWorkingTree
                ? v_flex()
                    .w(layout.messageWidth)
                    .h_full()
                    .min_h(0)
                    .border_r(1)
                    .border_color(color(t.border))
                    .child(this.renderCommitBox(t, cx))
                : this.renderCommitMessage(fullMsg, t, isCompact, layout)
            )
            .child(
              v_flex()
                .flex_1()
                .h_full()
                .min_w(0)
                .min_h(0)
                .child(this.renderTreeList(t, cx))
            )
        )
      )
      .when(!layout.columns, (e) =>
        e.child(
          v_flex()
            .flex_1()
            .min_h(0)
            .when(Boolean(c.isWorkingTree), (box) => box.child(this.renderCommitBox(t, cx)))
            .when(!c.isWorkingTree, (box) =>
              box.child(this.renderCommitMessage(fullMsg, t, isCompact, layout))
            )
            .child(this.renderTreeList(t, cx))
        )
      );
  }

  renderBranchDropdown(t, cx) {
    // In a narrow docked panel the menu must fit inside the card (which clips
    // its children), so anchor it to the panel edge instead of the toolbar.
    const narrow = this.width > 0 && this.width < 400;
    return div()
      .id("branch-dropdown-backdrop")
      .absolute()
      .inset_0()
      .on_mouse_down("left", (_e, cx) => {
        this.branchDropdownOpen = false;
        // Stop the press from reaching controls underneath (like the toolbar
        // trigger button, whose on_click would otherwise reopen the menu on release).
        cx.stop_propagation();
        cx.notify();
      })
      .on_mouse_down("right", (_e, cx) => {
        this.branchDropdownOpen = false;
        cx.stop_propagation();
        cx.notify();
      })
      // Keep wheel events from also scrolling the commit list under the menu.
      .on_scroll_wheel((_e, cx) => cx.stop_propagation())
      .child(
        v_flex()
          .id("branch-dropdown-menu")
          .absolute()
          .left(narrow ? 8 : 100)
          .top(40)
          .when(narrow, (e) => e.w(Math.max(240, this.width - 16)))
          .when(!narrow, (e) => e.min_w(280).max_w(380))
          .max_h(280)
          .overflow_y_scroll()
          .p(4)
          .rounded(8)
          .bg(color(t.popover))
          .border_1()
          .border_color(color(t.border))
          .shadow_lg()
          .text_size(11)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_mouse_down("right", (_e, cx) => cx.stop_propagation())
          // All branches option
          .child(
            h_flex()
              .id("branch-filter-all")
              .flex_none()
              .h(26)
              .px(8)
              .gap(6)
              .items_center()
              .rounded(5)
              .cursor_pointer()
              .when(this.branchFilter === "all", (el) => el.bg(color(t.selected)).font_semibold())
              .hover((s) => s.bg(color(this.branchFilter === "all" ? t.selected : t.hover)))
              .on_click((_e, cx) => this.setBranchFilter("all", cx))
              .child(svg("mods/git-graph/icons/branch.svg").size(12).text_color(color(t.accent)))
              .child(div().flex_1().truncate().child("All branches (--all)"))
          )
          // Current branch option
          .child(
            h_flex()
              .id("branch-filter-current")
              .flex_none()
              .h(26)
              .px(8)
              .gap(6)
              .items_center()
              .rounded(5)
              .cursor_pointer()
              .when(this.branchFilter === "current", (el) => el.bg(color(t.selected)).font_semibold())
              .hover((s) => s.bg(color(this.branchFilter === "current" ? t.selected : t.hover)))
              .on_click((_e, cx) => this.setBranchFilter("current", cx))
              .child(svg("mods/git-graph/icons/branch.svg").size(12).text_color(color(t.accent)))
              .child(div().flex_1().truncate().child(`Current branch (${this.currentBranch || "HEAD"})`))
          )
          // Upstream tracking summary
          .when(Boolean(this.upstream), (e) =>
            e.child(
              h_flex()
                .id("branch-upstream-status")
                .flex_none()
                .h(22)
                .px(8)
                .gap(6)
                .items_center()
                .text_size(10)
                .text_color(color(t.muted))
                .child(svg("mods/git-graph/icons/branch.svg").size(10).text_color(color(t.dim)))
                .child(div().flex_1().truncate().child(`Tracking ${this.upstream}`))
                .when(this.ahead > 0, (el) =>
                  el.child(div().text_color(color(t.ansi2)).child(`↑${this.ahead}`))
                )
                .when(this.behind > 0, (el) =>
                  el.child(div().text_color(color(t.ansi1)).child(`↓${this.behind}`))
                )
            )
          )
          // Specific branches list
          .when(this.availableBranches.length > 0, (e) =>
            e
              .child(div().flex_none().h(1).bg(color(t.border)).my(3))
              .child(div().flex_none().px(8).py(2).text_size(10).text_color(color(t.muted)).child("BRANCHES"))
              .children(
                this.availableBranches.map((bName) => {
                  const isActive = this.branchFilter === bName;
                  return h_flex()
                    .id(`branch-item-${bName}`)
                    .tooltip(bName)
                    .flex_none()
                    .h(24)
                    .px(8)
                    .gap(6)
                    .items_center()
                    .rounded(5)
                    .cursor_pointer()
                    .when(isActive, (el) => el.bg(color(t.selected)).font_semibold())
                    .hover((s) => s.bg(color(isActive ? t.selected : t.hover)))
                    .on_click((_e, cx) => this.setBranchFilter(bName, cx))
                    .on_mouse_down("right", (e, cx) => {
                      cx.stop_propagation();
                      this.branchDropdownOpen = false;
                      this.openBranchContextMenu(bName, e, cx);
                    })
                    .child(svg("mods/git-graph/icons/branch.svg").size(11).text_color(color(t.dim)))
                    .child(div().flex_1().truncate().child(bName));
                })
              )
          )
          // Stash actions stay reachable after the dirty row disappears.
          .when(this.workingTreeFiles.length > 0 || this.stashes.length > 0, (e) =>
            e
              .child(div().flex_none().h(1).bg(color(t.border)).my(3))
              .when(this.workingTreeFiles.length > 0, (el) =>
                el.child(
                  h_flex()
                    .id("branch-stash-changes")
                    .flex_none()
                    .h(26)
                    .px(8)
                    .gap(6)
                    .items_center()
                    .rounded(5)
                    .cursor_pointer()
                    .hover((s) => s.bg(color(t.hover)))
                    .on_click((_e, cx) => {
                      this.branchDropdownOpen = false;
                      this.openModal("stash", { staged: false }, cx);
                    })
                    .child(svg("mods/git-graph/icons/stash.svg").size(12).text_color(color(t.dim)))
                    .child(div().flex_1().truncate().child("Stash changes…"))
                    .child(
                      div()
                        .text_size(9)
                        .text_color(color(t.muted))
                        .child(`${this.workingTreeFiles.length} file${this.workingTreeFiles.length === 1 ? "" : "s"}`)
                    )
                )
              )
              .when(this.stashes.length > 0, (el) =>
                el
                  .child(
                    div()
                      .flex_none()
                      .px(8)
                      .py(2)
                      .text_size(10)
                      .text_color(color(t.muted))
                      .child(`STASHES (${this.stashes.length})`)
                  )
                  .children(
                    this.stashes.map((st, index) =>
                      h_flex()
                        .id(`branch-stash-${index}`)
                        .flex_none()
                        .h(24)
                        .px(8)
                        .gap(6)
                        .items_center()
                        .rounded(5)
                        .cursor_pointer()
                        .hover((s) => s.bg(color(t.hover)))
                        .on_click((_e, cx) => {
                          this.branchDropdownOpen = false;
                          this.openModal("unstash", st, cx);
                        })
                        .child(svg("mods/git-graph/icons/unstash.svg").size(11).text_color(color(t.dim)))
                        .child(div().flex_1().truncate().child(st.subject))
                        .child(div().text_size(9).text_color(color(t.muted)).child(st.ref))
                    )
                  )
              )
          )
          // Background AI commit worker
          .when(Boolean(this.workingTreeFiles.length || this.inProgressOp || this.treeAgentBusy()), (e) =>
            e
              .child(div().flex_none().h(1).bg(color(t.border)).my(3))
              .child(
                h_flex()
                  .id("branch-clean-agent")
                  .flex_none()
                  .h(26)
                  .px(8)
                  .gap(6)
                  .items_center()
                  .rounded(5)
                  .when(this.treeAgentBusy(), (row) => row.opacity(0.75))
                  .cursor_pointer()
                  .hover((s) => s.bg(color(t.hover)))
                  .on_click((_e, cx) => {
                    this.branchDropdownOpen = false;
                    const agent = this.getTreeAgent();
                    if (this.treeAgentBusy() && agent?.address) {
                      run("terminal.peek", { terminal: agent.address });
                      this.syncTreeAgentPeek(cx);
                      return;
                    }
                    this.startTreeAgent(cx);
                  })
                  .child(this.treeAgentGlyph(12, this.treeAgentBusy(), t.accent))
                  .child(div().flex_1().truncate().child(`Clean tree with ${CLEAN_AGENT_LABEL}`))
                  .child(
                    div()
                      .max_w(120)
                      .truncate()
                      .text_size(9)
                      .text_color(color(t.muted))
                      .child(this.treeAgentBusy() ? "working · peek" : cleanModelLabel(this.cleanAgentModelLabel()))
                  )
              )
              .child(
                h_flex()
                  .id("branch-clean-model")
                  .flex_none()
                  .h(24)
                  .px(8)
                  .gap(6)
                  .items_center()
                  .rounded(5)
                  .cursor_pointer()
                  .hover((s) => s.bg(color(t.hover)))
                  .on_click((_e, cx) => {
                    this.branchDropdownOpen = false;
                    this.openCleanAgentModelPicker(cx);
                  })
                  .child(svg("mods/git-graph/icons/sparkles.svg").size(10).text_color(color(t.dim)))
                  .child(div().flex_1().truncate().text_size(10).text_color(color(t.muted)).child("AI commit model"))
                  .child(div().text_size(9).text_color(color(t.accent)).child("Change"))
              )
          )
      );
  }

  /** One fetch / pull / push button for the toolbar. */
  remoteActionButton(kind, t, cx) {
    const icon = {
      fetch: "mods/git-graph/icons/fetch.svg",
      pull: "mods/git-graph/icons/pull.svg",
      push: "mods/git-graph/icons/push.svg",
    }[kind];
    const label = this.remoteLabel(kind);
    const running = this.remoteAction === kind;
    const anotherRunning = Boolean(this.remoteAction) && !running;
    const needsUpstream = kind === "pull" && !this.upstream;
    const needsRemote = kind === "fetch" && !this.remotes.length;
    const cannotPush = kind === "push" && (!this.hasHead || this.detached);
    const operationLocked = kind !== "fetch" && Boolean(this.inProgressOp);
    const disabled =
      Boolean(this.remoteAction) || this.busy || needsUpstream || needsRemote || cannotPush || operationLocked;

    let tip;
    if (running) {
      tip = kind === "fetch" ? "Fetching…" : kind === "pull" ? "Pulling…" : "Pushing…";
    } else if (this.busy || anotherRunning) {
      tip = "Another git operation is running";
    } else if (needsRemote) {
      tip = "No remote configured";
    } else if (needsUpstream) {
      tip = "No upstream branch to pull from";
    } else if (cannotPush) {
      tip = this.hasHead ? "Cannot push from a detached HEAD" : "Nothing to push yet";
    } else if (operationLocked) {
      tip = `Finish the in-progress ${this.inProgressOp.type} first`;
    } else if (kind === "fetch") {
      tip = "Fetch all remotes (git fetch --all --prune)";
    } else if (kind === "pull") {
      tip = `Pull from ${this.upstream}${this.behind > 0 ? ` · ${this.behind} behind` : ""}`;
    } else if (!this.remotes.length) {
      tip = "Publish to GitHub: create a repository and push this branch";
    } else if (this.upstream) {
      tip = `Push to ${this.upstream}${this.ahead > 0 ? ` · ${this.ahead} ahead` : ""}`;
    } else {
      tip = `Push and set upstream to ${this.pushRemote()}/${this.currentBranch}`;
    }

    return div()
      .id(`remote-${kind}-btn`)
      .w(23)
      .h(23)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(5)
      .border_1()
      .border_color(color(running ? t.accent : t.border))
      .bg(color(running ? t.accent + "26" : t.raised))
      .when(disabled && !running, (e) => e.opacity(0.4).cursor_not_allowed())
      .when(running, (e) => e.cursor_default())
      .when(!disabled, (e) => e.cursor_pointer().hover((s) => s.bg(color(t.hover))))
      .accessibility_label(`${label}${disabled ? " (unavailable)" : ""}`)
      .tooltip(tip)
      .disabled(disabled)
      .on_click((_e, cx) => this.runRemoteAction(kind, cx))
      .child(svg(icon).size(12).text_color(color(running ? t.accent : t.dim)));
  }

  /**
   * Shared-state key for one checkout's worker. Workers are independent per
   * repository (and machine), so every space can clean its own tree while
   * another one already runs. Two views of the same checkout share one worker,
   * because two agents on one working tree would race over the same files.
   *
   * @param {string | null} root
   * @param {string | null} on
   * @returns {string}
   */
  treeAgentKeyForRepo(root, on) {
    if (!root) return CLEAN_AGENT_WORKER_KEY;
    const scope = `${on ?? ""}|${normalizeCheckoutPath(root)}`;
    return `${CLEAN_AGENT_WORKER_KEY}.${encodeURIComponent(scope)}`;
  }

  /** Shared-state key for the worker this copy shows and starts. */
  treeAgentKey() {
    return this.treeAgentKeyForRepo(this.root, this.on);
  }

  /**
   * Every key that can hold a worker: every key recorded at launch (so a
   * closed tab or another space's run still settles), plus the bare fallback.
   * Copies poll all of them, so a run that finishes while another repository is
   * selected still closes its toast and terminal.
   *
   * @returns {string[]}
   */
  treeAgentKeys() {
    const keys = new Set(this.recordedTreeAgentKeys());
    keys.add(CLEAN_AGENT_WORKER_KEY);
    keys.add(this.treeAgentKey());
    return [...keys];
  }

  /** Worker keys recorded at launch, including runs outside the current view. */
  recordedTreeAgentKeys() {
    const value = shared(CLEAN_AGENT_WORKER_KEYS_KEY);
    return Array.isArray(value) ? value.filter((key) => typeof key === "string") : [];
  }

  /** Records a key with a launch in flight so every copy starts polling it. */
  rememberTreeAgentKey(key) {
    const keys = this.recordedTreeAgentKeys();
    if (!keys.includes(key)) setShared(CLEAN_AGENT_WORKER_KEYS_KEY, [...keys, key]);
  }

  /** Drops a key once its worker is claimed or its launch failed. */
  forgetTreeAgentKey(key) {
    const keys = this.recordedTreeAgentKeys();
    if (keys.includes(key)) setShared(CLEAN_AGENT_WORKER_KEYS_KEY, keys.filter((item) => item !== key));
  }

  /**
   * Shared-state key for the message-only worker of one checkout. It is a
   * different key from the clean worker's so the two runs never overwrite each
   * other's status.
   *
   * @param {string | null} root
   * @param {string | null} on
   * @returns {string}
   */
  messageAgentKeyForRepo(root, on) {
    if (!root) return COMMIT_MSG_AGENT_KEY;
    const scope = `${on ?? ""}|${normalizeCheckoutPath(root)}`;
    return `${COMMIT_MSG_AGENT_KEY}.${encodeURIComponent(scope)}`;
  }

  /** Shared-state key for the message worker this copy shows and starts. */
  messageAgentKey() {
    return this.messageAgentKeyForRepo(this.root, this.on);
  }

  /** Worker keys recorded at message launch, including runs outside the current view. */
  recordedMessageAgentKeys() {
    const value = shared(COMMIT_MSG_AGENT_KEYS_KEY);
    return Array.isArray(value) ? value.filter((key) => typeof key === "string") : [];
  }

  /** Every key that can hold a message worker. */
  messageAgentKeys() {
    const keys = new Set(this.recordedMessageAgentKeys());
    keys.add(COMMIT_MSG_AGENT_KEY);
    keys.add(this.messageAgentKey());
    return [...keys];
  }

  /** Records a message key with a launch in flight so every copy starts polling it. */
  rememberMessageAgentKey(key) {
    const keys = this.recordedMessageAgentKeys();
    if (!keys.includes(key)) setShared(COMMIT_MSG_AGENT_KEYS_KEY, [...keys, key]);
  }

  /** Drops a message key once its worker is claimed or its launch failed. */
  forgetMessageAgentKey(key) {
    const keys = this.recordedMessageAgentKeys();
    if (keys.includes(key)) {
      setShared(COMMIT_MSG_AGENT_KEYS_KEY, keys.filter((item) => item !== key));
    }
  }

  /** True while any checkout still has a message worker recorded. */
  hasMessageAgent() {
    return this.messageAgentKeys().some((key) => Boolean(this.getMessageAgent(key)));
  }

  /**
   * @param {string} [key]
   * @returns {Record<string, any> | null}
   */
  getMessageAgent(key = this.messageAgentKey()) {
    return shared(key) ?? null;
  }

  /**
   * @param {Record<string, any> | null} agent
   * @param {string} [key]
   */
  setMessageAgent(agent, key = this.messageAgentKey()) {
    setShared(key, agent);
  }

  /**
   * Atomically takes one checkout's message worker out of shared state. Only the
   * copy that wins this claim applies the message and closes the terminal.
   *
   * @param {string} sessionId
   * @param {string} [key]
   * @returns {Record<string, any> | null}
   */
  claimMessageAgent(sessionId, key = this.messageAgentKey()) {
    const current = this.getMessageAgent(key);
    if (!current || current.sessionId !== sessionId) return null;
    this.setMessageAgent(null, key);
    this.forgetMessageAgentKey(key);
    return current;
  }

  /** True while this checkout is generating a commit message. */
  commitMessageBusy(key = this.messageAgentKey()) {
    return this.commitMsgStartingKeys.has(key) || Boolean(this.getMessageAgent(key));
  }

  /** Every key polled for a background AI worker, clean or message-only. */
  aiWorkerKeys() {
    return [...new Set([...this.treeAgentKeys(), ...this.messageAgentKeys()])];
  }

  /** True while any checkout still has a worker recorded. */
  hasTreeAgent() {
    return this.treeAgentKeys().some((key) => Boolean(this.getTreeAgent(key)));
  }

  /**
   * The background worker of one checkout, read from shared state every time.
   * Each open copy of this mod keeps its own JS state, so a cached copy here
   * would go stale and let a finished worker keep being reported by another
   * copy.
   *
   * @param {string} [key]
   * @returns {Record<string, any> | null}
   */
  getTreeAgent(key = this.treeAgentKey()) {
    return shared(key) ?? null;
  }

  /**
   * @param {Record<string, any> | null} agent
   * @param {string} [key]
   */
  setTreeAgent(agent, key = this.treeAgentKey()) {
    setShared(key, agent);
  }

  /**
   * Atomically takes one checkout's worker out of shared state. Several copies
   * of the mod showing that checkout can reach the same outcome (finished or
   * stopped). Only the copy that wins this claim reports it and closes the
   * terminal; the others find no worker and stop. Other checkouts are
   * untouched.
   *
   * @param {string} sessionId
   * @param {string} [key]
   * @returns {Record<string, any> | null} the claimed worker, or null if another copy already took it
   */
  claimTreeAgent(sessionId, key = this.treeAgentKey()) {
    const current = this.getTreeAgent(key);
    if (!current || current.sessionId !== sessionId) return null;
    this.setTreeAgent(null, key);
    this.forgetTreeAgentKey(key);
    return current;
  }

  /** Live status of this checkout's background AI worker, or null when idle/gone. */
  treeAgentStatus() {
    const agent = this.getTreeAgent();
    if (!agent?.address) return null;
    const term = terminals().find((t) => t.address === agent.address);
    if (!term || term.state !== "live") return null;
    return term.status || null;
  }

  /** True while this checkout's launched AI worker still owns the working tree. */
  treeAgentBusy(key = this.treeAgentKey()) {
    if (this.treeAgentStartingKeys.has(key)) return true;
    const agent = this.getTreeAgent(key);
    if (!agent || agent.deferredStop) return false;
    // Once `hc run` returns, the worker keeps the button locked until its
    // session is done and the tree is clean (or its terminal is gone and the
    // finish check retires it).
    return true;
  }

  /**
   * Whether another key is already cleaning the exact same checkout, such as a
   * worker started before a reload under the bare key. Two agents on one
   * working tree would race over the same files, so the second start is
   * refused while the first one still runs.
   *
   * @param {string | null} root
   * @param {string | null} on
   * @returns {boolean}
   */
  treeAgentBusyElsewhere(root, on) {
    const key = this.treeAgentKey();
    const rootKey = normalizeCheckoutPath(root ?? "");
    return this.treeAgentKeys().some((otherKey) => {
      if (otherKey === key) return false;
      const agent = this.getTreeAgent(otherKey);
      return (
        Boolean(agent) &&
        normalizeCheckoutPath(agent.root ?? "") === rootKey &&
        (agent.on ?? null) === (on ?? null)
      );
    });
  }

  /**
   * Whether another key is already generating a message for this exact
   * checkout, such as a run started before a reload under the bare key.
   *
   * @param {string | null} root
   * @param {string | null} on
   * @returns {boolean}
   */
  messageAgentBusyElsewhere(root, on) {
    const key = this.messageAgentKey();
    const rootKey = normalizeCheckoutPath(root ?? "");
    return this.messageAgentKeys().some((otherKey) => {
      if (otherKey === key) return false;
      const agent = this.getMessageAgent(otherKey);
      return (
        Boolean(agent) &&
        normalizeCheckoutPath(agent.root ?? "") === rootKey &&
        (agent.on ?? null) === (on ?? null)
      );
    });
  }

  /**
   * The model the next run will use (explicit choice, else the free default).
   * A model this session already exhausted its usage limit on is skipped so
   * the label never advertises a run that would fail at the first prompt;
   * the first non-exhausted preference stands in (the catalog is not read
   * here, so this is still only an approximation of the resolved model).
   */
  cleanAgentModelLabel() {
    const candidate = this.treeAgentModel || shared(CLEAN_AGENT_MODEL_KEY) || CLEAN_AGENT_MODEL;
    if (!this.cleanModelExhausted.has(modelBaseId(candidate))) return candidate;
    return (
      CLEAN_AGENT_MODEL_PREFERENCE.find((id) => !this.cleanModelExhausted.has(modelBaseId(id))) || CLEAN_AGENT_MODEL
    );
  }

  /**
   * Checks whether the `opencode` CLI binary is installed and executable.
   *
   * @param {string} root
   * @param {string | null} on
   * @returns {Promise<boolean>}
   */
  async checkOpencodeInstalled(root, on) {
    try {
      const r = await exec("opencode", ["--version"], { cwd: root, on });
      return r.code === 0;
    } catch {
      return false;
    }
  }

  /**
   * Installs OpenCode via CLI using the official installer from https://opencode.ai/docs/.
   *
   * @param {import("./gpui-kit.js").Context} cx
   */
  installOpencode(cx) {
    const location = this.getLocation();
    const root = this.root || location.cwd;
    const on = this.on ?? location.on;

    if (this.installingOpencode) return;
    this.installingOpencode = true;
    if (this.modalDialog?.type === "clean-model") {
      this.modalDialog.installing = true;
      this.modalDialog.error = null;
    }
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        notify({
          title: "Installing OpenCode CLI",
          body: `Running ${OPENCODE_INSTALL_CMD}…`,
          level: "info",
        });

        const r = await exec("bash", ["-c", OPENCODE_INSTALL_CMD], { cwd: root, on });
        if (r.code !== 0) {
          const detail = (r.stderr || r.stdout).trim() || `Installer exited with code ${r.code}`;
          throw new Error(detail);
        }

        const verified = await this.checkOpencodeInstalled(root, on);
        this.opencodeInstalled = verified;

        notify({
          title: "OpenCode installed successfully",
          body: "OpenCode CLI is now ready to use.",
          level: "success",
        });

        this.cleanModelsCache = null;
        const models = await this.loadCleanAgentModels(root, on, { force: true });

        if (this.modalDialog?.type === "clean-model") {
          this.modalDialog.opencodeInstalled = verified;
          this.modalDialog.installing = false;
          this.modalDialog.models = models;
          this.modalDialog.error = null;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (this.modalDialog?.type === "clean-model") {
          this.modalDialog.installing = false;
          this.modalDialog.error = `CLI installation failed: ${msg.slice(0, 300)}`;
        }
        notify({
          title: "Could not install OpenCode",
          body: msg.length > 500 ? `${msg.slice(0, 500)}…` : msg,
          level: "error",
        });
      } finally {
        this.installingOpencode = false;
        if (this.modalDialog?.type === "clean-model") {
          this.modalDialog.installing = false;
        }
        cx.notify();
      }
    });
  }

  /**
   * Every model `opencode models` reports, with free ones first. When the
   * catalog cannot be read, the known free preference still gives the picker
   * something useful to show.
   */
  async loadCleanAgentModels(root, on, options = {}) {
    const cache = this.cleanModelsCache;
    if (
      !options.force &&
      cache &&
      cache.root === root &&
      cache.on === on &&
      Date.now() - cache.at < 60000
    ) {
      this.opencodeInstalled = cache.installed;
      return cache.models;
    }
    let ids = [];
    let installed = false;
    if (props()?.noOpencode) {
      installed = false;
    } else {
      try {
        const r = await exec("opencode", ["models"], { cwd: root, on });
        if (r.code === 0) {
          installed = true;
          ids = r.stdout
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean);
        }
      } catch {
        // Fall through to version check.
      }
      if (!installed) {
        installed = await this.checkOpencodeInstalled(root, on);
      }
    }
    this.opencodeInstalled = installed;
    if (!ids.length) {
      ids = CLEAN_AGENT_MODEL_PREFERENCE.map((id) => id.split("#")[0]);
      const saved = this.treeAgentModel || shared(CLEAN_AGENT_MODEL_KEY);
      if (saved && !ids.includes(saved.split("#")[0])) {
        ids.unshift(saved.split("#")[0]);
      }
    }
    const models = ids
      .filter((id) => /^[^\s/]+\/[^\s]+$/.test(id))
      .map((id) => ({
        id,
        provider: id.split("/")[0],
        label: cleanModelLabel(id),
        free: isFreeModel(id),
      }))
      .sort(
        (a, b) =>
          Number(b.free) - Number(a.free) ||
          (a.free && b.free ? cleanModelRank(a.id) - cleanModelRank(b.id) : 0) ||
          a.id.localeCompare(b.id)
      );
    this.cleanModelsCache = { at: Date.now(), root, on, models, installed };
    return models;
  }

  /**
   * Resolve a model id: an explicit choice wins, a saved choice is used while
   * it exists, then the free preference list, then any free model. A paid
   * model is only ever used when the person chose it explicitly.
   *
   * Low reasoning is enforced on the result. A model whose low variant failed
   * earlier in this session runs with its default variant instead, so every
   * later start skips the rejected variant. A model whose usage limit this
   * session's worker already hit is skipped by every non-explicit tier, so
   * neither the toolbar nor the recovery picker re-offers it by default.
   */
  resolveCleanAgentModel(models, override = null) {
    const saved = this.treeAgentModel || shared(CLEAN_AGENT_MODEL_KEY);
    const resolved = resolveCleanAgentModelLogic(models, {
      override,
      saved,
      preferences: CLEAN_AGENT_MODEL_PREFERENCE,
      exclude: [...this.cleanModelExhausted],
    });
    return resolved && this.cleanModelNoLow.has(modelBaseId(resolved)) ? modelBaseId(resolved) : resolved;
  }

  /** Remembers that a model has no low reasoning variant, for this session only. */
  rememberCleanModelNoLow(model) {
    const base = modelBaseId(model);
    if (base) this.cleanModelNoLow.add(base);
  }

  /** Remembers that a model exhausted its usage limit, for this session only. */
  rememberCleanModelExhausted(model) {
    const base = modelBaseId(model);
    if (base) this.cleanModelExhausted.add(base);
  }

  /** Models from the selected provider tab, or everything on the All tab. */
  cleanProviderPool(dialog) {
    const models = dialog.models || [];
    return dialog.provider ? models.filter((m) => m.provider === dialog.provider) : models;
  }

  /** What the picker shows: provider tab + search, then free-only or all, with active pinned. */
  cleanVisibleModels(dialog) {
    return filterVisibleCleanModels(dialog.models, {
      provider: dialog.provider,
      query: dialog.search,
      showAll: dialog.showAll,
      activeModel: dialog.activeModel,
    });
  }

  /** Provider tabs with their icons, like a compact browser tab strip. */
  cleanProviderTabs(dialog, t, cx) {
    const groups = new Map();
    for (const model of dialog.models || []) {
      const id = model.provider || "other";
      const group = groups.get(id) || {
        id,
        name: cleanProviderName(id),
        icon: cleanProviderIcon(id),
        count: 0,
        free: 0,
      };
      group.count += 1;
      if (model.free) group.free += 1;
      groups.set(id, group);
    }
    const providers = [...groups.values()].sort((a, b) => {
      const ai = CLEAN_PROVIDER_ORDER.indexOf(a.id);
      const bi = CLEAN_PROVIDER_ORDER.indexOf(b.id);
      return (
        (ai < 0 ? CLEAN_PROVIDER_ORDER.length : ai) -
          (bi < 0 ? CLEAN_PROVIDER_ORDER.length : bi) || a.id.localeCompare(b.id)
      );
    });

    const allModels = dialog.models || [];
    const tab = (id, name, icon, count, free) => {
      const active = (dialog.provider || null) === id;
      const tip = `${name} · ${count} model${count === 1 ? "" : "s"}${
        free > 0 ? ` · ${free} free` : ""
      }`;
      return h_flex()
        .id(id ? `model-provider-${id}` : "model-provider-all")
        .flex_none()
        .h(25)
        .px(7)
        .gap(5)
        .items_center()
        .rounded(5)
        .border_1()
        .border_color(color(active ? t.accent + "66" : t.border))
        .bg(color(active ? t.selected : t.background))
        .cursor_pointer()
        .hover((s) => s.bg(color(t.hover)))
        .tooltip(tip)
        .on_click((_e, cx) => {
          dialog.provider = id;
          const pool = this.cleanProviderPool(dialog);
          if (id && !pool.some((m) => m.free)) dialog.showAll = true;
          const visible = this.cleanVisibleModels(dialog);
          const selBase = String(dialog.selected || "").split("#")[0];
          const activeBase = String(dialog.activeModel || "").split("#")[0];
          if (activeBase && visible.some((m) => m.id === activeBase) && (!selBase || selBase === activeBase)) {
            dialog.selected = dialog.activeModel;
          } else if (!visible.some((m) => m.id === selBase)) {
            dialog.selected = visible[0]?.id || null;
          }
          cx.notify();
        })
        .child(svg(icon).size(11).text_color(color(active ? t.accent : t.dim)))
        .child(div().text_size(10).text_color(color(active ? t.accent : t.muted)).child(name));
    };

    return h_flex()
      .id("model-provider-tabs")
      .flex_none()
      .flex_wrap()
      .gap(4)
      .child(
        tab(
          null,
          "All",
          "mods/git-graph/icons/sparkles.svg",
          allModels.length,
          allModels.filter((m) => m.free).length
        )
      )
      .children(providers.map((p) => tab(p.id, p.name, p.icon, p.count, p.free)));
  }

  /**
   * Prominent card rendered when OpenCode CLI is not found on the machine.
   * Offers direct CLI installation via `curl | bash` or running the installer
   * in a Herdr terminal tab, plus command copying and docs reference.
   */
  renderOpencodeInstallCard(dialog, t, cx) {
    const isInstalling = Boolean(this.installingOpencode || dialog.installing);
    return v_flex()
      .id("opencode-install-card")
      .flex_none()
      .gap(8)
      .p(10)
      .rounded(6)
      .bg(color(t.ansi3 + "14"))
      .border_1()
      .border_color(color(t.ansi3 + "40"))
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(8)
          .child(
            h_flex()
              .items_center()
              .gap(6)
              .child(svg("mods/git-graph/icons/opencode.svg").size(14).text_color(color(t.ansi3)))
              .child(
                div()
                  .font_semibold()
                  .text_size(12)
                  .text_color(color(t.foreground))
                  .child("OpenCode CLI not found")
              )
          )
          .child(
            div()
              .text_size(10)
              .text_color(color(t.muted))
              .cursor_pointer()
              .hover((s) => s.text_color(color(t.foreground)))
              .tooltip(`Open ${OPENCODE_DOCS_URL}`)
              .on_click((_e, cx) => {
                cx.write_to_clipboard(OPENCODE_DOCS_URL);
                notify({
                  title: "URL copied",
                  body: OPENCODE_DOCS_URL,
                  level: "success",
                  timeout: 2000,
                });
                exec("open", [OPENCODE_DOCS_URL]).catch(() => {});
              })
              .child("opencode.ai/docs ↗")
          )
      )
      .child(
        div()
          .text_size(11)
          .text_color(color(t.foreground))
          .child(
            "OpenCode is required for the AI commit worker. Install it using the official CLI installer:"
          )
      )
      .child(
        h_flex()
          .id("opencode-install-cmd-box")
          .w_full()
          .items_center()
          .justify_between()
          .gap(6)
          .px(8)
          .py(5)
          .rounded(4)
          .bg(color(t.background))
          .border_1()
          .border_color(color(t.border))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .font_family(String(settings().font_family ?? "JetBrains Mono"))
              .text_size(10.5)
              .text_color(color(t.foreground))
              .tooltip(OPENCODE_INSTALL_CMD)
              .child(OPENCODE_INSTALL_CMD)
          )
          .child(
            div()
              .id("opencode-copy-cmd-btn")
              .flex_none()
              .px(6)
              .py(2)
              .rounded(3)
              .bg(color(t.hover))
              .cursor_pointer()
              .hover((s) => s.bg(color(t.border)))
              .tooltip("Copy command to clipboard")
              .on_click((_e, cx) => {
                cx.write_to_clipboard(OPENCODE_INSTALL_CMD);
                notify({
                  title: "Command copied",
                  body: OPENCODE_INSTALL_CMD,
                  level: "success",
                  timeout: 2000,
                });
              })
              .child(
                h_flex()
                  .gap(4)
                  .items_center()
                  .child(svg("mods/git-graph/icons/copy.svg").size(11).text_color(color(t.muted)))
                  .child(div().text_size(10).text_color(color(t.muted)).child("Copy"))
              )
          )
      )
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(
            div()
              .id("opencode-install-cli-btn")
              .px(10)
              .py(5)
              .rounded(4)
              .bg(color(t.accent))
              .text_color(color(t.accent_foreground))
              .text_size(11)
              .font_semibold()
              .when(!isInstalling, (b) => b.cursor_pointer().hover((s) => s.opacity(0.9)))
              .when(isInstalling, (b) => b.opacity(0.6).cursor_not_allowed())
              .tooltip("Install OpenCode using curl | bash via CLI")
              .on_click((_e, cx) => {
                if (isInstalling) return;
                this.installOpencode(cx);
              })
              .child(isInstalling ? "Installing OpenCode…" : "Install OpenCode")
          )
          .child(
            div()
              .id("opencode-check-btn")
              .px(8)
              .py(5)
              .rounded(4)
              .border_1()
              .border_color(color(t.border))
              .bg(color(t.background))
              .text_color(color(t.muted))
              .text_size(11)
              .cursor_pointer()
              .hover((s) => s.bg(color(t.hover)).text_color(color(t.foreground)))
              .tooltip("Check if OpenCode is now installed")
              .on_click((_e, cx) => {
                const root = this.root || this.getLocation().cwd;
                const on = this.on ?? this.getLocation().on;
                dialog.loading = true;
                cx.notify();
                cx.spawn(async (cx) => {
                  this.cleanModelsCache = null;
                  const models = await this.loadCleanAgentModels(root, on, { force: true });
                  if (this.modalDialog !== dialog) return;
                  dialog.models = models;
                  dialog.opencodeInstalled = Boolean(this.opencodeInstalled);
                  dialog.loading = false;
                  cx.notify();
                });
              })
              .child("Check again")
          )
      );
  }

  /**
   * Opens a model picker for the AI worker. It is used both as an explicit
   * choice (right-click the toolbar button or the branch-menu entry) and as
   * the recovery path when the preferred model cannot start.
   */
  openCleanAgentModelPicker(cx, error = null, provider = null, intent = "clean") {
    this.closeContextMenu();
    const location = this.getLocation();
    const root = this.root || location.cwd;
    const on = this.on ?? location.on;
    const searchInput = InputState.new({ placeholder: "Search models…" });
    const currentModel = this.cleanAgentModelLabel();
    const dialog = {
      type: "clean-model",
      intent,
      models: [],
      selected: currentModel,
      activeModel: currentModel,
      search: "",
      searchInput,
      provider,
      showAll: false,
      loading: true,
      error,
      opencodeInstalled: this.opencodeInstalled,
      installing: this.installingOpencode,
    };
    this.modalDialog = dialog;
    this.modalInput = searchInput;
    this.modalTagMessageInput = null;
    searchInput.on("change", (_e, cx) => {
      if (this.modalDialog !== dialog) return;
      dialog.search = searchInput.value().trim();
      const visible = this.cleanVisibleModels(dialog);
      const selBase = String(dialog.selected || "").split("#")[0];
      const activeBase = String(dialog.activeModel || "").split("#")[0];
      if (activeBase && visible.some((m) => m.id === activeBase) && (!selBase || selBase === activeBase)) {
        dialog.selected = dialog.activeModel;
      } else if (!visible.some((m) => m.id === selBase)) {
        dialog.selected = visible[0]?.id || null;
      }
      cx.notify();
    });
    searchInput.on("submit", (_e, cx) => this.submitModal(cx));
    this.focusModalInput(cx);
    cx.notify();

    cx.spawn(async (cx) => {
      const models = await this.loadCleanAgentModels(root, on, { force: true });
      if (this.modalDialog !== dialog) return;
      dialog.opencodeInstalled = Boolean(this.opencodeInstalled);
      dialog.models = models;
      // No override here: the saved model must go through the normal tiers
      // so a model this session already exhausted (`cleanModelExhausted`)
      // is skipped instead of being re-preselected as the retry. Passing
      // `currentModel` as the override would always win and recreate the
      // limit loop the recovery picker is meant to break.
      const activeModel = this.resolveCleanAgentModel(models);
      dialog.activeModel = activeModel;
      const visible = this.cleanVisibleModels(dialog);
      const activeBase = String(activeModel || "").split("#")[0];
      if (activeModel && visible.some((m) => m.id === activeBase)) {
        dialog.selected = activeModel;
      } else {
        dialog.selected = visible[0]?.id || null;
      }
      dialog.loading = false;
      if (!models.length) dialog.error = error || "No OpenCode models were found.";
      cx.notify();
    });
  }

  /** Fallback session id used only if `opencode api POST /api/session` fails. */
  treeAgentSessionId() {
    return `ses_gitgraph${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  }

  /**
   * Creates an OpenCode session through the API so OpenCode mints a genuine
   * session id. OpenCode's free-tier backend rejects synthetic `--session` ids
   * with `provider.free-limit` ("Free usage limit reached"), so pre-creating
   * the session lets free models work the same way as interactive `opencode`.
   *
   * @param {string} root
   * @param {string | null} on
   * @returns {Promise<string>}
   */
  async createTreeAgentSession(root, on) {
    try {
      const body = root ? JSON.stringify({ location: { directory: root } }) : "{}";
      const r = await exec("opencode", ["api", "POST", "/api/session", "-d", body], { cwd: root, on });
      if (r.code === 0) {
        const payload = JSON.parse(r.stdout);
        const id = payload?.data?.id ?? payload?.id;
        if (typeof id === "string" && id.trim()) return id.trim();
      }
    } catch {}
    return this.treeAgentSessionId();
  }

  /** The spinner GIF that contrasts with the current theme's toast background. */
  treeAgentSpinnerIcon() {
    const t = theme();
    return isLightColor(t?.popover ?? t?.surface ?? t?.background)
      ? CLEAN_AGENT_SPINNER_ON_LIGHT
      : CLEAN_AGENT_SPINNER_ON_DARK;
  }

  /**
   * A short repository name for the worker's toasts, so several spaces running
   * at once never produce identical messages.
   *
   * @param {{ root?: string | null; name?: string }} agent
   * @returns {string}
   */
  treeAgentWhere(agent) {
    const parts = String(agent?.root || "")
      .split(/[\\/]/)
      .filter(Boolean);
    return parts[parts.length - 1] || agent?.name || "repository";
  }

  /**
   * Shows the persistent progress toast while the AI worker runs. The GIF
   * icon spins natively and the toast stays up until `closeTreeAgentToast`,
   * so the person can see that the process is still happening.
   *
   * @param {{ address: string | null; name: string }} agent
   * @param {string} model
   * @returns {string} the toast overlay id
   */
  showTreeAgentProgressToast(agent, model) {
    const generatingMessage = agent?.kind === "commit-message";
    return notify({
      title: generatingMessage ? "Generating commit message" : `${CLEAN_AGENT_LABEL} is cleaning the tree`,
      body: `${this.treeAgentWhere(agent)} · ${cleanModelLabel(model)} · click to peek`,
      level: "info",
      icon: this.treeAgentSpinnerIcon(),
      timeout: CLEAN_AGENT_TOAST_TIMEOUT,
      ...(agent.address
        ? {
            action: {
              name: "terminal.peek",
              args: { terminal: agent.address },
              close: false,
            },
          }
        : {}),
    });
  }

  /**
   * Dismisses the worker's progress toast once it is no longer running.
   *
   * @param {Record<string, any> | null} agent the worker whose toast to close
   */
  closeTreeAgentToast(agent) {
    if (agent?.toastId) closeOverlay(agent.toastId);
    if (agent) agent.toastId = null;
  }

  /**
   * Watches whether the user is peeking at the background AI commit worker.
   * Clicking the progress toast or peek button opens the peek overlay (which
   * dismisses the toast). When the user closes the peek window, bringing back
   * the persistent spinning progress toast keeps the worker visible.
   *
   * @param {import("./gpui-kit.js").Context} [cx]
   */
  syncTreeAgentPeek(cx) {
    const win = herdrWindow();
    if (win && win.active === false) return;
    const f = focused();
    for (const key of this.aiWorkerKeys()) {
      const agent = this.getTreeAgent(key);
      if (!agent?.address) continue;
      const isPeeking = isPeekingTerminal(f, agent.address);
      const wasPeeking = Boolean(agent.peekOpen);
      const transition = resolvePeekTransition(isPeeking, wasPeeking);
      if (transition === "opened") {
        const latest = this.getTreeAgent(key);
        if (latest && latest.sessionId === agent.sessionId && !latest.peekOpen) {
          this.setTreeAgent({ ...latest, peekOpen: true }, key);
        }
      } else if (transition === "closed") {
        const latest = this.getTreeAgent(key);
        if (latest && latest.sessionId === agent.sessionId && latest.peekOpen) {
          this.setTreeAgent({ ...latest, peekOpen: false }, key);
          if (this.treeAgentBusy(key)) {
            this.closeTreeAgentToast(latest);
            const model = latest.model || this.cleanAgentModelLabel();
            const toastId = this.showTreeAgentProgressToast(latest, model);
            const updated = this.getTreeAgent(key);
            if (updated && updated.sessionId === latest.sessionId) {
              this.setTreeAgent({ ...updated, toastId, peekOpen: false }, key);
            }
            if (cx) cx.notify();
          }
        }
      }
    }
  }

  /**
   * Polls every space's worker. Each copy of the mod runs this timer, so a run
   * that finishes while another space is selected still settles its toast and
   * terminal instead of waiting for that space to be shown again.
   *
   * @param {import("./gpui-kit.js").Context} cx
   */
  pollTreeAgents(cx) {
    const keys = this.aiWorkerKeys();
    if (!keys.length) return;
    this.syncTreeAgentPeek(cx);
    for (const key of keys) {
      const agent = this.getTreeAgent(key);
      if (agent) this.pollTreeAgent(cx, key, agent);
    }
  }

  /**
   * OpenCode Mini never reports OSC 7501 status, so poll its session. The
   * session is idle once `time.idle` is at or after `time.busy`. When it
   * settles, `checkTreeAgentFinished` decides whether the worker is done.
   *
   * Polls one space's background AI commit session for status changes.
   * Abandons hung requests after 30 s and ignores superseded poll generations.
   *
   * @param {import("./gpui-kit.js").Context} cx
   * @param {string} key the space key that owns this worker
   * @param {Record<string, any>} [agent]
   */
  pollTreeAgent(cx, key, agent = this.getTreeAgent(key)) {
    if (!agent?.sessionId) return;
    // A failed run waits for a visible view of that checkout to offer the
    // retry instead of being re-queried by hidden copies or other repositories.
    if (agent.deferredStop && (key !== this.treeAgentKey() || !this.isViewVisible())) return;
    // Every open copy of the mod runs this timer, but only one may hold the
    // poll lease, so the session is queried once per interval, not once per copy.
    const now = Date.now();
    if (agent.pollUntil && agent.pollUntil > now) return;

    const term = terminals().find((t) => t.address === agent.address);
    // A missing address means `hc run`'s JSON was unusable; follow the session
    // instead of treating the worker as already gone.
    const live = agent.address ? Boolean(term) && term.state === "live" : true;
    const elapsed = now - (agent.startedAt || 0);

    // `hc run` returns before the terminal shows up; give it a moment.
    if (!live && !agent.found && elapsed < 15000) return;
    if (!live || (!agent.found && elapsed > 30000)) {
      const gone = { ...agent, busy: false, idleSince: agent.idleSince || now };
      this.checkTreeAgentFinished(cx, gone, key);
      return;
    }

    this.setTreeAgent({ ...agent, pollUntil: now + CLEAN_AGENT_POLL_LEASE_MS }, key);
    cx.spawn(async (cx) => {
      let settled = false;
      try {
        const r = await exec("opencode", ["api", "GET", `/api/session/${agent.sessionId}`], {
          cwd: agent.root,
          on: agent.on,
        });
        if (this.getTreeAgent(key)?.sessionId !== agent.sessionId) return;
        if (r.code !== 0) return;
        const payload = JSON.parse(r.stdout);
        const session = payload?.data ?? payload;
        const time = session?.time ?? {};
        const started = time.busy || time.created;
        let failed = session?.outcome === "failed" || session?.outcome === "error" || Boolean(session?.error);
        let busy = !failed && Boolean(started) && (!time.idle || time.idle < started);

        let error = {};
        if (failed && !agent.errorMessage) {
          const sessionInfo = await this.readTreeAgentSession(agent);
          if (sessionInfo?.error) {
            error = {
              errorMessage: sessionInfo.error.errorMessage,
              errorType: sessionInfo.error.errorType,
            };
          }
        } else if (busy && !agent.errorMessage && (!agent.lastSessionCheck || Date.now() - agent.lastSessionCheck > 10000)) {
          const sessionInfo = await this.readTreeAgentSession(agent);
          if (sessionInfo?.error) {
            failed = true;
            busy = false;
            error = {
              errorMessage: sessionInfo.error.errorMessage,
              errorType: sessionInfo.error.errorType,
              lastSessionCheck: Date.now(),
            };
          } else {
            error = { lastSessionCheck: Date.now() };
          }
        }
        // Re-read after the await: another copy may have claimed the worker
        // meanwhile, and writing back would revive it.
        const latest = this.getTreeAgent(key);
        if (latest?.sessionId !== agent.sessionId) return;

        const next = { ...latest, ...error, pollUntil: 0, found: true, busy };
        if (failed) {
          next.failed = true;
          next.idleSince = latest.idleSince || Date.now();
        } else if (busy) {
          next.sawBusy = true;
          next.idleSince = null;
        } else if (latest.busy !== false) {
          next.idleSince = Date.now();
        }
        this.setTreeAgent(next, key);
        settled = true;
        cx.notify();
        if (!busy) this.checkTreeAgentFinished(cx, next, key);
      } catch {
        // The API may not be available; the terminal-status fallback applies.
      } finally {
        if (!settled) this.releaseTreeAgentPoll(agent.sessionId, key);
      }
    });
  }

  /** Clears this copy's poll lease after a poll that did not write its result. */
  releaseTreeAgentPoll(sessionId, key) {
    const latest = this.getTreeAgent(key);
    if (latest?.sessionId === sessionId && latest.pollUntil) {
      this.setTreeAgent({ ...latest, pollUntil: 0 }, key);
    }
  }

  /**
   * Reads the OpenCode session message history and extracts the worker outcome,
   * error details, and any final assistant explanation.
   *
   * @param {{ sessionId: string; root: string; on: string | null }} agent
   * @returns {Promise<{
   *   error: { errorMessage: string; errorType?: string } | null;
   *   outcome: string | null;
   *   lastText: string;
   *   intentionallySkipped: boolean;
   *   justification: string;
   * }>}
   */
  async readTreeAgentSession(agent) {
    try {
      const mRes = await exec("opencode", ["api", "GET", `/api/session/${agent.sessionId}/message`], {
        cwd: agent.root,
        on: agent.on,
      });
      if (mRes.code !== 0) {
        return { error: null, outcome: null, lastText: "", intentionallySkipped: false, justification: "" };
      }
      const mData = JSON.parse(mRes.stdout);
      return parseTreeAgentSession(mData);
    } catch {
      return { error: null, outcome: null, lastText: "", intentionallySkipped: false, justification: "" };
    }
  }

  /**
   * One space's session went idle (or its terminal ended). A clean tree means
   * the worker did its job: report the new commits and close its tab. A dirty
   * tree with a dead terminal means it failed, so offer another model.
   *
   * @param {import("./gpui-kit.js").Context} cx
   * @param {Record<string, any>} agent
   * @param {string} key the space key that owns this worker
   */
  checkTreeAgentFinished(cx, agent, key) {
    if (this.getTreeAgent(key)?.sessionId !== agent.sessionId) return;
    if (agent.kind === "commit-message") {
      this.checkCommitMessageAgentFinished(cx, agent, key);
      return;
    }
    const term = terminals().find((t) => t.address === agent.address);
    const live = agent.address ? Boolean(term) && term.state === "live" : true;
    const idleMs = Date.now() - (agent.idleSince || agent.startedAt || Date.now());
    // The first poll can catch the session before its prompt starts. Only a
    // session that has been busy, or an exited terminal, may finish the run.
    const settled = live
      ? agent.failed ||
        (agent.busy === false && ((agent.sawBusy && idleMs >= 3000) || (!agent.sawBusy && idleMs >= 30000)))
      : true;
    if (!settled) return;
    // Throttle and in-flight state are per copy and per worker: they only
    // limit this copy's git calls. The shared claim below decides the outcome
    // for every copy in that space.
    const check = this.treeAgentChecks.get(key);
    if (check?.inFlight) return;
    if (check?.sessionId === agent.sessionId && Date.now() - check.at < 5000) return;
    this.treeAgentChecks.set(key, { sessionId: agent.sessionId, at: Date.now(), inFlight: true });

    cx.spawn(async (cx) => {
      try {
        const now = terminals().find((t) => t.address === agent.address);
        if (now && now.state === "live" && agent.busy !== false && !agent.failed) return;

        const status = await exec(
          "git",
          [...READ, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"],
          { cwd: agent.root, on: agent.on }
        );
        if (this.getTreeAgent(key)?.sessionId !== agent.sessionId) return;
        if (status.code !== 0) return;

        // A linked worktree nested in this checkout is not pending work. Without
        // this filter the worker would see `.worktrees/<slug>/` forever and
        // never report a clean tree (or would stage it as a gitlink).
        const wtList = await exec("git", [...READ, "worktree", "list", "--porcelain"], {
          cwd: agent.root,
          on: agent.on,
        });
        if (this.getTreeAgent(key)?.sessionId !== agent.sessionId) return;
        const checkouts = wtList.code === 0 ? parseWorktreeList(wtList.stdout) : [];
        const worktreePrefixes = linkedWorktreePrefixes(agent.root, checkouts);
        const dirtyEntries = status.stdout
          .split("\0")
          .filter(Boolean)
          .filter((entry) => !isLinkedWorktreePath(entry.slice(3), worktreePrefixes));

        let commitCount = 0;
        let largeCommit = null;
        const from = agent.headBefore;
        const countArgs = from ? ["rev-list", "--count", `${from}..HEAD`] : ["rev-list", "--count", "HEAD"];
        const count = await exec("git", countArgs, { cwd: agent.root, on: agent.on });
        if (count.code === 0) commitCount = Number(count.stdout.trim()) || 0;
        if (commitCount > 0 && from) {
          const stats = await exec(
            "git",
            [...READ, "log", "--format=%H%x1f%s", "--numstat", "--no-renames", `${from}..HEAD`],
            { cwd: agent.root, on: agent.on }
          );
          if (stats.code === 0) largeCommit = findLargeCommit(stats.stdout, CLEAN_AGENT_LARGE_COMMIT_LINES);
        }

        const isClean = dirtyEntries.length === 0;

        // If new commits were created, the worker succeeded even if some untracked
        // user files (like .env) were intentionally preserved.
        if (commitCount > 0) {
          this.finishTreeAgent(agent, cx, commitCount, key, largeCommit, isClean);
          return;
        }

        // If the working tree is completely clean, finish with success.
        if (isClean) {
          this.finishTreeAgent(agent, cx, 0, key, null, true);
          return;
        }

        // The working tree is still dirty and no new commits were made. Inspect the session.
        const sessionInfo = await this.readTreeAgentSession(agent);
        const hasError = Boolean(sessionInfo.error?.errorMessage);

        // If the agent cleanly completed its evaluation and explained why it did not commit
        // (e.g. files intentionally preserved per AGENTS.md), do not treat it as a crash or open the retry picker.
        if (!hasError && (sessionInfo.intentionallySkipped || sessionInfo.outcome === "succeeded" || sessionInfo.lastText)) {
          this.finishTreeAgentWithJustification(
            agent,
            cx,
            key,
            sessionInfo.justification || "No commits created according to project rules."
          );
          return;
        }

        // If the run suffered a real error or terminal exited unexpectedly, report the failure.
        if (!live || agent.failed || hasError) {
          if (key !== this.treeAgentKey() || !this.isViewVisible()) {
            if (!agent.stopNotified) {
              const err = sessionInfo.error || (agent.errorMessage ? { errorMessage: agent.errorMessage } : {});
              const detail =
                agent.errorMessage ||
                err.errorMessage ||
                (!live
                  ? "The worker terminal exited before commits were completed."
                  : "The AI model stopped before the tree was clean.");
              const latest = this.getTreeAgent(key);
              if (latest?.sessionId !== agent.sessionId) return;
              this.closeTreeAgentToast(latest);
              this.closeTreeAgentTab(latest);
              this.setTreeAgent(
                {
                  ...latest,
                  ...err,
                  errorMessage: latest.errorMessage || detail,
                  toastId: null,
                  deferredStop: true,
                  stopNotified: true,
                },
                key
              );
              const isLimit = isCleanAgentLimitError({ ...err, errorMessage: detail });
              if (isLimit) this.rememberCleanModelExhausted(agent.model);
              notify({
                title: isLimit ? "AI usage limit reached" : "AI commit worker stopped",
                body: `${this.treeAgentWhere(agent)} · ${detail.slice(0, 300)} · Open its Git Graph to retry.`,
                level: "error",
              });
            }
            return;
          }

          // Claim first: a copy that loses the claim must not report the stop again.
          const claimed = this.claimTreeAgent(agent.sessionId, key);
          if (!claimed) return;
          this.treeAgentStartingKeys.delete(key);
          this.closeTreeAgentToast(claimed);
          this.closeTreeAgentTab(claimed);
          // Only this checkout's visible view reaches this branch, so its prompt
          // describes the same repository as the failed worker.
          const failure =
            sessionInfo.error ||
            (claimed.errorMessage ? { errorMessage: claimed.errorMessage, errorType: claimed.errorType } : null);
          const variantFallback = cleanAgentVariantFallback(claimed.model, failure);
          if (variantFallback) {
            this.retryTreeAgentDefault(
              cx,
              key,
              {
                root: this.root,
                on: this.on,
                prompt: this.treeCleanupPrompt(),
                headBefore: claimed.headBefore,
                model: claimed.model,
              },
              variantFallback
            );
            return;
          }
          this.reportTreeAgentStopped(cx, claimed, live, sessionInfo.error);
          return;
        }

        // Live terminal that settled without committing and without error:
        if (live && settled) {
          this.finishTreeAgentWithJustification(
            agent,
            cx,
            key,
            sessionInfo.justification || "Worker finished without creating commits."
          );
          return;
        }
      } finally {
        const latest = this.treeAgentChecks.get(key);
        if (latest?.sessionId === agent.sessionId) latest.inFlight = false;
        cx.notify();
      }
    });
  }

  /**
   * One message-only worker's session went idle (or its terminal ended). The
   * staged diff was already read by the model; this only collects the message
   * it wrote, applies it to the commit box and closes the terminal. Only the
   * visible view of that checkout applies it, so a run that finishes after
   * switching spaces is picked up when that view polls again.
   *
   * @param {import("./gpui-kit.js").Context} cx
   * @param {Record<string, any>} agent
   * @param {string} key the message worker's checkout key
   */
  checkCommitMessageAgentFinished(cx, agent, key) {
    if (this.getMessageAgent(key)?.sessionId !== agent.sessionId) return;
    const term = terminals().find((t) => t.address === agent.address);
    const live = agent.address ? Boolean(term) && term.state === "live" : true;
    const idleMs = Date.now() - (agent.idleSince || agent.startedAt || Date.now());
    const settled = live
      ? agent.failed ||
        (agent.busy === false &&
          // Message runs are short; they do not need the clean worker's 30 s
          // first-poll grace when the busy phase was never observed.
          ((agent.sawBusy && idleMs >= 3000) || (!agent.sawBusy && idleMs >= 8000)))
      : true;
    if (!settled) return;
    // The message can only land in this checkout's commit box.
    if (key !== this.messageAgentKey() || !this.isViewVisible()) return;

    const check = this.commitMsgChecks.get(key);
    if (check?.inFlight) return;
    if (check?.sessionId === agent.sessionId && Date.now() - check.at < 5000) return;
    this.commitMsgChecks.set(key, { sessionId: agent.sessionId, at: Date.now(), inFlight: true });

    cx.spawn(async (cx) => {
      try {
        const now = terminals().find((t) => t.address === agent.address);
        if (now && now.state === "live" && agent.busy !== false && !agent.failed) return;

        let message = "";
        // Never trust an arbitrary path from shared state for cat/rm: only the
        // hand-off file this module names is read and cleaned up.
        const msgPath =
          typeof agent.msgPath === "string" &&
          /\/herdr-commit-message-[A-Za-z0-9-]+\.txt$/.test(agent.msgPath)
            ? agent.msgPath
            : null;
        if (msgPath) {
          const read = await exec("cat", [msgPath], { cwd: agent.root, on: agent.on });
          if (this.getMessageAgent(key)?.sessionId !== agent.sessionId) return;
          if (read.code === 0) message = extractCommitMessage(read.stdout);
        }
        const sessionInfo = await this.readTreeAgentSession(agent);
        if (this.getMessageAgent(key)?.sessionId !== agent.sessionId) return;
        if (!message) message = extractCommitMessage(sessionInfo.lastText);

        // The hand-off file is never left behind, even when the run failed.
        if (msgPath) {
          await exec("rm", ["-f", msgPath], { cwd: agent.root, on: agent.on });
        }

        const claimed = this.claimMessageAgent(agent.sessionId, key);
        if (!claimed) return;
        this.commitMsgStartingKeys.delete(key);
        this.closeTreeAgentToast(claimed);
        this.closeTreeAgentTab(claimed);

        if (message) {
          const applied = this.applyGeneratedCommitMessage(message, claimed);
          if (applied) {
            notify({
              title: "Commit message generated",
              body: message.split("\n")[0].slice(0, 120),
              level: "success",
            });
          } else {
            notify({
              title: "Commit message discarded",
              body: "The commit box changed while the message was being generated.",
              level: "info",
            });
          }
        } else {
          const detail =
            sessionInfo.error?.errorMessage ||
            (!live
              ? "The worker terminal exited before producing a message."
              : "The model finished without writing a commit message.");
          // Same session skip as the clean worker: a limit-exhausted model
          // should not be resolved again for the next message request.
          if (isCleanAgentLimitError(sessionInfo.error || detail)) this.rememberCleanModelExhausted(claimed.model);
          notify({
            title: "Could not generate a commit message",
            body: `${this.treeAgentWhere(agent)} · ${detail.slice(0, 300)}`,
            level: "error",
          });
        }
        cx.notify();
      } finally {
        const latest = this.commitMsgChecks.get(key);
        if (latest?.sessionId === agent.sessionId) latest.inFlight = false;
        cx.notify();
      }
    });
  }

  /**
   * Puts a generated message in the commit box, cancelling Amend first so the
   * message always describes the staged diff instead of rewriting HEAD. Returns
   * false when the commit box moved on (a commit ran, or the checkout changed)
   * while the message was generated, so a stale message is never inserted.
   *
   * @param {string} message
   * @param {{ root?: string | null; on?: string | null; requestToken?: number }} agent
   * @returns {boolean}
   */
  applyGeneratedCommitMessage(message, agent) {
    if (!message || !this.commitInput) return false;
    if ((this.root ?? null) !== (agent.root ?? null) || (this.on ?? null) !== (agent.on ?? null)) return false;
    if (agent.requestToken != null && agent.requestToken !== this.commitRequestToken) return false;
    this.commitAmendToken = (this.commitAmendToken ?? 0) + 1;
    this.commitAmend = false;
    this.commitAmendLoading = false;
    this.commitAmendTarget = null;
    this.commitAmendPending = null;
    this.commitInput.set_value(message);
    this.commitMessage = message;
    this.commitDraft = message;
    this.commitError = null;
    return true;
  }

  /**
   * Reports a worker that stopped with a dirty tree and offers another model.
   * Called only by the copy that claimed the worker.
   *
   * @param {import("./gpui-kit.js").Context} cx
   * @param {Record<string, any>} agent the claimed worker
   * @param {boolean} live whether its terminal was still running
   * @param {{ errorMessage?: string; errorType?: string } | null} [errObj]
   */
  async reportTreeAgentStopped(cx, agent, live, errObj = null) {
    let errorMessage = agent.errorMessage || errObj?.errorMessage;
    let errorType = agent.errorType || errObj?.errorType;
    if (!errorMessage) {
      const sessionInfo = await this.readTreeAgentSession(agent);
      errorMessage = sessionInfo.error?.errorMessage;
      errorType = sessionInfo.error?.errorType;
    }
    const isLimit = isCleanAgentLimitError({ errorMessage, errorType });
    // A limit failure must not leave the failed model preselected in the
    // recovery picker (or resolved again by the toolbar): remember it before
    // opening the picker so resolution falls through to the next model.
    if (isLimit) this.rememberCleanModelExhausted(agent.model);
    const title = isLimit ? "AI usage limit reached" : "AI commit worker stopped";
    const detail = errorMessage
      ? errorMessage
      : !live
      ? "The worker terminal exited before commits were completed."
      : "The AI model stopped before the tree was clean.";

    if (!agent.stopNotified) {
      notify({
        title,
        body: `${this.treeAgentWhere(agent)} · ${detail.slice(0, 300)} · Choose another model to continue.`,
        level: "error",
      });
    }
    this.openCleanAgentModelPicker(
      cx,
      `${isLimit ? "⚠️ Usage limit reached: " : ""}${detail}\n\nChoose another model to retry.`
    );
    cx.notify();
  }

  /** Kill the worker terminal and close the tab/pane that showed it. */
  closeTreeAgentTab(agent) {
    const address = agent?.address;
    const pane = address ? panes().find((p) => p.terminal === address) : null;
    const tab = pane ? spaces().flatMap((s) => s.tabs).find((t) => t.id === pane.tab) : null;
    if (address) run("terminal.kill", { terminal: address });
    if (tab && tab.panes <= 1) {
      run("tab.close", { id: tab.id });
    } else if (pane) {
      run("pane.close", { pane: pane.pane });
    }
  }

  /**
   * The commits landed (or tree settled): close the worker for good.
   *
   * @param {Record<string, any>} agent the claimed worker
   * @param {import("./gpui-kit.js").Context} cx
   * @param {number} commitCount new commits since `agent.headBefore`
   * @param {string} key the worker's checkout key
   * @param {{ hash: string, added: number, deleted: number, changed: number } | null} [largeCommit] a new commit that may bundle unrelated changes
   * @param {boolean} [isClean=true] whether the working tree is completely clean
   */
  finishTreeAgent(agent, cx, commitCount, key, largeCommit = null, isClean = true) {
    // Only the copy that wins the claim reports success; the rest stop here,
    // so one finished worker produces one toast no matter how many copies are open.
    const claimed = this.claimTreeAgent(agent.sessionId, key);
    if (!claimed) return;
    this.treeAgentStartingKeys.delete(key);
    this.closeTreeAgentToast(claimed);
    this.closeTreeAgentTab(claimed);
    const large = largeCommit && largeCommit.changed >= CLEAN_AGENT_LARGE_COMMIT_LINES ? largeCommit : null;
    const countText =
      commitCount > 0
        ? `${commitCount} new commit${commitCount === 1 ? "" : "s"} · ${isClean ? "working tree clean" : "some files preserved"} · background worker stopped`
        : isClean
        ? "Working tree is clean · background worker stopped"
        : "No commits created · background worker stopped";
    notify({
      title: large ? "AI commit worker finished · review large commit" : "AI commit worker finished",
      body: `${this.treeAgentWhere(agent)} · ${countText}${
        large
          ? ` · ${large.hash.slice(0, 7)} changed ${large.changed} lines — it may bundle unrelated changes`
          : ""
      }`,
      level: large ? "warning" : "success",
    });
    // A copy showing that checkout refreshes it now; another repository's copy
    // would only sweep its own tree, so leave that to the visible graph's timer.
    if (key === this.treeAgentKey()) this.refresh(cx);
    cx.notify();
  }

  /**
   * The worker finished cleanly but made 0 commits, providing an explanation
   * (e.g. files intentionally preserved per AGENTS.md rules).
   *
   * @param {Record<string, any>} agent the claimed worker
   * @param {import("./gpui-kit.js").Context} cx
   * @param {string} key the worker's checkout key
   * @param {string} justification brief rationale provided by the agent
   */
  finishTreeAgentWithJustification(agent, cx, key, justification) {
    const claimed = this.claimTreeAgent(agent.sessionId, key);
    if (!claimed) return;
    this.treeAgentStartingKeys.delete(key);
    this.closeTreeAgentToast(claimed);
    this.closeTreeAgentTab(claimed);
    notify({
      title: "AI commit worker finished · no commits",
      body: `${this.treeAgentWhere(agent)} · ${justification || "No commits created according to project rules."}`,
      level: "info",
    });
    if (key === this.treeAgentKey()) this.refresh(cx);
    cx.notify();
  }

  /** A unique, human-readable `hc run` name for a background AI terminal. */
  treeAgentName(prefix = "clean") {
    const slug =
      String(this.currentBranch || "tree")
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 22) || "tree";
    const base = `${prefix}-${slug}`.slice(0, 28);
    let name = base;
    let suffix = 2;
    while (terminals().some((t) => t.name === name && t.state === "live")) {
      name = `${base.slice(0, 28)}-${suffix++}`;
    }
    return name;
  }

  /** The first message the cleanup agent receives: current state and hard rules. */
  treeCleanupPrompt() {
    const branch = this.currentBranch || "HEAD";
    const files = this.workingTreeFiles;
    const shown = files.slice(0, 24).map((f) => {
      const status = f.status === "U" ? "conflict" : f.fresh ? "??" : f.status;
      return `- ${status} ${f.path}`;
    });
    if (files.length > shown.length) shown.push(`- …and ${files.length - shown.length} more`);
    const op = this.inProgressOp;
    const operation = op
      ? `An operation is in progress: ${op.type}${
          op.conflicts > 0 ? ` with ${op.conflicts} conflicted file${op.conflicts === 1 ? "" : "s"}` : ""
        }.`
      : "No merge, rebase, cherry-pick, or revert is in progress.";

    return [
      `Clean the Git working tree in this repository (${this.root}).`,
      `Current branch: ${branch}.`,
      `Uncommitted files: ${files.length}.`,
      operation,
      shown.length ? `Changed paths:\n${shown.join("\n")}` : "",
      "Work only on the current branch. Do not create or switch branches or worktrees.",
      "Never stage nested repositories or linked worktrees (for example paths under .worktrees/). They are separate checkouts, not project content: staging one records a gitlink and loses the worktree's files. Leave them untracked.",
      "The user explicitly triggered this cleanup action to commit pending work (source code, tests, documentation, task plans, and project configurations). Even if an AGENTS.md, task note, or historical doc mentions that a file was temporarily uncommitted or WIP, the user's intent now is to review, stage, and commit meaningful work rather than leaving it behind. The ONLY files you should leave uncommitted or untracked are actual local secrets/credentials (e.g. .env, unless .env.example), files that explicitly belong in .gitignore, and nested repositories or linked worktrees (for example paths under .worktrees/).",
      "Read the repository's AGENTS.md, CLAUDE.md, and CONTRIBUTING.md for project conventions and test commands, but adhere to the above user mandate to commit pending work.",
      "Load and follow the @git-change-workflow skill for commit slicing and Conventional Commit messages. This task is an explicit exception to its branch rule: commit on the current branch.",
      "If a merge, rebase, cherry-pick, or revert is in progress, understand and resolve every conflict, stage the resolutions, and complete the operation non-interactively with `git -c core.editor=true merge --continue` (or rebase/cherry-pick/revert --continue). Always pass -m to git commit.",
      "Before the first commit, inspect the full diff and plan the slices: each slice is one logical change that can be reviewed, reverted, or cherry-picked alone.",
      "Stage only the hunks that belong to one slice. A file is not a slice: when a file mixes concerns (for example, a UI file touched by several features), use `git add -p` or split its diff and `git apply --cached`. Never commit a file that contains more than one independent change.",
      "Keep each feature's integration hunks in its own commit; do not defer all integration to a final 'UI' commit.",
      "Example: if one file contains sticky scrolling, visibility checks, and model controls, that is three commits, not one; include the related imports and call sites in each.",
      "If a commit subject needs 'and' to name two unrelated features, or the staged diff needs two summaries, split it. Keep the subject at 72 characters or fewer.",
      "Validate each slice with the repository's quick check before committing it; do not reuse a test run from before the commits.",
      "Never run git push or any remote-writing command. Do not fetch, force-push, rewrite history, reset --hard, or discard user work. Do not run git clean or amend existing commits.",
      "Do not run sync.sh, herdr-app, or touch ~/.config/herdr-app: herdr-git-graph manages synchronization and UI lifecycle automatically.",
      "Before reporting success, review every new commit with `git log --stat` and confirm no commit mixes unrelated concerns. If one does, do not rewrite history; report exactly which commit and why.",
      "When done, report the commits you created and confirm the working tree is clean. If there is genuinely nothing to commit (e.g. only secrets/ignored files remain) and no operation to finish, explain your reasoning clearly and stop.",
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  /**
   * The first message the message-only agent receives. Very delimited: read the
   * staged diff, write one commit message to a hand-off file, touch nothing.
   *
   * @param {string | null} msgPath absolute path the model writes the message to
   * @returns {string}
   */
  commitMessagePrompt(msgPath) {
    const branch = this.currentBranch || "HEAD";
    const staged = this.workingTreeFiles.filter((f) => f.state?.staged);
    const shown = staged.slice(0, 24).map((f) => {
      const status = f.state?.conflict ? "U" : f.state?.indexStatus || f.status || "M";
      return `- ${status} ${f.path}`;
    });
    if (staged.length > shown.length) shown.push(`- …and ${staged.length - shown.length} more`);

    return [
      `Write one Git commit message for the staged changes in this repository (${this.root}).`,
      `Current branch: ${branch}.`,
      `Staged files: ${staged.length}.`,
      shown.length ? `Staged paths:\n${shown.join("\n")}` : "",
      "Run `git diff --cached --no-color` to read exactly what is staged. Ignore unstaged and untracked files.",
      "If the repository's AGENTS.md or CONTRIBUTING.md defines commit conventions, follow them.",
      "Use Conventional Commits: `type(scope): summary` on the first line, 72 characters or fewer. Add a short body only when it explains the change; wrap it at 72 characters.",
      "This is a message-only task: do not modify, stage, unstage, commit, amend, branch, rebase, fetch, or push anything, and do not run tests or sync scripts. Do not touch the index or the working tree.",
      msgPath
        ? `Write only the final message (no fences, no quotes, no preamble) to this absolute path: ${msgPath}`
        : "Reply with only the final message.",
      "If you cannot write the file, reply with the message between <<<COMMIT_MESSAGE and COMMIT_MESSAGE>>>.",
      "Do not explain or describe the change; produce at most one commit message.",
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  /**
   * Starts the message-only background agent. It shares the clean worker's
   * model resolution, terminal lifecycle and polling, but stores its record
   * under a separate key and never writes to the index or working tree. The
   * visible view applies the returned message to the commit box.
   *
   * @param {import("./gpui-kit.js").Context} cx
   */
  startCommitMessageAgent(cx, requestedModel = null) {
    const key = this.messageAgentKey();
    if (!this.root || this.commitMsgStartingKeys.has(key) || this.commitMessageBusy(key)) return;
    if (this.busy) return;
    if (this.stagedCount === 0) {
      notify({
        title: "Stage changes first",
        body: "The AI message is generated from the staged diff.",
        level: "info",
      });
      return;
    }
    if (this.treeAgentBusy() || this.treeAgentBusyElsewhere(this.root, this.on)) {
      notify({
        title: "AI commit worker is running",
        body: "Wait for the current tree cleanup to finish before generating a message.",
        level: "warning",
      });
      return;
    }
    if (this.messageAgentBusyElsewhere(this.root, this.on)) {
      notify({
        title: "Commit message already being generated",
        body: "Another space is generating a message for this same checkout.",
        level: "warning",
      });
      return;
    }

    const root = this.root;
    const on = this.on;
    const name = this.treeAgentName("commit-msg");
    const requestToken = this.commitRequestToken;

    this.commitMsgStartingKeys.add(key);
    this.rememberMessageAgentKey(key);
    cx.notify();

    cx.spawn(async (cx) => {
      let model = null;
      try {
        const models = await this.loadCleanAgentModels(root, on);
        if (this.opencodeInstalled === false) {
          notify({
            title: "OpenCode CLI not found",
            body: "Install OpenCode to generate commit messages.",
            level: "warning",
          });
          if (key === this.messageAgentKey()) {
            this.openCleanAgentModelPicker(
              cx,
              "OpenCode CLI is not installed. Install OpenCode to generate a commit message.",
              null,
              "commit-message"
            );
          }
          return;
        }
        const sessionId = await this.createTreeAgentSession(root, on);
        const gitDir = await exec("git", ["rev-parse", "--absolute-git-dir"], { cwd: root, on });
        const dir = gitDir.code === 0 ? gitDir.stdout.trim() : "";
        const msgPath = dir ? `${dir}/herdr-commit-message-${sessionId}.txt` : null;
        const prompt = this.commitMessagePrompt(msgPath);
        model = this.resolveCleanAgentModel(models, requestedModel);
        if (!model) {
          notify({
            title: "No free AI model is available",
            body: "Choose an AI commit model to generate a message.",
            level: "error",
          });
          if (key === this.messageAgentKey()) {
            this.openCleanAgentModelPicker(
              cx,
              "No free model is available. Choose one to generate a commit message.",
              null,
              "commit-message"
            );
          }
          return;
        }
        this.treeAgentModel = model;

        let agent = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            agent = await this.launchTreeAgent({
              root,
              on,
              prompt,
              name,
              sessionId,
              headBefore: null,
              model,
            });
            break;
          } catch (err) {
            const failure = err instanceof Error ? err : new Error(String(err));
            const fallback = cleanAgentVariantFallback(model, { errorMessage: failure.message });
            if (!fallback || attempt > 0) throw failure;
            this.rememberCleanModelNoLow(model);
            model = fallback;
            this.treeAgentModel = model;
          }
        }

        const record = { ...agent, kind: "commit-message", msgPath, model, requestToken };
        record.toastId = this.showTreeAgentProgressToast(record, model);
        this.setMessageAgent(record, key);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (isCleanAgentLimitError(msg)) this.rememberCleanModelExhausted(model);
        notify({
          title: "Could not generate a commit message",
          body: msg.length > 600 ? `${msg.slice(0, 600)}…` : msg,
          level: "error",
        });
      } finally {
        this.commitMsgStartingKeys.delete(key);
        if (!this.getMessageAgent(key)) this.forgetMessageAgentKey(key);
        cx.notify();
      }
    });
  }

  /**
   * Starts OpenCode's mini interface in a background Herdr terminal. It picks
   * the best available free model, gets the current branch, dirty paths and
   * in-progress operation in its first message, plus explicit
   * no-push/no-branch-switch rules. If no free model can start, the model
   * picker opens so the person can choose one.
   */
  startTreeAgent(cx, requestedModel = null) {
    const key = this.treeAgentKey();
    if (!this.root || this.treeAgentStartingKeys.has(key)) return;
    if (this.treeAgentBusy()) return;
    if (this.commitMessageBusy() || this.messageAgentBusyElsewhere(this.root, this.on)) {
      notify({
        title: "Generating a commit message",
        body: "Wait for the message to finish before cleaning the tree.",
        level: "warning",
      });
      return;
    }
    if (this.detached) {
      notify({
        title: "Cannot clean a detached HEAD",
        body: "Check out a branch before starting the cleanup agent.",
        level: "error",
      });
      return;
    }
    if (!this.workingTreeFiles.length && !this.inProgressOp) {
      notify({ title: "Working tree is clean", body: "There is nothing for the agent to commit.", level: "success" });
      return;
    }
    if (this.treeAgentBusyElsewhere(this.root, this.on)) {
      notify({
        title: "Repository already being cleaned",
        body: "Another space is running the AI commit worker on this same checkout.",
        level: "warning",
      });
      return;
    }

    const root = this.root;
    const on = this.on;
    const prompt = this.treeCleanupPrompt();
    const name = this.treeAgentName();

    this.treeAgentStartingKeys.add(key);
    this.rememberTreeAgentKey(key);
    cx.notify();

    let model = null;
    let headBefore = null;
    let fallback = null;
    cx.spawn(async (cx) => {
      try {
        const headRes = await exec("git", [...READ, "rev-parse", "HEAD"], { cwd: root, on });
        headBefore = headRes.code === 0 ? headRes.stdout.trim() : null;

        const models = await this.loadCleanAgentModels(root, on);
        if (this.opencodeInstalled === false) {
          notify({
            title: "OpenCode CLI not found",
            body: "Install OpenCode to use the AI commit worker.",
            level: "warning",
          });
          if (key === this.treeAgentKey()) {
            this.openCleanAgentModelPicker(
              cx,
              "OpenCode CLI is not installed. Install OpenCode to clean the working tree."
            );
          }
          return;
        }
        model = this.resolveCleanAgentModel(models, requestedModel);
        if (!model) {
          notify({
            title: "No free AI model is available",
            body: "Choose a model for the AI commit worker.",
            level: "error",
          });
          if (key === this.treeAgentKey()) {
            this.openCleanAgentModelPicker(
              cx,
              "No free model is available. Choose one of the available models to run the AI commit worker."
            );
          }
          return;
        }
        this.treeAgentModel = model;

        const sessionId = await this.createTreeAgentSession(root, on);
        const agent = await this.launchTreeAgent({ root, on, prompt, name, sessionId, headBefore, model });
        agent.toastId = this.showTreeAgentProgressToast(agent, model);
        this.setTreeAgent(agent, key);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // A launch that rejects the low variant retries once with the model's
        // default variant instead of sending the person to the picker.
        fallback = cleanAgentVariantFallback(model, { errorMessage: msg });
        if (!fallback) {
          if (isCleanAgentLimitError(msg)) this.rememberCleanModelExhausted(model);
          notify({
            title: "Could not start the AI commit worker",
            body: msg.length > 600 ? `${msg.slice(0, 600)}…` : msg,
            level: "error",
          });
          if (key === this.treeAgentKey()) this.openCleanAgentModelPicker(cx, msg);
        }
      } finally {
        this.treeAgentStartingKeys.delete(key);
        if (!this.getTreeAgent(key)) this.forgetTreeAgentKey(key);
        cx.notify();
      }
      if (fallback) {
        this.retryTreeAgentDefault(cx, key, { root, on, prompt, headBefore, model }, fallback);
      }
    });
  }

  /**
   * Starts the hidden `hc run` terminal for the AI commit worker. Without
   * `herdr.space` / `herdr.tab` labels, the worker stays a background process
   * instead of being adopted into a tab as a visible pane; peek and kill still
   * reach it by address.
   *
   * @param {{
   *   root: string;
   *   on: string | null;
   *   prompt: string;
   *   name: string;
   *   sessionId: string;
   *   headBefore: string | null;
   *   model: string;
   * }} options
   * @returns {Promise<Record<string, any>>} the worker record to store in shared state
   */
  async launchTreeAgent({ root, on, prompt, name, sessionId, headBefore, model }) {
    const args = ["run", "--bg", "--json", "--keep", "--no-parent", "--cwd", root, "--name", name];
    if (on) args.push("--on", on);
    args.push(
      "--",
      "opencode",
      "mini",
      "--session",
      sessionId,
      "--agent",
      "build",
      "--model",
      model,
      "--prompt",
      prompt
    );

    const r = await hc(args);
    if (r.code !== 0) {
      const detail = (r.stderr || r.stdout).trim() || `hc exited with code ${r.code}`;
      throw new Error(detail);
    }

    let address = null;
    try {
      address = JSON.parse(r.stdout).address ?? null;
    } catch {}

    return {
      address,
      name,
      sessionId,
      root,
      on,
      headBefore,
      model,
      startedAt: Date.now(),
      found: false,
      busy: null,
      toastId: null,
      peekOpen: false,
    };
  }

  /**
   * Retries a worker whose model rejected the low reasoning variant with that
   * model's default variant. The caller already closed the failed terminal, so
   * this starts a fresh terminal and session in its place and remembers the
   * model so later starts skip the variant entirely.
   *
   * @param {import("./gpui-kit.js").Context} cx
   * @param {string} key the checkout key the worker belongs to
   * @param {{ root: string; on: string | null; prompt: string; headBefore: string | null; model: string }} failed
   * @param {string} model the default-variant model to retry with
   */
  retryTreeAgentDefault(cx, key, failed, model) {
    this.rememberCleanModelNoLow(failed.model);
    this.treeAgentStartingKeys.add(key);
    this.rememberTreeAgentKey(key);
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        const sessionId = await this.createTreeAgentSession(failed.root, failed.on);
        const agent = await this.launchTreeAgent({
          root: failed.root,
          on: failed.on,
          prompt: failed.prompt,
          name: this.treeAgentName(),
          sessionId,
          headBefore: failed.headBefore,
          model,
        });
        agent.toastId = this.showTreeAgentProgressToast(agent, model);
        this.setTreeAgent(agent, key);
        notify({
          title: "Using the model's default reasoning",
          body: `${cleanModelLabel(model)} has no low reasoning variant.`,
          level: "info",
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (isCleanAgentLimitError(msg)) this.rememberCleanModelExhausted(model);
        notify({
          title: "Could not start the AI commit worker",
          body: msg.length > 600 ? `${msg.slice(0, 600)}…` : msg,
          level: "error",
        });
        if (key === this.treeAgentKey()) this.openCleanAgentModelPicker(cx, msg);
      } finally {
        this.treeAgentStartingKeys.delete(key);
        if (!this.getTreeAgent(key)) this.forgetTreeAgentKey(key);
        cx.notify();
      }
    });
  }

  /**
   * The AI worker's glyph: a native spinning arc while it is starting or
   * cleaning the tree, and the static sparkles icon whenever it is idle.
   * `.spin()` animates in GPUI itself, so no redraw timer is involved.
   *
   * @param {number} size
   * @param {boolean} active
   * @param {string} tint
   */
  treeAgentGlyph(size, active, tint) {
    return active
      ? svg(CLEAN_AGENT_SPINNER_SVG).size(size).flex_none().text_color(color(tint)).spin(900)
      : svg("mods/git-graph/icons/sparkles.svg").size(size).flex_none().text_color(color(tint));
  }

  /** One AI commit-worker button for the toolbar, beside the branch controls. */
  treeAgentButton(t, cx, isCompact) {
    const starting = this.treeAgentStartingKeys.has(this.treeAgentKey());
    const status = this.treeAgentStatus();
    const busy = this.treeAgentBusy();
    const clean = !this.workingTreeFiles.length && !this.inProgressOp;
    const elsewhere =
      !starting && !busy && !clean && !this.detached && Boolean(this.root) && this.treeAgentBusyElsewhere(this.root, this.on);
    const hardDisabled = !this.root || clean || this.detached || this.busy || elsewhere;
    const disabled = starting || (!busy && hardDisabled);
    const showLabel = !isCompact && this.width >= 900;
    const model = cleanModelLabel(this.cleanAgentModelLabel());
    const active = starting || busy;

    let tip;
    if (starting) {
      tip = `Starting ${CLEAN_AGENT_LABEL} with ${model}…`;
    } else if (busy && status === "blocked") {
      tip = `${CLEAN_AGENT_LABEL} is waiting for you (${model}) · click to peek`;
    } else if (busy) {
      tip = `${CLEAN_AGENT_LABEL} is cleaning the tree with ${model} · click to peek · right-click to change model`;
    } else if (elsewhere) {
      tip = "Another space is already cleaning this repository";
    } else if (!this.root) {
      tip = "Open a Git repository first";
    } else if (this.detached) {
      tip = "Check out a branch before cleaning the tree";
    } else if (clean) {
      tip = "Working tree is clean";
    } else if (this.opencodeInstalled === false) {
      tip = `Clean tree with ${CLEAN_AGENT_LABEL} (OpenCode CLI not found · click to install)`;
    } else if (this.inProgressOp) {
      tip = `Resolve the ${this.inProgressOp.type} and commit with ${CLEAN_AGENT_LABEL} (${model}, no push)`;
    } else {
      tip = `Clean the tree with ${CLEAN_AGENT_LABEL} (${model}, free when available, no push) · right-click to choose a model`;
    }

    return h_flex()
      .id("clean-tree-agent-btn")
      .h(23)
      .flex_none()
      .items_center()
      .rounded(5)
      .border_1()
      .border_color(color(disabled ? t.border : t.accent + "66"))
      .bg(color(disabled ? t.raised : t.accent + "1f"))
      .when(showLabel, (e) => e.px(7).gap(5))
      .when(!showLabel, (e) => e.w(23).justify_center())
      .when(disabled, (e) => e.opacity(starting ? 0.75 : 0.4).cursor_not_allowed())
      .when(!disabled, (e) => e.cursor_pointer().hover((s) => s.bg(color(t.hover))))
      .accessibility_label(`Clean tree with ${CLEAN_AGENT_LABEL}${disabled ? " (unavailable)" : ""}`)
      .tooltip(tip)
      .disabled(disabled)
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        if (disabled) return;
        this.openCleanAgentModelPicker(cx);
      })
      .on_click((_e, cx) => {
        const agent = this.getTreeAgent();
        if (busy && agent?.address) {
          run("terminal.peek", { terminal: agent.address });
          this.syncTreeAgentPeek(cx);
          return;
        }
        if (this.opencodeInstalled === false) {
          this.openCleanAgentModelPicker(cx);
          return;
        }
        this.startTreeAgent(cx);
      })
      .child(this.treeAgentGlyph(12, active, active ? t.accent : disabled ? t.dim : t.accent))
      .when(showLabel, (e) =>
        e.child(
          div()
            .text_size(11)
            .font_medium()
            .text_color(color(disabled ? t.dim : t.accent))
            .child(starting ? "Starting…" : busy ? "Working…" : "Clean tree")
        )
      );
  }

  renderContextMenu(t, cx) {
    const cMenu = this.contextMenu;
    if (!cMenu) return null;

    const menuItem = (id, label, icon, onClick, hint = null, disabled = false, danger = false) =>
      h_flex()
        .id(id)
        .h(hint ? 30 : 26)
        .px(8)
        .gap(6)
        .items_center()
        .rounded(5)
        .when(disabled, (e) => e.opacity(0.45).cursor_not_allowed())
        .when(!disabled, (e) =>
          e
            .cursor_pointer()
            .hover((s) => s.bg(color(t.hover)))
            .on_click((_e, cx) => {
              this.closeContextMenu(cx);
              onClick(cx);
            })
        )
        .child(
          div()
            .w(14)
            .h(14)
            .flex_none()
            .flex()
            .items_center()
            .justify_center()
            .child(
              icon
                ? svg(icon)
                    .size(12)
                    .text_color(color(disabled ? t.muted : danger ? t.ansi1 : t.dim))
                : div()
            )
        )
        .child(
          hint
            ? v_flex()
                .flex_1()
                .min_w(0)
                .gap(1)
                .child(
                  div()
                    .truncate()
                    .text_color(color(disabled ? t.muted : danger ? t.ansi1 : t.foreground))
                    .child(label)
                )
                .child(div().truncate().text_size(9).text_color(color(t.muted)).child(hint))
            : div()
                .flex_1()
                .truncate()
                .text_color(color(disabled ? t.muted : danger ? t.ansi1 : t.foreground))
                .child(label)
        );

    if (cMenu.type === "stash") {
      const stash = cMenu.stash;
      return div()
        .id("context-menu-backdrop")
        .absolute()
        .inset_0()
        .on_mouse_down("left", (_e, cx) => this.closeContextMenu(cx))
        .on_mouse_down("right", (_e, cx) => this.closeContextMenu(cx))
        .child(
          v_flex()
            .id("stash-context-menu")
            .absolute()
            .left(cMenu.x)
            .top(cMenu.y)
            .w(240)
            .p(4)
            .rounded(8)
            .bg(color(t.popover))
            .border_1()
            .border_color(color(t.border))
            .shadow_lg()
            .text_size(11)
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_mouse_down("right", (_e, cx) => cx.stop_propagation())
            .child(
              h_flex()
                .px(8)
                .py(4)
                .gap(6)
                .items_center()
                .child(svg("mods/git-graph/icons/stash.svg").size(12).text_color(color(t.ansi3 || t.accent)))
                .child(
                  div()
                    .flex_1()
                    .truncate()
                    .font_semibold()
                    .child(`${stash.stashRef} · ${stash.subject}`)
                )
            )
            .child(div().h(1).bg(color(t.border)).my(3))
            .child(
              menuItem("smenu-unstash", "Unstash (Pop)…", "mods/git-graph/icons/unstash.svg", (cx) =>
                this.openModal("unstash", stash, cx)
              )
            )
            .child(
              menuItem("smenu-apply", "Apply Stash (Keep)", "mods/git-graph/icons/stash.svg", (cx) =>
                this.applyStash(stash, cx)
              )
            )
            .child(
              menuItem("smenu-drop", "Drop Stash…", "mods/git-graph/icons/trash.svg", (cx) =>
                this.openModal("drop-stash", stash, cx)
              )
            )
            .child(div().h(1).bg(color(t.border)).my(3))
            .child(
              menuItem("smenu-copy-ref", "Copy Stash Ref", "mods/git-graph/icons/copy.svg", (cx) => {
                cx.write_to_clipboard(stash.stashRef);
                notify({ title: "Stash ref copied", body: stash.stashRef, level: "success", timeout: 1500 });
              })
            )
            .child(
              menuItem("smenu-copy-sha", "Copy Stash SHA", "mods/git-graph/icons/copy.svg", (cx) => {
                cx.write_to_clipboard(stash.hash);
                notify({ title: "Stash SHA copied", body: stash.shortHash, level: "success", timeout: 1500 });
              })
            )
        );
    }

    if (cMenu.type === "working-tree") {
      const count = this.workingTreeFiles.length;
      const latest = this.stashes[0] || null;
      const unstagedCount = this.workingTreeFiles.filter((f) => f.state?.unstaged).length;
      const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
      return div()
        .id("context-menu-backdrop")
        .absolute()
        .inset_0()
        .on_mouse_down("left", (_e, cx) => this.closeContextMenu(cx))
        .on_mouse_down("right", (_e, cx) => this.closeContextMenu(cx))
        .child(
          v_flex()
            .id("working-tree-context-menu")
            .absolute()
            .left(cMenu.x)
            .top(cMenu.y)
            .w(260)
            .p(4)
            .rounded(8)
            .bg(color(t.popover))
            .border_1()
            .border_color(color(t.border))
            .shadow_lg()
            .text_size(11)
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_mouse_down("right", (_e, cx) => cx.stop_propagation())
            .child(
              h_flex()
                .px(8)
                .py(4)
                .gap(6)
                .items_center()
                .child(svg("mods/git-graph/icons/stash.svg").size(12).text_color(color(t.ansi3 || t.accent)))
                .child(
                  div()
                    .flex_1()
                    .truncate()
                    .font_semibold()
                    .child(`Working Tree · ${count} uncommitted file${count === 1 ? "" : "s"}`)
                )
            )
            .child(div().h(1).bg(color(t.border)).my(3))
            .child(
              menuItem(
                "wtmenu-stage-all",
                "Stage All Changes",
                "mods/git-graph/icons/plus.svg",
                (cx) => this.stageAll(cx),
                unstagedCount > 0 ? `${plural(unstagedCount, "file")} with unstaged changes` : "Everything is staged",
                unstagedCount === 0
              )
            )
            .child(
              menuItem(
                "wtmenu-unstage-all",
                "Unstage All",
                "mods/git-graph/icons/minus.svg",
                (cx) => this.unstageAll(cx),
                this.stagedCount > 0 ? `${plural(this.stagedCount, "staged file")}` : "Nothing staged",
                this.stagedCount === 0
              )
            )
            .child(
              menuItem(
                "wtmenu-discard-all",
                "Discard All Changes…",
                "mods/git-graph/icons/discard.svg",
                (cx) => this.openModal("discard-all", null, cx),
                `${plural(count, "file")} · cannot be undone`,
                count === 0,
                true
              )
            )
            .child(div().h(1).bg(color(t.border)).my(3))
            .child(
              menuItem(
                "wtmenu-stash-all",
                "Stash All Changes…",
                "mods/git-graph/icons/stash.svg",
                (cx) => this.openModal("stash", { staged: false }, cx),
                `${count} file${count === 1 ? "" : "s"} · optionally includes untracked`,
                count === 0
              )
            )
            .child(
              menuItem(
                "wtmenu-stash-staged",
                "Stash Staged Changes…",
                "mods/git-graph/icons/stash.svg",
                (cx) => this.openModal("stash", { staged: true }, cx),
                this.stagedCount > 0
                  ? `${this.stagedCount} staged file${this.stagedCount === 1 ? "" : "s"}`
                  : "Nothing staged",
                this.stagedCount === 0
              )
            )
            .child(div().h(1).bg(color(t.border)).my(3))
            .child(
              menuItem(
                "wtmenu-unstash",
                latest ? "Unstash Latest…" : "Unstash Latest",
                "mods/git-graph/icons/unstash.svg",
                (cx) => this.openModal("unstash", latest, cx),
                latest ? `${latest.ref} · ${latest.subject}` : "No stashes yet",
                !latest
              )
            )
        );
    }

    if (cMenu.type === "tag") {
      const ref = cMenu.ref;
      const name = ref?.text || "";
      return div()
        .id("context-menu-backdrop")
        .absolute()
        .inset_0()
        .on_mouse_down("left", (_e, cx) => this.closeContextMenu(cx))
        .on_mouse_down("right", (_e, cx) => this.closeContextMenu(cx))
        .child(
          v_flex()
            .id("tag-context-menu")
            .absolute()
            .left(cMenu.x)
            .top(cMenu.y)
            .w(240)
            .p(4)
            .rounded(8)
            .bg(color(t.popover))
            .border_1()
            .border_color(color(t.border))
            .shadow_lg()
            .text_size(11)
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_mouse_down("right", (_e, cx) => cx.stop_propagation())
            .child(
              h_flex()
                .px(8)
                .py(4)
                .gap(6)
                .items_center()
                .child(svg("mods/git-graph/icons/tag.svg").size(12).text_color(color(t.ansi3)))
                .child(div().flex_1().truncate().font_semibold().child(name))
            )
            .child(div().h(1).bg(color(t.border)).my(3))
            .child(
              menuItem(
                "tmenu-publish",
                "Publish Tag to Remote…",
                "mods/git-graph/icons/push.svg",
                (cx) => this.openModal("push-tag", { ref }, cx),
                this.remotes.length
                  ? this.remotes.length === 1
                    ? `Push to ${this.remotes[0]}`
                    : `Choose one of ${this.remotes.length} remotes`
                  : "No remote configured",
                this.remotes.length === 0
              )
            )
            .child(
              menuItem("tmenu-rename", "Rename Tag…", "mods/git-graph/icons/rename.svg", (cx) =>
                this.openModal("rename-tag", { ref }, cx)
              )
            )
            .child(
              menuItem(
                "tmenu-delete",
                "Delete Tag…",
                "mods/git-graph/icons/trash.svg",
                (cx) => this.openModal("delete-tag", { ref }, cx),
                null,
                false,
                true
              )
            )
            .child(div().h(1).bg(color(t.border)).my(3))
            .child(
              menuItem("tmenu-copy", "Copy Tag Name", "mods/git-graph/icons/copy.svg", (cx) => {
                cx.write_to_clipboard(name);
                notify({ title: "Tag copied", body: name, level: "success", timeout: 1500 });
              })
            )
        );
    }

    if (cMenu.type === "branch") {
      const ref = cMenu.ref;
      const isRemote = ref.kind === "remote";
      const bName = ref.text;
      const isCurrent = !isRemote && bName === this.currentBranch;
      // With the worktree-plus mod present, a branch checked out in another
      // checkout switches to that checkout's space instead of running git checkout.
      const spaceActions = this.spaceActionsAvailable === true;
      const switchToSpace = spaceActions && !isRemote && !isCurrent ? findBranchCheckout(this.checkouts, bName, this.root) : null;
      const isWorktreeBranch = spaceActions && !isRemote && worktreeBranchMap(this.checkouts).has(bName);

      return div()
        .id("context-menu-backdrop")
        .absolute()
        .inset_0()
        .on_mouse_down("left", (_e, cx) => this.closeContextMenu(cx))
        .on_mouse_down("right", (_e, cx) => this.closeContextMenu(cx))
        .child(
          v_flex()
            .id("branch-context-menu")
            .absolute()
            .left(cMenu.x)
            .top(cMenu.y)
            .w(260)
            .p(4)
            .rounded(8)
            .bg(color(t.popover))
            .border_1()
            .border_color(color(t.border))
            .shadow_lg()
            .text_size(11)
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_mouse_down("right", (_e, cx) => cx.stop_propagation())
            .child(
              h_flex()
                .px(8)
                .py(4)
                .gap(6)
                .items_center()
                .child(svg("mods/git-graph/icons/branch.svg").size(12).text_color(color(t.accent)))
                .child(div().flex_1().truncate().font_semibold().child(bName))
            )
            .child(div().h(1).bg(color(t.border)).my(3))
            // Checkout
            .child(
              h_flex()
                .id("bmenu-checkout")
                .h(26)
                .px(8)
                .gap(6)
                .items_center()
                .rounded(5)
                .cursor_pointer()
                .hover((s) => s.bg(color(t.hover)))
                .on_click((_e, cx) => {
                  this.closeContextMenu(cx);
                  if (switchToSpace) {
                    this.switchToCheckoutSpace(switchToSpace, bName);
                    return;
                  }
                  this.busy = true;
                  cx.notify();
                  cx.spawn(async (cx) => {
                    try {
                      const args = isRemote
                        ? [...NON_INTERACTIVE, "checkout", "--track", "--end-of-options", bName]
                        : [...NON_INTERACTIVE, "checkout", "--end-of-options", bName];
                      const r = await exec("git", args, { cwd: this.root, on: this.on });
                      if (r.code === 0) {
                        notify({ title: "Checked out", body: `Switched to '${bName}'`, level: "success" });
                        this.refresh(cx);
                      } else {
                        notify({ title: "Checkout failed", body: checkoutFailureMessage(r), level: "error" });
                      }
                    } catch (error) {
                      notify({ title: "Checkout failed", body: checkoutFailureMessage(error), level: "error" });
                    } finally {
                      this.busy = false;
                      cx.notify();
                    }
                  });
                })
                .child(
                  div()
                    .w(14)
                    .h(14)
                    .flex_none()
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(
                      svg(switchToSpace ? "mods/git-graph/icons/worktree.svg" : "mods/git-graph/icons/commit.svg")
                        .size(12)
                        .text_color(color(t.dim))
                    )
                )
                .child(
                  div().child(
                    switchToSpace
                      ? switchToSpace.main
                        ? "Switch to Main Space"
                        : "Switch to Worktree Space"
                      : `Checkout ${isRemote ? "Tracking Branch" : "Branch"}`
                  )
                )
            )
            // Merge into current branch (the checked-out branch cannot merge itself)
            .child(
              h_flex()
                .id("bmenu-merge")
                .h(26)
                .px(8)
                .gap(6)
                .items_center()
                .rounded(5)
                .when(isCurrent, (e) => e.opacity(0.45).cursor_not_allowed())
                .when(!isCurrent, (e) =>
                  e
                    .cursor_pointer()
                    .hover((s) => s.bg(color(t.hover)))
                    .on_click((_e, cx) => this.openModal("confirm-merge-branch", { ref }, cx))
                )
                .child(
                  div()
                    .w(14)
                    .h(14)
                    .flex_none()
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(svg("mods/git-graph/icons/merge.svg").size(12).text_color(color(isCurrent ? t.muted : t.dim)))
                )
                .child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .truncate()
                    .text_color(color(isCurrent ? t.muted : t.foreground))
                    .child(
                      isCurrent
                        ? "Merge into Current Branch (checked out)"
                        : `Merge '${bName}' into Current Branch…`
                    )
                )
            )
            // Rename local branch (optionally its paired remote)
            .when(!isRemote, (e) =>
              e.child(
                h_flex()
                  .id("bmenu-rename")
                  .h(26)
                  .px(8)
                  .gap(6)
                  .items_center()
                  .rounded(5)
                  .cursor_pointer()
                  .hover((s) => s.bg(color(t.hover)))
                  .on_click((_e, cx) => this.openModal("rename-branch", { ref }, cx))
                  .child(
                    div()
                      .w(14)
                      .h(14)
                      .flex_none()
                      .flex()
                      .items_center()
                      .justify_center()
                      .child(svg("mods/git-graph/icons/rename.svg").size(12).text_color(color(t.dim)))
                  )
                  .child(
                    div()
                      .flex_1()
                      .min_w(0)
                      .truncate()
                      .child(
                        ref.pairedRemote
                          ? `Rename Branch '${bName}' (and remote)…`
                          : `Rename Branch '${bName}'…`
                      )
                  )
              )
            )
            // Rename remote branch
            .when(isRemote, (e) =>
              e.child(
                h_flex()
                  .id("bmenu-rename-remote")
                  .h(26)
                  .px(8)
                  .gap(6)
                  .items_center()
                  .rounded(5)
                  .cursor_pointer()
                  .hover((s) => s.bg(color(t.hover)))
                  .on_click((_e, cx) => this.openModal("rename-branch", { ref }, cx))
                  .child(
                    div()
                      .w(14)
                      .h(14)
                      .flex_none()
                      .flex()
                      .items_center()
                      .justify_center()
                      .child(svg("mods/git-graph/icons/rename.svg").size(12).text_color(color(t.dim)))
                  )
                  .child(
                    div()
                      .flex_1()
                      .min_w(0)
                      .truncate()
                      .child(`Rename Remote Branch '${bName}'…`)
                  )
              )
            )
            // Delete branch (local only)
            .when(!isRemote, (e) =>
              e.child(
                h_flex()
                  .id("bmenu-delete")
                  .h(26)
                  .px(8)
                  .gap(6)
                  .items_center()
                  .rounded(5)
                  .cursor_pointer()
                  .hover((s) => s.bg(color(t.hover)))
                  .on_click((_e, cx) =>
                    isWorktreeBranch
                      ? this.startWorktreeBranchDelete(ref, cx)
                      : this.openModal("confirm-delete-branch", { ref }, cx)
                  )
                  .child(
                    div()
                      .w(14)
                      .h(14)
                      .flex_none()
                      .flex()
                      .items_center()
                      .justify_center()
                      .child(svg("mods/git-graph/icons/trash.svg").size(12).text_color(color(t.ansi1)))
                  )
                  .child(
                    div()
                      .text_color(color(t.ansi1))
                      .child(isWorktreeBranch ? "Delete Branch and Worktree…" : "Delete Branch…")
                  )
              )
            )
            // Delete remote branch
            .when(isRemote, (e) =>
              e.child(
                h_flex()
                  .id("bmenu-delete-remote")
                  .h(26)
                  .px(8)
                  .gap(6)
                  .items_center()
                  .rounded(5)
                  .cursor_pointer()
                  .hover((s) => s.bg(color(t.hover)))
                  .on_click((_e, cx) => this.openModal("confirm-delete-remote-branch", { ref }, cx))
                  .child(
                    div()
                      .w(14)
                      .h(14)
                      .flex_none()
                      .flex()
                      .items_center()
                      .justify_center()
                      .child(svg("mods/git-graph/icons/trash.svg").size(12).text_color(color(t.ansi1)))
                  )
                  .child(div().text_color(color(t.ansi1)).child("Delete Remote Branch…"))
              )
            )
            // Delete paired remote branch
            .when(!isRemote && Boolean(ref.pairedRemote), (e) =>
              e.child(
                h_flex()
                  .id("bmenu-delete-paired-remote")
                  .h(26)
                  .px(8)
                  .gap(6)
                  .items_center()
                  .rounded(5)
                  .cursor_pointer()
                  .hover((s) => s.bg(color(t.hover)))
                  .on_click((_e, cx) => this.openModal("confirm-delete-remote-branch", { ref: ref.pairedRemote }, cx))
                  .child(
                    div()
                      .w(14)
                      .h(14)
                      .flex_none()
                      .flex()
                      .items_center()
                      .justify_center()
                      .child(svg("mods/git-graph/icons/trash.svg").size(12).text_color(color(t.ansi1)))
                  )
                  .child(
                    div()
                      .flex_1()
                      .min_w(0)
                      .truncate()
                      .text_color(color(t.ansi1))
                      .child(`Delete Remote Branch '${ref.pairedRemote.text}'…`)
                  )
              )
            )
            // Copy branch name
            .child(
              h_flex()
                .id("bmenu-copy")
                .h(26)
                .px(8)
                .gap(6)
                .items_center()
                .rounded(5)
                .cursor_pointer()
                .hover((s) => s.bg(color(t.hover)))
                .on_click((_e, cx) => {
                  cx.write_to_clipboard(bName);
                  this.closeContextMenu(cx);
                  notify({ title: "Branch copied", body: bName, level: "success", timeout: 1500 });
                })
                .child(
                  div()
                    .w(14)
                    .h(14)
                    .flex_none()
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(svg("mods/git-graph/icons/copy.svg").size(12).text_color(color(t.dim)))
                )
                .child(div().child("Copy Branch Name"))
            )
        );
    }

    if (cMenu.type === "file") {
      const file = cMenu.file;
      const path = file.path;
      const normPath = this.root && path.startsWith(this.root + "/") ? path.slice(this.root.length + 1) : path;
      const absolutePath = resolveRepoPath(this.root, normPath);
      const nestedRepo =
        file.nestedRepo === true ||
        file.file?.nestedRepo === true ||
        normPath.endsWith("/") ||
        isGitlinkPath(normPath, this.gitlinks ?? []);
      const canShowFile = this.fileEditorAvailable === true && !nestedRepo;
      const diffable = isDiffable(normPath, file.file ?? file);
      // Commit files have no index state: only working-tree files can be
      // staged, unstaged or discarded. Nested repositories stay read-only.
      const state = this.selectedCommit?.isWorkingTree ? file.file?.state : null;
      const wtFile = state ? { ...file.file, path: normPath } : null;
      const group = file.file?.group ?? file.group ?? null;
      const diffSide = this.selectedCommit?.isWorkingTree
        ? group === "staged"
          ? "staged"
          : "unstaged"
        : null;
      const discardBlocked =
        nestedRepo || isGitlinkPath(normPath, this.gitlinks ?? [])
          ? "Nested repository cannot be discarded from here"
          : this.busy
            ? "Another git action is running"
            : null;

      return div()
        .id("context-menu-backdrop")
        .absolute()
        .inset_0()
        .on_mouse_down("left", (_e, cx) => this.closeContextMenu(cx))
        .on_mouse_down("right", (_e, cx) => this.closeContextMenu(cx))
        .child(
          v_flex()
            .id("file-context-menu")
            .absolute()
            .left(cMenu.x)
            .top(cMenu.y)
            .w(cMenu.menuWidth || 280)
            .p(4)
            .rounded(8)
            .bg(color(t.popover))
            .border_1()
            .border_color(color(t.border))
            .shadow_lg()
            .text_size(11)
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_mouse_down("right", (_e, cx) => cx.stop_propagation())
            .child(
              h_flex()
                .px(8)
                .py(4)
                .gap(6)
                .items_center()
                .child(image(fileIconPath(file.name, isLightColor(t.background))).size(14).flex_none())
                .child(div().flex_1().min_w(0).truncate().font_semibold().child(normPath))
                .when(Boolean(file.status), (e) =>
                  e.child(
                    div()
                      .flex_none()
                      .font_semibold()
                      .text_size(10)
                      .text_color(color(getStatusColor(file.status, t)))
                      .child(file.status)
                  )
                )
            )
            .child(div().h(1).bg(color(t.border)).my(3))
            .when(Boolean(state?.unstaged), (e) =>
              e.child(
                menuItem(
                  "fmenu-stage",
                  "Stage",
                  "mods/git-graph/icons/plus.svg",
                  (cx) => this.stageFile(wtFile, cx),
                  state?.conflict ? "Marks the conflict as resolved" : null
                )
              )
            )
            .when(Boolean(state?.staged), (e) =>
              e.child(
                menuItem("fmenu-unstage", "Unstage", "mods/git-graph/icons/minus.svg", (cx) =>
                  this.unstageFile(wtFile, cx)
                )
              )
            )
            // Stage, Unstage and Discard change the index, unlike the read-only items
            // below, so one divider closes their group.
            .when(Boolean(state?.unstaged) && group !== "staged", (e) =>
              e.child(
                menuItem(
                  "fmenu-discard",
                  "Discard Changes…",
                  "mods/git-graph/icons/discard.svg",
                  (cx) => this.openModal("discard-file", { file: wtFile }, cx),
                  discardBlocked,
                  Boolean(discardBlocked),
                  true
                )
              )
            )
            .when(Boolean(state?.staged) || Boolean(state?.unstaged), (e) =>
              e.child(div().h(1).bg(color(t.border)).my(3))
            )
            .child(
              menuItem(
                "fmenu-show-diff",
                "Show Diff",
                "mods/git-graph/icons/file.svg",
                (cx) => this.openDiffTab(normPath, cx, { side: diffSide }),
                diffable ? null : nestedRepo ? "Nested repository cannot be diffed" : "Binary file cannot be diffed",
                !diffable
              )
            )
            .child(
              menuItem(
                "fmenu-show-file",
                "Show File",
                "mods/git-graph/icons/open-file.svg",
                (cx) => this.openFileInEditor(normPath, cx),
                canShowFile ? null : nestedRepo ? "Nested repository cannot be opened as a file" : FILE_EDITOR_INSTALL_HINT,
                !canShowFile
              )
            )
            .child(div().h(1).bg(color(t.border)).my(3))
            .child(
              menuItem(
                "fmenu-copy-path",
                "Copy File Path",
                "mods/git-graph/icons/copy.svg",
                (cx) => {
                  cx.write_to_clipboard(absolutePath);
                  notify({
                    title: "File path copied",
                    body: absolutePath,
                    level: "success",
                    timeout: 1500,
                  });
                },
                absolutePath
              )
            )
        );
    }

    const commit = cMenu.commit;

    return div()
      .id("context-menu-backdrop")
      .absolute()
      .inset_0()
      .on_mouse_down("left", (_e, cx) => this.closeContextMenu(cx))
      .on_mouse_down("right", (_e, cx) => this.closeContextMenu(cx))
      .child(
        v_flex()
          .id("commit-context-menu")
          .absolute()
          .left(cMenu.x)
          .top(cMenu.y)
          .w(cMenu.menuWidth || 300)
          .p(4)
          .rounded(8)
          .bg(color(t.popover))
          .border_1()
          .border_color(color(t.border))
          .shadow_lg()
          .text_size(11)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_mouse_down("right", (_e, cx) => cx.stop_propagation())
          // Commit summary header
          .child(
            h_flex()
              .px(8)
              .py(4)
              .gap(6)
              .items_center()
              .child(
                div()
                  .font_family(String(settings().font_family ?? "JetBrains Mono"))
                  .font_semibold()
                  .text_color(color(t.accent))
                  .child(commit.shortHash)
              )
              .child(div().flex_1().truncate().text_color(color(t.dim)).child(commit.subject))
          )
          .child(div().h(1).bg(color(t.border)).my(3))
          // 1. Checkout
          .child(menuItem("cmenu-checkout", "Checkout Commit…", "mods/git-graph/icons/commit.svg", (cx) => this.openModal("confirm-checkout", commit, cx)))
          // 2. Create Branch
          .child(menuItem("cmenu-create-branch", "Create Branch here…", "mods/git-graph/icons/branch.svg", (cx) => this.openModal("branch", commit, cx)))
          // 3. Add Tag
          .child(menuItem("cmenu-add-tag", "Add Tag here…", "mods/git-graph/icons/tag.svg", (cx) => this.openModal("tag", commit, cx)))
          // 4. Cherry Pick
          .child(menuItem("cmenu-cherry-pick", "Cherry Pick…", "mods/git-graph/icons/merge.svg", (cx) => this.openModal("confirm-cherry-pick", commit, cx)))
          // 5. Revert Commit
          .child(menuItem("cmenu-revert", "Revert Commit…", "mods/git-graph/icons/refresh.svg", (cx) => this.openModal("confirm-revert", commit, cx)))
          // 6. Reset Current Branch
          .child(menuItem("cmenu-reset", "Reset Current Branch to this Commit…", "mods/git-graph/icons/branch.svg", (cx) => this.openModal("reset", commit, cx)))
          // 7. Merge into Current Branch
          .child(menuItem("cmenu-merge", "Merge into Current Branch…", "mods/git-graph/icons/merge.svg", (cx) => this.openModal("confirm-merge", commit, cx)))
          // 8. Rebase Current Branch
          .child(menuItem("cmenu-rebase", "Rebase Current Branch on this Commit…", "mods/git-graph/icons/branch.svg", (cx) => this.openModal("confirm-rebase", commit, cx)))
          .child(div().h(1).bg(color(t.border)).my(3))
          // 9. Copy SHA
          .child(
            menuItem("cmenu-copy-sha", "Copy Commit SHA", "mods/git-graph/icons/copy.svg", (cx) => {
              cx.write_to_clipboard(commit.hash);
              notify({ title: "Commit SHA copied", body: commit.shortHash, level: "success", timeout: 1500 });
            })
          )
          // 10. Copy Subject
          .child(
            menuItem("cmenu-copy-subject", "Copy Commit Subject", "mods/git-graph/icons/copy.svg", (cx) => {
              cx.write_to_clipboard(commit.subject);
              notify({ title: "Commit subject copied", body: commit.subject, level: "success", timeout: 1500 });
            })
          )
      );
  }

  /** One destination choice in the tag delete modal. */
  tagTargetOption(value, title, hint, t, cx, danger = false) {
    const dialog = this.modalDialog;
    const selected = dialog?.target === value;
    const tint = danger ? t.ansi1 : t.accent;
    return h_flex()
      .id(`tag-target-${value}`)
      .px(8)
      .py(6)
      .gap(7)
      .items_center()
      .rounded(6)
      .border_1()
      .border_color(color(selected ? tint : t.border))
      .bg(color(selected ? tint + "1f" : t.background))
      .cursor_pointer()
      .hover((s) => s.bg(color(selected ? tint + "1f" : t.hover)))
      .on_click((_e, cx) => {
        if (!this.modalDialog) return;
        this.modalDialog.target = value;
        this.modalDialog.error = null;
        cx.notify();
      })
      .child(
        div()
          .size(12)
          .flex_none()
          .rounded_full()
          .border_1()
          .border_color(color(selected ? tint : t.border))
          .flex()
          .items_center()
          .justify_center()
          .when(selected, (el) => el.child(div().size(6).rounded_full().bg(color(tint))))
      )
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(2)
          .child(div().font_semibold().text_size(11).text_color(color(danger ? t.ansi1 : t.foreground)).child(title))
          .child(div().text_size(10).text_color(color(t.muted)).child(hint))
      );
  }

  /** One remote choice in the tag publish/delete modals. */
  tagRemoteOption(remote, t, cx) {
    const selected = this.modalDialog?.remote === remote;
    return h_flex()
      .id(`tag-remote-${remote}`)
      .px(8)
      .py(4)
      .gap(5)
      .items_center()
      .rounded(5)
      .border_1()
      .border_color(color(selected ? t.accent : t.border))
      .bg(color(selected ? t.selected : t.background))
      .cursor_pointer()
      .hover((s) => s.bg(color(selected ? t.selected : t.hover)))
      .on_click((_e, cx) => {
        if (!this.modalDialog) return;
        this.modalDialog.remote = remote;
        this.modalDialog.error = null;
        cx.notify();
      })
      .child(svg("mods/git-graph/icons/push.svg").size(10).text_color(color(selected ? t.accent : t.dim)))
      .child(div().text_size(10.5).text_color(color(selected ? t.foreground : t.dim)).child(remote));
  }

  /** One private/public choice in the publish-to-GitHub modal. */
  publishVisibilityOption(value, label, hint, t, cx) {
    const selected = this.modalDialog?.visibility === value;
    return v_flex()
      .id(`publish-visibility-${value}`)
      .flex_1()
      .gap(2)
      .px(8)
      .py(6)
      .rounded(6)
      .border_1()
      .border_color(color(selected ? t.accent : t.border))
      .bg(color(selected ? t.selected : t.background))
      .cursor_pointer()
      .hover((s) => s.bg(color(selected ? t.selected : t.hover)))
      .on_click((_e, cx) => {
        if (this.modalDialog) this.modalDialog.visibility = value;
        cx.notify();
      })
      .child(
        div()
          .font_semibold()
          .text_size(11)
          .text_color(color(selected ? t.foreground : t.dim))
          .child(label)
      )
      .child(div().text_size(9.5).text_color(color(t.muted)).child(hint));
  }

  renderModalDialog(t, cx) {
    const dialog = this.modalDialog;
    if (!dialog) return null;

    const commit = dialog.commit;
    const isConfirm = dialog.type.startsWith("confirm-");
    // The panel is narrower than the tab; keep the dialog inside the card.
    const dialogWidth = this.width > 0 ? Math.min(400, Math.max(280, this.width - 24)) : 400;
    const providerPool = dialog.type === "clean-model" ? this.cleanProviderPool(dialog) : [];
    const freeModels = providerPool.filter((m) => m.free);
    const modelQuery = String(dialog.search || "").trim().toLowerCase();
    const shownModels = dialog.type === "clean-model" ? this.cleanVisibleModels(dialog) : [];
    const selectedBase = String(dialog.selected || "").split("#")[0];
    const renameDraft =
      dialog.type === "rename-branch" || dialog.type === "rename-tag"
        ? String(this.modalInput?.value() || "").trim()
        : "";
    const tagDeleteRemotes = dialog.type === "delete-tag" ? dialog.availableRemotes || [] : [];
    const tagDeleteErrors = dialog.type === "delete-tag" ? (dialog.remotes || []).filter((r) => r.error) : [];
    const cloneFolder = dialog.type === "clone" ? this.getLocation().cwd || "" : "";
    const cloneInput = dialog.type === "clone" ? String(this.modalInput?.value() || "").trim() : "";
    const clonePreview = cloneFolder && cloneInput ? cloneDestination(cloneFolder, cloneInput, true) : "";
    // A fixed frame keeps the header, hint and buttons on screen while the
    // model list scrolls inside it, even in a short docked panel.
    const modelDialog = dialog.type === "clean-model";
    const availableHeight = this.height > 0 ? this.height - 24 : 560;
    const modelDialogHeight = Math.max(220, Math.min(560, availableHeight));

    return div()
      .id("modal-backdrop")
      .absolute()
      .inset_0()
      .bg(color(t.background + "99"))
      .flex()
      .items_center()
      .justify_center()
      .on_mouse_down("left", (_e, cx) => this.closeModal(cx))
      .child(
        v_flex()
          .id("modal-dialog")
          .w(dialogWidth)
          .when(modelDialog, (e) => e.h(modelDialogHeight))
          .p(16)
          .rounded(10)
          .bg(color(t.raised))
          .border_1()
          .border_color(color(t.border))
          .shadow_lg()
          .gap(12)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          // Modal Header
          .child(
            v_flex()
              .flex_none()
              .gap(4)
              .child(
                h_flex()
                  .items_center()
                  .justify_between()
                  .gap(8)
                  .child(
                    div()
                      .font_semibold()
                      .text_size(13)
                      .text_color(color(t.foreground))
                      .child(
                        dialog.type === "force-push"
                          ? "Push Rejected"
                          : dialog.type === "rename-tag"
                          ? `Rename Tag '${dialog.oldTag}'`
                          : dialog.type === "push-tag"
                          ? `Publish Tag '${dialog.tag}'`
                          : dialog.type === "delete-tag"
                          ? `Delete Tag '${dialog.tag}'`
                          : dialog.type === "clean-model"
                          ? "AI commit model"
                          : dialog.type === "discard-file"
                          ? dialog.deletes
                            ? `Delete '${dialog.file.path.split("/").pop()}'`
                            : `Discard Changes to '${dialog.file.path.split("/").pop()}'`
                          : dialog.type === "discard-all"
                          ? "Discard All Changes"
                          : dialog.type === "stash"
                          ? dialog.stashStaged
                            ? "Stash Staged Changes"
                            : "Stash All Changes"
                          : dialog.type === "unstash"
                          ? `Unstash ${dialog.stashRef || "Latest"}`
                          : dialog.type === "drop-stash"
                          ? `Drop ${dialog.stashRef || "Stash"}`
                          : dialog.type === "publish"
                          ? "Publish to GitHub"
                          : dialog.type === "clone"
                          ? "Clone Repository"
                          : dialog.type === "branch"
                          ? `Create Branch at ${commit.shortHash}`
                          : dialog.type === "tag"
                          ? `Add Tag at ${commit.shortHash}`
                          : dialog.type === "reset"
                          ? `Reset '${this.currentBranch || "HEAD"}' to ${commit.shortHash}`
                          : dialog.type === "confirm-checkout"
                          ? `Checkout Commit ${commit.shortHash}`
                          : dialog.type === "confirm-cherry-pick"
                          ? `Cherry-pick Commit ${commit.shortHash}`
                          : dialog.type === "confirm-revert"
                          ? `Revert Commit ${commit.shortHash}`
                          : dialog.type === "confirm-merge"
                          ? `Merge into '${this.currentBranch || "HEAD"}'`
                          : dialog.type === "confirm-merge-branch"
                          ? `Merge '${dialog.ref?.text || "branch"}' into '${this.currentBranch || "HEAD"}'`
                          : dialog.type === "confirm-rebase"
                          ? `Rebase '${this.currentBranch || "HEAD"}' on ${commit.shortHash}`
                          : dialog.type === "rename-branch"
                          ? dialog.ref?.kind === "remote"
                            ? `Rename Remote Branch '${dialog.ref?.text}'`
                            : `Rename Branch '${dialog.ref?.text}'`
                          : dialog.type === "confirm-delete-worktree-branch"
                          ? `Delete Branch '${dialog.ref?.text}' and its Worktree`
                          : dialog.type === "confirm-delete-branch"
                          ? `Delete Branch '${dialog.ref?.text}'`
                          : dialog.type === "confirm-delete-remote-branch"
                          ? `Delete Remote Branch '${dialog.ref?.text}'`
                          : "Confirm Action"
                      )
                  )
                  .when(
                    dialog.type === "clean-model" && Boolean(dialog.activeModel || this.cleanAgentModelLabel()),
                    (el) => {
                      const cur = dialog.activeModel || this.cleanAgentModelLabel();
                      return el.child(
                        h_flex()
                          .id("model-active-badge")
                          .px(6)
                          .py(1.5)
                          .gap(4)
                          .rounded(4)
                          .items_center()
                          .bg(color(t.accent + "18"))
                          .border_1()
                          .border_color(color(t.accent + "44"))
                          .tooltip(`Currently active model: ${cur}`)
                          .child(
                            div()
                              .text_size(9)
                              .text_color(color(t.muted))
                              .child("Active:")
                          )
                          .child(
                            div()
                              .text_size(9.5)
                              .font_medium()
                              .text_color(color(t.accent))
                              .child(cleanModelLabel(cur))
                          )
                      );
                    }
                  )
              )
              .child(
                div()
                  .text_size(11)
                  .text_color(color(t.muted))
                  .child(
                    dialog.type === "force-push"
                      ? `The remote '${dialog.upstream || `${dialog.remote}/${dialog.branch}`}' has commits that are not in '${dialog.branch}'.`
                      : dialog.type === "rename-tag"
                      ? `Create '${renameDraft || "…"}' at the same commit and remove '${dialog.oldTag}'; annotated tags keep their message`
                      : dialog.type === "push-tag"
                      ? `Push local tag '${dialog.tag}' to '${dialog.remote || "the selected remote"}'`
                      : dialog.type === "delete-tag"
                      ? dialog.checking
                        ? `Checking local and remote copies of '${dialog.tag}'…`
                        : dialog.target === "both"
                          ? `Remove '${dialog.tag}' from this repository and from '${dialog.remote}'`
                          : dialog.target === "remote"
                            ? `Delete '${dialog.tag}' from '${dialog.remote}'; the local tag is kept`
                            : dialog.target === "local"
                              ? `Remove local tag '${dialog.tag}'; remote copies are kept`
                              : `Choose where to delete '${dialog.tag}'`
                      : dialog.type === "clean-model"
                      ? `Currently configured to use ${cleanModelLabel(dialog.activeModel || this.cleanAgentModelLabel())}. Choose a model or click Start agent.`
                      : dialog.type === "discard-file"
                      ? dialog.checking
                        ? `Checking whether HEAD has '${dialog.file.path}'…`
                        : dialog.file.state.fresh
                          ? `'${dialog.file.path}' is untracked. Discarding deletes the file.`
                          : dialog.deletes
                            ? `'${dialog.file.path}' has no HEAD copy. Discarding removes it from the index and deletes the file.`
                            : `Restore '${dialog.file.path}' from HEAD, dropping its staged and unstaged changes.`
                      : dialog.type === "discard-all"
                      ? `Discard tracked changes in ${dialog.fileCount} file${dialog.fileCount === 1 ? "" : "s"}: ${dialog.trackedCount} restored from HEAD, ${dialog.stagedNewCount || 0} staged new file${(dialog.stagedNewCount || 0) === 1 ? "" : "s"} unstaged and kept, ${dialog.deleteUntracked ? `${dialog.deletedCount || 0} confirmed untracked file${(dialog.deletedCount || 0) === 1 ? "" : "s"} deleted` : "untracked files kept"}.`
                      : dialog.type === "stash"
                      ? dialog.stashStaged
                        ? "Save only the staged changes to a new stash, leaving unstaged edits in place"
                        : `Save ${this.workingTreeFiles.length} uncommitted file${this.workingTreeFiles.length === 1 ? "" : "s"} to a new stash`
                      : dialog.type === "unstash"
                      ? `Apply "${dialog.stashSubject || dialog.stashRef}" and remove it from the stash list`
                      : dialog.type === "drop-stash"
                      ? `Permanently remove "${dialog.stashSubject || dialog.stashRef}" from the stash list`
                      : dialog.type === "publish"
                      ? `Create a new GitHub repository${dialog.account ? ` as @${dialog.account}` : ""} and push '${this.currentBranch}'`
                      : dialog.type === "clone"
                      ? cloneFolder
                        ? `Clones into ${cloneFolder} if it is empty; otherwise into ${
                            clonePreview || "a subfolder named after the repository"
                          }`
                        : "There is no folder to clone into"
                      : dialog.type === "branch"
                      ? `Create a new branch pointing to commit ${commit.shortHash}`
                      : dialog.type === "tag"
                      ? `Create a tag at commit ${commit.shortHash} (annotated if message is provided)`
                      : dialog.type === "reset"
                      ? `Reset the current branch HEAD to commit ${commit.shortHash}`
                      : dialog.type === "confirm-checkout"
                      ? `Switch repository working directory to commit ${commit.shortHash} (${commit.subject})`
                      : dialog.type === "confirm-cherry-pick"
                      ? `Apply the changes introduced by ${commit.shortHash} onto '${this.currentBranch}'`
                      : dialog.type === "confirm-revert"
                      ? `Create a new commit reverting changes from ${commit.shortHash}`
                      : dialog.type === "confirm-merge"
                      ? `Merge commit ${commit.shortHash} ("${commit.subject}") into '${this.currentBranch}'`
                      : dialog.type === "confirm-merge-branch"
                      ? `Merge branch '${dialog.ref?.text}' into the current branch '${this.currentBranch}'`
                      : dialog.type === "confirm-rebase"
                      ? `Rebase current branch '${this.currentBranch}' onto ${commit.shortHash}`
                      : dialog.type === "rename-branch"
                      ? dialog.ref?.kind === "remote"
                        ? `Rename '${dialog.ref?.text}' on the remote: the new branch is pushed first, then the old one is deleted`
                        : `Rename branch '${dialog.ref?.text}'${
                            dialog.renameCounterpart && dialog.counterpartKind === "remote"
                              ? ` and its remote branch '${dialog.counterpartText}'`
                              : ""
                          }`
                      : dialog.type === "confirm-delete-worktree-branch"
                      ? `Delete branch '${dialog.ref?.text}'? Its worktree at ${dialog.worktreePath} and the space showing it will be removed too.`
                      : dialog.type === "confirm-delete-branch"
                      ? `Permanently delete branch '${dialog.ref?.text}'`
                      : dialog.type === "confirm-delete-remote-branch"
                      ? `Permanently delete remote branch '${dialog.ref?.text}' from the remote repository`
                      : ""
                  )
              )
          )
          // Warnings for mutations
          .when(
            dialog.type === "rename-branch" &&
              (dialog.ref?.kind === "remote" ||
                (dialog.renameCounterpart && dialog.counterpartKind === "remote")),
            (e) =>
              e.child(
                div()
                  .p(8)
                  .rounded(6)
                  .bg(color(t.ansi3 + "18"))
                  .border_1()
                  .border_color(color(t.ansi3 + "44"))
                  .text_size(10.5)
                  .text_color(color(t.ansi3))
                  .child(
                    "⚠️ Remote branches cannot be renamed in place. The new name is pushed first, then the old remote branch is deleted; anyone tracking the old name must update their upstream."
                  )
              )
          )
          .when(dialog.type === "confirm-delete-remote-branch", (e) =>
            e.child(
              div()
                .p(8)
                .rounded(6)
                .bg(color(t.ansi1 + "18"))
                .border_1()
                .border_color(color(t.ansi1 + "44"))
                .text_size(10.5)
                .text_color(color(t.ansi1))
                .child("⚠️ Deleting a remote branch permanently removes it from the remote repository. This cannot be undone.")
            )
          )
          .when(dialog.type === "delete-tag" && (dialog.target === "remote" || dialog.target === "both"), (e) =>
            e.child(
              div()
                .p(8)
                .rounded(6)
                .bg(color(t.ansi1 + "18"))
                .border_1()
                .border_color(color(t.ansi1 + "44"))
                .text_size(10.5)
                .text_color(color(t.ansi1))
                .child(
                  `⚠️ Deleting '${dialog.tag}' from '${dialog.remote}' is permanent: remote tags have no local reflog, so the ref cannot be recovered.`
                )
            )
          )
          .when(dialog.type === "push-tag", (e) =>
            e.child(
              div()
                .p(8)
                .rounded(6)
                .bg(color(t.ansi3 + "18"))
                .border_1()
                .border_color(color(t.ansi3 + "44"))
                .text_size(10.5)
                .text_color(color(t.ansi3))
                .child(
                  "Publishing never force-updates a tag. If the remote already has a different tag with this name, git rejects the push."
                )
            )
          )
          .when(dialog.type === "confirm-delete-worktree-branch", (e) =>
            e.child(
              div()
                .p(8)
                .rounded(6)
                .bg(color(t.ansi1 + "18"))
                .border_1()
                .border_color(color(t.ansi1 + "44"))
                .text_size(10.5)
                .text_color(color(t.ansi1))
                .child(
                  "⚠️ The worktree is removed only if it has no uncommitted or untracked changes, and the branch only if it is fully merged. Its Herdr space closes first."
                )
            )
          )
          .when(dialog.type === "confirm-checkout", (e) =>
            e.child(
              v_flex()
                .gap(2)
                .p(8)
                .rounded(6)
                .bg(color(t.ansi3 + "18"))
                .border_1()
                .border_color(color(t.ansi3 + "44"))
                .text_size(10.5)
                .text_color(color(t.ansi3))
                .child("⚠️ Checking out a commit directly will detach HEAD.")
                .when(this.workingTreeFiles.length > 0, (el) =>
                  el.child("Notice: Uncommitted changes exist and may conflict or be carried over.")
                )
            )
          )
          .when(dialog.type === "confirm-rebase", (e) =>
            e.child(
              div()
                .p(8)
                .rounded(6)
                .bg(color(t.ansi3 + "18"))
                .border_1()
                .border_color(color(t.ansi3 + "44"))
                .text_size(10.5)
                .text_color(color(t.ansi3))
                .child("⚠️ Rebasing rewrites commit history on the current branch.")
            )
          )
          .when(dialog.type === "unstash", (e) =>
            e.child(
              v_flex()
                .gap(3)
                .p(8)
                .rounded(6)
                .bg(color(t.ansi3 + "18"))
                .border_1()
                .border_color(color(t.ansi3 + "44"))
                .text_size(10.5)
                .text_color(color(t.ansi3))
                .child(`Applies ${dialog.stashRef} with --index and removes it from the stash list.`)
                .when(this.workingTreeFiles.length > 0, (el) =>
                  el.child("The working tree has uncommitted changes; restoring may conflict.")
                )
            )
          )
          .when(dialog.type === "discard-file", (e) =>
            e.child(
              div()
                .p(8)
                .rounded(6)
                .bg(color(t.ansi1 + "18"))
                .border_1()
                .border_color(color(t.ansi1 + "44"))
                .text_size(10.5)
                .text_color(color(t.ansi1))
                .child(
                  dialog.file.state.fresh
                    ? "⚠️ The file is not tracked by Git, so deleting it cannot be undone."
                    : dialog.deletes
                      ? "⚠️ The file has no HEAD copy. Deleting it from the index and disk cannot be undone."
                      : "⚠️ Uncommitted edits to this file are lost. This cannot be undone."
                )
            )
          )
          .when(dialog.type === "drop-stash", (e) =>
            e.child(
              div()
                .p(8)
                .rounded(6)
                .bg(color(t.ansi1 + "18"))
                .border_1()
                .border_color(color(t.ansi1 + "44"))
                .text_size(10.5)
                .text_color(color(t.ansi1))
                .child("⚠️ Dropping a stash permanently removes the saved changes. This cannot be undone.")
            )
          )
          .when(dialog.type === "force-push", (e) =>
            e
              .child(
                div()
                  .p(8)
                  .rounded(6)
                  .bg(color(t.ansi1 + "18"))
                  .border_1()
                  .border_color(color(t.ansi1 + "44"))
                  .text_size(10.5)
                  .text_color(color(t.ansi1))
                  .child(
                    "⚠️ Force push rewrites the remote branch with --force-with-lease. Commits that exist only on the remote will be lost, and anyone tracking it must reset."
                  )
              )
              .when(Boolean(dialog.detail), (inner) =>
                inner.child(
                  div()
                    .max_h(110)
                    .overflow_hidden()
                    .p(8)
                    .rounded(6)
                    .bg(color(t.background))
                    .border_1()
                    .border_color(color(t.border))
                    .text_size(9.5)
                    .text_color(color(t.muted))
                    .child(dialog.detail)
                )
              )
          )
          // Inline error display
          .when(Boolean(dialog.error), (e) =>
            e.child(
              div()
                .flex_none()
                .p(6)
                .rounded(4)
                .bg(color(t.ansi1 + "20"))
                .border_1()
                .border_color(color(t.ansi1 + "60"))
                .text_size(11)
                .text_color(color(t.ansi1))
                .child(dialog.error || "")
            )
          )
          // AI model picker: free models first, with its own search.
          .when(dialog.type === "clean-model", (e) =>
            e.child(
              v_flex()
                .flex_1()
                .min_h(0)
                .gap(6)
                .when(!dialog.loading && dialog.opencodeInstalled === false, (el) =>
                  el.child(this.renderOpencodeInstallCard(dialog, t, cx))
                )
                .when(!dialog.loading, (el) => el.child(this.cleanProviderTabs(dialog, t, cx)))
                .child(
                  h_flex()
                    .id("model-search")
                    .flex_none()
                    .h(30)
                    .px(8)
                    .gap(6)
                    .items_center()
                    .rounded(6)
                    .border_1()
                    .border_color(color(t.border))
                    .bg(color(t.background))
                    .child(svg("mods/git-graph/icons/search.svg").size(11).text_color(color(t.dim)))
                    .child(
                      Input.new(dialog.searchInput)
                        .flex_1()
                        .h_full()
                        .text_size(11)
                        .text_color(color(t.foreground))
                    )
                    .when(Boolean(dialog.search), (el) =>
                      el.child(
                        div()
                          .id("model-search-clear")
                          .px(4)
                          .cursor_pointer()
                          .text_size(11)
                          .text_color(color(t.muted))
                          .hover((s) => s.text_color(color(t.foreground)))
                          .on_click((_e, cx) => {
                            dialog.searchInput?.set_value("");
                            dialog.search = "";
                            const visible = this.cleanVisibleModels(dialog);
                            const selBase = String(dialog.selected || "").split("#")[0];
                            const activeBase = String(dialog.activeModel || "").split("#")[0];
                            if (activeBase && visible.some((m) => m.id === activeBase) && (!selBase || selBase === activeBase)) {
                              dialog.selected = dialog.activeModel;
                            } else if (!visible.some((m) => m.id === selBase)) {
                              dialog.selected = visible[0]?.id || null;
                            }
                            cx.notify();
                          })
                          .child("×")
                      )
                    )
                )
                .when(dialog.loading, (el) =>
                  el.child(
                    h_flex()
                      .flex_1()
                      .min_h(0)
                      .p(12)
                      .items_center()
                      .child(div().text_size(11).text_color(color(t.muted)).child("Loading models from opencode…"))
                  )
                )
                .when(!dialog.loading, (el) =>
                  el.child(
                    v_flex()
                      .flex_1()
                      .min_h(0)
                      .gap(4)
                      .child(
                        v_flex()
                          .id("modal-model-list")
                          .flex_1()
                          .min_h(0)
                          .gap(2)
                          .overflow_y_scrollbar()
                          .mode("always")
                          .when(shownModels.length === 0, (list) =>
                            list.child(
                              div()
                                .flex_none()
                                .p(8)
                                .text_size(11)
                                .text_color(color(t.muted))
                                .child(
                                  modelQuery
                                    ? `No models match “${dialog.search.trim()}”.`
                                    : "No models found. Check that the opencode CLI is available."
                                )
                            )
                          )
                          .children(
                            shownModels.map((m, i) => {
                              const active = selectedBase === m.id;
                              const isActiveModel = m.id === String(dialog.activeModel || "").split("#")[0];
                              return h_flex()
                                .id(`model-opt-${i}`)
                                .flex_none()
                                .px(8)
                                .py(5)
                                .gap(8)
                                .items_center()
                                .rounded(5)
                                .border_1()
                                .border_color(color(active ? t.accent : t.border))
                                .bg(color(active ? t.selected : t.background))
                                .cursor_pointer()
                                .hover((s) => s.bg(color(t.hover)))
                                .on_click((_e, cx) => {
                                  dialog.selected = m.id;
                                  dialog.error = null;
                                  cx.notify();
                                })
                                .child(
                                  v_flex()
                                    .flex_1()
                                    .min_w(0)
                                    .child(
                                      div()
                                        .truncate()
                                        .text_size(11)
                                        .font_medium()
                                        .text_color(color(active ? t.accent : t.foreground))
                                        .child(m.label)
                                    )
                                    .child(div().truncate().text_size(9).text_color(color(t.muted)).child(m.id))
                                )
                                .when(isActiveModel, (el) =>
                                  el.child(
                                    div()
                                      .px(4)
                                      .py(1)
                                      .rounded(3)
                                      .bg(color(t.accent + "22"))
                                      .text_size(8)
                                      .font_semibold()
                                      .text_color(color(t.accent))
                                      .tooltip("Currently active model")
                                      .child("ACTIVE")
                                  )
                                )
                                .when(m.free, (el) =>
                                  el.child(
                                    div()
                                      .px(4)
                                      .py(1)
                                      .rounded(3)
                                      .bg(color(t.ansi2 + "22"))
                                      .text_size(8)
                                      .font_medium()
                                      .text_color(color(t.ansi2))
                                      .child("FREE")
                                  )
                                )
                                .when(active, (el) =>
                                  el.child(svg("mods/git-graph/icons/check.svg").size(12).text_color(color(t.accent)))
                                );
                            })
                          )
                      )
                      .when(!modelQuery && freeModels.length > 0 && providerPool.length > freeModels.length, (body) =>
                        body.child(
                          h_flex()
                            .id("model-show-all")
                            .flex_none()
                            .h(24)
                            .px(8)
                            .items_center()
                            .rounded(5)
                            .cursor_pointer()
                            .hover((s) => s.bg(color(t.hover)))
                            .on_click((_e, cx) => {
                              dialog.showAll = !dialog.showAll;
                              const visible = this.cleanVisibleModels(dialog);
                              const selBase = String(dialog.selected || "").split("#")[0];
                              const activeBase = String(dialog.activeModel || "").split("#")[0];
                              if (activeBase && visible.some((m) => m.id === activeBase) && (!selBase || selBase === activeBase)) {
                                dialog.selected = dialog.activeModel;
                              } else if (!visible.some((m) => m.id === selBase)) {
                                dialog.selected = visible[0]?.id || null;
                              }
                              cx.notify();
                            })
                            .child(
                              div()
                                .text_size(10)
                                .text_color(color(t.accent))
                                .child(
                                  dialog.showAll
                                    ? "Show free models only"
                                    : `Show all ${providerPool.length} models`
                                )
                            )
                        )
                      )
                      .child(
                        div()
                          .flex_none()
                          .text_size(9)
                          .text_color(color(t.muted))
                          .child("Free models are used automatically. The worker commits on the current branch and never pushes.")
                      )
                  )
                )
            )
          )
          // Clone input: remote URL
          .when(dialog.type === "clone", (e) =>
            e
              .child(
                Input.new(this.modalInput)
                  .id("modal-clone-input")
                  .h(32)
                  .w_full()
                  .px(8)
                  .rounded(6)
                  .border_1()
                  .border_color(color(t.border))
                  .bg(color(t.background))
                  .text_size(12)
                  .text_color(color(t.foreground))
              )
              .child(
                div()
                  .text_size(9.5)
                  .text_color(color(t.muted))
                  .child("Accepts HTTPS, SSH, or a local repository path. Enter starts the clone.")
              )
          )
          // Branch inputs: Name + Checkout toggle
          .when(dialog.type === "branch", (e) =>
            e
              .child(
                Input.new(this.modalInput)
                  .id("modal-branch-input")
                  .h(32)
                  .w_full()
                  .px(8)
                  .rounded(6)
                  .border_1()
                  .border_color(color(t.border))
                  .bg(color(t.background))
                  .text_size(12)
                  .text_color(color(t.foreground))
              )
              .child(
                h_flex()
                  .id("modal-branch-checkout-toggle")
                  .gap(6)
                  .items_center()
                  .cursor_pointer()
                  .on_click((_e, cx) => {
                    this.modalDialog.checkoutAfterCreate = !this.modalDialog.checkoutAfterCreate;
                    cx.notify();
                  })
                  .child(
                    div()
                      .size(14)
                      .rounded(3)
                      .border_1()
                      .border_color(color(this.modalDialog.checkoutAfterCreate ? t.accent : t.border))
                      .bg(color(this.modalDialog.checkoutAfterCreate ? t.accent : t.background))
                      .flex()
                      .items_center()
                      .justify_center()
                      .when(this.modalDialog.checkoutAfterCreate, (el) =>
                        el.child(div().size(6).rounded_full().bg(color(t.accent_foreground)))
                      )
                  )
                  .child(div().text_size(11).text_color(color(t.dim)).child("Checkout after creating"))
              )
          )
          // Rename inputs: new name + optional counterpart toggle
          .when(dialog.type === "rename-branch", (e) =>
            e
              .child(
                Input.new(this.modalInput)
                  .id("modal-rename-input")
                  .h(32)
                  .w_full()
                  .px(8)
                  .rounded(6)
                  .border_1()
                  .border_color(color(t.border))
                  .bg(color(t.background))
                  .text_size(12)
                  .text_color(color(t.foreground))
              )
              .child(
                div()
                  .text_size(9.5)
                  .text_color(color(t.muted))
                  .child(
                    dialog.ref?.kind === "remote"
                      ? `New remote ref: ${splitRemoteBranch(dialog.ref?.text || "", this.remotes).remote}/${
                          renameDraft || "…"
                        }`
                      : `New local branch: ${renameDraft || "…"}`
                  )
              )
              .when(Boolean(dialog.counterpartText), (el) =>
                el
                  .child(
                    h_flex()
                      .id("modal-rename-counterpart-toggle")
                      .gap(6)
                      .items_center()
                      .cursor_pointer()
                      .on_click((_e, cx) => {
                        this.modalDialog.renameCounterpart = !this.modalDialog.renameCounterpart;
                        this.modalDialog.error = null;
                        cx.notify();
                      })
                      .child(
                        div()
                          .size(14)
                          .rounded(3)
                          .border_1()
                          .border_color(color(dialog.renameCounterpart ? t.accent : t.border))
                          .bg(color(dialog.renameCounterpart ? t.accent : t.background))
                          .flex()
                          .items_center()
                          .justify_center()
                          .when(dialog.renameCounterpart, (inner) =>
                            inner.child(div().size(6).rounded_full().bg(color(t.accent_foreground)))
                          )
                      )
                      .child(
                        div()
                          .text_size(11)
                          .text_color(color(t.dim))
                          .child(
                            dialog.counterpartKind === "remote"
                              ? `Also rename remote branch '${dialog.counterpartText}'`
                              : `Also rename local branch '${dialog.counterpartText}'`
                          )
                      )
                  )
                  .when(
                    dialog.counterpartKind === "local" && !dialog.renameCounterpart,
                    (note) =>
                      note.child(
                        div()
                          .text_size(9.5)
                          .text_color(color(t.muted))
                          .child(
                            `'${dialog.counterpartText}' keeps its name; its upstream follows the renamed remote branch if it tracked the old one.`
                          )
                      )
                  )
              )
          )
          // Tag rename input
          .when(dialog.type === "rename-tag", (e) =>
            e
              .child(
                Input.new(this.modalInput)
                  .id("modal-rename-tag-input")
                  .h(32)
                  .w_full()
                  .px(8)
                  .rounded(6)
                  .border_1()
                  .border_color(color(t.border))
                  .bg(color(t.background))
                  .text_size(12)
                  .text_color(color(t.foreground))
              )
              .child(
                div()
                  .text_size(9.5)
                  .text_color(color(t.muted))
                  .child(`New local tag: ${renameDraft || "…"}`)
              )
              .child(
                div()
                  .text_size(9.5)
                  .text_color(color(t.muted))
                  .child(
                    "Annotated tags keep their message; GPG signatures are not recreated. A remote copy is not renamed."
                  )
              )
          )
          // Publish a local tag to one remote.
          .when(dialog.type === "push-tag", (e) =>
            e.child(
              v_flex()
                .gap(8)
                .child(
                  v_flex()
                    .gap(4)
                    .child(div().text_size(10.5).text_color(color(t.muted)).child("Remote"))
                    .when(this.remotes.length === 0, (el) =>
                      el.child(div().text_size(10.5).text_color(color(t.ansi1)).child("No remote configured"))
                    )
                    .when(this.remotes.length > 0, (el) =>
                      el.child(
                        h_flex()
                          .gap(6)
                          .flex_wrap()
                          .children(this.remotes.map((remote) => this.tagRemoteOption(remote, t, cx)))
                      )
                    )
                )
                .child(
                  div()
                    .text_size(9.5)
                    .text_color(color(t.muted))
                    .child(`git push ${dialog.remote || "remote"} refs/tags/${dialog.tag}:refs/tags/${dialog.tag}`)
                )
            )
          )
          // Delete scope for a tag that may exist locally, remotely, or both.
          .when(dialog.type === "delete-tag", (e) =>
            e.child(
              v_flex()
                .gap(6)
                .max_h(230)
                .overflow_y_scrollbar()
                .when(dialog.checking, (el) =>
                  el.child(
                    h_flex()
                      .p(8)
                      .gap(6)
                      .items_center()
                      .child(div().text_size(10.5).text_color(color(t.muted)).child("Checking local and remote copies…"))
                  )
                )
                .when(!dialog.checking && Boolean(dialog.local), (el) =>
                  el.child(
                    this.tagTargetOption("local", "Local only", "Remove the tag from this repository", t, cx)
                  )
                )
                .when(!dialog.checking && tagDeleteRemotes.length > 0, (el) =>
                  el.child(
                    this.tagTargetOption(
                      "remote",
                      "Remote only",
                      `Delete it from ${dialog.remote}; keep the local tag`,
                      t,
                      cx,
                      true
                    )
                  )
                )
                .when(!dialog.checking && Boolean(dialog.local) && tagDeleteRemotes.length > 0, (el) =>
                  el.child(
                    this.tagTargetOption(
                      "both",
                      "Local and remote",
                      `Remove it here and from ${dialog.remote}`,
                      t,
                      cx,
                      true
                    )
                  )
                )
                .when(!dialog.checking && tagDeleteRemotes.length > 1 && dialog.target !== "local", (el) =>
                  el.child(
                    v_flex()
                      .gap(4)
                      .child(div().text_size(10).text_color(color(t.muted)).child("Remote for this operation"))
                      .child(
                        h_flex()
                          .gap(6)
                          .flex_wrap()
                          .children(tagDeleteRemotes.map((remote) => this.tagRemoteOption(remote, t, cx)))
                      )
                  )
                )
                .when(!dialog.checking && tagDeleteErrors.length > 0, (el) =>
                  el.child(
                    div()
                      .text_size(9)
                      .text_color(color(t.ansi3))
                      .child(
                        tagDeleteErrors
                          .map((r) => `Could not check ${r.name}: ${r.error}`)
                          .join(" · ")
                          .slice(0, 240)
                      )
                  )
                )
            )
          )
          // Tag inputs: Name + Optional message
          .when(dialog.type === "tag", (e) =>
            e
              .child(
                Input.new(this.modalInput)
                  .id("modal-tag-input")
                  .h(32)
                  .w_full()
                  .px(8)
                  .rounded(6)
                  .border_1()
                  .border_color(color(t.border))
                  .bg(color(t.background))
                  .text_size(12)
                  .text_color(color(t.foreground))
              )
              .child(
                Input.new(this.modalTagMessageInput)
                  .id("modal-tag-message-input")
                  .h(32)
                  .w_full()
                  .px(8)
                  .rounded(6)
                  .border_1()
                  .border_color(color(t.border))
                  .bg(color(t.background))
                  .text_size(12)
                  .text_color(color(t.foreground))
              )
          )
          // Publish inputs: repository name + visibility
          .when(dialog.type === "publish", (e) =>
            e.child(
              v_flex()
                .gap(8)
                .child(
                  v_flex()
                    .gap(4)
                    .child(div().text_size(10.5).text_color(color(t.muted)).child("Repository name"))
                    .child(
                      Input.new(this.modalInput)
                        .id("modal-publish-name-input")
                        .h(32)
                        .w_full()
                        .px(8)
                        .rounded(6)
                        .border_1()
                        .border_color(color(t.border))
                        .bg(color(t.background))
                        .text_size(12)
                        .text_color(color(t.foreground))
                    )
                    .child(
                      div()
                        .text_size(10)
                        .text_color(color(t.muted))
                        .child("Suggested from the folder name. Letters, digits, dots, dashes, underscores, and owner/name are allowed.")
                    )
                )
                .child(
                  v_flex()
                    .gap(4)
                    .child(div().text_size(10.5).text_color(color(t.muted)).child("Visibility"))
                    .child(
                      h_flex()
                        .gap(6)
                        .child(this.publishVisibilityOption("private", "Private", "Only you can see it", t, cx))
                        .child(this.publishVisibilityOption("public", "Public", "Anyone can see it", t, cx))
                    )
                )
                .child(
                  div()
                    .text_size(10)
                    .text_color(color(t.muted))
                    .child("Creates the repository with gh, then pushes this branch and sets its upstream.")
                )
            )
          )
          // Discard: optional deletion of untracked files, then the warning.
          .when(dialog.type === "discard-all" && dialog.newCount > 0, (e) =>
            e
              .child(
                h_flex()
                  .id("modal-discard-untracked-toggle")
                  .gap(6)
                  .items_center()
                  .cursor_pointer()
                  .on_click((_e, cx) => {
                    this.modalDialog.deleteUntracked = !this.modalDialog.deleteUntracked;
                    this.modalDialog.error = null;
                    // The toggle changes the exact deletion set; recompute and
                    // store its signature for the submit revalidation.
                    this.refreshDiscardAllPlan();
                    cx.notify();
                  })
                  .child(
                    div()
                      .size(14)
                      .rounded(3)
                      .border_1()
                      .border_color(color(dialog.deleteUntracked ? t.ansi1 : t.border))
                      .bg(color(dialog.deleteUntracked ? t.ansi1 : t.background))
                      .flex()
                      .items_center()
                      .justify_center()
                      .when(dialog.deleteUntracked, (box) =>
                        box.child(svg("mods/git-graph/icons/check.svg").size(10).text_color(color(t.solid_foreground)))
                      )
                  )
                  .child(
                    div()
                      .text_size(11)
                      .text_color(color(t.dim))
                      .child(`Also delete ${dialog.newCount} untracked file${dialog.newCount === 1 ? "" : "s"}`)
                  )
              )
              .child(
                div()
                  .text_size(10)
                  .text_color(color(t.muted))
                  .child(
                    dialog.checking
                      ? "Checking HEAD, collisions and nested repositories…"
                      : dialog.deleteUntracked
                        ? "Deletes only the untracked files confirmed here, one explicit path at a time. Ignored files, newly added files, submodules and nested repositories stay."
                        : dialog.addedCount
                          ? `Untracked files are kept, even when one collides with a path being restored. ${dialog.addedCount} newly added file${dialog.addedCount === 1 ? " is" : "s are"} unstaged and kept too.`
                          : "Untracked and ignored files are kept; only tracked changes are restored."
                  )
              )
          )
          .when(dialog.type === "discard-file" || dialog.type === "discard-all", (e) =>
            e.child(
              div()
                .p(8)
                .rounded(6)
                .bg(color(t.ansi1 + "18"))
                .border_1()
                .border_color(color(t.ansi1 + "44"))
                .text_size(10.5)
                .text_color(color(t.ansi1))
                .child("⚠️ This cannot be undone.")
            )
          )
          // Stash inputs: optional message and untracked-files choice.
          .when(dialog.type === "stash", (e) =>
            e
              .child(
                Input.new(this.modalInput)
                  .id("modal-stash-message-input")
                  .h(32)
                  .w_full()
                  .px(8)
                  .rounded(6)
                  .border_1()
                  .border_color(color(t.border))
                  .bg(color(t.background))
                  .text_size(12)
                  .text_color(color(t.foreground))
              )
              .when(!dialog.stashStaged, (el) =>
                el.child(
                  h_flex()
                    .id("modal-stash-untracked-toggle")
                    .gap(6)
                    .items_center()
                    .cursor_pointer()
                    .on_click((_e, cx) => {
                      this.modalDialog.includeUntracked = !this.modalDialog.includeUntracked;
                      cx.notify();
                    })
                    .child(
                      div()
                        .size(14)
                        .rounded(3)
                        .border_1()
                        .border_color(color(this.modalDialog.includeUntracked ? t.accent : t.border))
                        .bg(color(this.modalDialog.includeUntracked ? t.accent : t.background))
                        .flex()
                        .items_center()
                        .justify_center()
                        .when(this.modalDialog.includeUntracked, (box) =>
                          box.child(div().size(6).rounded_full().bg(color(t.accent_foreground)))
                        )
                    )
                    .child(div().text_size(11).text_color(color(t.dim)).child("Include untracked files"))
                )
              )
              .child(
                div()
                  .text_size(10)
                  .text_color(color(t.muted))
                  .child(
                    dialog.stashStaged
                      ? "Only staged changes are saved; unstaged edits stay in the working tree."
                      : dialog.includeUntracked
                      ? "Untracked files are included in the stash."
                      : "Untracked files stay in the working tree."
                  )
              )
          )
          // Reset options
          .when(dialog.type === "reset", (e) =>
            e.child(
              v_flex()
                .gap(6)
                .child(
                  h_flex()
                    .id("reset-opt-mixed")
                    .px(8)
                    .py(6)
                    .rounded(6)
                    .border_1()
                    .border_color(color(dialog.resetMode === "mixed" ? t.accent : t.border))
                    .bg(color(dialog.resetMode === "mixed" ? t.selected : t.background))
                    .cursor_pointer()
                    .on_click((_e, cx) => {
                      this.modalDialog.resetMode = "mixed";
                      cx.notify();
                    })
                    .child(
                      v_flex()
                        .gap(2)
                        .child(div().font_semibold().text_size(11).child("Mixed (--mixed) · Default"))
                        .child(
                          div()
                            .text_size(10)
                            .text_color(color(t.muted))
                            .child("Keeps working directory changes, resets staging index")
                        )
                    )
                )
                .child(
                  h_flex()
                    .id("reset-opt-soft")
                    .px(8)
                    .py(6)
                    .rounded(6)
                    .border_1()
                    .border_color(color(dialog.resetMode === "soft" ? t.accent : t.border))
                    .bg(color(dialog.resetMode === "soft" ? t.selected : t.background))
                    .cursor_pointer()
                    .on_click((_e, cx) => {
                      this.modalDialog.resetMode = "soft";
                      cx.notify();
                    })
                    .child(
                      v_flex()
                        .gap(2)
                        .child(div().font_semibold().text_size(11).child("Soft (--soft)"))
                        .child(
                          div()
                            .text_size(10)
                            .text_color(color(t.muted))
                            .child("Keeps all working tree and staging index changes intact")
                        )
                    )
                )
                .child(
                  h_flex()
                    .id("reset-opt-hard")
                    .px(8)
                    .py(6)
                    .rounded(6)
                    .border_1()
                    .border_color(color(dialog.resetMode === "hard" ? t.ansi1 : t.border))
                    .bg(color(dialog.resetMode === "hard" ? t.ansi1 + "20" : t.background))
                    .cursor_pointer()
                    .on_click((_e, cx) => {
                      this.modalDialog.resetMode = "hard";
                      cx.notify();
                    })
                    .child(
                      v_flex()
                        .gap(2)
                        .child(
                          div()
                            .font_semibold()
                            .text_size(11)
                            .text_color(color(t.ansi1))
                            .child("Hard (--hard) · Destructive")
                        )
                        .child(
                          div()
                            .text_size(10)
                            .text_color(color(t.muted))
                            .child("⚠️ Discards all uncommitted and staged changes permanently")
                        )
                    )
                )
            )
          )
          // Modal Action Buttons
          .child(
            h_flex()
              .flex_none()
              .gap(8)
              .justify_end()
              .child(
                div()
                  .id("modal-cancel-btn")
                  .px(10)
                  .py(5)
                  .rounded(6)
                  .cursor_pointer()
                  .hover((s) => s.bg(color(t.hover)))
                  .text_size(11)
                  .text_color(color(t.dim))
                  .on_click((_e, cx) => this.closeModal(cx))
                  .child("Cancel")
              )
              .child(
                div()
                  .id("modal-submit-btn")
                  .px(12)
                  .py(5)
                  .rounded(6)
                  .cursor_pointer()
                  .bg(color(
                    dialog.type === "reset" && dialog.resetMode === "hard"
                      ? t.ansi1
                      : dialog.type === "confirm-delete-branch" || dialog.type === "confirm-delete-worktree-branch" || dialog.type === "confirm-delete-remote-branch" || dialog.type === "delete-tag" || dialog.type === "drop-stash" || dialog.type === "discard-file" || dialog.type === "discard-all" || dialog.type === "force-push"
                      ? t.ansi1
                      : t.solid
                  ))
                  .text_color(color(t.solid_foreground))
                  .text_size(11)
                  .font_semibold()
                  .when(dialog.type === "clean-model", (el) => {
                    if (dialog.opencodeInstalled === false) {
                      return el.tooltip("Install OpenCode via CLI (curl -fsSL https://opencode.ai/install | bash)");
                    }
                    const chosen = dialog.selected || dialog.activeModel;
                    const clean = !this.workingTreeFiles.length && !this.inProgressOp;
                    return el.tooltip(
                      chosen
                        ? `${clean ? "Save" : "Start AI worker with"} ${cleanModelLabel(chosen)}`
                        : "Choose a model first"
                    );
                  })
                  .when(dialog.type === "delete-tag" && (dialog.checking || !dialog.target), (e) =>
                    e.opacity(0.5).cursor_not_allowed()
                  )
                  .disabled(
                    (dialog.type === "delete-tag" && (Boolean(dialog.checking) || !dialog.target)) ||
                      ((dialog.type === "discard-file" || dialog.type === "discard-all") && dialog.checking)
                  )
                  .on_click((_e, cx) => this.submitModal(cx))
                  .child(
                    this.busy || this.installingOpencode || dialog.installing
                      ? dialog.type === "clean-model" && dialog.opencodeInstalled === false
                        ? "Installing OpenCode…"
                        : dialog.type === "publish" || dialog.type === "push-tag"
                        ? "Publishing…"
                        : dialog.type === "force-push"
                        ? "Force Pushing…"
                        : dialog.type === "stash"
                        ? "Stashing…"
                        : dialog.type === "unstash"
                        ? "Unstashing…"
                        : dialog.type === "drop-stash"
                        ? "Dropping…"
                        : dialog.type === "discard-file" || dialog.type === "discard-all"
                        ? "Discarding…"
                        : dialog.type === "clone"
                        ? "Cloning…"
                        : dialog.type === "rename-branch" || dialog.type === "rename-tag"
                        ? "Renaming…"
                        : dialog.type === "confirm-delete-remote-branch" || dialog.type === "confirm-delete-worktree-branch" || dialog.type === "delete-tag"
                        ? "Deleting…"
                        : "Working…"
                      : dialog.type === "clean-model"
                      ? dialog.opencodeInstalled === false
                        ? "Install OpenCode"
                        : (!this.workingTreeFiles.length && !this.inProgressOp
                          ? "Save model"
                          : dialogWidth >= 340
                          ? `Start agent (${cleanModelLabel(dialog.selected || dialog.activeModel)})`
                          : "Start agent")
                      : dialog.type === "stash"
                      ? dialog.stashStaged
                        ? "Stash Staged"
                        : "Stash Changes"
                      : dialog.type === "unstash"
                      ? "Unstash"
                      : dialog.type === "drop-stash"
                      ? "Drop Stash"
                      : dialog.type === "discard-file"
                      ? dialog.deletes
                        ? "Delete File"
                        : "Discard Changes"
                      : dialog.type === "discard-all"
                      ? dialog.deleteUntracked
                        ? "Discard All and Delete"
                        : "Discard All"
                      : dialog.type === "publish"
                      ? "Create & Push"
                      : dialog.type === "clone"
                      ? "Clone Repository"
                      : dialog.type === "push-tag"
                      ? "Publish Tag"
                      : dialog.type === "force-push"
                      ? "Force Push"
                      : dialog.type === "branch"
                      ? "Create Branch"
                      : dialog.type === "tag"
                      ? "Add Tag"
                      : dialog.type === "reset"
                      ? "Reset Branch"
                      : dialog.type === "confirm-checkout"
                      ? "Checkout"
                      : dialog.type === "confirm-cherry-pick"
                      ? "Cherry Pick"
                      : dialog.type === "confirm-revert"
                      ? "Revert"
                      : dialog.type === "confirm-merge"
                      ? "Merge"
                      : dialog.type === "confirm-merge-branch"
                      ? "Merge"
                      : dialog.type === "confirm-rebase"
                      ? "Rebase"
                      : dialog.type === "confirm-delete-remote-branch"
                      ? "Delete Remote Branch"
                      : dialog.type === "confirm-delete-worktree-branch"
                      ? "Delete Branch and Worktree"
                      : dialog.type === "confirm-delete-branch"
                      ? "Delete Branch"
                      : dialog.type === "delete-tag"
                      ? dialog.checking
                        ? "Checking…"
                        : dialog.target === "both"
                          ? "Delete Local and Remote"
                          : dialog.target === "remote"
                            ? "Delete Remote Tag"
                            : dialog.target === "local"
                              ? "Delete Local Tag"
                              : "Delete Tag"
                      : dialog.type === "rename-tag"
                      ? "Rename Tag"
                      : dialog.type === "rename-branch"
                      ? dialog.ref?.kind === "remote"
                        ? "Rename Remote Branch"
                        : "Rename Branch"
                      : "Confirm"
                  )
              )
          )
      );
  }

  renderInProgressBanner(t, cx) {
    if (!this.inProgressOp) return null;
    const op = this.inProgressOp;
    const opName = op.type.charAt(0).toUpperCase() + op.type.slice(1);

    return h_flex()
      .id("in-progress-banner")
      .h(34)
      .flex_none()
      .px(12)
      .gap(8)
      .items_center()
      .bg(color(t.ansi3 + "22"))
      .border_b(1)
      .border_color(color(t.ansi3 + "66"))
      .child(svg("mods/git-graph/icons/refresh.svg").size(14).text_color(color(t.ansi3)))
      .child(
        div()
          .text_size(11.5)
          .font_semibold()
          .text_color(color(t.foreground))
          .child(
            `${opName} in progress${op.conflicts > 0 ? ` — ${op.conflicts} conflicted file${op.conflicts === 1 ? "" : "s"}` : ""}`
          )
      )
      .child(div().flex_1())
      .child(
        div()
          .id("banner-continue-btn")
          .px(10)
          .py(3)
          .rounded(4)
          .cursor_pointer()
          .bg(color(t.solid))
          .text_color(color(t.solid_foreground))
          .text_size(11)
          .font_medium()
          .on_click((_e, cx) => this.continueOperation(cx))
          .child(this.busy ? "Working…" : "Continue")
      )
      .child(
        div()
          .id("banner-abort-btn")
          .px(10)
          .py(3)
          .rounded(4)
          .cursor_pointer()
          .bg(color(t.raised))
          .border_1()
          .border_color(color(t.border))
          .text_color(color(t.ansi1))
          .text_size(11)
          .font_medium()
          .on_click((_e, cx) => this.abortOperation(cx))
          .child(this.busy ? "Working…" : "Abort")
      );
  }

  render(cx) {
    if (this.diffMode) {
      const visible = this.isViewVisible();
      const justOpened = visible && !this.wasVisible;
      this.wasVisible = visible;
      // Never reload (and notify) during the render pass; defer to the loop.
      if (justOpened && this.diffKind === "worktree") cx.spawn(async (cx) => this.loadDiffTab(cx));
      return this.renderDiffTab(cx);
    }
    const visible = this.isViewVisible();
    const justOpened = visible && !this.wasVisible;
    this.wasVisible = visible;
    if (visible && (justOpened || this.getKey() !== this.context) && !this._visCheckPending && this._cx) {
      this._visCheckPending = true;
      this._cx.timer.after(0, (timerCx) => {
        this._visCheckPending = false;
        if (this.isViewVisible() && this.getKey() !== this.context) {
          this.refresh(timerCx);
        }
      });
    }
    // Every copy of the mod shares one split, so a space switch shows what was left in
    // the other space rather than this view's fields from before the switch.
    this.syncSplitState();
    const t = theme();
    const p = props();
    // Docked in a layout panel (Herdr's Changes slot, for example): draw a card
    // like the Files panel and offer a way to open the full graph in a tab.
    const panelMode = Boolean(p?.panel);
    const isCompact = Boolean(p?.compact) || (this.width > 0 && this.width < 560);
    const showWorkingTree = this.shouldShowWorkingTree();
    const laneWidth = 16;
    const graphWidth = Math.max(64, (this.maxLane + 1) * laneWidth + 24);
    const count = this.commits.length;

    let branchLabel = "All branches";
    if (this.branchFilter === "current") {
      branchLabel = `Current (${this.currentBranch || "HEAD"})`;
    } else if (this.branchFilter !== "all") {
      branchLabel = this.branchFilter;
    }

    return v_flex()
      .id("git-graph")
      .size_full()
      .relative()
      .min_h(0)
      .bg(color(t.background))
      .text_color(color(t.foreground))
      .text_size(13)
      .when(panelMode, (e) =>
        e.rounded(10).overflow_hidden().border_1().border_color(color(t.border))
      )
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.handleKeyDown(e, cx))
      .on_mouse_move((e, _cx) => this.updateRootOrigin(e))
      .on_mouse_down("left", (e, _cx) => this.updateRootOrigin(e))
      .on_mouse_down("right", (e, cx) => {
        this.updateRootOrigin(e);
        if (this.contextMenu && this.contextMenu.rawEvent) {
          const { x, y } = contextMenuPosition({
            origin: this.rootOrigin,
            bounds: this.rootBounds,
            width: this.width,
            height: this.height,
            zoom: Number(settings()?.zoom) || 1,
            event: this.contextMenu.rawEvent,
            menuWidth: this.contextMenu.menuWidth,
            menuHeight: this.contextMenu.menuHeight,
            overrideX: this.contextMenu.overrideX,
            overrideY: this.contextMenu.overrideY,
          });
          this.contextMenu.x = x;
          this.contextMenu.y = y;
          cx.notify();
        }
      })
      .on_size_change((size, cx) => this.updateSize(size, cx))
      // In-progress Operation Banner
      .when(Boolean(this.inProgressOp), (e) => e.child(this.renderInProgressBanner(t, cx)))
      // Toolbar
      .child(
        h_flex()
          .id("graph-toolbar")
          .h(40)
          .flex_none()
          .px(isCompact ? 8 : 10)
          .gap(isCompact ? 5 : 8)
          .items_center()
          .border_b(1)
          .border_color(color(t.border))
          // Brand & Icon
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(svg("mods/git-graph/icons/branch.svg").size(15).text_color(color(t.accent)))
              .when(!isCompact, (e) =>
                e.child(div().font_semibold().text_size(13).child("Git Graph"))
              )
          )
          // Branch Selection Dropdown Trigger
          .child(
            h_flex()
              .id("branch-dropdown-btn")
              .px(8)
              .py(3)
              .gap(5)
              .items_center()
              .rounded(5)
              .cursor_pointer()
              .bg(color(t.raised))
              .border_1()
              .border_color(color(t.border))
              .text_size(11)
              .when(isCompact, (e) => e.flex_1().min_w(0))
              .hover((s) => s.bg(color(t.hover)))
              .tooltip(
                (this.upstream
                  ? `${branchLabel} · tracking ${this.upstream}${
                      this.ahead > 0 ? ` · ${this.ahead} ahead` : ""
                    }${this.behind > 0 ? ` · ${this.behind} behind` : ""}`
                  : `${branchLabel} · no upstream`) +
                  (this.stashes.length
                    ? ` · ${this.stashes.length} stash${this.stashes.length === 1 ? "" : "es"}`
                    : "")
              )
              .on_click((_e, cx) => {
                this.branchDropdownOpen = !this.branchDropdownOpen;
                cx.notify();
              })
              .child(svg("mods/git-graph/icons/branch.svg").size(11).text_color(color(t.accent)))
              .child(
                div()
                  .when(isCompact, (e) => e.flex_1().min_w(0))
                  .when(!isCompact, (e) => e.max_w(130))
                  .truncate()
                  .child(branchLabel)
              )
              .when(!isCompact && this.ahead > 0, (e) =>
                e.child(div().text_size(10).text_color(color(t.ansi2)).child(`↑${this.ahead}`))
              )
              .when(!isCompact && this.behind > 0, (e) =>
                e.child(div().text_size(10).text_color(color(t.ansi1)).child(`↓${this.behind}`))
              )
              .when(!isCompact && this.stashes.length > 0, (e) =>
                e.child(
                  h_flex()
                    .gap(2)
                    .items_center()
                    .child(svg("mods/git-graph/icons/stash.svg").size(10).text_color(color(t.ansi3 || t.dim)))
                    .child(div().text_size(9).text_color(color(t.muted)).child(`${this.stashes.length}`))
                )
              )
              .child(svg("mods/git-graph/icons/chevron-down.svg").size(10).text_color(color(t.dim)))
          )
          // Fetch / Pull / Push shortcuts
          .child(
            h_flex()
              .id("remote-actions")
              .gap(4)
              .items_center()
              .child(this.remoteActionButton("fetch", t, cx))
              .child(this.remoteActionButton("pull", t, cx))
              .child(this.remoteActionButton("push", t, cx))
          )
          .child(div().w(1).h(16).flex_none().bg(color(t.border)))
          // AI commit worker (best free model, persistent spinning toast)
          .child(this.treeAgentButton(t, cx, isCompact))
          // Search Box (Expanded when not compact, or when searchOpen in compact mode)
          .when(!isCompact, (e) =>
            e.child(
              div()
                .id("graph-search")
                .w(180)
                .h(28)
                .px(8)
                .flex()
                .items_center()
                .rounded(6)
                .border_1()
                .border_color(color(t.border))
                .cursor_text()
                .child(Input.new(this.searchInput).h_full().text_size(11).text_color(color(t.foreground)))
            )
          )
          .when(!isCompact, (e) => e.child(div().flex_1()))
          // Compact search toggle button
          .when(isCompact, (e) =>
            e.child(
              div()
                .id("search-toggle-btn")
                .px(7)
                .py(3)
                .rounded(5)
                .cursor_pointer()
                .bg(color(this.searchOpen || this.searchQuery ? t.accent + "26" : t.raised))
                .border_1()
                .border_color(color(this.searchOpen || this.searchQuery ? t.accent : t.border))
                .hover((s) => s.bg(color(t.hover)))
                .on_click((_e, cx) => {
                  this.searchOpen = !this.searchOpen;
                  if (this.searchOpen) {
                    this.searchInput?.focus();
                  } else {
                    this.clearSearch(cx);
                  }
                  cx.notify();
                })
                .child(
                  svg("mods/git-graph/icons/search.svg")
                    .size(12)
                    .text_color(color(this.searchOpen || this.searchQuery ? t.accent : t.dim))
                )
            )
          )
          // Commit counter
          .when(!isCompact, (e) =>
            e.child(
              div()
                .text_size(11)
                .text_color(color(t.muted))
                .child(this.loading ? "Loading…" : `${count} commit${count === 1 ? "" : "s"}`)
            )
          )
          // Refresh Button
          .child(
            div()
              .id("refresh-btn")
              .px(7)
              .py(3)
              .rounded(5)
              .cursor_pointer()
              .bg(color(t.raised))
              .border_1()
              .border_color(color(t.border))
              .hover((s) => s.bg(color(t.hover)))
              .tooltip(this.loading ? "Refreshing git graph…" : "Refresh git graph (r)")
              .on_click((_e, cx) => this.refresh(cx, { remoteTags: true, manual: true }))
              .child(
                svg("mods/git-graph/icons/refresh.svg")
                  .size(12)
                  .text_color(color(this.loading ? t.accent : t.dim))
                  .when(this.loading, (el) => el.spin(900))
              )
          )
          // From a docked panel, open this repository full size in a tab.
          .when(panelMode, (e) =>
            e.child(
              div()
                .id("open-graph-tab-btn")
                .px(7)
                .py(3)
                .rounded(5)
                .cursor_pointer()
                .bg(color(t.raised))
                .border_1()
                .border_color(color(t.border))
                .hover((s) => s.bg(color(t.hover)))
                .tooltip("Open the full Git Graph in a tab")
                .on_click((_e, cx) => this.openGraphTab(cx))
                .child(svg("mods/git-graph/icons/expand.svg").size(12).text_color(color(t.dim)))
            )
          )
      )
      // Compact search row when toggled open
      .when(isCompact && this.searchOpen, (e) =>
        e.child(
          h_flex()
            .id("graph-compact-search-bar")
            .h(32)
            .flex_none()
            .px(10)
            .gap(6)
            .items_center()
            .bg(color(t.raised))
            .border_b(1)
            .border_color(color(t.border))
            .child(
              Input.new(this.searchInput)
                .id("graph-compact-search-input")
                .flex_1()
                .h(24)
                .px(6)
                .rounded(4)
                .border_1()
                .border_color(color(t.border))
                .bg(color(t.background))
                .text_size(11)
                .text_color(color(t.foreground))
            )
            .child(
              div()
                .id("graph-compact-search-clear")
                .px(6)
                .py(2)
                .rounded(4)
                .cursor_pointer()
                .text_size(11)
                .text_color(color(t.dim))
                .hover((s) => s.bg(color(t.hover)))
                .on_click((_e, cx) => this.clearSearch(cx))
                .child("Clear")
            )
        )
      )
      // Table Header Row
      .child(
        h_flex()
          .id("table-header")
          .h(26)
          .flex_none()
          .pr(10)
          .items_center()
          .bg(color(t.raised))
          .border_b(1)
          .border_color(color(t.border))
          .text_size(10)
          .text_color(color(t.muted))
          .font_semibold()
          .child(div().w(graphWidth).flex_none().pl(10).child("Graph"))
          .child(div().w(1).h_full().flex_none().bg(color(t.border)))
          .child(div().flex_1().min_w(0).pl(10).truncate().child("Description"))
          .child(div().w(56).flex_none().pl(4).truncate().child("Date"))
          .when(!isCompact, (e) => e.child(div().w(130).flex_none().truncate().child("Author")))
          .when(!isCompact, (e) => e.child(div().w(70).flex_none().text_center().child("Commit")))
      )
      // Commit list + details pane, split by a divider drawn here rather than Herdr's
      // resizable group: that group lays out its first frame half and half whenever it
      // is built again (the panel coming back from Files), then jumps to the size it
      // keeps. Here the details pane has its height from the first frame. The box is
      // always there, so its height is known before a commit is selected.
      .child(
        v_flex()
          .id("git-graph-split-box")
          .flex_1()
          .min_h(0)
          .on_size_change((size, cx) => this.updateSplitHeight(size, cx))
          .on_mouse_move((e, cx) => this.dragSplit(e, cx))
          .on_mouse_up("left", (_e, cx) => this.endSplitDrag(cx))
          .on_hover((hovered, cx) => {
            if (!hovered) this.endSplitDrag(cx);
          })
          .when(Boolean(this.selectedCommit) && this.splitHeight > 0, (e) =>
            e
              .child(v_flex().flex_1().min_h(0).child(this.renderCommitArea(t, isCompact, cx)))
              .child(this.renderSplitHandle(t))
              .child(
                v_flex()
                  .h(this.detailsHeight())
                  .flex_none()
                  .min_h(0)
                  .child(this.renderDetailsPanel(t, isCompact, cx))
              )
          )
          .when(!this.selectedCommit || this.splitHeight === 0, (e) => e.child(this.renderCommitArea(t, isCompact, cx)))
      )
      // Overlays painted last in painter's algorithm order (no invalid z_index)
      .when(this.branchDropdownOpen, (e) => e.child(this.renderBranchDropdown(t, cx)))
      .when(Boolean(this.contextMenu), (e) => e.child(this.renderContextMenu(t, cx)))
      .when(Boolean(this.modalDialog), (e) => e.child(this.renderModalDialog(t, cx)));
  }
}
