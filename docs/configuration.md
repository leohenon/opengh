# Configuration

## Change settings

Press `,` for settings. Changes save immediately.

Using a [Nerd Font](https://www.nerdfonts.com/)? Select **Nerd** under **Icon style**.

For a transparent background, try `lucent-blue` or `lucent-orng`. To see your
wallpaper through opengh, enable transparency in your terminal too.

### Images in tmux

For inline images in Ghostty or Kitty, tmux needs a truecolor client and `allow-passthrough` enabled. To enable it for one pane, run `tmux set-option -p allow-passthrough on` in that pane. For a persistent default, add this line to your `tmux.conf`:

```tmux
set -g allow-passthrough on
set -g focus-events on
```

Focus events let opengh redraw images as soon as you return to the pane.

## Edit the config file

Edit `~/.config/opengh/config.json`, then press `ctrl+r` to reload:

```json
{
  "theme": "github",
  "colorMode": "dark"
}
```

Omitted options use defaults. An absolute `XDG_CONFIG_HOME` changes the path to
`$XDG_CONFIG_HOME/opengh/config.json`.

## Options

| Key                  | Default                                       | Values / notes                                                                             |
| -------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `theme`              | `"opengh"`                                    | Bundled themes; browse in settings. Or a [custom theme](#custom-themes).                   |
| `colorMode`          | `"system"`                                    | `system`, `dark`, `light`. Detection falls back to dark.                                   |
| `markdownStyle`      | `"rich"`                                      | `rich`, `minimal`.                                                                         |
| `renderCodeMarkdown` | `true`                                        | Render Markdown files opened from Files. Turn off for source; the overview stays rendered. |
| `renderImages`       | `true`                                        | Show images in Markdown. Turn off to keep captions without fetching images.                |
| `compactHeader`      | `false`                                       | Single-row header.                                                                         |
| `showTabShortcuts`   | `true`                                        | Show tab shortcut labels.                                                                  |
| `showTabCounts`      | `true`                                        | Open issue/PR counts.                                                                      |
| `pageWidth`          | `"centered"`                                  | `centered`, `wide`.                                                                        |
| `detailsPlacement`   | `"auto"`                                      | `auto`: sidebar on wide terminals, inline otherwise. `inline`: always inline.              |
| `diffLayout`         | `"auto"`                                      | `auto`: split on wide terminals, unified below 80 columns. `split`, `unified`.             |
| `diffWrap`           | `false`                                       | Wrap long diff lines instead of panning.                                                   |
| `diffFullscreen`     | `true`                                        | Hide app tabs during diff review.                                                          |
| `iconStyle`          | `"unicode"`                                   | `nerd` requires a Nerd Font; `unicode` does not; `none` hides icons.                       |
| `showStatusBarHints` | `false`                                       | Shortcut hints.                                                                            |
| `showScrollbars`     | `false`                                       | Scrollbars for overflowing content.                                                        |
| `reducedMotion`      | `false`                                       | Static loading indicators.                                                                 |
| `showToasts`         | `true`                                        | Show toast popups. Errors stay visible when off.                                           |
| `copyOnSelect`       | `true`                                        | Copy selected text on mouse release. Turn off to leave the text selected.                  |
| `checkForUpdates`    | `true`                                        | Check daily for a new stable release (skipped when run from source).                       |
| `diffViewerCommand`  | `hunk patch {patch}` when `hunk` is on `PATH` | External diff viewer.                                                                      |
| `keybindings`        | No overrides                                  | [Customize shortcuts](keybindings.md#change-a-shortcut).                                   |

## Custom themes

A bundled `base` with color overrides:

```json
{
  "theme": "ocean",
  "themes": {
    "ocean": {
      "base": "nord",
      "colors": { "primary": "#7fd1ff", "background": { "dark": "#101820", "light": "#f5f7fa" } }
    }
  }
}
```

Colors are `#rrggbb` or a `dark`/`light` pair, keyed like the [bundled themes](../src/theme/assets).

## External diff viewer

Press `v` to open a loaded diff in the configured viewer:

```json
{ "diffViewerCommand": ["hunk", "patch", "{patch}"] }
```

Use an array of command arguments. `{patch}` is the patch file’s path, deleted when the viewer exits.

## Environment

| Variable           | Effect                                                                                |
| ------------------ | ------------------------------------------------------------------------------------- |
| `VISUAL`, `EDITOR` | External editor (`ctrl+g` in composers). `VISUAL` takes precedence; defaults to `vi`. |
