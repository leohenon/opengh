# Keybindings

## Change a shortcut

Set `keybindings` in your `config.json` file. See [Configuration](configuration.md).

```json
{
  "keybindings": {
    "global.help": ["f1"],
    "item.copy": []
  }
}
```

Press `ctrl+r` to reload.
Arrays replace defaults; `[]` disables an action.

## Key syntax

Use characters (`j`, `G`, `?`), named keys (`enter`, `esc`), or modifiers (`ctrl+q`). Uppercase means Shift; use `?`, not `shift+/`. Key sequences aren’t supported.

`ctrl+shift` and `super` may require enhanced terminal keyboard support.

If your terminal intercepts right-click, use keyboard shortcuts (`?` lists them).

## Search and find

`/` (`search.start`) searches loaded, visible content; `enter` confirms, `n`/`N` (`search.next`/`search.previous`) moves next/previous. `/` searches only the focused pane. Search is literal, case-insensitive unless uppercase is used, and does not filter lists.

Press `F` to filter the current list, `enter` to apply, or `esc` to cancel or clear the filter.

## Defaults

Source: [`src/keybindings.ts`](../src/keybindings.ts).

### Application

| Action                    | Keys     |
| ------------------------- | -------- |
| `global.quit`             | `q`      |
| `global.suspend`          | `ctrl+z` |
| `global.interrupt`        | `ctrl+c` |
| `global.reloadConfig`     | `ctrl+r` |
| `global.help`             | `?`      |
| `global.openFullApp`      | `ctrl+o` |
| `global.settings`         | `,`      |
| `global.switchRepository` | `S`      |
| `global.inbox`            | `I`      |
| `global.toggleTabBar`     | `M`      |

In a Unix shell with job control, `ctrl+z` suspends opengh and returns to the shell without printing the TUI. Run `fg` in the same shell to resume. Use `ctrl+-` to undo edits; to keep `ctrl+z` for undo, set `"global.suspend": []` and include `"ctrl+z"` in `"editor.undo"`.

### Navigation and search

| Action                    | Keys                         |
| ------------------------- | ---------------------------- |
| `navigation.up`           | `up`, `k`                    |
| `navigation.down`         | `down`, `j`                  |
| `navigation.halfPageUp`   | `u`                          |
| `navigation.halfPageDown` | `d`                          |
| `navigation.pageUp`       | `pageup`, `b`, `shift+space` |
| `navigation.pageDown`     | `pagedown`, `f`, `space`     |
| `navigation.first`        | `g`                          |
| `navigation.last`         | `G`                          |
| `navigation.previousTab`  | `H`, `shift+left`            |
| `navigation.nextTab`      | `L`, `shift+right`           |
| `navigation.tab1`         | `1`                          |
| `navigation.tab2`         | `2`                          |
| `navigation.tab3`         | `3`                          |
| `navigation.tab4`         | `4`                          |
| `navigation.tab5`         | `5`                          |
| `navigation.activate`     | `enter`                      |
| `navigation.back`         | `esc`                        |
| `search.start`            | `/`                          |
| `search.next`             | `n`                          |
| `search.previous`         | `N`                          |
| `item.open`               | `o`                          |
| `item.copy`               | `y`                          |
| `item.diff`               | `D`                          |
| `view.refresh`            | `r`                          |

### Notifications inbox

| Action                | Keys               |
| --------------------- | ------------------ |
| `inbox.focusSidebar`  | `left`, `h`        |
| `inbox.focusList`     | `right`, `l`       |
| `inbox.toggleSidebar` | `s`                |
| `inbox.toggleUnread`  | `tab`, `shift+tab` |
| `inbox.filter`        | `F`                |
| `inbox.more`          | `]`                |

### Repository pages

On Code, `left`/`h` and `right`/`l` pan overflowing source when the preview is focused. Otherwise they focus the file tree (left) or preview (right)

| Action                  | Keys               |
| ----------------------- | ------------------ |
| `commits.chooseBranch`  | `B`                |
| `actions.filter`        | `F`                |
| `code.filterFiles`      | `F`                |
| `code.toggleFiles`      | `s`                |
| `code.switchFocus`      | `tab`, `shift+tab` |
| `code.toggleWrap`       | `w`                |
| `code.panLeft`          | `left`, `h`        |
| `code.panRight`         | `right`, `l`       |
| `work.toggleState`      | `tab`, `shift+tab` |
| `work.find`             | `F`                |
| `work.create`           | `c`                |
| `issue.comment`         | `c`                |
| `issue.actions`         | `a`                |
| `pull.reply`            | `R`                |
| `detail.references`     | `p`                |
| `detail.toggleTimeline` | `z`                |

### Diffs

| Action                | Keys               |
| --------------------- | ------------------ |
| `diff.openViewer`     | `v`                |
| `diff.previousFile`   | `,`                |
| `diff.nextFile`       | `.`                |
| `diff.toggleFiles`    | `s`                |
| `diff.switchFocus`    | `tab`, `shift+tab` |
| `diff.filterFiles`    | `F`                |
| `diff.previousHunk`   | `[`                |
| `diff.nextHunk`       | `]`                |
| `diff.toggleLayout`   | `t`                |
| `diff.toggleWrap`     | `w`                |
| `diff.toggleComments` | `z`                |
| `pull.reply`          | `R`                |
| `diff.panLeft`        | `left`, `h`        |
| `diff.panRight`       | `right`, `l`       |

### Username suggestions

Type `@` in a comment editor.

| Action           | Keys              |
| ---------------- | ----------------- |
| `mention.up`     | `shift+tab`, `up` |
| `mention.down`   | `tab`, `down`     |
| `mention.accept` | `enter`           |

### Dialogs and pickers

| Action                   | Keys                                          |
| ------------------------ | --------------------------------------------- |
| `dialog.close`           | `esc`                                         |
| `dialog.confirm`         | `enter`                                       |
| `dialog.submit`          | `ctrl+s`                                      |
| `picker.reload`          | `ctrl+r` (assignee picker: reload users)      |
| `dialog.discard`         | `ctrl+d`                                      |
| `dialog.toggleExpanded`  | `ctrl+o`                                      |
| `dialog.externalEditor`  | `ctrl+g`                                      |
| `dialog.togglePreview`   | `ctrl+p`                                      |
| `dialog.nextField`       | `tab`                                         |
| `dialog.previousField`   | `shift+tab`                                   |
| `dialog.previousChoice`  | `left`, `h`                                   |
| `dialog.nextChoice`      | `right`, `l`                                  |
| `references.switchTab`   | `tab`, `shift+tab`, `left`, `right`, `h`, `l` |
| `settings.previousValue` | `left`                                        |
| `settings.nextValue`     | `right`                                       |

### Commands

On Code, `code.repositoryActions` (`a`) opens the menu to clone or star/unstar the repository. The direct clone shortcut applies to Overview only.

| Action               | Keys |
| -------------------- | ---- |
| `command.clone`      | `x`  |
| `command.editPath`   | `e`  |
| `command.copyOutput` | `y`  |

### Text editing

| Action           | Keys                                                |
| ---------------- | --------------------------------------------------- |
| `editor.indent`  | `tab`                                               |
| `editor.outdent` | `shift+tab`                                         |
| `editor.undo`    | `super+z`, `ctrl+-`, `ctrl+_`                       |
| `editor.redo`    | `ctrl+shift+z`, `super+shift+z`, `ctrl+.`, `ctrl+^` |
| `editor.submit`  | `alt+enter`                                         |
