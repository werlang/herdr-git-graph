// Pure logic functions for Git Graph: ref parsing, topological DAG lane calculation,
// file tree construction, and diff line formatting.

export function checkoutFailureMessage(result) {
  return String(result?.stderr || result?.stdout || result?.message || (typeof result === "string" ? result : "")).trim() || "Checkout failed";
}

/**
 * Resolves the effective repository root given the currently loaded root and a candidate cwd.
 * If cwd is inside currentRoot, currentRoot is preserved so subdirectories don't trigger
 * an unnecessary repository reload. Otherwise, cwd is returned so switching spaces or
 * repositories changes the location key immediately.
 *
 * @param {string | null | undefined} currentRoot
 * @param {string | null | undefined} cwd
 * @param {string[]} [checkoutPaths] Known checkout roots; a cwd inside a
 *   checkout nested in `currentRoot` is kept as-is instead of collapsing to
 *   `currentRoot` (see {@link isNestedCheckoutPath}).
 * @returns {string | null}
 */
function normalizePathAlias(p) {
  if (!p) return "";
  const s = String(p).replace(/\\/g, "/").replace(/\/+$/, "");
  return s.replace(/\/Documents\/Workspaces(?=\/|$)/, "/workspaces");
}

/**
 * Finds the deepest known checkout that contains `path` (equal to it or under
 * it), or null when no known checkout does. The deepest wins so a checkout
 * nested inside another checkout resolves to the inner one, and a sibling
 * that only shares a name prefix (`wt2` for `wt`) never matches.
 *
 * @param {string | null | undefined} path
 * @param {string[]} [checkoutPaths] Checkout roots from `git worktree list`.
 * @returns {string | null} Normalised containing checkout path.
 */
export function checkoutContainingPath(path, checkoutPaths = []) {
  const target = normalizePathAlias(path);
  if (!target) return null;
  let deepest = null;
  for (const checkoutPath of checkoutPaths ?? []) {
    const dir = normalizePathAlias(checkoutPath);
    if (!dir) continue;
    if (target === dir || target.startsWith(dir + "/")) {
      if (!deepest || dir.length > deepest.length) deepest = dir;
    }
  }
  return deepest;
}

/**
 * Whether `path` sits in a linked checkout nested strictly inside
 * `parentRoot` — for example a terminal in `<repo>/.worktrees/<slug>` while
 * the graph is anchored on `<repo>`. Such a path is a different checkout of
 * the same project, not an ordinary subdirectory of the parent, so location
 * resolution must not collapse it to the parent root. Without known
 * checkout paths (before the first `git worktree list`) this stays false
 * and the caller keeps its previous behaviour until the list arrives.
 *
 * @param {string | null | undefined} path
 * @param {string | null | undefined} parentRoot
 * @param {string[]} [checkoutPaths] Checkout roots from `git worktree list`.
 * @returns {boolean}
 */
export function isNestedCheckoutPath(path, parentRoot, checkoutPaths = []) {
  const parent = normalizePathAlias(parentRoot);
  const containing = checkoutContainingPath(path, checkoutPaths);
  return Boolean(parent && containing && containing !== parent && containing.startsWith(parent + "/"));
}

export function computeEffectiveRoot(currentRoot, cwd, checkoutPaths = []) {
  if (!cwd) return null;
  if (currentRoot) {
    // A linked checkout nested inside currentRoot is a separate repository
    // root, not a subdirectory: keep the candidate so the caller reloads
    // against that checkout instead of collapsing back to the outer root.
    if (isNestedCheckoutPath(cwd, currentRoot, checkoutPaths)) return cwd;
    if (cwd === currentRoot || cwd.startsWith(currentRoot + "/")) {
      return currentRoot;
    }
    const normRoot = normalizePathAlias(currentRoot);
    const normCwd = normalizePathAlias(cwd);
    if (normRoot && (normCwd === normRoot || normCwd.startsWith(normRoot + "/"))) {
      return currentRoot;
    }
  }
  return cwd;
}

/**
 * Determines whether a target node is currently visible in a layout tree,
 * accounting for hidden ancestors and stack active selections.
 *
 * @param {any} root
 * @param {string | ((node: any) => boolean)} targetOrPredicate
 * @returns {boolean}
 */
export function isLayoutNodeVisible(root, targetOrPredicate) {
  if (!root) return true;
  const match =
    typeof targetOrPredicate === "function"
      ? targetOrPredicate
      : (node) => node?.id === targetOrPredicate || node?.content?.mod === targetOrPredicate;

  function findPath(node, path) {
    if (match(node)) return [...path, node];
    for (const child of node?.children ?? []) {
      const res = findPath(child, [...path, node]);
      if (res) return res;
    }
    return null;
  }

  const path = findPath(root, []);
  if (!path) return true;

  for (let i = 0; i < path.length; i++) {
    const node = path[i];
    if (node.hidden) return false;
    if (node.type === "stack" && i + 1 < path.length) {
      const activeId = node.active ?? node.children?.[0]?.id;
      if (activeId && activeId !== path[i + 1].id) return false;
    }
  }
  return true;
}

export function countLines(text) {
  return text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
}

export function formatRelativeTime(epochSec, short = false) {
  if (!epochSec) return "";
  const now = Math.floor(Date.now() / 1000);
  const diff = now - epochSec;
  const suffix = short ? "" : " ago";
  if (diff < 60) return short ? "now" : "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m${suffix}`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h${suffix}`;
  if (diff < 2592000) return `${Math.floor(diff / 86400)}d${suffix}`;
  const date = new Date(epochSec * 1000);
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function getLaneColor(idx, t) {
  const palette = [
    t.accent,
    t.ansi2,
    t.ansi4,
    t.ansi5,
    t.ansi3,
    t.ansi6,
    t.ansi1,
    t.working,
    t.done,
  ].filter(Boolean);
  return palette[Math.abs(idx) % palette.length] || t.accent || "#3b82f6";
}

export function getStatusColor(status, t) {
  switch (status) {
    case "A":
      return t.ansi2;
    case "D":
      return t.ansi1;
    case "U":
      return t.ansi3;
    case "M":
    default:
      return t.ansi4;
  }
}

/**
 * Whether a `#rgb` / `#rrggbb` color is light enough to need dark ink.
 * Used to pick the toast spinner that contrasts with the theme's popover.
 *
 * @param {string | null | undefined} value
 * @returns {boolean}
 */
export function isLightColor(value) {
  const raw = String(value || "").trim().replace(/^#/, "");
  const full = raw.length === 3 ? raw.split("").map((c) => c + c).join("") : raw;
  if (!/^[0-9a-f]{6}$/i.test(full)) return true;
  const [r, g, b] = [0, 2, 4].map((i) => {
    const channel = parseInt(full.slice(i, i + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5;
}

/**
 * Icons by exact file name (Git, lock and tool files), keyed by lowercase name.
 * Values are icon names from Material Icon Theme; the SVGs live in `icons/`.
 */
export const FILE_ICON_BY_NAME = {
  ".gitattributes": "git",
  ".gitignore": "git",
  ".gitkeep": "git",
  ".gitmodules": "git",
  "bun.lockb": "bun",
  "cargo.lock": "lock",
  "gemfile.lock": "ruby",
  "go.sum": "go-mod",
  dockerfile: "docker",
  ".dockerignore": "docker",
  makefile: "makefile",
  "package-lock.json": "nodejs",
  "pnpm-lock.yaml": "pnpm",
  "poetry.lock": "poetry",
  "yarn.lock": "yarn",
};

/**
 * Icons by lowercase extension, without the dot. Values are icon names from
 * Material Icon Theme; the SVGs live in `icons/`.
 */
export const FILE_ICON_BY_EXT = {
  "7z": "zip",
  a: "lib",
  avi: "video",
  avif: "image",
  bash: "console",
  bat: "console",
  bin: "hex",
  bmp: "image",
  bz2: "zip",
  c: "c",
  cc: "cpp",
  cer: "certificate",
  cfg: "settings",
  cjs: "javascript",
  class: "javaclass",
  clj: "clojure",
  cmd: "console",
  conf: "settings",
  config: "settings",
  cpp: "cpp",
  crt: "certificate",
  cs: "csharp",
  css: "css",
  csv: "table",
  cxx: "cpp",
  dart: "dart",
  db: "database",
  dll: "dll",
  doc: "word",
  docx: "word",
  dylib: "dll",
  editorconfig: "settings",
  erl: "erlang",
  ex: "elixir",
  exe: "exe",
  exs: "elixir",
  fish: "console",
  flac: "audio",
  gif: "image",
  go: "go",
  gz: "zip",
  h: "h",
  hpp: "hpp",
  hs: "haskell",
  htm: "html",
  html: "html",
  ico: "image",
  ini: "settings",
  jar: "jar",
  java: "java",
  jpeg: "image",
  jpg: "image",
  js: "javascript",
  json: "json",
  jsonc: "json",
  jsx: "react",
  key: "key",
  kt: "kotlin",
  kts: "kotlin",
  less: "less",
  lock: "lock",
  log: "log",
  lua: "lua",
  m4a: "audio",
  markdown: "markdown",
  md: "markdown",
  mdx: "mdx",
  mjs: "javascript",
  mkv: "video",
  mov: "video",
  mp3: "audio",
  mp4: "video",
  o: "exe",
  odt: "word",
  ogg: "audio",
  pages: "document",
  pdf: "pdf",
  pem: "key",
  php: "php",
  pl: "prolog",
  png: "image",
  properties: "settings",
  ps1: "powershell",
  py: "python",
  pyc: "python-misc",
  r: "r",
  rar: "zip",
  rb: "ruby",
  rs: "rust",
  rst: "markdown",
  rtf: "word",
  sass: "sass",
  scala: "scala",
  scss: "sass",
  sh: "console",
  so: "dll",
  sql: "database",
  sqlite: "database",
  sqlite3: "database",
  styl: "stylus",
  svelte: "svelte",
  svg: "svg",
  swift: "swift",
  tar: "zip",
  text: "document",
  tgz: "zip",
  tif: "image",
  tiff: "image",
  toml: "toml",
  ts: "typescript",
  tsv: "table",
  tsx: "react_ts",
  txt: "document",
  vue: "vue",
  wasm: "webassembly",
  wav: "audio",
  webm: "video",
  webp: "image",
  xhtml: "html",
  xls: "table",
  xlsx: "table",
  xml: "xml",
  xz: "zip",
  yaml: "yaml",
  yml: "yaml",
  zig: "zig",
  zip: "zip",
  zsh: "console",
};

/** Icons that have a light-background variant (`<name>_light.svg`). */
const FILE_ICON_LIGHT = new Set(["bun", "pnpm", "toml"]);

/** Generic icon for files whose type is unknown. */
export const FILE_ICON_DEFAULT = "document";

/** Folder icon, relative to the Herdr app folder. */
export const FOLDER_ICON_PATH = "mods/git-graph/icons/folder-base.svg";

/**
 * Chooses the icon for a file by its name: exact names first (Git and lock files,
 * `.env` variants), then the extension. Unknown files get the generic icon. On a
 * light background the `_light` variant is used when the icon provides one.
 *
 * @param {string} fileName Base name only.
 * @param {boolean} [light=false] True when the theme background is light.
 * @returns {string} Path to the SVG, relative to the Herdr app folder.
 */
export function fileIconPath(fileName, light = false) {
  const name = typeof fileName === "string" ? fileName : "";
  const lower = name.toLowerCase();
  let icon = FILE_ICON_DEFAULT;
  if (lower === ".env" || lower.startsWith(".env.")) {
    icon = "tune";
  } else if (FILE_ICON_BY_NAME[lower]) {
    icon = FILE_ICON_BY_NAME[lower];
  } else {
    const dot = lower.lastIndexOf(".");
    const ext = dot > 0 ? lower.slice(dot + 1) : "";
    if (FILE_ICON_BY_EXT[ext]) icon = FILE_ICON_BY_EXT[ext];
  }
  const variant = light && FILE_ICON_LIGHT.has(icon) ? `${icon}_light` : icon;
  return `mods/git-graph/icons/${variant}.svg`;
}

/** Herdr mod that renders a file in its own tab. */
export const FILE_EDITOR_MOD = "file-editor";

/** Message shown when the file-editor mod is not installed. */
export const FILE_EDITOR_INSTALL_HINT =
  "Install the file-editor mod to open files in the editor.";

/**
 * Resolves the tab that should show a file in the file-editor mod.
 *
 * Reuses the live file-editor tab recorded in `shared("file-editor.openTabs")`
 * when it still exists. Otherwise derives a collision-free tab name following
 * the file-editor naming rules (base name, then containing directory or
 * repository name, then a numeric suffix), so both mods agree on which tab
 * belongs to which file.
 *
 * @param {string | null | undefined} root
 * @param {string | null | undefined} file
 * @param {Array<{ id: string, name: string, settled?: boolean }>} [activeTabs=[]]
 * @param {Record<string, { tabId?: string, tabName?: string, root?: string | null, file?: string }>} [openTabs={}]
 * @param {Set<string> | string[] | null} [fileEditorTabIds=null] Live tab ids known to host the file-editor mod.
 * @returns {{ existingTabId: string | null, tabName: string, fileKey: string, entry: Record<string, any> | null }}
 */
export function fileEditorTabTarget(
  root,
  file,
  activeTabs = [],
  openTabs = {},
  fileEditorTabIds = null
) {
  const normFile = typeof file === "string" ? file.replace(/\\/g, "/").replace(/^\/+/, "") : "";
  const normRoot = typeof root === "string" ? root.replace(/\\/g, "/").replace(/\/+$/, "") : "";
  const fileKey = normRoot ? `${normRoot}/${normFile}` : normFile;

  if (!normFile) {
    return { existingTabId: null, tabName: "File", fileKey, entry: null };
  }

  const liveTabs = Array.isArray(activeTabs)
    ? activeTabs.filter((tab) => tab && !tab.settled)
    : [];
  const editorIds =
    fileEditorTabIds instanceof Set
      ? fileEditorTabIds
      : new Set(Array.isArray(fileEditorTabIds) ? fileEditorTabIds : []);
  const isFileEditorTab = (tab) => editorIds.size === 0 || editorIds.has(tab.id);
  const map = openTabs && typeof openTabs === "object" ? openTabs : {};
  const recorded = map[fileKey];

  if (recorded && typeof recorded === "object") {
    const matched = liveTabs.find((tab) => {
      if (!isFileEditorTab(tab)) return false;
      if (typeof recorded.tabId === "string" && recorded.tabId.length > 0) {
        return tab.id === recorded.tabId;
      }
      return (
        typeof recorded.tabName === "string" &&
        recorded.tabName.length > 0 &&
        tab.name === recorded.tabName
      );
    });
    if (matched) {
      return {
        existingTabId: matched.id,
        tabName: matched.name,
        fileKey,
        entry: {
          ...recorded,
          root: normRoot || null,
          file: normFile,
          tabId: matched.id,
          tabName: matched.name,
        },
      };
    }
  }

  const base = normFile.split("/").pop() || "File";
  const hasCollision = (name) => liveTabs.some((tab) => tab.name === name);
  let tabName = base;

  if (hasCollision(tabName)) {
    const dir = normFile.includes("/") ? normFile.slice(0, normFile.lastIndexOf("/")) : "";
    const rootBase = normRoot.split("/").filter(Boolean).pop() || "";
    const candidate = dir || (rootBase ? `${rootBase}/${base}` : base);
    if (!hasCollision(candidate)) {
      tabName = candidate;
    } else {
      let n = 2;
      while (hasCollision(`${candidate} (${n})`)) n++;
      tabName = `${candidate} (${n})`;
    }
  }

  return {
    existingTabId: null,
    tabName,
    fileKey,
    entry: { root: normRoot || null, file: normFile, tabName },
  };
}

/** Shared-state key mapping open diff tabs to the exact diff each one renders. */
export const DIFF_TABS_KEY = "git-graph.diffTabs";

/**
 * Normalises the side of a working-tree diff. A commit diff has no side.
 *
 * @param {"worktree" | "commit" | string | null | undefined} kind
 * @param {"staged" | "unstaged" | string | null | undefined} side
 * @returns {"staged" | "unstaged" | ""}
 */
export function diffSide(kind, side) {
  if (kind === "commit") return "";
  return side === "staged" ? "staged" : "unstaged";
}

/**
 * Builds the identity of one diff: machine, repository, kind, commit, file and
 * index side. The separator cannot appear in a path, so two different diffs
 * never share a key. Staged Changes and Changes for one path are different
 * diffs and must never reuse each other's tab.
 *
 * @param {string | null | undefined} root
 * @param {"worktree" | "commit" | string | null | undefined} kind
 * @param {string | null | undefined} hash
 * @param {string | null | undefined} file
 * @param {{ side?: "staged" | "unstaged" | null, on?: string | null }} [options]
 * @returns {string}
 */
export function diffTabKey(root, kind, hash, file, options = {}) {
  const normRoot = typeof root === "string" ? root.replace(/\\/g, "/").replace(/\/+$/, "") : "";
  const normKind = kind === "commit" ? "commit" : "worktree";
  const normHash = normKind === "commit" && typeof hash === "string" ? hash : "";
  const normFile = typeof file === "string" ? file.replace(/\\/g, "/").replace(/^\/+/, "") : "";
  const normOn = typeof options.on === "string" ? options.on : "";
  const side = diffSide(normKind, options.side);
  return [normOn, normRoot, normKind, normHash, normFile, side].join("\u001f");
}

/**
 * Resolves the tab that should show one diff.
 *
 * A diff is identified by its machine, repository, kind, commit, full path and
 * index side, so two files that only share a basename (for example
 * `src/app.js` and `lib/app.js`) never reuse each other's tab, and neither do
 * Staged Changes and Changes for one partly staged file. The live tab recorded
 * in `shared("git-graph.diffTabs")` is reused only when that exact diff
 * matches. New tabs fall back to a collision-free name: the basename, then the
 * containing directory, then a numeric suffix.
 *
 * @param {string | null | undefined} root
 * @param {string | null | undefined} file
 * @param {{
 *   kind?: "worktree" | "commit",
 *   hash?: string | null,
 *   side?: "staged" | "unstaged" | null,
 *   on?: string | null,
 *   activeTabs?: Array<{ id: string, name: string, settled?: boolean }>,
 *   openTabs?: Record<string, { tabId?: string, tabName?: string }>,
 *   gitGraphTabIds?: Set<string> | string[] | null,
 * }} [options]
 * @returns {{ existingTabId: string | null, tabName: string, diffKey: string, entry: Record<string, any> | null }}
 */
export function diffTabTarget(root, file, options = {}) {
  const normRoot = typeof root === "string" ? root.replace(/\\/g, "/").replace(/\/+$/, "") : "";
  const normFile = typeof file === "string" ? file.replace(/\\/g, "/").replace(/^\/+/, "") : "";
  const kind = options.kind === "commit" ? "commit" : "worktree";
  const hash = kind === "commit" && typeof options.hash === "string" ? options.hash : "";
  const side = diffSide(kind, options.side);
  const on = typeof options.on === "string" ? options.on : "";
  const diffKey = diffTabKey(normRoot, kind, hash, normFile, { side, on });

  const liveTabs = Array.isArray(options.activeTabs)
    ? options.activeTabs.filter((tab) => tab && !tab.settled)
    : [];
  const graphIds =
    options.gitGraphTabIds instanceof Set
      ? options.gitGraphTabIds
      : new Set(Array.isArray(options.gitGraphTabIds) ? options.gitGraphTabIds : []);
  const isGitGraphTab = (tab) => graphIds.size === 0 || graphIds.has(tab.id);
  const map = options.openTabs && typeof options.openTabs === "object" ? options.openTabs : {};
  const recorded = map[diffKey];

  if (recorded && typeof recorded === "object") {
    const matched = liveTabs.find((tab) => {
      if (!isGitGraphTab(tab)) return false;
      if (typeof recorded.tabId === "string" && recorded.tabId.length > 0) {
        return tab.id === recorded.tabId;
      }
      return (
        typeof recorded.tabName === "string" &&
        recorded.tabName.length > 0 &&
        tab.name === recorded.tabName
      );
    });
    if (matched) {
      return {
        existingTabId: matched.id,
        tabName: matched.name,
        diffKey,
        entry: {
          ...recorded,
          root: normRoot || null,
          on: on || null,
          kind,
          hash: hash || null,
          side: side || null,
          file: normFile,
          tabId: matched.id,
          tabName: matched.name,
        },
      };
    }
  }

  if (!normFile) {
    return { existingTabId: null, tabName: "Diff", diffKey, entry: null };
  }

  const base = normFile.split("/").pop() || normFile;
  const suffix = hash ? ` (${hash.slice(0, 7)})` : "";
  const sideSuffix = side === "staged" ? " (staged)" : "";
  const dir = normFile.includes("/") ? normFile.slice(0, normFile.lastIndexOf("/")) : "";
  const baseName = `Diff · ${base}${suffix}${sideSuffix}`;
  const qualified = dir ? `Diff · ${dir}/${base}${suffix}${sideSuffix}` : baseName;
  const hasCollision = (name) => liveTabs.some((tab) => tab.name === name);
  let tabName = baseName;
  if (hasCollision(baseName)) {
    let candidate = qualified;
    let n = 2;
    while (hasCollision(candidate)) {
      candidate = `${qualified} (${n})`;
      n++;
    }
    tabName = candidate;
  }

  return {
    existingTabId: null,
    tabName,
    diffKey,
    entry: { root: normRoot || null, on: on || null, kind, hash: hash || null, side: side || null, file: normFile, tabName },
  };
}

/**
 * Builds the absolute path of a repository-relative file. Separators are
 * normalized to forward slashes, and a trailing root slash is not doubled.
 *
 * @param {string | null | undefined} root
 * @param {string | null | undefined} file
 * @returns {string}
 */
export function resolveRepoPath(root, file) {
  const normRoot = typeof root === "string" ? root.replace(/\\/g, "/").replace(/\/+$/, "") : "";
  const normFile = typeof file === "string" ? file.replace(/\\/g, "/").replace(/^\/+/, "") : "";
  if (!normRoot) return normFile;
  return normFile ? `${normRoot}/${normFile}` : normRoot;
}

/**
 * Parses decorated ref strings produced by `git log --decorate=full --format=%D`.
 * Correctly distinguishes local branches with slashes (e.g. refs/heads/feat/foo)
 * from remote branches (refs/remotes/origin/...) and filters out symbolic refs (origin/HEAD).
 *
 * @param {string} refStr
 * @returns {Array<{ kind: "head" | "local" | "remote" | "tag", text: string }>}
 */
export function parseRefs(refStr) {
  if (!refStr) return [];
  const clean = refStr.trim().replace(/^\(/, "").replace(/\)$/, "").trim();
  if (!clean) return [];
  const items = clean.split(", ");
  /** @type {Array<{ kind: "head" | "local" | "remote" | "tag", text: string }>} */
  const badges = [];

  for (const rawItem of items) {
    const item = rawItem.trim();
    if (!item) continue;

    // HEAD pointing to local branch
    if (item.includes("HEAD -> refs/heads/")) {
      badges.push({ kind: "head", text: "HEAD" });
      const branch = item.replace("HEAD -> refs/heads/", "").trim();
      badges.push({ kind: "local", text: branch });
      continue;
    }

    // HEAD pointing to remote branch
    if (item.includes("HEAD -> refs/remotes/")) {
      badges.push({ kind: "head", text: "HEAD" });
      const remote = item.replace("HEAD -> refs/remotes/", "").trim();
      if (!remote.endsWith("/HEAD") && remote !== "HEAD") {
        badges.push({ kind: "remote", text: remote });
      }
      continue;
    }

    // Generic HEAD pointer (non-full fallback)
    if (item.includes("HEAD -> ")) {
      badges.push({ kind: "head", text: "HEAD" });
      const branch = item.replace("HEAD -> ", "").trim();
      badges.push({ kind: "local", text: branch });
      continue;
    }

    if (item === "HEAD") {
      badges.push({ kind: "head", text: "HEAD" });
      continue;
    }

    // Tags
    if (item.startsWith("tag: refs/tags/")) {
      badges.push({ kind: "tag", text: item.slice("tag: refs/tags/".length).trim() });
      continue;
    }
    if (item.startsWith("refs/tags/")) {
      badges.push({ kind: "tag", text: item.slice("refs/tags/".length).trim() });
      continue;
    }
    if (item.startsWith("tag: ")) {
      badges.push({ kind: "tag", text: item.slice(5).trim() });
      continue;
    }

    // Remote branches (e.g. refs/remotes/origin/main, refs/remotes/origin/feat/foo)
    if (item.startsWith("refs/remotes/")) {
      const remote = item.slice("refs/remotes/".length).trim();
      // Hide symbolic HEAD refs like origin/HEAD
      if (!remote.endsWith("/HEAD") && remote !== "HEAD") {
        badges.push({ kind: "remote", text: remote });
      }
      continue;
    }

    // Local branches (e.g. refs/heads/main, refs/heads/feat/test-slash)
    if (item.startsWith("refs/heads/")) {
      badges.push({ kind: "local", text: item.slice("refs/heads/".length).trim() });
      continue;
    }

    // Fallbacks for non-full decorate
    if (item.startsWith("origin/") || item.startsWith("upstream/")) {
      if (!item.endsWith("/HEAD") && item !== "HEAD") {
        badges.push({ kind: "remote", text: item });
      }
      continue;
    }

    badges.push({ kind: "local", text: item });
  }

  return badges;
}

/**
 * Resolves raw parsed refs into display refs:
 * 1. Folds HEAD into the checked-out branch pill (marked with isHead: true).
 * 2. Pairs local branches with matching remotes (e.g. main | origin).
 *
 * @param {Array<{ kind: "head" | "local" | "remote" | "tag", text: string }>} refs
 * @returns {Array<any>}
 */
export function resolveDisplayRefs(refs) {
  if (!refs || refs.length === 0) return [];
  const folded = [];
  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i];
    if (ref.kind !== "head") {
      folded.push(ref);
      continue;
    }
    const next = refs[i + 1];
    if (next && next.kind === "local") {
      folded.push({ ...next, isHead: true });
      i++;
    } else {
      folded.push(ref);
    }
  }

  const pairedRemoteTexts = new Set();
  const pairByLocal = new Map();
  for (const ref of folded) {
    if (ref.kind !== "local") continue;
    const remote = folded.find(
      (r) => r.kind === "remote" && !pairedRemoteTexts.has(r.text) && r.text.endsWith("/" + ref.text)
    );
    if (remote) {
      pairedRemoteTexts.add(remote.text);
      pairByLocal.set(ref.text, remote);
    }
  }

  const displayRefs = [];
  for (const ref of folded) {
    if (ref.kind === "remote" && pairedRemoteTexts.has(ref.text)) continue;
    displayRefs.push(
      ref.kind === "local" && pairByLocal.has(ref.text)
        ? { ...ref, pairedRemote: pairByLocal.get(ref.text) }
        : ref
    );
  }
  return displayRefs;
}

/**
 * Orders display refs so the ref matching the active branch filter comes
 * first. The row renderer caps visible badges and collapses the rest into a
 * "+N" chip, so without this the selected branch can be hidden in that chip
 * on its own tip commit (e.g. a merged branch pointing at the same commit as
 * a tag and origin/main). A paired local+remote pill matches either side.
 *
 * @param {Array<any>} displayRefs
 * @param {string} branchFilter "all" | "current" | explicit branch/ref name
 * @returns {Array<any>} a new array; the input is not mutated
 */
export function prioritizeDisplayRefs(displayRefs, branchFilter) {
  if (!Array.isArray(displayRefs) || displayRefs.length < 2) return [...(displayRefs || [])];
  if (!branchFilter || branchFilter === "all" || branchFilter === "current") return [...displayRefs];
  const idx = displayRefs.findIndex(
    (r) => r && (r.text === branchFilter || r.pairedRemote?.text === branchFilter)
  );
  if (idx <= 0) return [...displayRefs];
  return [displayRefs[idx], ...displayRefs.slice(0, idx), ...displayRefs.slice(idx + 1)];
}

/**
 * Computes the full text tooltip for a ref badge. A branch checked out in a
 * linked worktree says so and names that checkout's path.
 *
 * @param {{ kind?: string, text?: string, pairedRemote?: { text: string }, isWorktree?: boolean, worktreePath?: string | null }} ref
 * @returns {string}
 */
export function badgeTooltip(ref) {
  if (!ref) return "";
  if (ref.kind === "head") return "HEAD";
  const label = ref.pairedRemote ? `${ref.text} | ${ref.pairedRemote.text}` : ref.text || "";
  if (!ref.isWorktree) return label;
  return ref.worktreePath
    ? `${label} · worktree branch at ${ref.worktreePath}`
    : `${label} · worktree branch`;
}

/**
 * True for a snapshot commit whose subject starts with `wip` (`wip: …`,
 * `WIP - …`, `wip(scope): …`). The table dims these so a throwaway snapshot is
 * not read as finished work.
 *
 * @param {string} subject
 * @returns {boolean}
 */
export function isWipCommit(subject) {
  return /^wip(?![A-Za-z0-9_])/i.test(String(subject || "").trim());
}

/**
 * Computes the tooltip for an overflow "+N" refs badge.
 *
 * @param {Array<{ kind?: string, text?: string, pairedRemote?: { text: string } }>} extraRefs
 * @returns {string}
 */
export function extraRefsTooltip(extraRefs) {
  if (!extraRefs || !extraRefs.length) return "";
  return extraRefs.map(badgeTooltip).join(", ");
}

/**
 * Parses raw git log output formatted with Unit Separator (%x1f).
 *
 * @param {string} stdout
 * @returns {Array<any>}
 */
export function parseCommitLog(stdout) {
  if (!stdout || !stdout.trim()) return [];
  const rawLines = stdout.trim().split("\n").filter(Boolean);
  const commits = [];
  for (const line of rawLines) {
    const parts = line.split("\x1f");
    if (parts.length < 7) continue;
    const [hash, parentStr, author, email, timestamp, refStr, ...subjectParts] = parts;
    const subject = subjectParts.join("\x1f");
    const parents = parentStr ? parentStr.trim().split(" ").filter(Boolean) : [];
    const refs = parseRefs(refStr);
    const displayRefs = resolveDisplayRefs(refs);
    commits.push({
      hash,
      shortHash: hash.slice(0, 7),
      parents,
      author,
      email,
      timestamp: parseInt(timestamp, 10) || 0,
      subject,
      refs,
      displayRefs,
      isHead: refs.some((r) => r.kind === "head"),
    });
  }
  return commits;
}

/**
 * Computes topological DAG lanes for commits with stable line colors.
 * Keeps each branch line's color index consistent throughout its lifetime.
 * Outgoing connections to parents outside the loaded set terminate cleanly at row edge.
 *
 * @param {Array<any>} commits
 * @returns {number} maxGlobalLane
 */
export function computeLanes(commits, options = {}) {
  let activeLanes = [];
  let activeLaneColors = [];
  let nextColorIdx = 0;
  let maxGlobalLane = 0;
  const commitHashes = new Set(commits.map((c) => c.hash));
  // Edges leaving the previous row, waiting to learn where they land in this one.
  let pending = [];

  for (let i = 0; i < commits.length; i++) {
    const commit = commits[i];
    const hash = commit.hash;
    const parents = commit.parents || [];

    // Find all indices in activeLanes where activeLanes[l] === commit.hash
    const matchingLanes = [];
    for (let l = 0; l < activeLanes.length; l++) {
      if (activeLanes[l] === hash) {
        matchingLanes.push(l);
      }
    }

    let lane;
    let colorIdx;
    if (matchingLanes.length > 0) {
      lane = matchingLanes[0];
      colorIdx = activeLaneColors[lane] ?? nextColorIdx++;
      commit.fromChild = true;
      commit.convergingLanes = matchingLanes.slice(1).map((cLane) => ({
        lane: cLane,
        colorIdx: activeLaneColors[cLane] ?? cLane,
      }));
      // Clear matching lanes
      for (const m of matchingLanes) {
        activeLanes[m] = null;
        activeLaneColors[m] = null;
      }
    } else {
      const firstNull = activeLanes.indexOf(null);
      if (firstNull === -1) {
        lane = activeLanes.length;
        activeLanes.push(null);
        activeLaneColors.push(null);
      } else {
        lane = firstNull;
      }
      colorIdx = nextColorIdx++;
      commit.fromChild = false;
      commit.convergingLanes = [];
    }

    commit.lane = lane;
    commit.colorIdx = colorIdx;

    // Resolve the edges crossing the boundary above this row. An edge that
    // carries this commit's hash lands on its node; any other keeps its slot.
    // Each edge is drawn as one S-curve from the previous node row to this
    // one: the upper half in the previous row, the lower half here.
    commit.edgesUp = pending.map((e) => ({
      from: e.from,
      to: e.hash === hash ? lane : e.slot,
      colorIdx: e.colorIdx,
      fromWorkingTree: e.fromWorkingTree,
    }));
    if (i > 0) commits[i - 1].edgesDown = commit.edgesUp;

    // Pass-through lanes: lanes that continue across this commit row
    commit.passThroughLanes = [];
    for (let l = 0; l < activeLanes.length; l++) {
      if (activeLanes[l] !== null && l !== lane) {
        commit.passThroughLanes.push({
          lane: l,
          colorIdx: activeLaneColors[l] ?? l,
        });
      }
    }

    // Process parents
    commit.parentConnections = [];
    for (let pIdx = 0; pIdx < parents.length; pIdx++) {
      const pHash = parents[pIdx];
      const parentExists = commitHashes.has(pHash);

      if (!parentExists && options.terminateMissingParents) {
        // Parent is outside the current filtered view or reachability.
        // Render an outgoing connector that gracefully terminates at the row edge.
        commit.parentConnections.push({
          toLane: lane,
          colorIdx: colorIdx,
          parentHash: pHash,
          terminated: true,
        });
        continue;
      }

      const existingLane = activeLanes.indexOf(pHash);
      if (existingLane !== -1) {
        commit.parentConnections.push({
          toLane: existingLane,
          colorIdx: activeLaneColors[existingLane] ?? existingLane,
          parentHash: pHash,
          terminated: false,
        });
      } else {
        if (pIdx === 0 && activeLanes[lane] === null) {
          activeLanes[lane] = pHash;
          activeLaneColors[lane] = colorIdx; // retain stream color
          commit.parentConnections.push({
            toLane: lane,
            colorIdx: colorIdx,
            parentHash: pHash,
            terminated: false,
          });
        } else {
          // A side branch (or branch whose direct lane is unavailable) must not reuse
          // the commit's own lane, which would cause an abrupt color switch on a straight rail.
          let newLane = -1;
          for (let l = 0; l < activeLanes.length; l++) {
            if (activeLanes[l] === null && l !== lane) {
              newLane = l;
              break;
            }
          }
          const newColor = pIdx === 0 ? colorIdx : nextColorIdx++;
          if (newLane === -1) {
            newLane = activeLanes.length;
            activeLanes.push(pHash);
            activeLaneColors.push(newColor);
          } else {
            activeLanes[newLane] = pHash;
            activeLaneColors[newLane] = newColor;
          }
          commit.parentConnections.push({
            toLane: newLane,
            colorIdx: newColor,
            parentHash: pHash,
            terminated: false,
          });
        }
      }
    }

    // Trim trailing nulls
    while (activeLanes.length > 0 && activeLanes[activeLanes.length - 1] === null) {
      activeLanes.pop();
      activeLaneColors.pop();
    }

    // Edges leaving this row: every pass-through rail plus every live parent link.
    pending = [
      ...commit.passThroughLanes.map((p) => ({
        from: p.lane,
        slot: p.lane,
        hash: activeLanes[p.lane],
        colorIdx: p.colorIdx,
      })),
      // A first-parent edge keeps this commit's color even when it bends into
      // another lane, so a side branch rejoins its base in its own color.
      ...commit.parentConnections
        .filter((c) => !c.terminated)
        .map((c) => ({
          from: lane,
          slot: c.toLane,
          hash: c.parentHash,
          colorIdx: c.parentHash === parents[0] ? colorIdx : c.colorIdx,
          fromWorkingTree: !!commit.isWorkingTree,
        })),
    ];
    commit.edgesDown = [];

    const rowMax = Math.max(
      lane,
      ...commit.passThroughLanes.map((p) => p.lane),
      ...commit.convergingLanes.map((c) => c.lane),
      ...commit.parentConnections.map((c) => c.toLane),
      0
    );
    if (rowMax > maxGlobalLane) maxGlobalLane = rowMax;
    commit.maxLaneAtRow = rowMax;
  }
  // A view cut by pagination leaves the last row's edges running off the bottom.
  const last = commits[commits.length - 1];
  if (last) {
    last.edgesDown = pending.map((e) => ({
      from: e.from,
      to: e.slot,
      colorIdx: e.colorIdx,
      fromWorkingTree: e.fromWorkingTree,
    }));
  }

  return maxGlobalLane;
}

/**
 * Moves a node aside when a commit both removes a file and adds entries under
 * the same path (or the other way around). Git paths cannot contain NUL, so a
 * NUL-prefixed key can never collide with a real name and both rows stay in
 * the tree.
 */
function parkNode(children, key, node) {
  children.delete(key);
  let parkedKey = `\0${node.path}`;
  let suffix = 1;
  while (children.has(parkedKey)) {
    parkedKey = `\0${node.path}\0${suffix++}`;
  }
  children.set(parkedKey, node);
}

/**
 * Builds a hierarchical tree from a flat list of files with changed paths.
 *
 * A single commit can report both a file and paths below it: replacing a
 * directory with a symlink shows the new `foo` file next to the removed
 * `foo/bar` file. Both entries are kept instead of assuming the first one is a
 * directory.
 *
 * Git reports an embedded repository (a linked worktree or a submodule) as one
 * path ending in `/`. Such a path becomes a single non-diffable row named after
 * its last segment; it must never grow an empty-named child row.
 */
export function buildFileTree(files) {
  const root = { isDir: true, path: "", name: "", children: new Map(), add: 0, del: 0 };

  for (const file of files) {
    const rawPath = String(file?.path ?? "");
    const trimmedPath = rawPath.replace(/\/+$/, "");
    if (!trimmedPath) continue;
    const nestedRepo = /\/+$/.test(rawPath);
    const parts = trimmedPath.split("/");
    let current = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      const dirPath = parts.slice(0, i + 1).join("/");
      let dirNode = current.children.get(part);
      if (dirNode && !dirNode.isDir) {
        // A file already occupies this name; keep it visible and descend into
        // a directory node instead.
        parkNode(current.children, part, dirNode);
        dirNode = null;
      }
      if (!dirNode) {
        dirNode = {
          isDir: true,
          path: dirPath,
          name: part,
          children: new Map(),
          add: 0,
          del: 0,
        };
        current.children.set(part, dirNode);
      }
      dirNode.add += file.add || 0;
      dirNode.del += file.del || 0;
      current = dirNode;
    }
    const fileName = parts[parts.length - 1];
    const existing = current.children.get(fileName);
    if (existing?.isDir) {
      // A directory already occupies this name; keep its contents and show the
      // file as a sibling row with the same display path.
      parkNode(current.children, fileName, existing);
    }
    current.children.set(fileName, {
      isDir: false,
      path: rawPath,
      name: fileName,
      file: nestedRepo ? { ...file, path: rawPath, binary: true, nestedRepo: true } : file,
      add: file.add || 0,
      del: file.del || 0,
      status: file.status || "M",
    });
    root.add += file.add || 0;
    root.del += file.del || 0;
  }

  return root;
}

/**
 * Flattens the file tree into rows for display, sorting folders first then files alphabetically.
 */
export function flattenFileTree(node, depth, collapsedFolders, rows = []) {
  const entries = Array.from(node.children.values());
  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) {
      return a.isDir ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });

  for (const entry of entries) {
    if (entry.isDir) {
      const isExpanded = !collapsedFolders.has(entry.path);
      rows.push({
        isDir: true,
        path: entry.path,
        name: entry.name,
        depth,
        isExpanded,
        add: entry.add,
        del: entry.del,
      });
      if (isExpanded) {
        flattenFileTree(entry, depth + 1, collapsedFolders, rows);
      }
    } else {
      rows.push({
        isDir: false,
        path: entry.path,
        name: entry.name,
        depth,
        file: entry.file,
        status: entry.status,
        add: entry.add,
        del: entry.del,
      });
    }
  }

  return rows;
}

/** Pane width at which the details body splits into message and files columns. */
export const DETAILS_COLUMNS_MIN_WIDTH = 700;
/** Readable bounds for the commit-message column in the two-column layout. */
export const DETAILS_MESSAGE_MIN_WIDTH = 260;
export const DETAILS_MESSAGE_MAX_WIDTH = 440;

/**
 * Decides how the commit details body is laid out.
 *
 * Below the breakpoint the commit message and the changed-file tree stack in
 * one column. At or above it they sit side by side, so a wide pane does not
 * spend the top half of the tree on a short description. The message column
 * takes 40% of the width, clamped to a readable range, and the tree keeps the
 * rest of the pane.
 *
 * @param {number | null | undefined} width Pane width in logical pixels.
 * @returns {{ columns: boolean, messageWidth: number }}
 */
export function detailsColumns(width) {
  const paneWidth = Number.isFinite(width) && width > 0 ? width : 0;
  if (paneWidth < DETAILS_COLUMNS_MIN_WIDTH) {
    return { columns: false, messageWidth: 0 };
  }
  const messageWidth = Math.min(
    DETAILS_MESSAGE_MAX_WIDTH,
    Math.max(DETAILS_MESSAGE_MIN_WIDTH, Math.round(paneWidth * 0.4))
  );
  return { columns: true, messageWidth };
}

export const NON_DIFFABLE_EXTENSIONS = new Set([
  // Images
  "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "tiff", "tif", "avif",
  "heic", "heif", "psd", "ai", "raw", "icns", "svgz",
  // Audio
  "mp3", "wav", "ogg", "flac", "aac", "m4a", "wma", "opus", "aiff", "mid", "midi",
  // Video
  "mp4", "mkv", "avi", "mov", "webm", "flv", "wmv", "m4v", "3gp", "mpg", "mpeg",
  // Archives & Compressed
  "zip", "tar", "gz", "bz2", "xz", "7z", "rar", "tgz", "zst", "lz", "lzma", "cab", "iso", "dmg",
  // Binaries, Libraries & Bytecode
  "exe", "dll", "so", "dylib", "bin", "o", "a", "obj", "lib", "class", "pyc", "pyo", "pyd", "wasm",
  // Documents & Proprietary Formats
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp",
  // Fonts
  "ttf", "otf", "woff", "woff2", "eot",
  // Databases & Serialized Data
  "db", "sqlite", "sqlite3", "parquet", "h5", "hdf5", "pkl", "pickle",
]);

/**
 * Returns false if a file is known to be binary/non-diffable by extension or
 * by metadata (e.g. `file.binary === true` from git numstat).
 *
 * @param {string | { path?: string, binary?: boolean } | null | undefined} fileOrPath
 * @param {{ binary?: boolean } | null | undefined} [extra]
 * @returns {boolean}
 */
export function isDiffable(fileOrPath, extra) {
  if (!fileOrPath) return false;
  const path = typeof fileOrPath === "string" ? fileOrPath : fileOrPath?.path ?? "";
  if (!path) return false;
  // A status path ending in `/` is a directory or an embedded repository, not
  // a file that can be opened in a diff.
  if (/\/+$/.test(path)) return false;
  const fileObj = typeof fileOrPath === "object" ? fileOrPath : extra;

  if (fileObj?.binary === true || fileObj?.file?.binary === true) return false;
  if (extra?.binary === true || extra?.file?.binary === true) return false;

  const dot = path.lastIndexOf(".");
  if (dot !== -1) {
    const ext = path.slice(dot + 1).toLowerCase();
    if (NON_DIFFABLE_EXTENSIONS.has(ext)) {
      return false;
    }
  }

  return true;
}

/**
 * Detects whether Git's diff output represents a binary file rather than text.
 * Only matches top-level Git diff header lines, never lines inside diff hunks.
 *
 * @param {string | null | undefined} text
 * @returns {boolean}
 */
export function isBinaryDiff(text) {
  if (typeof text !== "string" || !text) return false;
  if (text.includes("\0")) return true;
  for (const line of text.split("\n")) {
    if (line.startsWith("Binary files ") && line.endsWith(" differ")) return true;
    if (line === "GIT binary patch" || line.startsWith("GIT binary patch ")) return true;
  }
  return false;
}

/**
 * Parses a unified diff into the rows the diff tab draws.
 *
 * File headers (`diff --git`, `index`, `---`, `+++`, mode/rename lines) are
 * dropped: the tab header already names the file. Hunk headers become their
 * own row, and every line carries the old and new line numbers so the view can
 * show both gutters.
 *
 * @param {string} text
 * @returns {Array<{ kind: "@" | "+" | "-" | " " | "\\" | "", text: string, oldNum?: number, newNum?: number }>}
 */
export function diffRows(text) {
  /** @type {Array<any>} */
  const rows = [];
  let oldNum = 0;
  let newNum = 0;
  let inHunk = false;
  const clip = (line) => (line.length > 4000 ? line.slice(0, 4000) + "…" : line);

  for (const raw of text.split("\n")) {
    if (
      raw.startsWith("diff --git ") ||
      raw.startsWith("index ") ||
      raw.startsWith("--- ") ||
      raw.startsWith("+++ ") ||
      raw.startsWith("new file mode ") ||
      raw.startsWith("deleted file mode ") ||
      raw.startsWith("old mode ") ||
      raw.startsWith("new mode ") ||
      raw.startsWith("similarity index ") ||
      raw.startsWith("dissimilarity index ") ||
      raw.startsWith("rename from ") ||
      raw.startsWith("rename to ") ||
      raw.startsWith("Binary files ") ||
      raw.startsWith("GIT binary patch") ||
      raw.startsWith("literal ")
    ) {
      continue;
    }

    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
    if (hunk) {
      inHunk = true;
      oldNum = Number(hunk[1]);
      newNum = Number(hunk[2]);
      rows.push({ kind: "@", text: clip(raw) });
      continue;
    }

    if (!inHunk) continue;
    if (raw.startsWith("\\")) {
      rows.push({ kind: "\\", text: clip(raw) });
    } else if (raw.startsWith("-")) {
      rows.push({ kind: "-", oldNum: oldNum++, text: clip(raw.slice(1)) });
    } else if (raw.startsWith("+")) {
      rows.push({ kind: "+", newNum: newNum++, text: clip(raw.slice(1)) });
    } else if (raw.startsWith(" ")) {
      rows.push({ kind: " ", oldNum: oldNum++, newNum: newNum++, text: clip(raw.slice(1)) });
    } else if (raw) {
      rows.push({ kind: "", text: clip(raw) });
    }
  }

  return rows;
}

/**
 * Builds safe arguments for git tag.
 * Ensures --end-of-options precedes the user-provided name. `annotated` lets a
 * rename keep an annotated tag annotated even when its message is empty.
 */
export function tagArgs(name, msg, hash, { annotated = Boolean(msg) } = {}) {
  if (annotated) {
    return ["tag", "-a", "-m", msg ?? "", "--end-of-options", name, hash];
  }
  return ["tag", "--end-of-options", name, hash];
}

/**
 * Builds safe arguments for deleting a local tag. Remote tags are untouched.
 *
 * @param {string} name
 * @returns {string[]}
 */
export function deleteTagArgs(name) {
  return ["tag", "-d", "--end-of-options", name];
}

/**
 * Builds the refspec that publishes one local tag without allowing a forced
 * update of a different remote tag with the same name.
 *
 * @param {string} remote
 * @param {string} name
 * @returns {string[]}
 */
export function pushTagArgs(remote, name) {
  const ref = `refs/tags/${name}`;
  return ["push", remote, "--end-of-options", `${ref}:${ref}`];
}

/**
 * Builds safe arguments for deleting one tag from a remote.
 *
 * @param {string} remote
 * @param {string} name
 * @returns {string[]}
 */
export function deleteRemoteTagArgs(remote, name) {
  return ["push", remote, "--delete", "--end-of-options", `refs/tags/${name}`];
}

/**
 * Builds arguments that ask one remote for exactly one tag. `--refs` hides the
 * peeled `^{}` companion of annotated tags.
 *
 * @param {string} remote
 * @param {string} name
 * @returns {string[]}
 */
export function lsRemoteTagArgs(remote, name) {
  return ["ls-remote", "--tags", "--refs", remote, `refs/tags/${name}`];
}

/**
 * Lists the tag names in `git ls-remote --tags --refs` output.
 *
 * @param {string | null | undefined} stdout
 * @returns {string[]}
 */
export function parseRemoteTags(stdout) {
  const names = new Set();
  for (const line of String(stdout ?? "").split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2 || !parts[1].startsWith("refs/tags/") || parts[1].endsWith("^{}")) {
      continue;
    }
    names.add(parts[1].slice("refs/tags/".length));
  }
  return [...names];
}

/**
 * Reports whether `git ls-remote --tags --refs` output contains the exact tag.
 *
 * @param {string | null | undefined} stdout
 * @param {string} name
 * @returns {boolean}
 */
export function remoteTagExists(stdout, name) {
  const wanted = `refs/tags/${name}`;
  return String(stdout ?? "")
    .split("\n")
    .map((line) => line.trim())
    .some((line) => {
      if (!line) return false;
      const parts = line.split(/\s+/);
      return parts.length >= 2 && parts[1] === wanted;
    });
}

/**
 * Builds safe arguments for git log.
 * Ensures options like --all precede --end-of-options, and -- terminates ref.
 */
export function logArgs(branchFilter, commitLimit = 500) {
  const args = [
    "log",
    "--date-order",
    "--decorate=full",
    "-n",
    String(commitLimit),
    "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s",
  ];
  if (branchFilter === "all") {
    // `--exclude` only applies to refs listed after it. `--all` includes
    // refs/stash, whose WIP/index/untracked commits are internal stash
    // plumbing rather than branch history, so keep them out of the graph.
    args.push("--exclude=refs/stash", "--all", "--");
  } else if (branchFilter === "current") {
    args.push("--end-of-options", "HEAD", "--");
  } else {
    args.push("--end-of-options", branchFilter, "--");
  }
  return args;
}

/**
 * Splits a remote branch reference name (e.g. "origin/main", "origin/feat/nested", "upstream/dev")
 * into its remote and branch components based on configured remotes or the first slash.
 *
 * @param {string} refText
 * @param {string[]} [remotes=[]]
 * @returns {{ remote: string, branch: string }}
 */
export function splitRemoteBranch(refText, remotes = []) {
  if (!refText) return { remote: "origin", branch: "" };
  const sortedRemotes = Array.isArray(remotes)
    ? remotes.slice().sort((a, b) => b.length - a.length)
    : [];
  for (const r of sortedRemotes) {
    if (refText.startsWith(`${r}/`)) {
      return { remote: r, branch: refText.slice(r.length + 1) };
    }
  }
  const slashIdx = refText.indexOf("/");
  if (slashIdx !== -1) {
    return {
      remote: refText.slice(0, slashIdx),
      branch: refText.slice(slashIdx + 1),
    };
  }
  return { remote: "origin", branch: refText };
}

/**
 * Builds the arguments for a toolbar push. A rejected push is only ever
 * retried with `--force-with-lease`: it still aborts when the remote moved
 * since the last fetch, while plain `--force` would overwrite that work.
 *
 * @param {{ hasUpstream?: boolean, remote?: string | null, branch?: string, force?: boolean }} [options]
 * @returns {string[]}
 */
export function pushArgs({ hasUpstream = false, remote = null, branch = "", force = false } = {}) {
  const args = ["push"];
  if (force) args.push("--force-with-lease");
  if (hasUpstream) return args;
  return [...args, "--set-upstream", "--end-of-options", remote, branch];
}

/**
 * Tells whether git refused a push because the remote branch has commits the
 * local branch lacks, which is the only rejection a force push can resolve.
 * Remote-hook rejections (protected branch, pre-receive) are not forceable.
 *
 * @param {string | null | undefined} output
 * @returns {boolean}
 */
export function isPushRejection(output) {
  const text = String(output ?? "");
  if (/\[remote rejected\]/i.test(text)) return false;
  return /non-fast-forward|fetch first|stale info|\[rejected\]/i.test(text);
}

/**
 * Builds safe arguments for deleting a remote branch via `git push`.
 *
 * @param {string} remote
 * @param {string} branch
 * @returns {string[]}
 */
export function deleteRemoteBranchArgs(remote, branch) {
  return ["push", remote, "--delete", "--end-of-options", branch];
}

/**
 * Refreshes one remote-tracking ref before it is renamed, so a stale local view
 * can never make the rename drop remote-only commits when the old branch is
 * deleted.
 *
 * @param {string} remote
 * @param {string} branch
 * @returns {string[]}
 */
export function fetchRemoteBranchArgs(remote, branch) {
  return [
    "fetch",
    remote,
    "--end-of-options",
    `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`,
  ];
}

/**
 * Builds the refspec that recreates a remote branch under a new name before
 * the old name is deleted. Git cannot rename a remote branch in place, so the
 * refreshed remote-tracking ref is pushed to the new name first; this preserves
 * the remote content instead of uploading unpushed local commits.
 *
 * @param {string} remote
 * @param {string} oldBranch
 * @param {string} newBranch
 * @returns {string[]}
 */
export function renameRemoteBranchPushArgs(remote, oldBranch, newBranch) {
  const source = `refs/remotes/${remote}/${oldBranch}`;
  return ["push", remote, "--end-of-options", `${source}:refs/heads/${newBranch}`];
}

// --- Git worktrees ------------------------------------------------------

/**
 * Optional Herdr mod (space-actions repo) that owns worktree create, open, and
 * remove. Worktree switching and removal appear only while its manifest exists.
 */
export const SPACE_ACTIONS_MOD = "worktree-plus";

/**
 * Normalises a checkout path for comparison: forward slashes and no trailing
 * slash, so the same folder compares equal however it was spelled.
 *
 * @param {string | null | undefined} path
 * @returns {string}
 */
export function normalizeCheckoutPath(path) {
  return String(path ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
}

/**
 * Derives a folder name from a clone URL or path. Trailing slashes and a
 * `.git` suffix are dropped, then the last path segment is sanitised so it is
 * safe to use as a directory name.
 *
 * @param {string | null | undefined} url
 * @returns {string}
 */
export function repoNameFromUrl(url) {
  const trimmed = String(url ?? "")
    .trim()
    .replace(/[\\/]+$/, "")
    .replace(/\.git$/i, "");
  const parts = trimmed.split(/[\\/:]/).filter((part) => part && part !== "." && part !== "..");
  const last = parts[parts.length - 1] || "";
  const safe = last.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+/, "");
  return safe || "repository";
}

/**
 * Picks where `git clone` should land. An empty folder receives the checkout
 * directly; a folder that already has entries gets a subfolder named after the
 * repository, so an existing project is never overwritten.
 *
 * @param {string | null | undefined} folder
 * @param {string | null | undefined} url
 * @param {boolean} folderHasEntries
 * @returns {string}
 */
export function cloneDestination(folder, url, folderHasEntries) {
  const raw = String(folder ?? "").trim();
  const base = /^[A-Za-z]:[\\/]$/.test(raw) || raw === "/" ? raw : raw.replace(/[\\/]+$/, "");
  if (!base) return repoNameFromUrl(url);
  if (!folderHasEntries) return base;
  const separator = base.includes("\\") && !base.includes("/") ? "\\" : "/";
  const needsSeparator = !/[\\/]$/.test(base);
  return `${base}${needsSeparator ? separator : ""}${repoNameFromUrl(url)}`;
}

/**
 * Parses `git worktree list --porcelain`. Records are separated by blank lines
 * and each starts with a `worktree <path>` line. Bare and prunable records are
 * skipped, but the first record is always the main checkout, so a linked
 * checkout is never mistaken for it.
 *
 * @param {string} stdout
 * @returns {Array<{ path: string, branch: string | null, main: boolean }>}
 */
export function parseWorktreeList(stdout) {
  /** @type {Array<{ path: string, branch: string | null, bare: boolean, prunable: boolean }>} */
  const records = [];
  let current = null;
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    if (line === "") {
      current = null;
    } else if (line.startsWith("worktree ")) {
      current = { path: line.slice("worktree ".length), branch: null, bare: false, prunable: false };
      records.push(current);
    } else if (current) {
      if (line === "bare") current.bare = true;
      else if (line === "prunable" || line.startsWith("prunable ")) current.prunable = true;
      else if (line.startsWith("branch ")) {
        current.branch = line.slice("branch ".length).replace(/^refs\/heads\//, "");
      }
    }
  }
  /** @type {Array<{ path: string, branch: string | null, main: boolean }>} */
  const checkouts = [];
  records.forEach((record, index) => {
    if (record.bare || record.prunable || !record.path) return;
    checkouts.push({ path: record.path, branch: record.branch, main: index === 0 });
  });
  return checkouts;
}

/**
 * Repository-relative roots of linked worktrees nested inside this checkout.
 *
 * A worktree created under the repository (for example
 * `.worktrees/feature`) is a separate checkout, but Git reports its root as an
 * untracked embedded repository in the main checkout. The working-tree list
 * must not treat it as project content: committing it would record a gitlink,
 * not the worktree's files.
 *
 * Worktrees outside the current checkout, and the current checkout itself,
 * produce no prefix.
 *
 * @param {string | null | undefined} root Absolute current checkout root.
 * @param {Array<{ path: string, branch: string | null, main: boolean }>} checkouts
 * @returns {string[]} Forward-slash relative paths without trailing slashes.
 */
export function linkedWorktreePrefixes(root, checkouts) {
  const normRoot = normalizeCheckoutPath(root);
  if (!normRoot) return [];
  const prefixes = [];
  for (const checkout of checkouts ?? []) {
    if (!checkout || checkout.main) continue;
    const path = normalizeCheckoutPath(checkout.path);
    if (!path.startsWith(normRoot + "/")) continue;
    const relative = path.slice(normRoot.length + 1);
    if (relative && !relative.startsWith("../")) prefixes.push(relative);
  }
  return prefixes;
}

/**
 * Whether a `git status` path belongs to a linked worktree nested inside the
 * current checkout. Git emits the worktree root with a trailing slash, so the
 * comparison ignores trailing slashes and never matches a sibling whose name
 * only starts with the worktree name (`feature` vs `feature-2`).
 *
 * @param {string | null | undefined} path Repository-relative status path.
 * @param {string[]} prefixes Result of {@link linkedWorktreePrefixes}.
 * @returns {boolean}
 */
export function isLinkedWorktreePath(path, prefixes) {
  const norm = normalizeCheckoutPath(path);
  if (!norm) return false;
  return (prefixes ?? []).some((prefix) => {
    const p = normalizeCheckoutPath(prefix);
    return p !== "" && (norm === p || norm.startsWith(p + "/"));
  });
}

/**
 * Maps each local branch checked out in a linked worktree to that checkout's
 * path. The main checkout is left out: its branch is an ordinary branch.
 *
 * @param {Array<{ path: string, branch: string | null, main: boolean }>} checkouts
 * @returns {Map<string, string>}
 */
export function worktreeBranchMap(checkouts) {
  const branches = new Map();
  for (const checkout of checkouts ?? []) {
    if (!checkout.main && checkout.branch) branches.set(checkout.branch, checkout.path);
  }
  return branches;
}

/**
 * Finds the checkout, other than the current root, that holds a local branch.
 * Returns null when no other checkout has it.
 *
 * @param {Array<{ path: string, branch: string | null, main: boolean }>} checkouts
 * @param {string} branch
 * @param {string | null | undefined} currentRoot
 * @returns {{ path: string, branch: string | null, main: boolean } | null}
 */
export function findBranchCheckout(checkouts, branch, currentRoot) {
  if (!branch) return null;
  const here = normalizeCheckoutPath(currentRoot);
  return (
    (checkouts ?? []).find(
      (checkout) => checkout.branch === branch && normalizeCheckoutPath(checkout.path) !== here
    ) ?? null
  );
}

/**
 * Sets `isWorktree` and `worktreePath` on every local display ref whose branch
 * is checked out in a linked worktree. The refs are created per parse, so they
 * are updated in place and the badge renderer and tooltip read the flags.
 *
 * @param {Array<any>} commits
 * @param {Array<{ path: string, branch: string | null, main: boolean }>} checkouts
 * @returns {Array<any>} the same commits
 */
export function markWorktreeRefs(commits, checkouts) {
  const branches = worktreeBranchMap(checkouts);
  for (const commit of commits ?? []) {
    for (const ref of commit.displayRefs ?? []) {
      if (ref.kind !== "local") continue;
      const path = branches.get(ref.text);
      ref.isWorktree = path !== undefined;
      ref.worktreePath = path ?? null;
    }
  }
  return commits;
}

/**
 * Finds the Herdr space that shows a checkout. A space matches when its first
 * terminal (or, without one, its folder) sits inside the checkout path on the
 * same machine. A checkout nested inside this one keeps the terminals in it, and
 * a sibling that only shares a name prefix (/a/wt2 for /a/wt) never matches.
 *
 * @param {string} checkoutPath
 * @param {Array<any>} spaceList spaces() entries: { id, machine, tabs, folder }
 * @param {Array<any>} paneList panes() entries: { tab, cwd }
 * @param {string | null | undefined} on machine the repository lives on (null for this machine)
 * @param {string[]} [checkoutPaths=[]] every checkout path of the repository, to resolve nesting
 * @returns {any | null} the matching space, or null
 */
export function findCheckoutSpace(checkoutPath, spaceList, paneList, on, checkoutPaths = []) {
  const target = normalizeCheckoutPath(checkoutPath);
  if (!target) return null;
  const within = (path, dir) => path === dir || path.startsWith(dir + "/");
  const nested = (checkoutPaths ?? [])
    .map(normalizeCheckoutPath)
    .filter((path) => path !== target && within(path, target));
  const machine = on ?? null;
  const placeOf = (space) => {
    const tabIds = new Set((space.tabs ?? []).map((tab) => tab.id));
    const pane = (paneList ?? []).find((p) => tabIds.has(p.tab) && p.cwd);
    return normalizeCheckoutPath(pane ? pane.cwd : space.folder);
  };
  return (
    (spaceList ?? []).find((space) => {
      if ((space.machine ?? null) !== machine) return false;
      const at = placeOf(space);
      if (!at || !within(at, target)) return false;
      return !nested.some((dir) => within(at, dir));
    }) ?? null
  );
}

/**
 * Builds the check that decides whether a local branch is fully merged into
 * HEAD. Git exits 0 when it is merged and 1 when it is not; any other code means
 * the check itself failed. The ref is spelled out in full so a branch name can
 * never be read as an option.
 *
 * @param {string} branch
 * @returns {string[]}
 */
export function mergedCheckArgs(branch) {
  return ["merge-base", "--is-ancestor", "--end-of-options", `refs/heads/${branch}`, "HEAD"];
}

/**
 * Builds `git worktree remove` for one linked checkout. It is never forced: git
 * refuses a checkout with local changes, untracked files, or submodules, and the
 * caller keeps its dialog open with that error.
 *
 * @param {string} path
 * @returns {string[]}
 */
export function removeWorktreeArgs(path) {
  return ["worktree", "remove", "--end-of-options", path];
}

// --- Diff syntax highlighting -------------------------------------------

const KEYWORDS = {
  js: new Set(
    "const let var function return if else for while do switch case break continue new class extends super this import export from default async await try catch finally throw typeof instanceof in of null undefined true false static get set yield delete void interface type enum implements readonly public private protected as satisfies keyof namespace declare abstract override using".split(" ")
  ),
  py: new Set(
    "def class return if elif else for while in not and or is None True False import from as try except finally raise with yield lambda pass break continue global nonlocal async await self match case".split(" ")
  ),
  go: new Set(
    "func package import var const type struct interface map chan go defer return if else for range switch case break continue select nil true false make new len cap append string int bool byte rune error float64 float32 int64 int32 uint uint64 uint32 any fallthrough goto".split(" ")
  ),
  rs: new Set(
    "fn let mut const struct enum impl trait use mod pub crate self Self super match if else loop while for in return break continue where async await move ref as dyn type unsafe extern true false None Some Ok Err static union".split(" ")
  ),
  sh: new Set(
    "if then else elif fi for while until do done case esac function in select time export local readonly return exit set unset shift source alias declare typeset break continue".split(" ")
  ),
  sql: new Set(
    "select from where join left right inner outer full on group by order having limit offset insert into values update set delete create table alter drop index view and or not null as distinct count sum avg min max union all case when then else end like in exists between is".split(" ")
  ),
  css: new Set(["none", "inherit", "initial", "unset", "revert", "auto", "transparent", "currentColor"]),
  data: new Set(["true", "false", "null", "yes", "no", "on", "off"]),
};

const LANGS = {
  js: { line: ["//"], block: ["/*", "*/"], quotes: ["'", '"', "`"], keywords: KEYWORDS.js, id: /[A-Za-z_$][\w$]*/y },
  css: {
    line: ["//"],
    block: ["/*", "*/"],
    quotes: ["'", '"'],
    keywords: KEYWORDS.css,
    css: true,
    id: /-{0,2}[A-Za-z_][\w-]*/y,
  },
  json: { quotes: ['"'], keywords: KEYWORDS.data, json: true, id: /[A-Za-z_$][\w$]*/y },
  py: { line: ["#"], quotes: ["'", '"'], keywords: KEYWORDS.py, id: /[A-Za-z_][\w]*/y },
  go: { line: ["//"], block: ["/*", "*/"], quotes: ["'", '"', "`"], keywords: KEYWORDS.go, id: /[A-Za-z_][\w]*/y },
  rs: { line: ["//"], block: ["/*", "*/"], quotes: ['"'], keywords: KEYWORDS.rs, id: /[A-Za-z_][\w]*/y },
  sh: { line: ["#"], quotes: ["'", '"'], keywords: KEYWORDS.sh, id: /[A-Za-z_][\w]*/y },
  sql: { line: ["--"], block: ["/*", "*/"], quotes: ["'", '"'], keywords: KEYWORDS.sql, id: /[A-Za-z_][\w$]*/y, ci: true },
  yaml: { line: ["#"], quotes: ["'", '"'], keywords: KEYWORDS.data, key: ":", id: /[A-Za-z_][\w.-]*/y },
  toml: { line: ["#"], quotes: ["'", '"'], keywords: KEYWORDS.data, key: "=", id: /[A-Za-z_][\w.-]*/y },
  html: { block: ["<!--", "-->"], quotes: ["'", '"'], keywords: new Set(), html: true, id: /[A-Za-z_:][\w:.-]*/y },
  plain: { keywords: new Set(), id: /[A-Za-z_$][\w$]*/y },
};

const EXTENSION_LANG = {
  js: "js", mjs: "js", cjs: "js", jsx: "js", ts: "js", tsx: "js", mts: "js", cts: "js",
  css: "css", scss: "css", sass: "css", less: "css",
  json: "json", jsonc: "json", json5: "json",
  py: "py", pyi: "py",
  go: "go", rs: "rs",
  sh: "sh", bash: "sh", zsh: "sh", fish: "sh",
  sql: "sql",
  yml: "yaml", yaml: "yaml",
  toml: "toml",
  html: "html", htm: "html", vue: "html", svelte: "html", xml: "html", svg: "html",
};

/** The highlighter family for a file path, by extension. */
export function languageOf(path) {
  const name = String(path ?? "");
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  return EXTENSION_LANG[ext] ?? "plain";
}

/** Index of the closing quote, honouring backslash escapes, or -1. */
function closingQuote(text, from, quote) {
  for (let i = from; i < text.length; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    if (text[i] === quote) return i;
  }
  return -1;
}

/**
 * Splits one line into coloured spans for a language.
 *
 * The scanner is deliberately small: comments, strings, numbers, keywords,
 * functions/types and (for CSS/YAML/TOML) keys and custom properties. Block
 * comments and template literals carry over into the next line through
 * `state`, so a multi-line comment is not repainted as code.
 *
 * @param {string} text
 * @param {string} language
 * @param {{ block?: boolean, quote?: string | null }} state
 * @returns {Array<{ text: string, kind: string }>}
 */
export function tokenizeLine(text, language, state) {
  const cfg = LANGS[language] ?? LANGS.plain;
  /** @type {Array<{ text: string, kind: string }>} */
  const spans = [];
  const add = (kind, value) => {
    if (value) spans.push({ text: value, kind });
  };

  let i = 0;
  let pending = null;

  // CSS declaration and YAML/TOML key: colour the leading name.
  if (cfg.css) {
    const m = /^(\s*)([A-Za-z-][\w-]*)(\s*):(?!:)/.exec(text);
    if (m) {
      add("plain", m[1]);
      add("property", m[2]);
      add("plain", m[3] + ":");
      i = m[0].length;
    }
  } else if (cfg.key) {
    const re = cfg.key === "=" ? /^(\s*)([A-Za-z_][\w.-]*)(\s*)=/ : /^(\s*(?:-\s+)?)([A-Za-z_][\w.-]*)(\s*):(?!:)/;
    const m = re.exec(text);
    if (m) {
      add("plain", m[1]);
      add("property", m[2]);
      add("plain", m[3] + cfg.key);
      i = m[0].length;
    }
  }

  while (i < text.length) {
    if (state.block) {
      const end = cfg.block ? text.indexOf(cfg.block[1], i) : -1;
      if (end === -1) {
        add("comment", text.slice(i));
        i = text.length;
        break;
      }
      add("comment", text.slice(i, end + cfg.block[1].length));
      i = end + cfg.block[1].length;
      state.block = false;
      continue;
    }

    if (state.quote) {
      const end = closingQuote(text, i, state.quote);
      if (end === -1) {
        add("string", text.slice(i));
        i = text.length;
        break;
      }
      add("string", text.slice(i, end + 1));
      i = end + 1;
      state.quote = null;
      continue;
    }

    if (cfg.block && text.startsWith(cfg.block[0], i)) {
      const end = text.indexOf(cfg.block[1], i + cfg.block[0].length);
      if (end === -1) {
        add("comment", text.slice(i));
        state.block = true;
        i = text.length;
        break;
      }
      add("comment", text.slice(i, end + cfg.block[1].length));
      i = end + cfg.block[1].length;
      continue;
    }

    const lineComment = (cfg.line ?? []).find(
      (marker) => text.startsWith(marker, i) && (marker !== "#" || i === 0 || /[\s;([{,]/.test(text[i - 1]))
    );
    if (lineComment) {
      add("comment", text.slice(i));
      break;
    }

    if (cfg.css && text[i] === "@") {
      const m = /^@[\w-]+/.exec(text.slice(i));
      if (m) {
        add("keyword", m[0]);
        i += m[0].length;
        continue;
      }
    }

    if (cfg.css && text[i] === "#") {
      const m = /^#[0-9a-fA-F]{3,8}\b/.exec(text.slice(i));
      if (m) {
        add("number", m[0]);
        i += m[0].length;
        continue;
      }
    }

    if (cfg.quotes?.includes(text[i])) {
      const quote = text[i];
      const end = closingQuote(text, i + 1, quote);
      const value = end === -1 ? text.slice(i) : text.slice(i, end + 1);
      const after = end === -1 ? "" : text.slice(end + 1);
      let kind = "string";
      if (cfg.json && /^\s*:/.test(after)) kind = "property";
      else if (cfg.html && /^\s*=/.test(after)) kind = "property";
      add(kind, value);
      if (end === -1 && quote === "`") state.quote = quote;
      i = end === -1 ? text.length : end + 1;
      continue;
    }

    if (/[0-9]/.test(text[i]) || (text[i] === "." && /[0-9]/.test(text[i + 1] ?? ""))) {
      const m = /^(?:0[xX][0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)(?:[a-zA-Z%]+)?/.exec(text.slice(i));
      if (m) {
        add("number", m[0]);
        i += m[0].length;
        continue;
      }
    }

    if (cfg.html && text[i] === "<") {
      const m = /^<\/?([A-Za-z][\w:-]*)/.exec(text.slice(i));
      if (m) {
        add("punct", m[0].startsWith("</") ? "</" : "<");
        add("type", m[1]);
        i += m[0].length;
        continue;
      }
    }

    cfg.id.lastIndex = i;
    const id = cfg.id.exec(text);
    if (id && id.index === i) {
      const word = id[0];
      i += word.length;
      const after = text.slice(i);
      const key = cfg.ci ? word.toLowerCase() : word;
      let kind = "plain";

      if (cfg.keywords?.has(key)) {
        kind = "keyword";
        if (["def", "function", "fn", "func"].includes(key)) pending = "function";
        else if (["class", "struct", "enum", "interface", "trait", "type"].includes(key)) pending = "type";
      } else if (pending === "function") {
        kind = "function";
        pending = null;
      } else if (pending === "type") {
        kind = "type";
        pending = null;
      } else if (cfg.css && after.startsWith("(")) {
        kind = "function";
      } else if (cfg.css && word.startsWith("--")) {
        kind = "property";
      } else if (cfg.html && /^\s*=/.test(after)) {
        kind = "property";
      } else if (cfg.json && /^\s*:/.test(after)) {
        kind = "property";
      } else if (/^[A-Z][A-Za-z0-9_$]*$/.test(word) && (language === "js" || language === "rs")) {
        kind = "type";
      }

      add(kind, word);
      continue;
    }

    add("plain", text[i]);
    i++;
  }

  return spans;
}

/**
 * Adds syntax spans to parsed diff rows. Removed and added lines are tokenized
 * against separate states so a `/*` opened on one side does not bleed into the
 * other; context lines advance both.
 *
 * @param {Array<any>} rows
 * @param {string} path
 */
export function highlightRows(rows, path) {
  const language = languageOf(path);
  const oldState = /** @type {any} */ ({});
  const newState = /** @type {any} */ ({});

  return rows.map((row) => {
    if (row.kind === "@") {
      // A hunk is a slice of the file: block-comment/template state from the
      // previous slice must not leak in, or every later hunk whose lines
      // happen to follow an unclosed `/**` renders as flat comment gray.
      oldState.block = false;
      oldState.quote = null;
      newState.block = false;
      newState.quote = null;
      return row;
    }
    if (row.kind === "\\") return row;
    if (row.kind === "-") {
      return { ...row, spans: tokenizeLine(row.text, language, oldState) };
    }
    const spans = tokenizeLine(row.text, language, newState);
    if (row.kind === " ") {
      oldState.block = newState.block;
      oldState.quote = newState.quote;
    }
    return { ...row, spans };
  });
}

// --- Side-by-side layouts and intra-line change highlighting -------------
//
// A unified diff only says that a line was replaced; it does not say which
// characters of the two lines differ. Both the inline and the split view want
// that information, so it is computed once per changed line pair while the
// rows are paired into columns.

const CHAR_DIFF_LIMIT = 200000;
const TOKEN_DIFF_LIMIT = 200000;

const WORD_CHAR = /[\p{L}\p{N}_$]/u;
const SPACE_CHAR = /\s/u;

/** UTF-16 offsets of every code point in `chars`, plus the end offset. */
function codePointOffsets(chars) {
  const offsets = new Array(chars.length + 1);
  let offset = 0;
  for (let i = 0; i < chars.length; i++) {
    offsets[i] = offset;
    offset += chars[i].length;
  }
  offsets[chars.length] = offset;
  return offsets;
}

/** Appends a changed code-point range, merging it with the previous one when adjacent. */
function pushRange(ranges, start, end) {
  if (end <= start) return;
  const last = ranges[ranges.length - 1];
  if (last && last[1] >= start) {
    last[1] = Math.max(last[1], end);
  } else {
    ranges.push([start, end]);
  }
}

/** Splits a code-point slice into identifier, whitespace and single-punctuation tokens. */
function tokenizeCodePoints(chars, start, end) {
  const tokens = [];
  let i = start;
  while (i < end) {
    const ch = chars[i];
    let j = i + 1;
    if (WORD_CHAR.test(ch)) {
      while (j < end && WORD_CHAR.test(chars[j])) j++;
    } else if (SPACE_CHAR.test(ch)) {
      while (j < end && SPACE_CHAR.test(chars[j])) j++;
    }
    tokens.push({ start: i, end: j, text: chars.slice(i, j).join("") });
    i = j;
  }
  return tokens;
}

/**
 * Finds the unmatched code points in two aligned character ranges.
 *
 * The common prefix and suffix are dropped first, which keeps the quadratic
 * part small on ordinary edits. The remainder is diffed character by character
 * when it is small enough; a very large rewrite is marked whole rather than
 * spending the frame on an LCS table.
 */
function charDiffRanges(A, B, aStart, aEnd, bStart, bEnd, outA, outB) {
  while (aStart < aEnd && bStart < bEnd && A[aStart] === B[bStart]) {
    aStart++;
    bStart++;
  }
  while (aEnd > aStart && bEnd > bStart && A[aEnd - 1] === B[bEnd - 1]) {
    aEnd--;
    bEnd--;
  }
  if (aStart === aEnd && bStart === bEnd) return;
  if (aStart === aEnd) {
    pushRange(outB, bStart, bEnd);
    return;
  }
  if (bStart === bEnd) {
    pushRange(outA, aStart, aEnd);
    return;
  }

  const m = aEnd - aStart;
  const n = bEnd - bStart;
  if (m * n > CHAR_DIFF_LIMIT) {
    pushRange(outA, aStart, aEnd);
    pushRange(outB, bStart, bEnd);
    return;
  }

  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i];
    const next = dp[i + 1];
    const ch = A[aStart + i];
    for (let j = n - 1; j >= 0; j--) {
      row[j] = ch === B[bStart + j] ? next[j + 1] + 1 : Math.max(next[j], row[j + 1]);
    }
  }

  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (A[aStart + i] === B[bStart + j]) {
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      pushRange(outA, aStart + i, aStart + i + 1);
      i++;
    } else {
      pushRange(outB, bStart + j, bStart + j + 1);
      j++;
    }
  }
  if (i < m) pushRange(outA, aStart + i, aEnd);
  if (j < n) pushRange(outB, bStart + j, bEnd);
}

/** Merges changed ranges with a short unchanged gap, so a rewrite does not read as confetti. */
function mergeCloseRanges(ranges, gap) {
  if (ranges.length < 2) return;
  const merged = [ranges[0]];
  for (let i = 1; i < ranges.length; i++) {
    const last = merged[merged.length - 1];
    if (ranges[i][0] - last[1] <= gap) {
      last[1] = Math.max(last[1], ranges[i][1]);
    } else {
      merged.push(ranges[i]);
    }
  }
  ranges.length = 0;
  ranges.push(...merged);
}

/** Number of code points covered by a range list. */
function coveredLength(ranges) {
  return ranges.reduce((total, [start, end]) => total + (end - start), 0);
}

/**
 * Diffs two ranges word by word, then refines each changed word run character
 * by character. Word matching keeps `updateScore` → `updateScores` down to the
 * single `s`, while a completely rewritten expression is highlighted as a
 * block instead of a handful of scattered letters.
 */
function tokenDiffRanges(A, B, aStart, aEnd, bStart, bEnd, outA, outB) {
  while (aStart < aEnd && bStart < bEnd && A[aStart] === B[bStart]) {
    aStart++;
    bStart++;
  }
  while (aEnd > aStart && bEnd > bStart && A[aEnd - 1] === B[bEnd - 1]) {
    aEnd--;
    bEnd--;
  }
  if (aStart === aEnd && bStart === bEnd) return;
  if (aStart === aEnd) {
    pushRange(outB, bStart, bEnd);
    return;
  }
  if (bStart === bEnd) {
    pushRange(outA, aStart, aEnd);
    return;
  }

  const middleAStart = aStart;
  const middleBStart = bStart;
  const middleAEnd = aEnd;
  const middleBEnd = bEnd;
  const ta = tokenizeCodePoints(A, aStart, aEnd);
  const tb = tokenizeCodePoints(B, bStart, bEnd);
  if (ta.length * tb.length > TOKEN_DIFF_LIMIT) {
    charDiffRanges(A, B, aStart, aEnd, bStart, bEnd, outA, outB);
    return;
  }

  const dp = Array.from({ length: ta.length + 1 }, () => new Uint16Array(tb.length + 1));
  for (let i = ta.length - 1; i >= 0; i--) {
    const row = dp[i];
    const next = dp[i + 1];
    const token = ta[i].text;
    for (let j = tb.length - 1; j >= 0; j--) {
      row[j] = token === tb[j].text ? next[j + 1] + 1 : Math.max(next[j], row[j + 1]);
    }
  }

  /** @type {Array<[number, number]>} */
  const matches = [];
  let i = 0;
  let j = 0;
  while (i < ta.length && j < tb.length) {
    if (ta[i].text === tb[j].text) {
      matches.push([i, j]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }

  let ai = 0;
  let bi = 0;
  for (const [ma, mb] of [...matches, [ta.length, tb.length]]) {
    const as = ai < ta.length ? ta[ai].start : aEnd;
    const ae = ma < ta.length ? ta[ma].start : aEnd;
    const bs = bi < tb.length ? tb[bi].start : bEnd;
    const be = mb < tb.length ? tb[mb].start : bEnd;
    charDiffRanges(A, B, as, ae, bs, be, outA, outB);
    ai = ma + 1;
    bi = mb + 1;
  }

  // A rewritten identifier or expression can produce a spray of one-letter
  // ranges. Bridging one- and two-character gaps turns those back into readable
  // blocks, and when most of the line changed the whole middle is clearer than
  // any refinement.
  mergeCloseRanges(outA, 2);
  mergeCloseRanges(outB, 2);
  const changedA = coveredLength(outA);
  const changedB = coveredLength(outB);
  const totalA = middleAEnd - middleAStart;
  const totalB = middleBEnd - middleBStart;
  if (
    outA.length + outB.length >= 4 &&
    ((totalA > 0 && changedA >= totalA * 0.6) || (totalB > 0 && changedB >= totalB * 0.6))
  ) {
    outA.length = 0;
    outB.length = 0;
    pushRange(outA, middleAStart, middleAEnd);
    pushRange(outB, middleBStart, middleBEnd);
  }
}

/**
 * Expands a range over the rest of a word token when it already covers most
 * of that word. Character refinement matches stray letters inside a wholly
 * rewritten word (`for` → `per` leaves the shared `r` unmarked on both
 * sides); the box then ends mid-word. A range covering only a minority of
 * the word stays refined (`updateScore` → `updateScores` marks just `s`).
 *
 * @param {string[]} chars
 * @param {Array<[number, number]>} ranges sorted, non-overlapping code-point ranges
 * @returns {Array<[number, number]>}
 */
function snapRangesToWords(chars, ranges) {
  const words = tokenizeCodePoints(chars, 0, chars.length).filter((token) =>
    WORD_CHAR.test(token.text.charAt(0))
  );
  if (!words.length) return ranges;

  /** @type {Array<[number, number]>} */
  const snapped = [];
  let firstWord = 0;
  let lastWord = 0;
  for (const [start, end] of ranges) {
    while (firstWord < words.length && words[firstWord].end <= start) firstWord++;
    while (lastWord < words.length && words[lastWord].end < end) lastWord++;
    let s = start;
    let e = end;
    const first = words[firstWord];
    if (first && first.start <= start && start < first.end) {
      if ((Math.min(end, first.end) - start) * 2 > first.end - first.start) s = first.start;
    }
    const last = words[lastWord];
    if (last && last.start < end && end <= last.end) {
      if ((end - Math.max(start, last.start)) * 2 > last.end - last.start) e = last.end;
    }
    const previous = snapped[snapped.length - 1];
    if (previous && s <= previous[1]) previous[1] = Math.max(previous[1], e);
    else snapped.push([s, e]);
  }
  return snapped;
}

/**
 * Drops whitespace at the edges of each range so the highlight box starts
 * and ends on a visible glyph instead of the separating space. A range that
 * is entirely whitespace (the change itself) is kept as is.
 *
 * @param {string[]} chars
 * @param {Array<[number, number]>} ranges
 * @returns {Array<[number, number]>}
 */
function trimRangeWhitespace(chars, ranges) {
  return ranges.map(([start, end]) => {
    let s = start;
    let e = end;
    while (s < e && SPACE_CHAR.test(chars[s])) s++;
    while (e > s && SPACE_CHAR.test(chars[e - 1])) e--;
    return e > s ? [s, e] : [start, end];
  });
}

/**
 * The character ranges that differ between two lines.
 *
 * Returns half-open UTF-16 ranges for each side, ready to be laid over the
 * syntax spans of the line. Identical lines give empty ranges.
 *
 * @param {string} oldText
 * @param {string} newText
 * @returns {{ old: Array<[number, number]>, new: Array<[number, number]> }}
 */
export function intraLineDiff(oldText, newText) {
  const A = Array.from(oldText ?? "");
  const B = Array.from(newText ?? "");
  /** @type {Array<[number, number]>} */
  const outA = [];
  /** @type {Array<[number, number]>} */
  const outB = [];
  tokenDiffRanges(A, B, 0, A.length, 0, B.length, outA, outB);

  const rangesA = trimRangeWhitespace(A, snapRangesToWords(A, outA));
  const rangesB = trimRangeWhitespace(B, snapRangesToWords(B, outB));
  const offsetsA = codePointOffsets(A);
  const offsetsB = codePointOffsets(B);
  return {
    old: rangesA.map(([start, end]) => [offsetsA[start], offsetsA[end]]),
    new: rangesB.map(([start, end]) => [offsetsB[start], offsetsB[end]]),
  };
}

/** One cell of a side-by-side row (or of the inline row, reused as-is). */
function diffCell(row, side) {
  return {
    kind: row.kind,
    num: side === "old" ? row.oldNum ?? null : row.newNum ?? null,
    text: row.text ?? "",
    spans: row.spans ?? [],
    changes: row.changes ?? [],
  };
}

/**
 * Builds the three presentations of one diff from the highlighted unified rows:
 * the inline rows (with intra-line ranges attached) and the two aligned columns
 * of the split layout. Both columns always have the same length, so the two
 * virtual lists stay in lockstep; an unmatched line leaves a filler cell on the
 * other side.
 *
 * @param {Array<any>} rows
 * @returns {{ inline: Array<any>, left: Array<any>, right: Array<any> }}
 */
export function buildDiffView(rows) {
  /** @type {Array<any>} */
  const inline = [];
  /** @type {Array<any>} */
  const left = [];
  /** @type {Array<any>} */
  const right = [];

  const addMarker = (row) => {
    inline.push(row);
    left.push({ kind: row.kind, text: row.text ?? "" });
    // File-level markers and hunk headers are drawn once, across both columns;
    // the new column keeps the row (so the lists stay aligned) but no text.
    right.push({ kind: row.kind, text: "" });
  };

  let i = 0;
  while (i < rows.length) {
    const row = rows[i];

    if (row.kind === "-") {
      /** @type {Array<any>} */
      const dels = [];
      while (i < rows.length && rows[i].kind === "-") dels.push(rows[i++]);
      /** @type {Array<any>} */
      const adds = [];
      while (i < rows.length && rows[i].kind === "+") adds.push(rows[i++]);

      const pairs = Math.max(dels.length, adds.length);
      for (let k = 0; k < pairs; k++) {
        const del = dels[k] ?? null;
        const add = adds[k] ?? null;
        if (del && add) {
          const changes = intraLineDiff(del.text, add.text);
          del.changes = changes.old;
          add.changes = changes.new;
        }
        left.push({
          kind: "pair",
          left: del ? diffCell(del, "old") : null,
          right: add ? diffCell(add, "new") : null,
        });
        // The two columns are built in lockstep; the row above already carries
        // both cells, so `right` mirrors it rather than holding its own copy.
        right.push(left[left.length - 1]);
      }

      for (const del of dels) inline.push(del);
      for (const add of adds) inline.push(add);
      continue;
    }

    if (row.kind === "+") {
      while (i < rows.length && rows[i].kind === "+") {
        const add = rows[i++];
        inline.push(add);
        const splitRow = { kind: "pair", left: null, right: diffCell(add, "new") };
        left.push(splitRow);
        right.push(splitRow);
      }
      continue;
    }

    if (row.kind === " ") {
      i++;
      inline.push(row);
      const splitRow = { kind: "pair", left: diffCell(row, "old"), right: diffCell(row, "new") };
      left.push(splitRow);
      right.push(splitRow);
      continue;
    }

    i++;
    addMarker(row);
  }

  return { inline, left, right };
}

// --- Soft wrapping ---------------------------------------------------------
//
// The diff lists are uniform 22px rows, so a wrapped long line becomes several
// consecutive display rows instead of one taller row. Splitting happens here,
// on the highlighted rows, so syntax colors and intra-line change ranges carry
// over to every continuation chunk. Columns are counted in code points to keep
// surrogate pairs intact.

/**
 * Clips intra-line change ranges to one chunk and rebases them to its start.
 * A range continuing past a chunk edge drops the whitespace at that edge:
 * the wrap space sits at the end of the earlier chunk, and highlighting it
 * makes the box overshoot the last glyph by one cell at the slice.
 *
 * @param {Array<[number, number]>} changes
 * @param {number} start UTF-16 offset of the chunk in the full text
 * @param {number} end UTF-16 offset just past the chunk
 * @param {string} text the chunk text, for the edge whitespace checks
 * @returns {Array<[number, number]>}
 */
function sliceRanges(changes, start, end, text) {
  /** @type {Array<[number, number]>} */
  const out = [];
  for (const [from, to] of changes ?? []) {
    const a = Math.max(from, start);
    const b = Math.min(to, end);
    if (b <= a) continue;
    let s = a - start;
    let e = b - start;
    if (from < start) {
      while (s < e && SPACE_CHAR.test(text[s])) s++;
    }
    if (to > end) {
      while (e > s && SPACE_CHAR.test(text[e - 1])) e--;
    }
    if (e > s) out.push([s, e]);
  }
  return out;
}

/**
 * Whether `text` is ASCII, where a UTF-16 index and a code-point index are the
 * same. Diff text is almost always ASCII, and taking this fast path keeps the
 * renderer from building two throwaway arrays for every visible cell.
 *
 * @param {string} text
 * @returns {boolean}
 */
function isAsciiText(text) {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 127) return false;
  }
  return true;
}

/**
 * Whitespace a wrapped line may break on. ASCII is the common case and avoids a
 * Unicode regular expression in the wrap loop; anything above ASCII still gets
 * the full `\s` check.
 *
 * @param {string} ch one code point
 * @returns {boolean}
 */
function isWrapSpace(ch) {
  const code = ch.charCodeAt(0);
  // ASCII space, tab, LF, VT, FF, and CR are the whitespace `\s` matches in the
  // common case. Everything above ASCII still gets the Unicode check.
  return (
    code === 32 ||
    code === 9 ||
    code === 10 ||
    code === 11 ||
    code === 12 ||
    code === 13 ||
    (code > 127 && SPACE_CHAR.test(ch))
  );
}

/**
 * The code-point index where a chunk starting at `start` should end. It takes
 * `limit` characters, then backs up to the last space in the second half so a
 * word stays whole when the line has one; unbreakable runs still hard-wrap.
 *
 * `chars` is a string on the ASCII fast path and an array of code points when
 * the cell contains non-ASCII text.
 *
 * @param {string | string[]} chars
 * @param {number} start
 * @param {number} limit
 * @returns {number}
 */
function wrapBreak(chars, start, limit) {
  const end = Math.min(chars.length, start + limit);
  if (end >= chars.length) return end;

  const floor = start + Math.max(1, Math.floor(limit / 2));
  for (let i = end; i > floor; i--) {
    if (isWrapSpace(chars[i - 1])) return i;
  }
  return end;
}

/**
 * Splits one diff cell into chunks of at most `columns` code points, keeping
 * its syntax spans and rebased change ranges on each chunk.
 *
 * @param {{ text?: string, spans?: Array<{ text: string, kind: string }>, changes?: Array<[number, number]> }} cell
 * @param {number} columns
 * @returns {Array<{ text: string, spans: Array<{ text: string, kind: string }>, changes: Array<[number, number]> }>}
 */
function wrapCellChunks(cell, columns) {
  const text = cell.text ?? "";
  const spans = cell.spans ?? [];
  const changes = cell.changes ?? [];
  const limit = Math.max(1, Math.floor(columns));

  if (!text) return [{ text: "", spans: [], changes: [] }];

  // ASCII cells are their own code-point arrays. Non-ASCII cells (arrows,
  // box drawings, emoji) keep the UTF-16 offsets so surrogate pairs survive.
  const ascii = isAsciiText(text);
  const chars = ascii ? text : Array.from(text);
  const offsets = ascii ? null : codePointOffsets(chars);
  const charLength = chars.length;
  /** @type {Array<{ text: string, spans: Array<{ text: string, kind: string }>, changes: Array<[number, number]> }>} */
  const chunks = [];

  // Walk the spans with the chunks instead of rescanning from the start, so a
  // very long minified line stays linear.
  let spanIndex = 0;
  let spanStart = 0;

  for (let charIndex = 0; charIndex < charLength; ) {
    const endIndex = Math.max(charIndex + 1, wrapBreak(chars, charIndex, limit));
    const start = ascii ? charIndex : offsets[charIndex];
    const end = ascii ? endIndex : offsets[endIndex];

    while (spanIndex < spans.length && spanStart + spans[spanIndex].text.length <= start) {
      spanStart += spans[spanIndex].text.length;
      spanIndex++;
    }

    /** @type {Array<{ text: string, kind: string }>} */
    const parts = [];
    let index = spanIndex;
    let position = spanStart;
    while (index < spans.length && position < end) {
      const span = spans[index];
      const a = Math.max(start, position);
      const b = Math.min(end, position + span.text.length);
      if (b > a) parts.push({ kind: span.kind, text: span.text.slice(a - position, b - position) });
      position += span.text.length;
      index++;
    }

    const chunkText = ascii ? text.slice(charIndex, endIndex) : chars.slice(charIndex, endIndex).join("");
    if (!parts.length && chunkText) parts.push({ kind: "plain", text: chunkText });

    chunks.push({ text: chunkText, spans: parts, changes: sliceRanges(changes, start, end, chunkText) });
    charIndex = endIndex;
  }

  return chunks;
}

/**
 * Expands inline diff rows into display rows of `columns` code points each.
 * Line numbers stay on the first chunk; continuation chunks keep the row's
 * kind so added/removed backgrounds carry down the wrap.
 *
 * @param {Array<any>} rows
 * @param {number} columns
 * @returns {Array<any>}
 */
export function wrapInlineRows(rows, columns) {
  /** @type {Array<any>} */
  const out = [];

  for (const row of rows) {
    const chunks = wrapCellChunks(row, columns);

    if (row.kind === "@" || row.kind === "\\") {
      for (const chunk of chunks) out.push({ ...row, text: chunk.text });
      continue;
    }

    chunks.forEach((chunk, index) => {
      out.push({
        ...row,
        text: chunk.text,
        spans: chunk.spans,
        changes: chunk.changes,
        oldNum: index === 0 ? row.oldNum ?? null : null,
        newNum: index === 0 ? row.newNum ?? null : null,
      });
    });
  }

  return out;
}

/**
 * Expands both split columns in lockstep. A pair yields as many display rows
 * as its longest side needs, and the shorter side becomes filler cells; that
 * keeps both panes at the same row count and the shared scroll in sync.
 *
 * @param {Array<any>} left
 * @param {Array<any>} right
 * @param {number} columns
 * @returns {{ left: Array<any>, right: Array<any> }}
 */
export function wrapSplitRows(left, right, columns) {
  /** @type {Array<any>} */
  const outLeft = [];
  /** @type {Array<any>} */
  const outRight = [];
  const count = Math.max(left.length, right.length);

  for (let i = 0; i < count; i++) {
    const l = left[i] ?? null;
    const r = right[i] ?? l;

    if (l?.kind === "pair" || r?.kind === "pair") {
      const leftCell = l?.kind === "pair" ? l.left : null;
      const rightCell = r?.kind === "pair" ? r.right : null;
      const leftChunks = leftCell ? wrapCellChunks(leftCell, columns) : [];
      const rightChunks = rightCell ? wrapCellChunks(rightCell, columns) : [];
      const lines = Math.max(leftChunks.length, rightChunks.length, 1);

      for (let j = 0; j < lines; j++) {
        const row = {
          kind: "pair",
          left: leftChunks[j]
            ? { ...leftCell, ...leftChunks[j], num: j === 0 ? leftCell.num ?? null : null }
            : null,
          right: rightChunks[j]
            ? { ...rightCell, ...rightChunks[j], num: j === 0 ? rightCell.num ?? null : null }
            : null,
        };
        outLeft.push(row);
        outRight.push(row);
      }
      continue;
    }

    const leftChunks = wrapCellChunks(l ?? { text: "" }, columns);
    const rightChunks = wrapCellChunks(r ?? { text: "" }, columns);
    const lines = Math.max(leftChunks.length, rightChunks.length, 1);

    for (let j = 0; j < lines; j++) {
      outLeft.push({ kind: l?.kind ?? "@", text: leftChunks[j]?.text ?? "" });
      outRight.push({ kind: r?.kind ?? l?.kind ?? "@", text: rightChunks[j]?.text ?? "" });
    }
  }

  return { left: outLeft, right: outRight };
}

/**
 * Splits one syntax highlighter span list into drawable segments, marking the
 * segments that fall inside an intra-line change range. Adjacent segments with
 * the same token kind and change flag are merged so a row is a handful of spans
 * rather than one per character.
 *
 * @param {Array<{ text: string, kind: string }>} spans
 * @param {Array<[number, number]>} changes
 * @returns {Array<{ text: string, kind: string, changed: boolean }>}
 */
export function lineSegments(spans, changes) {
  const source = spans?.length ? spans : [{ text: " ", kind: "plain" }];
  const ranges = changes ?? [];
  /** @type {Array<{ text: string, kind: string, changed: boolean }>} */
  const out = [];
  let position = 0;
  let rangeIndex = 0;

  for (const span of source) {
    const spanStart = position;
    const spanEnd = position + span.text.length;
    let i = spanStart;

    while (i < spanEnd) {
      while (rangeIndex < ranges.length && ranges[rangeIndex][1] <= i) rangeIndex++;
      const changed = rangeIndex < ranges.length && ranges[rangeIndex][0] <= i;
      let next = spanEnd;
      if (changed) {
        next = Math.min(spanEnd, ranges[rangeIndex][1]);
      } else if (rangeIndex < ranges.length && ranges[rangeIndex][0] < spanEnd) {
        next = ranges[rangeIndex][0];
      }
      if (next <= i) next = spanEnd;

      const text = span.text.slice(i - spanStart, next - spanStart);
      if (text) {
        const last = out[out.length - 1];
        if (last && last.kind === span.kind && last.changed === changed) {
          last.text += text;
        } else {
          out.push({ text, kind: span.kind, changed });
        }
      }
      i = next;
    }

    position = spanEnd;
  }

  return out;
}

/**
 * The `provider/model` part of a model id, without its `#variant` suffix.
 *
 * @param {string} id
 * @returns {string}
 */
export function modelBaseId(id) {
  return String(id || "").split("#")[0];
}

/**
 * Forces low reasoning on a model id. The AI commit worker runs as a background
 * chore, so every model it starts gets `#low`; the launch path falls back to the
 * model's default variant when the catalog rejects that variant.
 *
 * @param {string} id
 * @returns {string}
 */
export function withLowReasoning(id) {
  const base = modelBaseId(id);
  return base ? `${base}#low` : base;
}

/**
 * True for a model the OpenCode catalog offers without charge.
 *
 * @param {string} id
 * @returns {boolean}
 */
export function isFreeModel(id) {
  const base = modelBaseId(id);
  return /(?:^|[/-])free(?:$|[/-])/.test(base) || base === "opencode/big-pickle";
}

/**
 * A readable label for a `provider/model#variant` id.
 *
 * @param {string} id
 * @returns {string}
 */
export function cleanModelLabel(id) {
  const base = String(id || "").split("#")[0];
  const name = base.split("/").pop() || base;
  const special = {
    claude: "Claude",
    crouton: "Crouton",
    deepseek: "DeepSeek",
    flint: "Flint",
    gemini: "Gemini",
    glm: "GLM",
    gpt: "GPT",
    iceman: "Iceman",
    kimi: "Kimi",
    llama: "Llama",
    mimo: "MiMo",
    nemotron: "Nemotron",
    pulse: "Pulse",
    qwen: "Qwen",
    sonnet: "Sonnet",
  };
  return name
    .split(/[-_]/)
    .filter(Boolean)
    .map((word) => special[word.toLowerCase()] || (word.length <= 3 ? word.toUpperCase() : word[0].toUpperCase() + word.slice(1)))
    .join(" ");
}

/**
 * Resolves which AI commit model to use:
 * 1. An explicit override/requested model wins if it is available in models.
 * 2. A saved preference wins if it is available in models.
 * 3. Fallback preferences in priority order.
 * 4. First available free model.
 *
 * Every result is normalized to the low reasoning variant, whatever variant
 * the caller or the catalog used, so the background worker never burns a
 * higher reasoning budget by accident.
 *
 * Models in `exclude` (base ids, variant suffixes are stripped) are skipped
 * by tiers 2-4: these are models that already failed this session with a
 * usage limit, so silently retrying the saved choice would loop straight
 * back into the same limit. An explicit override is never excluded — the
 * person may deliberately re-pick such a model, e.g. after the limit reset.
 *
 * @param {Array<any>} models
 * @param {{ override?: string | null, saved?: string | null, preferences?: string[], exclude?: string[] }} [options]
 * @returns {string | null}
 */
export function resolveCleanAgentModelLogic(
  models,
  { override = null, saved = null, preferences = [], exclude = [] } = {}
) {
  const list = Array.isArray(models) ? models : [];
  const excluded = new Set((Array.isArray(exclude) ? exclude : []).map((id) => modelBaseId(id)).filter(Boolean));
  const has = (id) => Boolean(id) && list.some((m) => (m.id || m) === modelBaseId(id));
  const usable = (id) => has(id) && !excluded.has(modelBaseId(id));
  if (override && has(override)) return withLowReasoning(override);
  if (saved && usable(saved)) return withLowReasoning(saved);
  for (const candidate of preferences) {
    if (usable(candidate)) return withLowReasoning(candidate);
  }
  const free = list.find((m) => m?.free && !excluded.has(modelBaseId(m.id)));
  return free ? withLowReasoning(free.id) : null;
}

/**
 * True when a worker failure is a usage/rate limit rather than a model or
 * terminal problem. OpenCode reports free-plan exhaustion and rate limits
 * with dedicated error types; the message check covers the same failures
 * surfaced only as text (e.g. `429`). Accepts an error object or a message.
 *
 * @param {{ errorMessage?: string, errorType?: string } | string | null} [error]
 * @returns {boolean}
 */
export function isCleanAgentLimitError(error = null) {
  if (!error) return false;
  const message = typeof error === "string" ? error : String(error.errorMessage || "");
  const type = typeof error === "string" ? "" : String(error.errorType || "");
  return (
    type === "provider.free-limit" ||
    type === "provider.rate-limit" ||
    /limit|quota|rate\s*limit|429/i.test(message)
  );
}

/**
 * The fallback id for a worker whose low reasoning variant does not exist, or
 * null when the failure is unrelated. OpenCode rejects an unknown variant with
 * `provider.no-route` and "Variant unavailable for provider/model: variant",
 * while an unknown model uses the same type with "Model unavailable: …", so
 * the message decides whether dropping the variant can help.
 *
 * @param {string | null} model the id the worker tried to launch
 * @param {{ errorMessage?: string; errorType?: string } | null} [error]
 * @returns {string | null} the model without a variant, or null to keep the failure
 */
export function cleanAgentVariantFallback(model, error = null) {
  const base = modelBaseId(model);
  if (!base || base === String(model || "")) return null;
  const message = String(error?.errorMessage || "");
  const rejected = /variant/i.test(message) && /(?:unavailable|unsupported|invalid|unknown|not\s+found)/i.test(message);
  return rejected ? base : null;
}

/**
 * Filters and orders models for the AI worker picker dialog.
 * Pins the currently active model to the top so it is immediately visible
 * and clearly indicated, even if showAll is false or searching.
 *
 * @param {Array<any>} models
 * @param {{ provider?: string | null, query?: string, showAll?: boolean, activeModel?: string | null }} [options]
 * @returns {Array<any>}
 */
export function filterVisibleCleanModels(models, { provider = null, query = "", showAll = false, activeModel = null } = {}) {
  const all = Array.isArray(models) ? models : [];
  const pool = provider ? all.filter((m) => m.provider === provider) : all;
  const activeBase = String(activeModel || "").split("#")[0];
  const trimmed = String(query || "").trim().toLowerCase();
  let list;
  if (trimmed) {
    list = pool.filter(
      (m) => (m.id && m.id.toLowerCase().includes(trimmed)) || (m.label && m.label.toLowerCase().includes(trimmed))
    );
  } else if (showAll) {
    list = [...pool];
  } else {
    list = pool.filter((m) => m.free);
    if (activeBase && pool.some((m) => m.id === activeBase) && !list.some((m) => m.id === activeBase)) {
      const activeEntry = pool.find((m) => m.id === activeBase);
      if (activeEntry) list.unshift(activeEntry);
    }
  }

  if (activeBase && list.some((m) => m.id === activeBase)) {
    list.sort((a, b) => {
      const aActive = a.id === activeBase ? 1 : 0;
      const bActive = b.id === activeBase ? 1 : 0;
      return bActive - aActive;
    });
  }

  return list;
}

/**
 * Parses `git log --format=%H%x1f%s --numstat --no-renames` into per-commit
 * line counts. Binary files (`-\t-`) count as a changed file with zero lines.
 *
 * @param {string} stdout
 * @returns {Array<{ hash: string, subject: string, files: number, added: number, deleted: number, changed: number }>}
 */
export function parseCommitStats(stdout) {
  const commits = [];
  let current = null;
  for (const raw of String(stdout || "").split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (!line) continue;
    const sep = line.indexOf("\x1f");
    if (sep !== -1) {
      current = {
        hash: line.slice(0, sep),
        subject: line.slice(sep + 1),
        files: 0,
        added: 0,
        deleted: 0,
        changed: 0,
      };
      commits.push(current);
      continue;
    }
    if (!current) continue;
    const [addedRaw, deletedRaw] = line.split("\t");
    const added = addedRaw === "-" ? 0 : Number(addedRaw);
    const deleted = deletedRaw === "-" ? 0 : Number(deletedRaw);
    if (!Number.isFinite(added) || !Number.isFinite(deleted)) continue;
    current.files += 1;
    current.added += added;
    current.deleted += deleted;
    current.changed += added + deleted;
  }
  return commits;
}

/**
 * Returns the largest commit when its changed-line count crosses `threshold`.
 * A worker that bundles several features into one file produces one such
 * commit; the finish toast then asks the person to review it instead of
 * claiming the history is atomic.
 *
 * @param {string} stdout
 * @param {number} [threshold=1000]
 * @returns {{ hash: string, subject: string, files: number, added: number, deleted: number, changed: number } | null}
 */
export function findLargeCommit(stdout, threshold = 1000) {
  let largest = null;
  for (const commit of parseCommitStats(stdout)) {
    if (!largest || commit.changed > largest.changed) largest = commit;
  }
  return largest && largest.changed >= threshold ? largest : null;
}

/**
 * Parses OpenCode session message history to determine the worker outcome,
 * whether it encountered an error, or if it finished cleanly with an explanation
 * (e.g. why no commits were made or files were preserved).
 *
 * @param {Record<string, any> | Array<any> | null | undefined} sessionData
 * @returns {{
 *   error: { errorMessage: string; errorType?: string } | null;
 *   outcome: string | null;
 *   lastText: string;
 *   intentionallySkipped: boolean;
 *   justification: string;
 * }}
 */
export function parseTreeAgentSession(sessionData) {
  const list = Array.isArray(sessionData?.data)
    ? sessionData.data
    : Array.isArray(sessionData)
    ? sessionData
    : [];

  const errEntry = list.find(
    (m) =>
      m?.error?.message ||
      m?.error?.type ||
      m?.retry?.error?.message ||
      m?.retry?.error?.type
  );
  const rawErr = errEntry?.error || errEntry?.retry?.error;
  const error = rawErr
    ? {
        errorMessage: rawErr.message || rawErr.type,
        errorType: rawErr.type,
      }
    : null;

  const idleEntry = list.find((m) => m?.type === "idle");
  const outcome = idleEntry?.outcome ?? (error ? "failed" : null);

  let lastText = "";
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (m?.type === "assistant" && Array.isArray(m?.content)) {
      const texts = m.content
        .filter((c) => c?.type === "text" && typeof c?.text === "string")
        .map((c) => c.text.trim())
        .filter(Boolean);
      if (texts.length) {
        lastText = texts.join("\n\n");
        break;
      }
    }
  }

  const lower = lastText.toLowerCase();
  const intentionallySkipped =
    lower.includes("nothing to commit") ||
    lower.includes("no commit") ||
    lower.includes("preserve") ||
    lower.includes("intentionally") ||
    lower.includes("user-owned") ||
    lower.includes("untracked");

  let justification = "";
  if (lastText) {
    const firstPara = lastText.split("\n\n")[0].replace(/\r?\n+/g, " ").trim();
    justification = firstPara.length > 250 ? firstPara.slice(0, 247) + "…" : firstPara;
  }

  return {
    error,
    outcome,
    lastText,
    intentionallySkipped,
    justification,
  };
}

/**
 * Extracts one commit message from an AI reply. The message-only worker writes
 * its hand-off file itself, so this is a fallback for replies: prefer an
 * explicit `<<<COMMIT_MESSAGE ... COMMIT_MESSAGE>>>` block, then a single fenced
 * block, and finally the trimmed text. Surrounding quotes are stripped so a
 * model that wraps the subject still yields a usable message.
 *
 * @param {string | null | undefined} text
 * @returns {string}
 */
export function extractCommitMessage(text) {
  let value = String(text ?? "").trim();
  if (!value) return "";
  const sentinel = value.match(/<<<COMMIT_MESSAGE\s*([\s\S]*?)\s*COMMIT_MESSAGE>>>/);
  if (sentinel?.[1]?.trim()) value = sentinel[1].trim();
  else {
    const fence = value.match(/```(?:[a-zA-Z-]+)?\s*\n([\s\S]*?)```/);
    if (fence?.[1]?.trim()) value = fence[1].trim();
  }
  return value.replace(/^(["'`])([\s\S]*)\1$/, "$2").trim();
}

/** Official OpenCode CLI install command from https://opencode.ai/docs/ */
export const OPENCODE_INSTALL_CMD = "curl -fsSL https://opencode.ai/install | bash";

/** Official OpenCode documentation URL */
export const OPENCODE_DOCS_URL = "https://opencode.ai/docs/";

/**
 * Computes context menu placement coordinates relative to the view root,
 * preferring opening downwards to the right of the click, flipping upwards
 * or to the left if it would overflow the container bounds, and clamping
 * gracefully so the menu is always fully visible and adjacent to the click.
 *
 * @param {object} options
 * @param {{ x: number, y: number } | null} [options.origin]
 * @param {{ x?: number, y?: number, width?: number, height?: number } | null} [options.bounds]
 * @param {number} [options.width]
 * @param {number} [options.height]
 * @param {number} [options.zoom]
 * @param {{ position?: { x: number, y: number }, bounds?: { x: number, y: number }, local_position?: { x: number, y: number } } | null} [options.event]
 * @param {number} options.menuWidth
 * @param {number} options.menuHeight
 * @param {number} [options.overrideX]
 * @param {number} [options.overrideY]
 * @param {number} [options.defaultX]
 * @param {number} [options.defaultY]
 * @returns {{ x: number, y: number }}
 */
export function contextMenuPosition({
  origin,
  bounds,
  width = 0,
  height = 0,
  zoom = 1,
  event,
  menuWidth,
  menuHeight,
  overrideX,
  overrideY,
  defaultX = 120,
  defaultY = 120,
}) {
  const z = typeof zoom === "number" && zoom > 0 ? zoom : 1;
  let paneX = origin?.x ?? (bounds && bounds.x > 0 ? bounds.x : 0);
  let paneY = origin?.y ?? (bounds && bounds.y > 0 ? bounds.y : 0);

  const maxW = width || (bounds?.width ? bounds.width / z : 0) || 600;
  const maxH = height || (bounds?.height ? bounds.height / z : 0) || 600;

  // Fallback: If pane coordinates were not established yet, infer pane X from the clicked element's bounds.
  if (paneX === 0 && typeof event?.bounds?.x === "number") {
    paneX = event.bounds.x;
  }

  let x = overrideX != null ? overrideX : typeof event?.position?.x === "number" ? (event.position.x - paneX) / z : defaultX;
  let y = overrideY != null ? overrideY : typeof event?.position?.y === "number" ? (event.position.y - paneY) / z : defaultY;

  // Guard against window-space leakage: If y was calculated from window coordinates without a valid pane offset,
  // y will be > maxH or < 0. Do NOT let it clamp to the bottom of the container.
  if (y > maxH || y < 0) {
    if (typeof event?.local_position?.y === "number") {
      const localY = event.local_position.y / z;
      if (localY >= 0 && localY <= maxH) {
        y = localY;
      } else {
        y = defaultY;
      }
    } else {
      y = defaultY;
    }
  }
  if (x > maxW || x < 0) {
    if (typeof event?.local_position?.x === "number") {
      const localX = event.local_position.x / z;
      if (localX >= 0 && localX <= maxW) {
        x = localX;
      } else {
        x = defaultX;
      }
    } else {
      x = defaultX;
    }
  }

  // Horizontal placement:
  // If opening to the right overflows, try opening to the left of the click.
  // Otherwise, clamp within container with margin.
  if (x + menuWidth > maxW - 10) {
    if (x - menuWidth >= 10) {
      x = x - menuWidth;
    } else {
      x = Math.max(10, maxW - menuWidth - 10);
    }
  }

  // Vertical placement:
  // If opening downwards overflows the container, flip upwards above the click.
  // Otherwise, clamp within container with margin.
  if (y + menuHeight > maxH - 10) {
    if (y - menuHeight >= 10) {
      y = y - menuHeight;
    } else {
      y = Math.max(10, maxH - menuHeight - 10);
    }
  }

  return { x: Math.round(x), y: Math.round(y) };
}

/**
 * Whether the agent's background terminal is currently being peeked.
 * A peeked background terminal has no model pane (focused.pane is null)
 * and its address matches the agent address (or ends with "/<address>" for remote machines).
 *
 * @param {{ terminal?: string | null; pane?: string | null } | null | undefined} focused
 * @param {string | null | undefined} agentAddress
 * @returns {boolean}
 */
export function isPeekingTerminal(focused, agentAddress) {
  if (!focused || !agentAddress) return false;
  const term = focused.terminal;
  if (!term) return false;
  // A peek overlay has no model pane
  if (focused.pane !== null && focused.pane !== undefined) return false;
  return term === agentAddress || term.endsWith("/" + agentAddress);
}

/**
 * Evaluates peek state transition for an AI worker.
 * Returns:
 * - "opened" if peek just opened
 * - "closed" if peek was open and is now closed
 * - null if state did not transition
 *
 * @param {boolean} isPeeking
 * @param {boolean} wasPeeking
 * @returns {"opened" | "closed" | null}
 */
export function resolvePeekTransition(isPeeking, wasPeeking) {
  if (isPeeking && !wasPeeking) return "opened";
  if (!isPeeking && wasPeeking) return "closed";
  return null;
}

/**
 * Reads one `git status --porcelain=v1` XY code into the index side (X) and
 * the working-tree side (Y). `inHead` is false when HEAD has no copy of the
 * path (untracked, staged as new, intent-to-add, or a conflict whose "ours"
 * side is absent), so discarding it deletes the file instead of restoring it.
 *
 * AA is special: both sides added the same path, so HEAD holds our added
 * version even though the porcelain X side says "A". AU cannot be inferred
 * from the code (a directory/file conflict renames our file), so callers that
 * discard a conflicted path always confirm the real HEAD copy themselves.
 *
 * @param {string} xy
 */
export function workingTreeState(xy) {
  const code = String(xy ?? "");
  const x = code[0] || " ";
  const y = code[1] || " ";
  const fresh = code === "??";
  const ignored = code === "!!";
  // ` A` is a normal intent-to-add; `DA` is an intent-to-add over a path whose
  // index entry is a deletion (git rm, then recreate and git add -N). Both
  // carry an empty index blob and must never be treated as restorable content.
  const intentToAdd = code === " A" || code === "DA";
  const conflict = code.includes("U") || code === "AA" || code === "DD";
  const letter = (c) => (c === "D" ? "D" : c === "A" ? "A" : "M");
  const oursAdded = code === "AA";
  return {
    fresh,
    ignored,
    intentToAdd,
    conflict,
    staged: !fresh && !ignored && !conflict && x !== " ",
    unstaged: fresh || conflict || (!ignored && y !== " "),
    inHead:
      oursAdded ||
      !(fresh || ignored || intentToAdd || x === "A" || code === "DD" || code === "DU" || code === "UA"),
    indexStatus: ignored ? " " : conflict ? "U" : letter(x),
    worktreeStatus: ignored ? " " : conflict ? "U" : fresh ? "A" : letter(y),
  };
}

/**
 * Parses `git status --porcelain=v1 -z` output into entries that keep the raw
 * XY code, path and split side state. `--untracked-files=all` lists each
 * untracked file instead of one collapsed directory.
 *
 * @param {string} stdout
 * @returns {Array<{ xy: string, path: string, raw: string, state: ReturnType<typeof workingTreeState> }>}
 */
export function parseStatusEntries(stdout) {
  const entries = [];
  for (const raw of String(stdout ?? "").split("\0")) {
    if (!raw) continue;
    const xy = raw.slice(0, 2);
    const path = raw.length > 3 ? raw.slice(3) : "";
    if (!path) continue;
    entries.push({ xy, path, raw, state: workingTreeState(xy) });
  }
  return entries;
}

/**
 * Reads gitlink (submodule) paths from `git ls-files --stage -z` output.
 * A mode of 160000 marks a gitlink: staging or restoring it moves a commit
 * pointer, not project files, so batch staging/discarding leaves it alone.
 *
 * @param {string} stdout
 * @returns {Set<string>}
 */
export function parseGitlinks(stdout) {
  const links = new Set();
  for (const entry of String(stdout ?? "").split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab < 0) continue;
    const meta = entry.slice(0, tab).trim().split(/\s+/);
    const path = entry.slice(tab + 1);
    if (meta[0] === "160000" && path) links.add(path);
  }
  return links;
}

/**
 * Whether a repository-relative path is a gitlink or lives inside one.
 *
 * @param {string} path
 * @param {Iterable<string>} gitlinks
 * @returns {boolean}
 */
export function isGitlinkPath(path, gitlinks) {
  const norm = normalizeCheckoutPath(path);
  if (!norm) return false;
  for (const link of gitlinks ?? []) {
    const target = normalizeCheckoutPath(link);
    if (target && (norm === target || norm.startsWith(target + "/"))) return true;
  }
  return false;
}

/**
 * Parses `git diff --numstat -z --no-renames` output into per-path counts.
 *
 * @param {string} stdout
 * @returns {Map<string, { add: number, del: number, binary: boolean }>}
 */
export function parseNumstat(stdout) {
  const stats = new Map();
  for (const entry of String(stdout || "").split("\0")) {
    const parts = entry.split("\t");
    if (parts.length < 3) continue;
    const [add, del, ...rest] = parts;
    stats.set(rest.join("\t"), { add: Number(add) || 0, del: Number(del) || 0, binary: add === "-" });
  }
  return stats;
}

// Paths are passed as literal pathspecs, so a file named `*.js` or `:(top)x`
// touches only itself.
const LITERAL = "--literal-pathspecs";

/** `git add` for one path (also stages a deletion or marks a conflict resolved). */
export function stageArgs(path) {
  return [LITERAL, "add", "--", path];
}

/**
 * Unstages one path; before the first commit there is no HEAD to restore from.
 * `-f` is required for an AM file (staged content differs from the worktree)
 * and only touches the index, so the bytes currently on disk stay untouched.
 */
export function unstageArgs(path, hasHead) {
  return hasHead
    ? [LITERAL, "restore", "--staged", "--", path]
    : [LITERAL, "rm", "--cached", "--quiet", "-f", "--", path];
}

/**
 * Discards every change to one path. Untracked files are cleaned, paths HEAD
 * does not have are removed from the index, and everything else is restored
 * in both the index and the working tree from HEAD.
 *
 * `inHead` must come from an explicit HEAD lookup when the porcelain code is
 * ambiguous (AA/AU/UU/DD/DU/UA): the porcelain letters describe both parents,
 * not the HEAD commit the restore reads.
 *
 * @param {string} path
 * @param {ReturnType<typeof workingTreeState>} state
 * @param {{ inHead?: boolean }} [options]
 * @returns {{ args: string[], deletes: boolean }}
 */
export function discardFileArgs(path, state, { inHead = state.inHead } = {}) {
  if (state.fresh) return { args: [LITERAL, "clean", "-f", "--", path], deletes: true };
  if (!inHead) return { args: [LITERAL, "rm", "-f", "--quiet", "--", path], deletes: true };
  return {
    args: [LITERAL, "restore", "--source=HEAD", "--staged", "--worktree", "--", path],
    deletes: false,
  };
}

/**
 * Plans Stage All from a fresh full status. Worktree deletions use
 * `git rm --cached` instead of `git add -- <path>`: when a tracked file was
 * deleted from disk and a directory with an embedded repository now occupies
 * the same name, `git add -- ancestor` walks that directory and records a
 * gitlink. `git rm --cached` only removes the tracked file from the index.
 *
 * Already-staged deletions (`D `) need no command; untracked embedded
 * repository roots, linked worktrees and gitlinks are skipped.
 *
 * @param {Array<{ xy?: string, path?: string, state?: ReturnType<typeof workingTreeState> }>} entries
 * @param {{ linkedWorktreePrefixes?: string[], gitlinks?: Iterable<string>, chunkSize?: number }} [options]
 * @returns {{ steps: string[][], add: string[], remove: string[], paths: string[] }}
 */
export function stageAllPlan(entries, {
  linkedWorktreePrefixes: prefixes = [],
  gitlinks = [],
  chunkSize = 100,
} = {}) {
  const actions = new Map();
  for (const entry of entries ?? []) {
    const path = typeof entry?.path === "string" ? entry.path : "";
    if (!path) continue;
    const xy = typeof entry?.xy === "string" ? entry.xy : "??";
    const state = entry?.state ?? workingTreeState(xy);
    if (state.ignored || xy === "!!") continue;
    if (path.endsWith("/") || isLinkedWorktreePath(path, prefixes) || isGitlinkPath(path, gitlinks)) continue;

    const current = actions.get(path) ?? { add: false, remove: false };
    if (xy[1] === "D") {
      // The worktree path is gone (or replaced by a directory): stage the
      // deletion explicitly, never by adding the path.
      current.remove = true;
    } else if (xy !== "D ") {
      // D  is already a staged deletion; everything else has worktree content
      // (or an untracked file) to stage.
      current.add = true;
    }
    actions.set(path, current);
  }

  const add = [];
  const remove = [];
  for (const [path, action] of actions) {
    if (action.remove) remove.push(path);
    else if (action.add) add.push(path);
  }

  const size = Math.max(1, Number(chunkSize) || 100);
  const addPaths = sortedUnique(add);
  const removePaths = sortedUnique(remove);
  const steps = [];
  for (let i = 0; i < removePaths.length; i += size) {
    steps.push([LITERAL, "rm", "--cached", "--quiet", "--", ...removePaths.slice(i, i + size)]);
  }
  for (let i = 0; i < addPaths.length; i += size) {
    steps.push([LITERAL, "add", "--", ...addPaths.slice(i, i + size)]);
  }
  return { steps, add: addPaths, remove: removePaths, paths: sortedUnique([...addPaths, ...removePaths]) };
}

/** Unstages everything. Run from the repository root. */
export function unstageAllArgs(hasHead) {
  return hasHead
    ? ["restore", "--staged", "--", "."]
    : ["rm", "-r", "--cached", "--quiet", "-f", "--", "."];
}

/** @param {string[]} values */
function sortedUnique(values) {
  return [...new Set(values.filter(Boolean))].sort();
}

/** @param {string} a @param {string} b */
function pathsCollide(a, b) {
  const left = normalizeCheckoutPath(a);
  const right = normalizeCheckoutPath(b);
  if (!left || !right) return false;
  return left === right || left.startsWith(right + "/") || right.startsWith(left + "/");
}

/**
 * Plans Discard All without touching Git or disk. The caller passes the full
 * `git status --porcelain=v1 -z --ignored=matching` entries, the real HEAD
 * paths, gitlinks and nested worktree prefixes. The plan is explicit:
 *
 * - tracked HEAD paths are restored one by one with `git restore`;
 * - staged new paths are unstaged and kept;
 * - intent-to-add entries (` A`, or `DA` over a deletion) leave the index
 *   with `git rm --cached -f`, which preserves every byte on disk;
 * - untracked paths are kept unless `deleteUntracked` is on, and then only
 *   the exact confirmed untracked files are passed to `git clean` (never a
 *   global `clean`, never ignored, submodule or nested-repository paths);
 * - a path collision between an untracked/ignored path and a path that must
 *   be restored blocks the whole plan before the index or disk changes;
 * - an intent-to-add path that overlaps a restore target (`DA` on a tracked
 *   path, or a parent/child overlap) blocks the whole plan, because restoring
 *   would overwrite the intent bytes.
 *
 * The signature changes whenever the set of paths, sides or untracked files
 * changes, so a second plan can be compared before executing anything.
 *
 * @param {Array<{ xy?: string, path?: string, state?: ReturnType<typeof workingTreeState> }>} entries
 * @param {{
 *   hasHead?: boolean,
 *   headPaths?: Set<string> | string[] | null,
 *   linkedWorktreePrefixes?: string[],
 *   gitlinks?: Iterable<string>,
 *   deleteUntracked?: boolean,
 * }} [options]
 * @returns {{
 *   steps: string[][],
 *   restore: string[],
 *   unstage: string[],
 *   intent: string[],
 *   delete: string[],
 *   keep: string[],
 *   untracked: string[],
 *   ignored: string[],
 *   excluded: string[],
 *   collisions: Array<{ restore: string, blocker: string, ignored: boolean }>,
 *   intentCollisions: Array<{ path: string, restore: string }>,
 *   blocked: string | null,
 *   signature: string,
 *   counts: { tracked: number, stagedNew: number, untracked: number, ignored: number, intent: number, excluded: number },
 * }}
 */
export function discardAllPlan(entries, {
  hasHead = true,
  headPaths = null,
  linkedWorktreePrefixes: prefixes = [],
  gitlinks = [],
  deleteUntracked = false,
} = {}) {
  const headSet =
    headPaths instanceof Set
      ? headPaths
      : new Set(Array.isArray(headPaths) ? headPaths : []);
  const hasHeadSet = headPaths instanceof Set || Array.isArray(headPaths);
  const restore = [];
  const unstage = [];
  const intent = [];
  const intentRestoreTargets = [];
  const keep = [];
  const untracked = [];
  const ignored = [];
  const excluded = [];
  const counts = { tracked: 0, stagedNew: 0, untracked: 0, ignored: 0, intent: 0, excluded: 0 };

  for (const entry of entries ?? []) {
    const path = typeof entry?.path === "string" ? entry.path : "";
    if (!path) continue;
    const xy = typeof entry?.xy === "string" ? entry.xy : "??";
    const state = entry?.state ?? workingTreeState(xy);

    // Ignored files are never touched. A nested repository root also carries
    // a trailing slash; it and every gitlink stay out of the plan entirely.
    if (state.ignored || xy === "!!") {
      ignored.push(path);
      continue;
    }
    if (path.endsWith("/") || isLinkedWorktreePath(path, prefixes) || isGitlinkPath(path, gitlinks)) {
      excluded.push(path);
      continue;
    }
    if (state.fresh || xy === "??") {
      untracked.push(path);
      continue;
    }
    // Intent-to-add has an empty index entry but no HEAD content. It must be
    // removed from the index (`git rm --cached -f`) while keeping the bytes
    // on disk. A `DA` entry (index deletion plus git add -N) is also an intent
    // overlay: when the same path exists in HEAD it collides with the restore
    // below, so the whole plan blocks instead of overwriting user bytes.
    if (state.intentToAdd || xy === " A" || xy === "DA") {
      intent.push(path);
      // DA (or any intent overlay on a HEAD path) would be overwritten by a
      // later restore, so remember it as a restore target for collision
      // detection without scheduling an actual restore.
      if (hasHead && (hasHeadSet ? headSet.has(path) : xy === "DA")) intentRestoreTargets.push(path);
      continue;
    }

    const inHead = hasHead && (hasHeadSet ? headSet.has(path) : Boolean(state.inHead));
    const staged = state.staged || state.conflict;
    if (inHead) {
      restore.push(path);
    } else if (staged || state.conflict) {
      // New in the index (A, AM, or a conflict whose ours side is absent):
      // unstaging preserves the file, and a later clean only removes it when
      // the caller explicitly confirmed that exact untracked path.
      unstage.push(path);
    } else {
      keep.push(path);
    }
  }

  counts.tracked = restore.length;
  counts.stagedNew = unstage.length;
  counts.untracked = untracked.length;
  counts.ignored = ignored.length;
  counts.intent = intent.length;
  counts.excluded = excluded.length;

  const collisions = [];
  for (const path of restore) {
    for (const blocker of [...untracked, ...ignored]) {
      if (pathsCollide(path, blocker)) {
        collisions.push({ restore: path, blocker, ignored: ignored.includes(blocker) });
      }
    }
  }
  // An intent-to-add entry carries an empty blob in the index, so a restore
  // of the same (or an overlapping) HEAD path would replace the bytes the
  // person just staged with -N. Block before touching either side.
  const intentCollisions = [];
  for (const path of intent) {
    for (const target of [...restore, ...intentRestoreTargets]) {
      if (pathsCollide(path, target)) intentCollisions.push({ path, restore: target });
    }
  }

  const ignoredCollision = collisions.some((collision) => collision.ignored);
  const untrackedCollision = collisions.some((collision) => !collision.ignored);
  const deletePaths = deleteUntracked ? sortedUnique(untracked) : [];

  let blocked = null;
  if (ignoredCollision) {
    blocked =
      "An ignored file occupies a path that must be restored. Move it away and retry; ignored files are never deleted.";
  } else if (intentCollisions.length > 0) {
    blocked =
      "An intent-to-add path overlaps a path that must be restored. Move it away or unstage it first; its bytes are kept.";
  } else if (untrackedCollision && !deleteUntracked) {
    blocked =
      "Untracked files occupy paths that must be restored. Turn on deleting untracked files or move them away first.";
  }

  const steps = [];
  if (!blocked) {
    const chunk = (values) => {
      const unique = sortedUnique(values);
      const chunks = [];
      for (let i = 0; i < unique.length; i += 100) chunks.push(unique.slice(i, i + 100));
      return chunks;
    };
    for (const paths of chunk(deletePaths)) {
      steps.push([LITERAL, "clean", "-f", "-d", "--", ...paths]);
    }
    for (const paths of chunk(intent)) {
      // Remove the empty intent entry without touching the worktree bytes.
      steps.push([LITERAL, "rm", "--cached", "--quiet", "-f", "--", ...paths]);
    }
    for (const paths of chunk(unstage)) {
      steps.push(
        hasHead
          ? [LITERAL, "restore", "--staged", "--", ...paths]
          : [LITERAL, "rm", "--cached", "--quiet", "-f", "--", ...paths]
      );
    }
    for (const paths of chunk(restore)) {
      steps.push([LITERAL, "restore", "--source=HEAD", "--staged", "--worktree", "--", ...paths]);
    }
  }

  const signature = JSON.stringify({
    hasHead: Boolean(hasHead),
    deleteUntracked: Boolean(deleteUntracked),
    restore: sortedUnique(restore),
    unstage: sortedUnique(unstage),
    intent: sortedUnique(intent),
    delete: sortedUnique(deletePaths),
    keep: sortedUnique(keep),
    untracked: sortedUnique(untracked),
    ignored: sortedUnique(ignored),
    excluded: sortedUnique(excluded),
    blocked,
  });

  return {
    steps,
    restore: sortedUnique(restore),
    unstage: sortedUnique(unstage),
    intent: sortedUnique(intent),
    delete: deletePaths,
    keep: sortedUnique(keep),
    untracked: sortedUnique(untracked),
    ignored: sortedUnique(ignored),
    excluded: sortedUnique(excluded),
    collisions,
    intentCollisions,
    blocked,
    signature,
    counts,
  };
}

/**
 * Whether a Discard All dialog still belongs to the repository and machine it
 * was opened on. A modal must not discard files in another checkout after a
 * space/repository switch.
 *
 * @param {{ root?: string | null, on?: string | null } | null} dialog
 * @param {string | null | undefined} root
 * @param {string | null | undefined} on
 * @returns {boolean}
 */
export function discardDialogMatches(dialog, root, on) {
  if (!dialog) return false;
  return dialog.root === (root ?? null) && dialog.on === (on ?? null);
}

/**
 * The diff a Staged Changes row opens compares HEAD with the index, while a
 * Changes row compares the index with the working tree. Untracked files have
 * no index entry and are synthesized by the caller.
 *
 * @param {string} path
 * @param {{ side?: "staged" | "unstaged", hasHead?: boolean }} [options]
 * @returns {string[]}
 */
export function worktreeDiffArgs(path, { side = "unstaged", hasHead = true } = {}) {
  return side === "staged"
    ? [LITERAL, "diff", "--cached", ...(hasHead ? ["HEAD"] : []), "--no-ext-diff", "--no-textconv", "--no-color", "--", path]
    : [LITERAL, "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--", path];
}

/**
 * A stable key for one Amend load. Changing the checkout, machine or HEAD
 * invalidates it, so a late response can never write into a different commit.
 *
 * @param {string | null | undefined} root
 * @param {string | null | undefined} on
 * @param {string | null | undefined} hash
 * @returns {{ root: string | null, on: string | null, hash: string } | null}
 */
export function amendTarget(root, on, hash) {
  if (typeof hash !== "string" || !hash) return null;
  return { root: root ?? null, on: on ?? null, hash };
}

/**
 * Whether an Amend response/target still belongs to the current repository,
 * machine and HEAD commit.
 *
 * @param {{ root: string | null, on: string | null, hash: string } | null} target
 * @param {{ root?: string | null, on?: string | null, hash?: string | null } | null} context
 * @returns {boolean}
 */
export function amendTargetMatches(target, context) {
  if (!target || !context) return false;
  return (
    target.root === (context.root ?? null) &&
    target.on === (context.on ?? null) &&
    target.hash === (context.hash ?? null)
  );
}

/**
 * Why the commit button is disabled, or null when it can run. While Amend is
 * still loading HEAD's message the button is always blocked, and an Amend
 * whose target no longer matches the current HEAD is rejected rather than
 * committing the wrong message.
 *
 * @param {{
 *   amend?: boolean,
 *   amendLoading?: boolean,
 *   amendTarget?: { root: string | null, on: string | null, hash: string } | null,
 *   context?: { root?: string | null, on?: string | null, hash?: string | null } | null,
 *   hasHead?: boolean,
 *   stagedCount?: number,
 *   message?: string,
 * }} [options]
 * @returns {string | null}
 */
export function commitBlockerReason({
  amend = false,
  amendLoading = false,
  amendTarget: target = null,
  context = null,
  hasHead = true,
  stagedCount = 0,
  message = "",
} = {}) {
  if (amendLoading) return "Loading HEAD commit message…";
  if (amend && !hasHead) return "Nothing to amend yet";
  if (amend && !amendTargetMatches(target, context)) {
    return "HEAD or repository changed; turn Amend on again";
  }
  if (!amend && Number(stagedCount) <= 0) return "Stage changes to commit";
  if (!String(message ?? "").trim()) return "Enter a commit message";
  return null;
}

/**
 * The commit box's disabled hint, enabled state and button label.
 *
 * @param {Parameters<typeof commitBlockerReason>[0] & { busy?: boolean }} [options]
 * @returns {{ blocker: string | null, enabled: boolean, label: string }}
 */
export function commitBoxState(options = {}) {
  const blocker = commitBlockerReason(options);
  const amendLoading = Boolean(options.amendLoading);
  return {
    blocker,
    enabled: !blocker && !options.busy,
    label: amendLoading ? "Loading…" : options.busy ? "Working…" : options.amend ? "Amend" : "Commit",
  };
}

/**
 * `git commit` with the whole message as one argument: no shell, no editor,
 * and line breaks kept as typed (git still applies its own cleanup).
 */
export function commitArgs(message, amend) {
  return ["commit", ...(amend ? ["--amend"] : []), "-m", message];
}

/**
 * Whether a watchFolder batch contains worktree content worth refreshing for.
 *
 * macOS watches recursively, including Git's own metadata, so the fsmonitor
 * daemon's cookie files under `.git/fsmonitor--daemon/cookies` arrive as
 * repository changes several times a second. Refreshing for those would make
 * every pass feed the next one and leave the toolbar spinner on forever.
 * Git metadata is never worktree content: the graph refreshes explicitly after
 * its own mutations, and the 10s poll catches refs changed by other tools.
 *
 * @param {string} root Repository root.
 * @param {string[] | null | undefined} paths Absolute paths from watchFolder.
 * @returns {boolean}
 */
export function hasWorktreeWatchChange(root, paths) {
  if (!Array.isArray(paths) || paths.length === 0) return false;
  const base = String(root ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  return paths.some((raw) => {
    if (typeof raw !== "string" || !raw) return false;
    const path = raw.replace(/\\/g, "/");
    if (base && path === base) return true;
    return !path.split("/").includes(".git");
  });
}

/**
 * The details pane's share of the commit list + details split, kept between 5% and
 * 95% so neither pane disappears; anything that isn't a finite number gives half.
 *
 * @param {number} share
 * @returns {number}
 */
export function clampDetailsShare(share) {
  if (typeof share !== "number" || !Number.isFinite(share)) return 0.5;
  return Math.min(0.95, Math.max(0.05, share));
}

/**
 * The details pane's height inside the commit list + details split: its share of the
 * room the divider leaves, with both panes kept a minimum. A split too short for two
 * minimum panes gives the pane nothing so the list can use the whole box.
 *
 * @param {number} splitHeight Measured height of the split box.
 * @param {number} share Details pane's share, 0..1.
 * @param {number} [handle] Height of the divider itself.
 * @param {number} [minPane] Smallest height either pane may take.
 * @returns {number}
 */
export function detailsPaneHeight(splitHeight, share, handle = 6, minPane = 40) {
  const room = (Number.isFinite(splitHeight) ? splitHeight : 0) - handle;
  if (!(room > 0)) return 0;
  const min = Math.min(minPane, Math.floor(room / 2));
  return Math.round(Math.min(room - min, Math.max(min, room * clampDetailsShare(share))));
}

/**
 * Row count above which the file tree switches from an eager flex column to a
 * virtualized `uniform_list`. Keeps small trees interactive (hover-reveal
 * buttons and per-button tooltips) while preventing QuickJS `interrupted`
 * timeouts on repositories or commits with hundreds or thousands of files.
 */
export const VIRTUAL_TREE_THRESHOLD = 120;

/**
 * Produces a unique key for one tree row inside `uniform_list`, prefixing
 * directory vs file and the optional working-tree group so parked nodes and
 * partly staged paths never collide.
 */
function uniqueTreeItemKey(baseKey, seen) {
  if (!seen.has(baseKey)) {
    seen.add(baseKey);
    return baseKey;
  }
  let n = 2;
  while (seen.has(`${baseKey}#${n}`)) n++;
  const unique = `${baseKey}#${n}`;
  seen.add(unique);
  return unique;
}

/**
 * Flattens working-tree groups (Staged Changes / Changes) into both per-group
 * row arrays (for eager rendering) and a single uniform-height item list (for
 * virtualized rendering when the tree is large).
 *
 * @param {Array<{ id: string, label: string, files: any[] }>} groups
 * @param {Set<string>} collapsedGroups
 * @param {Set<string>} collapsedFolders
 * @returns {{ groupRows: Map<string, any[]>, items: any[] }}
 */
export function buildVirtualWorkingTreeItems(groups, collapsedGroups, collapsedFolders) {
  const groupRows = new Map();
  const items = [];
  const seen = new Set();

  for (const group of groups || []) {
    const open = !collapsedGroups?.has(group.id);
    const prefix = `${group.id}:`;
    let rows = [];
    if (open) {
      const collapsed = new Set();
      if (collapsedFolders) {
        for (const k of collapsedFolders) {
          if (k.startsWith(prefix)) collapsed.add(k.slice(prefix.length));
        }
      }
      rows = flattenFileTree(buildFileTree(group.files || []), 0, collapsed, []);
    }
    groupRows.set(group.id, rows);
    items.push({
      kind: "group",
      key: uniqueTreeItemKey(`group:${group.id}`, seen),
      group,
      open,
      count: (group.files || []).length,
    });
    for (const row of rows) {
      const rowKey = `${group.id}:${row.path}`;
      const baseKey = `${row.isDir ? "dir" : "file"}:${rowKey}`;
      items.push({
        kind: "row",
        key: uniqueTreeItemKey(baseKey, seen),
        group: group.id,
        rowKey,
        row,
      });
    }
  }

  return { groupRows, items };
}

/**
 * Wraps flattened commit/stash file-tree rows as uniform-list items with
 * guaranteed-unique keys.
 *
 * @param {any[]} rows
 * @returns {any[]}
 */
export function buildVirtualCommitTreeItems(rows) {
  const items = [];
  const seen = new Set();
  for (const row of rows || []) {
    const baseKey = `${row.isDir ? "dir" : "file"}:${row.path}`;
    items.push({
      kind: "row",
      key: uniqueTreeItemKey(baseKey, seen),
      group: null,
      rowKey: row.path,
      row,
    });
  }
  return items;
}

/**
 * Hit-tests a click on a virtualized working-tree group header row against its
 * right-aligned action icons (Discard All on Changes, Stage/Unstage All).
 *
 * Header right-edge layout (logical px):
 *   [Discard 18 (changes only)] [gap 6] [Action 18] [gap 6] [Count pill] [pr 8]
 *
 * @param {number | null | undefined} clickX Logical X coordinate inside the list.
 * @param {number} listWidth Measured logical width of the tree list.
 * @param {"staged" | "changes"} groupId
 * @param {number} count Number of files in the group.
 * @returns {"discard-all" | "stage-all" | "unstage-all" | "toggle"}
 */
export function workingTreeGroupHeaderAction(clickX, listWidth, groupId, count) {
  if (typeof clickX !== "number" || !Number.isFinite(clickX) || !(listWidth > 0)) {
    return "toggle";
  }
  const pillWidth = Math.max(18, String(count ?? 0).length * 6 + 10);
  const actionRight = listWidth - 8 - pillWidth - 6;
  const actionLeft = actionRight - 18;
  if (clickX >= actionLeft - 2 && clickX <= actionRight + 2) {
    return groupId === "staged" ? "unstage-all" : "stage-all";
  }
  if (groupId === "changes") {
    const discardRight = actionLeft - 6;
    const discardLeft = discardRight - 18;
    if (clickX >= discardLeft - 2 && clickX <= discardRight + 2) {
      return "discard-all";
    }
  }
  return "toggle";
}
