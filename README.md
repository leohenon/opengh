<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark-jetbrains.png" />
    <img src="docs/assets/logo-light-jetbrains.png" alt="opengh" width="280" />
  </picture>
</p>

<p align="center">
  <a href="https://github.com/leohenon/opengh/releases"><img src="https://img.shields.io/github/v/release/leohenon/opengh?sort=semver&amp;style=flat-square&amp;labelColor=24292f&amp;color=0969da" alt="Latest release" /></a>&nbsp;
  <a href="https://github.com/leohenon/opengh/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/leohenon/opengh/ci.yml?style=flat-square&amp;branch=main&amp;label=CI&amp;labelColor=24292f" alt="CI" /></a>&nbsp;
  <a href="https://leohenon.github.io/opengh/docs/installation/"><img src="https://img.shields.io/static/v1?label=macOS&amp;message=Intel%20%2F%20Apple%20silicon&amp;color=57606a&amp;labelColor=24292f&amp;style=flat-square" alt="macOS: Intel and Apple silicon" /></a>&nbsp;
  <a href="https://leohenon.github.io/opengh/docs/installation/"><img src="https://img.shields.io/static/v1?label=Linux&amp;message=x86-64%20%2F%20ARM64&amp;color=57606a&amp;labelColor=24292f&amp;style=flat-square" alt="Linux: x86-64 and ARM64" /></a>&nbsp;
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-57606a?labelColor=24292f&amp;style=flat-square" alt="MIT License" /></a>
</p>

<p align="center">Run <code>opengh</code> in your repo, or pass it a GitHub link, and you're there. You'll already know your way around.</p>

<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/assets/screenshot-dark.png" />
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/screenshot-light.png" />
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshot-dark-animated.svg" type="image/svg+xml" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/screenshot-light-animated.svg" type="image/svg+xml" />
  <img src="docs/assets/screenshot-light.png" alt="opengh showing a split diff and inline review for OpenTUI PR #209" />
</picture>

> **Public beta:** Commands and config may change before v1.0. Please [report bugs](https://github.com/leohenon/opengh/issues).

## Install · [Guide](https://leohenon.github.io/opengh/docs/installation/)

Available for macOS and Linux. The only requirement is a signed-in [GitHub CLI](https://leohenon.github.io/opengh/docs/installation/#authenticate).

```sh
# Curl
curl -fsSL https://github.com/leohenon/opengh/releases/latest/download/install.sh | sh

# Homebrew
brew install leohenon/tap/opengh

# npm
npm install --global @leohenon/opengh

# Nix
nix profile install github:leohenon/opengh#opengh nixpkgs#gh
```

## Get started · [Usage](https://leohenon.github.io/opengh/docs/usage/)

```sh
opengh .                                          # Current directory's repository
opengh owner/repo                                 # Any repository
opengh owner/repo --pr 123                        # Open a specific pull request
opengh owner/repo/pull/123                        # A GitHub link
```

## Update

```sh
opengh update
```

## For agents · [Agent CLI](https://leohenon.github.io/opengh/docs/agent-cli/)

Gives your agent a whole PR in one command, including the line comments `gh pr view` leaves out.

```sh
npx skills add leohenon/opengh --skill opengh --global
```

## Documentation

[Installation](https://leohenon.github.io/opengh/docs/installation/) · [Usage](https://leohenon.github.io/opengh/docs/usage/) · [CLI](https://leohenon.github.io/opengh/docs/cli/) · [Keybindings](https://leohenon.github.io/opengh/docs/keybindings/) · [Configuration](https://leohenon.github.io/opengh/docs/configuration/) · [Agent CLI](https://leohenon.github.io/opengh/docs/agent-cli/) · [Development](https://leohenon.github.io/opengh/docs/development/) · [Roadmap](ROADMAP.md)

---

<p align="center">
  <sub>
    <a href="https://github.com/leohenon/opengh/blob/main/LICENSE">MIT licensed</a> · Built with
    <a href="https://bun.sh/">Bun</a>,
    <a href="https://github.com/anomalyco/opentui">OpenTUI</a>,
    <a href="https://www.solidjs.com/">SolidJS</a>, and
    <a href="https://github.com/modem-dev/hunk">Hunk</a>.
  </sub>
</p>
