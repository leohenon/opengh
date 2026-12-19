import { createHash } from "node:crypto"
import {
  ActivityCommentComposer,
  focusActivityComment,
  replyEditorId,
  type ThreadReplyEditor,
} from "../components/activity-comment-composer"
import {
  BoxRenderable,
  CliRenderEvents,
  MouseButton,
  RGBA,
  TextAttributes,
  TextRenderable,
  type MouseEvent,
  type Renderable,
  type ScrollBoxRenderable,
} from "@opentui/core"
import { insert, useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { useKeyActions } from "../keybindings"
import {
  getHunkDiffSearchCells,
  HUNK_DIFF_THEME_NAMES,
  type HunkDiffBodyProps,
  type HunkDiffNoteTarget,
  type HunkDiffSourceHighlight,
  type HunkDiffThemeName,
} from "hunkdiff/opentui"
import {
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  For,
  getOwner,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
  type JSX,
} from "solid-js"
import type { DiffContent, DiffTarget, PullReviewThread } from "../../models"
import {
  createDiffCommentCards,
  diffReplyLocation,
  isCommentCard,
  isSavedDraftCard,
  isSourceRowY,
  noteBox,
  type SavedDiffDraft,
} from "../diff-comment-cards"
import type { ResourceState } from "../../repository-state"
import { SelectableList } from "../components/selectable-list"
import { ListLine } from "../components/list-line"
import { LoadingText } from "../components/loading-text"
import { fitDiffPath, fitRename } from "../diff-path"
import { mouseClick, mouseContextMenu, mouseHover, type MousePosition } from "../mouse"
import type { ContextMenuItem } from "../components/context-menu"
import { parseDiff, streamWithinBudget, type DiffFile } from "../diff-model"
import { mountHunk } from "../hunk-host"
import { hunkThemeColors } from "../hunk-theme"
import { createScrollbarVisibility } from "../scrollbar-visibility"
import { useStatusPrompt } from "../status-prompt"
import { useTheme } from "../theme"
import { useLoadingDots } from "../motion"
import { useIcons } from "../icon-style"
import { GitHubMarkdown } from "../components/github-markdown"
import { InlineCommentComposer } from "../components/inline-comment-composer"
import { Action } from "../components/action"
import { createReactiveMarkdownStyle } from "../markdown-style"
import type { DraftReviewComment, ReviewAnchor } from "../../review-types"
import { extendReviewRange, reviewHit, reviewRows, reviewSplitBoundary, type ReviewLocation } from "../review-lines"
import { useSearchTarget, type SearchResult } from "../search-context"
import { searchRanges } from "../search"
import { createRenderedSearch } from "../rendered-search"

const MAX_SOURCE_SEARCH_RESULTS = 10_000
const searchGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

// opengh and Shiki use different IDs for some of the same theme families.
const themeAliases: Partial<Record<string, HunkDiffThemeName>> = {
  ayu: "ayu-dark",
  catppuccin: "catppuccin-mocha",
  everforest: "everforest-dark",
  github: "github-dark-default",
  gruvbox: "gruvbox-dark-medium",
  kanagawa: "kanagawa-wave",
  material: "material-theme",
  nightowl: "night-owl",
  "one-dark": "one-dark-pro",
  opengh: "github-dark-default",
  palenight: "material-theme-palenight",
  rosepine: "rose-pine",
  solarized: "solarized-dark",
  synthwave84: "synthwave-84",
  tokyonight: "tokyo-night",
}

const lightThemeAliases: Partial<Record<string, HunkDiffThemeName>> = {
  ayu: "ayu-light",
  catppuccin: "catppuccin-latte",
  "catppuccin-frappe": "catppuccin-latte",
  "catppuccin-macchiato": "catppuccin-latte",
  everforest: "everforest-light",
  github: "github-light-default",
  gruvbox: "gruvbox-light-medium",
  kanagawa: "kanagawa-lotus",
  material: "material-theme-lighter",
  nightowl: "night-owl-light",
  "one-dark": "one-light",
  opengh: "github-light-default",
  rosepine: "rose-pine-dawn",
  solarized: "solarized-light",
}
const TAB_WIDTH = 4
const COMPOSER_ID = "diff-comment-composer"

function fileStatusLabel(file: { status: string }) {
  return file.status === "new" || file.status === "deleted" || file.status.startsWith("rename")
    ? `  ${file.status.startsWith("rename") ? "renamed" : file.status}`
    : ""
}

export function DiffScreen(props: {
  target: DiffTarget
  hideHeader?: boolean
  onTotalsChange?: (totals: { additions: number; deletions: number } | undefined) => void
  onPathsChange?: (paths: ReadonlySet<string> | undefined) => void
  resource: ResourceState<DiffContent>
  interactive: boolean
  active?: boolean
  showScrollbar: boolean
  /** Configured defaults; `t` and `w` override them for this view only. */
  defaultLayout?: "split" | "unified"
  defaultWrap?: boolean
  onLoadFiles: () => void
  onOpenGitHub?: () => void
  onOpenExternal?: () => void
  onCommentsCollapsedChange?: (collapsed: boolean) => void
  onDraftFocusChange?: (focused: boolean) => void
  /** Commenting is allowed, even while a post or review reload briefly withholds review. */
  commentable?: boolean
  /** The open inline comment. It stays mounted while review is briefly withheld; its text seeds the composer. */
  draft?: { anchor: ReviewAnchor; body: string }
  savedDrafts?: readonly SavedDiffDraft[]
  onDraftInput?: (body: string) => void
  onContextMenu?: (position: MousePosition, items: ContextMenuItem[]) => void
  threads?: readonly PullReviewThread[]
  onReply?: (threadId: string, commentId: string) => void
  reply?: ThreadReplyEditor
  replies?: ReadonlyMap<string, ThreadReplyEditor>
  repositoryUrl?: string
  review?: {
    headSha: string
    comments: readonly DraftReviewComment[]
    onComment(anchor: ReviewAnchor): void
    onOpenReview(): void
    jump?: ReviewAnchor & { id: number }
    onDraftSave?(body: string): void
    onDraftCancel?(): void
    onDraftExpand?(): void
  }
}) {
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const active = () => props.active !== false
  const interactive = () => active() && props.interactive
  const { colors, theme: markdownTheme, selected: selectedTheme, mode } = useTheme()
  const icons = useIcons()
  const markdownStyle = createReactiveMarkdownStyle(colors, markdownTheme)
  const owner = getOwner()
  const content = createMemo(() => props.resource.value)
  const parsed = createMemo<ReturnType<typeof parseDiff>>(() => {
    const value = content()
    return value ? parseDiff(value) : { files: [] }
  })
  createEffect(() => {
    const value = content()
    const result = parsed()
    props.onTotalsChange?.(
      !value || result.error
        ? undefined
        : result.files.reduce(
            (totals, file) => ({
              additions: totals.additions + file.additions,
              deletions: totals.deletions + file.deletions,
            }),
            { additions: 0, deletions: 0 },
          ),
    )
  })
  createEffect(() => props.onPathsChange?.(content() ? new Set(parsed().files.map((file) => file.path)) : undefined))
  const [path, setPath] = createSignal<string>()
  const selected = createMemo(() => parsed().files.find((file) => file.path === path()) ?? parsed().files[0])
  // Typing in the open composer must not rebuild posted cards or saved-draft markers.
  const savedDrafts = createMemo(() => props.savedDrafts ?? [], [], {
    equals: (previous, next) =>
      previous.length === next.length &&
      previous.every((draft, index) => draft.id === next[index]?.id && draft.anchor.path === next[index]?.anchor.path),
  })
  const [sidebarHidden, setSidebarHidden] = createSignal(false)
  const [narrowSidebarShown, setNarrowSidebarShown] = createSignal(false)
  const [fileFocus, setFileFocus] = createSignal(false)
  const [fileFilter, setFileFilter] = createSignal("")
  const [filterOpen, setFilterOpen] = createSignal(false)
  // Match Hunk's live path filter, not rendered-text search (which truncates paths).
  const filterQuery = () => fileFilter().trim().toLowerCase()
  const filteredFiles = createMemo(() => {
    const query = filterQuery()
    return parsed().files.filter((file) => !query || [file.path, file.previousPath].filter(Boolean).join(" ").toLowerCase().includes(query))
  })
  const streaming = createMemo(() => streamWithinBudget(filteredFiles()))
  const visibleFiles = createMemo(() => {
    const files = filteredFiles()
    return streaming() ? files : files.filter((file) => file === (files.find((entry) => entry.path === selected()?.path) ?? files[0]))
  })
  // Like `/` search, matches stay painted with the search colors while a filter is active
  // (a lowercase query keeps searchRanges case-insensitive).
  const highlightPath = (path: string) => {
    const ranges = searchRanges(path, filterQuery())
    if (!ranges.length) return path
    const parts: (string | JSX.Element)[] = []
    let cursor = 0
    for (const range of ranges) {
      if (range.start > cursor) parts.push(path.slice(cursor, range.start))
      parts.push(<span style={{ fg: colors.searchMatchFg, bg: colors.searchMatchBg }}>{path.slice(range.start, range.end)}</span>)
      cursor = range.end
    }
    if (cursor < path.length) parts.push(path.slice(cursor))
    return parts
  }
  // Like Hunk, the filter is a status-bar prompt: visible only while editing; the
  // sidebar header count shows a retained filter afterwards.
  const statusPrompt = useStatusPrompt()
  createEffect(() => {
    if (!filterOpen() || !interactive() || !statusPrompt) return
    onCleanup(
      statusPrompt.open({
        id: "diff-file-filter",
        prefix: "filter:",
        placeholder: "type to filter files",
        value: fileFilter,
        onInput: setFileFilter,
        detail: () => (fileFilter().trim() ? `${filteredFiles().length}/${parsed().files.length}` : ""),
      }),
    )
  })
  const [layout, setLayout] = createSignal<"split" | "unified">()
  const [wrapOverride, setWrapOverride] = createSignal<boolean>()
  const wrap = () => wrapOverride() ?? props.defaultWrap ?? false
  const [commentsCollapsed, setCommentsCollapsed] = createSignal(false)
  createEffect(() => props.onCommentsCollapsedChange?.(commentsCollapsed()))
  const [offset, setOffset] = createSignal(0)
  const [hunk, setHunk] = createSignal(0)
  const [width, setWidth] = createSignal(1)
  const [host, setHost] = createSignal<BoxRenderable>()
  const narrow = () => dimensions().width < 80
  const filesByDefault = () => dimensions().width >= 100
  const showFiles = () => !sidebarHidden() && (filesByDefault() || narrowSidebarShown())
  const filesFocused = () => showFiles() && fileFocus()
  const loadingFiles = () => props.resource.status === "loading"
  const fileLoadingDots = useLoadingDots(() => active() && showFiles() && loadingFiles())
  const currentLayout = () => layout() ?? props.defaultLayout ?? (narrow() ? "unified" : "split")
  const targetKey = () =>
    props.target.kind === "commit"
      ? props.target.sha
      : props.target.kind === "compare"
        ? props.target.pullNumber === undefined
          ? `${props.target.base}...${props.target.head}`
          : `PR #${props.target.pullNumber} ${props.target.base}..${props.target.head}`
        : `PR #${props.target.number}`
  const label = () =>
    props.target.kind === "commit"
      ? props.target.sha.slice(0, 7)
      : props.target.kind === "compare"
        ? props.target.pullNumber === undefined
          ? `${props.target.base}...${props.target.head}`
          : `PR #${props.target.pullNumber} ${props.target.base.slice(0, 7)}..${props.target.head.slice(0, 7)}`
        : `PR #${props.target.number}`
  const error = () => (props.resource.status === "error" ? props.resource.message : parsed().error)
  const renderFile = () => (selected()?.message ? undefined : selected()?.body)
  const rows = createMemo(() =>
    visibleFiles().flatMap((file) => (file.body && !file.message ? reviewRows(file.body, currentLayout()) : [])),
  )
  const rowMap = createMemo(() => new Map(rows().map((row) => [row.id, row])))
  const [location, setLocation] = createSignal<ReviewLocation>()
  const [markers, setMarkers] = createSignal<{ id: string; x: number; y: number }[]>([])
  // Key effects to values: the app rebuilds review whenever a draft opens or closes.
  const reviewedHead = createMemo(() => {
    const value = content()
    return value?.kind === "patch" ? value.headSha : undefined
  })
  const reviewJump = createMemo(() => props.review?.jump)
  createEffect(on(reviewedHead, () => setLocation(undefined)))
  const pendingMouse = mouseClick(
    () => props.review?.onOpenReview(),
    () => interactive() && !!props.review,
  )
  // The inline composer is a review card under its line; the app owns its text, confirmation and posting.
  const draftKey = createMemo(() => {
    const draft = props.draft
    return draft && JSON.stringify(draft.anchor)
  })
  const [draftFocused, setDraftFocused] = createSignal(false)
  const draftRow = createMemo(() => {
    const draft = props.draft
    if (!draft || !visibleFiles().some((file) => file.path === draft.anchor.path)) return
    return rows().find(
      (row) =>
        (draft.anchor.side === "LEFT" ? row.left : row.right)?.path === draft.anchor.path &&
        (draft.anchor.side === "LEFT" ? row.left : row.right)?.line === draft.anchor.line,
    )
  })
  // Editing waits while review is withheld, e.g. while this comment posts.
  const draftActive = () => !!draftRow() && !!props.review && interactive() && draftFocused()
  createEffect(() => props.onDraftFocusChange?.(draftActive()))
  const maxOffset = createMemo(() => {
    const metadata = renderFile()?.metadata
    let longest = 0
    if (metadata)
      for (const lines of [metadata.deletionLines, metadata.additionLines])
        for (const line of lines) {
          const cells = line
            .split("\t")
            .reduce((column, part, index) => column + (index ? TAB_WIDTH - (column % TAB_WIDTH) : 0) + Bun.stringWidth(part), 0)
          longest = Math.max(longest, cells)
        }
    // Bound panning by source columns without duplicating Hunk's private gutter geometry.
    return Math.max(0, longest - 1)
  })
  const theme = createMemo(() => {
    if (mode() === "light") return lightThemeAliases[selectedTheme()] ?? "github-light-default"
    return HUNK_DIFF_THEME_NAMES.find((name) => name === selectedTheme()) ?? themeAliases[selectedTheme()] ?? "github-dark-default"
  })
  const customTheme = createMemo(() => hunkThemeColors(markdownTheme, theme()))
  const bindScrollbar = createScrollbarVisibility(() => props.showScrollbar)
  let scroll: ScrollBoxRenderable | undefined
  let wrapper: BoxRenderable | undefined
  const panes = new Map<
    string,
    {
      file: DiffFile
      box: BoxRenderable
      header: BoxRenderable
      title: TextRenderable
      status: TextRenderable
      additions: TextRenderable
      deletions: TextRenderable
      pane?: ReturnType<typeof mountHunk>
    }
  >()
  let disposed = false
  let rememberedScroll = 0
  let appliedFileHash: string | undefined
  let pending:
    | {
        file: DiffFile | undefined
        index: number | null
        scrollTop?: number
        anchor?: ReviewAnchor
        fileHash?: string
        previousPath?: string
      }
    | { reply: ThreadReplyEditor }
    | undefined

  const pendingLink = () => (pending && "file" in pending && pending.fileHash ? pending : undefined)

  let searchGeneration = 0
  const cancelScroll = () => {
    ++searchGeneration
    appliedFileHash = pendingLink()?.fileHash ?? appliedFileHash
    pending = undefined
    return searchGeneration
  }

  createEffect(
    on(visibleFiles, (files) => {
      if (!pending || !("file" in pending) || !pending.file || files.includes(pending.file)) return
      const { file: old, index } = pending
      const file = files.find((file) => file.path === old.path)
      const hunk = index === null ? undefined : file?.body?.metadata.hunks[index]
      if (file && (index === null || (!file.message && hunk && hunk.hunkSpecs === old.body?.metadata.hunks[index]?.hunkSpecs))) {
        pending = { ...pending, file }
      } else {
        const fallback = pending.fileHash ? pending.previousPath : selected()?.path
        cancelScroll()
        if (path() === old.path) setPath(fallback)
      }
    }),
  )

  let painting: typeof pending
  const finishReveal = () => {
    if (pending && pending === painting && active()) {
      appliedFileHash = pendingLink()?.fileHash ?? appliedFileHash
      pending = undefined
    }
    painting = undefined
  }
  const revealPending = () => {
    if (!pending || "reply" in pending || !scroll || disposed || !active()) return
    const navigation = pending
    const { file, index, anchor } = navigation
    if (index === null && !(file && (streaming() || navigation.fileHash))) {
      scroll.scrollTo(navigation.scrollTop ?? 0)
    } else {
      const row =
        anchor &&
        rows().find((row) => {
          const side = anchor.side === "LEFT" ? row.left : row.right
          return side?.path === anchor.path && side.line === anchor.line
        })
      const id = index === null ? `diff-file:${file!.path}` : (row?.id ?? `diff-hunk:${file?.body?.id}:${index}`)
      const target = host()?.findDescendantById(id)
      if (!target) return
      let top = 0
      for (let node: Renderable | null = target; node && node !== scroll.content; node = node.parent) top += node.getComputedLayout().top
      navigatingToFile = true
      scroll.scrollTo(top)
      navigatedScrollTop = scroll.scrollTop
      navigatingToFile = false
    }
    if (!painting) renderer.once(CliRenderEvents.FRAME, finishReveal)
    painting = navigation
  }
  const revealFile = (file: DiffFile, fileHash?: string) => {
    cancelScroll()
    pending = { file, index: null, fileHash, previousPath: path() }
    setPath(file.path)
    renderer.requestRender()
  }
  const measure = () => {
    if (active()) setWidth(Math.max(1, scroll?.viewport.width ?? 1))
  }
  let markerGeneration = 0
  const refreshMarkers = () => {
    const generation = ++markerGeneration
    const comments = props.review?.comments ?? []
    const currentRows = rows()
    void renderer
      .idle()
      .then(() => {
        if (disposed || generation !== markerGeneration || !wrapper) return
        setMarkers(
          comments.flatMap((comment) => {
            if (!visibleFiles().some((file) => file.path === comment.path)) return []
            const row = currentRows.find(
              (row) =>
                (comment.side === "LEFT" ? row.left : row.right)?.path === comment.path &&
                (comment.side === "LEFT" ? row.left : row.right)?.line === comment.line,
            )
            const node = row && host()?.findDescendantById(row.id)
            return node
              ? [
                  {
                    id: comment.id,
                    x: currentLayout() === "split" && comment.side === "RIGHT" ? reviewSplitBoundary(node.width) : 0,
                    y: node.y - wrapper!.y,
                  },
                ]
              : []
          }),
        )
      })
      .catch(() => {})
  }
  createEffect(refreshMarkers)
  const commentMarkdownContext = (sourceUrl: string) => {
    const value = content()
    return props.repositoryUrl
      ? { repositoryUrl: props.repositoryUrl, ref: value?.kind === "patch" ? value.headSha : undefined, sourceUrl }
      : undefined
  }
  const renderComment = (container: BoxRenderable, comment: PullReviewThread["comments"][number]) =>
    createRoot((dispose) => {
      insert(container, () => (
        <GitHubMarkdown
          content={comment.body || "(empty comment)"}
          syntaxStyle={markdownStyle()}
          backgroundColor="transparent"
          preserveImages
          codePanels
          context={commentMarkdownContext(comment.url)}
        />
      ))
      return dispose
    }, owner)
  const renderDraft = (container: BoxRenderable, draft: SavedDiffDraft) =>
    createRoot((dispose) => {
      insert(container, () => (
        <box width="100%" height={1} flexShrink={0} flexDirection="row" paddingX={1}>
          <text height={1} flexShrink={0} fg={colors.muted}>
            Draft saved ·{" "}
          </text>
          <Action
            id={`inline-draft-resume:${draft.id}`}
            disabled={!interactive() || !props.review}
            onActivate={() => startDraft(draft.anchor)}
          >
            Resume
          </Action>
        </box>
      ))
      return dispose
    }, owner)
  const replyComposers = new Map<
    string,
    { reply: ThreadReplyEditor; holder: BoxRenderable; dispose: () => void; place(id: string): void }
  >()
  const closeReplyComposer = (threadId: string) => {
    const composer = replyComposers.get(threadId)
    if (!composer) return
    composer.dispose()
    composer.holder.parent?.remove(composer.holder)
    composer.holder.destroyRecursively()
    replyComposers.delete(threadId)
  }
  const attachReply = (threadId: string, card: BoxRenderable, contextId: string) => {
    const reply = props.replies?.get(threadId)
    if (!reply) return
    if (replyComposers.get(threadId)?.reply !== reply) {
      closeReplyComposer(threadId)
      const holder = new BoxRenderable(renderer, { width: "100%", flexShrink: 0, flexDirection: "column" })
      const [contextId, place] = createSignal<string>()
      const dispose = createRoot((dispose) => {
        insert(holder, () => (
          <ActivityCommentComposer
            title={reply.title}
            comment={reply.comment}
            idPrefix={replyEditorId(reply)}
            revealFromId={contextId()}
            interactive={interactive()}
            repositoryUrl={props.repositoryUrl ?? ""}
            defaultBranch={props.resource.value?.kind === "patch" ? props.resource.value.headSha : undefined}
            scroll={() => scroll}
          />
        ))
        return dispose
      }, owner)
      replyComposers.set(threadId, { reply, holder, dispose, place })
    }
    const { holder, place } = replyComposers.get(threadId)!
    place(contextId)
    card.add(holder)
    return () => {
      if (!holder.isDestroyed) holder.parent?.remove(holder)
    }
  }
  const cards = new Map<string, ReturnType<typeof createDiffCommentCards>>()
  const clearCards = () => {
    for (const card of cards.values()) card.clear()
  }
  let cardsDirty = true
  let shownReply: ThreadReplyEditor | undefined
  const refreshCards = () => {
    if (!disposed && host() && cardsDirty) {
      cardsDirty = false
      const active = props.reply
      const wasShown = !!active && shownReply === active
      for (const file of visibleFiles()) {
        const entry = panes.get(file.path)
        if (!entry) continue
        let card = cards.get(file.path)
        if (!card) {
          card = createDiffCommentCards(renderer, renderComment, renderDraft)
          cards.set(file.path, card)
        }
        card.render(entry.box, {
          rows: rows().filter((row) => row.left?.path === file.path || row.right?.path === file.path),
          path: file.path,
          threads: props.threads ?? [],
          colors,
          layout: currentLayout(),
          width: width(),
          commentIcon: icons().comment,
          collapsed: commentsCollapsed(),
          savedDrafts: savedDrafts().filter((draft) => draft.anchor.path === file.path),
          reply: { active: active?.threadId, attach: attachReply },
        })
      }
      shownReply = active && replyComposers.get(active.threadId)?.holder.parent ? active : undefined
      if (active && wasShown && !shownReply && active.comment.open) active.comment.onClose()
    }
  }
  // Like posted cards, the composer lives in Hunk's row. It keeps its editor across React and card
  // re-renders: detached before React may replace that row, it is re-appended after every commit.
  let composer: { holder: BoxRenderable; dispose: () => void } | undefined
  const placeComposer = () => {
    const holder = composer?.holder
    if (!holder || holder.isDestroyed || disposed) return
    const row = draftRow()
    const anchor = row && host()?.findDescendantById(row.id)
    if (anchor && holder.parent === anchor && anchor.getChildren().at(-1) === holder) return
    holder.parent?.remove(holder)
    anchor?.add(holder)
  }
  const closeComposer = () => {
    if (!composer) return
    composer.dispose()
    composer.holder.parent?.remove(composer.holder)
    composer.holder.destroyRecursively()
    composer = undefined
  }
  const revealComposer = () =>
    void renderer
      .idle()
      .then(() => {
        const holder = composer?.holder
        if (disposed || !scroll || !holder?.parent) return
        const hidden = holder.y + holder.height - (scroll.viewport.y + scroll.viewport.height)
        if (hidden > 0) scroll.scrollBy(Math.min(hidden, holder.y - scroll.viewport.y))
      })
      .catch(() => {})
  // A new anchor takes the keyboard; the same draft returning, e.g. from the full editor, keeps its focus.
  let lastDraftKey: string | undefined
  createEffect(
    on(draftKey, (key) => {
      closeComposer()
      if (key !== undefined && key !== lastDraftKey) {
        setFileFocus(false)
        setDraftFocused(true)
      }
      if (key !== undefined) lastDraftKey = key
      const draft = untrack(() => props.draft)
      if (!key || !draft) return
      const holder = new BoxRenderable(renderer, { id: COMPOSER_ID, width: "100%", flexDirection: "column", flexShrink: 0 })
      const box = () => noteBox(width(), currentLayout(), draft.anchor.side)
      const dispose = createRoot((dispose) => {
        insert(holder, () => (
          <InlineCommentComposer
            body={draft.body}
            title="Comment"
            width={box().width}
            marginLeft={box().marginLeft}
            active={draftActive()}
            scroll={() => scroll}
            repositoryUrl={props.repositoryUrl}
            headSha={props.review?.headSha}
            onInput={(body) => props.onDraftInput?.(body)}
            onSave={(body) => props.review?.onDraftSave?.(body)}
            onCancel={() => props.review?.onDraftCancel?.()}
            onExpand={() => props.review?.onDraftExpand?.()}
            onGrow={revealComposer}
          />
        ))
        return dispose
      }, owner)
      composer = { holder, dispose }
      placeComposer()
      revealComposer()
    }),
  )
  const committed = () => {
    refreshCards()
    placeComposer()
    refreshMarkers()
  }

  const [sourceHighlights, setSourceHighlights] = createSignal<Record<string, HunkDiffSourceHighlight[]>>()
  // Reuse these exact props for indexing and rendering: Hunk owns sanitization,
  // tab expansion, split geometry and wrapping, rather than a parallel source map.
  // Hunk's [+] reserves a column when wrapping, so search geometry must know about it too.
  const reviewable = createMemo(() => !!props.review || !!props.commentable)
  const sourceProps = (file: DiffFile): HunkDiffBodyProps => ({
    file: file.body,
    width: width(),
    theme: theme(),
    customTheme: customTheme(),
    canonicalLayout: currentLayout(),
    tabWidth: TAB_WIDTH,
    wrapLines: wrap(),
    horizontalOffset: offset(),
    selectedHunkIndex: hunk(),
    highlight: true,
    showLineNumbers: true,
    showHunkHeaders: true,
    onAddNote: reviewable() ? addNote : undefined,
    addNoteActive: interactive() && !!props.review,
  })
  const sourceCells = createMemo(() =>
    visibleFiles().flatMap((file) =>
      file.body && !file.message
        ? getHunkDiffSearchCells({
            file: file.body,
            width: width(),
            theme: theme(),
            canonicalLayout: currentLayout(),
            tabWidth: TAB_WIDTH,
            wrapLines: wrap(),
            showLineNumbers: true,
            showHunkHeaders: true,
            onAddNote: reviewable() ? addNote : undefined,
          }).map((cell) => ({ ...cell, file, graphemes: searchGraphemes.segment(cell.text) }))
        : [],
    ),
  )
  const commentSearch = new Map<Renderable, ReturnType<typeof createRenderedSearch>>()
  // Native topology/geometry mutations invalidate one shared lookup, never one
  // recursive lookup per matching cell. This also catches Hunk's async rebuilds.
  const rowNodes = new Map<string, Renderable>()
  let treeRevision = -1
  let treeHost: Renderable | undefined
  const syncCommentSearch = () => {
    const container = host()
    const revision = renderer.nativeScene.currentGeometryRevision
    if (treeHost === container && treeRevision === revision) return
    treeHost = container
    treeRevision = revision
    rowNodes.clear()
    for (const [node, adapter] of commentSearch) {
      if (node.isDestroyed || !node.parent) {
        adapter.dispose()
        commentSearch.delete(node)
      }
    }
    const visit = (node: Renderable) => {
      if (isSavedDraftCard(node)) return
      rowNodes.set(node.id, node)
      if (isCommentCard(node)) {
        if (!commentSearch.has(node))
          commentSearch.set(
            node,
            createRenderedSearch(node, {
              matchForeground: RGBA.fromHex(colors.searchMatchFg),
              matchBackground: RGBA.fromHex(colors.searchMatchBg),
              activeForeground: RGBA.fromHex(colors.searchCurrentMatchFg),
              activeBackground: RGBA.fromHex(colors.searchCurrentMatchBg),
            }),
          )
      } else for (const child of node.getChildren()) visit(child)
    }
    if (container && !container.isDestroyed) visit(container)
  }
  let cachedBody:
    | {
        cells: ReturnType<typeof sourceCells>
        query: string
        identity: string
        geometry: number
        layout: number | undefined
        comments: SearchResult[][]
        results: SearchResult[]
      }
    | undefined
  let indexedCells: ReturnType<typeof sourceCells> | undefined
  let indexedQuery = ""
  const indexedRanges = new Map<string, ReturnType<typeof searchRanges>>()
  let sourceMatches: { id: string; cellId: string; start: number; end: number }[] = []
  let sourceTruncated = false
  let highlightKey = ""
  let paintedMatches: typeof sourceMatches | undefined
  let paintedActive: string | undefined
  let paintedColors = ""
  let lastSearchQuery = ""
  const searchLayoutKey = () => JSON.stringify([width(), currentLayout(), wrap(), theme()])
  const bodySearchVisible = () => active() && !filesFocused()
  const diffSearchId = () => JSON.stringify(["diff", props.repositoryUrl, props.target.kind, targetKey()])
  const bodySearchId = () => JSON.stringify([diffSearchId(), streaming() ? "stream" : selected()?.path, filterQuery(), "body"])
  // Invalidate deferred work even if a view leaves and re-enters before idle.
  createEffect(
    on(
      () => [bodySearchId(), searchLayoutKey(), active(), parsed()] as const,
      () => {
        ++searchGeneration
      },
    ),
  )
  const clearBodySearch = () => {
    ++searchGeneration
    cachedBody = undefined
    indexedCells = undefined
    indexedRanges.clear()
    sourceMatches = []
    sourceTruncated = false
    lastSearchQuery = ""
    highlightKey = ""
    setSourceHighlights(undefined)
    for (const adapter of commentSearch.values()) adapter.clear()
  }
  useSearchTarget({
    id: bodySearchId,
    active: bodySearchVisible,
    position: () => scroll?.scrollTop ?? 0,
    truncated: () => sourceTruncated,
    search(query) {
      if (query !== lastSearchQuery) {
        lastSearchQuery = query
        ++searchGeneration
      }
      syncCommentSearch()
      const cells = sourceCells()
      const comments = [...commentSearch].map(([node, adapter]) => ({ node, results: adapter.search(query) }))
      const scene = renderer.nativeScene
      if (
        cachedBody?.cells === cells &&
        cachedBody.query === query &&
        cachedBody.identity === bodySearchId() &&
        cachedBody.geometry === scene.currentGeometryRevision &&
        cachedBody.layout === scene.observedLayoutRevision &&
        cachedBody.comments.length === comments.length &&
        comments.every((entry, i) => entry.results === cachedBody!.comments[i])
      )
        return cachedBody.results
      if (indexedCells !== cells || indexedQuery !== query) {
        indexedCells = cells
        indexedQuery = query
        indexedRanges.clear()
      }
      sourceMatches = []
      sourceTruncated = false
      const found: SearchResult[] = []
      const identity = bodySearchId()
      const geometry = searchLayoutKey()
      for (const cell of cells) {
        // Read one extra occurrence to distinguish an exact count from truncation.
        let ranges = indexedRanges.get(cell.id)
        if (!ranges) {
          ranges = searchRanges(cell.text, query, MAX_SOURCE_SEARCH_RESULTS - sourceMatches.length + 1)
          indexedRanges.set(cell.id, ranges)
        }
        const node = ranges.length ? rowNodes.get(cell.rowId) : undefined
        let visualLine = 0
        let lineStart = 0
        for (const range of ranges) {
          if (sourceMatches.length === MAX_SOURCE_SEARCH_RESULTS) {
            sourceTruncated = true
            break
          }
          const id = `${cell.id}:${range.start}:${range.end}`
          sourceMatches.push({ id, cellId: cell.id, ...range })
          // Wrapped lines never split a grapheme; raw match offsets identify the
          // same visual line. Walk the lines once, not from zero for every match.
          while (visualLine < cell.visualLines.length - 1 && lineStart + cell.visualLines[visualLine]!.length <= range.start) {
            lineStart += cell.visualLines[visualLine++]!.length
          }
          const matchLine = visualLine
          const matchLineStart = lineStart
          found.push({
            id,
            position: node && scroll ? node.y - scroll.content.y + matchLine : 0,
            reveal() {
              if (
                disposed ||
                !bodySearchVisible() ||
                identity !== bodySearchId() ||
                query !== lastSearchQuery ||
                geometry !== searchLayoutKey()
              )
                return
              const generation = cancelScroll()
              setHunk(cell.hunkIndex)
              if (!wrap()) {
                // Only the active result needs horizontal geometry. Reveal the
                // same whole glyph that Hunk paints for a partial-grapheme match.
                const start = cell.graphemes.containing(range.start)!.index
                const last = cell.graphemes.containing(range.end - 1)!
                const end = last.index + last.segment.length
                const column = cell.measureTextWidth(cell.text.slice(matchLineStart, start))
                const endColumn = column + cell.measureTextWidth(cell.text.slice(start, end))
                if (column < offset() || endColumn > offset() + cell.contentWidth) setOffset(column)
              }
              void renderer
                .idle()
                .then(() => {
                  if (
                    disposed ||
                    generation !== searchGeneration ||
                    !bodySearchVisible() ||
                    identity !== bodySearchId() ||
                    geometry !== searchLayoutKey() ||
                    !scroll
                  )
                    return
                  syncCommentSearch()
                  const anchor = rowNodes.get(cell.rowId)
                  if (anchor) scroll.scrollTo(anchor.y - scroll.content.y + matchLine)
                })
                .catch(() => {})
            },
          })
        }
        if (sourceTruncated) break
      }
      for (const { node, results } of comments)
        for (const result of results) {
          found.push({
            ...result,
            id: `comment:${node.id}:${result.id}`,
            position: result.position,
            reveal() {
              if (disposed || node.isDestroyed || !bodySearchVisible() || identity !== bodySearchId() || query !== lastSearchQuery) return
              cancelScroll()
              result.reveal()
            },
          })
        }
      // Source on each side is row-major; cards follow their own source row.
      found.sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
      cachedBody = {
        cells,
        query,
        identity,
        geometry: scene.currentGeometryRevision,
        layout: scene.observedLayoutRevision,
        comments: comments.map((entry) => entry.results),
        results: found,
      }
      return found
    },
    highlight(activeId) {
      const palette = [colors.searchCurrentMatchFg, colors.searchMatchFg, colors.searchCurrentMatchBg, colors.searchMatchBg].join(",")
      if (paintedMatches !== sourceMatches || paintedActive !== activeId || paintedColors !== palette) {
        paintedMatches = sourceMatches
        paintedActive = activeId
        paintedColors = palette
        const ranges: Record<string, HunkDiffSourceHighlight[]> = {}
        for (const match of sourceMatches)
          (ranges[match.cellId] ??= []).push({
            start: match.start,
            end: match.end,
            active: match.id === activeId,
            fg: match.id === activeId ? colors.searchCurrentMatchFg : colors.searchMatchFg,
            bg: match.id === activeId ? colors.searchCurrentMatchBg : colors.searchMatchBg,
          })
        const key = JSON.stringify(ranges)
        if (key !== highlightKey) {
          highlightKey = key
          setSourceHighlights(ranges)
        }
      }
      for (const [node, adapter] of commentSearch) {
        const prefix = `comment:${node.id}:`
        adapter.highlight(activeId?.startsWith(prefix) ? activeId.slice(prefix.length) : undefined)
      }
    },
    clear: clearBodySearch,
    snapshot() {
      syncCommentSearch()
      const restoreComments = [...commentSearch.values()].map((adapter) => adapter.snapshot())
      const identity = bodySearchId()
      const top = scroll?.scrollTop ?? 0
      const pan = offset()
      const selectedHunk = hunk()
      return () => {
        if (disposed || identity !== bodySearchId()) return
        const generation = cancelScroll()
        for (const restore of restoreComments) restore()
        setOffset(pan)
        setHunk(selectedHunk)
        void renderer
          .idle()
          .then(() => {
            if (!disposed && generation === searchGeneration && identity === bodySearchId() && active()) scroll?.scrollTo(top)
          })
          .catch(() => {})
      }
    },
  })

  createEffect(
    on(selected, (file) => {
      setHunk(0)
      setOffset(0)
      if (!streaming() && active() && (!file || pendingLink()?.file?.path !== file.path)) {
        rememberedScroll = 0
        scroll?.scrollTo(0)
        pending = { file, index: null }
      }
    }),
  )

  createEffect(
    on(active, (visible) => {
      if (visible) measure()
      else rememberedScroll = scroll?.scrollTop ?? rememberedScroll
      if (!pendingLink()) pending = visible ? { file: undefined, index: null, scrollTop: rememberedScroll } : undefined
      if (visible) renderer.requestRender()
    }),
  )

  // Only structural changes invalidate posted cards. Highlight, selection and pan
  // updates keep their Markdown tree/adapters alive (including async rendering).
  const cardStructure = createMemo(() => [
    host(),
    visibleFiles(),
    rows(),
    width(),
    wrap(),
    theme(),
    props.threads,
    commentsCollapsed(),
    props.reply,
    props.replies,
    savedDrafts(),
    colors.text,
    colors.muted,
    colors.blue,
    colors.border,
    colors.panel,
    icons().comment,
  ])
  let previousCardStructure: ReturnType<typeof cardStructure> | undefined
  createEffect(() => {
    const container = host()
    const files = visibleFiles()
    const structure = cardStructure()
    const highlights = sourceHighlights()
    const bodyProps = files.map((file) => ({ file, props: { ...sourceProps(file), sourceHighlights: highlights } }))
    untrack(() => {
      if (structure !== previousCardStructure) {
        clearCards()
        composer?.holder.parent?.remove(composer.holder)
        cardsDirty = true
        previousCardStructure = structure
      }
      if (!container) return
      for (const [key, entry] of panes)
        if (!files.some((file) => file.path === key && file === entry.file)) {
          entry.pane?.dispose()
          cards.get(key)?.clear()
          cards.delete(key)
          container.remove(entry.box)
          entry.box.destroyRecursively()
          panes.delete(key)
        }
      for (const { file, props } of bodyProps) {
        let entry = panes.get(file.path)
        if (!entry) {
          const box = new BoxRenderable(renderer, { id: `diff-file:${file.path}`, width: "100%", flexShrink: 0, flexDirection: "column" })
          const header = new BoxRenderable(renderer, {
            id: `diff-file-header:${file.path}`,
            width: "100%",
            height: 1,
            flexShrink: 0,
            flexDirection: "row",
            backgroundColor: colors.header,
          })
          const title = new TextRenderable(renderer, {
            content: file.previousPath ? `${file.previousPath} → ${file.path}` : file.path,
            height: 1,
            flexGrow: 1,
            flexBasis: 0,
            flexShrink: 1,
            minWidth: 0,
            wrapMode: "none",
            truncate: true,
            attributes: TextAttributes.BOLD,
            fg: colors.text,
          })
          const status = new TextRenderable(renderer, { content: "", height: 1, flexShrink: 0, fg: colors.muted })
          const additions = new TextRenderable(renderer, { content: ` +${file.additions}`, height: 1, flexShrink: 0, fg: colors.green })
          const deletions = new TextRenderable(renderer, { content: ` −${file.deletions}`, height: 1, flexShrink: 0, fg: colors.red })
          header.onSizeChange = () => {
            const room = header.width - Bun.stringWidth(`${fileStatusLabel(file)} +${file.additions} −${file.deletions}`)
            title.content = file.previousPath ? fitRename(file.previousPath, file.path, room) : fitDiffPath(file.path, room)
          }
          header.add(title)
          header.add(status)
          header.add(additions)
          header.add(deletions)
          box.add(header)
          if (file.message || !file.body)
            box.add(
              new TextRenderable(renderer, {
                content: file.message ?? "Patch unavailable for this file.",
                width: "100%",
                fg: colors.muted,
              }),
            )
          container.add(box)
          entry = { file, box, header, title, status, additions, deletions }
          panes.set(file.path, entry)
        }
        entry.box.border = file === files[0] ? [] : ["top"]
        entry.box.borderColor = colors.border
        entry.header.backgroundColor = colors.header
        entry.title.fg = colors.text
        entry.status.content = fileStatusLabel(file)
        entry.status.fg = colors.muted
        entry.additions.fg = colors.green
        entry.deletions.fg = colors.red
        if (file.body && !file.message) {
          if (entry.pane) entry.pane.update(props)
          else entry.pane = mountHunk(renderer, entry.box, props, committed)
        }
      }
      // Reorder when filtering changes without recreating retained React portals.
      if (structure !== previousCardStructure || files.some((file, index) => container.getChildren()[index] !== panes.get(file.path)?.box))
        for (const file of files) {
          const box = panes.get(file.path)?.box
          if (box) {
            container.remove(box)
            container.add(box)
          }
        }
      refreshCards()
      placeComposer()
    })
  })

  createEffect(
    on(
      () => [props.target.fileHash, parsed().files, active()] as const,
      ([hash, files, visible], previous) => {
        const link = pendingLink()
        if (link) {
          pending = undefined
          setPath(link.previousPath)
        }
        if (hash !== previous?.[0]) appliedFileHash = undefined
        if (!visible || !hash || hash === appliedFileHash) return
        const file = files.find(({ path }) => createHash("sha256").update(path).digest("hex") === hash)
        if (file) {
          if (!filteredFiles().includes(file)) setFileFilter("")
          revealFile(file, hash)
        }
      },
    ),
  )

  createEffect(
    on(reviewJump, (anchor) => {
      if (!anchor || !props.review) return
      const file = parsed().files.find((file) => file.path === anchor.path)
      if (!file?.body || file.message) return
      if (!filteredFiles().includes(file)) setFileFilter("")
      const row = reviewRows(file.body, currentLayout()).find(
        (row) => (anchor.side === "LEFT" ? row.left : row.right)?.line === anchor.line,
      )
      if (!row) return
      cancelScroll()
      setPath(file.path)
      // Let the selected-file reset run before restoring the requested line.
      queueMicrotask(() => {
        if (disposed || props.review?.jump !== anchor || selected() !== file) return
        setLocation({ anchor, hunk: row.hunk })
        pending = { file, index: row.hunk, anchor }
        setHunk(row.hunk)
        renderer.requestRender()
      })
    }),
  )

  createEffect(
    on(
      () => props.reply,
      (reply) => {
        if (!reply) return
        const file = parsed().files.find((entry) => entry.path === reply.path)
        if (!file) return
        if (!filteredFiles().includes(file)) setFileFilter("")
        if (selected() === file) return
        cancelScroll()
        setPath(file.path)
        if (streaming()) return
        queueMicrotask(() => {
          if (disposed || props.reply !== reply || selected() !== file) return
          const navigation = (pending = { reply })
          void renderer
            .idle()
            .then(() => {
              if (pending !== navigation) return
              pending = undefined
              if (!disposed && interactive() && props.reply === reply && reply.comment.focused)
                scroll?.scrollChildIntoView(`${replyEditorId(reply)}-area`)
            })
            .catch(() => {})
        })
      },
    ),
  )

  createEffect(
    on(
      () => props.replies,
      (replies) => {
        for (const [threadId, composer] of replyComposers) if (replies?.get(threadId) !== composer.reply) closeReplyComposer(threadId)
      },
    ),
  )

  let navigatingToFile = false
  let navigatedScrollTop: number | undefined
  const followScroll = () => {
    if (!scroll || !streaming() || navigatingToFile || !active()) return
    if (scroll.scrollTop === navigatedScrollTop) return
    navigatedScrollTop = undefined
    const files = filteredFiles()
    const top = scroll.viewport.y
    const file = files.findLast((file) => (panes.get(file.path)?.box.y ?? Infinity) <= top + 1) ?? files[0]
    if (file && file.path !== selected()?.path) setPath(file.path)
  }
  onMount(() => {
    scroll?.verticalScrollBar.on("change", followScroll)
    if (!wrapper) return
    class DiffHost extends BoxRenderable {
      protected override onUpdate() {
        revealPending()
      }
    }
    const container = new DiffHost(renderer, { id: "embedded-diff-host", width: "100%", flexDirection: "column", flexShrink: 0 })
    container.onSizeChange = revealPending
    wrapper.add(container)
    setHost(container)
    measure()
  })
  onCleanup(() => {
    disposed = true
    renderer.off(CliRenderEvents.FRAME, finishReveal)
    ++searchGeneration
    for (const adapter of commentSearch.values()) adapter.dispose()
    commentSearch.clear()
    pending = undefined
    scroll?.viewport.off("resize", measure)
    scroll?.verticalScrollBar.off("change", followScroll)
    // Release our additions before React releases its portal and Solid removes the host.
    clearCards()
    closeComposer()
    for (const threadId of [...replyComposers.keys()]) closeReplyComposer(threadId)
    for (const entry of panes.values()) entry.pane?.dispose()
    panes.clear()
    const container = host()
    if (container && !renderer.isDestroyed && !container.isDestroyed) {
      wrapper?.remove(container)
      container.destroyRecursively()
    }
  })

  const jump = (direction: number) => {
    const files = visibleFiles().filter((file) => file.body && !file.message && file.body.metadata.hunks.length)
    if (!files.length) return
    const current = Math.max(
      0,
      files.findIndex((file) => file.path === selected()?.path),
    )
    const count = files[current]!.body!.metadata.hunks.length
    let index = hunk() + direction
    let next = current
    if (index < 0 && current > 0) {
      next--
      index = files[next]!.body!.metadata.hunks.length - 1
    } else if (index >= count && current < files.length - 1) {
      next++
      index = 0
    } else index = Math.max(0, Math.min(count - 1, index))
    const file = files[next]!
    cancelScroll()
    setPath(file.path)
    setHunk(index)
    pending = { file, index }
    renderer.requestRender()
  }
  const scrollBody = (callback: (body: ScrollBoxRenderable) => void) => {
    if (!scroll || filesFocused()) return false
    cancelScroll()
    bodyMouse.onMouseDrag()
    callback(scroll)
  }
  const finishFilter = () => setFilterOpen(false)
  const clearFilter = () => {
    setFileFilter("")
    finishFilter()
  }
  // Like a `/` search draft: Enter/Tab accept and keep the filter, Escape clears it.
  useKeyActions(
    {
      "dialog.close": clearFilter,
      "input.submit": finishFilter,
      "dialog.nextField": finishFilter,
      "dialog.previousField": finishFilter,
    },
    { when: () => interactive() && filterOpen(), priority: 50, modal: true },
  )
  const toggleSidebar = () => {
    const hide = showFiles()
    setFilterOpen(false)
    setSidebarHidden(hide)
    if (hide) setFileFocus(false)
    if (!filesByDefault() && !hide) setNarrowSidebarShown(true)
  }
  const focusFiles = () => {
    setSidebarHidden(false)
    if (!filesByDefault()) setNarrowSidebarShown(true)
    setFileFocus(true)
    setDraftFocused(false)
    props.reply?.comment.onFocusChange(false)
  }
  const navigateFile = (delta: number) => {
    const files = filteredFiles()
    if (!files.length) return
    const index = files.findIndex((file) => file.path === selected()?.path)
    const originalIndex = parsed().files.indexOf(selected()!)
    const next =
      index < 0
        ? delta > 0
          ? (files.find((file) => parsed().files.indexOf(file) > originalIndex) ?? files.at(-1))
          : (files.findLast((file) => parsed().files.indexOf(file) < originalIndex) ?? files[0])
        : files[Math.max(0, Math.min(files.length - 1, index + delta))]
    if (next) revealFile(next)
  }
  const toggleLayout = () => setLayout(currentLayout() === "split" ? "unified" : "split")
  const toggleWrap = () => setWrapOverride(!wrap())
  let contextLocation: ReviewLocation | undefined
  let contextReply: ReturnType<typeof diffReplyLocation>
  // A line inside the selected range comments on the whole range.
  const rangeAt = (hit: ReviewLocation) => {
    const range = location()
    return range &&
      range.hunk === hit.hunk &&
      range.anchor.path === hit.anchor.path &&
      range.anchor.side === hit.anchor.side &&
      hit.anchor.line >= (range.anchor.startLine ?? range.anchor.line) &&
      hit.anchor.line <= range.anchor.line
      ? range
      : hit
  }
  const startDraft = (anchor: ReviewAnchor) => {
    if (!props.review) return
    setDraftFocused(true)
    props.review.onComment(anchor)
  }
  // Hunk's [+] acts on any release. Only a left click (press without drag) adds a note, and that
  // release must not also reselect the line under the button.
  let notePress = false
  function addNote(target: HunkDiffNoteTarget) {
    const file = press?.file
    if (!interactive() || !file || !press) return
    notePress = true
    const hit = rangeAt({
      hunk: target.hunkIndex,
      anchor: { path: file.path, side: target.side === "old" ? "LEFT" : "RIGHT", line: target.line },
    })
    setLocation(hit)
    startDraft(hit.anchor)
  }
  const externalItems = (): ContextMenuItem[] => [{ label: "Open diff on GitHub", run: () => props.onOpenGitHub?.() }]
  const contextMouse = mouseContextMenu(
    (position) => {
      const reply = contextReply
      props.onContextMenu?.(position, [
        ...(reply && props.onReply ? [{ label: "Reply in thread…", run: () => props.onReply?.(reply.threadId, reply.commentId) }] : []),
        ...externalItems(),
        ...(props.review && contextLocation
          ? [
              {
                label: "Add review comment…",
                run: () => {
                  if (contextLocation) startDraft(contextLocation.anchor)
                },
              },
            ]
          : []),
        {
          label: "Change layout",
          run: toggleLayout,
          get disabled() {
            return !renderFile()
          },
        },
        { label: "Toggle files", run: toggleSidebar },
      ])
    },
    interactive,
    () => `${targetKey()}:${contextReply?.threadId ?? ""}:${contextReply?.commentId ?? ""}`,
  )
  const pan = (delta: number) => {
    if (wrap() || !renderFile()) return
    cancelScroll()
    setOffset((value) => Math.max(0, Math.min(maxOffset(), value + delta)))
  }
  const fileAtNode = (target: Renderable | null) => {
    for (let node = target; node && node !== host(); node = node.parent)
      for (const entry of panes.values()) if (node === entry.box) return entry.file
  }
  const clickedHunk = (target: Renderable | null, y: number) => {
    const body = fileAtNode(target)?.body
    if (!body) return
    const header = `diff-hunk:${body.id}:`
    const row = `review-row:diff-row:${body.id}:`
    for (let node = target; node && node !== host(); node = node.parent) {
      if (isCommentCard(node)) return
      if (node.id.startsWith(row) && !isSourceRowY(node, y)) return
      // Hunk 0.24.0 anchors headers and tags flat split/unified rows with their hunk index.
      const raw = node.id.startsWith(header)
        ? node.id.slice(header.length)
        : node.id.startsWith(row)
          ? /^(?:split|unified):(\d+):/.exec(node.id.slice(row.length))?.[1]
          : undefined
      const index = raw === undefined ? NaN : Number(raw)
      if (Number.isInteger(index) && index >= 0 && index < body.metadata.hunks.length) return index
    }
  }
  const clickedLocation = (event: MouseEvent) => {
    if (!interactive() || !props.review) return
    for (let node = event.target; node && node !== host(); node = node.parent) {
      if (isCommentCard(node)) return
      const row = rowMap().get(node.id)
      if (row)
        return isSourceRowY(node, event.y) ? reviewHit(row, currentLayout(), node.width, event.x - node.x, event.y - node.y) : undefined
    }
  }
  const bodyHover = mouseHover(interactive, selected)
  let press: { x: number; y: number; file: DiffFile | undefined } | undefined
  // Observe clicks without preventing native text selection or claiming drags.
  const bodyMouse = {
    ...bodyHover.handlers,
    onMouseDown(event: MouseEvent) {
      notePress = false
      press = interactive() && event.button === MouseButton.LEFT ? { x: event.x, y: event.y, file: fileAtNode(event.target) } : undefined
    },
    onMouseUp(event: MouseEvent) {
      const start = press
      press = undefined
      if (notePress) {
        notePress = false
        return
      }
      if (!interactive() || !start || start.file !== fileAtNode(event.target) || start.x !== event.x || start.y !== event.y) return
      if (start.file) setPath(start.file.path)
      const index = clickedHunk(event.target, event.y)
      if (index !== undefined) setHunk(index)
      const hit = clickedLocation(event)
      setLocation(hit && (event.modifiers.shift ? extendReviewRange(location(), hit) : hit))
    },
    onMouseDrag() {
      press = undefined
      bodyHover.handlers.onMouseDrag()
    },
    onMouseScroll() {
      press = undefined
      bodyHover.handlers.onMouseScroll()
    },
  }
  // Clicking source rows returns keys to the diff; clicking the composer resumes typing.
  const draftClick = (target: Renderable | null) => {
    const container = host()
    for (let node = target; node; node = node.parent) {
      if (node.id === COMPOSER_ID) return true
      if (node === container) return false
    }
  }
  const focusBody = (event: MouseEvent) => {
    if (event.button !== MouseButton.LEFT || !interactive()) return
    setFileFocus(false)
    cancelScroll()
    setFilterOpen(false)
  }
  const bodyWheel = (event: MouseEvent) => {
    contextMouse.onMouseScroll()
    bodyMouse.onMouseScroll()
    if (!interactive()) {
      event.stopPropagation()
      return
    }
    cancelScroll()
    const direction = event.scroll?.direction
    if (direction === "left" || direction === "right" || event.modifiers.shift) {
      event.stopPropagation()
      const sign = direction === "left" || direction === "up" ? -1 : 1
      pan(sign * Math.max(1, Math.round((event.scroll?.delta ?? 1) * 4)))
    }
  }
  createEffect(() => {
    if (!interactive()) {
      setFilterOpen(false)
      bodyMouse.onMouseDrag()
      contextMouse.onMouseDrag()
    }
  })
  useKeyboard(() => {
    contextMouse.onMouseDrag()
    bodyMouse.onMouseDrag()
  })
  useKeyActions(
    {
      "diff.previousFile": () => navigateFile(-1),
      "diff.nextFile": () => navigateFile(1),
      "item.open": () => (props.onOpenGitHub ? props.onOpenGitHub() : false),
      "diff.openViewer": () => props.onOpenExternal?.(),
      "diff.toggleFiles": toggleSidebar,
      "diff.switchFocus": () => (filesFocused() ? setFileFocus(false) : focusFiles()),
      // Reopening edits the retained filter, like `/` reopening its retained query.
      "diff.filterFiles": () => {
        focusFiles()
        setFilterOpen(true)
      },
      // A retained filter clears on Escape before Escape means back, like a retained search.
      "navigation.back": () => {
        if (!fileFilter()) return false
        setFileFilter("")
      },
      "navigation.activate": () => {
        if (!error()) return false
        props.onLoadFiles()
      },
      "diff.toggleLayout": toggleLayout,
      "diff.toggleWrap": toggleWrap,
      "diff.toggleComments": () => {
        setCommentsCollapsed((collapsed) => !collapsed)
      },
      "diff.previousHunk": () => {
        if (!visibleFiles().some((file) => file.body?.metadata.hunks.length && !file.message)) return false
        jump(-1)
      },
      "diff.nextHunk": () => {
        if (!visibleFiles().some((file) => file.body?.metadata.hunks.length && !file.message)) return false
        jump(1)
      },
      "navigation.up": () => scrollBody((body) => body.scrollBy(-1)),
      "navigation.down": () => scrollBody((body) => body.scrollBy(1)),
      "navigation.halfPageUp": () => scrollBody((body) => body.scrollBy(-Math.max(1, Math.floor(body.viewport.height / 2)))),
      "navigation.halfPageDown": () => scrollBody((body) => body.scrollBy(Math.max(1, Math.floor(body.viewport.height / 2)))),
      "navigation.pageUp": () => scrollBody((body) => body.scrollBy(-body.viewport.height)),
      "navigation.pageDown": () => scrollBody((body) => body.scrollBy(body.viewport.height)),
      "navigation.first": () => scrollBody((body) => body.scrollTo(0)),
      "navigation.last": () => scrollBody((body) => body.scrollTo(Math.max(0, body.scrollHeight - body.viewport.height))),
    },
    { when: interactive, priority: 10 },
  )
  useKeyActions(
    {
      "diff.panLeft": () => pan(-4),
      "diff.panRight": () => pan(4),
    },
    { when: () => interactive() && !filesFocused() && Boolean(scroll), priority: 10 },
  )

  return (
    <box
      {...(props.onContextMenu ? contextMouse : {})}
      onMouseDown={(event) => {
        if (interactive()) focusActivityComment(event, "reply-comment", props.reply?.comment)
        if (!props.onContextMenu) return
        if (event.button === MouseButton.RIGHT) {
          contextReply = diffReplyLocation(event.target)
          const hit = clickedLocation(event)
          contextLocation = hit && rangeAt(hit)
          setLocation(contextLocation)
          if (contextLocation) setHunk(contextLocation.hunk)
        }
        contextMouse.onMouseDown(event)
      }}
      onMouseUp={(event) => {
        if (!props.onContextMenu) return
        if (event.button === MouseButton.RIGHT) contextReply = diffReplyLocation(event.target)
        contextMouse.onMouseUp(event)
      }}
      flexGrow={1}
      minHeight={0}
      minWidth={0}
      flexDirection="column"
      backgroundColor={colors.canvas}
    >
      <Show when={!props.hideHeader}>
        <box height={1} flexShrink={0} flexDirection="row" backgroundColor={colors.header} overflow="hidden">
          <text flexShrink={0} maxWidth="50%" height={1} wrapMode="none" truncate fg={colors.blue}>
            {label()}{" "}
          </text>
          <box height={1} flexGrow={1} flexBasis={0} flexShrink={1} minWidth={0}>
            <ListLine fg={colors.text}>
              {(width) => {
                const file = selected()
                if (!file) return "Diff"
                return file.previousPath ? fitRename(file.previousPath, file.path, width) : fitDiffPath(file.path, width)
              }}
            </ListLine>
          </box>
          <Show when={selected()}>
            <text flexShrink={0} fg={colors.green}>
              {" "}
              +{selected()?.additions ?? 0}
            </text>
            <text flexShrink={0} fg={colors.red}>
              {" "}
              −{selected()?.deletions ?? 0}
            </text>
          </Show>
        </box>
      </Show>
      <Show when={error()}>
        <text width="100%" flexShrink={0} fg={colors.red}>
          {error()}
        </text>
      </Show>
      <Show when={parsed().notice}>
        <text width="100%" flexShrink={0} fg={colors.muted}>
          {parsed().notice}
        </text>
      </Show>
      <Show when={!streaming() && filteredFiles().length > 0}>
        <text width="100%" flexShrink={0} fg={colors.muted}>
          Large diff — single-file view (stream limit: 50 files / 2,000 source lines). Filter files to stream a smaller set.
        </text>
      </Show>
      <box flexGrow={1} minHeight={0} minWidth={0} flexDirection="row">
        <box
          id="diff-files-pane"
          visible={showFiles()}
          width={narrow() ? Math.min(24, Math.max(8, Math.floor(dimensions().width * 0.4))) : 30}
          flexShrink={0}
          minHeight={0}
          minWidth={0}
          flexDirection="column"
          onMouseDown={(event) => {
            if (event.button !== MouseButton.LEFT || !interactive()) return
            focusFiles()
            if (!filterOpen()) event.preventDefault()
          }}
        >
          <text height={1} fg={filesFocused() ? colors.blue : colors.muted}>
            Files{loadingFiles() ? fileLoadingDots() : ""}
            {props.resource.value !== undefined && !parsed().error
              ? ` (${fileFilter().trim() ? `${filteredFiles().length}/` : ""}${parsed().files.length})`
              : ""}
          </text>
          <SelectableList
            items={filteredFiles()}
            itemKey={(file) => file.path}
            selectedItemKey={selected()?.path}
            resetKey={`${diffSearchId()}:files`}
            active={interactive() && filesFocused()}
            mouseActive={interactive() && showFiles() && !error()}
            onMouseFocus={(event) => {
              contextMouse.onMouseDrag()
              if (event.type === "down" && event.button === MouseButton.LEFT) focusFiles()
            }}
            showScrollbar={props.showScrollbar}
            rowHeight={1}
            empty={props.resource.status === "ready" && !error() ? (fileFilter().trim() ? "No matching files." : "No changed files.") : ""}
            onContextMenu={(file, position) => {
              setPath(file.path)
              setLocation(undefined)
              props.onContextMenu?.(position, [
                ...externalItems(),
                { label: "Change layout", run: toggleLayout },
                { label: "Toggle files", run: toggleSidebar },
              ])
            }}
            onSelect={revealFile}
          >
            {(file) => (
              <box flexGrow={1} flexBasis={0} minWidth={0}>
                <ListLine fg={colors.text}>{(width) => highlightPath(fitDiffPath(file().path, width))}</ListLine>
              </box>
            )}
          </SelectableList>
        </box>
        <box
          id="diff-content-pane"
          {...bodyMouse}
          onMouseDown={(event) => {
            if (event.button !== MouseButton.LEFT) {
              bodyMouse.onMouseDrag()
              return
            }
            bodyMouse.onMouseDown(event)
            focusBody(event)
            const inDraft = draftClick(event.target)
            if (interactive() && inDraft !== undefined) setDraftFocused(inDraft)
          }}
          onMouseUp={(event) => {
            if (event.button === MouseButton.LEFT) bodyMouse.onMouseUp(event)
          }}
          border={["left"]}
          borderColor={colors.border}
          flexGrow={1}
          minHeight={0}
          minWidth={0}
          flexDirection="column"
        >
          <scrollbox
            focusable={false}
            onMouseScroll={(event) => {
              contextMouse.onMouseScroll()
              cancelScroll()
              event.stopPropagation()
            }}
            viewportOptions={{ onMouseScroll: bodyWheel }}
            scrollbarOptions={{
              onMouseScroll: bodyWheel,
              trackOptions: {
                onMouse: (event) => {
                  if (event.type === "down") focusBody(event)
                },
              },
            }}
            id="diff-body-scroll"
            ref={(value) => {
              scroll = value
              bindScrollbar(value)
              value.viewport.on("resize", measure)
              measure()
            }}
            flexGrow={1}
            minHeight={0}
            minWidth={0}
            scrollY
            scrollX={false}
          >
            <Show when={active() && !showFiles() && loadingFiles() && props.resource.value === undefined}>
              <LoadingText text="Loading diff…" />
            </Show>
            <Show when={!filteredFiles().length && props.resource.status === "ready" && !error() && !filterQuery()}>
              <text fg={colors.muted}>No changed files.</text>
            </Show>
            <box
              ref={(value) => {
                wrapper = value
              }}
              width="100%"
              minWidth={0}
              flexShrink={0}
              flexDirection="column"
            >
              <For each={markers()}>
                {(marker) => (
                  <text
                    position="absolute"
                    top={marker.y}
                    left={marker.x}
                    width={1}
                    height={1}
                    zIndex={1}
                    selectable={false}
                    fg={colors.blue}
                    {...pendingMouse}
                  >
                    *
                  </text>
                )}
              </For>
            </box>
          </scrollbox>
        </box>
      </box>
    </box>
  )
}
