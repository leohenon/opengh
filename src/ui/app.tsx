import type { ScrollBoxRenderable } from "@opentui/core"
import type { ConversationLoadOptions, RepositoryScope, RepositorySession } from "../repository-session"
import { useRenderer, useTerminalDimensions } from "@opentui/solid"
import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack } from "solid-js"
import { DiffViewerSetupRequiredError, openExternalDiff } from "../external-actions"
import { DiffViewerSetupDialog } from "./components/diff-viewer-setup"
import { defaultConfig, type Config } from "../config"
import type { HintEntry } from "../keybindings"
import { KeybindingsBoundary, useKeyActions, useKeybindings } from "./keybindings"
import {
  cloneCommand,
  cloneDestination,
  matchesLocalRepository,
  pushableToOrigin,
  pushCommand,
  pushCommandLine,
  type BranchUpstream,
  type LocalRepository,
  type MergeCheck,
  type MergeSide,
  type CommandSpec,
  type CommandTask,
} from "../command-actions"
import { CommandDialog, type CommandAction } from "./components/command-dialog"
import type {
  AssignableUser,
  IssueReference,
  CommitDetail,
  DiffContent,
  DiffTarget,
  IssueActionKind,
  IssueActionParent,
  IssueActionResult,
  IssueDetail,
  IssueEditTarget,
  CommentEditTarget,
  IssueTemplate,
  Paginated,
  PullContext,
  ListState,
  NewPull,
  PullBranchComparison,
  PullRepositories,
  PullRepository,
  PullRequestTemplate,
  PullMergeDraft,
  PullMergeMessage,
  PullMergeMethod,
  PullRequestDetail,
  PullReviewThread,
  ReactionKind,
  ReactionState,
  ReactionTarget,
  RepositoryDocument,
} from "../models"
import {
  atRepositoryEntry,
  back,
  diffLocation,
  navigate,
  openDetail,
  openDiff,
  sameDiff,
  openPage,
  type DetailTarget,
  type InitialNavigation,
  type NavigationState,
  type Page,
} from "../navigation"
import type {
  CommitDetailState,
  RunDetailState,
  DiffState,
  IssueDetailState,
  IssueActionState,
  ReactionActionState,
  PullDetailState,
  FilterKind,
  RepositoryData,
  RepositoryOperations,
  RepositoryResource,
  ResourceState,
} from "../repository-state"
import { reactionKey } from "../reactions"
import { ReactionPicker, type ReactionMessage } from "./components/reaction-picker"
import type { ReactionControls } from "./components/reactions"
import { BranchPicker } from "./components/branch-picker"
import { FilterBar } from "./components/filter-bar"
import { Header, ReviewHeader } from "./components/header"
import { RepositoryActions } from "./components/repository-actions"
import { ContextMenu, type ContextMenuItem } from "./components/context-menu"
import { mouseContextMenu, type MousePosition } from "./mouse"
import { IssueReferencesPicker } from "./components/issue-references-picker"
import type { InlineCommentInput, PostedInlineComment, PullReviewSession, ReviewAnchor, ReviewEligibility } from "../review-types"
import { InlineCommentUncertainError } from "../inline-comments"
import { GitHubRequestNotSentError } from "../github/errors"
import { ReviewReplyUncertainError } from "../github/review-replies"
import { createInlineDrafts, inlineDraftKey, type InlineDrafts } from "../inline-drafts"
import { createComposeDrafts, type ComposeDraft, type ComposeDrafts } from "../compose-drafts"
import { createReplyDrafts, type ReplyDraftKey, type ReplyDrafts } from "../reply-drafts"
import { CommentConfirmDialog, InlineCommentConfirmDialog, InlineCommentRetryDialog } from "./components/inline-comment-retry"
import { SearchablePicker } from "./components/searchable-picker"
import { PullReviewDialog, ReviewCommentDialog, ReviewEditor } from "./components/pull-review-dialog"
import { IssueActionDialog, IssueActionsMenu } from "./components/issue-actions"
import { IssueAssigneesPicker } from "./components/issue-assignees-picker"
import type { ActivityComment, ThreadReplyEditor } from "./components/activity-comment-composer"
import { relativeTime } from "./format"
import { gitHubMarkdownPreview } from "./github-markdown"
import { PullMergeDialog } from "./components/pull-merge-dialog"
import { PullDraftDialog } from "./components/pull-draft-dialog"
import { ComposeDialog } from "./components/compose-dialog"
import { NewIssueDialog } from "./components/new-issue-dialog"
import { TemplatePicker } from "./components/template-picker"
import { NewPullDialog, pullHeadRef, type PullPush, type PullSides } from "./components/new-pull-dialog"
import { pullMergeBlocker } from "../pull-merge"
import { Help } from "./components/help"
import { LoadingText } from "./components/loading-text"
import { Settings } from "./components/settings"
import { StatusBar, type StatusKind } from "./components/status-bar"
import type { UpdateNotice } from "../update-check"
import { copyText } from "./clipboard"
import { Toast } from "./components/toast"
import { ActionsScreen, filterRuns } from "./pages/actions"
import { codeUrl, type CodeExplorer, type TreeEntry } from "../code-explorer"
import { CodeScreen } from "./pages/code"
import { CommitsScreen } from "./pages/commits"
import { IssueScreen } from "./pages/issue"
import { PullScreen } from "./pages/pull"
import { RunScreen } from "./pages/run"
import { CommitScreen } from "./pages/commit"
import { DiffScreen } from "./pages/diff"
import { OverviewScreen } from "./pages/overview"
import { WorkScreen } from "./pages/work"
import { SwitchRepositoryScreen } from "./pages/switch-repository"
import { tabs } from "./tabs"
import { referencedItems } from "./issue-references"
import { useTheme } from "./theme"
import { IconProvider } from "./icon-style"
import { MotionProvider } from "./motion"
import { MarkdownProvider } from "./markdown-preferences"
import { MentionProvider, type MentionSearch } from "./mentions"
import { HyperlinkProvider, HyperlinkSurface } from "./hyperlinks"
import { openingInBrowser, resolveLinkTarget, TAGS_NOT_SUPPORTED, unsupportedPageTitle } from "../link-target"
import type { LaunchLocation } from "../launch-target"
import { overviewDocumentLink } from "../overview-document-link"
import type { MarkdownAnchorRequest } from "./markdown-anchors"
import { SearchProvider } from "./search-context"
import { StatusPromptBar, StatusPromptProvider } from "./status-prompt"
import { RetainedPane } from "./components/retained-pane"
import { SearchSurface } from "./components/search-surface"

type Overlay =
  | "context-menu"
  | "repository-actions"
  | "reactions"
  | "help"
  | "branch-picker"
  | "settings"
  | "issue-references"
  | "edit-text"
  | "issue-actions"
  | "issue-action"
  | "pull-merge"
  | "pull-draft"
  | "pull-review"
  | "review-comment"
  | "edit-comment"
  | "edit-comment-picker"
  | "reply-picker"
  | "review-reply"
  | "reply-confirm"
  | "inline-confirm"
  | "inline-retry"
  | "command"
  | "switch-repo"
  | "diff-viewer-setup"
  | "new-issue"
  | "new-issue-templates"
  | "new-pull-templates"
  | "new-pull"
const REPLY_PICKER_ROW_HEIGHT = 2

type ToastState = {
  id: number
  title: string
  message: string
  duration?: number
  tone?: "error" | "success" | "info"
  whenMuted?: "status"
  retry?: boolean
}
type ConversationCommentTarget = { repository: string; number: number; parent?: IssueActionParent }
const conversationCommentKey = (target: ConversationCommentTarget) =>
  JSON.stringify([target.repository, target.parent ?? "issue", target.number])

export type AppProps = {
  updateNotice?: UpdateNotice
  data: RepositoryData | (() => RepositoryData)
  operations: RepositoryOperations | (() => RepositoryOperations)
  repositoryStar?: RepositorySession["star"]
  config?: Config
  configSaving?: boolean
  configError?: string
  onConfigChange?: (config: Config) => Promise<void>
  cwd?: string
  localRepository?: LocalRepository
  onRunCommand?: (spec: CommandSpec, output: (chunk: string) => void, signal: AbortSignal) => Promise<CommandTask>
  onCommandCaptureCancel?: (cancel: (() => void) | undefined) => void
  focus?: boolean
  onOpenFullApp?: () => void
  onVisibleScope?: (scope: RepositoryScope) => void
  onEnsureResources?: (scope: RepositoryScope) => void
  initialPage?: Page
  initialNavigation?: InitialNavigation
  initialState?: NavigationState
  resume?: boolean
  onNavigationChange?: (state: NavigationState) => void
  onShortcutTipShown?: () => void
  repositoryEntry?: NavigationState
  onReturnToRepository?: () => void
  onOpenLocation?: (repository: string, initial: InitialNavigation, origin: NavigationState, entry?: NavigationState) => void
  onResolveIssueKind?: (repository: string, number: number) => Promise<"issue" | "pull">
  onResolveBranch?: (repository: string, branch: string) => Promise<string | undefined>
  onResolveCommit?: (repository: string, ref: string) => Promise<string | undefined>
  onResolveTag?: (repository: string, name: string) => Promise<boolean>
  onOpenLink?: (location: LaunchLocation) => void
  onOpenUrl?: (url: string) => Promise<void>
  onPageChange?: (page: Page) => void
  tabBarHidden?: boolean
  onToggleTabBar?: () => void
  onQuit?: () => void
  onRefresh?: () => void
  recentRepositories?: readonly string[]
  onRefreshRecentRepositories?: () => Promise<void>
  onSwitchRepository?: (repository: string) => void
  onInbox?: (state: NavigationState, entry?: NavigationState) => void
  onOpenReference?: (repository: string, detail: DetailTarget) => void
  onOpenDocument?: (source: RepositoryDocument) => string | undefined
  onRetryResource?: (resource: RepositoryResource) => void
  canSwitchBranch?: boolean
  code?: CodeExplorer
  onBranchChange?: (branch: string) => void
  onSelectBranch?: (branch: string) => void
  onLoadMoreBranches?: () => Promise<void>
  onLoadMoreCommits?: () => Promise<void>
  diffs?: Partial<Record<DiffTarget["kind"], DiffState>>
  onLoadDiff?: (target: DiffTarget, filesOnly?: boolean, options?: { force?: boolean }) => Promise<void>
  onCloseDiff?: (target?: DiffTarget) => void
  runDetail?: RunDetailState
  onLoadRun?: (id: number, options?: { force?: boolean }) => Promise<void>
  onLoadMoreRunJobs?: () => Promise<void>
  onCloseRun?: () => void
  commitDetail?: CommitDetailState
  onLoadCommit?: (sha: string, options?: { force?: boolean }) => Promise<void>
  onLoadMoreCommitFiles?: () => Promise<void>
  onCloseCommit?: () => void
  getReactionAction?: (target: ReactionTarget) => ReactionActionState
  onAddReaction?: (target: ReactionTarget, kind: ReactionKind) => Promise<ReactionState>
  onRemoveReaction?: (target: ReactionTarget, kind: ReactionKind) => Promise<ReactionState>
  issueDetail?: IssueDetailState
  onLoadIssue?: (number: number, options?: ConversationLoadOptions) => Promise<void>
  onLoadMoreIssueComments?: (options?: Pick<ConversationLoadOptions, "reconcileComments">) => Promise<void>
  onRetryIssueReferences?: () => Promise<void>
  onCloseIssue?: () => void
  getCommentDraft?: (number: number, parent?: IssueActionParent) => string
  getIssueAction?: (number: number, parent?: IssueActionParent) => IssueActionState
  assignableUsers?: ResourceState<Paginated<AssignableUser>>
  onLoadAssignableUsers?: () => Promise<void>
  onReloadAssignableUsers?: () => Promise<void>
  onSearchMentionUsers?: MentionSearch
  onPrepareIssueAction?: (number: number, kind: IssueActionKind, parent?: IssueActionParent) => void
  onIssueDraftChange?: (
    number: number,
    draft: Partial<Pick<IssueActionState, "body" | "reason" | "duplicateTarget" | "selectedAssignees">>,
    parent?: IssueActionParent,
  ) => void
  onDiscardIssueDraft?: (number: number, parent?: IssueActionParent) => void
  onSubmitIssueAction?: (number: number, kind: IssueActionKind, parent?: IssueActionParent) => Promise<IssueActionResult>
  reviews?: PullReviewSession
  inlineDrafts?: InlineDrafts
  newIssueDrafts?: ComposeDrafts
  newPullDrafts?: ComposeDrafts
  replyDrafts?: ReplyDrafts
  onPostInlineComment?: (input: InlineCommentInput, options?: { retryUnconfirmed?: boolean }) => Promise<PostedInlineComment>
  onMergePull?: (number: number, method: PullMergeMethod, expectedHeadSha: string, message?: PullMergeMessage) => Promise<PullRequestDetail>
  onLoadPullMergeMessage?: (number: number, expectedHeadSha: string) => Promise<PullMergeDraft>
  onUpdatePullDraft?: (number: number, draft: boolean) => Promise<PullRequestDetail>
  onEditIssueText?: (target: IssueEditTarget, draft: ComposeDraft) => Promise<void>
  onEditComment?: (target: CommentEditTarget, body: string) => Promise<void>
  onCreateIssue?: (title: string, body: string) => Promise<IssueDetail>
  onLoadIssueTemplates?: () => Promise<IssueTemplate[]>
  onComparePull?: (repository: PullRepository, base: string, head: string) => Promise<PullBranchComparison>
  onCreatePull?: (repository: PullRepository, pull: NewPull) => Promise<PullRequestDetail>
  onLoadPullRepositories?: () => Promise<PullRepositories>
  onLoadPullTemplates?: (repository: PullRepository) => Promise<PullRequestTemplate[]>
  onLoadPullBranches?: (repository: PullRepository, page: number) => Promise<{ items: string[]; hasMore: boolean }>
  onLoadLocalBranch?: () => Promise<string | undefined>
  onLoadBranchUpstream?: (branch: string) => Promise<BranchUpstream | undefined>
  onCheckMerge?: (base: MergeSide, head: MergeSide) => Promise<MergeCheck>
  pullDetail?: PullDetailState
  onLoadPull?: (number: number, options?: ConversationLoadOptions) => Promise<PullContext | void>
  onLoadMorePullComments?: (options?: Pick<ConversationLoadOptions, "reconcileComments">) => Promise<void>
  onRetryPullReferences?: () => Promise<void>
  onRetryPullCommits?: () => Promise<void>
  onRetryPullContext?: () => Promise<PullContext | void>
  onPostReviewReply?: (number: number, threadId: string, body: string) => Promise<void>
  onClosePull?: () => void
  onInvalidatePull?: (repository: string, number: number) => void
  onOpenInBrowser?: (target?: string | number, repository?: string, view?: "diff") => Promise<void>
  onCopyToClipboard?: (value: string) => Promise<boolean>
  onLoadMoreRuns?: () => Promise<void>
  onWorkFindChange?: (kind: FilterKind, query: string) => void
  onLoadMoreIssues?: (state: ListState) => Promise<void>
  onLoadMorePulls?: (state: ListState) => Promise<void>
}

export function App(props: AppProps) {
  return (
    <KeybindingsBoundary overrides={props.config?.keybindings}>
      <AppContent {...props} />
    </KeybindingsBoundary>
  )
}

function AppContent(props: AppProps) {
  const renderer = useRenderer()
  // OpenTUI installs a renderer selection listener for every scrollbox. Retained
  // tabs, detail panes and popup lists can legitimately exceed Node's default 10.
  const listenerLimit = renderer.getMaxListeners()
  const appListenerLimit = Math.max(listenerLimit, 32)
  if (listenerLimit > 0) renderer.setMaxListeners(appListenerLimit)
  onCleanup(() => {
    if (listenerLimit > 0 && renderer.getMaxListeners() === appListenerLimit) renderer.setMaxListeners(listenerLimit)
  })
  const { colors } = useTheme()
  const dimensions = useTerminalDimensions()
  // Startup intent and preferences are sampled once; later writes must not navigate.
  const focusLaunch = props.focus ?? false
  const [focus, setFocus] = createSignal(focusLaunch)
  const openFullApp = () => {
    if (!focus()) return false
    setFocus(false)
    props.onOpenFullApp?.()
    props.onPageChange?.(page())
  }
  const initialNavigation = props.initialNavigation
  const initialDetail = initialNavigation?.detail
  const homePage: Page = props.code ? "code" : "overview"
  const resolvePage = (page: Page) => (page === "overview" ? homePage : page)
  const initialPage = resolvePage(initialNavigation?.page ?? props.initialPage ?? homePage)
  const requestedActions =
    props.initialState?.page === "actions" ||
    !!props.initialState?.details?.actions ||
    initialNavigation?.page === "actions" ||
    initialDetail?.kind === "run"
  const [initialPagePending, setInitialPagePending] = createSignal(
    !focus() && !props.initialState && !initialNavigation && initialPage === "actions",
  )
  const initialState: NavigationState = { page: initialPagePending() ? homePage : initialPage }
  let startingState = props.initialState ?? (initialDetail ? openDetail(initialState, initialDetail) : initialState)
  if (startingState.page !== resolvePage(startingState.page)) startingState = { ...startingState, page: resolvePage(startingState.page) }
  if (initialNavigation?.diff) startingState = openDiff(startingState, initialNavigation.diff)
  const repositoryEntry = props.repositoryEntry ?? startingState
  const [navigation, setNavigation] = createSignal<NavigationState>(startingState)
  onMount(() => {
    if (initialNavigation || props.initialState) props.onPageChange?.(navigation().page)
    for (const [owner, detail] of Object.entries(startingState.details ?? {})) {
      if (focus() && owner !== startingState.page) continue
      if (detail.kind === "commit") void props.onLoadCommit?.(detail.sha)
      if (detail.kind === "issue") void props.onLoadIssue?.(detail.number)
      if (detail.kind === "pull") void props.onLoadPull?.(detail.number)
      if (detail.kind === "run") void props.onLoadRun?.(detail.id)
    }
    for (const [owner, target] of Object.entries(startingState.diffs ?? {})) {
      if (focus() && owner !== startingState.page) continue
      if (owner === startingState.page) loadDiff(target)
      else void props.onLoadDiff?.(target)
    }
  })
  const [issueState, setIssueState] = createSignal<ListState>("open")
  const [issueRefresh, setIssueRefresh] = createSignal<{ number: number }>()
  const [pullState, setPullState] = createSignal<ListState>("open")
  const [pullRefresh, setPullRefresh] = createSignal<{ number: number }>()
  const [timelineCollapsed, setTimelineCollapsed] = createSignal(false)
  const [documentAnchor, setDocumentAnchor] = createSignal<MarkdownAnchorRequest>()
  const overviewDocument = () => navigation().document
  const setOverviewDocument = (document: string | undefined) => setNavigation((state) => ({ ...state, document }))
  const [diffTotals, setDiffTotals] = createSignal<Partial<Record<Page, { target: DiffTarget; additions: number; deletions: number }>>>({})
  const [diffPaths, setDiffPaths] = createSignal<Partial<Record<Page, { target: DiffTarget; paths: ReadonlySet<string> }>>>({})
  const [diffCommentsCollapsed, setDiffCommentsCollapsed] = createSignal<Partial<Record<Page, boolean>>>({})
  const [overlay, setOverlay] = createSignal<Overlay>()
  const [toast, setToastState] = createSignal<ToastState & { navigation: NavigationState }>()
  const setToast = (notice: ToastState | undefined) => setToastState(notice && { ...notice, navigation: untrack(navigation) })
  const [commandAction, setCommandAction] = createSignal<CommandAction>()
  const [issueAction, setIssueAction] = createSignal<{ number: number; kind: IssueActionKind; parent?: IssueActionParent }>()
  const [conversationComment, setConversationComment] = createSignal<ConversationCommentTarget>()
  const [conversationCommentOpen, setConversationCommentOpen] = createSignal(false)
  const [conversationCommentFocused, setConversationCommentFocused] = createSignal(false)
  const [readingRun, setReadingRun] = createSignal(false)
  const [conversationCommentHint, setConversationCommentHint] = createSignal<string>()
  const [localCommentDrafts, setLocalCommentDrafts] = createSignal(new Map<string, string>())
  const [commentConfirmOnly, setCommentConfirmOnly] = createSignal(false)
  const [pendingIssueActions, setPendingIssueActions] = createSignal<
    Array<NonNullable<ReturnType<typeof issueAction>> & { repository: string }>
  >([])
  const [reviewTarget, setReviewTarget] = createSignal<{ repository: string; number: number }>()
  const [inlineContext, setInlineContext] = createSignal<Omit<InlineCommentInput, "body">>()
  const inlineDraftStore = props.inlineDrafts ?? createInlineDrafts({ storage: false })
  const inlineDrafts = inlineDraftStore.drafts
  const saveInlineDraft = (context: Omit<InlineCommentInput, "body">, body: string) => inlineDraftStore.set(context, body)
  // The inline composer for inlineContext stays open until posted or cancelled.
  const [inlineDraftOpen, setInlineDraftOpen] = createSignal(false)
  const [inlineDraftFocused, setInlineDraftFocused] = createSignal<Partial<Record<Page, boolean>>>({})
  const [inlineConfirm, setInlineConfirm] = createSignal<InlineCommentInput>()
  const postingInline = () =>
    inlineDraftStore.posting().find((input) => input.repository.toLowerCase() === data().repo.nameWithOwner.toLowerCase())
  const [inlineRetry, setInlineRetry] = createSignal<InlineCommentInput>()
  const [postedInlineThreads, setPostedInlineThreads] = createSignal<
    Array<{ repository: string; number: number; headSha: string; thread: PullReviewThread }>
  >([])
  const [reviewJump, setReviewJump] = createSignal<ReviewAnchor & { id: number }>()
  const [reviewSubmitting, setReviewSubmitting] = createSignal<{ repository: string; number: number }>()
  let reviewJumpId = 0
  const [mergeTarget, setMergeTarget] = createSignal<{ repository: string; number: number; headSha: string }>()
  const [pendingMerges, setPendingMerges] = createSignal<Array<{ repository: string; number: number }>>([])
  const [draftTarget, setDraftTarget] = createSignal<{ repository: string; number: number; draft: boolean }>()
  const [pendingDraftUpdates, setPendingDraftUpdates] = createSignal<Array<NonNullable<ReturnType<typeof draftTarget>>>>([])
  const [issueActionHint, setIssueActionHint] = createSignal<string>()
  const [reviewEditorFullscreen, setReviewEditorFullscreen] = createSignal(false)
  const [issueEditorFullscreen, setIssueEditorFullscreen] = createSignal(false)
  const fullscreenEditorOpen = () =>
    overlay() === "review-reply" ||
    overlay() === "review-comment" ||
    (overlay() === "pull-review" && reviewEditorFullscreen()) ||
    (overlay() === "issue-action" && issueEditorFullscreen())
  const [commandHint, setCommandHint] = createSignal<string>()
  const [settingsHint, setSettingsHint] = createSignal<string>()
  const [revealActivity, setRevealActivity] = createSignal<{ number: number; id: number; parent?: IssueActionParent }>()
  let revealCommentRequest = 0
  const [revealComment, setRevealComment] = createSignal<{ parent: "issue" | "pull"; number: number; id: number; request: number }>()
  const emptyIssueAction: IssueActionState = { body: "", reason: "completed", operation: { status: "idle" } }
  let revealId = 0
  const canClone = () =>
    Boolean(props.onRunCommand && props.cwd && !matchesLocalRepository(props.localRepository, data().repo.nameWithOwner))
  const openCommand = (action: CommandAction) => {
    setCommandAction(action)
    setOverlay("command")
  }
  let toastId = 0
  let disposed = false
  let overviewScroll: ScrollBoxRenderable | undefined
  let defaultStateRepository: string | undefined
  let issueDefaultResolved = false
  let pullDefaultResolved = false

  const config = () => props.config ?? defaultConfig
  const data = () => (typeof props.data === "function" ? props.data() : props.data)
  const operations = () => (typeof props.operations === "function" ? props.operations() : props.operations)
  const page = createMemo(() => resolvePage(navigation().page))
  const codeState = () => props.code?.state()
  const [codePane, setCodePane] = createSignal<"files" | "preview">("preview")
  const codeOverview = () => page() === "code" && !codeState()?.file
  const codeHasPreview = () => codeOverview() || !!codeState()?.file
  const codeFilesFocused = () => !codeHasPreview() || codePane() === "files"
  const [codeSidebarHidden, setCodeSidebarHidden] = createSignal(false)
  const codeWide = () => dimensions().width >= 72
  const codeSidebarVisible = () => codeFilesFocused() || (codeWide() && !codeSidebarHidden())
  const canSwitchCodeFocus = () => codeHasPreview() && (!codeWide() || codeSidebarVisible())
  const readingOverview = () => page() === "overview" || (codeOverview() && !codeFilesFocused())
  const codeBack = () =>
    page() === "code" &&
    Boolean(
      codeState()?.file ||
      codeState()?.selected?.includes("/") ||
      codeState()?.expanded.has(codeState()?.selected ?? "") ||
      !codeFilesFocused(),
    )
  createEffect(() => {
    const { repo, currentBranch } = data()
    if (page() === "code") void props.code?.ensure(repo, currentBranch)
    else props.code?.discardIfChanged(repo, currentBranch)
  })
  const [restoringCodeFile, setRestoringCodeFile] = createSignal(
    props.resume && startingState.page === "code" ? startingState.codeFile : undefined,
  )
  const branch = createMemo(() => data().currentBranch)
  let openingCodeFile = false
  createEffect(
    on([page, branch, () => codeState()?.directory, restoringCodeFile], ([tab, branch, directory, file]) => {
      if (!file) return
      if (tab !== "code" || !props.code || branch !== file.branch || directory?.status === "error") {
        setRestoringCodeFile(undefined)
      } else if (!openingCodeFile && directory?.status === "ready") {
        openingCodeFile = true
        void props.code
          .restoreFile(file.path, () => !disposed && restoringCodeFile() === file)
          .then(() => {
            if (!disposed) setRestoringCodeFile(undefined)
          })
      }
    }),
  )
  const codeFilePath = createMemo(() => codeState()?.file?.entry.path)
  const codeFileLocation = createMemo(() => {
    if (page() !== "code") return
    const path = codeFilePath()
    return path ? { path, branch: branch() } : restoringCodeFile()
  })
  createEffect(
    on([navigation, initialPagePending, codeFileLocation], ([state, pending, codeFile]) => {
      if (!pending) props.onNavigationChange?.(state.page === "code" ? { ...state, codeFile } : state)
    }),
  )
  const diffTarget = () => navigation().diffs?.[page()]
  const configuredDiffLayout = () => {
    const layout = config().diffLayout
    return layout === "auto" ? undefined : layout
  }
  const visibleScope = createMemo<RepositoryScope>(() => {
    if (initialPagePending()) return initialPage
    const current = navigation()
    return current.details?.[current.page] || current.diffs?.[current.page] ? "detail" : resolvePage(current.page)
  })
  createEffect(() => {
    props.onVisibleScope?.(visibleScope())
  })
  createEffect(() => {
    const scope = focus() ? visibleScope() : "full"
    // Retry an ensure deferred during metadata revalidation.
    if (operations().refresh.status !== "loading") props.onEnsureResources?.(scope)
  })
  const mountList = (target: Page) => !focus() || (page() === target && !navigation().details?.[target] && !diffTarget())
  const mountDetail = (target: Page) => !focus() || (page() === target && !diffTarget())
  const resourceForDiff = (target?: DiffTarget): ResourceState<DiffContent> => {
    const loaded = target && props.diffs?.[target.kind]
    return target && loaded && sameDiff(loaded.target, target) ? loaded.resource : { status: "loading", phase: "load" }
  }
  const diffResource = createMemo(() => resourceForDiff(diffTarget()))
  const loadDiff = (target: DiffTarget) => {
    void props.onLoadDiff?.(target)
    if (target.kind === "pull" && (props.pullDetail?.number !== target.number || props.pullDetail.context.status === "error"))
      void props.onLoadPull?.(target.number)
    if (target.kind === "pull" && props.reviews && props.reviews.state().status !== "submitting")
      void props.reviews.open(data().repo.nameWithOwner, target.number).catch((error) => {
        if (!disposed && !renderer.isDestroyed) setToast({ id: ++toastId, title: "Review unavailable", message: String(error) })
      })
  }
  const viewDiff = (target: DiffTarget) => {
    setNavigation((state) => openDiff(state, target))
    loadDiff(target)
  }
  const openCommit = (sha: string) => {
    setNavigation((state) => openDetail(state, { kind: "commit", sha }))
    void props.onLoadCommit?.(sha)
  }
  const openIssue = (number: number) => {
    setNavigation((state) => openDetail(state, { kind: "issue", number }))
    void props.onLoadIssue?.(number)
  }
  const openPull = (number: number) => {
    setNavigation((state) => openDetail(state, { kind: "pull", number }))
    void props.onLoadPull?.(number)
  }
  const openReference = (reference: IssueReference) => {
    setOverlay()
    const detail: DetailTarget =
      reference.kind === "commit" ? { kind: "commit", sha: reference.sha } : { kind: reference.kind, number: reference.number }
    if (reference.repository.toLowerCase() !== data().repo.nameWithOwner.toLowerCase()) {
      if (props.onOpenLocation)
        props.onOpenLocation(reference.repository, { detail }, navigation(), props.onReturnToRepository ? repositoryEntry : undefined)
      else props.onOpenReference?.(reference.repository, detail)
      return
    }
    if (detail.kind === "commit") openCommit(detail.sha)
    else if (detail.kind === "pull") openPull(detail.number)
    else if (detail.kind === "issue") openIssue(detail.number)
  }
  const openRun = (id: number) => {
    setNavigation((state) => openDetail(state, { kind: "run", id }))
    void props.onLoadRun?.(id)
  }
  const [newPullReturn, setNewPullReturn] = createSignal<PullSides>()
  const closeDiff = () => {
    const target = diffTarget()
    setNavigation(back)
    if (target) props.onCloseDiff?.(target)
    if (target?.kind === "compare" && target.pullNumber === undefined && newPullReturn() && overlay() === undefined) setOverlay("new-pull")
  }
  const runId = createMemo(() => {
    const detail = navigation().details?.actions
    return detail?.kind === "run" ? detail.id : undefined
  })
  const activeRunId = () => (page() === "actions" ? runId() : undefined)
  const runDetail = createMemo<RunDetailState>(() =>
    props.runDetail?.id === runId() && props.runDetail
      ? props.runDetail
      : { id: runId() ?? 0, resource: { status: "loading", phase: "load" }, jobs: { status: "loading", phase: "load" } },
  )
  const runDetailPart = () => (runDetail().resource.status !== "ready" ? "resource" : "jobs")
  const runUrl = (id: number) => `${data().repo.url}/actions/runs/${id}`
  const commitSha = createMemo(() => {
    const detail = navigation().details?.commits
    return detail?.kind === "commit" ? detail.sha : undefined
  })
  const activeCommitSha = () => (page() === "commits" ? commitSha() : undefined)
  const commitResource = createMemo<ResourceState<CommitDetail>>(() =>
    props.commitDetail && props.commitDetail.sha === commitSha() ? props.commitDetail.resource : { status: "loading", phase: "load" },
  )
  const issueNumber = createMemo(() => {
    const detail = navigation().details?.issues
    return detail?.kind === "issue" ? detail.number : undefined
  })
  const activeIssueNumber = () => (page() === "issues" ? issueNumber() : undefined)
  const issueDetail = createMemo<IssueDetailState>(() =>
    props.issueDetail && props.issueDetail.number === issueNumber()
      ? props.issueDetail
      : {
          number: issueNumber() ?? 0,
          resource: { status: "loading", phase: "load" },
          comments: { status: "loading", phase: "load" },
          references: { status: "loading", phase: "load" },
        },
  )
  const issueMenuItems = createMemo(() =>
    referencedItems([...(issueDetail().references.value ?? []), ...(issueDetail().resource.value?.references ?? [])], {
      repository: data().repo.nameWithOwner,
      number: issueNumber() ?? 0,
    }),
  )
  const issueDetailPart = () => {
    const detail = issueDetail()
    if (detail.resource.status !== "ready") return "issue"
    if (detail.comments.status !== "ready") return "comments"
    if (detail.references.status !== "ready") return "references"
    return "issue"
  }
  const issueUrl = (number: number) =>
    props.issueDetail?.number === number && props.issueDetail.resource.value
      ? props.issueDetail.resource.value.url
      : `${data().repo.url}/issues/${number}`
  const canActOnIssue = (kind: IssueActionKind) => {
    const number = activeIssueNumber()
    return Boolean(
      number &&
      props.onSubmitIssueAction &&
      issueDetail().resource.value?.permissions?.[kind] &&
      issueDetail().resource.status !== "loading" &&
      props.getIssueAction?.(number).operation.status !== "loading",
    )
  }
  const actionDetail = () => (activePullNumber() ? pullDetail().resource.value : issueDetail().resource.value)
  const canAct = (kind: IssueActionKind) => (activePullNumber() ? canActOnPull(kind) : canActOnIssue(kind))
  const [editTarget, setEditTarget] = createSignal<IssueEditTarget>()
  const canEditText = () => {
    const number = activePullNumber() ?? activeIssueNumber()
    const resource = activePullNumber() ? pullDetail().resource : issueDetail().resource
    const action = number && props.getIssueAction?.(number, activePullNumber() ? "pull" : "issue")
    return !!(
      number &&
      props.onEditIssueText &&
      resource.status === "ready" &&
      resource.value.permissions?.edit &&
      (!action || (!action.retry && action.operation.status !== "loading"))
    )
  }
  const [editInitialField, setEditInitialField] = createSignal<"title" | "body">("title")
  const openTextEditor = (initialField: "title" | "body" = "title") => {
    const item = actionDetail()
    if (!item || !canEditText()) return
    setEditInitialField(initialField)
    setEditTarget({
      repositoryId: data().repo.id,
      parent: activePullNumber() ? "pull" : "issue",
      number: item.number,
      title: item.title,
      body: item.body,
    })
    setOverlay("edit-text")
  }
  const hasIssueActions = () =>
    canAct(actionDetail()?.state === "closed" ? "reopen" : "close") ||
    canAct("duplicate") ||
    canAct("assignees") ||
    canEditText() ||
    editableComments().length > 0 ||
    canOfferMerge() ||
    canChangeDraft(true) ||
    canChangeDraft(false) ||
    canOfferReview() ||
    canToggleChecks()
  const openIssueAction = (kind: IssueActionKind) => {
    const number = activePullNumber() ?? activeIssueNumber()
    const parent = activePullNumber() ? "pull" : undefined
    if (!number || !canAct(kind)) return
    setConversationCommentOpen(false)
    setConversationCommentFocused(false)
    setCommentConfirmOnly(false)
    props.onPrepareIssueAction?.(number, kind, parent)
    setIssueAction({ number, kind, parent })
    setOverlay("issue-action")
  }
  const submitIssueAction = async () => {
    const action = issueAction()
    if (!action || !props.onSubmitIssueAction) return
    if (
      action.parent === "pull"
        ? action.number !== activePullNumber() || !canActOnPull(action.kind)
        : action.number !== activeIssueNumber() || !canActOnIssue(action.kind)
    )
      return
    const repository = data().repo.nameWithOwner
    const retry = props.getIssueAction?.(action.number, action.parent).retry
    const pendingAction = { ...action, repository }
    setPendingIssueActions((current) => [...current, pendingAction])
    if (action.kind === "comment") {
      setConversationCommentOpen(false)
      setConversationCommentFocused(false)
    }
    setOverlay()
    setIssueAction()
    setCommentConfirmOnly(false)
    try {
      const result = await props.onSubmitIssueAction(action.number, action.kind, action.parent)
      if (disposed || renderer.isDestroyed || data().repo.nameWithOwner !== repository) return
      if (action.kind === "comment") rememberLocalCommentDraft({ repository, number: action.number, parent: action.parent }, "")
      if (
        (result.comment || retry) &&
        (action.parent === "pull" ? activePullNumber() : activeIssueNumber()) === action.number &&
        !currentReply()
      )
        setRevealActivity({ number: action.number, id: ++revealId, parent: action.parent })
      setToast({
        id: ++toastId,
        title:
          action.kind === "comment"
            ? "Comment posted"
            : action.kind === "assignees"
              ? `${action.parent === "pull" ? "PR" : "Issue"} assignees updated`
              : action.kind === "duplicate"
                ? "Issue marked as duplicate"
                : `${action.parent === "pull" ? "PR" : "Issue"} ${action.kind === "close" ? "closed" : "reopened"}`,
        message: result.duplicateOf ? `#${action.number} → #${result.duplicateOf}` : `#${action.number}`,
        duration: 2000,
        tone: "success",
      })
    } catch (error) {
      if (!disposed && !renderer.isDestroyed && data().repo.nameWithOwner === repository) {
        const operation = props.getIssueAction?.(action.number, action.parent).operation
        setToast({
          id: ++toastId,
          title: action.parent === "pull" ? "PR action failed" : "Issue action failed",
          message: operation?.status === "error" ? operation.message : error instanceof Error ? error.message : "Unknown error",
        })
      }
    } finally {
      setPendingIssueActions((current) => current.filter((pending) => pending !== pendingAction))
    }
  }
  const refreshIssue = async (number: number) => {
    const detail = issueDetail()
    if (
      issueRefresh()?.number === number ||
      [detail.resource, detail.comments, detail.references].some((resource) => resource.status === "loading")
    )
      return
    const request = { number }
    setIssueRefresh(request)
    try {
      if (detail.resource.status === "ready" && detail.comments.status === "error")
        await props.onLoadMoreIssueComments?.({ reconcileComments: true })
      else if (detail.resource.status === "ready" && detail.references.status === "error") await props.onRetryIssueReferences?.()
      else await props.onLoadIssue?.(number, { force: true, reconcileComments: true })
    } finally {
      setIssueRefresh((current) => (current === request ? undefined : current))
    }
  }
  const pullNumber = createMemo(() => {
    const detail = navigation().details?.pulls
    return detail?.kind === "pull" ? detail.number : undefined
  })
  const activePullNumber = () => (page() === "pulls" ? pullNumber() : undefined)
  const pullDetail = createMemo<PullDetailState>(() =>
    props.pullDetail && props.pullDetail.number === pullNumber()
      ? props.pullDetail
      : {
          number: pullNumber() ?? 0,
          resource: { status: "loading", phase: "load" },
          commits: { status: "loading", phase: "load" },
          context: { status: "loading", phase: "load" },
          comments: { status: "loading", phase: "load" },
          references: { status: "loading", phase: "load" },
        },
  )
  const [checksExpanded, setChecksExpanded] = createSignal(false)
  const checksIdentity = createMemo(() =>
    JSON.stringify([
      data().repo.nameWithOwner,
      pullNumber(),
      pullDetail().resource.value?.headSha,
      pullDetail().context.value?.readiness.headSha,
    ]),
  )
  createEffect(on(checksIdentity, () => setChecksExpanded(false)))
  const canToggleChecks = () =>
    Boolean(
      activePullNumber() && pullDetail().resource.value?.state === "open" && (pullDetail().context.value?.readiness.checks.length ?? 0) > 5,
    )
  const editableComments = createMemo(() => {
    if (!props.onEditComment || (!activeIssueNumber() && !activePullNumber())) return []
    const detail = activePullNumber() ? pullDetail() : issueDetail()
    if (detail.comments.status !== "ready" || detail.resource.status !== "ready") return []
    return detail.comments.value.items
      .filter((c) => c.canEdit && c.nodeId)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id - a.id)
  })
  const [editingComment, setEditingComment] = createSignal<CommentEditTarget>()
  const openCommentEditor = (id: number) => {
    const comment = editableComments().find((c) => c.id === id)
    const number = activePullNumber() ?? activeIssueNumber()
    if (!number || !comment?.nodeId) return
    setEditingComment({
      repositoryId: data().repo.id,
      parent: activePullNumber() ? "pull" : "issue",
      number,
      id,
      nodeId: comment.nodeId,
      body: comment.body,
    })
    setOverlay("edit-comment")
  }
  const canActOnPull = (kind: IssueActionKind) => {
    const number = activePullNumber()
    const pull = pullDetail().resource.value
    if (kind === "duplicate" || ((kind === "close" || kind === "reopen") && pull?.merged)) return false
    return Boolean(
      number &&
      props.onSubmitIssueAction &&
      pull?.permissions?.[kind] &&
      pullDetail().resource.status !== "loading" &&
      props.getIssueAction?.(number, "pull").operation.status !== "loading",
    )
  }
  const canChangeDraft = (draft: boolean) => {
    const number = activePullNumber()
    const pull = pullDetail().resource.value
    return !!(
      number &&
      props.onUpdatePullDraft &&
      pull?.state === "open" &&
      !pull.merged &&
      pull.draft === !draft &&
      pull.permissions?.[draft ? "markDraft" : "markReady"] &&
      pullDetail().resource.status === "ready" &&
      props.getIssueAction?.(number, "pull").operation.status !== "loading"
    )
  }
  const draftChangeAvailable = () => {
    const target = draftTarget()
    return !!(
      target &&
      target.repository === data().repo.nameWithOwner &&
      target.number === activePullNumber() &&
      canChangeDraft(target.draft)
    )
  }
  const openDraftChange = (draft: boolean) => {
    if (!canChangeDraft(draft)) return
    setDraftTarget({ repository: data().repo.nameWithOwner, number: activePullNumber()!, draft })
    setOverlay("pull-draft")
  }
  const closeDraftChange = () => {
    setOverlay()
    setDraftTarget()
  }
  const submitDraftChange = async () => {
    const target = draftTarget()
    if (!target || !props.onUpdatePullDraft || !draftChangeAvailable()) return
    setPendingDraftUpdates((current) => [...current, target])
    closeDraftChange()
    try {
      await props.onUpdatePullDraft(target.number, target.draft)
      if (disposed || renderer.isDestroyed || data().repo.nameWithOwner !== target.repository) return
      setToast({
        id: ++toastId,
        title: target.draft ? "PR marked as draft" : "PR ready for review",
        message: `#${target.number}`,
        duration: 2000,
        tone: "success",
      })
    } catch (error) {
      if (!disposed && !renderer.isDestroyed && data().repo.nameWithOwner === target.repository)
        setToast({
          id: ++toastId,
          title: "PR stage change failed",
          message: error instanceof Error ? error.message : "Check the PR on GitHub before retrying.",
        })
    } finally {
      setPendingDraftUpdates((current) => current.filter((pending) => pending !== target))
    }
  }
  createEffect(
    on(
      () => [data().repo.nameWithOwner, activePullNumber(), props.reviews] as const,
      ([repository, number, reviews]) => {
        if (!number || !reviews) return
        void reviews.open(repository, number).catch((error) => {
          if (!disposed && !renderer.isDestroyed && data().repo.nameWithOwner === repository && activePullNumber() === number)
            setToast({ id: ++toastId, title: "Review unavailable", message: String(error) })
        })
      },
    ),
  )
  const canOfferReview = () => {
    const pull = pullDetail().resource.value
    return !!(props.reviews && activePullNumber() && pull?.permissions?.comment && pull.state === "open" && !pull.merged)
  }
  const openReview = async (number = activePullNumber()) => {
    if (!number || !props.reviews || reviewSubmitting()) return
    const target = { repository: data().repo.nameWithOwner, number }
    setReviewTarget(target)
    setOverlay("pull-review")
    try {
      await props.reviews.open(target.repository, number)
    } catch (error) {
      if (!disposed && reviewTarget() === target) setToast({ id: ++toastId, title: "Review unavailable", message: String(error) })
    }
  }
  const reviewCommentUrls = (threads: PullReviewThread[]) =>
    new Set(threads.flatMap((thread) => thread.comments.map((comment) => comment.url)))
  const isRemoteThread = (thread: PullReviewThread, urls: Set<string>) => thread.comments.some((comment) => urls.has(comment.url))
  createEffect(() => {
    const posted = postedInlineThreads()
    if (!posted.length) return
    const detail = props.pullDetail
    if (detail?.context.status !== "ready") return
    const repository = data().repo.nameWithOwner
    const { readiness, threads } = detail.context.value
    const urls = reviewCommentUrls(threads)
    const remaining = posted.filter(
      (item) =>
        !(
          item.repository === repository &&
          item.number === detail.number &&
          item.headSha === readiness.headSha &&
          isRemoteThread(item.thread, urls)
        ),
    )
    if (remaining.length !== posted.length) setPostedInlineThreads(remaining)
  })
  const threadsForDiff = (target: DiffTarget): PullReviewThread[] => {
    if (target.kind !== "pull") return []
    const value = resourceForDiff(target).value
    if (value?.kind !== "patch" || !value.headSha) return []
    const context = props.pullDetail?.number === target.number ? props.pullDetail.context.value : undefined
    const remote = context?.readiness.headSha === value.headSha ? context.threads : []
    const urls = reviewCommentUrls(remote)
    const posted = postedInlineThreads()
      .filter(
        (item) =>
          item.repository === data().repo.nameWithOwner &&
          item.number === target.number &&
          item.headSha === value.headSha &&
          !isRemoteThread(item.thread, urls),
      )
      .map((item) => item.thread)
    return [...remote, ...posted]
  }
  type ReplyTarget = {
    repositoryId: number
    number: number
    thread: PullReviewThread
    commentId: string
    key: string
    headSha: string
    inDiff: boolean
  }
  const [replyTarget, setReplyTarget] = createSignal<ReplyTarget>()
  const [replyFocused, setReplyFocused] = createSignal(false)
  const [replyHint, setReplyHint] = createSignal<string>()
  const [replyConfirm, setReplyConfirm] = createSignal<string>()
  const [replyPickerHeight, setReplyPickerHeight] = createSignal(17)
  const replyDrafts = props.replyDrafts ?? createReplyDrafts({ storage: false })
  const replyNumber = () => {
    const target = diffTarget()
    return target ? (target.kind === "pull" ? target.number : undefined) : activePullNumber()
  }
  const replyThreads = createMemo(() => {
    const detail = props.pullDetail
    if (
      !props.onPostReviewReply ||
      !detail ||
      detail.number !== replyNumber() ||
      detail.resource.status !== "ready" ||
      detail.context.status !== "ready"
    )
      return []
    const target = diffTarget()
    if (target) {
      const value = resourceForDiff(target).value
      if (value?.kind !== "patch" || value.headSha !== detail.context.value.readiness.headSha) return []
    }
    return detail.context.value.threads.filter((thread) => thread.canReply && thread.comments.length)
  })
  const replyKey = (number: number, threadId: string) => `${data().repo.id}:${number}:${threadId}`
  const replyLabel = (thread: PullReviewThread) => {
    const line = thread.line ?? thread.originalLine
    return `${thread.path}${line === undefined ? "" : `:${line}`} · @${thread.comments[0]?.author ?? "ghost"}`
  }
  const replyDraft = (number: number, threadId: string): ReplyDraftKey => ({ repositoryId: data().repo.id, number, threadId })
  const loadReplyDrafts = (number: number, threadIds: readonly string[]) =>
    replyDrafts.load(threadIds.map((threadId) => replyDraft(number, threadId)))
  const replyDraftThreads = () => {
    const detail = props.pullDetail
    return props.onPostReviewReply && detail && detail.number === replyNumber() ? (detail.context.value?.threads ?? []) : []
  }
  createEffect(
    on(
      () =>
        `${data().repo.id}:${replyNumber()}:${replyDraftThreads()
          .map((thread) => thread.id)
          .join(":")}`,
      () => {
        const number = replyNumber()
        const threads = replyDraftThreads()
        if (number && threads.length)
          void loadReplyDrafts(
            number,
            threads.map((thread) => thread.id),
          )
      },
    ),
  )
  const openReply = (threadId: string, commentId?: string) => {
    const number = replyNumber()
    const repositoryId = data().repo.id
    if (!number) return
    void loadReplyDrafts(number, [threadId]).then(() => {
      if (!disposed && data().repo.id === repositoryId && replyNumber() === number) showReply(number, threadId, commentId)
    })
  }
  const showReply = (number: number, threadId: string, commentId?: string) => {
    if (overlay() && overlay() !== "reply-picker") return
    const thread = replyThreads().find((item) => item.id === threadId)
    const comment = thread?.comments.find((item) => item.id === commentId) ?? thread?.comments[0]
    if (!thread || !comment) return
    const key = replyKey(number, threadId)
    if (replyDrafts.posting().has(key)) return
    const diff = diffTarget()
    const shown = diffPaths()[page()]
    const inDiff = !!diff && shown?.target === diff && shown.paths.has(thread.path)
    batch(() => {
      if (diff && !inDiff) openPull(number)
      setConversationCommentFocused(false)
      setInlineDraftOpen(false)
      setReplyTarget({
        repositoryId: data().repo.id,
        number,
        thread,
        commentId: comment.id,
        key,
        headSha: props.pullDetail!.context.value!.readiness.headSha,
        inDiff,
      })
      setReplyFocused(true)
      setOverlay()
    })
  }
  const replyOrigin = (target: ReplyTarget) => data().repo.id === target.repositoryId && replyNumber() === target.number
  const currentReply = createMemo(() => {
    const target = replyTarget()
    return target && replyOrigin(target) && target.inDiff === !!diffTarget() ? target : undefined
  })
  const closeReplyOverlay = () => {
    setReplyConfirm()
    setOverlay()
  }
  const removedReplyTarget = createMemo<ReplyTarget | undefined>((previous) => {
    const target = currentReply()
    if (!target) return
    const detail = props.pullDetail
    if (detail?.number !== target.number || detail.context.status !== "ready") return previous === target ? target : undefined
    return detail.context.value.threads.some((thread) => thread.id === target.thread.id) ? undefined : target
  })
  createEffect(() => {
    if (currentReply() && (!removedReplyTarget() || overlay() === "review-reply")) return
    if (replyTarget()) setReplyTarget()
    if (overlay() === "review-reply" || overlay() === "reply-confirm") closeReplyOverlay()
  })
  const targetDraft = (target: ReplyTarget): ReplyDraftKey => ({
    repositoryId: target.repositoryId,
    number: target.number,
    threadId: target.thread.id,
  })
  const saveReplyDraft = (target: ReplyTarget, body: string) => replyDrafts.set(targetDraft(target), body)
  const compactReply = createMemo(() => (overlay() === "review-reply" ? undefined : currentReply()))
  const replyCommentFor = (draft: ReplyDraftKey, target: ReplyTarget | undefined): ActivityComment => {
    const key = replyKey(draft.number, draft.threadId)
    const threadId = draft.threadId
    const posting = replyDrafts.posting().has(key)
    const available = !posting && replyThreads().some((thread) => thread.id === threadId)
    return {
      open: !!target && overlay() !== "review-reply",
      body: replyDrafts.body(draft),
      saved: !target && !posting && replyDrafts.drafted().has(key),
      focused: !!target && replyFocused(),
      enabled: !!target || available,
      canPost: available,
      onOpen: () => openReply(threadId),
      onInput: (body) => target && saveReplyDraft(target, body),
      onPost: (body) => {
        if (!target) return
        saveReplyDraft(target, body)
        setReplyConfirm(body)
        setOverlay("reply-confirm")
      },
      onClose: () => target && setReplyTarget(),
      onExpand: () => {
        if (target) setOverlay("review-reply")
      },
      onFocusChange: (focused) => target && setReplyFocused(focused),
      onHintChange: (hint) => target && setReplyHint(hint),
    }
  }
  const replyEditorCache = new Map<string, ThreadReplyEditor>()
  const replyEditorFor = (number: number, thread: PullReviewThread) => {
    const draft = replyDraft(number, thread.id)
    const key = replyKey(number, thread.id)
    const target = () => (currentReply()?.key === key ? currentReply() : undefined)
    const editor = replyEditorCache.get(key) ?? {
      threadId: thread.id,
      path: thread.path,
      get active() {
        return !!target()
      },
      get title() {
        const reply = target()
        return `Reply to @${reply?.thread.comments.find((item) => item.id === reply.commentId)?.author ?? "ghost"}`
      },
      get comment() {
        return replyCommentFor(draft, target())
      },
    }
    replyEditorCache.set(key, editor)
    return editor
  }
  const replyEditors = createMemo<ReadonlyMap<string, ThreadReplyEditor>>((previous) => {
    const number = replyNumber()
    const current = currentReply()
    const drafted = replyDrafts.drafted()
    const next = new Map<string, ThreadReplyEditor>()
    if (number)
      for (const thread of replyDraftThreads())
        if (current?.key === replyKey(number, thread.id) || drafted.has(replyKey(number, thread.id)))
          next.set(thread.id, replyEditorFor(number, thread))
    return next.size === previous.size && [...next].every(([id, editor]) => previous.get(id) === editor) ? previous : next
  }, new Map())
  const replyEditor = createMemo(() => {
    const target = currentReply()
    return target && replyEditors().get(target.thread.id)
  })
  const submitReply = async (target: ReplyTarget, body: string) => {
    const post = props.onPostReviewReply
    if (!post || currentReply() !== target || removedReplyTarget() || !body.trim() || replyDrafts.posting().has(target.key)) return
    saveReplyDraft(target, body)
    setReplyTarget()
    closeReplyOverlay()
    try {
      await replyDrafts.post(targetDraft(target), () => post(target.number, target.thread.id, body))
      if (!disposed && !renderer.isDestroyed && replyOrigin(target))
        setToast({ id: ++toastId, title: "Reply posted", message: replyLabel(target.thread), duration: 2000, tone: "success" })
    } catch (error) {
      if (!disposed && !renderer.isDestroyed && data().repo.id === target.repositoryId)
        setToast({
          id: ++toastId,
          title:
            error instanceof ReviewReplyUncertainError
              ? "Reply not confirmed"
              : error instanceof GitHubRequestNotSentError
                ? "No new reply sent"
                : "Reply not posted",
          message: `${replyOrigin(target) ? "" : `#${target.number} ${replyLabel(target.thread)}: `}${error instanceof Error ? error.message : String(error)}`,
        })
    }
  }
  // Reopening reviews clears eligibility while loading. Holding the last answer, which is checked
  // against the PR below, keeps an open draft and the [+] column still; errors drop it.
  const reviewEligibility = createMemo<ReviewEligibility | undefined>((previous) => {
    const state = props.reviews?.state()
    return state?.eligibility ?? (state?.status === "loading" ? previous : undefined)
  })
  createEffect(() => {
    const eligible = reviewEligibility()
    const repository = data().repo.nameWithOwner
    if (!eligible || eligible.repository.toLowerCase() !== repository.toLowerCase()) return
    void inlineDraftStore.load({ accountId: eligible.accountId, repository, number: eligible.number })
  })
  // Eligibility for the loaded diff, ignoring brief posts and reloads, keeps the [+] column
  // and an open draft stable. Posting additionally needs review, which waits for both.
  const commentableDiff = (target: DiffTarget) => {
    if (target.kind !== "pull" || !props.reviews || !props.onPostInlineComment) return undefined
    const eligible = reviewEligibility()
    const value = resourceForDiff(target).value
    if (
      !eligible ||
      !(eligible.canInlineComment ?? eligible.canComment) ||
      eligible.repository.toLowerCase() !== data().repo.nameWithOwner.toLowerCase() ||
      eligible.number !== target.number ||
      value?.kind !== "patch" ||
      !value.headSha ||
      value.headSha !== eligible.headSha ||
      !value.baseSha ||
      value.baseSha !== eligible.baseSha
    )
      return undefined
    return { eligible, headSha: value.headSha, baseSha: value.baseSha }
  }
  // Hidden while the full editor has it; closing that editor by any route returns it inline.
  const draftForDiff = (target: DiffTarget) => {
    const commentable = commentableDiff(target)
    const context = inlineContext()
    if (
      target.kind !== "pull" ||
      !commentable ||
      !inlineDraftOpen() ||
      overlay() === "review-comment" ||
      !context ||
      context.accountId !== commentable.eligible.accountId ||
      context.repository !== data().repo.nameWithOwner ||
      context.number !== target.number ||
      context.headSha !== commentable.headSha ||
      context.baseSha !== commentable.baseSha
    )
      return undefined
    return { anchor: context.anchor, body: inlineDraftStore.get(context)?.body ?? "" }
  }
  const savedDraftsForDiff = (target: DiffTarget) => {
    const commentable = commentableDiff(target)
    if (target.kind !== "pull" || !commentable) return []
    const context = inlineContext()
    const open = inlineDraftOpen() && context ? inlineDraftKey(context) : undefined
    const posting = new Set(inlineDraftStore.posting().map(inlineDraftKey))
    return [...inlineDrafts()].flatMap(([id, draft]) =>
      id !== open &&
      !posting.has(id) &&
      draft.body.trim() &&
      draft.accountId === commentable.eligible.accountId &&
      draft.repositoryId === commentable.eligible.repositoryId &&
      draft.repository === data().repo.nameWithOwner &&
      draft.number === target.number &&
      draft.headSha === commentable.headSha &&
      draft.baseSha === commentable.baseSha
        ? [{ id, anchor: draft.anchor }]
        : [],
    )
  }
  // A refreshed diff of a new PR revision invalidates an open draft's anchor. Say so, and carry its
  // text to the same line of the new revision if it is reopened there; closed drafts stay per revision.
  let carriedDraft: { anchor: string; body: string } | undefined
  const anchorKey = (context: Omit<InlineCommentInput, "body">) =>
    JSON.stringify([context.accountId, context.repository, context.number, context.anchor])
  createEffect(() => {
    const context = inlineContext()
    if (!inlineDraftOpen() || !context || context.repository !== data().repo.nameWithOwner) return
    const value = resourceForDiff({ kind: "pull", number: context.number }).value
    if (value?.kind !== "patch" || !value.headSha || (value.headSha === context.headSha && value.baseSha === context.baseSha)) return
    untrack(() => {
      setInlineDraftOpen(false)
      const body = inlineDraftStore.get(context)?.body
      if (!body?.trim()) return
      carriedDraft = { anchor: anchorKey(context), body }
      setToast({
        id: ++toastId,
        title: "Pull request updated",
        message: "Your comment draft was kept. Reopen it on its line to continue.",
        tone: "info",
        whenMuted: "status",
      })
    })
  })
  const reviewForDiff = (target: DiffTarget) => {
    const commentable = commentableDiff(target)
    const status = props.reviews?.state().status
    if (
      target.kind !== "pull" ||
      !commentable ||
      resourceForDiff(target).status !== "ready" ||
      status === "loading" ||
      status === "submitting" ||
      postingInline()
    )
      return undefined
    const { eligible, headSha, baseSha } = commentable
    return {
      headSha,
      comments: [],
      jump: reviewJump(),
      onComment: (anchor: ReviewAnchor) => {
        setReplyTarget()
        const context = {
          accountId: eligible.accountId,
          repositoryId: eligible.repositoryId,
          repository: data().repo.nameWithOwner,
          number: target.number,
          headSha,
          baseSha,
          anchor: {
            path: anchor.path,
            line: anchor.line,
            side: anchor.side,
            ...(anchor.startLine === undefined ? {} : { startLine: anchor.startLine, startSide: anchor.startSide }),
          },
        }
        if (carriedDraft?.anchor === anchorKey(context)) {
          if (!inlineDraftStore.get(context)?.body.trim()) saveInlineDraft(context, carriedDraft.body)
          carriedDraft = undefined
        }
        batch(() => {
          setInlineContext(context)
          setInlineDraftOpen(true)
        })
      },
      onDraftSave: (body: string) => {
        const context = inlineContext()
        if (!context || !body.trim()) return
        saveInlineDraft(context, body)
        setInlineConfirm({ ...context, body })
        setOverlay("inline-confirm")
      },
      onDraftCancel: () => setInlineDraftOpen(false),
      // The full editor adds preview, expansion and the external editor; closing it returns here.
      onDraftExpand: () => {
        if (inlineContext()) setOverlay("review-comment")
      },
      onOpenReview: () => {
        void openReview(target.number)
      },
    }
  }
  const submitInlineComment = async (body: string, retryUnconfirmed = false) => {
    const context = inlineContext()
    const post = props.onPostInlineComment
    if (!context || !post || postingInline()) return
    const input = { ...context, body }
    const viewer = props.reviews?.state().eligibility
    const author = viewer?.accountId === context.accountId ? viewer.login : "You"
    saveInlineDraft(context, body)
    setOverlay()
    try {
      const posted = await inlineDraftStore.trackPost(context, () => post(input, retryUnconfirmed ? { retryUnconfirmed: true } : undefined))
      if (inlineContext() === context) setInlineDraftOpen(false)
      if (disposed || renderer.isDestroyed || data().repo.nameWithOwner !== context.repository) return
      const now = new Date().toISOString()
      const thread: PullReviewThread = {
        kind: "review-thread",
        id: `posted-${posted.id}`,
        path: posted.path,
        line: posted.line,
        originalLine: posted.line,
        diffSide: posted.side,
        startLine: posted.startLine,
        isResolved: false,
        isOutdated: false,
        createdAt: now,
        comments: [
          { id: `posted-${posted.id}`, author, authorAssociation: "", body: posted.body, createdAt: now, updatedAt: now, url: posted.url },
        ],
      }
      setPostedInlineThreads((current) => [
        ...current.filter((item) => item.thread.id !== thread.id || item.repository !== context.repository),
        { repository: context.repository, number: context.number, headSha: context.headSha, thread },
      ])
      setToast({
        id: ++toastId,
        title: "Comment posted",
        message: "",
        duration: 2000,
        tone: "success",
      })
      const target = diffTarget()
      if (activePullNumber() === context.number || (target?.kind === "pull" && target.number === context.number))
        void props.onLoadPull?.(context.number, { force: true })
    } catch (error) {
      if (!disposed && !renderer.isDestroyed && data().repo.nameWithOwner === context.repository) {
        setToast({ id: ++toastId, title: "Inline comment not confirmed", message: error instanceof Error ? error.message : String(error) })
        const target = diffTarget()
        if (
          error instanceof InlineCommentUncertainError &&
          error.retryAllowed &&
          !overlay() &&
          inlineContext() === context &&
          target?.kind === "pull" &&
          target.number === context.number
        ) {
          setInlineRetry(input)
          setOverlay("inline-retry")
        }
      }
    } finally {
      // An unconfirmed post may still have landed; the retained PR must revalidate either way.
      props.onInvalidatePull?.(context.repository, context.number)
    }
  }
  const jumpReview = (anchor: ReviewAnchor) => {
    const target = reviewTarget()
    if (!target || target.repository !== data().repo.nameWithOwner) return
    setOverlay()
    setReviewJump({ ...anchor, id: ++reviewJumpId })
    const diff = diffTarget()
    if (diff?.kind !== "pull" || diff.number !== target.number) viewDiff({ kind: "pull", number: target.number })
  }
  const submitReview = async () => {
    const target = reviewTarget()
    if (!target || !props.reviews || reviewSubmitting()) return
    const draft = props.reviews.state().draft
    if (!draft || draft.number !== target.number || draft.repository.toLowerCase() !== target.repository.toLowerCase()) {
      setToast({
        id: ++toastId,
        title: "Review not submitted",
        message: "Review draft does not match this PR. Resolve the draft error and reopen Review.",
      })
      return
    }
    setReviewSubmitting(target)
    setOverlay()
    try {
      const succeeded = await props.reviews.submit()
      if (disposed || renderer.isDestroyed || data().repo.nameWithOwner !== target.repository) return
      if (succeeded) {
        setToast({ id: ++toastId, title: "Review submitted", message: `PR #${target.number}`, duration: 2000, tone: "success" })
        if (activePullNumber() === target.number) void props.onLoadPull?.(target.number, { force: true })
      } else
        setToast({
          id: ++toastId,
          title: "Review not submitted",
          message: props.reviews.state().message ?? "Open the pending review to check its status.",
        })
    } catch (error) {
      if (!disposed && !renderer.isDestroyed && data().repo.nameWithOwner === target.repository)
        setToast({ id: ++toastId, title: "Review not submitted", message: String(error) })
    } finally {
      // Even an unconfirmed submission may have posted part of the review; the retained PR must revalidate.
      props.onInvalidatePull?.(target.repository, target.number)
      setReviewSubmitting(undefined)
    }
  }
  const canOfferMerge = () => {
    const pull = pullDetail().resource.value
    return !!(
      activePullNumber() &&
      props.onMergePull &&
      pull?.permissions?.merge &&
      pull.state === "open" &&
      pull.draft === false &&
      !pull.merged
    )
  }
  const checkingMerge = () => pullDetail().resource.status === "loading" || pullDetail().context.status === "loading"
  const mergeBlocker = () => {
    if (!canOfferMerge()) return "Merge permission unavailable or this PR is no longer eligible."
    if (checkingMerge()) return "Checking mergeability…"
    if (pullDetail().resource.status !== "ready" || pullDetail().context.status !== "ready")
      return "Merge readiness unavailable; refresh the PR or check GitHub."
    if (props.getIssueAction?.(activePullNumber()!, "pull").operation.status === "loading") return "Another PR action is in progress."
    return pullMergeBlocker(pullDetail().resource.value!, pullDetail().context.status === "ready" ? pullDetail().context.value : undefined)
  }
  const mergeDialogBlocker = () => {
    const target = mergeTarget()
    if (!target || target.repository !== data().repo.nameWithOwner || target.number !== activePullNumber())
      return "The PR changed; reopen the merge dialog."
    if (target.headSha !== pullDetail().resource.value?.headSha) return "New commits detected; reopen the merge dialog to review them."
    return mergeBlocker()
  }
  const openMerge = () => {
    const pull = pullDetail().resource.value
    if (mergeBlocker() || !pull?.headSha) return
    setMergeTarget({ repository: data().repo.nameWithOwner, number: pull.number, headSha: pull.headSha })
    setOverlay("pull-merge")
  }
  const closeMerge = () => {
    setOverlay()
    setMergeTarget()
  }
  const submitMerge = async (method: PullMergeMethod, headSha: string, message?: PullMergeMessage) => {
    const target = mergeTarget()
    if (!target || !props.onMergePull || mergeDialogBlocker() || headSha !== target.headSha) return
    setPendingMerges((current) => [...current, target])
    closeMerge()
    try {
      await props.onMergePull(target.number, method, headSha, message)
      if (disposed || renderer.isDestroyed || data().repo.nameWithOwner !== target.repository) return
      setToast({ id: ++toastId, title: "PR merged", message: `#${target.number}`, duration: 2000, tone: "success" })
    } catch (error) {
      if (!disposed && !renderer.isDestroyed && data().repo.nameWithOwner === target.repository)
        setToast({
          id: ++toastId,
          title: "Merge failed",
          message: error instanceof Error ? error.message : "Check the PR on GitHub before retrying.",
        })
    } finally {
      setPendingMerges((current) => current.filter((pending) => pending !== target))
    }
  }
  createEffect(() => {
    if (overlay() === "issue-actions" && !hasIssueActions()) setOverlay()
  })
  const canCommentOnPull = () => canActOnPull("comment")
  const activeConversationCommentTarget = (): ConversationCommentTarget | undefined => {
    const number = activePullNumber() ?? activeIssueNumber()
    return number ? { repository: data().repo.nameWithOwner, number, parent: activePullNumber() ? "pull" : undefined } : undefined
  }
  const canComment = () => {
    const target = activeConversationCommentTarget()
    return !!target && canOpenConversationComment(target)
  }
  const sameConversationComment = (target: ConversationCommentTarget) => {
    const current = conversationComment()
    return !!current && conversationCommentKey(current) === conversationCommentKey(target)
  }
  const conversationDraft = (target: ConversationCommentTarget) =>
    props.getCommentDraft?.(target.number, target.parent) ?? localCommentDrafts().get(conversationCommentKey(target)) ?? ""
  const rememberLocalCommentDraft = (target: ConversationCommentTarget, body: string) => {
    if (props.getCommentDraft) return
    const key = conversationCommentKey(target)
    const value = props.getIssueAction?.(target.number, target.parent).body ?? body
    setLocalCommentDrafts((current) => ((current.get(key) ?? "") === value ? current : new Map(current).set(key, value)))
  }
  const conversationCommentPending = (target: ConversationCommentTarget) =>
    props.getIssueAction?.(target.number, target.parent).operation.status === "loading" ||
    pendingIssueActions().some((action) => conversationCommentKey(action) === conversationCommentKey(target))
  const conversationCommentEditable = (target: ConversationCommentTarget) =>
    target.repository === data().repo.nameWithOwner &&
    target.number === (target.parent === "pull" ? activePullNumber() : activeIssueNumber()) &&
    !conversationCommentPending(target)
  const conversationCommentAvailable = (target: ConversationCommentTarget) =>
    conversationCommentEditable(target) && (target.parent === "pull" ? canCommentOnPull() : canActOnIssue("comment"))
  const canOpenConversationComment = (target: ConversationCommentTarget) =>
    conversationCommentEditable(target) &&
    (conversationCommentAvailable(target) ||
      (sameConversationComment(target) && conversationCommentOpen()) ||
      !!conversationDraft(target).trim())
  const changeConversationDraft = (target: ConversationCommentTarget, body: string) => {
    // Local drafts remain editable if permission changes; only posting needs current permission.
    if (!sameConversationComment(target) || target.repository !== data().repo.nameWithOwner || conversationCommentPending(target)) return
    props.onIssueDraftChange?.(target.number, { body }, target.parent)
    rememberLocalCommentDraft(target, body)
  }
  const revealConversationComment = (target: ConversationCommentTarget) =>
    setRevealActivity({ number: target.number, parent: target.parent, id: ++revealId })
  const openConversationComment = (target: ConversationCommentTarget) => {
    if (!canOpenConversationComment(target)) return
    setReplyTarget()
    if (!sameConversationComment(target) || !conversationCommentOpen()) {
      props.onPrepareIssueAction?.(target.number, "comment", target.parent)
      rememberLocalCommentDraft(target, conversationDraft(target))
    }
    batch(() => {
      setConversationComment(target)
      setConversationCommentOpen(true)
      setConversationCommentFocused(true)
    })
    revealConversationComment(target)
  }
  const openComment = () => {
    const target = activeConversationCommentTarget()
    if (target) openConversationComment(target)
  }
  const closeConversationCommentDialog = () => {
    setOverlay()
    setIssueAction()
    setCommentConfirmOnly(false)
    const target = conversationComment()
    if (target && conversationCommentOpen()) {
      setConversationCommentFocused(true)
      revealConversationComment(target)
    }
  }
  const activityCommentFor = (number: number, parent?: IssueActionParent): ActivityComment => {
    const target = { repository: data().repo.nameWithOwner, number, parent }
    const selected = sameConversationComment(target)
    const expanded = selected && overlay() === "issue-action" && issueAction()?.kind === "comment" && !commentConfirmOnly()
    const open = selected && conversationCommentOpen() && !expanded
    const posting = pendingIssueActions().some(
      (action) => action.kind === "comment" && conversationCommentKey(action) === conversationCommentKey(target),
    )
    return {
      open,
      body: conversationDraft(target),
      saved: !expanded && !open && !posting && !!conversationDraft(target).trim(),
      focused: selected && conversationCommentFocused(),
      enabled: conversationCommentEditable(target),
      canPost: conversationCommentAvailable(target),
      onOpen: () => openConversationComment(target),
      onInput: (body) => changeConversationDraft(target, body),
      onPost: (body) => {
        if (!sameConversationComment(target) || !conversationCommentAvailable(target) || !body.trim()) return
        changeConversationDraft(target, body)
        setIssueAction({ number, parent, kind: "comment" })
        setCommentConfirmOnly(true)
        setOverlay("issue-action")
      },
      onClose: () => {
        if (selected) {
          setConversationCommentOpen(false)
          setConversationCommentFocused(false)
        }
      },
      onExpand: () => {
        if (!sameConversationComment(target) || !conversationCommentEditable(target)) return
        setIssueAction({ number, parent, kind: "comment" })
        setCommentConfirmOnly(false)
        setOverlay("issue-action")
      },
      onFocusChange: (focused) => {
        if (sameConversationComment(target)) setConversationCommentFocused(focused)
      },
      onHintChange: (hint) => {
        if (sameConversationComment(target)) setConversationCommentHint(hint)
      },
    }
  }
  const editingConversationComment = () => {
    const target = conversationComment()
    return (
      !!target &&
      conversationCommentOpen() &&
      conversationCommentFocused() &&
      !overlay() &&
      !diffTarget() &&
      conversationCommentEditable(target)
    )
  }
  const pullResource = () => pullDetail().resource
  const pullDetailPart = () => {
    const detail = pullDetail()
    if (detail.resource.status !== "ready") return "pull"
    if (detail.commits.status !== "ready") return "commits"
    if (detail.context.status !== "ready") return "context"
    if (detail.comments.status !== "ready") return "comments"
    if (detail.references.status !== "ready") return "references"
    return "pull"
  }
  const pullMenuItems = createMemo(() =>
    referencedItems([...(pullDetail().references.value ?? []), ...(pullDetail().resource.value?.references ?? [])], {
      repository: data().repo.nameWithOwner,
      number: pullNumber() ?? 0,
    }),
  )
  const reactionMessages = createMemo<ReactionMessage[]>(() => {
    if (diffTarget() || !props.onAddReaction || !props.getReactionAction) return []
    const parent = activeIssueNumber() ? "issue" : "pull"
    const detail = activeIssueNumber() ? issueDetail() : activePullNumber() ? pullDetail() : undefined
    const body = detail?.resource.value
    if (!detail || !body) return []
    const number = detail.number
    const messages: ReactionMessage[] = [{ target: { kind: parent, number, nodeId: body.nodeId }, state: body }]
    for (const comment of detail.comments.value?.items ?? [])
      messages.push({
        target: { kind: "comment", parent, number, id: comment.id, nodeId: comment.nodeId },
        state: comment,
      })
    if (parent === "pull")
      for (const thread of pullDetail().context.value?.threads ?? [])
        for (const comment of thread.comments)
          messages.push({
            target: { kind: "review-comment", number, id: comment.id, nodeId: comment.id },
            state: comment,
          })
    return messages
  })
  const [reactionPicker, setReactionPicker] = createSignal<{ origin: NavigationState; repository: string; target: ReactionTarget }>()
  const sameReactionTarget = (left: ReactionTarget, right: ReactionTarget) =>
    reactionKey(left) === reactionKey(right) && left.nodeId === right.nodeId
  const selectedReactionMessage = () => {
    const target = reactionPicker()?.target
    return target && reactionMessages().find((message) => sameReactionTarget(message.target, target))
  }
  const openReactions = (target: ReactionTarget) => {
    const message = reactionMessages().find((message) => sameReactionTarget(message.target, target))
    if (overlay() || !message || message.state.canReact === false || props.getReactionAction?.(target).operation.status === "loading")
      return
    setReactionPicker({ origin: navigation(), repository: data().repo.nameWithOwner, target })
    setOverlay("reactions")
  }
  const closeReactions = () => {
    setOverlay()
    setReactionPicker()
  }
  createEffect(() => {
    const picker = reactionPicker()
    if (overlay() !== "reactions" || !picker) return
    if (
      navigation() !== picker.origin ||
      data().repo.nameWithOwner !== picker.repository ||
      !reactionMessages().length ||
      (picker.target && !selectedReactionMessage())
    )
      closeReactions()
  })
  const toggleReaction = (target: ReactionTarget, kind: ReactionKind, fromPicker = false) => {
    if (
      fromPicker
        ? overlay() !== "reactions" || !selectedReactionMessage() || !sameReactionTarget(selectedReactionMessage()!.target, target)
        : overlay() !== undefined
    )
      return
    const message = reactionMessages().find((message) => sameReactionTarget(message.target, target))
    if (!message || message.state.canReact === false || props.getReactionAction?.(target).operation.status === "loading") return
    const write = message.state.viewerReactions?.includes(kind) ? props.onRemoveReaction : props.onAddReaction
    // Session owns confirmation/error publication. No async popup, toast or focus effects can outlive this view.
    void write?.(target, kind).catch(() => {})
  }
  const reactionControls = (): ReactionControls | undefined =>
    props.onAddReaction && props.getReactionAction
      ? {
          action: props.getReactionAction,
          toggle: (target, kind) => toggleReaction(target, kind),
          removable: !!props.onRemoveReaction,
          open: openReactions,
          context: openMessageContext,
        }
      : undefined
  const commitMenuItems = createMemo(() => referencedItems(commitResource().value?.references ?? []))
  const activeMenuItems = () => (activeCommitSha() ? commitMenuItems() : activePullNumber() ? pullMenuItems() : issueMenuItems())
  const refreshPullThreads = async (number: number, load: () => Promise<PullContext | void> | undefined) => {
    const repository = data().repo.nameWithOwner
    const pending = new Set(postedInlineThreads().filter((item) => item.repository === repository && item.number === number))
    const context = await load()
    if (!context || !pending.size || disposed || data().repo.nameWithOwner !== repository) return
    setPostedInlineThreads((current) => {
      const remaining = current.filter((item) => !pending.has(item) || item.headSha !== context.readiness.headSha)
      return remaining.length === current.length ? current : remaining
    })
  }
  const refreshPull = async (number: number) => {
    const detail = pullDetail()
    if (
      pullRefresh()?.number === number ||
      [detail.resource, detail.commits, detail.context, detail.comments, detail.references].some(
        (resource) => resource.status === "loading",
      )
    )
      return
    const request = { number }
    setPullRefresh(request)
    try {
      if (detail.resource.status === "ready" && detail.commits.status === "error") await props.onRetryPullCommits?.()
      else if (detail.resource.status === "ready" && detail.context.status === "error")
        await refreshPullThreads(number, () => props.onRetryPullContext?.())
      else if (detail.resource.status === "ready" && detail.comments.status === "error")
        await props.onLoadMorePullComments?.({ reconcileComments: true })
      else if (detail.resource.status === "ready" && detail.references.status === "error") await props.onRetryPullReferences?.()
      else await refreshPullThreads(number, () => props.onLoadPull?.(number, { force: true, reconcileComments: true }))
    } finally {
      setPullRefresh((current) => (current === request ? undefined : current))
    }
  }
  const pullUrl = (number: number) =>
    props.pullDetail?.number === number && props.pullDetail.resource.value
      ? props.pullDetail.resource.value.url
      : `${data().repo.url}/pull/${number}`
  const issues = () => data().issues[issueState()]
  const pulls = () => data().pulls[pullState()]
  // Open totals share the header tabs' source. GitHub gives no closed total, so closed shows loaded rows ("30+" when more exist).
  const loadedCount = (resource: ResourceState<Paginated<unknown>>) => {
    const value = resource.value
    if (!value) return resource.status === "error" ? "—" : "…"
    if (value.total !== undefined) return value.total > 1000 ? "1000+" : String(value.total)
    return `${value.items.length}${value.hasMore ? "+" : ""}`
  }
  const openCount = (kind: "issues" | "pulls") => {
    if (data().workFinds?.[kind]) return loadedCount(data()[kind].open)
    const totals = data().workCounts
    if (totals.value) return String(totals.value[kind])
    return totals.status === "error" ? loadedCount(data()[kind].open) : "…"
  }
  const issueCounts = () => ({ open: openCount("issues"), closed: loadedCount(data().issues.closed) })
  const pullCounts = () => ({ open: openCount("pulls"), closed: loadedCount(data().pulls.closed) })
  // Loaded list rows seed detail headers while the full detail loads.
  const listed = <T,>(lists: ResourceState<Paginated<T>>[], match: (item: T) => boolean) =>
    lists.flatMap((list) => list.value?.items ?? []).find(match)
  const issueSummary = createMemo(() => listed([data().issues.open, data().issues.closed], (item) => item.number === issueNumber()))
  const pullSummary = createMemo(() => listed([data().pulls.open, data().pulls.closed], (item) => item.number === pullNumber()))
  const commitSummary = createMemo(() => listed([data().commits], (item) => item.sha === commitSha()))
  const runSummary = createMemo(() => listed([data().runs], (item) => item.id === runId()))
  const supportedTabs = () => tabs.filter((tab) => tab.page !== (props.code ? "overview" : "code"))
  const baseTabs = requestedActions || focus() ? supportedTabs() : supportedTabs().filter((tab) => tab.page !== "actions")
  const sectionAvailable = (...resources: ResourceState<{ items: readonly unknown[]; hasMore: boolean }>[]) =>
    resources.some(
      (resource) => resource.status === "error" || Boolean(resource.value && (resource.value.items.length > 0 || resource.value.hasMore)),
    )
  const navigationTabs = createMemo<{ repository: string; tabs: typeof tabs; resolved: boolean }>(
    (previous) => {
      const current = data()
      const repository = current.repo.nameWithOwner
      const conditional = [current.issues.open, current.issues.closed, current.pulls.open, current.pulls.closed, current.runs]
      const pending = operations().refresh.status === "loading" || conditional.some((resource) => resource.status === "loading")
      // Freeze availability across partial refresh responses; unknown initial tabs stay hidden until availability is known.
      if (pending && previous.repository === repository && previous.resolved) return previous
      if (pending && conditional.some((resource) => resource.value === undefined)) return { repository, tabs: baseTabs, resolved: false }
      const available = supportedTabs().filter((tab) => {
        if (tab.page === "actions")
          return (
            requestedActions ||
            !!current.workFinds?.actions ||
            (focusLaunch && navigation().page === "actions") ||
            sectionAvailable(current.runs)
          )
        return true
      })
      if (
        previous.repository === repository &&
        previous.resolved &&
        available.length === previous.tabs.length &&
        available.every((tab, index) => tab.page === previous.tabs[index]?.page)
      )
        return previous
      return { repository, tabs: available, resolved: true }
    },
    { repository: "", tabs: baseTabs, resolved: false },
  )
  const visibleTabs = () => navigationTabs().tabs
  const overviewDocuments = () => data().documents.value ?? []
  const viewableOverviewDocuments = () => [...overviewDocuments(), ...(data().linkedDocuments ?? [])]
  const currentOverviewDocument = createMemo(
    () => viewableOverviewDocuments().find((document) => document.id === overviewDocument()) ?? overviewDocuments()[0],
  )
  const sharedReadme = createMemo(() => {
    const doc = currentOverviewDocument()
    const state = codeState()
    const file = state?.file
    return !!(
      config().renderCodeMarkdown &&
      file &&
      file.entry.kind === "file" &&
      doc?.blobSha &&
      doc.resource.status === "ready" &&
      doc.repository === data().repo.nameWithOwner &&
      doc.ref === state.snapshot?.commit &&
      doc.blobSha === file.entry.sha &&
      doc.path === file.entry.path &&
      /\.(md|markdown|mdown|mkd)$/i.test(doc.path) &&
      file.resource.status !== "error" &&
      file.resource.value?.kind !== "unsupported"
    )
  })
  const activeResource = (): ResourceState<unknown> | undefined => {
    if (diffTarget()) return diffResource()
    if (activeRunId()) return runDetail()[runDetailPart()]
    if (activeCommitSha()) return commitResource()
    if (activePullNumber()) {
      const part = pullDetailPart()
      return part === "pull" ? pullResource() : pullDetail()[part]
    }
    if (activeIssueNumber()) {
      const part = issueDetailPart()
      return part === "issue" ? issueDetail().resource : issueDetail()[part]
    }
    if (readingOverview())
      return data().documents.status !== "ready" ? data().documents : (currentOverviewDocument()?.resource ?? data().documents)
    if (page() === "code") return codeState()?.file?.resource ?? codeState()?.directory
    if (page() === "commits") return data().commits
    if (page() === "issues") return issues()
    if (page() === "pulls") return pulls()
    if (page() === "actions") return data().runs
    return undefined
  }
  let resuming = props.resume === true && startingState.page !== homePage
  let onDetailReady = initialNavigation?.onDetailReady
  createEffect(() => {
    if (!resuming && !onDetailReady) return
    const current = navigation()
    if (
      current.page !== startingState.page ||
      current.details?.[current.page] !== startingState.details?.[startingState.page] ||
      current.diffs?.[current.page] !== startingState.diffs?.[startingState.page]
    ) {
      resuming = false
      return
    }
    const resource = diffTarget()
      ? diffResource()
      : activeRunId()
        ? runDetail().resource
        : activeCommitSha()
          ? commitResource()
          : activePullNumber()
            ? pullResource()
            : activeIssueNumber()
              ? issueDetail().resource
              : activeResource()
    if (resource?.status === "ready" && onDetailReady) {
      untrack(onDetailReady)
      onDetailReady = undefined
    }
    if (!resuming || !resource || resource.status === "loading") return
    resuming = false
    if (resource.status !== "error") return
    setNavigation({ page: homePage, document: overviewDocuments()[0]?.id })
    setToast({ id: ++toastId, title: "Could not resume page", message: resource.message })
  })
  const retryTarget = (): RepositoryResource | undefined => {
    if (readingOverview()) {
      const document = currentOverviewDocument()
      return data().documents.status === "ready" && document ? { kind: "document", id: document.id } : { kind: "documents" }
    }
    if (page() === "commits") return { kind: "commits" }
    if (page() === "issues") return { kind: "issues", state: issueState() }
    if (page() === "pulls") return { kind: "pulls", state: pullState() }
    if (page() === "actions") return { kind: "runs" }
    return undefined
  }
  const statusKind = (): StatusKind | undefined => {
    const pendingDraft = pendingDraftUpdates().find((pending) => pending.repository === data().repo.nameWithOwner)
    if (pendingDraft) return pendingDraft.draft ? "marking-draft" : "marking-ready"
    if (postingInline()?.repository === data().repo.nameWithOwner) return "posting-comment"
    if ([...replyDrafts.posting()].some((key) => key.startsWith(`${data().repo.id}:`))) return "posting-comment"
    if (reviewSubmitting()?.repository === data().repo.nameWithOwner) return "submitting-review"
    if (pendingMerges().some((pending) => pending.repository === data().repo.nameWithOwner)) return "merging-pull"
    const pendingAction = pendingIssueActions().find((action) => action.repository === data().repo.nameWithOwner)
    if (pendingAction)
      return pendingAction.kind === "assignees"
        ? "updating-issue"
        : pendingAction.kind === "duplicate"
          ? "marking-duplicate"
          : pendingAction.kind === "comment"
            ? "posting-comment"
            : pendingAction.kind === "close"
              ? pendingAction.parent === "pull"
                ? "closing-pull"
                : "closing-issue"
              : pendingAction.parent === "pull"
                ? "reopening-pull"
                : "reopening-issue"
    if (overlay() === "issue-action") {
      const action = issueAction()
      if (action && props.getIssueAction?.(action.number, action.parent).operation.status === "loading")
        return action.kind === "assignees"
          ? "updating-issue"
          : action.kind === "duplicate"
            ? "marking-duplicate"
            : action.kind === "comment"
              ? "posting-comment"
              : action.kind === "close"
                ? action.parent === "pull"
                  ? "closing-pull"
                  : "closing-issue"
                : action.parent === "pull"
                  ? "reopening-pull"
                  : "reopening-issue"
      return undefined
    }
    if (overlay() === "issue-actions") return undefined
    const current = operations()
    if (current.refresh.status === "loading" && !activeRunId()) return "refreshing"
    if (current.branch.status === "loading") return "switching-branch"
    if (page() === "code" && !diffTarget() && props.code?.refreshing()) return "refreshing"
    const resource = activeResource()
    if (resource?.status === "loading") {
      if (diffTarget()) return resource.value === undefined ? "loading-resource" : "refreshing"
      if (resource.phase === "pagination") return "loading-more"
      if (activeRunId() && resource.value !== undefined) return undefined
      if (activeCommitSha() && resource.value !== undefined) return "refreshing"
      if (activePullNumber() && pullResource().value) {
        if (pullRefresh()?.number === activePullNumber() || resource.value !== undefined) return "refreshing"
        return "loading-resource"
      }
      if (activeIssueNumber() && issueDetail().resource.value) {
        if (issueRefresh()?.number === activeIssueNumber() || resource.value !== undefined) return "refreshing"
        return "loading-resource"
      }
      return resource.value === undefined ? undefined : "loading-resource"
    }
    return undefined
  }
  const statusDetail = () => {
    if (diffTarget()) return "diff"
    if (activeRunId()) return "workflow run"
    if (activeCommitSha()) return "commit"
    if (activePullNumber())
      return pullDetailPart() === "pull" ? "pull request" : pullDetailPart() === "context" ? "merge readiness" : pullDetailPart()
    if (activeIssueNumber()) return issueDetailPart()
    if (readingOverview())
      return data().documents.status === "ready" ? (currentOverviewDocument()?.label ?? "documentation") : "documentation"
    if (page() === "code") return codeState()?.file ? "file" : "directory"
    if (page() === "commits") return "commits"
    if (page() === "issues") return `${issueState()} issues`
    if (page() === "pulls") return `${pullState()} pull requests`
    if (page() === "actions") return "workflow runs"
    return undefined
  }
  const status = createMemo(statusKind)
  const detailPage = () => Boolean(activeRunId() || activeCommitSha() || activeIssueNumber() || activePullNumber()) && !diffTarget()
  const statusError = () => {
    if (status()) return undefined
    if (!detailPage()) {
      const resource = activeResource()
      if (resource?.status === "error" && resource.value !== undefined)
        return `${resource.phase === "pagination" ? "Load more failed" : "Refresh failed"} — ${statusDetail()}: ${resource.message}`
      return undefined
    }
    const resource = activeResource()
    if (resource?.status === "error") return resource.message
    if (activeIssueNumber()) {
      const permissionsError = issueDetail().resource.value?.permissionsError
      return permissionsError ? `Issue actions unavailable: ${permissionsError}` : undefined
    }
    const permissionsError = activePullNumber() ? pullDetail().resource.value?.permissionsError : undefined
    return permissionsError ? `Pull request actions unavailable: ${permissionsError}` : undefined
  }
  createEffect(
    on(navigation, (current) => setToastState((notice) => (notice?.navigation === current ? notice : undefined)), { defer: true }),
  )
  createEffect(
    on(
      () => operations().refresh,
      (result) => {
        if (result.status === "loading") setToast(undefined)
        if (result.status === "error") setToast({ id: ++toastId, title: "Refresh failed", message: result.message, retry: true })
      },
    ),
  )
  createEffect(
    on(
      () => operations().branch,
      (result) => {
        if (result.status === "loading") setToast(undefined)
        if (result.status === "error") setToast({ id: ++toastId, title: "Branch switch failed", message: result.message })
      },
    ),
  )
  createEffect(() => {
    const current = data()
    const repository = current.repo.nameWithOwner
    if (defaultStateRepository !== repository) {
      defaultStateRepository = repository
      issueDefaultResolved = false
      pullDefaultResolved = false
      setIssueState("open")
      setPullState("open")
    }

    if (
      !issueDefaultResolved &&
      current.issues.open.status === "ready" &&
      current.issues.closed.status === "ready" &&
      (current.issues.open.value.items.length > 0 || current.issues.closed.value.items.length > 0) &&
      (current.issues.open.value.items.length > 0 || !current.issues.open.value.hasMore)
    ) {
      issueDefaultResolved = true
      if (current.issues.open.value.items.length === 0 && current.issues.closed.value.items.length > 0) setIssueState("closed")
    }

    if (
      !pullDefaultResolved &&
      current.pulls.open.status === "ready" &&
      current.pulls.closed.status === "ready" &&
      (current.pulls.open.value.items.length > 0 || current.pulls.closed.value.items.length > 0)
    ) {
      pullDefaultResolved = true
      if (current.pulls.open.value.items.length === 0 && current.pulls.closed.value.items.length > 0) setPullState("closed")
    }
  })

  createEffect(() => {
    if (!initialPagePending() || !navigationTabs().resolved) return
    batch(() => {
      if (visibleTabs().some((tab) => tab.page === initialPage)) setNavigation((state) => navigate(state, initialPage))
      setInitialPagePending(false)
    })
  })

  createEffect(on(page, (current) => props.onPageChange?.(current), { defer: true }))

  createEffect(() => {
    if (visibleTabs().some((tab) => tab.page === page())) return
    setNavigation((state) => navigate(back(state), homePage))
    if (
      overlay() === "issue-references" ||
      overlay() === "edit-comment" ||
      overlay() === "edit-comment-picker" ||
      overlay() === "reply-picker" ||
      overlay() === "issue-actions" ||
      overlay() === "edit-text" ||
      overlay() === "issue-action" ||
      overlay() === "pull-merge" ||
      overlay() === "pull-draft" ||
      overlay() === "pull-review" ||
      overlay() === "review-reply" ||
      overlay() === "reply-confirm" ||
      overlay() === "review-comment" ||
      overlay() === "inline-confirm" ||
      overlay() === "inline-retry" ||
      overlay() === "new-issue" ||
      overlay() === "new-issue-templates" ||
      overlay() === "new-pull-templates" ||
      overlay() === "new-pull"
    ) {
      setInlineRetry()
      setInlineConfirm()
      setOverlay()
      setIssueAction()
      setMergeTarget()
      setDraftTarget()
    }
  })

  createEffect(() => {
    if (data().documents.status !== "ready") return
    if (!viewableOverviewDocuments().some((document) => document.id === overviewDocument())) {
      const first = overviewDocuments()[0]?.id
      if (overviewDocument() !== first) setOverviewDocument(first)
      overviewScroll?.scrollTo(0)
    }
  })

  onCleanup(() => {
    disposed = true
    props.onCloseDiff?.()
    props.onCloseRun?.()
    props.onCloseCommit?.()
    props.onCloseIssue?.()
    props.onClosePull?.()
  })

  const closeDetail = () =>
    batch(() => {
      const detail = navigation().details?.[page()]
      const next = back(navigation())
      setNavigation(next)
      if (detail?.kind === "run") props.onCloseRun?.()
      if (detail?.kind === "commit") props.onCloseCommit?.()
      if (detail?.kind === "issue") {
        props.onCloseIssue?.()
        setRevealActivity()
      }
      if (detail?.kind === "pull") {
        props.onClosePull?.()
        setRevealActivity()
      }
      ensureDetail(next.details?.[next.page])
    })
  const ensureDetail = (restored?: DetailTarget) => {
    if (restored?.kind === "run" && props.runDetail?.id !== restored.id) void props.onLoadRun?.(restored.id)
    if (restored?.kind === "commit" && props.commitDetail?.sha !== restored.sha) void props.onLoadCommit?.(restored.sha)
    if (restored?.kind === "issue" && props.issueDetail?.number !== restored.number) void props.onLoadIssue?.(restored.number)
    if (restored?.kind === "pull" && props.pullDetail?.number !== restored.number) void props.onLoadPull?.(restored.number)
  }
  const restoreNavigation = (next: NavigationState) =>
    batch(() => {
      setNavigation(next)
      ensureDetail(next.details?.[next.page])
      const diff = next.diffs?.[next.page]
      if (diff) {
        const loaded = props.diffs?.[diff.kind]?.target
        if (!loaded || !sameDiff(loaded, diff)) void props.onLoadDiff?.(diff)
      }
    })
  const selectPage = (next: Page) =>
    batch(() => {
      setInitialPagePending(false)
      restoreNavigation(navigate(navigation(), next))
    })
  const atEntry = () => !!props.onReturnToRepository && atRepositoryEntry(navigation(), repositoryEntry)
  const canGoBack = () =>
    Boolean(diffTarget() || codeBack() || atEntry() || navigation().details?.[page()] || navigation().pageOrigin?.page === page())
  const goBack = () => {
    if (diffTarget()) closeDiff()
    else if (codeBack()) {
      const file = codeState()?.file
      if (codeFilesFocused()) void props.code?.back()
      else if (file) props.code?.select(file.entry.path)
      setCodeSidebarHidden(false)
      setCodePane("files")
    } else if (atEntry()) props.onReturnToRepository?.()
    else if (navigation().details?.[page()]) closeDetail()
    else restoreNavigation(back(navigation()))
  }
  const selectHeaderPage = (next: Page) => {
    if (initialPagePending() || next !== page()) return selectPage(next)
    goBack()
  }
  const movePage = (delta: number) => {
    const available = visibleTabs()
    const current = Math.max(
      0,
      available.findIndex((tab) => tab.page === page()),
    )
    selectPage(available[(current + delta + available.length) % available.length]!.page)
  }
  const openInbox = () => {
    if (overlay() !== undefined || !props.onInbox) return false
    props.onInbox(navigation(), props.onReturnToRepository ? repositoryEntry : undefined)
  }
  const openRepositoryPicker = () => {
    if (overlay() !== undefined || !props.onSwitchRepository) return false
    setOverlay("switch-repo")
    void props.onRefreshRecentRepositories?.().catch(() => {})
  }
  const filterKind = (): FilterKind | undefined => {
    if (diffTarget() || activeIssueNumber() || activePullNumber() || activeRunId() || initialPagePending()) return
    const current = page()
    if (current === "actions") return current
    if (props.onWorkFindChange && (current === "issues" || current === "pulls")) return current
  }
  const [localRunFilter, setLocalRunFilter] = createSignal("")
  const [findDraft, setFindDraft] = createSignal<{ kind: FilterKind; query: string }>()
  const findOpen = createMemo(() => findDraft()?.kind)
  const filterQuery = (kind: FilterKind) => data().workFinds?.[kind] ?? (kind === "actions" ? localRunFilter() : "")
  const runMatches = createMemo(() => {
    const query = filterQuery("actions")
    if (!query) return
    const runs = data().runs.value
    const terms = runs?.filter?.terms ?? query.toLowerCase().split(/\s+/)
    return { query, items: filterRuns(runs?.items ?? [], terms) }
  })
  createEffect(() => {
    if (findOpen() && (findOpen() !== filterKind() || overlay() !== undefined)) setFindDraft(undefined)
  })
  const openFilter = () => {
    const kind = filterKind()
    if (overlay() !== undefined || !kind) return false
    setFindDraft({ kind, query: filterQuery(kind) })
  }
  const canOpenNewIssue = () => page() === "issues" && !diffTarget() && !activeIssueNumber()
  const newIssueDrafts = props.newIssueDrafts ?? createComposeDrafts({ storage: false })
  const [newIssueDraft, setNewIssueDraft] = createSignal<ComposeDraft>()
  const [newIssueTemplates, setNewIssueTemplates] = createSignal<IssueTemplate[]>()
  const showNewIssue = (draft: ComposeDraft) => {
    setNewIssueDraft(draft)
    setOverlay("new-issue")
  }
  const openNewIssue = () => {
    if (overlay() !== undefined || !canOpenNewIssue()) return false
    const repositoryId = data().repo.id
    const current = () => !disposed && canOpenNewIssue() && data().repo.id === repositoryId
    void newIssueDrafts.load({ repositoryId }).then(async (draft) => {
      if (!current() || overlay() !== undefined) return
      if (draft.title || draft.body || !props.onLoadIssueTemplates) return showNewIssue(draft)
      setNewIssueTemplates(undefined)
      setOverlay("new-issue-templates")
      const templates = await props.onLoadIssueTemplates().catch(() => [])
      if (!current() || overlay() !== "new-issue-templates") return
      if (templates.length) setNewIssueTemplates(templates)
      else showNewIssue(draft)
    })
  }
  const chooseNewIssueTemplate = (template: IssueTemplate | undefined) => {
    const draft = { title: template?.title ?? "", body: template?.body ?? "" }
    if (template) newIssueDrafts.set({ repositoryId: data().repo.id }, draft)
    showNewIssue(draft)
  }
  const createIssue = async (title: string, body: string) => {
    const repositoryId = data().repo.id
    const issue = await props.onCreateIssue!(title, body)
    newIssueDrafts.set({ repositoryId }, { title: "", body: "" })
    return issue
  }
  const canOpenNewPull = () => page() === "pulls" && !diffTarget() && !activePullNumber() && !!props.onComparePull
  const [newPullLocalBranch, setNewPullLocalBranch] = createSignal<string>()
  const [newPullPushable, setNewPullPushable] = createSignal(false)
  const newPullPush = (): PullPush | undefined => {
    const local = props.localRepository
    const run = props.onRunCommand
    const repository = data().repo.nameWithOwner
    if (!run || !local || !newPullPushable() || !matchesLocalRepository(local, repository)) return undefined
    // origin is the browsed repository, as matchesLocalRepository just checked.
    return {
      action: (branch) => ({
        title: `Push ${branch} to ${repository}`,
        detail: pushCommandLine(branch),
        command: () => pushCommand(local.directory, branch),
      }),
      onRun: run,
      onCaptureCancel: props.onCommandCaptureCancel,
      onCopy: props.onCopyToClipboard,
    }
  }
  const newPullDrafts = props.newPullDrafts ?? createComposeDrafts({ storage: false })
  const [newPullTemplates, setNewPullTemplates] = createSignal<PullRequestTemplate[]>()
  const [newPullTemplate, setNewPullTemplate] = createSignal<string>()
  const openNewPull = (requestedHead?: string) => {
    if (overlay() !== undefined || !canOpenNewPull()) return false
    const repo = data().repo
    const current = () => !disposed && canOpenNewPull() && data().repo.id === repo.id
    setNewPullReturn()
    setNewPullTemplate()
    const local =
      props.onLoadLocalBranch && matchesLocalRepository(props.localRepository, repo.nameWithOwner)
        ? props.onLoadLocalBranch().catch(() => undefined)
        : Promise.resolve(undefined)
    void local.then(async (checkedOut) => {
      const branch = requestedHead ?? checkedOut
      const pushable = !!checkedOut && checkedOut === branch
      const upstream = pushable ? await props.onLoadBranchUpstream?.(checkedOut).catch(() => undefined) : undefined
      if (!current() || overlay() !== undefined) return
      setNewPullLocalBranch(branch)
      setNewPullPushable(pushable && pushableToOrigin(checkedOut, upstream))
      if (!props.onLoadPullTemplates) return setOverlay("new-pull")
      setNewPullTemplates(undefined)
      setOverlay("new-pull-templates")
      const waiting = () => current() && overlay() === "new-pull-templates"
      const browsed = { id: repo.id, nodeId: repo.nodeId, nameWithOwner: repo.nameWithOwner, defaultBranch: repo.defaultBranch }
      const base = (await props.onLoadPullRepositories?.().catch(() => undefined))?.bases[0] ?? browsed
      const templates = await props.onLoadPullTemplates(base).catch(() => [])
      if (!waiting()) return
      if (templates.length < 2) {
        setNewPullTemplate(templates[0]?.body)
        return setOverlay("new-pull")
      }
      const head = branch && branch !== repo.defaultBranch ? branch : undefined
      const draft = head ? await newPullDrafts.load({ repositoryId: base.id, head: pullHeadRef(base, browsed, head) }) : undefined
      if (!waiting()) return
      if (draft?.title || draft?.body) return setOverlay("new-pull")
      setNewPullTemplates(templates)
    })
  }
  const chooseNewPullTemplate = (template: PullRequestTemplate | undefined) => {
    setNewPullTemplate(template?.body)
    setOverlay("new-pull")
  }
  const createPull = async (repository: PullRepository, pull: NewPull) => {
    const origin = data().repo.id
    const created = await props.onCreatePull!(repository, pull)
    newPullDrafts.set({ repositoryId: repository.id, head: pull.head }, { title: "", body: "" })
    if (repository.id !== origin && !disposed && !renderer.isDestroyed)
      setToast({
        id: ++toastId,
        title: created.draft ? "Draft pull request created" : "Pull request created",
        message: `${repository.nameWithOwner}#${created.number}`,
        duration: 2000,
        tone: "success",
      })
    return created
  }
  const createNew = () => (page() === "pulls" ? openNewPull() : openNewIssue())
  const createContextItems = (): ContextMenuItem[] =>
    canOpenNewIssue()
      ? [{ label: "New issue", run: openNewIssue }]
      : canOpenNewPull()
        ? [{ label: "New pull request", run: () => openNewPull() }]
        : []
  const filterDisabled = () => operations().refresh.status === "loading" || operations().branch.status === "loading"
  const applyFilter = (kind: FilterKind, query: string) => {
    if (filterDisabled()) return
    if (props.onWorkFindChange) props.onWorkFindChange(kind, query)
    else if (kind === "actions") setLocalRunFilter(query)
    setFindDraft(undefined)
  }
  const clearFilter = () => {
    const kind = filterKind()
    if (!kind || !filterQuery(kind)) return false
    applyFilter(kind, "")
  }
  const findContextItems = (): ContextMenuItem[] => (filterKind() ? [{ label: "Filter…", run: openFilter }] : [])
  const openBranchPicker = () => {
    if (overlay() !== undefined || (page() !== "commits" && page() !== "code") || activeCommitSha() || diffTarget()) return false
    if (props.canSwitchBranch === false) return
    const branches = data().branches
    if (branches.status === "error" && branches.phase === "load") props.onRetryResource?.({ kind: "branches" })
    if (branches.value) setOverlay("branch-picker")
  }
  const codeLink = (entry?: TreeEntry) => {
    const state = codeState()
    return state && codeUrl(data().repo, state, entry)
  }
  const openCodeLink = (entry?: TreeEntry) => {
    const url = codeLink(entry)
    if (url) void openInBrowser(undefined, undefined, undefined, url)
  }
  const copyCodeLink = (entry?: TreeEntry) => {
    const url = codeLink(entry)
    if (url) void copyToClipboard(url, "URL")
  }
  const quit = () => (props.onQuit ? props.onQuit() : renderer.destroy())
  let openingBrowser = false
  const openInBrowser = async (target?: string | number, repository?: string, view?: "diff", directUrl?: string) => {
    const open = directUrl ? () => props.onOpenUrl?.(directUrl) : () => props.onOpenInBrowser?.(target, repository, view)
    if (openingBrowser || !(directUrl ? props.onOpenUrl : props.onOpenInBrowser)) return
    openingBrowser = true
    const origin = navigation()
    const label =
      typeof target === "number" ? `${repository ? repository + "#" : "#"}${target}` : (target?.slice(0, 7) ?? data().repo.nameWithOwner)
    try {
      await open()
      if (!renderer.isDestroyed && navigation() === origin)
        setToast({ id: ++toastId, title: "Opened on GitHub", message: label, duration: 2000, tone: "success" })
    } catch (error) {
      if (!renderer.isDestroyed && navigation() === origin)
        setToast({ id: ++toastId, title: "Could not open GitHub", message: error instanceof Error ? error.message : "Unknown error" })
    } finally {
      openingBrowser = false
    }
  }
  const openCurrentDiffGitHub = (target = diffTarget()) => {
    if (!target) return
    const id = target.kind === "pull" ? target.number : target.kind === "commit" ? target.sha : target.pullNumber
    const path =
      target.kind === "compare" && target.pullNumber !== undefined
        ? `pull/${target.pullNumber}/changes/${target.base}..${target.head}`
        : target.fileHash && target.kind === "pull"
          ? `pull/${target.number}/files`
          : target.fileHash && target.kind === "commit"
            ? `commit/${target.sha}`
            : undefined
    const url = path ? `${data().repo.url}/${path}${target.fileHash ? `#diff-${target.fileHash}` : ""}` : undefined
    void openInBrowser(id ?? (target.kind === "compare" ? `compare/${target.base}...${target.head}` : undefined), undefined, "diff", url)
  }
  const openDiffTool = async (target: DiffTarget) => {
    const origin = navigation()
    try {
      await openExternalDiff({ terminal: renderer, command: config().diffViewerCommand, content: resourceForDiff(target).value })
    } catch (error) {
      if (!disposed && !renderer.isDestroyed && navigation() === origin) {
        if (error instanceof DiffViewerSetupRequiredError) setOverlay("diff-viewer-setup")
        else
          setToast({
            id: ++toastId,
            title: "External tool unavailable",
            message: error instanceof Error ? error.message : String(error),
            tone: "error",
          })
      }
    }
  }
  let copying = false
  const copyToClipboard = async (value: string, label: "SHA" | "URL" | "Text") => {
    if (copying) return
    copying = true
    const origin = navigation()
    try {
      const notice = await copyText(renderer, props.onCopyToClipboard, value, label)
      if (notice && navigation() === origin) setToast({ id: ++toastId, ...notice })
    } finally {
      copying = false
    }
  }
  const keys = useKeybindings()
  const cloneAvailable = () => (page() === "code" || page() === "overview") && !diffTarget() && canClone()
  const hasRepositoryActions = () => page() === "code" && !diffTarget() && !!(cloneAvailable() || props.repositoryStar)
  const selectRepositoryStar = () => {
    const star = props.repositoryStar
    if (star?.state()?.status === "error") void star.load()
    else void star?.toggle()
  }
  const cloneRepository = () => {
    if (!cloneAvailable()) return false
    const repository = data().repo.nameWithOwner
    openCommand({
      title: `Clone ${repository}`,
      destination: cloneDestination(repository.split("/")[1]!, props.cwd!),
      command: (destination) => cloneCommand(repository, destination, props.cwd!),
    })
  }
  const [contextMenu, setContextMenu] = createSignal<{
    origin: NavigationState
    repository: string
    position: MousePosition
    items: ContextMenuItem[]
    valid: () => boolean
  }>()
  const closeContextMenu = () => {
    setOverlay()
    setContextMenu()
  }
  const ownsContextMenu = (menu: NonNullable<ReturnType<typeof contextMenu>>) =>
    navigation() === menu.origin && data().repo.nameWithOwner === menu.repository && menu.valid()
  const openContextMenu = (position: MousePosition, items: ContextMenuItem[], valid: () => boolean) => {
    if (overlay() || !valid()) return
    setContextMenu({ origin: navigation(), repository: data().repo.nameWithOwner, position, items, valid })
    setOverlay("context-menu")
  }
  createEffect(() => {
    const menu = contextMenu()
    if (overlay() === "context-menu" && menu && !ownsContextMenu(menu)) closeContextMenu()
  })
  const backContextItems = (): ContextMenuItem[] => (canGoBack() ? [{ label: "Back", run: goBack }] : [])
  const commentContextItems = (): ContextMenuItem[] =>
    canComment()
      ? [
          {
            label: "Add comment",
            run: openComment,
            get disabled() {
              return !canComment()
            },
          },
        ]
      : []
  const issueActionsContextItems = (): ContextMenuItem[] =>
    (activeIssueNumber() || activePullNumber()) && !diffTarget() && hasIssueActions()
      ? [
          {
            label: "Actions…",
            run: () => {
              if (hasIssueActions()) setOverlay("issue-actions")
            },
            get disabled() {
              return !hasIssueActions()
            },
          },
        ]
      : []
  const referencesContextItems = (): ContextMenuItem[] =>
    (activeIssueNumber() || activePullNumber() || activeCommitSha()) && !diffTarget() && activeMenuItems().length
      ? [
          {
            label: "References…",
            run: () => {
              if (activeMenuItems().length) setOverlay("issue-references")
            },
            get disabled() {
              return !activeMenuItems().length
            },
          },
        ]
      : []
  const timelineContextItems = (): ContextMenuItem[] =>
    (activeIssueNumber() || activePullNumber()) && !diffTarget()
      ? [
          {
            label: timelineCollapsed() ? "Expand" : "Collapse",
            run: () => setTimelineCollapsed((collapsed) => !collapsed),
          },
        ]
      : []
  const openMessageContext = (target: ReactionTarget, body: string, position: MousePosition) => {
    const message = () => reactionMessages().find((message) => sameReactionTarget(message.target, target))
    if (!message()) return
    const commentId = target.kind === "review-comment" ? target.id : undefined
    const thread = commentId ? replyThreads().find((thread) => thread.comments.some((comment) => comment.id === commentId)) : undefined
    openContextMenu(
      position,
      [
        ...((target.kind === "issue" || target.kind === "pull") && canEditText()
          ? [
              {
                label: "Edit title and description…",
                run: () => openTextEditor("body"),
                get disabled() {
                  return !canEditText()
                },
              },
            ]
          : []),
        ...(target.kind === "comment" && editableComments().some((c) => c.id === target.id && c.nodeId === target.nodeId)
          ? [
              {
                label: "Edit comment…",
                run: () => openCommentEditor(target.id),
                get disabled() {
                  return !editableComments().some((c) => c.id === target.id && c.nodeId === target.nodeId)
                },
              },
            ]
          : []),
        ...(thread ? [{ label: "Reply in thread…", run: () => openReply(thread.id, commentId) }] : []),
        {
          label: "React",
          run: () => openReactions(target),
          get disabled() {
            return message()?.state.canReact === false || props.getReactionAction?.(target).operation.status === "loading"
          },
        },
        { label: "Copy text", run: () => void copyToClipboard(body, "Text"), disabled: !body },
        ...commentContextItems(),
        ...issueActionsContextItems(),
        ...referencesContextItems(),
        ...timelineContextItems(),
        ...backContextItems(),
      ],
      () => !!message(),
    )
  }
  const openRowContext = (kind: "commit" | "issue" | "pull" | "run", id: string | number, position: MousePosition) => {
    const valid = () => {
      if (kind === "commit")
        return page() === "commits" && !activeCommitSha() && !!data().commits.value?.items.some((commit) => commit.sha === id)
      if (kind === "issue")
        return page() === "issues" && !activeIssueNumber() && !!issues().value?.items.some((issue) => issue.number === id)
      if (kind === "pull") return page() === "pulls" && !activePullNumber() && !!pulls().value?.items.some((pull) => pull.number === id)
      return page() === "actions" && !activeRunId() && !!data().runs.value?.items.some((run) => run.id === id)
    }
    const open = () => {
      if (kind === "commit") openCommit(String(id))
      else if (kind === "issue") openIssue(Number(id))
      else if (kind === "pull") openPull(Number(id))
      else openRun(Number(id))
    }
    const items: ContextMenuItem[] = [{ label: "Open", run: open }]
    if (kind === "commit" || kind === "pull")
      items.push({
        label: "View diff",
        disabled: !props.onLoadDiff,
        run: () => viewDiff(kind === "commit" ? { kind, sha: String(id) } : { kind, number: Number(id) }),
      })
    const copy =
      kind === "commit" ? String(id) : kind === "issue" ? issueUrl(Number(id)) : kind === "pull" ? pullUrl(Number(id)) : runUrl(Number(id))
    items.push(
      { label: "Copy " + (kind === "commit" ? "SHA" : "URL"), run: () => void copyToClipboard(copy, kind === "commit" ? "SHA" : "URL") },
      {
        label: "Open on GitHub",
        run: () => void openInBrowser(kind === "run" ? `actions/runs/${id}` : id),
        disabled: !props.onOpenInBrowser,
      },
    )
    items.push(...createContextItems(), ...findContextItems())
    openContextMenu(position, items, valid)
  }
  const openPageContext = (position: MousePosition) => {
    if (diffTarget()) {
      openContextMenu(position, backContextItems(), canGoBack)
      return
    }
    const sha = activeCommitSha()
    const issue = activeIssueNumber()
    const pull = activePullNumber()
    const run = activeRunId()
    const items: ContextMenuItem[] = []
    if (sha) {
      items.push(
        { label: "View diff", run: () => viewDiff({ kind: "commit", sha }), disabled: !props.onLoadDiff },
        { label: "Open on GitHub", run: () => void openInBrowser(sha), disabled: !props.onOpenInBrowser },
        { label: "Copy SHA", run: () => void copyToClipboard(sha, "SHA") },
      )
    } else if (issue || pull) {
      const number = (issue ?? pull)!
      if (pull) items.push({ label: "View diff", run: () => viewDiff({ kind: "pull", number }), disabled: !props.onLoadDiff })
      items.push(
        { label: "Open on GitHub", run: () => void openInBrowser(number), disabled: !props.onOpenInBrowser },
        { label: "Copy URL", run: () => void copyToClipboard(issue ? issueUrl(number) : pullUrl(number), "URL") },
      )
    } else if (run) {
      items.push(
        { label: "Open on GitHub", run: () => void openInBrowser(`actions/runs/${run}`), disabled: !props.onOpenInBrowser },
        { label: "Copy URL", run: () => void copyToClipboard(runUrl(run), "URL") },
      )
    } else if (readingOverview()) {
      items.push(
        { label: "Open on GitHub", run: () => void openInBrowser(), disabled: !props.onOpenInBrowser },
        { label: "Copy repository URL", run: () => void copyToClipboard(data().repo.url, "URL") },
      )
    }
    if (cloneAvailable())
      items.push({
        label: "Clone repository",
        run: cloneRepository,
        get disabled() {
          return !cloneAvailable()
        },
      })
    items.push(
      ...createContextItems(),
      ...findContextItems(),
      ...commentContextItems(),
      ...issueActionsContextItems(),
      ...referencesContextItems(),
      ...timelineContextItems(),
      ...backContextItems(),
    )
    if (items.length) openContextMenu(position, items, () => true)
  }
  const pageMouse = mouseContextMenu(openPageContext, () => overlay() === undefined, navigation)
  createEffect(() => {
    navigation()
    overlay()
    pageMouse.onMouseDrag()
  })
  const [shortcutTipDismissed, setShortcutTipDismissed] = createSignal(false)
  let shortcutTipTimer: ReturnType<typeof setTimeout> | undefined
  const dismissShortcutTip = () => {
    clearTimeout(shortcutTipTimer)
    setShortcutTipDismissed(true)
  }
  onCleanup(() => clearTimeout(shortcutTipTimer))
  const shortcutTip = () => {
    if (
      !props.onShortcutTipShown ||
      shortcutTipDismissed() ||
      config().showStatusBarHints ||
      overlay() !== undefined ||
      initialPagePending() ||
      activeResource()?.status !== "ready"
    )
      return undefined
    const settings = keys.key("global.settings")
    return settings ? `Tip: Turn on Shortcut hints in Settings (${settings})` : "Tip: Turn on Shortcut hints in Settings"
  }
  const shortcutTipShown = () => {
    if (shortcutTipTimer !== undefined || shortcutTipDismissed()) return
    shortcutTipTimer = setTimeout(dismissShortcutTip, 45_000)
    props.onShortcutTipShown?.()
  }
  const openSettings = () => {
    if (shortcutTipTimer !== undefined) dismissShortcutTip()
    setOverlay("settings")
  }
  const shortcutHint = () => {
    if (!config().showStatusBarHints) return undefined
    const hint = (...entries: HintEntry[]) => keys.hints(...entries)
    if (findOpen()) return hint(["input.submit", "search"], ["dialog.close", "cancel"])
    const open: HintEntry = ["navigation.activate", "open"]
    const back: HintEntry = ["navigation.back", "back"]
    const github: HintEntry = ["item.open", "GitHub"]
    const copy: HintEntry = ["item.copy", activeCommitSha() || page() === "commits" ? "copy SHA" : "copy URL"]
    const diff: HintEntry = ["item.diff", "diff"]
    const timeline: HintEntry = ["detail.toggleTimeline", timelineCollapsed() ? "expand" : "collapse"]
    const help: HintEntry = ["global.help", "help"]
    const close: HintEntry = ["dialog.close", "close"]
    const picker: HintEntry[] = [["picker.accept", "open"], close]
    if (overlay() === "context-menu") return undefined
    if (overlay() === "reactions") return hint(["navigation.activate", props.onRemoveReaction ? "add/remove" : "add"], close)
    if (
      overlay() === "edit-text" ||
      overlay() === "issue-action" ||
      overlay() === "pull-merge" ||
      overlay() === "pull-draft" ||
      overlay() === "pull-review" ||
      overlay() === "review-reply" ||
      overlay() === "reply-confirm" ||
      overlay() === "review-comment" ||
      overlay() === "inline-confirm" ||
      overlay() === "inline-retry" ||
      overlay() === "new-issue" ||
      overlay() === "new-issue-templates" ||
      overlay() === "new-pull-templates" ||
      overlay() === "new-pull"
    )
      return issueActionHint()
    if (overlay() === "edit-comment") return issueActionHint()
    if (overlay() === "edit-comment-picker") return hint(["picker.accept", "edit"], [["picker.up", "picker.down"], "select"], close)
    if (overlay() === "reply-picker") return hint(["picker.accept", "reply"], [["picker.up", "picker.down"], "select"], close)
    if (overlay() === "repository-actions")
      return hint(["navigation.activate", "select"], [["navigation.up", "navigation.down"], "move"], close)
    if (overlay() === "issue-actions") return hint(open, close)
    if (overlay() === "help") return hint(close)
    if (overlay() === "diff-viewer-setup") return issueActionHint()
    if (overlay() === "settings") return settingsHint()
    if (overlay() === "command") return commandHint()
    if (overlay() === "branch-picker" || overlay() === "switch-repo") return hint(...picker)
    if (overlay() === "issue-references") return hint(open, close, ["references.switchTab", "switch tabs"], copy)
    if (compactReply() && replyFocused()) return replyHint()
    if (editingConversationComment()) return conversationCommentHint()
    // Arrays are priority lists, identical at every terminal width. The footer
    // fits whole hints without hiding recovery/primary actions behind copy/open.
    const common: HintEntry[] = [
      ...(focus() ? [["global.openFullApp", "full app"] as const] : []),
      ["search.start", "search"],
      help,
      ...(props.onSwitchRepository ? [["global.switchRepository", "switch repo"] as const] : []),
    ]
    const actions: HintEntry[] = hasRepositoryActions() ? [["code.repositoryActions", "actions"]] : []
    const resource = activeResource()
    if (resource?.status === "loading" && resource.value === undefined) {
      const detail = diffTarget() || activeRunId() || activeCommitSha() || activeIssueNumber() || activePullNumber()
      return hint(...(detail ? [back] : []), ...actions, ...common)
    }
    const canRefresh = operations().refresh.status !== "loading" && resource?.status !== "loading"
    const retry: HintEntry[] = canRefresh && resource?.status === "error" ? [["view.refresh", "retry"]] : []
    const refresh: HintEntry[] = canRefresh && resource?.status !== "error" ? [["view.refresh", "refresh"]] : []
    const more = (available: boolean | undefined): HintEntry[] => (available ? [["navigation.activate", "load more"]] : [])
    const list = (hasItems: boolean): HintEntry[] => (hasItems ? [open] : [])
    if (diffTarget()) {
      if (inlineDraftFocused()[page()])
        return hint(
          ["dialog.submit", "post"],
          ["dialog.close", "cancel"],
          ["dialog.togglePreview", "preview"],
          ["dialog.toggleExpanded", "expand"],
          ["dialog.discard", "clear"],
          ["dialog.externalEditor", "editor"],
        )
      const failed = resource?.status === "error"
      const recovery: HintEntry[] = failed
        ? [...retry, ["navigation.activate", "file list"]]
        : canRefresh && diffResource().value?.kind === "files"
          ? [["view.refresh", "retry full diff"]]
          : []
      const comments: HintEntry[] = threadsForDiff(diffTarget()!).length
        ? [["diff.toggleComments", diffCommentsCollapsed()[page()] ? "expand" : "collapse"]]
        : []
      return hint(
        back,
        ...recovery,
        [["diff.previousFile", "diff.nextFile"], "files"],
        [["diff.previousHunk", "diff.nextHunk"], "hunks"],
        ...common,
        ["diff.toggleFiles", "toggle files"],
        ["diff.switchFocus", "focus"],
        ["diff.filterFiles", "filter files"],
        ...comments,
        ...(replyThreads().length ? [["pull.reply", "reply"] as const] : []),
        ...(failed
          ? []
          : ([
              ["diff.toggleLayout", "layout"],
              ["diff.toggleWrap", "wrap"],
            ] as const)),
        ...refresh,
        github,
        ["diff.openViewer", "viewer"],
      )
    }
    if (activeRunId())
      return hint(
        ...(readingRun() ? [["navigation.back", "jobs"] as const] : [["navigation.activate", "read detail"] as const, back]),
        ...retry,
        ...refresh,
        ...common,
        github,
        copy,
      )
    if (activeCommitSha())
      return hint(
        back,
        ...retry,
        diff,
        ...more(commitResource().status !== "loading" && commitResource().value?.files.hasMore),
        ...(commitMenuItems().length ? [["detail.references", "references"] as const] : []),
        ...refresh,
        ...common,
        github,
        copy,
      )
    if (activeIssueNumber())
      return hint(
        back,
        ...retry,
        ...(canComment() ? [["issue.comment", "comment"] as const] : []),
        ...(hasIssueActions() ? [["issue.actions", "actions"] as const] : []),
        ...more(issueDetail().comments.status !== "loading" && issueDetail().comments.value?.hasMore),
        timeline,
        ...(issueMenuItems().length ? [["detail.references", "references"] as const] : []),
        ...refresh,
        ...common,
        github,
        copy,
      )
    if (activePullNumber())
      return hint(
        back,
        ...retry,
        diff,
        ...(canComment() ? [["issue.comment", "comment"] as const] : []),
        ...(hasIssueActions() ? [["issue.actions", "actions"] as const] : []),
        ...(replyThreads().length ? [["pull.reply", "reply"] as const] : []),
        ...more(pullDetail().comments.status !== "loading" && pullDetail().comments.value?.hasMore),
        timeline,
        ...(pullMenuItems().length ? [["detail.references", "references"] as const] : []),
        ...refresh,
        ...common,
        github,
        copy,
      )
    if (page() === "actions") {
      const hasItems = !!(runMatches()?.items ?? data().runs.value?.items)?.length
      return hint(
        ...retry,
        ...list(hasItems),
        ["actions.filter", "filter"],
        ...(filterQuery("actions") ? [["navigation.back", "clear filter"] as const] : []),
        ...refresh,
        ...common,
        ...(hasItems ? [github, copy] : []),
      )
    }
    const workPage = page()
    if (workPage === "pulls" || workPage === "issues") {
      const hasItems = !!(workPage === "pulls" ? pulls() : issues()).value?.items.length
      return hint(
        ...retry,
        ...list(hasItems),
        ["work.toggleState", "open/closed"],
        ...(props.onWorkFindChange ? [["work.find", "filter"] as const] : []),
        ...(workPage === "issues" ? [["work.create", "new issue"] as const] : []),
        ...(canOpenNewPull() ? [["work.create", "new pull request"] as const] : []),
        ...(filterQuery(workPage) ? [["navigation.back", "clear filter"] as const] : []),
        ...(workPage === "pulls" && hasItems ? [diff] : []),
        ...refresh,
        ...common,
        github,
        ...(hasItems ? [copy] : []),
      )
    }
    if (page() === "code")
      return hint(
        ...(canGoBack() ? [back] : []),
        ...retry,
        ...list(codeFilesFocused() && !!codeState()?.directory.value?.entries.length),
        ...actions,
        ["code.filterFiles", "filter"],
        ...(codeHasPreview() ? [["code.toggleFiles", "toggle files"] as const] : []),
        ...(canSwitchCodeFocus() ? [["code.switchFocus", "focus"] as const] : []),
        ["commits.chooseBranch", "branch"],
        ...refresh,
        ...(codeLink() ? [github, copy] : []),
        ...common,
      )
    if (page() === "commits") {
      const hasItems = !!data().commits.value?.items.length
      return hint(
        ...retry,
        ...list(hasItems),
        ["commits.chooseBranch", "branch"],
        ...(hasItems ? [diff] : []),
        ...refresh,
        ...common,
        github,
        ...(hasItems ? [copy] : []),
      )
    }
    if (page() === "overview")
      return hint(...retry, ...(canClone() ? [["command.clone", "clone"] as const] : []), ...refresh, ...common, github, copy)
    return hint(...common)
  }

  useKeyActions(
    {
      "dialog.close": () => setOverlay(),
      "global.help": () => setOverlay(),
      "global.quit": quit,
    },
    { when: () => overlay() === "help", priority: 100, modal: true },
  )
  // References use an ordinary list (priority 0). Block ambient keys below it,
  // including Root's quit fallback, without intercepting selection or copy/open.
  useKeyActions(
    { "dialog.close": () => setOverlay() },
    {
      when: () => overlay() === "issue-references",
      priority: -1,
      modal: true,
    },
  )

  const selectTab = (index: number) => {
    if (focus()) return false
    const tab = visibleTabs()[index]
    if (!tab) return false
    selectPage(tab.page)
  }
  const canToggleTabBar = () => !!props.onToggleTabBar && !focus() && !(config().diffFullscreen && diffTarget())
  // Page/list handlers run before this ambient layer. Every matched key is consumed once.
  useKeyActions(
    {
      "global.quit": quit,
      "global.help": () => setOverlay("help"),
      "global.settings": () => {
        if (diffTarget()) return false
        openSettings()
      },
      "global.openFullApp": openFullApp,
      "global.toggleTabBar": () => {
        if (!canToggleTabBar()) return false
        props.onToggleTabBar?.()
      },
      "global.switchRepository": openRepositoryPicker,
      "global.inbox": openInbox,
      "navigation.back": () => {
        if (clearFilter() !== false) return
        if (!canGoBack()) return false
        goBack()
      },
      "navigation.tab1": () => selectTab(0),
      "navigation.tab2": () => selectTab(1),
      "navigation.tab3": () => selectTab(2),
      "navigation.tab4": () => selectTab(3),
      "navigation.tab5": () => selectTab(4),
      "navigation.previousTab": () => {
        if (diffTarget() || focus()) return false
        movePage(-1)
      },
      "navigation.nextTab": () => {
        if (diffTarget() || focus()) return false
        movePage(1)
      },
      "item.open": () => {
        const diff = diffTarget()
        if (diff) openCurrentDiffGitHub(diff)
        else if (activeRunId()) void openInBrowser(`actions/runs/${activeRunId()}`)
        else if (activeCommitSha()) void openInBrowser(activeCommitSha())
        else if (activeIssueNumber() || activePullNumber()) void openInBrowser(activeIssueNumber() ?? activePullNumber())
        else if (page() === "code" && codeLink()) openCodeLink()
        else if (page() === "overview") void openInBrowser()
        else return false
      },
      "item.copy": () => {
        if (diffTarget()) return false
        if (activeRunId()) void copyToClipboard(runUrl(activeRunId()!), "URL")
        else if (activeCommitSha()) void copyToClipboard(commitResource().value?.sha ?? activeCommitSha()!, "SHA")
        else if (activeIssueNumber()) void copyToClipboard(issueUrl(activeIssueNumber()!), "URL")
        else if (activePullNumber()) void copyToClipboard(pullUrl(activePullNumber()!), "URL")
        else if (page() === "code" && codeLink()) copyCodeLink()
        else if (page() === "overview") void copyToClipboard(data().repo.url, "URL")
        else return false
      },
      "item.diff": () => {
        if (diffTarget()) return false
        if (activeCommitSha()) viewDiff({ kind: "commit", sha: activeCommitSha()! })
        else if (activePullNumber()) viewDiff({ kind: "pull", number: activePullNumber()! })
        else return false
      },
      "navigation.activate": () => {
        const diff = diffTarget()
        if (diff) {
          if (diffResource().status !== "error") return false
          void props.onLoadDiff?.(diff, true)
        } else if (activeCommitSha()) void props.onLoadMoreCommitFiles?.()
        else if (activeIssueNumber()) void props.onLoadMoreIssueComments?.()
        else if (activePullNumber()) void props.onLoadMorePullComments?.()
        else return false
      },
      "view.refresh": () => {
        setToast(undefined)
        const diff = diffTarget()
        if (diff) {
          if (diffResource().status !== "loading") {
            void props.onLoadDiff?.(diff, false, { force: true })
            if (diff.kind === "pull")
              void refreshPullThreads(diff.number, () => props.onLoadPull?.(diff.number, { force: true, reconcileComments: true }))
          }
          return
        }
        const run = activeRunId()
        if (run) {
          const jobs = runDetail().jobs
          if (runDetail().resource.status === "ready" && jobs.status === "error" && jobs.phase === "pagination")
            void props.onLoadMoreRunJobs?.()
          else void props.onLoadRun?.(run, { force: true })
        } else if (activeCommitSha()) {
          const resource = commitResource()
          if (resource.status === "loading") return
          if (resource.status === "error" && resource.phase === "pagination") void props.onLoadMoreCommitFiles?.()
          else void props.onLoadCommit?.(activeCommitSha()!, { force: true })
        } else if (activeIssueNumber()) void refreshIssue(activeIssueNumber()!)
        else if (activePullNumber()) void refreshPull(activePullNumber()!)
        else if (page() === "code" && !readingOverview()) void props.code?.refresh()
        else {
          const resource = activeResource()
          const target = retryTarget()
          if (resource?.status === "error" && target) props.onRetryResource?.(target)
          else props.onRefresh?.()
        }
      },
      "pull.reply": () => {
        const count = replyThreads().length
        if (!count || inlineDraftFocused()[page()]) return false
        setReplyPickerHeight(6 + Math.min(6, count) * REPLY_PICKER_ROW_HEIGHT)
        setOverlay("reply-picker")
      },
      "issue.comment": () => {
        if (diffTarget() || !canComment()) return false
        openComment()
      },
      "issue.actions": () => {
        if (!(activeIssueNumber() || activePullNumber()) || diffTarget() || !hasIssueActions()) return false
        setOverlay("issue-actions")
      },
      "detail.toggleTimeline": () => {
        if (diffTarget() || !(activeIssueNumber() || activePullNumber())) return false
        setTimelineCollapsed((collapsed) => !collapsed)
      },
      "detail.references": () => {
        if (diffTarget() || !(activeIssueNumber() || activePullNumber() || activeCommitSha()) || !activeMenuItems().length) return false
        setOverlay("issue-references")
      },
      "command.clone": () => page() === "overview" && cloneRepository(),
      "code.repositoryActions": () => {
        if (!hasRepositoryActions()) return false
        setOverlay("repository-actions")
        void props.repositoryStar?.load()
      },
      "commits.chooseBranch": openBranchPicker,
      "code.toggleFiles": () => {
        if (page() !== "code" || !codeHasPreview() || diffTarget()) return false
        const hide = codeSidebarVisible()
        batch(() => {
          setCodeSidebarHidden(hide && codeWide())
          setCodePane(hide ? "preview" : "files")
        })
      },
      "work.find": () => page() !== "actions" && openFilter(),
      "actions.filter": () => page() === "actions" && openFilter(),
      "work.create": createNew,
      "work.toggleState": () => {
        if (diffTarget() || activeIssueNumber() || activePullNumber()) return false
        if (page() === "issues") setIssueState((value) => (value === "open" ? "closed" : "open"))
        else if (page() === "pulls") setPullState((value) => (value === "open" ? "closed" : "open"))
        else return false
      },
    },
    { when: () => overlay() === undefined, priority: -10 },
  )

  useKeyActions(
    { "code.switchFocus": () => setCodePane(codeFilesFocused() ? "preview" : "files") },
    { when: () => page() === "code" && canSwitchCodeFocus() && !diffTarget() && overlay() === undefined, priority: 1 },
  )

  useKeyActions(
    {
      "navigation.up": () => overviewScroll?.scrollBy(-1),
      "navigation.down": () => overviewScroll?.scrollBy(1),
      "navigation.halfPageUp": () => overviewScroll?.scrollBy(-Math.max(1, Math.floor((overviewScroll.viewport.height ?? 1) / 2))),
      "navigation.halfPageDown": () => overviewScroll?.scrollBy(Math.max(1, Math.floor((overviewScroll.viewport.height ?? 1) / 2))),
      "navigation.pageUp": () => overviewScroll?.scrollBy(-(overviewScroll.viewport.height ?? 1)),
      "navigation.pageDown": () => overviewScroll?.scrollBy(overviewScroll.viewport.height ?? 1),
      "navigation.first": () => overviewScroll?.scrollTo(0),
      "navigation.last": () => overviewScroll?.scrollTo(Math.max(0, overviewScroll.scrollHeight - overviewScroll.viewport.height)),
    },
    { when: () => (readingOverview() || (page() === "code" && sharedReadme() && !codeFilesFocused())) && overlay() === undefined },
  )

  const [pendingBranch, setPendingBranch] = createSignal<string>()
  createEffect(() => {
    const branch = pendingBranch()
    if (!branch) return
    if (branch === data().currentBranch || !props.onBranchChange) return setPendingBranch(undefined)
    if (props.canSwitchBranch === false) return
    setPendingBranch(undefined)
    props.onBranchChange(branch)
  })
  const applyNavigationIntent = (initial: InitialNavigation) => {
    const detail = initial.detail
    if (initial.comment !== undefined && (detail?.kind === "issue" || detail?.kind === "pull"))
      setRevealComment({ parent: detail.kind, number: detail.number, id: initial.comment, request: ++revealCommentRequest })
    if (initial.branch) setPendingBranch(initial.branch)
    if (initial.create?.kind === "issue") openNewIssue()
    if (initial.create?.kind === "pull") openNewPull(initial.create.head)
  }
  onMount(() => {
    if (initialNavigation) applyNavigationIntent(initialNavigation)
  })

  let linkRequest = 0
  const activateLink = async (url: string) => {
    const request = ++linkRequest
    const origin = navigation()
    const originOverlay = overlay()
    const current = () =>
      !disposed && !renderer.isDestroyed && request === linkRequest && navigation() === origin && overlay() === originOverlay
    try {
      const target = resolveLinkTarget(url)
      if (!target) throw new Error("This link uses an unsupported or unsafe URL.")
      const location = new URL(url)
      const documentUrl = new URL(location.href)
      documentUrl.hash = ""
      const document = viewableOverviewDocuments().find(
        (item) =>
          item.resource.value !== undefined &&
          documentUrl.href ===
            `https://github.com/${item.repository}/blob/${encodeURIComponent(item.ref)}/${item.path.split("/").map(encodeURIComponent).join("/")}`,
      )
      let documentId = document?.id
      if (!documentId && (page() === "overview" || codeOverview())) {
        const source = overviewDocumentLink(url, currentOverviewDocument(), overviewDocuments())
        if (source) documentId = props.onOpenDocument?.(source)
      }
      if (documentId) {
        batch(() => {
          setInitialPagePending(false)
          setOverlay()
          if (props.code) {
            void props.code.root()
            setCodePane("preview")
          }
          setNavigation((state) => openPage(state, homePage, documentId))
          setDocumentAnchor(location.hash ? { document: documentId, fragment: location.hash, request } : undefined)
        })
        if (!location.hash) overviewScroll?.scrollTo(0)
        return
      }
      const openExternally = async (href: string, title = unsupportedPageTitle(href)) => {
        if (!props.onOpenUrl) throw new Error("Opening external links is unavailable.")
        if (title) setToast({ id: ++toastId, title: openingInBrowser(title), message: "", duration: 3000, tone: "info" })
        await props.onOpenUrl(href)
      }
      if (target.kind === "external") return await openExternally(target.url)
      let initial: InitialNavigation
      if (target.kind === "page") initial = { page: target.page }
      else if (target.kind === "diff") {
        initial = diffLocation(target.target)
        if (!initial.detail) initial = { ...initial, page: "commits" }
      } else if (target.kind === "new-issue") {
        if (!props.onCreateIssue) return await openExternally(url)
        initial = { page: "issues", create: { kind: "issue" } }
      } else if (target.kind === "new-pull") {
        if (!props.onCreatePull || !props.onComparePull) return await openExternally(url)
        initial = { page: "pulls", create: { kind: "pull", head: target.head } }
      } else if (target.kind === "ref" && target.view === "commit") {
        const sha = await props.onResolveCommit?.(target.repository, target.name)
        if (!current()) return
        if (!sha) return await openExternally(url)
        initial = { detail: { kind: "commit", sha } }
      } else if (target.kind === "ref") {
        const sha = await props.onResolveBranch?.(target.repository, target.name)
        if (!current()) return
        if (!sha) {
          const tag = await props.onResolveTag?.(target.repository, target.name).catch(() => false)
          if (!current()) return
          return await openExternally(url, tag ? TAGS_NOT_SUPPORTED : undefined)
        }
        initial = { page: "commits", branch: target.name }
      } else {
        let detail: DetailTarget
        if (target.detail.kind === "number") {
          const number = target.detail.number
          const repository = target.repository.toLowerCase()
          const known = [...issueMenuItems(), ...pullMenuItems(), ...commitMenuItems()].find(
            (reference) => reference.kind !== "commit" && reference.number === number && reference.repository.toLowerCase() === repository,
          )
          const kind = known && known.kind !== "commit" ? known.kind : await props.onResolveIssueKind?.(target.repository, number)
          if (!kind) throw new Error("Could not determine whether this reference is an issue or pull request.")
          detail = { kind, number }
        } else detail = target.detail
        initial = target.comment === undefined ? { detail } : { detail, comment: target.comment }
      }
      if (!current()) return
      if (target.repository.toLowerCase() !== data().repo.nameWithOwner.toLowerCase()) {
        setOverlay()
        if (props.onOpenLocation)
          props.onOpenLocation(target.repository, initial, origin, props.onReturnToRepository ? repositoryEntry : undefined)
        else if (initial.detail && props.onOpenReference) props.onOpenReference(target.repository, initial.detail)
        else throw new Error("Opening another repository is unavailable.")
        return
      }
      batch(() => {
        setInitialPagePending(false)
        setOverlay()
        const detail = initial.detail
        if (detail?.kind === "commit") openCommit(detail.sha)
        if (detail?.kind === "issue") openIssue(detail.number)
        if (detail?.kind === "pull" && !(initial.diff && activePullNumber() === detail.number)) openPull(detail.number)
        if (detail?.kind === "run") openRun(detail.id)
        if (initial.page) {
          if (initial.page === "overview" && props.code) {
            void props.code.root()
            setCodePane("preview")
            setDocumentAnchor(undefined)
            setOverviewDocument(overviewDocuments()[0]?.id)
          }
          setNavigation((state) => openPage(state, resolvePage(initial.page!)))
        }
        if (initial.diff) viewDiff(initial.diff)
      })
      applyNavigationIntent(initial)
    } catch (error) {
      if (current())
        setToast({ id: ++toastId, title: "Could not open link", message: error instanceof Error ? error.message : String(error) })
    }
  }
  const ListFilter = (view: { kind: FilterKind; subject: string; placeholder: string }) => (
    <Show when={view.kind === "actions" || props.onWorkFindChange}>
      <FilterBar
        id={view.kind === "actions" ? "actions-query" : "work-find-query"}
        action={view.kind === "actions" ? "actions.filter" : "work.find"}
        hideHint={filterDisabled()}
        subject={view.subject}
        placeholder={view.placeholder}
        active={filterKind() === view.kind && overlay() === undefined}
        query={filterQuery(view.kind)}
        draft={findOpen() === view.kind ? findDraft()?.query : undefined}
        onOpen={openFilter}
        onInput={(query) => setFindDraft({ kind: view.kind, query })}
        onApply={(query) => applyFilter(view.kind, query)}
        onClose={() => setFindDraft(undefined)}
      />
    </Show>
  )
  const RepositoryOverview = (view: { embedded?: boolean }) => (
    <OverviewScreen
      repo={data().repo}
      documents={data().documents}
      linkedDocuments={data().linkedDocuments}
      currentDocument={overviewDocument()}
      documentAnchor={documentAnchor()}
      embedded={view.embedded}
      hideAbout={view.embedded && sharedReadme()}
      interactive={(page() === "overview" || codeOverview()) && !diffTarget() && overlay() === undefined}
      showScrollbar={config().showScrollbars}
      pageWidth={config().pageWidth}
      scrollRef={(value) => (overviewScroll = value)}
    />
  )
  const linkIdentity = createMemo(() => ({ navigation: navigation(), overlay: overlay() }))
  const mentionUsers = createMemo(() => {
    const target = diffTarget()
    const pull =
      target?.kind === "pull"
        ? props.pullDetail?.number === target.number
          ? props.pullDetail
          : undefined
        : activePullNumber()
          ? pullDetail()
          : undefined
    const issue = activeIssueNumber() ? issueDetail() : undefined
    const subject = pull ?? issue
    const detail = subject?.resource.value
    const viewer = props.reviews?.state().eligibility
    return [
      ...(detail ? [detail.author, ...detail.assignees] : []),
      ...(pull?.resource.value?.reviewers ?? []),
      ...(subject?.comments.value?.items.map((comment) => comment.author) ?? []),
      ...(subject?.events?.flatMap((event) => ("actor" in event ? [event.actor] : "author" in event ? [event.author] : [])) ?? []),
      ...(pull?.context.value?.threads.flatMap((thread) => thread.comments.map((comment) => comment.author)) ?? []),
      ...(viewer?.repository.toLowerCase() === data().repo.nameWithOwner.toLowerCase() ? [viewer.login] : []),
      ...(props.assignableUsers?.value?.items.map((user) => user.login) ?? []),
    ]
  })

  return (
    <HyperlinkProvider
      identity={linkIdentity()}
      onOpen={(url) => {
        void activateLink(url)
      }}
    >
      <HyperlinkSurface enabled={overlay() === undefined}>
        <IconProvider style={config().iconStyle}>
          <MotionProvider reduced={config().reducedMotion}>
            <MarkdownProvider style={config().markdownStyle} renderImages={config().renderImages}>
              <MentionProvider
                identity={`${data().repo.id}:${data().repo.nameWithOwner}`}
                users={mentionUsers()}
                search={props.onSearchMentionUsers}
              >
                <box width={dimensions().width} height={dimensions().height} flexDirection="column" backgroundColor={colors.canvas}>
                  <StatusPromptProvider>
                    <SearchProvider
                      enabled={!findOpen() && (overlay() === undefined || overlay() === "settings")}
                      scope={overlay() === "settings" ? "settings" : undefined}
                      footer={
                        <StatusPromptBar
                          fallback={
                            <StatusBar
                              notifications={
                                (!overlay() || !shortcutHint()) &&
                                !editingConversationComment() &&
                                !(compactReply() && replyFocused()) &&
                                !(diffTarget() && inlineDraftFocused()[page()])
                              }
                              updateNotice={props.updateNotice}
                              kind={
                                findOpen() ||
                                (diffTarget() &&
                                  (status() === "loading-resource" || status() === "refreshing" || status() === "loading-more"))
                                  ? undefined
                                  : status()
                              }
                              detail={statusDetail()}
                              error={statusError()}
                              context={findOpen() && filterDisabled() ? "repository busy" : undefined}
                              hint={statusError() ? keys.hint("view.refresh", "retry") : shortcutHint()}
                              tip={shortcutTip()}
                              onTipShown={shortcutTipShown}
                              zIndex={
                                overlay() && (config().showStatusBarHints || ((status() || statusError()) && !fullscreenEditorOpen()))
                                  ? 350
                                  : 0
                              }
                            />
                          }
                        />
                      }
                      identity={JSON.stringify([
                        data().repo.nameWithOwner,
                        page(),
                        navigation().details?.[page()],
                        diffTarget(),
                        page() === "code"
                          ? [
                              data().currentBranch,
                              codeState()?.snapshot?.commit,
                              codeState()?.file?.entry.path,
                              codePane(),
                              codeOverview() ? overviewDocument() : undefined,
                            ]
                          : page() === "commits"
                            ? data().currentBranch
                            : page() === "issues"
                              ? issueState()
                              : page() === "pulls"
                                ? pullState()
                                : page() === "overview"
                                  ? [
                                      overviewDocument() === overviewDocuments()[0]?.id ? undefined : overviewDocument(),
                                      data().currentBranch,
                                    ]
                                  : undefined,
                      ])}
                    >
                      <Show when={!focus() && !props.tabBarHidden && !(config().diffFullscreen && diffTarget())}>
                        <Header
                          repo={data().repo}
                          page={initialPagePending() ? undefined : page()}
                          tabs={visibleTabs()}
                          workCounts={data().workCounts}
                          compact={config().compactHeader}
                          showTabCounts={config().showTabCounts}
                          showTabShortcuts={config().showTabShortcuts}
                          interactive={overlay() === undefined}
                          onSelect={selectHeaderPage}
                          onOpenRepository={props.onSwitchRepository ? openRepositoryPicker : undefined}
                          onInbox={props.onInbox ? openInbox : undefined}
                        />
                      </Show>
                      <Show
                        when={
                          !diffTarget() &&
                          (page() === "code" || (!focus() && !detailPage() && (!props.tabBarHidden || page() !== "overview")))
                        }
                      >
                        <box height={1} flexShrink={0} backgroundColor={colors.canvas} />
                      </Show>
                      <Show when={diffTarget()} keyed>
                        {(target) => (
                          <ReviewHeader
                            repo={data().repo}
                            target={target}
                            totals={diffTotals()[page()]?.target === target ? diffTotals()[page()] : undefined}
                            interactive={overlay() === undefined}
                            onBack={goBack}
                          />
                        )}
                      </Show>
                      <box {...pageMouse} flexGrow={1} minHeight={0} flexDirection="column">
                        <Show when={initialPagePending()}>
                          <box flexGrow={1} alignItems="center" justifyContent="center">
                            <LoadingText text="Loading Actions…" />
                          </box>
                        </Show>
                        <SearchSurface active={!diffTarget() && !initialPagePending()} searchActive={page() !== "code"}>
                          <Show when={!props.code && !initialPagePending() && mountList("overview")}>
                            <RetainedPane visible={page() === "overview"}>
                              <RepositoryOverview />
                            </RetainedPane>
                          </Show>
                          <Show when={props.code && mountList("code") && codeState()}>
                            {(state) => (
                              <RetainedPane visible={page() === "code"}>
                                <CodeScreen
                                  renderMarkdown={config().renderCodeMarkdown}
                                  pageWidth={config().pageWidth}
                                  overview={<RepositoryOverview embedded />}
                                  sharedReadme={sharedReadme()}
                                  state={state()}
                                  repo={data().repo}
                                  branch={data().currentBranch}
                                  showScrollbar={config().showScrollbars}
                                  interactive={page() === "code" && !diffTarget() && overlay() === undefined}
                                  canOpenBranches={
                                    props.canSwitchBranch !== false &&
                                    (data().branches.value !== undefined || data().branches.status === "error")
                                  }
                                  onOpenBranches={openBranchPicker}
                                  wide={codeWide()}
                                  showFiles={codeSidebarVisible()}
                                  filesFocused={codeFilesFocused()}
                                  onFocus={(pane) => {
                                    if (pane === "files") setCodeSidebarHidden(false)
                                    setCodePane(pane)
                                  }}
                                  onOpen={(entry) => {
                                    setCodePane(entry.kind === "directory" ? "files" : "preview")
                                    if (entry.path !== codeState()?.file?.entry.path) void props.code?.open(entry)
                                  }}
                                  onSelect={(entry) => props.code?.select(entry.path)}
                                  onBack={() => {
                                    const file = codeState()?.file
                                    if (file) props.code?.select(file.entry.path)
                                    setCodeSidebarHidden(false)
                                    setCodePane("files")
                                  }}
                                  onOpenGitHub={props.onOpenUrl ? openCodeLink : undefined}
                                  onCopyUrl={copyCodeLink}
                                />
                              </RetainedPane>
                            )}
                          </Show>
                          <Show when={mountList("commits")}>
                            <RetainedPane visible={page() === "commits" && !commitSha()}>
                              <CommitsScreen
                                commits={data().commits}
                                commitCount={data().commitCount}
                                currentBranch={data().currentBranch}
                                canOpenBranches={
                                  props.canSwitchBranch !== false &&
                                  (data().branches.value !== undefined || data().branches.status === "error")
                                }
                                onOpenBranches={openBranchPicker}
                                active={page() === "commits" && !commitSha()}
                                interactive={!diffTarget() && overlay() === undefined}
                                showScrollbar={config().showScrollbars}
                                onContextMenu={(commit, position) => openRowContext("commit", commit.sha, position)}
                                onOpenCommit={(commit) => openCommit(commit.sha)}
                                onOpenCommitInBrowser={(commit) => void openInBrowser(commit.sha)}
                                onCopyCommitSha={(commit) => void copyToClipboard(commit.sha, "SHA")}
                                onDiff={(commit) => viewDiff({ kind: "commit", sha: commit.sha })}
                                onEndReached={() => {
                                  const commits = data().commits
                                  if (commits.status === "ready" && commits.value.hasMore) void props.onLoadMoreCommits?.()
                                }}
                              />
                            </RetainedPane>
                          </Show>
                          <Show when={mountList("issues")}>
                            <RetainedPane visible={page() === "issues" && !issueNumber()}>
                              <WorkScreen
                                kind="issue"
                                state={issueState()}
                                find={data().workFinds?.issues}
                                filterBar={<ListFilter kind="issues" subject="issues" placeholder="label:bug author:@me assignee:@me" />}
                                onStateChange={setIssueState}
                                counts={issueCounts()}
                                resource={issues()}
                                active={page() === "issues" && !issueNumber()}
                                interactive={!diffTarget() && overlay() === undefined}
                                showScrollbar={config().showScrollbars}
                                onContextMenu={(issue, position) => openRowContext("issue", issue.number, position)}
                                onOpen={(issue) => openIssue(issue.number)}
                                onOpenInBrowser={(issue) => void openInBrowser(issue.number)}
                                onCopy={(issue) => void copyToClipboard(issueUrl(issue.number), "URL")}
                                onEndReached={() => {
                                  const resource = issues()
                                  if (resource.status === "ready" && resource.value.hasMore) void props.onLoadMoreIssues?.(issueState())
                                }}
                              />
                            </RetainedPane>
                          </Show>
                          <Show when={mountList("pulls")}>
                            <RetainedPane visible={page() === "pulls" && !pullNumber()}>
                              <WorkScreen
                                kind="pull"
                                state={pullState()}
                                find={data().workFinds?.pulls}
                                filterBar={
                                  <ListFilter kind="pulls" subject="pull requests" placeholder="label:bug review-requested:@me -is:draft" />
                                }
                                onStateChange={setPullState}
                                counts={pullCounts()}
                                resource={pulls()}
                                active={page() === "pulls" && !pullNumber()}
                                interactive={!diffTarget() && overlay() === undefined}
                                showScrollbar={config().showScrollbars}
                                onContextMenu={(pull, position) => openRowContext("pull", pull.number, position)}
                                onOpen={(pull) => openPull(pull.number)}
                                onOpenInBrowser={(pull) => void openInBrowser(pull.number)}
                                onCopy={(pull) => void copyToClipboard(pullUrl(pull.number), "URL")}
                                onDiff={(pull) => viewDiff({ kind: "pull", number: pull.number })}
                                onEndReached={() => {
                                  const resource = pulls()
                                  if (resource.status === "ready" && resource.value.hasMore) void props.onLoadMorePulls?.(pullState())
                                }}
                              />
                            </RetainedPane>
                          </Show>
                          <Show when={mountList("actions") && visibleTabs().some((tab) => tab.page === "actions")}>
                            <RetainedPane visible={page() === "actions" && !runId()}>
                              <ActionsScreen
                                runs={data().runs}
                                filterBar={<ListFilter kind="actions" subject="workflow runs" placeholder="workflow:CI status:failure" />}
                                filter={runMatches()}
                                onOpenRun={(run) => openRun(run.id)}
                                onContextMenu={(run, position) => openRowContext("run", run.id, position)}
                                onOpenRunInBrowser={(run) => void openInBrowser(`actions/runs/${run.id}`)}
                                onCopyRunUrl={(run) => void copyToClipboard(runUrl(run.id), "URL")}
                                active={page() === "actions" && !runId()}
                                interactive={!diffTarget() && overlay() === undefined}
                                showScrollbar={config().showScrollbars}
                                onEndReached={() => {
                                  const runs = data().runs
                                  if (runs.status === "ready" && runs.value.hasMore) void props.onLoadMoreRuns?.()
                                }}
                              />
                            </RetainedPane>
                          </Show>
                          <Show when={mountDetail("actions") && runId()} keyed>
                            {(id) => (
                              <RetainedPane visible={page() === "actions"}>
                                <RunScreen
                                  id={id}
                                  summary={runSummary()}
                                  onReadingChange={setReadingRun}
                                  detail={runDetail()}
                                  active={page() === "actions"}
                                  onRefresh={props.onLoadRun ? () => props.onLoadRun!(id) : undefined}
                                  onLoadMore={
                                    props.onLoadMoreRunJobs
                                      ? () => {
                                          void props.onLoadMoreRunJobs?.()
                                        }
                                      : undefined
                                  }
                                  interactive={page() === "actions" && overlay() === undefined}
                                  showScrollbar={config().showScrollbars}
                                  pageWidth={config().pageWidth}
                                />
                              </RetainedPane>
                            )}
                          </Show>
                          <Show when={mountDetail("commits") && commitSha()} keyed>
                            {(sha) => (
                              <RetainedPane visible={page() === "commits"}>
                                <CommitScreen
                                  sha={sha}
                                  summary={commitSummary()}
                                  repositoryUrl={data().repo.url}
                                  resource={commitResource()}
                                  interactive={!diffTarget() && page() === "commits" && overlay() === undefined}
                                  showScrollbar={config().showScrollbars}
                                  pageWidth={config().pageWidth}
                                />
                              </RetainedPane>
                            )}
                          </Show>
                          <Show when={mountDetail("issues") && issueNumber()} keyed>
                            {(number) => (
                              <RetainedPane visible={page() === "issues"}>
                                <IssueScreen
                                  inlineMetadata={config().detailsPlacement === "inline"}
                                  number={number}
                                  summary={issueSummary()}
                                  detail={issueDetail()}
                                  comment={activityCommentFor(number)}
                                  onOpenReference={openReference}
                                  timelineCollapsed={timelineCollapsed()}
                                  reactionControls={reactionControls()}
                                  revealActivity={
                                    revealActivity()?.parent !== "pull" && revealActivity()?.number === number
                                      ? revealActivity()?.id
                                      : undefined
                                  }
                                  revealComment={
                                    revealComment()?.parent === "issue" && revealComment()?.number === number ? revealComment() : undefined
                                  }
                                  defaultBranch={data().repo.defaultBranch}
                                  interactive={!diffTarget() && page() === "issues" && overlay() === undefined}
                                  showScrollbar={config().showScrollbars}
                                  pageWidth={config().pageWidth}
                                />
                              </RetainedPane>
                            )}
                          </Show>
                          <Show when={mountDetail("pulls") && pullNumber()} keyed>
                            {(number) => (
                              <RetainedPane visible={page() === "pulls"}>
                                <PullScreen
                                  inlineMetadata={config().detailsPlacement === "inline"}
                                  number={number}
                                  summary={pullSummary()}
                                  detail={pullDetail()}
                                  comment={activityCommentFor(number, "pull")}
                                  reply={diffTarget() ? undefined : replyEditor()}
                                  replies={diffTarget() ? undefined : replyEditors()}
                                  onOpenReference={openReference}
                                  timelineCollapsed={timelineCollapsed()}
                                  checksExpanded={checksExpanded()}
                                  onChecksExpandedChange={setChecksExpanded}
                                  revealActivity={
                                    revealActivity()?.parent === "pull" && revealActivity()?.number === number
                                      ? revealActivity()?.id
                                      : undefined
                                  }
                                  revealComment={
                                    revealComment()?.parent === "pull" && revealComment()?.number === number ? revealComment() : undefined
                                  }
                                  reactionControls={reactionControls()}
                                  defaultBranch={data().repo.defaultBranch}
                                  interactive={!diffTarget() && page() === "pulls" && overlay() === undefined}
                                  showScrollbar={config().showScrollbars}
                                  pageWidth={config().pageWidth}
                                />
                              </RetainedPane>
                            )}
                          </Show>
                        </SearchSurface>
                        <For each={["commits", "pulls"] as const}>
                          {(owner) => (
                            <Show when={(!focus() || page() === owner) && navigation().diffs?.[owner]} keyed>
                              {(target) => (
                                <box id={`diff-view-${owner}`} visible={page() === owner} flexGrow={1} minHeight={0} flexDirection="column">
                                  <DiffScreen
                                    target={target}
                                    resource={resourceForDiff(target)}
                                    active={page() === owner}
                                    defaultLayout={configuredDiffLayout()}
                                    defaultWrap={config().diffWrap}
                                    review={reviewForDiff(target)}
                                    commentable={!!commentableDiff(target)}
                                    draft={draftForDiff(target)}
                                    savedDrafts={savedDraftsForDiff(target)}
                                    onDraftInput={(body) => {
                                      const context = inlineContext()
                                      if (context) saveInlineDraft(context, body)
                                    }}
                                    threads={threadsForDiff(target)}
                                    onReply={diffTarget() === target && replyThreads().length ? openReply : undefined}
                                    reply={owner === "pulls" && diffTarget() === target ? replyEditor() : undefined}
                                    replies={owner === "pulls" && diffTarget() === target ? replyEditors() : undefined}
                                    repositoryUrl={data().repo.url}
                                    interactive={page() === owner && overlay() === undefined}
                                    onOpenGitHub={() => openCurrentDiffGitHub(target)}
                                    onOpenExternal={() => {
                                      void openDiffTool(target)
                                    }}
                                    onContextMenu={(position, items) =>
                                      openContextMenu(
                                        position,
                                        [...items, { label: "Settings", run: openSettings }, ...backContextItems()],
                                        () => page() === owner && navigation().diffs?.[owner] === target,
                                      )
                                    }
                                    onDraftFocusChange={(focused) => setInlineDraftFocused((current) => ({ ...current, [owner]: focused }))}
                                    onPathsChange={(paths) =>
                                      setDiffPaths((current) => ({ ...current, [owner]: paths && { target, paths } }))
                                    }
                                    onTotalsChange={(totals) =>
                                      setDiffTotals((current) => ({ ...current, [owner]: totals ? { target, ...totals } : undefined }))
                                    }
                                    onCommentsCollapsedChange={(collapsed) =>
                                      setDiffCommentsCollapsed((current) => ({ ...current, [owner]: collapsed }))
                                    }
                                    showScrollbar={config().showScrollbars}
                                    onLoadFiles={() => void props.onLoadDiff?.(target, true)}
                                  />
                                </box>
                              )}
                            </Show>
                          )}
                        </For>
                      </box>
                      <Show when={toast()?.navigation === navigation() ? toast() : undefined} keyed>
                        {(current) => (
                          <Toast
                            title={current.title}
                            message={current.message}
                            duration={current.duration}
                            tone={current.tone}
                            enabled={config().showToasts}
                            whenMuted={current.whenMuted}
                            hint={current.retry ? keys.hint("view.refresh", "retry") : undefined}
                            onDismiss={() => setToastState((value) => (value?.id === current.id ? undefined : value))}
                          />
                        )}
                      </Show>
                      <Show when={overlay() === "context-menu" ? contextMenu() : undefined} keyed>
                        {(menu) => (
                          <ContextMenu
                            position={menu.position}
                            items={menu.items}
                            onClose={closeContextMenu}
                            onSelect={(item) => {
                              if (ownsContextMenu(menu)) {
                                closeContextMenu()
                                item.run()
                              }
                            }}
                          />
                        )}
                      </Show>
                      <Show when={overlay() === "repository-actions"}>
                        <RepositoryActions
                          onClone={cloneAvailable() ? cloneRepository : undefined}
                          star={props.repositoryStar?.state()}
                          onStar={props.repositoryStar ? selectRepositoryStar : undefined}
                          onClose={() => setOverlay()}
                        />
                      </Show>
                      <Show when={overlay() === "reactions" ? selectedReactionMessage() : undefined}>
                        {(message) => (
                          <ReactionPicker
                            message={message()}
                            action={props.getReactionAction!}
                            onClose={closeReactions}
                            showScrollbar={config().showScrollbars}
                            removable={!!props.onRemoveReaction}
                            onToggle={(target, kind) => toggleReaction(target, kind, true)}
                          />
                        )}
                      </Show>
                      <Show when={overlay() === "switch-repo"}>
                        <SwitchRepositoryScreen
                          current={data().repo.nameWithOwner}
                          renderStatusBar={false}
                          recent={props.recentRepositories ?? []}
                          showStatusBarHints={config().showStatusBarHints}
                          showScrollbar={config().showScrollbars}
                          onClose={() => setOverlay()}
                          onOpen={(repository) => {
                            setOverlay()
                            if (repository.toLowerCase() !== data().repo.nameWithOwner.toLowerCase()) props.onSwitchRepository?.(repository)
                          }}
                          onOpenLink={
                            props.onOpenLink
                              ? (location) => {
                                  setOverlay()
                                  if (location.inbox && props.onInbox) openInbox()
                                  else props.onOpenLink!(location)
                                }
                              : undefined
                          }
                        />
                      </Show>
                      <Show when={overlay() === "command" && commandAction()} keyed>
                        {(action) => (
                          <CommandDialog
                            action={action}
                            onHintChange={setCommandHint}
                            onRun={props.onRunCommand!}
                            onCaptureCancel={props.onCommandCaptureCancel}
                            onCopy={props.onCopyToClipboard}
                            onClose={() => {
                              setOverlay()
                              setCommandAction()
                            }}
                          />
                        )}
                      </Show>
                      <Show when={overlay() === "help"}>
                        <Help
                          updateNotice={props.updateNotice}
                          onClose={() => setOverlay()}
                          focus={focus()}
                          canToggleTabBar={canToggleTabBar()}
                          view={
                            diffTarget()
                              ? "diff"
                              : activeRunId()
                                ? "run"
                                : activeCommitSha()
                                  ? "commit"
                                  : activeIssueNumber()
                                    ? "issue"
                                    : activePullNumber()
                                      ? "pull"
                                      : page()
                          }
                          hasMoreFiles={commitResource().value?.files.hasMore}
                          hasMoreComments={
                            activePullNumber() ? pullDetail().comments.value?.hasMore : issueDetail().comments.value?.hasMore
                          }
                          hasReferences={activeMenuItems().length > 0}
                          canComment={canComment()}
                          hasIssueActions={hasIssueActions()}
                          hasRepositoryActions={hasRepositoryActions()}
                          command={page() === "overview" && cloneAvailable() ? "clone repository" : undefined}
                        />
                      </Show>
                      <Show when={overlay() === "issue-actions" && (activeIssueNumber() || activePullNumber()) && hasIssueActions()}>
                        <IssueActionsMenu
                          number={(activePullNumber() ?? activeIssueNumber())!}
                          parent={activePullNumber() ? "pull" : "issue"}
                          state={actionDetail()?.state ?? "open"}
                          permissions={{
                            close: canAct("close"),
                            reopen: canAct("reopen"),
                            duplicate: canAct("duplicate"),
                            assignees: canAct("assignees"),
                          }}
                          merge={canOfferMerge() ? { reason: mergeBlocker(), checking: checkingMerge() } : undefined}
                          onMerge={openMerge}
                          draftAction={canChangeDraft(true) ? "draft" : canChangeDraft(false) ? "ready" : undefined}
                          onChangeDraft={openDraftChange}
                          onReview={
                            canOfferReview()
                              ? () => {
                                  void openReview()
                                }
                              : undefined
                          }
                          onOpenGitHub={
                            props.onOpenInBrowser
                              ? () => {
                                  setOverlay()
                                  void openInBrowser(activePullNumber())
                                }
                              : undefined
                          }
                          checks={
                            canToggleChecks()
                              ? {
                                  expanded: checksExpanded(),
                                  onToggle: () => {
                                    setChecksExpanded(!checksExpanded())
                                    setTimelineCollapsed(false)
                                    setOverlay()
                                  },
                                }
                              : undefined
                          }
                          onEdit={canEditText() ? openTextEditor : undefined}
                          onEditComment={editableComments().length ? () => setOverlay("edit-comment-picker") : undefined}
                          onSelect={openIssueAction}
                          onClose={() => setOverlay()}
                        />
                      </Show>
                      <Show when={overlay() === "edit-text" ? editTarget() : undefined} keyed>
                        {(target) => (
                          <ComposeDialog
                            edit
                            idPrefix="edit-text"
                            initialField={editInitialField()}
                            heading={`Edit ${target.parent === "pull" ? "PR" : "issue"} #${target.number}`}
                            confirmation="Discard unsaved changes?"
                            repositoryUrl={data().repo.url}
                            defaultBranch={data().repo.defaultBranch}
                            showScrollbar={config().showScrollbars}
                            showStatusBarHints={config().showStatusBarHints}
                            draft={target}
                            blocked={
                              !canEditText() ||
                              data().repo.id !== target.repositoryId ||
                              (target.parent === "pull" ? activePullNumber() : activeIssueNumber()) !== target.number
                            }
                            onSubmit={(title, body) => props.onEditIssueText!(target, { title, body })}
                            onClose={() => {
                              setOverlay()
                              setEditTarget()
                            }}
                            onHintChange={setIssueActionHint}
                          />
                        )}
                      </Show>
                      <Show when={overlay() === "pull-draft" ? draftTarget() : undefined} keyed>
                        {(target) => (
                          <PullDraftDialog
                            number={target.number}
                            draft={target.draft}
                            disabled={!draftChangeAvailable()}
                            onSubmit={() => void submitDraftChange()}
                            onClose={closeDraftChange}
                            onHintChange={setIssueActionHint}
                          />
                        )}
                      </Show>
                      <Show when={overlay() === "new-pull"}>
                        <NewPullDialog
                          repository={data().repo.nameWithOwner}
                          repositoryId={data().repo.id}
                          repositoryNodeId={data().repo.nodeId}
                          repositoryUrl={data().repo.url}
                          defaultBranch={data().repo.defaultBranch}
                          drafts={newPullDrafts}
                          localBranch={newPullLocalBranch()}
                          template={newPullTemplate()}
                          branches={data().branches}
                          showScrollbar={config().showScrollbars}
                          showStatusBarHints={config().showStatusBarHints}
                          onCompare={props.onComparePull!}
                          onCheckMerge={
                            props.onCheckMerge && matchesLocalRepository(props.localRepository, data().repo.nameWithOwner)
                              ? props.onCheckMerge
                              : undefined
                          }
                          push={newPullPush()}
                          onCreate={props.onCreatePull ? createPull : undefined}
                          onOpenPull={(number) => {
                            setOverlay()
                            openPull(number)
                          }}
                          initial={newPullReturn()}
                          onViewDiff={(sides, head) => {
                            setNewPullReturn(sides)
                            setOverlay()
                            const { id, nodeId, nameWithOwner } = sides.baseRepository
                            viewDiff({
                              kind: "compare",
                              base: sides.base,
                              head,
                              ...(id !== data().repo.id ? { repository: { id, nodeId, nameWithOwner } } : {}),
                            })
                          }}
                          onLoadRepositories={props.onLoadPullRepositories}
                          onLoadBranches={props.onLoadPullBranches}
                          onLoadMoreBranches={props.onLoadMoreBranches ?? (() => Promise.resolve())}
                          onRetryBranches={() => props.onRetryResource?.({ kind: "branches" })}
                          onClose={() => setOverlay()}
                          onHintChange={setIssueActionHint}
                        />
                      </Show>
                      <Show when={overlay() === "new-issue-templates"}>
                        <TemplatePicker
                          idPrefix="new-issue"
                          heading="New issue"
                          blank="Blank issue"
                          templates={newIssueTemplates()}
                          label={(template) => template.name}
                          about={(template) => template.about}
                          onSelect={chooseNewIssueTemplate}
                          onClose={() => setOverlay()}
                          onHintChange={setIssueActionHint}
                        />
                      </Show>
                      <Show when={overlay() === "new-pull-templates"}>
                        <TemplatePicker
                          idPrefix="new-pull"
                          heading="New pull request"
                          blank="Blank pull request"
                          templates={newPullTemplates()}
                          label={(template) => template.filename}
                          onSelect={chooseNewPullTemplate}
                          onClose={() => setOverlay()}
                          onHintChange={setIssueActionHint}
                        />
                      </Show>
                      <Show when={overlay() === "new-issue" ? newIssueDraft() : undefined} keyed>
                        {(draft) => (
                          <NewIssueDialog
                            repository={data().repo.nameWithOwner}
                            repositoryUrl={data().repo.url}
                            defaultBranch={data().repo.defaultBranch}
                            showScrollbar={config().showScrollbars}
                            draft={draft}
                            draftError={newIssueDrafts.error()}
                            showStatusBarHints={config().showStatusBarHints}
                            onDraftChange={(next) => newIssueDrafts.set({ repositoryId: data().repo.id }, next)}
                            onSubmit={props.onCreateIssue ? createIssue : undefined}
                            onClose={() => setOverlay()}
                            onHintChange={setIssueActionHint}
                          />
                        )}
                      </Show>
                      <Show when={overlay() === "pull-review" && props.reviews && reviewTarget()}>
                        <PullReviewDialog
                          onFullscreenChange={setReviewEditorFullscreen}
                          number={reviewTarget()?.number}
                          session={props.reviews!}
                          repositoryUrl={data().repo.url}
                          showScrollbar={config().showScrollbars}
                          showStatusBarHints={config().showStatusBarHints}
                          onSubmit={() => {
                            void submitReview()
                          }}
                          onClose={() => setOverlay()}
                          onJump={jumpReview}
                          onOpenGitHub={() => {
                            void openInBrowser(reviewTarget()?.number)
                          }}
                          onHintChange={setIssueActionHint}
                        />
                      </Show>
                      <Show when={overlay() === "inline-retry" ? inlineRetry() : undefined} keyed>
                        {(input) => (
                          <InlineCommentRetryDialog
                            input={input}
                            onHintChange={setIssueActionHint}
                            onClose={() => {
                              setInlineRetry()
                              setOverlay()
                            }}
                            onOpenGitHub={() => {
                              void openInBrowser(input.number, input.repository)
                            }}
                            onConfirm={() => {
                              const context = inlineContext()
                              if (
                                context &&
                                data().repo.nameWithOwner === input.repository &&
                                JSON.stringify({ ...context, body: input.body }) === JSON.stringify(input)
                              ) {
                                setInlineRetry()
                                void submitInlineComment(input.body, true)
                              } else {
                                setInlineRetry()
                                setOverlay()
                              }
                            }}
                          />
                        )}
                      </Show>
                      <Show when={overlay() === "inline-confirm" ? inlineConfirm() : undefined} keyed>
                        {(input) => (
                          <InlineCommentConfirmDialog
                            input={input}
                            onHintChange={setIssueActionHint}
                            onClose={() => {
                              setInlineConfirm()
                              setOverlay()
                            }}
                            onConfirm={() => {
                              setInlineConfirm()
                              setOverlay()
                              const context = inlineContext()
                              if (context && JSON.stringify({ ...context, body: input.body }) === JSON.stringify(input))
                                void submitInlineComment(input.body)
                            }}
                          />
                        )}
                      </Show>
                      <Show when={overlay() === "edit-comment-picker"}>
                        <SearchablePicker
                          title="Edit a conversation comment"
                          placeholder="Filter by author or text…"
                          empty="No matching editable comments."
                          height={18}
                          rowHeight={2}
                          items={editableComments()}
                          itemKey={(c) => c.id}
                          showScrollbar={config().showScrollbars}
                          match={(c, q) => (`${c.author} ${c.body}`.toLowerCase().includes(q.toLowerCase()) ? 0 : undefined)}
                          onSelect={(c) => openCommentEditor(c.id)}
                          onClose={() => setOverlay()}
                        >
                          {(c) => (
                            <box flexGrow={1} flexBasis={0} minWidth={0} flexDirection="column">
                              <text height={1} truncate wrapMode="none" fg={colors.text}>
                                {c.body.trim().split(/\r?\n/, 1)[0]}
                              </text>
                              <text height={1} fg={colors.muted}>
                                @{c.author} · {relativeTime(c.createdAt)}
                              </text>
                            </box>
                          )}
                        </SearchablePicker>
                      </Show>
                      <Show when={overlay() === "edit-comment" ? editingComment() : undefined} keyed>
                        {(target) => (
                          <ReviewEditor
                            edit
                            title={`Edit comment on ${target.parent === "pull" ? "PR" : "issue"} #${target.number}`}
                            body={target.body}
                            saveLabel="Save"
                            repositoryUrl={data().repo.url}
                            headSha={data().repo.defaultBranch}
                            showScrollbar={config().showScrollbars}
                            showStatusBarHints={config().showStatusBarHints}
                            saveDisabledReason={
                              target.repositoryId === data().repo.id &&
                              (target.parent === "pull" ? activePullNumber() : activeIssueNumber()) === target.number &&
                              editableComments().some((c) => c.id === target.id && c.nodeId === target.nodeId)
                                ? undefined
                                : "This comment is no longer editable."
                            }
                            onSave={(body) => props.onEditComment!(target, body)}
                            onClose={() => {
                              setOverlay()
                              setEditingComment()
                            }}
                            onHintChange={setIssueActionHint}
                          />
                        )}
                      </Show>
                      <Show when={overlay() === "reply-picker"}>
                        <SearchablePicker
                          title="Reply to a review thread"
                          placeholder="Filter by file, author, or comment…"
                          items={replyThreads()}
                          itemKey={(thread) => thread.id}
                          itemDisabled={(thread) => replyDrafts.posting().has(replyKey(replyNumber()!, thread.id))}
                          match={(thread, query) =>
                            `${replyLabel(thread)} ${thread.comments[0]?.body ?? ""}`.toLowerCase().includes(query.toLowerCase())
                              ? 0
                              : undefined
                          }
                          onSelect={(thread) => openReply(thread.id)}
                          onClose={() => setOverlay()}
                          showScrollbar={config().showScrollbars}
                          empty="No matching review threads."
                          height={replyPickerHeight()}
                          rowHeight={REPLY_PICKER_ROW_HEIGHT}
                        >
                          {(thread) => (
                            <box flexGrow={1} flexBasis={0} minWidth={0} flexDirection="column">
                              <text height={1} flexShrink={0} wrapMode="none" truncate fg={colors.text}>
                                {gitHubMarkdownPreview(thread.comments[0]?.body ?? "") || "No comment preview"}
                              </text>
                              <text height={1} flexShrink={0} wrapMode="none" truncate fg={colors.muted}>
                                {replyLabel(thread)}
                                {replyDrafts.drafted().has(replyKey(replyNumber()!, thread.id)) ? " · draft saved" : ""}
                              </text>
                            </box>
                          )}
                        </SearchablePicker>
                      </Show>
                      <Show when={overlay() === "reply-confirm" ? currentReply() : undefined} keyed>
                        {(target) => (
                          <CommentConfirmDialog
                            title="Post reply to review thread?"
                            location={replyLabel(target.thread)}
                            onConfirm={() => void submitReply(target, replyConfirm() ?? "")}
                            onClose={closeReplyOverlay}
                            onHintChange={setIssueActionHint}
                          />
                        )}
                      </Show>
                      <Show when={overlay() === "review-reply" ? currentReply() : undefined} keyed>
                        {(target) => (
                          <ReviewEditor
                            title={`Reply · ${replyLabel(target.thread)}`}
                            body={replyDrafts.body(targetDraft(target))}
                            repositoryUrl={data().repo.url}
                            headSha={target.headSha}
                            saveLabel="Post reply"
                            saveDisabledReason={
                              removedReplyTarget() ? "This thread is no longer available. You can still copy your draft." : undefined
                            }
                            confirmTitle="Post reply to review thread?"
                            showScrollbar={config().showScrollbars}
                            expanded
                            onExpandedChange={(expanded) => {
                              if (!expanded) closeReplyOverlay()
                            }}
                            showStatusBarHints={config().showStatusBarHints}
                            onChange={(body) => saveReplyDraft(target, body)}
                            onSave={(body) => void submitReply(target, body)}
                            onClose={closeReplyOverlay}
                            onHintChange={setIssueActionHint}
                          />
                        )}
                      </Show>
                      <Show when={overlay() === "review-comment" ? inlineContext() : undefined} keyed>
                        {(context) => (
                          <ReviewCommentDialog
                            anchor={context.anchor}
                            body={inlineDraftStore.get(context)?.body ?? ""}
                            headSha={context.headSha}
                            repositoryUrl={data().repo.url}
                            showScrollbar={config().showScrollbars}
                            expanded
                            onExpandedChange={(expanded) => {
                              if (!expanded) setOverlay()
                            }}
                            showStatusBarHints={config().showStatusBarHints}
                            onChange={(body) => {
                              saveInlineDraft(context, body)
                            }}
                            onSave={(body) => {
                              void submitInlineComment(body)
                            }}
                            onClose={() => setOverlay()}
                            onHintChange={setIssueActionHint}
                          />
                        )}
                      </Show>
                      <Show when={overlay() === "pull-merge" ? mergeTarget() : undefined} keyed>
                        {(target) => (
                          <PullMergeDialog
                            number={target.number}
                            headSha={target.headSha}
                            methods={pullDetail().resource.value?.merge?.methods ?? []}
                            reason={mergeDialogBlocker()}
                            checking={checkingMerge()}
                            onLoadMessage={async () => {
                              if (!props.onLoadPullMergeMessage) throw new Error("Loading GitHub's commit message is unavailable.")
                              return props.onLoadPullMergeMessage(target.number, target.headSha)
                            }}
                            onSubmit={(method, headSha, message) => void submitMerge(method, headSha, message)}
                            onHintChange={setIssueActionHint}
                            onClose={closeMerge}
                          />
                        )}
                      </Show>
                      <Show when={overlay() === "issue-action" ? issueAction() : undefined} keyed>
                        {(action) => (
                          <Show
                            when={action.kind === "assignees"}
                            fallback={
                              <IssueActionDialog
                                number={action.number}
                                kind={action.kind}
                                confirmOnly={action.kind === "comment" && commentConfirmOnly()}
                                submissionAllowed={
                                  action.parent === "pull"
                                    ? action.number === activePullNumber() && canActOnPull(action.kind)
                                    : action.number === activeIssueNumber() && canActOnIssue(action.kind)
                                }
                                onFullscreenChange={setIssueEditorFullscreen}
                                parent={action.parent}
                                state={
                                  props.getIssueAction?.(action.number, action.parent) ??
                                  (action.kind === "comment"
                                    ? {
                                        ...emptyIssueAction,
                                        body: conversationDraft({
                                          repository: data().repo.nameWithOwner,
                                          number: action.number,
                                          parent: action.parent,
                                        }),
                                      }
                                    : emptyIssueAction)
                                }
                                showScrollbar={config().showScrollbars}
                                showStatusBarHints={config().showStatusBarHints}
                                expanded={action.kind === "comment" && !commentConfirmOnly() ? true : undefined}
                                onExpandedChange={(expanded) => {
                                  if (!expanded && action.kind === "comment") closeConversationCommentDialog()
                                }}
                                locked={
                                  action.parent === "pull" ? pullDetail().resource.value?.locked : issueDetail().resource.value?.locked
                                }
                                repositoryUrl={data().repo.url}
                                defaultBranch={data().repo.defaultBranch}
                                onBodyChange={(body) =>
                                  action.kind === "comment"
                                    ? changeConversationDraft(
                                        { repository: data().repo.nameWithOwner, number: action.number, parent: action.parent },
                                        body,
                                      )
                                    : props.onIssueDraftChange?.(action.number, { body }, action.parent)
                                }
                                onReasonChange={(reason) => props.onIssueDraftChange?.(action.number, { reason }, action.parent)}
                                onDuplicateTargetChange={(duplicateTarget) =>
                                  props.onIssueDraftChange?.(action.number, { duplicateTarget }, action.parent)
                                }
                                onSubmit={() => void submitIssueAction()}
                                onDiscard={() => {
                                  props.onDiscardIssueDraft?.(action.number, action.parent)
                                  if (action.kind === "comment")
                                    rememberLocalCommentDraft(
                                      { repository: data().repo.nameWithOwner, number: action.number, parent: action.parent },
                                      "",
                                    )
                                }}
                                onHintChange={setIssueActionHint}
                                onClose={
                                  action.kind === "comment" && conversationCommentOpen()
                                    ? closeConversationCommentDialog
                                    : () => {
                                        setOverlay()
                                        setIssueAction()
                                      }
                                }
                              />
                            }
                          >
                            <IssueAssigneesPicker
                              number={action.number}
                              state={props.getIssueAction?.(action.number, action.parent) ?? emptyIssueAction}
                              users={props.assignableUsers}
                              showScrollbar={config().showScrollbars}
                              onLoadMore={() => void props.onLoadAssignableUsers?.()}
                              onReload={() => void props.onReloadAssignableUsers?.()}
                              onChange={(selectedAssignees) =>
                                props.onIssueDraftChange?.(action.number, { selectedAssignees }, action.parent)
                              }
                              onSubmit={() => void submitIssueAction()}
                              onHintChange={setIssueActionHint}
                              onClose={() => {
                                setOverlay()
                                setIssueAction()
                              }}
                            />
                          </Show>
                        )}
                      </Show>
                      <Show when={overlay() === "issue-references" && (activeIssueNumber() || activePullNumber() || activeCommitSha())}>
                        <IssueReferencesPicker
                          references={activeMenuItems()}
                          currentIssue={
                            activeCommitSha()
                              ? undefined
                              : { repository: data().repo.nameWithOwner, number: (activeIssueNumber() ?? activePullNumber())! }
                          }
                          showScrollbar={config().showScrollbars}
                          onOpen={openReference}
                          onCopy={(reference) => {
                            setOverlay()
                            void copyToClipboard(reference.url, "URL")
                          }}
                          onClose={() => setOverlay()}
                        />
                      </Show>
                      <Show when={overlay() === "diff-viewer-setup"}>
                        <DiffViewerSetupDialog
                          showScrollbar={config().showScrollbars}
                          onClose={() => setOverlay()}
                          onHintChange={setIssueActionHint}
                        />
                      </Show>
                      <Show when={overlay() === "settings"}>
                        <Settings
                          onHintChange={setSettingsHint}
                          config={config()}
                          saving={props.configSaving}
                          loadError={props.configError}
                          onChange={(config) => props.onConfigChange?.(config) ?? Promise.resolve()}
                          onClose={() => setOverlay()}
                        />
                      </Show>
                      <Show when={overlay() === "branch-picker" && data().branches.value}>
                        <BranchPicker
                          branches={data().branches}
                          current={data().currentBranch}
                          canSwitch={props.canSwitchBranch}
                          showScrollbar={config().showScrollbars}
                          onLoadMore={props.onLoadMoreBranches ?? (() => Promise.resolve())}
                          onRetry={() => props.onRetryResource?.({ kind: "branches" })}
                          onClose={() => setOverlay()}
                          onSelect={(branch) => {
                            if (props.canSwitchBranch === false) return
                            const changed = branch !== data().currentBranch
                            setOverlay()
                            if (props.onSelectBranch) props.onSelectBranch(branch)
                            else if (changed) props.onBranchChange?.(branch)
                            if (changed) overviewScroll?.scrollTo(0)
                          }}
                        />
                      </Show>
                    </SearchProvider>
                  </StatusPromptProvider>
                </box>
              </MentionProvider>
            </MarkdownProvider>
          </MotionProvider>
        </IconProvider>
      </HyperlinkSurface>
    </HyperlinkProvider>
  )
}
