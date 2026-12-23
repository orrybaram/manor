<p align="center" style="color: rgba(255,255,255, 0.1)">
  <img width="128" height="128" alt="manor-icon" src="https://github.com/user-attachments/assets/a23b5707-f742-4463-9157-0d425ae4d5ac" />
</p>

<h1 align="center">Manor</h1>

<p align="center">
  <span><img src="https://img.shields.io/github/package-json/v/orrybaram/manor" alt="Version" /></span>
  <a href="https://github.com/orrybaram/manor/releases/latest/download/Manor-arm64.dmg"><img src="https://img.shields.io/github/v/release/orrybaram/manor?label=Download%20for%20Mac&logo=apple" alt="Download for Mac" /></a>
  <a href="#download"><img src="https://img.shields.io/badge/Download%20for%20Linux-.deb%20%7C%20AppImage-informational?logo=linux&logoColor=white" alt="Download for Linux" /></a>
</p>

<br />

<!-- Replace with actual GIF/screenshot of the app -->
<p align="center">
  <img alt="Manor — terminal walkthrough" width="800" src="https://github.com/user-attachments/assets/10f37687-1aa3-4e25-a4aa-45eadc522305" />
</p>

<br />

---

## Highlights

<table>
<tr>
<td width="50%">

### Projects & Workspaces

Organize repos into projects. Manage git worktrees as workspaces. Switch context in a keystroke with `Cmd+K`.

</td>
<td width="50%">

<!-- Replace with actual GIF -->
<img src="https://github.com/user-attachments/assets/00457aa3-7c99-48d4-9006-263255f6e00f" alt="Projects and workspaces demo" width="400" />

</td>
</tr>
<tr>
<td width="50%">

<!-- Replace with actual GIF -->
<img src="https://github.com/user-attachments/assets/36d9745e-8f5b-47d2-9509-0b0b2516361b" alt="Pane splitting demo" width="400" />

</td>
<td width="50%">

### Splits & Tabs

Split horizontally or vertically. Navigate panes and tabs with keyboard shortcuts. Layouts persist across restarts.

</td>
</tr>
<tr>
<td width="50%">

### GitHub & Linear

PR status badges appear next to branches. Browse your Linear issues and jump straight into the right project.

</td>
<td width="50%">

<!-- Replace with actual GIF -->
<img width="1172" height="1014" alt="CleanShot 2026-04-04 at 11 11 00@2x" src="https://github.com/user-attachments/assets/a113145e-d865-4abe-aec7-ad574db1c91d" />

</td>
</tr>
<tr>
<td width="50%">
<img width="556" height="382" alt="CleanShot 2026-04-04 at 11 12 42@2x" src="https://github.com/user-attachments/assets/398d5bf8-ee27-42d6-b1f1-bf54452fa87c" />
</td>
<td width="50%">

### AI Agent Awareness

See when Claude Code or other agents are active in a terminal — no more wondering which tab is running what.

</td>
</tr>

<tr>

<td width="50%">

### Theming

Per-project themes with hundreds of options. Matches your Ghostty config automatically.

</td>
<td width="50%">
<img width="556" height="382" alt="CleanShot 2026-04-04 at 11 12 42@2x" src="https://github.com/user-attachments/assets/d0fa17a2-1328-4f8f-8999-7b5038130c7b" />
</td>
</tr>
</table>

<br />

## Features

- **Terminal emulation** — Powered by xterm.js with WebGL rendering, search, image support, and clipboard integration
- **Tabs and pane splitting** — Split horizontally (`Cmd+D`) or vertically (`Cmd+Shift+D`), navigate with keyboard shortcuts
- **Projects and workspaces** — Organize repositories into projects, manage git worktrees as workspaces
- **Session persistence** — Terminal sessions survive app restarts via a background daemon process
- **GitHub integration** — View PR status badges next to branches
- **Linear integration** — Browse assigned issues and match them to projects
- **Built-in browser** — Preview dev servers in a side pane with full navigation, zoom, and an element picker that captures HTML, styles, and accessibility info — point at anything and feed it straight to your AI agent
- **Named previews** — Dev servers automatically get stable URLs like `myapp.localhost` instead of `localhost:3000` — zero config, powered by [portless](https://github.com/vercel-labs/portless)
- **Port scanner** — Detect running services across your workspaces
- **Branch and diff watching** — Track git branch changes and uncommitted line counts
- **AI agent detection** — Visual indicators when Claude Code or other agents are active in a terminal
- **Theming** — Per-project themes with hundreds of options; matches your Ghostty config automatically
- **Command palette** — Quick access to projects, workspaces, and actions via `Cmd+K`
- **Remote control** — Check on your agents from a phone, and get pushed a notification when one is blocked. Off by default; read [what it exposes](docs/remote-control.md) before turning it on
- **Remote hosts** — Put a project on a box you reach over ssh; agents keep running when your laptop lid closes, and their status catches up when you come back. See [Remote hosts](docs/remote-hosts.md)

<br />

---

## Getting Started

### Download

| | |
| --- | --- |
| **macOS** (Apple Silicon) | [`.dmg`](https://github.com/orrybaram/manor/releases/latest/download/Manor-arm64.dmg) |
| **Ubuntu, Debian** | [`.deb` for x64](https://github.com/orrybaram/manor/releases/latest/download/Manor-amd64.deb) · [`.deb` for arm64](https://github.com/orrybaram/manor/releases/latest/download/Manor-arm64.deb) |
| **Other Linux** | [AppImage for x64](https://github.com/orrybaram/manor/releases/latest/download/Manor-x86_64.AppImage) · [AppImage for arm64](https://github.com/orrybaram/manor/releases/latest/download/Manor-arm64.AppImage) |

Or browse [all releases](https://github.com/orrybaram/manor/releases).

#### On Linux

Needs Ubuntu 22.04, Debian 12 or anything as recent.

```bash
# .deb
sudo apt install ./Manor-amd64.deb

# AppImage
chmod +x Manor-x86_64.AppImage && ./Manor-x86_64.AppImage
```

- **Prefer the `.deb` on Ubuntu.** Ubuntu 23.10 and later stop an AppImage from using Chromium's sandbox, so Manor's AppImage runs without it there. The `.deb` installs the AppArmor profile that allows it.
- **Updates** arrive in the app either way. The `.deb` asks for your password when you choose *Restart now*.
- **Saving a Linear key or pairing a phone** needs a system keyring, such as GNOME Keyring or KWallet.
- The app's command is `manor-desktop`; `manor` is the [CLI](#agent-cli) inside Manor's terminals.

### Prerequisites

- **Node.js** (LTS recommended)
- **pnpm** — package manager

Native dependencies (`node-pty`, `electron`) are rebuilt automatically during install.

### From source

```bash
git clone https://github.com/orrybaram/manor.git
cd manor
pnpm install
pnpm dev
```

Run every command from the repo root. It is a pnpm workspace:

| Path | What lives there |
| --- | --- |
| `apps/desktop` | The Electron app: `src/` (renderer), `electron/` (main process, daemon, host server, CLI), `tests/`, build resources, the host Docker image |
| `apps/relay` | The Cloudflare Worker that pairs phones and serves the web app |
| `packages/protocol` | `@manor/protocol`: relay crypto and wire formats, shared by the desktop app and the relay |
| `docs/` | Research notes and reports |
| `scripts/release.mjs` | `pnpm release` |

<br />

## Agent CLI

Every Manor terminal has the `manor` command on `PATH`, generated from the same tool definitions that power the MCP server. Agents running inside Manor should prefer the CLI to avoid loading the tool roster into context.

```bash
manor --help
manor list-projects
manor create-folder --name Backlog
manor set-workspace-folder --workspace-path <path> --folder-id <id>
manor git-diff
```


<br />

## Distribution

`pnpm package` produces a signed, notarized `.dmg`/`.zip` for release. It requires Apple Developer credentials — **most contributors only need `pnpm dev`.**

On Linux, `pnpm --filter manor package` produces the AppImage and `.deb` in `apps/desktop/dist/`. It needs `rustup` and no credentials.

Create a `.env` file from the provided example and fill in your Apple Developer credentials:

```bash
cp .env.example .env
# edit .env with your APPLE_ID, APPLE_ID_PASSWORD, APPLE_TEAM_ID, and certificate details
```

Then run:

```bash
pnpm package
```

The output will be in the `apps/desktop/dist/` directory.

<br />

## Testing

### End-to-end tests

The E2E suite covers pane lifecycle smoke tests using Playwright:

```bash
pnpm test:e2e
```

Runs a full `vite build` first; expect 30–60s per run. See `apps/desktop/tests/e2e/README.md` for details on adding new tests.

The remote-host suite runs against a real sshd and is skipped by default; see [Remote hosts → Testing](docs/remote-hosts.md#testing).

<br />

## Keyboard Shortcuts

All shortcuts are customizable via **Settings > Keybindings**. Every shortcut also appears next to its item in the menu bar, and Help › Search finds any menu item by name.

### Tabs

| Shortcut          | Action                  |
| ----------------- | ----------------------- |
| `Cmd+T`           | New tab                 |
| `Cmd+Shift+W`     | Close tab               |
| `Cmd+Shift+]`     | Next tab                |
| `Cmd+Shift+[`     | Previous tab            |
| `Cmd+1` – `Cmd+9` | Switch to tab by number |
| `Cmd+Shift+T`     | Reopen closed pane      |

### Panes

| Shortcut      | Action             |
| ------------- | ------------------ |
| `Cmd+D`       | Split horizontally |
| `Cmd+Shift+D` | Split vertically   |
| `Cmd+W`       | Close pane         |
| `Cmd+]`       | Next pane          |
| `Cmd+[`       | Previous pane      |

### Panels

| Shortcut          | Action               |
| ----------------- | -------------------- |
| `Cmd+\`           | Toggle sidebar       |
| `Alt+Cmd+\`       | Split panel right    |
| `Shift+Alt+Cmd+\` | Split panel down     |
| `Alt+Cmd+]`       | Focus next panel     |
| `Alt+Cmd+[`       | Focus previous panel |

### App

| Shortcut      | Action             |
| ------------- | ------------------ |
| `Cmd+K`       | Command palette    |
| `Cmd+,`       | Settings           |
| `Cmd+N`       | New agent          |
| `Cmd+Shift+N` | New workspace      |
| `Cmd+Shift+B` | New browser window |
| `Shift+Cmd+.` | Copy branch name   |
| `Ctrl+Cmd+↓`  | Next workspace     |
| `Ctrl+Cmd+↑`  | Previous workspace |

### Keyboard Focus

| Shortcut      | Action                                                          |
| ------------- | --------------------------------------------------------------- |
| `F6`          | Move focus to the next region (sidebar, tabs, pane, status bar) |
| `Shift+F6`    | Move focus to the previous region                               |
| `Cmd+Shift+E` | Focus the sidebar (shows it if hidden)                          |
| `Cmd+Shift+Y` | Focus the tab bar                                               |

Once focus is in the sidebar or the tab bar:

| Key                                   | Action                                                                     |
| ------------------------------------- | -------------------------------------------------------------------------- |
| `↑` / `↓` (sidebar), `←` / `→` (tabs) | Move between rows or tabs                                                  |
| `Home` / `End`                        | First or last row or tab                                                   |
| `Enter` / `Space`                     | Open the workspace, select the tab, or collapse/expand a project or folder |
| `←` / `→` (sidebar)                   | Collapse or expand a project or folder                                     |
| `F2`                                  | Rename the workspace or folder                                             |
| `Shift+F10` or `Cmd+.`                | Open the context menu for the focused row, tab or port                     |
| `Escape` (sidebar)                    | Return focus to the pane                                                   |

### Zoom

| Shortcut | Action     |
| -------- | ---------- |
| `Cmd+0`  | Reset zoom |
| `Cmd+=`  | Zoom in    |
| `Cmd+-`  | Zoom out   |

### Browser Pane

| Shortcut              | Action              |
| --------------------- | ------------------- |
| `Cmd+R`               | Reload page         |
| `Cmd+L`               | Focus URL bar       |
| `Escape` (double-tap) | Return focus to app |

### Source Control (file pane)

| Shortcut      | Action                          |
| ------------- | ------------------------------- |
| `Cmd+Shift+G` | Open Source Control             |
| `Cmd+Enter`   | Commit what's staged            |

## Inspirations

- [superset](https://github.com/superset-sh/superset)
- [supacode](https://github.com/supabitapp/supacode)
- [react-grab](https://github.com/aidenybai/react-grab)
- [libghostty](https://github.com/ghostty-org/ghostty)
- [xterm](https://github.com/xtermjs/xterm.js)
- [t3code](https://github.com/pingdotgg/t3code)
- [agent-deck](https://github.com/asheshgoplani/agent-deck)
