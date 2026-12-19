import { TextareaRenderable } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { createEffect, createMemo, createSignal, ErrorBoundary, Match, onCleanup, onMount, Show, Switch, untrack } from "solid-js"
import type { DetailTarget, InitialNavigation, NavigationState, Page } from "./navigation"
import type { LaunchDetail, LaunchLocation, LaunchRef, UnsupportedLaunch } from "./launch-target"
import { TAGS_NOT_SUPPORTED } from "./link-target"
import { resumeLocation, type ResumeLocation } from "./resume"
import {
  loadRepositoryBranch,
  loadRepositoryBranches,
  loadRepositoryTab,
  loadRepositoryTabBarHidden,
  loadRepositoryTabBarHiddenFor,
  loadRepositoryTabs,
  saveRepositoryBranches,
  saveRepositoryTabBarHidden,
  saveRepositoryTabs,
  type RepositoryBranches,
  type RepositoryTabBarHidden,
  type RepositoryTabs,
} from "./repository-tabs"
import { defaultConfig, loadConfig, saveConfig, type Config } from "./config"
import { copyToHostClipboard } from "./clipboard"
import {
  checkMerge,
  readBranchUpstream,
  readLocalBranch,
  resolveLocalRepository,
  runCommand,
  type LocalRepository,
} from "./command-actions"
import { forgetRepository, loadRecentRepositories, rememberRepository, resolveStartupRepository } from "./github/repository"
import { openGitHub } from "./github/browser"
import { loadGitHubNotifications, markGitHubNotificationRead } from "./github/notifications"
import { GitHubApiError } from "./github/errors"
import { openUrl } from "./open-url"
import { loadGitHubMetadata, loadGitHubBranchHead, loadGitHubIssueKind, loadGitHubRefCommit, loadGitHubTagExists } from "./github/client"
import { createInlineComments } from "./inline-comments"
import { createInlineDrafts, type InlineDrafts } from "./inline-drafts"
import { createComposeDrafts, createComposeDraftStorage, type ComposeDrafts } from "./compose-drafts"
import { createReplyDrafts, type ReplyDrafts } from "./reply-drafts"
import { join } from "node:path"
import { configDirectory } from "./paths"
import { githubWrites, type GitHubWrites } from "./github/writes"
import { createPullReviewSession } from "./pull-review-session"
import type { PullReviewSession } from "./review-types"
import { createRepositorySession, type RepositoryScope, type RepositorySession } from "./repository-session"
import type { Repo } from "./models"
import type { RepositoryState } from "./repository-state"
import { checkForUpdate, type UpdateNotice } from "./update-check"
import { App } from "./ui/app"
import { ThemeProvider } from "./ui/theme"
import { MotionProvider } from "./ui/motion"
import { KeybindingsProvider, replaceEditorText, useKeyActions } from "./ui/keybindings"
import { MouseSurface } from "./ui/components/mouse-surface"
import { SelectionClipboard } from "./ui/components/selection-clipboard"
import { StatusBar } from "./ui/components/status-bar"
import { Toast, useStatusNotices } from "./ui/components/toast"
import { SwitchRepositoryScreen } from "./ui/pages/switch-repository"
import { InboxScreen } from "./ui/pages/inbox"
import { RetainedPane } from "./ui/components/retained-pane"
import { destinationLabel, LoadingScreen, RepositoryLoadError, RepositoryPicker, UnsupportedPage } from "./ui/launcher"

type View = "resolving" | "inbox" | "picker" | "repository" | "switch" | "launch-error" | "unsupported"
type LaunchRequest = Omit<InitialNavigation, "detail"> & {
  repository: string
  verify?: () => Promise<Repo>
  detail?: LaunchDetail
  ref?: LaunchRef
  unsupported?: UnsupportedLaunch
}

function launchRequest(repository: string, location: LaunchLocation): LaunchRequest {
  return {
    repository,
    ...(location.initialDetail ? { detail: location.initialDetail } : {}),
    ...(location.initialPage ? { page: location.initialPage } : {}),
    ...(location.initialDiff ? { diff: location.initialDiff } : {}),
    ...(location.initialComment !== undefined ? { comment: location.initialComment } : {}),
    ...(location.initialCreate ? { create: location.initialCreate } : {}),
    ...(location.initialRef ? { ref: location.initialRef } : {}),
    ...(location.unsupported ? { unsupported: location.unsupported } : {}),
  }
}
type ReadyState = Extract<RepositoryState, { status: "ready" }>
type ErrorState = Extract<RepositoryState, { status: "error" }>

export type RootServices = {
  checkForUpdate(): Promise<UpdateNotice | undefined>
  resolveRepository(argument: string | undefined, cwd: string): ReturnType<typeof resolveStartupRepository>
  loadIssueKind(repository: string, number: number): Promise<"issue" | "pull">
  loadBranchHead(repository: string, branch: string, options?: { signal: AbortSignal }): Promise<string | undefined>
  loadRefCommit(repository: string, ref: string): Promise<string | undefined>
  loadTagExists(repository: string, tag: string): Promise<boolean>
  loadNotifications: typeof loadGitHubNotifications
  markNotificationRead(id: string): Promise<void>
  loadRecentRepositories(): Promise<string[]>
  rememberRepository(repository: string): Promise<void>
  forgetRepository(repository: string): Promise<void>
  // Everything saved or, given `only`, just that repository's values: reading everything is slow with
  // thousands of repositories. `incomplete` says some could not be read, so each repository reads its own.
  loadRepositoryTabPreferences(only?: {
    repository: string
  }): Promise<{ tabs?: RepositoryTabs; tabBarHidden?: RepositoryTabBarHidden; branches?: RepositoryBranches; incomplete?: boolean }>
  saveRepositoryTabs(tabs: RepositoryTabs): Promise<void>
  saveRepositoryTabBarHidden(hidden: RepositoryTabBarHidden): Promise<void>
  saveRepositoryBranches(branches: RepositoryBranches): Promise<void>
  loadConfig(): Promise<Config>
  saveConfig(config: Config): Promise<void>
  createRepositorySession(): RepositorySession
  createPullReviewSession(): PullReviewSession
  createInlineComments: typeof createInlineComments
  createInlineDrafts(): InlineDrafts
  createNewIssueDrafts(): ComposeDrafts
  createNewPullDrafts(): ComposeDrafts
  createReplyDrafts(): ReplyDrafts
  githubWrites: GitHubWrites
  openGitHub(repository: string, target?: string | number, view?: "diff"): Promise<void>
  openUrl(url: string): Promise<void>
  copyToHostClipboard(value: string): Promise<boolean>
  resolveLocalRepository: typeof resolveLocalRepository
  readLocalBranch: typeof readLocalBranch
  readBranchUpstream: typeof readBranchUpstream
  checkMerge: typeof checkMerge
  runCommand: typeof runCommand
}

const defaultServices: RootServices = {
  checkForUpdate,
  resolveRepository: (argument, cwd) => resolveStartupRepository(argument, cwd, loadGitHubMetadata),
  loadIssueKind: loadGitHubIssueKind,
  loadBranchHead: loadGitHubBranchHead,
  loadRefCommit: loadGitHubRefCommit,
  loadTagExists: loadGitHubTagExists,
  loadNotifications: loadGitHubNotifications,
  markNotificationRead: markGitHubNotificationRead,
  loadRecentRepositories,
  rememberRepository,
  forgetRepository,
  async loadRepositoryTabPreferences(only) {
    const name = only?.repository
    const [tabs, tabBarHidden, branches] = await Promise.all([
      (name ? loadRepositoryTab(name) : loadRepositoryTabs()).catch(() => undefined),
      (name ? loadRepositoryTabBarHiddenFor(name) : loadRepositoryTabBarHidden()).catch(() => undefined),
      (name ? loadRepositoryBranch(name) : loadRepositoryBranches()).catch(() => undefined),
    ])
    return { tabs, tabBarHidden, branches, incomplete: !tabs || !tabBarHidden || !branches }
  },
  saveRepositoryTabs,
  saveRepositoryTabBarHidden,
  saveRepositoryBranches,
  loadConfig,
  saveConfig,
  createRepositorySession,
  createPullReviewSession,
  createInlineComments,
  createInlineDrafts: () => createInlineDrafts(),
  createNewIssueDrafts: () => createComposeDrafts(),
  createNewPullDrafts: () => createComposeDrafts({ storage: createComposeDraftStorage(join(configDirectory(), "new-pull-drafts")) }),
  createReplyDrafts: () => createReplyDrafts(),
  githubWrites,
  openGitHub,
  openUrl,
  copyToHostClipboard,
  resolveLocalRepository,
  readLocalBranch,
  readBranchUpstream,
  checkMerge,
  runCommand,
}

// Preferences are optional. A stalled filesystem must not hold the repository or picker open forever.
async function waitForPreference<T>(read: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      read,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 1000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

function createSavedRepositoryPreference<T>(save: (updates: Record<string, T>) => Promise<void>) {
  // What is on disk, and what this session chose: loading, however late, never replaces a choice.
  const [saved, setSaved] = createSignal<Record<string, T>>({})
  const [chosen, setChosen] = createSignal<Record<string, T>>({})
  let complete = false
  const read = (repository: string) =>
    Object.hasOwn(chosen(), repository.toLowerCase()) ? chosen()[repository.toLowerCase()] : saved()[repository.toLowerCase()]
  let timer: ReturnType<typeof setTimeout> | undefined
  const dirty: Record<string, { value: T }> = {}
  let pendingSave: Promise<void> | undefined

  const flush = (): Promise<void> | undefined => {
    clearTimeout(timer)
    timer = undefined
    if (pendingSave) return pendingSave.then(() => flush())
    const snapshot = { ...dirty }
    if (!Object.keys(snapshot).length) return
    const updates = Object.fromEntries(Object.entries(snapshot).map(([repository, entry]) => [repository, entry.value]))
    pendingSave = Promise.resolve()
      .then(() => save(updates))
      .then(() => {
        for (const [repository, entry] of Object.entries(snapshot)) {
          // A newer navigation, even back to the same tab, must still be saved.
          if (dirty[repository] === entry) delete dirty[repository]
        }
      })
      .catch(() => {
        // Keep failed updates dirty for the next navigation or exit flush.
      })
      .finally(() => {
        pendingSave = undefined
      })
    return pendingSave
  }

  return {
    // A value already read for a repository on its own stays: it is what that repository is showing.
    load: (values: Record<string, T>) => {
      complete = true
      setSaved((current) => ({ ...values, ...current }))
    },
    // One repository's value, read before everything has loaded.
    loadOne: (repository: string, value: T | undefined) => {
      if (!complete && value !== undefined) setSaved((current) => ({ ...current, [repository.toLowerCase()]: value }))
    },
    read,
    remember: (repository: string, value: T) => {
      const key = repository.toLowerCase()
      if (read(key) === value) return
      setChosen((current) => ({ ...current, [key]: value }))
      dirty[key] = { value }
      clearTimeout(timer)
      timer = setTimeout(() => {
        void flush()
      }, 250)
    },
    flush,
  }
}

export function Root(props: {
  inbox?: boolean
  repositoryArgument?: string
  initialPage?: Page
  initialDetail?: LaunchDetail
  initialDiff?: InitialNavigation["diff"]
  initialComment?: number
  initialCreate?: InitialNavigation["create"]
  initialRef?: LaunchRef
  unsupported?: UnsupportedLaunch
  focus?: boolean
  resumeLocation?: ResumeLocation
  onNavigationChange?: (location: ResumeLocation) => void
  onShortcutTipShown?: () => void
  onSuspend?: () => void
  cwd: string
  initialConfig?: Config
  initialConfigError?: string
  services?: Partial<RootServices>
  /** An error that escaped every handler. */
  unexpectedError?: () => string | undefined
  onDismissUnexpectedError?: () => void
  /** Saves the host must finish before exiting. */
  onShutdownWork?: (work: Promise<unknown>) => void
}) {
  const services = { ...defaultServices, ...props.services }
  const savedResume = props.resumeLocation
  const notices = useStatusNotices()
  const renderer = useRenderer()
  const [focus, setFocus] = createSignal(props.focus ?? false)
  const [view, setView] = createSignal<View>("resolving")
  const [recent, setRecent] = createSignal<string[]>([])
  let shortcutTipAvailable = false
  const [updateNotice, setUpdateNotice] = createSignal<UpdateNotice>()
  let disposed = false
  onCleanup(() => {
    disposed = true
  })
  const startUpdateCheck = () =>
    void services
      .checkForUpdate()
      .then((notice) => {
        if (!disposed && !renderer.isDestroyed) setUpdateNotice(notice)
      })
      .catch(() => {})
  const [pickerError, setPickerError] = createSignal("")
  const [launchError, setLaunchError] = createSignal<LaunchRequest & { message: string; title?: string; httpStatus?: number }>()
  const [unsupportedLink, setUnsupportedLink] = createSignal<UnsupportedLaunch & { repository: string }>()
  const [config, setConfig] = createSignal(props.initialConfig ?? defaultConfig)
  const repositoryTabs = createSavedRepositoryPreference(services.saveRepositoryTabs)
  const tabBarHidden = createSavedRepositoryPreference(services.saveRepositoryTabBarHidden)
  const repositoryBranches = createSavedRepositoryPreference(services.saveRepositoryBranches)
  // Saved preferences load in the background. A repository shown before they arrive reads its own first.
  const [savedLoaded, setSavedLoaded] = createSignal(false)
  const [loadedFor, setLoadedFor] = createSignal<ReadonlySet<string>>(new Set())
  const savedArrived = Promise.withResolvers<void>()
  const preferenceLoads = new Map<string, Promise<void>>()
  const preferencesReady = (repository: string) => savedLoaded() || loadedFor().has(repository.toLowerCase())
  const loadPreferences = (repository: string) => {
    const key = repository.toLowerCase()
    if (untrack(() => preferencesReady(key))) return
    let load = preferenceLoads.get(key)
    if (!load) {
      load = waitForPreference(services.loadRepositoryTabPreferences({ repository }))
        .then(
          (one) => {
            repositoryBranches.loadOne(key, one?.branches?.[key])
            repositoryTabs.loadOne(key, one?.tabs?.[key])
            tabBarHidden.loadOne(key, one?.tabBarHidden?.[key])
          },
          () => {},
        )
        .then(() => {
          preferenceLoads.delete(key)
          setLoadedFor((names) => new Set(names).add(key))
        })
      preferenceLoads.set(key, load)
    }
    return load
  }
  const [configSaving, setConfigSaving] = createSignal(false)
  const [configReloading, setConfigReloading] = createSignal(false)
  const [configReloaded, setConfigReloaded] = createSignal(false)
  const [configReloadFailed, setConfigReloadFailed] = createSignal(false)
  const configLoadWarning = (message: string) => `${message}. Fix or move the config file and reload configuration before saving settings.`
  const [configError, setConfigError] = createSignal(props.initialConfigError ? configLoadWarning(props.initialConfigError) : "")
  const [configWarningDismissed, setConfigWarningDismissed] = createSignal(false)
  const session = services.createRepositorySession()
  const [dismissedDraftError, setDismissedDraftError] = createSignal<string>()
  createEffect(() => {
    if (!session.draftSaveError?.()) setDismissedDraftError(undefined)
  })
  onCleanup(() => {
    session.code?.reset()
    return session.flushDrafts?.()
  })
  const reviews = services.createPullReviewSession()
  const inlineComments = services.createInlineComments()
  // Owned here to survive repository switches, which remount App.
  const inlineDrafts = services.createInlineDrafts()
  const newIssueDrafts = services.createNewIssueDrafts()
  const newPullDrafts = services.createNewPullDrafts()
  const replyDrafts = services.createReplyDrafts()
  let recentWrites = Promise.resolve()
  // Also runs when a signal destroys the renderer without quit().
  onCleanup(() => {
    props.onShutdownWork?.(
      Promise.allSettled([
        repositoryTabs.flush(),
        tabBarHidden.flush(),
        repositoryBranches.flush(),
        reviews.flush(),
        inlineDrafts.flush(),
        newIssueDrafts.flush(),
        newPullDrafts.flush(),
        replyDrafts.flush(),
        recentWrites,
      ]),
    )
  })
  const [dismissedInlineDraftError, setDismissedInlineDraftError] = createSignal<string>()
  createEffect(() => {
    if (!inlineDrafts.error()) setDismissedInlineDraftError(undefined)
  })
  const [quitSaveError, setQuitSaveError] = createSignal<{ title: string; message: string }>()
  const [quitDraftSaveError, setQuitDraftSaveError] = createSignal(false)
  const [localRepository, setLocalRepository] = createSignal<LocalRepository>()
  let commandCancel: (() => void) | undefined
  const refreshLocalRepository = async () => {
    setLocalRepository(await services.resolveLocalRepository(props.cwd))
  }
  let quitting = false

  const flushDraftsForQuit = () => {
    if (session.flushDrafts?.() !== false) return true
    quitting = false
    setQuitDraftSaveError(true)
    return false
  }
  const finishQuit = () => {
    // The app remains editable while review/tab saves are pending.
    if (renderer.isDestroyed) return
    setWaitingForWrites(false)
    if (flushDraftsForQuit()) renderer.destroy()
  }
  // Quitting waits for the whole operation, including confirming the result locally; quitting again stops it.
  const tracked =
    <A extends unknown[], R>(write: (...args: A) => Promise<R>) =>
    (...args: A) =>
      services.githubWrites.track(write(...args))
  const [waitingForWrites, setWaitingForWrites] = createSignal(false)
  const waitForWrites = async () => {
    if (!services.githubWrites.active()) return
    setWaitingForWrites(true)
    await services.githubWrites.settled()
  }
  const quit = () => {
    if (waitingForWrites()) {
      services.githubWrites.abandon()
      finishQuit()
      return
    }
    if (quitting) return
    quitting = true
    setQuitDraftSaveError(false)
    setQuitSaveError(undefined)
    if (!flushDraftsForQuit()) return
    const tabs = repositoryTabs.flush()
    const tabBar = tabBarHidden.flush()
    const branches = repositoryBranches.flush()
    const flushReview = () =>
      reviews.flush().catch((error) => {
        throw {
          title: "Review draft not saved — quit cancelled",
          message: error instanceof Error ? error.message : "Could not save the review draft.",
        }
      })
    const flushInline = () =>
      inlineDrafts.flush().catch((error) => {
        throw {
          title: "Inline draft not saved — quit cancelled",
          message: `${error instanceof Error ? error.message : "Could not save an inline comment draft"}. The draft is kept in memory; fix local storage and quit again to retry.`,
        }
      })
    const flushNewIssue = () =>
      Promise.all([newIssueDrafts.flush(), newPullDrafts.flush(), replyDrafts.flush()]).catch((error) => {
        throw {
          title: "Draft not saved — quit cancelled",
          message: `${error instanceof Error ? error.message : "Could not save the draft"}. The draft is kept in memory; fix local storage and quit again to retry.`,
        }
      })
    void Promise.all([tabs, tabBar, branches, flushReview(), flushInline(), flushNewIssue()])
      .then(waitForWrites)
      .then(() => {
        // Tab saves can outlast the first drain, a review may first open while quitting,
        // and finished writes clear their drafts. Always drain again before the final flush.
        return Promise.all([flushReview(), flushInline(), flushNewIssue()])
      })
      .then(finishQuit)
      .catch((error: { title: string; message: string }) => {
        quitting = false
        setWaitingForWrites(false)
        setQuitSaveError(error)
      })
  }

  const interrupt = (): false | void => {
    if (commandCancel) return commandCancel()
    const editor = renderer.currentFocusedRenderable
    if (editor instanceof TextareaRenderable && editor.plainText.length) replaceEditorText(editor, "")
    else return false
  }

  const reloadConfig = async () => {
    if (view() === "resolving" || configSaving() || configReloading()) return
    setConfigReloading(true)
    setConfigReloaded(false)
    try {
      const next = await services.loadConfig()
      if (renderer.isDestroyed) return
      setConfig(next)
      setConfigError("")
      setConfigReloadFailed(false)
      setConfigReloaded(true)
    } catch (error) {
      if (!renderer.isDestroyed) {
        setConfigReloadFailed(true)
        setConfigWarningDismissed(false)
        setConfigError(
          `${error instanceof Error ? error.message : "Could not reload config"}. Previous settings remain active. Fix the file and reload configuration before saving settings.`,
        )
      }
    } finally {
      setConfigReloading(false)
    }
  }

  // Root owns committed preferences and the cross-dialog save lock; theme previews stay in the UI.
  const updateConfig = async (next: Config) => {
    if (configSaving()) throw new Error("A settings save is already in progress")
    if (configReloading()) throw new Error("A configuration reload is in progress")
    if (configError()) throw new Error(configError())
    setConfigSaving(true)
    try {
      await services.saveConfig(next)
      setConfig(next)
    } finally {
      setConfigSaving(false)
    }
  }

  let recentRequest = 0
  const failedRecents = new Set<string>()
  const availableRecents = (repositories: string[]) => repositories.filter((repository) => !failedRecents.has(repository.toLowerCase()))
  const refreshRecent = async () => {
    const request = ++recentRequest
    try {
      const repositories = await services.loadRecentRepositories()
      if (!renderer.isDestroyed && request === recentRequest) setRecent(availableRecents(repositories))
    } catch {
      // Recents are optional; keep the last usable list when persistence is unavailable.
    }
  }
  const updateRecent = (write: () => Promise<void>) => {
    recentWrites = recentWrites.then(write).catch(() => {})
    void recentWrites.then(() => {
      if (!disposed) return refreshRecent()
    })
  }
  const accessibleRepository = createMemo(() => {
    const current = session.state()
    return current.status === "ready" ? current.repository : undefined
  })
  const failedRepository = createMemo(() => {
    const current = session.state()
    return current.status === "error" ? current.repository : undefined
  })
  const loadingMessage = createMemo(() => {
    if (view() === "resolving") return "Loading repository…"
    const current = session.state()
    if (view() !== "repository") return undefined
    // A repository's saved tab is its first page, so it is not shown before that has been read.
    const waiting = current.status === "loading" || (current.status === "ready" && !preferencesReady(current.repository))
    return waiting ? "Loading repository…" : undefined
  })
  const startupLoading = createMemo<boolean>((startup) => startup && loadingMessage() !== undefined, true)
  createEffect(() => {
    const repository = accessibleRepository()
    if (!repository) return
    void loadPreferences(repository)
    failedRecents.delete(repository.toLowerCase())
    updateRecent(() => services.rememberRepository(repository))
  })
  createEffect(() => {
    const repository = failedRepository()
    if (!repository) return
    failedRecents.add(repository.toLowerCase())
    setRecent(availableRecents)
    updateRecent(() => services.forgetRepository(repository))
  })
  type RepositoryReturn = { repository: string; state: NavigationState; entry?: NavigationState }
  const [repositoryReturns, setRepositoryReturns] = createSignal<(RepositoryReturn | "inbox")[]>([])
  let pendingState: RepositoryReturn | undefined
  let pendingNavigation: (InitialNavigation & { repository: string }) | undefined
  let loadScope: RepositoryScope = "full"
  const loadRepository = (repository: string, branch?: string, metadata?: Repo) => {
    const reading = branch === undefined ? loadPreferences(repository) : undefined
    const remembered = branch === undefined && repositoryBranches.read(repository)
    return session.load(
      repository,
      loadScope,
      undefined,
      branch,
      reading || remembered
        ? async (signal) => {
            if (reading) await Promise.race([savedArrived.promise, reading])
            const remembered = repositoryBranches.read(repository)
            if (signal.aborted || !remembered) return
            const head = await services.loadBranchHead(repository, remembered, { signal })
            if (head) return remembered
            if (!signal.aborted && !disposed) repositoryBranches.remember(repository, null)
          }
        : undefined,
      metadata,
    )
  }
  const open = (repository: string, initial?: InitialNavigation, followingLink = false, metadata?: Repo) => {
    void loadPreferences(repository)
    if (!followingLink) {
      setRepositoryReturns([])
      pendingState = undefined
    }
    pendingNavigation = initial ? { ...initial, repository } : undefined
    setLaunchError(undefined)
    const restored = pendingState?.state
    loadScope =
      initial?.detail || initial?.diff || restored?.details?.[restored.page] || restored?.diffs?.[restored.page]
        ? "detail"
        : // Until its saved tab is known, no page's data is asked for: the view asks for its own once shown.
          (initial?.page ??
          restored?.page ??
          repositoryTabs.read(repository) ??
          (untrack(() => preferencesReady(repository)) ? "overview" : "detail"))
    if (session.code && loadScope === "overview") loadScope = "code"
    session.prioritize?.(loadScope)
    if (!focus()) loadScope = "full"
    void loadRepository(repository, initial?.branch, metadata)
    setView("repository")
  }
  const followRepository = (repository: string, initial: InitialNavigation, origin: NavigationState, entry?: NavigationState) => {
    const current = session.state()
    if (current.status !== "ready") return
    setRepositoryReturns((items) => [...items, { repository: current.repository, state: origin, entry }])
    pendingState = undefined
    open(repository, initial, true)
  }
  const showInbox = (state?: NavigationState, entry?: NavigationState) => {
    const current = session.state()
    const index = repositoryReturns().indexOf("inbox")
    setView("inbox")
    if (index >= 0) setRepositoryReturns((items) => items.slice(0, index))
    else if (state && current.status === "ready")
      setRepositoryReturns((items) => [...items, { repository: current.repository, state, entry }])
  }
  const returnToRepository = () => {
    const items = repositoryReturns()
    const previous = items.at(-1)
    if (!previous) return false
    if (previous === "inbox") {
      pendingNavigation = undefined
      pendingState = undefined
      showInbox()
      return true
    }
    setRepositoryReturns(items.slice(0, -1))
    pendingState = previous
    if (view() === "inbox" && accessibleRepository() === previous.repository) setView("repository")
    else open(previous.repository, undefined, true)
    return true
  }
  const [switchReturn, setSwitchReturn] = createSignal<View>("repository")
  const showSwitcher = () => {
    setSwitchReturn(view())
    setView("switch")
    void refreshRecent()
  }
  const showUnsupported = (repository: string, unsupported: UnsupportedLaunch) => {
    setUnsupportedLink({ repository, ...unsupported })
    setView("unsupported")
  }
  const resolveRef = async (repository: string, ref: LaunchRef): Promise<InitialNavigation | UnsupportedLaunch> => {
    if (ref.view === "commit") {
      const sha = await services.loadRefCommit(repository, ref.name)
      if (!sha) throw new Error(`No branch, tag, or commit named “${ref.name}”`)
      return { detail: { kind: "commit", sha } }
    }
    if (await services.loadBranchHead(repository, ref.name)) return { page: "commits", branch: ref.name }
    if (await services.loadTagExists(repository, ref.name))
      return { url: ref.url, title: TAGS_NOT_SUPPORTED, closest: { repositoryArgument: repository, initialPage: "commits" } }
    throw new Error(`No branch named “${ref.name}”`)
  }
  const resolveLaunch = async (request: LaunchRequest) => {
    setLaunchError(undefined)
    if (request.unsupported) return showUnsupported(request.repository, request.unsupported)
    setView("resolving")
    let detail: DetailTarget | undefined
    let { page, branch } = request
    let metadata: Repo | undefined
    try {
      if (request.verify) {
        metadata = await request.verify()
        if (renderer.isDestroyed) return
        request = { ...request, repository: metadata.nameWithOwner, verify: undefined }
      }
      detail =
        request.detail?.kind === "number"
          ? { kind: await services.loadIssueKind(request.repository, request.detail.number), number: request.detail.number }
          : request.detail
      if (request.ref) {
        const resolved = await resolveRef(request.repository, request.ref)
        if (renderer.isDestroyed) return
        if ("closest" in resolved) return showUnsupported(request.repository, resolved)
        ;({ detail, page, branch } = { detail: resolved.detail, page: resolved.page, branch: resolved.branch })
      }
    } catch (error) {
      if (renderer.isDestroyed) return
      const target = request.detail?.kind === "number" ? `#${request.detail.number}` : ""
      const message = error instanceof Error ? error.message : "Could not resolve the link"
      const title = request.verify
        ? "Repository unavailable"
        : request.ref
          ? request.ref.view === "commit"
            ? "Commit unavailable"
            : "Branch unavailable"
          : "Issue/PR unavailable"
      setLaunchError({
        ...request,
        title,
        message: `Could not open ${request.repository}${target}: ${message}`,
        httpStatus: error instanceof GitHubApiError ? error.status : undefined,
      })
      setView("launch-error")
      return
    }
    if (!renderer.isDestroyed) {
      const { repository, diff, comment, create } = request
      const intent = {
        ...(comment !== undefined && detail ? { comment } : {}),
        ...(create ? { create } : {}),
        ...(branch ? { branch } : {}),
      }
      open(repository, detail || page || diff || create ? { detail, page, diff, ...intent } : undefined, false, metadata)
    }
  }
  const openLink = (location: LaunchLocation) => {
    if (location.inbox) return showInbox()
    if (location.repositoryArgument) void resolveLaunch(launchRequest(location.repositoryArgument, location))
  }

  onMount(() => {
    void refreshLocalRepository().catch(() => setLocalRepository(undefined))
    let savedTabs: RepositoryTabs | undefined
    let savedSettled = false
    const allSaved = services
      .loadRepositoryTabPreferences()
      .catch(() => undefined)
      .then((all) => {
        savedTabs = all?.tabs
        savedSettled = true
        if (all?.branches) repositoryBranches.load(all.branches)
        if (all?.tabs) repositoryTabs.load(all.tabs)
        if (all?.tabBarHidden) tabBarHidden.load(all.tabBarHidden)
        if (!all || all.incomplete) return
        setSavedLoaded(true)
        savedArrived.resolve()
      })
    void Promise.all([
      (props.inbox
        ? Promise.resolve(undefined)
        : savedResume
          ? Promise.resolve(savedResume.repository)
          : services.resolveRepository(props.repositoryArgument, props.cwd)
      ).catch((error) => {
        if (!renderer.isDestroyed) setPickerError(error instanceof Error ? error.message : "Could not resolve GitHub repository")
        return undefined
      }),
      services.loadRecentRepositories().catch(() => []),
      props.initialConfig
        ? Promise.resolve(props.initialConfig)
        : services.loadConfig().catch((error) => {
            const message = error instanceof Error ? error.message : "Could not load config"
            setConfigError(configLoadWarning(message))
            return { ...defaultConfig }
          }),
    ]).then(async ([resolved, repositories, loadedConfig]) => {
      if (renderer.isDestroyed) return
      // Only a first run can be offered the tip, and it has next to nothing saved to wait for.
      const tip = !!props.onShortcutTipShown && !savedResume && !repositories.length && !loadedConfig.showStatusBarHints
      if (tip && !savedSettled) await waitForPreference(allSaved)
      // Usually everything has loaded by now. Otherwise the first repository reads its own.
      const first = savedResume?.repository ?? (typeof resolved === "string" ? resolved : resolved?.repository)
      const reading = first === undefined ? undefined : loadPreferences(first)
      if (reading) await Promise.race([savedArrived.promise, reading])
      if (renderer.isDestroyed) return
      setRecent(repositories)
      shortcutTipAvailable = tip && savedSettled && !Object.keys(savedTabs ?? {}).length
      setConfig(loadedConfig)
      if (loadedConfig.checkForUpdates) startUpdateCheck()
      if (props.inbox) return showInbox()
      if (savedResume) {
        pendingState = savedResume
        open(savedResume.repository, undefined, true)
        return
      }
      if (resolved)
        return resolveLaunch({
          ...launchRequest(typeof resolved === "string" ? resolved : resolved.repository, {
            initialDetail: props.initialDetail,
            initialPage: props.initialPage,
            initialDiff: props.initialDiff,
            initialComment: props.initialComment,
            initialCreate: props.initialCreate,
            initialRef: props.initialRef,
            unsupported: props.unsupported,
          }),
          verify: typeof resolved === "string" ? undefined : resolved.verify,
        })
      if (!pickerError()) {
        if (props.repositoryArgument === ".")
          setPickerError(
            props.initialDetail
              ? "No GitHub repository found in the current directory. Pass owner/repo explicitly."
              : "No GitHub repository found",
          )
        else if (props.repositoryArgument) setPickerError(`Invalid repository: “${props.repositoryArgument}”`)
      }
      setView("picker")
    })
  })

  return (
    <KeybindingsProvider overrides={config().keybindings}>
      <RootShortcuts
        onInterrupt={interrupt}
        onSuspend={props.onSuspend}
        onQuit={quit}
        onReload={() => void reloadConfig()}
        onBack={() =>
          view() === "repository" && (session.state().status !== "ready" || loadingMessage() !== undefined) ? returnToRepository() : false
        }
      />
      <ThemeProvider name={config().theme} mode={config().colorMode} themes={config().themes}>
        <MotionProvider reduced={config().reducedMotion}>
          <MouseSurface>
            <Show when={config().copyOnSelect}>
              <SelectionClipboard onCopy={services.copyToHostClipboard} showToasts={config().showToasts} />
            </Show>
            <Show when={view() === "inbox" || repositoryReturns().includes("inbox") || (view() === "switch" && switchReturn() === "inbox")}>
              <RetainedPane visible={view() === "inbox"}>
                <InboxScreen
                  active={view() === "inbox"}
                  config={config()}
                  configSaving={configSaving() || configReloading()}
                  configError={configError()}
                  onConfigChange={updateConfig}
                  load={services.loadNotifications}
                  markRead={tracked(services.markNotificationRead)}
                  onQuit={quit}
                  onOpen={(repository, detail, onDetailReady) => {
                    setRepositoryReturns((items) => [...items, "inbox"])
                    open(repository, { detail, onDetailReady }, true)
                  }}
                  onOpenUrl={services.openUrl}
                  onCopy={services.copyToHostClipboard}
                  onSwitchRepository={showSwitcher}
                  onBack={() => {
                    if (!returnToRepository()) setView("picker")
                  }}
                />
              </RetainedPane>
            </Show>
            <Show
              when={view() === "repository" && !loadingMessage()}
              fallback={
                <Switch>
                  {/* Stays mounted from repository discovery through session loading. */}
                  <Match when={loadingMessage()}>
                    <LoadingScreen
                      message={loadingMessage() ?? ""}
                      immediate={startupLoading()}
                      onSwitchRepository={view() === "repository" ? showSwitcher : undefined}
                    />
                  </Match>
                  <Match when={view() === "launch-error" && launchError()}>
                    {(current) => (
                      <RepositoryLoadError
                        title={current().title ?? "Issue/PR unavailable"}
                        repository={current().repository}
                        message={current().message}
                        onRetry={current().httpStatus === 404 ? undefined : () => void resolveLaunch(current())}
                        onSwitchRepository={showSwitcher}
                        showStatusBarHints={config().showStatusBarHints}
                        onQuit={quit}
                      />
                    )}
                  </Match>
                  <Match when={view() === "unsupported" && unsupportedLink()}>
                    {(current) => (
                      <UnsupportedPage
                        title={current().title}
                        url={current().url}
                        destination={destinationLabel(current().closest)}
                        onOpenGitHub={() => services.openUrl(current().url)}
                        onContinue={() => void resolveLaunch(launchRequest(current().repository, current().closest))}
                        onSwitchRepository={showSwitcher}
                        showStatusBarHints={config().showStatusBarHints}
                        onQuit={quit}
                      />
                    )}
                  </Match>
                  <Match when={view() === "switch"}>
                    <SwitchRepositoryScreen
                      recent={recent()}
                      showScrollbar={config().showScrollbars}
                      showStatusBarHints={config().showStatusBarHints}
                      onOpen={open}
                      onOpenLink={openLink}
                      onClose={() => setView(switchReturn())}
                    />
                  </Match>
                  <Match when={view() === "picker"}>
                    <RepositoryPicker recent={recent()} error={pickerError()} onOpen={open} onOpenLink={openLink} onQuit={quit} />
                  </Match>
                </Switch>
              }
            >
              <Switch>
                <Match when={session.state().status === "error" ? (session.state() as ErrorState) : undefined}>
                  {(current) => (
                    <RepositoryLoadError
                      repository={current().repository}
                      message={current().message}
                      onRetry={
                        current().httpStatus === 404
                          ? undefined
                          : () => void loadRepository(current().repository, pendingNavigation?.branch)
                      }
                      onSwitchRepository={showSwitcher}
                      showStatusBarHints={config().showStatusBarHints}
                      onQuit={quit}
                    />
                  )}
                </Match>
                <Match when={session.state().status === "ready" ? (session.state() as ReadyState) : undefined}>
                  {(current) => (
                    <Show when={current().repository} keyed>
                      {(repositoryName) => (
                        <ErrorBoundary
                          fallback={(error, reset) => (
                            <RepositoryLoadError
                              title="Something went wrong"
                              repository={repositoryName}
                              message={`${error instanceof Error ? error.message : String(error)}. Your drafts are saved; retry to reopen the repository.`}
                              onRetry={reset}
                              onSwitchRepository={showSwitcher}
                              showStatusBarHints={config().showStatusBarHints}
                              onQuit={quit}
                            />
                          )}
                        >
                          {(() => {
                            // Consume only when this repository actually mounts, preserving intent across metadata retries.
                            const initialNavigation =
                              pendingNavigation?.repository.toLowerCase() === repositoryName.toLowerCase() ? pendingNavigation : undefined
                            if (initialNavigation) pendingNavigation = undefined
                            const restored =
                              pendingState?.repository.toLowerCase() === repositoryName.toLowerCase() ? pendingState : undefined
                            if (restored) pendingState = undefined
                            const onShortcutTipShown = shortcutTipAvailable
                              ? () => {
                                  shortcutTipAvailable = false
                                  props.onShortcutTipShown?.()
                                }
                              : undefined
                            return (
                              <App
                                data={() => current().data}
                                operations={() => current().operations}
                                code={session.code}
                                repositoryStar={session.star && { ...session.star, toggle: tracked(session.star.toggle) }}
                                initialPage={repositoryTabs.read(repositoryName)}
                                tabBarHidden={tabBarHidden.read(repositoryName)}
                                onToggleTabBar={() => tabBarHidden.remember(repositoryName, !tabBarHidden.read(repositoryName))}
                                initialNavigation={initialNavigation}
                                focus={focus()}
                                onOpenFullApp={() => setFocus(false)}
                                onVisibleScope={(scope) => session.prioritize?.(scope)}
                                onEnsureResources={(scope) => {
                                  void session.ensure?.(scope)
                                }}
                                initialState={restored?.state}
                                resume={!!restored && restored === savedResume}
                                onNavigationChange={(state) => props.onNavigationChange?.(resumeLocation(repositoryName, state))}
                                onShortcutTipShown={onShortcutTipShown}
                                repositoryEntry={restored?.entry}
                                onReturnToRepository={
                                  repositoryReturns().length
                                    ? () => {
                                        returnToRepository()
                                      }
                                    : undefined
                                }
                                onOpenLocation={followRepository}
                                onResolveIssueKind={services.loadIssueKind}
                                onResolveBranch={services.loadBranchHead}
                                onResolveCommit={services.loadRefCommit}
                                onResolveTag={services.loadTagExists}
                                onOpenLink={openLink}
                                onOpenUrl={services.openUrl}
                                onPageChange={(page) => {
                                  if (!focus()) repositoryTabs.remember(repositoryName, page)
                                }}
                                updateNotice={config().checkForUpdates ? updateNotice() : undefined}
                                config={config()}
                                configSaving={configSaving() || configReloading()}
                                configError={configError()}
                                onConfigChange={updateConfig}
                                cwd={props.cwd}
                                localRepository={localRepository()}
                                onCommandCaptureCancel={(cancel) => {
                                  commandCancel = cancel
                                }}
                                onRunCommand={async (spec, output, signal) => {
                                  if (signal.aborted) throw new Error("Command cancelled before execution")
                                  return services.runCommand(spec, output)
                                }}
                                onQuit={quit}
                                onRefresh={() => void session.refresh()}
                                recentRepositories={recent()}
                                onRefreshRecentRepositories={refreshRecent}
                                onSwitchRepository={open}
                                onInbox={showInbox}
                                onOpenReference={(repository, detail) => open(repository, { detail })}
                                onOpenDocument={(source) => session.openDocument(source)}
                                onRetryResource={(resource) => void session.retryResource(resource)}
                                canSwitchBranch={session.canSwitchBranch()}
                                onBranchChange={(branch) => void session.switchBranch(branch)}
                                onSelectBranch={(branch) =>
                                  void session.switchBranch(branch, () => {
                                    if (!disposed) repositoryBranches.remember(repositoryName, branch)
                                  })
                                }
                                onLoadMoreBranches={session.loadMoreBranches}
                                onLoadMoreCommits={session.loadMoreCommits}
                                diffs={session.diffs?.()}
                                onLoadDiff={session.loadDiff}
                                onCloseDiff={session.clearDiff}
                                runDetail={session.runDetail()}
                                onLoadRun={session.loadRun}
                                onLoadMoreRunJobs={session.loadMoreRunJobs}
                                onCloseRun={session.clearRun}
                                commitDetail={session.commitDetail()}
                                onLoadCommit={session.loadCommit}
                                onLoadMoreCommitFiles={session.loadMoreCommitFiles}
                                onCloseCommit={session.clearCommit}
                                getReactionAction={session.reactionAction}
                                onAddReaction={tracked(session.addReaction)}
                                onRemoveReaction={tracked(session.removeReaction)}
                                issueDetail={session.issueDetail()}
                                onLoadIssue={session.loadIssue}
                                onLoadMoreIssueComments={session.loadMoreIssueComments}
                                onRetryIssueReferences={session.retryIssueReferences}
                                onCloseIssue={session.clearIssue}
                                assignableUsers={session.assignableUsers?.()}
                                onLoadAssignableUsers={session.loadAssignableUsers}
                                onReloadAssignableUsers={session.reloadAssignableUsers}
                                onSearchMentionUsers={session.searchMentionableUsers}
                                getCommentDraft={session.commentDraft}
                                getIssueAction={session.issueAction}
                                onPrepareIssueAction={session.prepareIssueAction}
                                onIssueDraftChange={session.updateIssueDraft}
                                onDiscardIssueDraft={session.discardIssueDraft}
                                onSubmitIssueAction={tracked(session.submitIssueAction)}
                                reviews={reviews}
                                inlineDrafts={inlineDrafts}
                                newIssueDrafts={newIssueDrafts}
                                newPullDrafts={newPullDrafts}
                                replyDrafts={replyDrafts}
                                onPostInlineComment={tracked(inlineComments.post)}
                                onMergePull={tracked(session.mergePull)}
                                onUpdatePullDraft={tracked(session.updatePullDraft)}
                                onEditIssueText={tracked(session.editIssueText)}
                                onEditComment={tracked(session.editComment)}
                                onCreateIssue={tracked(session.createIssue)}
                                onLoadIssueTemplates={session.loadIssueTemplates}
                                onComparePull={session.comparePullBranches}
                                onLoadPullRepositories={session.loadPullRepositories}
                                onLoadPullTemplates={session.loadPullTemplates}
                                onLoadPullBranches={session.loadPullBranches}
                                onCreatePull={tracked(session.createPull)}
                                onCheckMerge={(base, head) => {
                                  const local = localRepository()
                                  return local
                                    ? services.checkMerge(local.directory, base, head)
                                    : Promise.resolve({ status: "unavailable", reason: "open opengh in a local checkout" })
                                }}
                                onLoadLocalBranch={() => {
                                  const local = localRepository()
                                  return local ? services.readLocalBranch(local.directory) : Promise.resolve(undefined)
                                }}
                                onLoadBranchUpstream={(branch) => {
                                  const local = localRepository()
                                  return local ? services.readBranchUpstream(local.directory, branch) : Promise.resolve(undefined)
                                }}
                                onLoadPullMergeMessage={session.loadPullMergeMessage}
                                pullDetail={session.pullDetail()}
                                onLoadPull={session.loadPull}
                                onLoadMorePullComments={session.loadMorePullComments}
                                onRetryPullReferences={session.retryPullReferences}
                                onRetryPullCommits={session.retryPullCommits}
                                onRetryPullContext={session.retryPullContext}
                                onPostReviewReply={session.postReviewReply ? tracked(session.postReviewReply) : undefined}
                                onClosePull={session.clearPull}
                                onInvalidatePull={session.invalidatePull}
                                onOpenInBrowser={(target, repository, view) =>
                                  services.openGitHub(repository ?? repositoryName, target, view)
                                }
                                onCopyToClipboard={services.copyToHostClipboard}
                                onLoadMoreRuns={session.loadMoreRuns}
                                onWorkFindChange={
                                  session.setWorkFind ? (kind, query) => void session.setWorkFind?.(kind, query) : undefined
                                }
                                onLoadMoreIssues={session.loadMoreIssues}
                                onLoadMorePulls={session.loadMorePulls}
                              />
                            )
                          })()}
                        </ErrorBoundary>
                      )}
                    </Show>
                  )}
                </Match>
              </Switch>
            </Show>
            <Show when={(view() !== "repository" || session.state().status !== "ready" || loadingMessage()) && notices.current()}>
              <box position="absolute" left={0} right={0} bottom={0} height={1} zIndex={350}>
                <StatusBar notifications />
              </box>
            </Show>
            <Show when={!quitDraftSaveError() && session.draftSaveError?.() && session.draftSaveError?.() !== dismissedDraftError()}>
              <Toast
                enabled={config().showToasts}
                title="Draft not saved locally"
                message={session.draftSaveError?.() ?? ""}
                onDismiss={() => setDismissedDraftError(session.draftSaveError?.())}
              />
            </Show>
            <Show when={quitDraftSaveError()}>
              <Toast
                enabled={config().showToasts}
                whenMuted="dialog"
                title="Draft not saved — quit cancelled"
                message="Your draft is retained in memory. Fix local storage and quit again to retry."
                onDismiss={() => setQuitDraftSaveError(false)}
              />
            </Show>
            <Show
              when={
                !quitDraftSaveError() && !quitSaveError() && inlineDrafts.error() !== dismissedInlineDraftError() && inlineDrafts.error()
              }
            >
              {(message) => (
                <Toast
                  enabled={config().showToasts}
                  title="Inline comment drafts"
                  message={message()}
                  onDismiss={() => setDismissedInlineDraftError(inlineDrafts.error())}
                />
              )}
            </Show>
            <Show when={quitSaveError()}>
              {(error) => (
                <Toast
                  enabled={config().showToasts}
                  whenMuted="dialog"
                  title={error().title}
                  message={error().message}
                  onDismiss={() => setQuitSaveError(undefined)}
                />
              )}
            </Show>
            <Show when={waitingForWrites()}>
              <Toast
                enabled={config().showToasts}
                whenMuted="status"
                title="Sending to GitHub"
                message="Quit again to exit now."
                tone="info"
                duration={60_000}
                onDismiss={() => {}}
              />
            </Show>
            <Show when={props.unexpectedError?.()}>
              {(message) => (
                <Toast
                  enabled={config().showToasts}
                  title="Something went wrong"
                  message={message()}
                  duration={10_000}
                  onDismiss={() => props.onDismissUnexpectedError?.()}
                />
              )}
            </Show>
            <Show when={configReloaded()}>
              <Toast
                enabled={config().showToasts}
                title="Config reloaded"
                message=""
                tone="success"
                duration={2000}
                onDismiss={() => setConfigReloaded(false)}
              />
            </Show>
            <Show when={view() !== "resolving" && configError() && !configWarningDismissed()}>
              <Toast
                enabled={config().showToasts}
                title={configReloadFailed() ? "Config reload failed" : "Using default settings"}
                message={configReloadFailed() ? "" : configError()}
                onDismiss={() => setConfigWarningDismissed(true)}
              />
            </Show>
          </MouseSurface>
        </MotionProvider>
      </ThemeProvider>
    </KeybindingsProvider>
  )
}

function RootShortcuts(props: {
  onInterrupt(): false | void
  onSuspend?: () => void
  onQuit(): void
  onReload(): void
  onBack(): boolean
}) {
  const keys = useKeyActions(
    {
      "global.interrupt": (event) => {
        if (props.onInterrupt() === false && !keys.dispatch(event, "dialog.close")) props.onQuit()
      },
      "global.reloadConfig": () => props.onReload(),
      "global.suspend": () => (props.onSuspend ? props.onSuspend() : false),
    },
    { priority: 1000 },
  )
  useKeyActions({ "global.quit": () => props.onQuit(), "navigation.back": () => props.onBack() }, { priority: -100 })
  return null
}
