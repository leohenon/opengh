# Usage

opengh is a terminal interface for GitHub.com repositories.

Run `opengh` to get started. See the [CLI reference](cli.md) for options. opengh needs a
signed-in GitHub CLI; see [Installation](installation.md#authenticate).

## Navigation

Use the keyboard or mouse. Arrow keys move between tabs and items, and `1`–`5` jump to a tab; `enter` opens an item and `esc` goes back. opengh shows one repository at a time. Press `S` to switch, and `esc` to go back after a link opens another repository. Except for running Actions, pages don't update on their own. Press `r` to refresh, or to retry after an error.

Press `?` for shortcuts or right-click for actions. For anything opengh doesn't do yet, press `o` to open it on GitHub, or `y` to copy its link (a SHA for commits). See [Keybindings](keybindings.md) for defaults and customization. Press `,` to open [settings](configuration.md).

In tmux, add `set -g mouse on` for mouse support. If right-click does something else in your terminal, press `?` for shortcuts.

## Notifications

Run `opengh inbox` to browse notifications across repositories.

## Code

Press `s` to show or hide Files and `Tab` to switch focus between the tree and preview. In the tree, `Enter` expands a folder or opens a file.

## Issues and pull requests

Press `c` on a list to create an issue or pull request, or on an issue or pull request to comment, then `ctrl+s` to post. `esc` saves the draft and `ctrl+d` clears it. Type `@` to mention users.

Press `a` for actions: edit, assign, close/reopen, or mark an issue as a duplicate. On a pull request, you can also review, merge, and mark it as a draft or ready for review.

## Diffs

Press `D` or use the right-click menu to open a commit or PR diff, and `esc` to come back. In a diff, `,` / `.` switch files, `[` / `]` move between hunks, `t` switches between split and unified layouts, and `w` toggles line wrapping. Press `F` to filter files and `/` to search.

## Reviews

In a PR diff, click a line's `[+]` to comment on it. To review, press `a` → **Review…** on the PR page, choose a review type, and post it with a comment. Inline comments post separately from the review. Press `R` to reply to a review thread.

## Commits and Actions

Press `B` to choose a branch on Commits. opengh remembers your pick for each repository, even after you quit. A link to a specific branch takes you to that branch without replacing your pick. If your saved branch is gone, opengh opens the repository’s default branch. This never changes your local Git checkout.

In Actions, press `F`, type a query like `workflow:CI status:failure branch:main`, then press `enter` to apply it or `esc` to cancel or clear it. GitHub filters by workflow, `status:`, `branch:`, `actor:`, `event:`, `created:`, `sha:` and `check_suite_id:`. Use a workflow ID, filename or unique name (quote spaces, e.g. `workflow:"Build app"`). opengh matches partial or ambiguous names and free text (including run titles and IDs) on each page. Scroll to the bottom to load older runs. If no runs match, scroll down or press `↓` to check the next page.

Open a run to see its jobs and steps, which update while the run is in progress. CI links on pull requests open the same view. Job logs aren't shown yet.

## Links

GitHub links open in opengh, including links to comments, branches, comparisons, and new issues or pull requests. Pages it doesn't support yet, such as discussions and releases, open in your browser.

You can also paste a GitHub link into the repository switcher (`S`).

## Search

Press `/` to search loaded content on any page.

On the Issues or Pull Requests list, press `F` or click the filter bar, enter a GitHub query such as `label:bug author:@me` or `review-requested:@me -is:draft`, then press `enter`. Results follow the Open/Closed tab, newest first, and the tabs show the number of matches. Press `esc` to clear.

Press `F` in the code tree or on a diff to filter files.

## Loading

The full app loads the visible tab first and uses spare GitHub request slots to warm the other tabs. Switching tabs promotes reads already in the queue. Focus mode still loads only the requested page.
