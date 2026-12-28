# Changelog

## [0.30.3] - 2026-12-27

### Features

- Source Control: Stage, unstage or discard a whole folder from its row.
- **Files tree**
  - Create, rename and delete folders. Files you have open follow a folder rename in every file pane, and unsaved edits under the folder hold the rename.
  - Empty folders are now shown. If a new folder isn't listed because git ignores it, Manor tells you.

### Fixes

- The phone drawer now lists only agents whose host is connected.
- The installed web app now opens the version you last used, or the latest release, instead of always the version it was installed from. Tapping a notification while the app is closed does the same.

### Improvements

- **Files tree**
  - New files are now named directly in the tree, and creating one from the header puts it at the top level.
  - Renaming a file now also updates any other panes that have it open.

## [0.30.2] - 2026-12-24

### Fixes

- **Phone app**
  - Tapping a "Jump back in" card now opens its agent, including when your desktop is away. The card shows "Opening…" while it loads, and any failure appears above the message box.
  - "Jump back in" now shows only cards that can open something, and is hidden when there are none. Cards on a sleeping host stay visible.
  - Resuming a finished agent on a remote host, from the phone or the desktop, needs that host's server updated to this version.
  - Starting an agent in a new workspace now shows the agent's tab instead of staying on the setup script's.
  - The message composer now starts on an available host when a paired host is offline, both in an empty workspace and in "New agent". Once you start a message or pick an agent, it stays on that host and warns you if the host drops.
  - Refreshing no longer spins endlessly when a paired host is offline.

## [0.30.1] - 2026-12-24

### Features

- **Phone app**
  - Hold an agent in the drawer to open a sheet of actions for it and its workspace.
  - The new-agent composer now offers only hosts that are up.

### Fixes

- The phone's "New agent" screen now starts on the active project's main checkout instead of the workspace you were last in, and ticking "worktree" there branches from main. A workspace you pick yourself is still kept when you close and reopen the screen.
- Manor can now remove a worktree that a finished Claude Code session left locked, on local and remote projects.

## [0.30.0] - 2026-12-24

### Features

- **New agents on the phone**
  - Pick a different agent and AI model before sending when you start a new agent from the phone.
  - The new-agent composer now names your project's configured agent instead of always saying "Claude".

### Fixes

- The phone app now loads and controls a connected host directly while your desktop is away.

## [0.29.0] - 2026-12-23

### Features

- **Linux desktop app**
  - Manor is now available for Linux as an AppImage and a .deb, for x64 and arm64.
  - A .deb update installs only when you ask for it, and Manor reopens if the install fails.
  - Without a system keyring, Manor refuses to store secrets and tells you how to fix it, rather than saving them weakly encrypted.
- **Remote servers**
  - Open a localhost link from a remote terminal and the server on that host opens as if it ran on this machine. Manor forwards the port for you.
  - Opening a server forwards the ports of its whole workspace.
  - The Ports list marks forwarded ports, and you can stop one or a whole workspace's.
- **Remote browser access**
  - Programs on a remote host can open a page in this machine's browser once you allow it.
  - Browser logins started on a remote host can now be completed from this machine.
- **Terminal file links**
  - Gitignored files, dotfiles and paths outside the workspace now open as links in the terminal, on local and remote hosts. Paths that wrap across lines work too.
  - Cmd/Ctrl+Click follows your Default Editor for local files, and always opens remote files in Manor.
  - Right-click a file link for Open in File Pane, Open in New File Tab and Copy Path. Local files also offer Open in Default App/Editor.
  - Opening a file from a terminal link expands the Files tree drawer to it, without taking focus from the editor.

### Fixes

- Expanding a folder near the bottom of the sidebar scrolls its workspaces into view again.
- An agent killed right after it starts now goes idle instead of staying on "needs input".

## [0.28.6] - 2026-12-16

### Features

- **Antigravity CLI**
  - Antigravity CLI (`agy`) is now a supported agent. Manor recognizes it when it runs in a terminal, and it appears in the Welcome checklist.
  - Pick Antigravity in New Workspace, and the Model picker lists the models `agy` offers on the workspace's host.
  - Antigravity sessions can be resumed, and they keep the session flags you started them with.
  - Automations can run Antigravity and reuse its pane between runs.
  - Manor connects to Antigravity by adding its own entry to `~/.gemini/config/hooks.json`. Your existing hooks stay as they are.

## [0.28.5] - 2026-12-16

### Features

- **New Workspace**
  - Pick the agent and model for a workspace from the new Agent and Model pickers in the dialog's footer.
  - The Model picker lists the models available on the workspace's host for Claude Code, Codex, Pi, OpenCode and Gemini CLI. It is hidden when no models can be found, and for Copilot CLI and Crush.
  - Creating a workspace saves its agent and model as the project's default on that host, and Cmd+N launches them. Each host a project is linked to keeps its own default.
- **Needs you**
  - A Filter button lets you choose which kinds of item show in Needs you. Nothing is hidden by default.
  - The sidebar number counts only what the list shows. A PR with several problems still shows if you hide only one of those kinds.
- File panes can now wrap long lines.

### Fixes

- New Workspace: Pressing Cmd+Shift+N after creating a workspace focuses the name field, so your typing no longer goes to the terminal.
- File panes: A review comment beside a long line fits the code in view instead of running off the pane.

## [0.28.4] - 2026-12-03

### Features

- **Dashboard**
  - The dashboard lists every open PR you opened in a Manor project, even when its branch isn't in a workspace.
  - You can open, fix and merge your PRs that have no workspace. They also show in Needs you, but send no desktop notifications.

### Fixes

- Terminal: Closing a browser pane no longer turns the text in the Claude terminal beside it into staircases.
- Workspaces: Checking out an existing branch keeps its exact name, so `fix--login` no longer becomes `fix-login`.

### Improvements

- **Needs you**
  - Needs you shows every row.
  - A PR is left out of Needs you while an agent Manor asked is fixing it.

## [0.28.3] - 2026-12-01

### Fixes

- New Workspace: When you give a prompt, the name field keeps showing the generated name as its placeholder. The agent still renames the workspace in the background.

## [0.28.2] - 2026-11-30

### Features

- **New Workspace**
  - Every field in the New Workspace dialog is now optional. If you leave the name blank, the workspace gets a house-themed adjective-noun name that isn't already taken by a workspace, directory or local branch.
  - If you give a workspace only a prompt, its agent names it. You can edit this brief in Settings › Prompts, under "Let the agent name a workspace".

### Fixes

- New Workspace: The project chip shows again when you open the dialog from a project's or folder's right-click menu.

## [0.28.1] - 2026-11-30

### Fixes

- Needs you: dismissing an agent's row now hides it only while the agent stays in the same status. If the agent later asks a question, it shows up again in Needs you and the Dashboard count. Renaming the agent doesn't bring it back.

### Improvements

- **Needs you**
  - When a PR is blocked for more than one reason, Needs you, the PR table and the badge now show requested changes first, then review threads, then conflicts, then failing checks. A PR queued to merge still shows as queued unless it has conflicts.
  - The Merge button still shows conflicts and failing checks when the PR also has review threads.
  - Dismiss a row with the × button ("Dismiss for 1 hour"), which replaces the snooze clock. It still hides the row for an hour.

## [0.28.0] - 2026-11-30

### Features

- **Program resume**
  - Programs can register how to restart themselves with OSC 7577. After a cold restore, such as a daemon restart or a reboot, the pane shows that command on a strip so you can run it.
  - If you trust a program, its resume command runs right away. Manage the list in Settings › Terminal. Agents can't add programs to it.
  - The strip only types the command at the shell's own prompt and tells you when the shell is busy.
  - Agent panes don't use this. Agents still resume the way Manor already handles them.
- Any program in a pane can report its status with OSC 7501: working, blocked, done or error, with a message and progress. Manor shows the status on the pane's tab. Panes that are blocked, failed or finished show up in Needs you.
- **Agents**
  - Manor now supports Gemini CLI, Copilot CLI and Crush. It can launch them, recognise them running in a pane and resume their sessions.
  - Gemini CLI and Copilot CLI report their status through hooks. Manor installs these hooks only where you use those CLIs.
  - Crush can't start with a prompt. If you launch it with one, it opens without the prompt and Manor tells you.
- **Welcome**
  - With no projects yet, the desktop now shows Welcome, a set of five setup steps. Skip skips only the current step, and Finish lists what you skipped.
  - Finish hands the new project to a Setup agent. The agent tests its setup script in a scratch workspace and reports what it did in four lists: Applied, Already set, Couldn't do and Pending.
  - You can edit the Setup agent's brief in Settings › Prompts, under "Set up a new project".
  - A project added from Welcome skips the five-step wizard. Projects you add later still get the wizard.
- **Dashboard**
  - Home now opens on Needs you and a table of every open PR. Each PR row shows its CI, review, thread and merge status. On a wide pane, stats sit in a side rail.
  - Each Needs you row says why the item needs you.
  - Merge opens the same PR card as the sidebar, so you can pick a merge method and clean up the workspace there.
  - The Needs you count now shows on the sidebar's Dashboard row and on the rail icon.
- Phone: When a terminal has the keyboard, a bar with Esc, Tab, Ctrl and arrow keys floats above the soft keyboard. Ctrl applies to the next key only. Swiping right on the bar no longer opens the drawer.
- Right-click a project header and choose **Open on GitHub** to open its `origin`. For other git hosts the item is called **Open Repository**.
- CLI: `update-project --commands` replaces a project's commands.

### Fixes

- Claude now launches as plain `claude`, so your own permission mode applies. Before, Manor added a flag that turned all permission checks off.

### Improvements

- Each Trophy Room track now gives a title at its first badge and at halfway, not only when you finish the track. Lord of the Manor still has a single title.
- When you resume, fork or freshly launch an agent, Manor now keeps only the launch flags listed for that kind of agent. Before, it removed a few session flags and kept all the others.

## [Unreleased]

### Features

- Manor now knows Gemini CLI, Copilot CLI and Crush as agents. It launches them, recognises them running in a pane and resumes their sessions (`gemini --resume`, `copilot --resume`, `crush --session`). Gemini CLI and Copilot CLI report their status through hooks Manor installs, so they show in Agents. Crush has no hooks, so its status comes from its process and output alone. Crush can't start with a prompt, so a launch with one opens it without the prompt and says so.
- A terminal daemon that was already running recognises the new agents only after it next restarts.

## [0.27.5] - 2026-11-21

### Features

- Source Control now supports multi-select. Shift-click selects a range of files and ⌘/Ctrl-click adds or removes one file. On a selected row, the Stage, Unstage and Discard buttons act on every selected file.

### Fixes

- Claude's transcript no longer turns into staircases when a terminal is resized while it's busy. After a resize that may not have gone through cleanly, Manor repaints the agent once.
- The chat view now shows Claude's recap.
- Project Setup's agent list now checks the project's host, so it finds agents installed in per-user folders. Pi is now in the list too.
- **CLI**
  - `send-to-session` now submits prompts the same way the chat view does. It only stops an agent that's in the middle of a turn.
  - `read-session` keeps the spaces between words.

### Improvements

- **CLI**
  - `create-workspace` now prints the path, branch and folder of the new workspace instead of listing every workspace. If the match is ambiguous, it shows the full list instead of guessing.
  - `list-agents` hides agents that have no pane unless you pass `--all`. It also has new `--workspace` and `--pane` filters and shows each agent's workspace branch.
  - `start-agent` waits up to 20 seconds for the agent to register and then names it. If the agent doesn't register in time, it tells you how to check on it instead of relaunching it.
  - `send-to-session` takes the prompt as a plain argument, and the new `--queue` option lets a busy turn finish first. `--interrupt` is now called `--interrupt-keys`.
  - The CLI and MCP client keep retrying for up to 10 seconds while Manor isn't listening, but only for requests that were never sent.

## [0.27.4] - 2026-11-18

### Fixes

- New tabs made in a popped-out window now stay in that window. Before, they showed up in the main window. A popped-out window can now hold several tabs, including duplicated tabs and panes moved out to their own tab.

### Improvements

- Source Control's views are now called Uncommitted and vs main, replacing Local and Branch. vs main includes uncommitted edits, and a workspace with no uncommitted changes opens on vs main.

## [0.27.3] - 2026-11-17

### Fixes

- Switching workspaces or tabs no longer stalls for a second when many terminals are open.

## [0.27.2] - 2026-11-17

### Features

- **File pane navigation**
  - Clicking a breadcrumb segment opens a folder picker. You can filter it, drill into folders, or use Reveal in Files.
  - A new Search view in the Files drawer searches the workspace, with case, word and regex options, globs, and results grouped by file. ⌘⇧F opens it. It runs on the workspace's host.
  - Go to Definition (F12 or ⌘-click) and Find Usages (⇧F12) search the workspace for the word under the cursor. Go to Definition lists ranked hits under the word.
- **Fresh tokens in Stats**
  - Stats has a new Tokens row with each day's fresh tokens: what a model newly read or wrote, not the cached context it re-reads every turn. Hover a short count like 22.7M to see the exact number.
  - Claude (including subagents), Codex, pi and opencode agents all count. Each host counts its own agents, and the desktop adds them up.
  - Counting starts from now: earlier usage isn't backfilled, and a forked or re-created transcript isn't counted twice.

### Fixes

- **Pull requests**
  - A PR that's queued to merge now shows as queued instead of failing checks, in the sidebar badge, the PR popover and the dashboard. Conflicts still take priority. The popover still lists failing checks below "Queued to merge".
  - The PR card's merge button now uses the same merge icon as the card header. Before, the icon broke apart and spilled out of its box when a merge landed.
- ⌘⇧N after creating a task's workspace now opens a blank New Workspace dialog instead of the last task's name, branch and prompt.
- **Chat**
  - Links in a question card open.
  - An image pasted into a prompt now shows as an image in your message, not as its file path.

## [0.27.1] - 2026-11-09

### Features

- **Rendered Markdown in the file pane**
  - Markdown files can now show rendered. It's off by default, and your choice is remembered across files and relaunches.
  - The rendered view follows the file. When an agent writes to it, it re-renders in place and keeps your scroll position and focus. Unsaved edits show in the rendered view, and ⌘S still saves.
  - Opening a diff, a line from a terminal link, ⌘F or a change jump shows the source. Your remembered choice stays the same.
  - Relative links open in the pane, `#heading` links scroll to the heading, and frontmatter shows as a code block.
- **Images and PDFs in the file pane**
  - Images and PDFs now open in the file pane instead of being refused as binary files. The pane updates when they change on disk.
  - They also open on remote hosts and on a paired phone. Large files are sent in pieces, so opening one doesn't drop the connection.
  - Scanned PDF pages display instead of showing up blank.

### Fixes

- Resuming an agent session whose worktree folder has been removed now runs in the tab's workspace. Before, the resume failed at `cd` and never ran.

### Improvements

- `#heading` links now also work in task bodies and PR comments.

## [0.27.0] - 2026-11-06

### Fixes

- **Chat status line**
  - On a narrow desk pane, the chips now sit on one line that scrolls sideways under a faded right edge, so items like "1 running" are no longer cut off. The chips are also shorter.
  - The desk no longer shows the PR, CI and diff chips, since the sidebar and the PR card already show them. The phone keeps them.
- Prompts sent to Claude now arrive as one bracketed paste, as they already did for Codex, pi and opencode. Before this, a same-pane automation run with `fresh` showed `/clear` and then only the end of its prompt.

### Improvements

- **Terminal panes**
  - A terminal pane that's off screen holds its output instead of drawing it. It catches up when you show it, focus it or type into it.
  - The daemon now runs each pane through manor-pty, a native PTY helper, where one ships for your platform. Otherwise it falls back to the previous helper.

## [0.26.4] - 2026-11-04

### Features

- **Inline git blame in the file pane**
  - A column to the right of the code shows which commit each run of lines came from, with a bracket in each author's colour. Hovering shows the full message, short SHA and date.
  - It works in the plain editor and the diff view, and on a remote workspace blame runs on its host. Lines keep their commits through unsaved edits.
  - The toggle is remembered, applies to every window, and can be bound to a key. The code doesn't move when you toggle it.
- **Open any file in the file viewer**
  - Run `manor <path>` from the CLI. An argument counts as a file only if it isn't a command and either contains a `/` or exists in the current directory, so a mistyped command is still reported as unknown. Use `./api` to reach a file named `api`.
  - Go to File (⌘P) also accepts a full path, and agents can do the same with the `open_file` tool.

### Fixes

- Replies that Claude Code saves as an "updates" thinking block now show in desktop and phone chats, as they already did in the terminal.

## [0.26.3] - 2026-11-04

### Features

- **GitHub and Linear in the bell**
  - Review requests, mentions and assignments now reach the bell for repos and teams linked to a project. This runs on the desktop only.
  - Settings › Notifications has a switch for each type. Review requested, Mentioned and Assigned are on by default for GitHub, and Assigned and Mentioned for Linear.
  - GitHub's Team mentioned and Security alert start off. So do Linear's Comments and replies, Status changes, Triage, Reviews and Reactions.
- Right-clicking in a desktop chat now offers what the pane's terminal does, including on links. Copy and Paste work on the chat's text and composer, and Show Terminal replaces Reset Terminal.

### Fixes

- Clicking around a page while picking no longer runs up the notes count on the pill. A pick now only opens a new note, which joins the queue once you type in it or save it.

## [0.26.2] - 2026-11-03

### Improvements

- A folder's workspace count in the sidebar now sits right after its name and hides when the folder is empty. A long name truncates before the count does, and a folder holding only subfolders still shows its subtree's total.

## [0.26.1] - 2026-11-03

### Features

- **Settings › Prompts**
  - The 11 messages Manor writes for agents are now editable, app-wide. Each opens in an editor with placeholders for live data, warnings and Reset to default.
  - Edits reach each connected host. An edit that renders to nothing still sends the default, except for the session start hint, where blank means no hint.
  - `--prompt-template` keeps its `{number}` syntax and still wins for that call.
- **Agent chat**
  - The "N agents" chip and a task's card now open one task view, and the chat stays put. It's a panel inside the pane on the desktop and one sheet on the phone.
  - The agents chip stays as, for example, "3 agents done" until your next message.
  - With the task panel open, Escape closes it. The next Escape stops the agent as before.
  - Right-clicking a link in a desktop chat now offers what a terminal's link does: a browser tab or split, the default browser, or the clipboard.
  - Settings › Font has a new Chat row with five bundled faces or any installed font. Messages and the composer follow it, while code, tool cards and status lines don't.
- **Automations**
  - A reused workspace can now send each run to the automation's agent pane, either fresh or keeping its context. New tab stays the default, and this applies to scheduled runs and Run now.
  - Choose it with the new chip in the editor, or with `--pane` on `create-automation` and `update-automation`.
  - A same-pane run skips while the agent is busy. Run history says when a run was sent to the agent or why it skipped.
- The PR card now offers **Fix conflicts**, which hands a conflicted PR to the workspace's agent. It also appears on the phone's PR sheet.
- A folder header in the sidebar now shows how many workspaces are in its subtree, whether it's open or collapsed.
- `manor create-workspace --folder` files the new workspace in a named folder as it's created.

### Fixes

- **Agent chat**
  - A new chat's first message shows as it's sent and stays on screen, instead of appearing, vanishing and appearing again.
  - ⌘N into a new desktop chat, or switching back to a chat tab, focuses the composer so you can start typing.
- Changing a preference now reaches open windows and the phone. A font picked on the desktop redraws an open phone without a reload.

### Improvements

- The chat's live line now shows dust rising beside a verb that a light passes over, with a timer that holds still. A finished turn settles into a still, left-aligned line in place of the house mark and its rule.
- Queuing a merge, or a "Merges when ready" merge, lights a fuse around the button. The merge fill keeps creeping until the merge answers, a reopened queued card says Queued to merge, and reduced motion turns these effects off.
- Terminal, Editor and Chat font rows now share one list, with each font shown in its own face. The list opens on your current choice.
- "Fix with agent" on the Home dashboard now sends the same checks and threads briefs as the PR card, and starts nothing if it can't fetch one.
- Settings › Appearance no longer has a Seasonal section. Halloween dust and cobwebs still appear Oct 25–Nov 1, and anyone who already turned them off stays off.

## [0.26.0] - 2026-10-31

### Features

- **Agent chat on the desktop**
  - Agent panes on the desktop can now show the same chat as the phone app. Switch to it from the pane's header, its menu, ⌘⇧M, or Toggle Chat View in the ⌘K palette.
  - Codex, pi and opencode agents now get a chat as well as Claude. Their composers have no `/` menu, and you can't answer their question cards from the chat.
  - opencode panes now get an agent status, through a plugin Manor installs in opencode's plugins directory.
  - Settings › General › Agent Chat has a new **Show agent panes as chat** option, off by default. It opens desktop agent panes on their chat.
  - Each pane remembers Chat or Terminal separately on the phone and the desktop, so one doesn't overwrite the other.
  - ⌘N from a pane showing its chat opens the new agent on a chat too. From a terminal, the new agent opens as a terminal.
- **Chat composer**
  - Enter sends and Shift+Enter adds a new line. On touch screens, Enter adds a new line and ⌘/Ctrl+Enter sends.
  - Pasted content folds into a "Pasted N lines" row that you can expand to see the paste.
  - Images you paste, attach or drop show as thumbnails with a remove button. They upload to the agent's host and are sent as paths after your text. A message can contain only images.
  - Send waits while an image is still uploading, and removing an image stops its upload.
  - A prompt sent while the agent is working shows as **Queued** until it appears in the conversation or the turn ends.
  - Stop and Send are now one button: Stop while the box is empty, Send otherwise. Esc stops a turn.
  - An edit card's "Open in …" opens the file at its first changed line. When Manor is your editor, the file opens beside the chat.
- **Chat status and turns**
  - The chat's status line shows the branch, model and effort. It flags the branch if the agent's transcript says the agent isn't on it.
  - While background agents run, the status line shows how many, for example "2 agents". Click it to list them, and click a row to jump to that agent's task card.
  - While the agent works, the chat shows a changing verb and a timer, such as "Tending… 12s", instead of "Thinking".
  - A reply the model thought about first shows "Thought for Ns" above it. Each finished turn ends with a divider showing how long it took and how many background agents are still running.
- **Pull requests**
  - The PR card's footer, on the desktop's hover card and the phone's PR sheet, can now merge the PR. The menu lists only the merge methods the repo allows.
  - When checks or review are still pending, the button reads "Merge when ready". On a base branch with a merge queue, it reads "Add to merge queue". If the PR can't be merged, the button says why beneath it.
  - The footer can also send the PR's failing checks or review comments to the workspace's agent. An agent that's busy is never interrupted: a new agent starts instead.
  - New CLI commands do the same from the shell: `manor merge-pr`, `manor fix-pr-checks` and `manor address-pr-comments`.
- **Themes**
  - Settings › Theme is now a wall of tiles, each painted in its theme, with a filter rail beside it. You can make, edit, rename and delete your own themes. The editor recolours the app as you change colours.
  - Themes can set their own accent colour. Custom themes are stored in `~/.manor/themes`, and the project theme picker lists Manor and your own themes.
  - Manor now ships with its own built-in theme: warm soot and bone, with a cyan accent and cursor and yellow selection.
  - Your last five themes are remembered. A theme only counts as recent once you close Settings on it, not when you click its tile while browsing.
  - Arrow keys select the theme they land on. The wall sorts by name or by background colour from the same sliders menu as Tasks.
  - The Settings window is larger.
  - While a project's Settings page is open, it shows that project's theme.
- The new-workspace dialog's prompt accepts pasted, attached or dropped images. They show as thumbnails, and the agent starts with their paths after your text.
- Settings → App → Font lets you choose a font family and size for terminals, and separately for the file and diff editor, with a live sample. This is desktop only.
- Pressing ⌘F in the file pane now opens a floating find widget that matches the terminal's search bar. It has Match Case, Whole Word and Regex toggles, a match count, and a replace row.

### Fixes

- **Agent chat**
  - Resuming an agent in a new pane gives that pane its chat, before you send the first prompt.
  - If you ran `/clear` or resumed a session while Manor wasn't running, the chat no longer stays on the old conversation after a restart.
  - Right-click menus in the sidebar now appear on top of an open chat instead of behind it.
- **Themes**
  - Settings › Theme no longer squashes hundreds of themes into thin lines. Tiles keep their full height and the wall scrolls.
  - A new theme is now named after the theme you picked, not the project's theme underneath it.
- An agent's launch command now waits for the shell's first prompt, so an oh-my-zsh update question in `.zshrc` no longer swallows its first letter.
- An agent that has gone idle keeps its icon in the sidebar instead of leaving a blank space where it was.
- Lists, drawers and sheets that use arrow keys no longer draw a keyboard focus box around themselves.

## [0.25.0] - 2026-10-30

### Features

- **Browser pane**
  - Pick elements on a page to pin them there, each with its own note. **Send to…** hands all the pins to an agent in one prompt, with screenshots.
  - DevTools open docked in the pane instead of in a window of their own. When the pane moves, they stay open on the same side and at the same size.
  - A pane pointed at a dev server that isn't up yet waits for it and loads the page once the server is listening. This also works for a dev server on a remote host.
  - A blank pane lists the dev servers running in its workspace. Click one to open it.
  - A page that fails to load shows an error page with **Retry**, and a page that crashes shows **Reload**.
  - Hovering over a link shows its URL in the pane's bottom-left corner.
  - A page's right-click menu now has Back, Forward, Reload, link and editing items.
- `manor create-workspace --wait` waits for the project's setup script to finish. It reports the script's exit code and gives an error if the script fails, times out or can't start. `get-project` now shows the project's start script.

### Fixes

- **Browser pane**
  - Moving between pages inside a single-page app, such as Next.js routes, no longer reloads the page.
  - A page's alert, confirm and prompt dialogs open over its own pane instead of freezing Manor.
- A project's setup script now gets the main checkout's path in `ROOT_WORKTREE_PATH`. Scripts that copy files like `.env` from the main checkout now work.

### Improvements

- The Files drawer lists folders first, then files, with each group in alphabetical order.
- Badges: Red Ink and Works on My Machine are now optional. They're still secret badges you can earn, but you no longer need them to complete the Grounds track or to earn Lord of the Manor, whose target drops from 39 to 37.

## [0.24.3] - 2026-10-30

### Fixes

- Shells in Manor terminals keep finding the running Manor after a relaunch. Before, `manor` and the MCP tools could say "Cannot connect to Manor — is it running?" when another Manor sharing `~/.manor`, such as a dev build, quit.
- Agents modal: In the session preview, a tool call with no command or path shows its name once instead of twice.

### Improvements

- Agents modal: The session preview folds each run of back-to-back tool calls into one summary line. Click the line to list the calls.

## [0.24.2] - 2026-10-30

### Features

- **Move to Host**
  - Move a workspace to another host from its menu (**Move to Host**) or the command palette. Manor rebuilds the workspace on the other host with its tabs and splits, then removes the old copy. Code travels through `origin`.
  - Each agent restarts on the new host and picks up from a handoff of its conversation. A workspace moved onto a fresh host runs the project's start script there.
  - A confirm dialog opens before the move starts, and a lane steps through the move as it runs. If a step fails, you can **Retry**.
  - `manor move-workspace-to-host` moves a workspace to another host from the CLI.
- **Stats**
  - The Stats page and badges now count every adopted host's history together with the desktop's own. Badges are awarded once on the total, and only the desktop announces them.
  - Reset clears stats on every machine. A host that was away is cleared when it next connects.
- Settings → General → Code Editor has a **Manor / Other app** choice, and Manor is the default. Cmd-clicking a workspace file in a terminal opens it in the editor you chose.

### Fixes

- A file you open from Go to File or a terminal link now gets keyboard focus, so the file pane's shortcuts work right away. Before, your keys kept going to the terminal.

### Improvements

- File pane: The diff highlights behind changed lines and words are fainter, which makes the code easier to read. The gutter bars stay full colour.
- New Workspace: Long folder and branch names stay on one row of smaller chips. The folder list caps its width and shows names up to 60 characters.

## [0.24.1] - 2026-10-29

### Features

- **Automations**
  - The command palette has an **Automations** group. **New Automation** opens Settings → Automations on an empty automation, each automation opens its page in Settings, and **Run Now: <name>** starts a run and shows a toast saying it started or why it was refused.
  - The palette lists automations from This Mac and connected hosts, without waking a sleeping host. Remote automations show their host's name, and a project scope narrows the list. The palette also gains a **Settings: Automations** row.
- **New Workspace**
  - The New Workspace dialog is now a composer card. The workspace name is its title, above the branch it makes. The agent prompt box is always visible, with host, project, folder and branch chips along its foot.
  - The branch chip picks a base to branch off or an existing branch to check out. The host chip's list ends with the set-up rows, such as **Set up on another host…**, and it names hosts as soon as they pair.

### Fixes

- When Manor is opened from the Dock or Finder, the shell now gets a UTF-8 character set. A prompt with multi-byte characters no longer leaves the first letter you type behind (`cclaude`). Only the character set changes, so message language and date formats stay the same, and a locale you set yourself always wins.

### Improvements

- Automations: Each automation in Settings → Automations is now a card that shows its full name over its schedule, project and agent. The next run shows as a pill, or Paused, above the last run's status.

### Security

- Fixes for several security issues found in an audit. Details follow in GitHub security advisories; update to this version.


## [0.24.0] - 2026-10-29

### Features

- Automations: Agents can now start themselves on a schedule. An automation pairs a cron schedule and time zone with a project on a host, a prompt, an agent kind, and a new or reused workspace. Automations on a remote host run even while the desktop app is quit. Local ones run while Manor is open.
- Automations: Settings → Automations lists each host's automations. Each automation's page lets you edit its schedule and target, edit its prompt and see its runs, and it has Run now, pause and delete. Missed times, overlapping runs and failures show in the run history with a reason.
- Automations: You can list, create, edit, pause, resume, run and delete automations with the `manor` CLI and MCP tools, on this machine or on an adopted host.
- Automations: A new-workspace run starts in the project's Automations folder and branches from origin's default branch, or from the local default branch if the repo has no origin. An automation can keep only its last N run workspaces (up to 20). It never removes one you renamed, moved, hid or opened a pane in, one whose agent is active or has an unread reply, or one with changes or unpushed commits that would be lost.
- Automations: Runs that start or fail show in the notifications bell, which now merges every host's notifications, newest first. A run that fails to start sends a push notification, and tapping it opens the automation.
- File pane: A new pane type for fixing what agents wrote, with a Files tree and an editor. Open a file with "Open File…" in the command palette, or right-click or Cmd/Ctrl-click a file path in terminal output. A path like `src/a.ts:12:3` jumps to that line.
- File pane: Edit a file, save it with ⌘S, or make a new file. A file with no unsaved edits reloads by itself when it changes on disk. If it changes while you have unsaved edits, Manor asks what to do. Manor also asks before unsaved edits could be lost by moving, converting or closing the pane, closing a window, quitting or installing an update.
- File pane: The Files tree, the gutter and the Changed by agents list mark what agents changed, and you can jump between edits. The file header names the agent that last wrote the open file.
- File pane: The Files drawer sits beside the editor. Drag its edge to resize it, or drag it narrow to fold it into the strip. While the pane has focus, ⌘B shows or hides the drawer, ⌘⇧E goes to Files and ⌘⇧G goes to Changed by agents. You can move through the Files tree with the arrow keys, Home/End and Enter/Space.
- File pane: Right-click a file in the Files tree to open it in your editor, reveal it, copy its path or relative path, rename it or delete it. Folders only have the open, reveal and copy items. Renaming the open file keeps it open in the pane under its new name.
- ⌘P (Ctrl+P on Linux) opens **Go to File**, a fuzzy search of the active workspace's files. Your pick opens in a file pane. The command is also in the command palette and the File menu, and you can rebind it in Settings → Keybindings.
- Source Control replaces the Diff pane. In the file pane it's the strip's second button, and it lists Staged changes and Changes as a folder tree, where you can stage, unstage or discard files. It can also show a branch's changes. Clicking a change opens that file's diff in the editor, where you can still edit and save, and Open file goes back to the plain file.
- Source Control: Commit what's staged from the commit box, or push from Commit's menu.
- Source Control: Select lines in a diff and click **+ Comment** to leave a review comment on them. Source Control lists the review's comments under the changes, with Send and Discard, and reviews go to agents on the workspace's host.
- Everything that used to open a Diff pane now opens Source Control in a file pane. Saved Diff panes come back as Source Control panes, and the CLI and MCP tools still accept `diff`.
- Phone: File panes open read-only and are sized for touch. In the Files tree, the phone offers only Copy Path and Copy Relative Path.

### Fixes

- You can split a panel into two again by dropping one of its tabs on the empty right half of its own tab bar. The drag tint and insertion line now end where the tabs do.
- Opening a terminal on the phone no longer shrinks the desktop's terminal to phone width. The phone now always follows the desktop's grid.
- Cmd+Shift+N (and Workspace → New Workspace…) opens the dialog on the host and folder you're in.
- Moving a browser pane keeps it a browser pane. Before, it could turn into a terminal.
- Diffs keep removed lines that start with `--`.
- Phone: Working agents in the Agents drawer keep their place instead of reshuffling on every update.
- Phone: When the desktop is quit, the phone still reloads projects from hosts it reaches directly. New workspaces on those hosts now show in the sidebar.

### Improvements

- The back and forward buttons now sit beside the notifications bell.
- Cobwebs: The dust brush is much bigger, so a few swipes clear the dust off a panel.
- The workspace context menu no longer has **Merge & Delete**. You can still open it from the command palette.

## [0.23.0] - 2026-10-28

### Features

- Agents: The Agents modal now lists every agent session on every host, including Claude Code, Codex, opencode and pi conversations, next to Manor's agents. It previews the highlighted conversation, and from there you can resume it, go to its pane or fork it. It also shows host notices and has a refresh button.
- Agents: The Agents modal opens with its search box focused, searches agents on every host, and moves the highlight with the arrow keys. F2 and ⌘⌫ act on the highlighted row, and each row shows its project's color.
- Agents: The Agents modal's project chips now show one chip per project name, covering every host, plus one chip for other folders. Clicking a row previews it instead of resuming it. The footer's key hints are now buttons you can click.
- Move a running pane or a whole tab to another workspace of the same project on the same host. Drag it onto a workspace in the sidebar, right-click and choose **Move to Workspace…**, or run `manor move-pane-to-workspace` or `manor move-tab-to-workspace`. Nothing restarts, and the window follows what moved.
- Right-click a link in a terminal to open it in Manor's browser, as a new tab or as a split beside the terminal. Cmd/Ctrl-click still opens your default browser.
- Remote control: A new "Turn on when Manor opens" setting sits under This Mac's remote-control switch. The command palette also has a "Turn On/Off Remote Control" command. A toast says whether it worked, and if not, why.
- Toasts now stack into a deck that fans out when you hover over it or focus it with the keyboard. A toast's countdown pauses while you hover over it and while Manor is unfocused. A toast about something already on screen doesn't appear, and it goes away once that thing comes on screen.
- "Agent needs input" now shows as an attention toast.
- During Halloween week (Oct 25 to Nov 1), tabs you leave alone gather dust. When you come back to a tab, its panel is covered in cobwebs that you sweep away with the mouse. Each visit grows its own webs. You can turn this off under Settings, Appearance, Seasonal.
- Phone: When Claude Code lands an edit, the chat shows it as a diff card.
- A remote host running a Node version older than 22 now warns you that it gets no security fixes.

### Fixes

- Flooding a terminal no longer closes every pane. Before, two panes running `yes` crashed the terminal host within seconds and closed every pane in every workspace.
- Reopening Manor while agents are running on an adopted remote host brings their tabs back. Before, those tabs stayed blank.
- In the diff pane, clicking a file in the list scrolls all the way to it, even on large diffs.
- Scrolling a big diff past the point where the back-to-top button appears no longer freezes it.
- Phone: The chat's "Thinking" status no longer gets stuck after a turn has ended.
- Phone: The chat shows queued prompts, interrupts and `!` commands the way Claude Code writes them. A queued prompt with a pasted image keeps its text.
- Phone: Confirm dialogs fit the screen, so their buttons (such as **Close** on "Close Pane") can be reached.
- Manor no longer shows a native agent banner while any of its windows is focused. Before, it only checked the main window.

### Improvements

- The diff pane now builds only the rows near the screen, so very large diffs no longer run the machine out of memory. Huge and generated files start collapsed and show a faded preview. A file keeps the expanded or collapsed state you chose while an agent keeps editing it.
- While a remote host is connecting or reconnecting, its panes show a small pill over their last screen instead of the full banner. The full banner still shows when the host needs you.
- Phone: Long chats stay fast. Only the newest 150 items load at first, and an update redraws only the entries that changed.
- Manor now runs on Electron 44 (Chromium 152).
- Pages in a browser pane now always run sandboxed, with no access to Node.

## [0.22.13] - 2026-10-25

### Features

- Tasks: You can resize the Tasks table's columns by dragging their header edges. You can hide columns from the Display menu (formerly Sort) or by right-clicking the header. Columns now start narrower, and the table next to the task drawer keeps its own set of hidden columns.
- Dropping a file on a terminal pane pastes its path at the prompt, so you can drag a screenshot in for Claude Code.

### Fixes

- Phone: When the phone follows the desktop, a restored full-screen terminal app now lines up with the desktop's grid. Before, it stayed shifted left until you used Fit to screen.

### Improvements

- Tasks: The Display button now shows only its icon, and its tooltip names the current sort. The Priority column header now shows no text because the column shows its icons.

## [0.22.12] - 2026-10-20

### Fixes

- Running a headless `claude --print` from inside an agent's pane no longer replaces that pane's session. Before, the agent got stuck on "Thinking", lost its pane, and the phone chat stopped following its transcript, even though the terminal still showed the full history.

## [0.22.11] - 2026-10-20

### Fixes

- Phone: If you open the app while your desktop is unreachable, it reopens the workspace you had open once it connects. Before, it stayed on the new-agent screen instead of showing the chat you had open.

## [0.22.10] - 2026-10-20

### Fixes

- Phone: The app shows a skeleton while it first connects, and only shows "Can't reach Manor" after 10 s without reaching the desktop. Before, a cold start often covered the app with that screen after 3 s while the desktop was still reconnecting to the relay.
- Phone: If the connection drops, a small "Reconnecting…" pill with Retry appears in the top bar. Before, a full-page screen covered the chat you were reading.
- Phone: Full-page screens such as "Can't reach Manor" now fill the whole width. Before, they stopped 24 px short and the app showed through on the right.

## [0.22.9] - 2026-10-20

### Features

- Phone: The new-agent composer now has an attach button and accepts pasted images, so you can include images when you start an agent. They upload to the host the agent will run on.

### Fixes

- Phone: The new-agent and New Workspace host pickers now offer a host the phone reaches directly. Before, it showed greyed out as "host key not trusted" whenever the desktop's own ssh to that host failed.
- Phone: A new agent's chat now shows its launch prompt, with the thinking timer, while the agent starts. Before, it said "New conversation" even when a prompt was on its way.
- Phone: New chat entries no longer pull you down while you've scrolled up to read. The chat follows new entries again once you scroll back to the bottom.
- Phone: A project linked across hosts now shows its agents once in the agents drawer, as it does in the sidebar. Before, they were grouped twice under the same name.

## [0.22.8] - 2026-10-18

### Features

- Phone: The chat composer has a new button that opens the image picker, since Android can't copy an image to paste. Picked images upload the same way pasted ones do, and their paths go in at the caret in the order you picked them.

### Fixes

- Phone: When Claude Code compacts a conversation, the chat shows a "Conversation compacted" notice. Before, the compact summary showed up as a huge message you never sent.

## [0.22.7] - 2026-10-17

### Features

- Pairing links now work only once and expire after 10 minutes. Before, a link carried the device's permanent token, so anyone who had the link could control the machine until you revoked the device. Devices you already paired, and links you already made, keep working.
- On the Devices page, a new pairing shows "Waiting for the device to open the link · expires in N min", then "Link expired". **New link** gives you a fresh one.
- The web app, in a browser or on a phone, can now paste clipboard images into terminals. It takes PNG, JPEG, GIF and WebP images up to 16 MiB. In the phone chat composer, a pasted image goes in as its path.

### Fixes

- In the web app, a relayed server's own host no longer shows its room id. The sidebar's main workspace row reads **local**, and the status chip and paste toasts show the pairing's name.
- Opening a pairing link a second time in the browser that used it no longer loses the pairing.
- The pairing dialog no longer flashes old text as it closes.

### Improvements

- Settings no longer shows a stray divider above "Open on a paired phone".

## [0.22.6] - 2026-10-17

### Fixes

- Phone: A phone that a host refuses now gets a new pairing by itself. Before, it stayed "Only through <desktop>" until you tapped **Connect directly**. The only phones kept out are those whose pairing was revoked on the host. On the phone's Hosts sheet, **Connect directly** now shows only for hosts you removed by hand.

### Improvements

- Settings → Hosts now lists blocked devices by name under the "Devices can reach" switch.

## [0.22.5] - 2026-10-16

### Fixes

- Phone: Hosts you could reach only through the desktop can now be reconnected. Before, a host that refused the phone once stayed declined for good, so closing the laptop left the phone with nothing. The Hosts sheet now lists these hosts with **Connect directly**, which asks each reachable desktop to link the host now.

### Improvements

- Phone: The not-reachable screen now follows your theme, fills the screen and lists the state of each pairing. It only appears after 3 seconds without a connection, so reconnects and slow loads no longer flash it.

## [0.22.4] - 2026-10-16

### Fixes

- Quitting with Cmd+Q now always ends the app, even when a shutdown step stalls. Before, the app could keep running after Cmd+Q, and a window reopened from the dock came up blank.
- An adopted host's projects show in the sidebar again at launch, even when its host cache is gone. Before, the host never connected and its projects disappeared.
- A remote host's tabs keep working after its server restarts, for example after an update. Before, the tabs froze: typing, closing tabs and opening new ones reached the host, but nothing came back, and this lasted across relaunches.

## [0.22.3] - 2026-10-16

### Features

- **Pairing keys row:** Settings → Hosts now shows pairing keys as a **Pairing keys** setting row. It shows each state, and when the keys aren't encrypted it has an **Encrypt** button that replaces the old warning box.
- **New SSH hosts are encrypted automatically:** when you add an SSH host whose pairing keys aren't encrypted, the **Device access** step of **Add a host** encrypts them for you. It shows Encrypting… and then Encrypted. If encryption fails, the step shows the error and the **Encrypt** button.
- **One settings page per project:** each project now has a single settings page, and the project list in Settings is flat. The page includes a Hosts section with a row for each host, and the project theme picker is now a select.

### Fixes

- After you remove a host and add the same machine back, its tabs work again. Before, typing in them or closing them failed because they still pointed at the removed host.

### Improvements

- Settings → Hosts: Profiles is now its own section, and hovering a row highlights it all the way to the card's edge. In the Remove host dialog, the buttons are now right-aligned and line up with Cancel.

## [0.22.2] - 2026-10-16

### Features

- **One-click key encryption:** if a host's pairing keys are stored unencrypted, Settings → Hosts now shows an **Encrypt them** button that encrypts them in one click. The page also tells you where the key is kept and what that protects against.
- **Keys kept away from terminals:** terminals, agents and busy hooks on a host can no longer see its secret key.
- **Unsupervised SSH hosts:** hosts reached over SSH without a supervisor now also get the key, so their encrypted pairing keys work too.
- **New `manor-host` commands:** `manor-host restart-server` restarts the host server, including under systemd. `manor-host secrets status --json` reports the state of the host's pairing keys.
- **Devices page:** the Remote control page is now called **Devices**. The command palette entry is "Settings: Devices" and the app menu item is "Devices…".
- **Hosts own their device access:** each remote host has a row you can expand to manage its device access and integrations. The remote-control switch and reset are in the This Mac row, and the REMOTE status chip opens that row.
- **One "Add a host…" wizard:** a single **Add a host…** wizard now adds both SSH hosts and hosts that Manor starts.
- **Slot-machine diff badge:** the +/- badge in the sidebar spins its digits like slot reels. Bigger changes get a bigger payout, up to a gold jackpot for gains of 400 or more lines. It doesn't play in hidden windows or when reduced motion is on.

### Fixes

- Linux: the light native menu bar no longer shows above the dark window, and keyboard shortcuts still work.
- Linux: scroll bars now match the app's theme instead of showing as gray bars with arrow buttons.
- Linux: the gap left for macOS window buttons is gone from the top-left corner.
- The template picker in the Add a host dialog is no longer cut off.
- When a recipe fails, its output now shows in the wizard and in the host's row.
- A host that isn't connected no longer shows "Updating…" forever under Device access.
- Turning off "Keep running" no longer leaves a host unable to read its encrypted keys.
- On a host whose keys aren't encrypted yet, an unreadable key file now logs a warning instead of stopping the server.

## [0.22.1] - 2026-10-15

### Fixes

- Pasting an image from the clipboard into a remote pane now uploads it to that pane's host
- Remote panes on hosts running an older daemon are no longer all treated as foreign, so they size correctly again
- `manor-host` now rejects an unknown mode with an error instead of starting a daemon

## [0.22.0] - 2026-10-15

### Features

- **Remote host servers:** each remote host now runs its own Manor server, which keeps projects, workspaces, layouts and agents going while your laptop is closed.
- **Desktop to host servers:** the desktop app talks to every host server directly, terminals included, and shows one merged sidebar labelled by host.
- **Phone with several hosts:** pair once from the desktop to reach every host. The phone connects to all of them at once and names your desktop instead of "This machine".
- **Phone actions on hosts:** create workspaces and launch agents on a remote host from your phone. A new "Started while away" tab shows agents that started while you were gone.
- **Self-started hosts:** Manor can start, stop, sleep and wake hosts itself using Docker or Kubernetes templates, custom recipes, or a supplied host image. Manage them from the new Hosts settings page.
- **Idle stop:** hosts stop automatically when they're idle, and they count phones and other viewers as active.
- **Host-side integrations:** GitHub runs directly on the remote host, and Linear can be turned on per host with "Use Linear on <host>".
- **CLI on remote hosts:** the `manor` CLI works on remote hosts and is answered by the host server.
- **Background tasks in chat:** the phone's chat mirror shows an agent's background and delegated tasks, with task cards, a detail sheet and a running-tasks chip.
- **Remote stats:** stats now include agents running on remote hosts.
- **Error surfacing:** silent failures, crashes and stuck states are now shown instead of failing quietly.
- **Animations:** token counts and diff stats animate when they change.

### Fixes

- Seeded project commands use bun when the project uses bun.
- Opening the app no longer wakes a sleeping host.
- A host that drops without disconnecting cleanly shows as unreachable after a short grace period, and the phone shows a silent server as away.
- Hosts started from a recipe start up again after a dropped connection or after the host moves.
- Pairing links keep working after a reset.
- Git commands run on the host of the right project.
- Branches, diffs and the selected project stay correct across several servers.
- Terminal size is settled properly when several clients view the same pane.
- Port forwarding closes correctly when one side closes its end.
- Panes start on hosts that don't have `/bin/bash`.
- Kubernetes hosts show as up, not sleeping, while a pod restarts.
- A shell running a script is no longer mistaken for the pane's own shell.
- Fixes to the Docker and Kubernetes templates.
- Clearer error when a key file is missing.

### Improvements

- Hidden terminals pause drawing, which cuts background CPU use.
- Terminals stay within a WebGL context limit and recover their WebGL rendering when shown again.

## [0.21.1] - 2026-10-11

### Features
- Phone: new-agent composer lets you choose the host, project and workspace before you send a prompt
- Phone: new worktrees are named after the prompt you type
- Phone: ⌘N opens the new-agent composer
- Phone: the chat status line has a PR drawer and a chip showing local changes
- Phone: a chip on the status line shows how many context tokens the chat has used
- Phone: the workspace's open PR appears under the chat input
- Phone: long-press a tab to rename it

### Fixes
- New worktrees created from main now start from the local default branch
- Phone chat now follows only a Claude session that is running in the pane
- Phone: you can open the drawer by swiping from anywhere in the left half of the screen
- Phone: the drawer swipe no longer fires while a dialog, sheet or menu is open
- Phone: Rename Workspace from the command palette now works

### Improvements
- Phone: removed the Projects view from the drawer
- Phone: removed Reload app from the overflow menu

## [0.21.0] - 2026-10-11

### Features
- Phone app now resyncs automatically when it returns to the foreground or reconnects, so terminals, chat panes, agent status and layout stay current
- Pull-to-refresh on the phone, plus **Refresh** and **Reload app** options in the overflow menu
- Phone drawer now shows agents first, with quick access to **New agent** and **Settings**
- Use TUI menus from phone chat: commands with fixed arguments open a choice sheet, and other menus switch to the terminal with a key bar and return to chat when done
- Empty phone workspace now shows a greeting and a list of recent agents
- Swipe in from the left edge of the phone screen to open the drawer

### Fixes
- Phone resync now removes workspaces that were deleted and refreshes pane sessions
- Terminal resync no longer brings back dead sessions or changes the terminal's window size
- Agent status and the slash-command list now refresh correctly after a resync
- Pull-to-refresh now waits for the data to finish reloading before it completes
- A busy agent's status update during a resync no longer discards the refreshed statuses of other panes
- Closing the choice sheet keeps the `/` menu closed, and any edit reopens it
- Phone drawer now closes after tapping an agent, Settings or Add project
- Phone chat now sends Enter separately, so messages always submit
- Task notifications on the phone now show as a dimmed notice instead of a user message bubble
- The changelog no longer reopens when the status bar reloads
- Task tracker tokens are now only sent to their own hosts when loading images through the proxy

### Improvements
- Chat input sent to the same pane now goes through in order, so separate inputs no longer get mixed together
- The Electron image proxy now checks more carefully which sources it trusts

## [0.20.1] - 2026-10-11

### Features

- Use slash commands in the phone chat: type `/` to open a command menu, and sent commands appear as chips in the chat history
- Phone chat lists your built-in commands and skills
- The phone chat composer's placeholder hints that slash commands are available
- Running `/clear` from the phone chat starts a fresh conversation
- Phone chat has smoother motion, follows new messages as they arrive, and types out replies
- Phone chat collapses runs of tool calls and shows "Thinking" while the agent is busy
- On the phone, an empty workspace opens as a composer, and your first message starts the agent
- On the phone, a new agent opens on its chat while Claude starts up
- The send/stop button is now a round button inside the phone chat composer
- Phone drawer navigation has larger, thumb-sized rows, and the ports list is gone
- The phone overflow menu now has diff and rename, and the + button starts an agent
- Toasts are hidden in the phone layout

### Fixes

- A new agent's starting chat now shows up on the phone and accepts a prompt
- The phone chat pane now fills the whole pane edge to edge
- Trailing whitespace is trimmed from messages sent in the phone chat
- The remote agent hook now refreshes after a host update

## [0.20.0] - 2026-10-10

### Features
- Phone chat view for Claude Code agents: read the conversation and answer pickers with tappable option cards from your phone
- Send multi-line chat messages from the phone as a single prompt
- Phone chat now works for agents running on remote hosts
- Phone sidebar adds an overflow menu, search, and notifications

### Fixes
- Option cards are easier to see, and the Chat/Terminal toggle shows clearly which one is selected
- Answered questions in the phone chat show only the answers you picked
- Search in the phone drawer and in the menu now open the same scoped palette
- Task bodies render as markdown, and images from private GitHub repos now load

## [0.19.8] - 2026-10-09

### Fixes
- Badges added in an update that you already qualify for are now awarded quietly on launch, instead of all unlocking at once.

## [0.19.7] - 2026-10-09

### Features
- Redesigned the Trophy Room, with badge tracks, titles, secret badges and track completion
- Achievements are regrouped into four Manor tracks (Staff, Orders, Grounds, Tenure), plus a new hidden "Lord of the Manor" achievement
- Added a title picker so you can choose the title shown next to your GitHub name
- New unlock toast: it appears as a medal, pulses, then expands with a "View details" button
- Clicking a badge notification opens the Badges tab on that badge's track
- Copy or move a project to another host in one click, using the new "Copy to" / "Move to" sidebar menus
- A fallback dialog for project transfers, with local targets, prefilled fields and a copy mode
- Set up a project on another host, or remove it from one, from the sidebar
- Projects from the same origin are joined automatically, with a toast to tell you
- New Set-up dialog, a host picker in New Workspace, and host options in Project Settings

### Fixes
- New workspaces now go into their folder when they're created
- Health check shows a single Agent CLI check, which passes with any known agent
- Failed host checks now say which check failed, and `gh` and `codex` are run from their resolved paths
- Moving a project onto its own host now re-clones it
- Badges in a track are sorted by tier, then by target
- Fixed several problems in the project set-up flows

### Improvements
- The Trophy Room opens on Stats and keeps the same height when you switch tabs
- Tidier track cards and a smoother fade at the scroll edge
- A tooltip no longer appears after you pick a menu item
- The edit-title pencil only shows on hover
- The unlock toast is now anchored to the bottom, with thinner overlapping pulse rings, and stays up for 8 seconds

## [0.19.6] - 2026-10-09

### Features

- Create workspaces directly from the Tasks view without leaving it

### Improvements

- The folder picker now shimmers while Jev is choosing a folder, and the "Suggested" label is gone

### Fixes

- Each settings hint now stays inside its own setting's row

## [0.19.5] - 2026-10-09

### Features
- The New Workspace dialog now suggests a folder and selects it for you
- Folder suggestions run as a hosted service, so you no longer need your own API key
- Added a setting to turn folder suggestions on or off

### Fixes
- Clicking the title bar now closes open popovers and menus
- Fixed Git authentication prompts failing on macOS
- Fixed folder suggestions failing on large requests

### Improvements
- When cloning a repository fails, Manor now explains what went wrong and how to fix it

## [0.19.4] - 2026-10-07

### Features

- "Fix with agent" on the dashboard now starts the agent in the background and shows a toast, so you stay where you are.
- A "Needs you" card on the dashboard now goes away once you take its main action.

### Fixes

- Clicking Retry on a disconnected host now starts a reconnect attempt right away.

### Improvements

- An agent's first prompt now reaches it more reliably. The prompt is passed in a file on the pane's host instead of inside the launch command.

## [0.19.3] - 2026-10-05

### Features
- The New Workspace dialog has a new optional agent prompt field
- Hovering the stats icon in the status bar now shows a popover with quick stats

### Fixes
- Count badges on accent backgrounds now use dark text, so they're easier to read
- PR merge-queue status now comes from the latest PR poll instead of stale cached data

## [0.19.2] - 2026-10-05

### Features
- The pull request popover now shows assigned reviewers and who has approved

### Fixes
- Agents no longer trigger false "responded" alerts
- Agents now keep their names
- Lost agents can be resumed

## [0.19.1] - 2026-10-05

### Features
- Click anywhere on a task row to open its details
- Resize the task detail drawer
- The task filter button now sits in the chip row
- Create a folder while making a new workspace
- Selected values in select menus stay pinned to the top of the list
- Remote: fit a terminal you're following to your current screen

### Fixes
- Dragging a tab or pane only pops it out into a new window once the pointer leaves the app
- Phone: the app fills the whole screen edge to edge, and you can now leave search
- Phone: the drawer scrolls and closes with a swipe
- Phone: the cursor stays above the on-screen keyboard
- Phone: close the full-screen palette with an X button instead of Cancel
- Phone: dialogs fit the screen, buttons are big enough to tap, and labels are readable
- Phone: card actions are evenly spaced, and the status bar is dark when installed as an app
- Phone: tighter app chrome, and the palette's scope picker has a proper label and size
- Web: reconnects as soon as the phone comes back
- Web: a chunk that fails to load is reloaded instead of leaving a blank page

### Improvements
- Faster first load on phones over the relay
- Smaller app download, because the bundled FiraCode Nerd Font was removed

## [0.19.0] - 2026-10-01

### Features
- Remote Control settings now use a single switch, with a QR code that opens Manor on your phone
- Reach your machine remotely over an end-to-end encrypted relay
- Use Manor in a browser, with a phone layout that shows one pane at a time
- Tasks now appear in command palette search results and share one detail view with the Tasks view
- In the palette, ⌘↵ starts a task and ↵ or → opens its details
- A scope chip in the palette picks which projects to search
- Linked checkouts appear as a single entry in the palette scope
- The Tasks view has a new detail drawer, uses the full window width and has editable filter chips

### Improvements
- Remote pairing now works only through the relay, and Tailscale support has been removed. Devices paired the old way must be paired again.
- The sidebar toggle is gone, and the notification bell has moved to the rail
- Removed "New agent here" from the task detail view
- Main content is now framed from the top of the window
- Hovered tabs below the active tab are now dimmed

### Fixes
- The workspace breadcrumb is back in the status bar
- The setup mini terminal now uses the theme of the workspace's project
- PR check badges now update correctly, counting only the latest run of each check

## [Unreleased]

### Breaking
- Tailscale tunnel support, the Watch and Reply device tiers and the lightweight phone client are removed. Remote control no longer opens any listener on your machine
- The Manor relay is now the only way to reach your machine. Turning remote control on only loads it; starting the relay is a separate, confirmed step
- Devices paired over Tailscale, or at Watch or Reply, are deleted the first time Manor starts after the upgrade and must be paired again through the relay
- Every paired device can now do everything the desktop app can; there are no read-only devices
- If you downgrade to an older Manor after upgrading, your devices must be paired again: the older build reads the new device entries as Tailscale devices, and this build then drops them

## [0.18.8] - 2026-09-30

### Features
- Panes whose SSH host is offline now show an overlay saying the host is away

### Improvements
- SSH hosts now look the same everywhere they appear in the app

## [0.18.7] - 2026-09-30

### Fixes
- Tasks for a linked group now load through any checkout that's reachable, even when another host is offline
- Fixed keyboard handling for terminal apps that use the kitty keyboard protocol

### Improvements
- Manor starts faster: the initial app bundle is smaller and first paint no longer waits for fonts to load
- Markdown rendering and diff syntax highlighting load only when first needed, reducing startup cost
- Pull request status checks are batched, and refreshes when the window regains focus are throttled, cutting GitHub API usage
- Agent status in sidebar rows and tabs now comes from a single shared source, so it stays consistent with less overhead
- Terminal pane info is now read from the terminal parser that's already running, which lowers background CPU use
- Port scanning is faster because it no longer starts a separate process for each running program

## [0.18.6] - 2026-09-30

### Fixes
- The sidebar PR badge now shows on the main checkout when it's on a branch other than the default

### Improvements
- Faster startup: the updater, remote control and web push now load only when needed, the login PATH resolves in the background, and post-launch work runs in parallel
- Checking for diff changes stays fast as you add more workspaces
- The terminal daemon now writes to disk in the background, so terminals stay responsive, and it no longer leaks resources
- Fewer unnecessary UI re-renders, including when animated spinners update terminal titles and when you switch pane focus
- The dashboard, the "Needs you" card and the popover badge now show the same pull request status and what's blocking it

## [0.18.5] - 2026-09-29

**Features**
- Project header actions in the sidebar now appear when you hover over the header
- Linked project groups in the sidebar now show header actions too

**Improvements**
- Sidebar header actions now fade in instead of sliding in
- The sidebar header's hover highlight now appears in step with the action buttons

## [0.18.4] - 2026-09-29

**Features**
- You can now filter and sort the Up next list on the Home screen, the same way you can in the Tasks view

## [0.18.3] - 2026-09-29

### Fixes
- File links in the terminal now open in your editor only when you hold Cmd (macOS) or Ctrl while clicking, so a plain click no longer opens files by accident.

## [0.18.2] - 2026-09-29

### Features

- The dashboard greets you by time of day, and its headline is warmer and changes more often
- The dashboard's "Up next" section now shows items from your Tasks list

### Improvements

- Dashboard card buttons are smaller
- The dashboard's "Review" status is now cyan

## [0.18.1] - 2026-09-29

### Features

- Filter and sort tasks in the Tasks view
- The Open, Assigned and In progress toggle is replaced by default filters you can change
- The Tasks view gets more details for GitHub and Linear tasks, so there are more fields to filter and sort by

### Fixes

- Manor stops requesting GitHub project data after it detects that your token lacks the `read:project` permission

### Improvements

- The Tasks view has better spacing, and the tracker tabs and project picker now sit in the search row
- The Refresh button is removed from the Tasks view

## [0.18.0] - 2026-09-29

### Features
- The Home page is now a Dashboard with stat tiles, "Needs you" cards, a PR pipeline, an "Up next" panel and project tiles
- Added an agent activity timeline that keeps its history between app restarts
- Hover over a PR or workspace on the Dashboard to see a detail popover
- "Needs you" cards can be snoozed, and every blocked PR card now has a "Fix with agent" action
- Added a Tasks page (formerly Issues) with a table, filters, pagination and author/assignee details
- The Tasks "In progress" filter shows tasks linked to workspaces, and other views hide tasks that already have a workspace
- Added a dedicated "Up next" view in the command palette for starting work quickly
- Added a Search row to the sidebar that opens the command palette
- The command palette now has go-to destinations and the same commands as the app menus
- Command palette search can be limited to the current project with a scope chip, or widened to search everything
- Removed the Projects page, and Tasks now fills the full dashboard column
- The notifications bell is back at the right edge of the sidebar

### Fixes
- Pressing Escape in the command palette now clears the scope chip instead of closing the palette
- The sidebar always shows the workspace branch
- An agent's launch prompt now goes to its new tab instead of the workspace
- Agents now start alongside a workspace's setup script instead of being dropped
- Live agent sessions now show up to the current moment on the timeline, a new agent gets its first status, and stopped agents settle correctly
- The Tasks table now scrolls under a sticky header instead of squashing rows
- Open PR rows keep enough room to show the PR title

### Improvements
- Redesigned the sidebar: navigation is separate from content, text uses one size scale, labels are no longer all caps, and icons line up
- PR pipeline stages scroll instead of hiding cards, and "Up next" now sits above PRs
- All "Needs you" card actions are the same size and no longer overflow the card footer
- The Dashboard no longer has tabs, agent launchers or its own settings page

## [0.17.0] - 2026-09-28

### Features
- New window frame: tabs now sit in the title row, and panels have rounded, inset bodies
- The sidebar now animates when switching between full, rail, and hidden modes
- Collapsible sections now animate when opening and closing

### Fixes
- Command palette items no longer get confused when two items have the same label
- Queued terminal commands now wait for the shell prompt before they're typed
- The status bar now shows Projects on the overview instead of the trail of the workspace behind it
- Agents and Ports now fold from their dragged height instead of snapping open first
- Dragging a folded Agents or Ports section now slides it open from zero
- Sidebar no longer scrolls sideways when collapsible sections are open
- The sidebar toggle reopens from the rail and shows the correct icon when collapsed
- Sidebar guide color and host heading spacing are restored

### Improvements
- The project list fades at its edges instead of cutting rows off
- Resize handles for the sidebar, Agents and Ports now look the same, with an accent glow that fades at the ends
- Count badges look the same everywhere in the app
- A connected cloud host now shows as a subtle blue chip
- The tab bar was restyled: top accent border on the active tab, rounded corners, tighter spacing and a square New Tab button
- The collapsed sidebar rail is better aligned under the traffic lights, with even spacing, a faint Home button background, and the Agents button directly below the project tiles
- Rail and PR popovers now wait a moment on hover before opening, so they don't pop up by accident
- The title row is cleaner, and the notification bell has moved to the top-right corner
- The Projects overview is now centred vertically
- The sidebar and its sections are cleaner, with fewer borders and backgrounds and a thinner divider between panels

## [0.16.1] - 2026-09-28

### Fixes
- Agents running long tool calls now keep showing as working instead of dropping out of that state partway through.

### Improvements
- The pulsing status dots now animate the same way everywhere they appear.

## [0.16.0] - 2026-09-28

### Features
- New Home dashboard with a "Needs you" section, an "Up next" list built from your assigned GitHub issues, and a summary line
- New Projects overview with project cards, onboarding for first-time users, and a sidebar entry to open it
- Create a project by cloning a repository onto any host, including this machine
- The Add Project dialog lists your GitHub repositories so you can pick one to clone
- Add a project from a card in the Projects overview grid; this replaces the drop zone
- The sidebar can collapse into a compact rail of project tiles
- Hover a project tile in the rail to see its full sidebar entry in a popover
- The rail has an Agents popover that shows the sidebar's agents panel
- Drag the sidebar edge past its minimum width to collapse it to the rail, and drag the rail's edge to expand it again
- The Agents pane in the sidebar is now collapsible, and the collapsed state of the Agents and Ports panes is remembered between sessions

### Fixes
- Agents recorded without a project are now matched to their project instead of being listed under "Unknown"
- Agent status dots in the modal now pulse the same way as in the sidebar
- The Home empty state no longer shows while issues are still loading
- Close shortcuts no longer act on content hidden behind the overview
- The Agents pane header and spacing now match the Ports pane

### Improvements
- The sidebar and the rail share one resize edge, so resizing and collapsing feel the same in both
- The rail popover is wider and switches between tiles instantly, and tile tooltips are gone
- The rail's Agents icon no longer shows a count
- Idle agents you've already read now show a plain outline ring
- Trimmed the launchers on the Home screen

## [0.15.1] - 2026-09-28

### Features

- Linked projects now share a theme and commands across the whole group
- Linked project settings now open on a group page, with a nested page for each member
- Added "Choose local folder…" when linking a remote project
- Linked hosts now appear in the sidebar as small-caps section headings
- A host's status dot now appears only while that host is away
- Folders now use open and closed icons instead of a chevron
- Project contents now hang off a guide line, which is colored for the selected project
- The project menu is back on linked project headers, and host section menus are simpler

### Improvements

- Cleaner sidebar layout: projects are separated by spacing and font weight, and workspaces are indented
- Project names no longer show icons or partial/offline badges
- Folder headers no longer show a workspace count
- Collapsed folders no longer show idle status
- The Projects heading now uses the folders icon, and Home is styled to match it
- Better spacing and padding across the sidebar and host sections
- Host labels in settings now line up, and the linked projects list is more polished
- The host toggle for a new folder now always shows, sits under the name, has a host already selected and uses plain host labels

## [0.15.0] - 2026-09-28

### Features
- Link two projects into a group that appears as one entry in the sidebar
- Manor suggests linking projects that share the same origin URL, and suggests again when a host connects
- Linked groups show the status of each host
- Shared settings now live on the project group
- Pick a host in the New Workspace dialog
- Clone a project onto another host from the host picker
- Select multiple workspaces in the sidebar with Cmd/Ctrl-click and Shift-click
- Right-click a multi-selection to delete it, hide it, or move it to a folder
- Drag a multi-selection into and out of folders
- Multi-select works across a group's host sections
- Run the `manor` CLI from remote hosts, with a hint when a remote session starts
- The CLI can list groups and create workspaces on a chosen host with `--host`
- Workspaces created from the CLI record the group's last-used host

### Fixes
- New terminals open on the host they were requested for
- Agents now follow the host their terminal runs on
- Saved layouts, the GitHub cache and portless hostnames are kept separate per host, so workspaces with the same path on different hosts no longer collide
- Workspace context now matches on both host and path
- A remote project's main workspace is named after its host
- The active row is highlighted only in its own host's section
- A workspace whose removal failed is no longer left dimmed
- PR badges stay in place when a workspace is removed
- Cmd/Ctrl-click keeps the clicked row selected
- A closed link summary stays closed
- Diff selection is kept when using the arrow keys
- Malformed agent records no longer break the group agent count

### Improvements
- CLI errors show a readable message instead of raw JSON
- Commands relayed from a remote host are limited to that host
- `--host` accepts the local host's label

## [0.14.5] - 2026-09-27

### Features
- Paste clipboard images into agents running on remote hosts
- Manor now checks remote host connections with a heartbeat and re-checks them when your Mac wakes from sleep
- Main-process logs are now saved to a rotating log file to make troubleshooting easier

### Fixes
- PR badges and GitHub issues now show for remote projects
- The sidebar now updates remote projects when worktrees change outside Manor
- A slow request no longer drops a remote connection; Manor checks whether the host is still reachable first
- Linked GitHub issues in the status bar load reliably, and a failed load now shows up right away instead of hanging

## [0.14.4] - 2026-09-27

### Fixes
- Agent panes now stay in the working state while background subagents are still running.
- Foreground subagents get more time before they are flagged as stuck.
- Terminal sessions now survive app updates. The background daemon only restarts when an update changes its protocol.
- Agents cut off by a daemon restart are no longer marked as completed.

## [0.14.3] - 2026-09-27

### Features

- The PR badge and popover now show when a pull request has merge conflicts
- Agents whose output you've already read now show as a still gray ring on the agent status dot

### Fixes

- The sidebar now updates when worktrees are added or removed outside Manor
- Agent status now picks back up when a turn continues after Manor had marked it as stuck and ended it

## [0.14.2] - 2026-09-26

### Features
- Move a project to a different host from Project Settings, with a new Clone to Host dialog
- Manor remembers each project's path on every host and follows the project when you switch hosts
- One host indicator is now shown the same way everywhere in the UI
- The agent status tooltip now shows why an agent has its current status, such as what it's thinking about
- A pane now shows when a child agent session needs your input

### Fixes
- Bash panes now report their working directory, so new panes and splits open in the right folder
- Bash startup settings are now only loaded in bash panes
- Pane agent status is restored correctly after Manor restarts
- A new agent is named from its pane's title as soon as it's created

### Improvements
- Agent status is more accurate and consistent, and the separate "complete" state has been removed
- Remote hosts are more reliable: commands wait in a queue until they are delivered, and config files are saved safely
- Remote pane and browser URL handling is more consistent across hosts
- Error messages are clearer when working with remote hosts

## [0.14.1] - 2026-09-26

### Fixes
- Release builds now include the manor-host component, so features that depend on it work in the shipped app

## [0.14.0] - 2026-09-26

### Features
- Run projects on remote hosts over SSH, with terminals, git, and agents running on the remote machine
- Add and monitor remote hosts from a new host management UI
- Add a project on a remote host by cloning it or adopting an existing clone, with a health check
- Manor installs its host service on remote machines and keeps its version in step with the app
- Agent hooks work on remote hosts, and events that happen while you're disconnected are replayed when you reconnect
- Remote projects show a Disconnected state, reconnect on their own, and resume sessions after the remote host restarts
- Port scanning and port forwarding work for remote projects on Linux hosts
- Start new agent sessions from your phone and pick which workspace they launch in
- Phone remote view now shows the terminal row for row, the same as on desktop

### Fixes
- Restoring a saved layout no longer breaks when selection IDs are missing
- Agent sessions now correctly detect the agent type, on both local and remote projects
- A new session started from your phone now opens that session
- Startup commands in new terminals no longer fail on a race
- The remote host restart notice now stays on screen long enough to read
- Remote port forwards only listen on localhost, and forwards are cleaned up properly when a project closes
- Unreadable agent config files on remote hosts are no longer overwritten

## [0.13.2] - 2026-09-18

## Features

- Full keyboard navigation: F6 cycles focus regions, sidebar rows and tab bar support roving focus, Enter opens, F2 renames
- Open context menus from the keyboard
- Keyboard shortcuts now work in browser panes and popout windows
- Keyboard access for secondary surfaces: ports, PR badge, processes, recorder, theme picker, welcome screen, and toasts
- Dialogs restore focus on close and scope shortcuts correctly behind modals
- Agent launches now report a confirmed pane ID from the agent and batch routes
- New orchestrator primer and fan-out playbook surfaced at session start

## Fixes

- Escape on the PR popover no longer reopens it
- Sidebar and rename input take focus before the next keypress arrives
- Multi-line agent prompts are flattened so they launch reliably

## Improvements

- Visible focus rings and proper labels across interactive controls
- More reliable agent launch targeting via an explicit target in the app-command table

## [0.13.1] - 2026-09-16

### Features
- Clicking the status bar issue indicator now opens the issue directly when the workspace has only one linked issue

### Fixes
- Large files in the diff viewer no longer crash by hitting React's update depth limit
- Sidebar diff stats now stay visible after a project reloads
- Empty PR comment notifications are now hidden

## [0.13.0] - 2026-09-14

### Features
- Emoji shortcode autocomplete in text fields: type `:` to get emoji suggestions next to your cursor
- Emoji autocomplete in workspace and folder names, commit messages, feedback and review comments
- Emoji are removed from branch names generated from workspace names
- Status bar breadcrumbs now show folder names
- Workspace menu has a new Copy submenu that includes the PR link
- Command palette search now includes the commands you use most
- Stats streaks now count active weeks instead of days

### Fixes
- Nested folders in the sidebar can now be reordered by dragging
- Diff search highlights no longer leave stray characters behind
- Selects in the New Workspace dialog are no longer cut off
- Keyboard shortcuts with modifier keys now work while emoji suggestions are open

## [0.12.1] - 2026-09-12

### Improvements

- External links in Settings, the About modal, nudges, port links, PR popovers and comment cards now open in your default browser.
- Removed the update section from the About modal.

## [0.12.0] - 2026-09-12

**Features**
- Comment on any diff by selecting text — a floating Comment chip turns the selection into an inline comment
- Batch inline comments into a single review and send it to an agent, with a destination picker for where it goes
- Jump straight to any comment from the review bar's tally
- Nested folders in the sidebar — drag to reorganize and create folders inside folders
- PR badge now shows a quiet pending state and flags when a PR needs review
- Press Enter to rename in the sidebar; the sidebar keeps focus while you work

**Fixes**
- Review prompts no longer assume you're asking for a code change
- Comment chip now lines up with the text you selected
- Review bar no longer overlaps the back-to-top button
- Comment anchors stay correct across files
- Sidebar highlight now follows the open workspace, and the focus ring appears on click
- Right-clicking during a rename no longer closes the input

**Improvements**
- Diff pane no longer re-renders itself every five seconds
- Comment chip stopped re-scanning the file on every frame
- Review bar reordered, with a smaller Discard button

## [0.11.3] - 2026-09-10

## Features
- Agents section in the sidebar can now be resized vertically
- PR badge icon now reflects the pull request's status at a glance
- Merged PRs now count toward the Shipper stat
- Settings search jumps straight to any section, matches whole categories, and focuses automatically when the modal opens
- Notification comment previews now render as PR comment cards
- Notifications filter out bot and self-authored PR comments

## Fixes
- Agents no longer get stuck showing "requires input"
- Repos without CI are now correctly marked ready to ship
- Agent stats count only busy agents and ignore non-root sessions
- Projects list fills the available sidebar height
- New workspace dialog keeps its footer buttons inside the dialog

## [0.11.2] - 2026-09-08

**Features**
- The changelog now opens automatically on first launch after an update
- Added an in-app changelog to the About window, replacing the inspired-by list

**Fixes**
- PR popover shows full comment text, collapsing only resolved threads
- Native scrollbars now match the active theme
- Sidebar shows queued PR state, with colour applied to just the badge icon

## [0.11.1] - 2026-09-08

### Features
- Send content from the sidebar directly to an agent
- Select folders directly from the sidebar

### Improvements
- PR badges now show queue state and colour-coded CI status
- HTML comments render correctly in the sidebar

## [0.11.0] - 2026-09-07

### Features

- Native macOS application menu with File, Edit, View, Workspace, Pane, Agents, Window, and Help menus
- Settings… now appears in the app menu
- Keyboard shortcuts are displayed live in the menu and update immediately when rebinding in Settings › Keybindings
- New shortcuts for workspace navigation: `Ctrl+Cmd+↓` (Next workspace) and `Ctrl+Cmd+↑` (Previous workspace)
- New `manor` CLI installed to `~/.manor/bin` (replaces `manor-webview`), generated from the MCP tool modules and advertised to Claude Code at session start
- Control surface: HTTP routes and MCP tools for projects, workspaces, folders, tabs, panes, agents, git, system, and integrations
- Diff editor renders changed files as a nested folder tree with per-extension icons
- Agents can be renamed inline; a custom name is kept over the synced title
- Stats track mid-thought kills as a separate "Derailed" counter
- PR popover shows skipped checks, renders markdown comments, and has collapsible sections

### Fixes

- PR polling no longer burns through the GitHub GraphQL rate limit
- Escape cancels a workspace or folder rename instead of committing it
- Diff pane sticky header no longer renders above popovers
- Control routes return 404 for unknown folder or workspace ids; CLI accepts literal `true`/`false` after boolean flags
- Removed the "Agent completed" toast

### Improvements

- Zoom now applies to the focused window instead of always zooming the main window
- Reload and Force Reload removed from packaged builds to reduce accidental data loss
- Stats view: aligned dot leaders, label tooltips, wider kill rule, and 1-minute fast unblocks
- Stats icon in the status bar rests at the same opacity as its neighbours

## [0.10.3] - 2026-09-06

### Features

- PR popover now shows recent comments, review threads, and named check runs

### Improvements

- Unread notifications use a yellow dot, badge rows open the stats view, and the stats view has more room

## [0.10.2] - 2026-09-06

### Fixes

- Manor now recovers gracefully if the terminal-host daemon crashes or is lost, instead of leaving sessions broken

## [0.10.1] - 2026-09-06

**Features**

- Stats view now includes a contribution graph and an achievements rack

## [0.10.0] - 2026-09-06

## Features

- Workspace folders — group workspaces in the sidebar, collapse them, and move workspaces in or out
- Create a new workspace directly inside a folder from its context menu
- Drag workspaces into folders anywhere in the sidebar with a wider, steadier drop target
- Stats tracking with a stats palette view, status bar segment, and a settings toggle to turn it on or off
- Badges that unlock as you work, with a notification when you earn one
- Frequently used commands now pinned to the top of the command palette
- PR comments expand on hover in notifications, and the row names who commented

## Improvements

- Sidebar workspace indicator dots redesigned — PR badges are now colored by readiness and the corner dot is gone
- "Tasks" renamed to "Agents" throughout the app
- Tighter folder spacing, aligned folder member icons, and empty folders no longer take up space

## [0.9.0] - 2026-08-25

**Features**

- Notification badges, icon actions, and filtering by notification kind

**Fixes**

- Terminal panes now size correctly on first paint — font loads before measuring
- Smoother pane resizing with no visual flicker

## [0.8.0] - 2026-08-23

**Features**

- Remote control: pair your phone and monitor sessions live from a mobile web client, with push notifications when an agent needs input or errors
- Stop a running agent or answer a prompt from your phone in a single tap
- Remote-control settings page to enable access, pair devices, review exposure, and start a Tailscale or cloudflared tunnel on demand
- Installable phone client (add to home screen on iOS)
- Notification center: a bell in the sidebar titlebar with full notification history behind it, persisted across restarts

**Fixes**

- Sessions that already need input when opened now notify you
- Read state now reflects what's actually on screen, not just clicking a task
- Popout windows no longer tear down mid-drag
- Phone client no longer loses focus and scroll position on every refresh
- Tightened remote-control auth: tokens verified before backoff, rate limiting only on authenticated requests, session IDs constrained to a single path segment

**Improvements**

- Consolidated remote-control routing, writes, and status ownership behind a single path
- Unified relative-time formatting across the app

## [0.7.0] - 2026-08-23

## Features

- Every workspace now stays mounted, so switching between them is instant and no longer duplicates terminal output
- Sessions that no longer exist now report cleanly as "not found" instead of surfacing an error

## Fixes

- Fixed duplicated terminal output when restoring a session after reconnecting
- Restored sticky file headers in the diff view
- Reading a session now works for plain terminal panes
- The app negotiates a protocol version with the background daemon, preventing breakage when versions differ

## [0.6.5] - 2026-07-27

**Features**

- Record terminal sessions with a live recording indicator on the pane
- Start, stop, and list recordings from MCP tools

**Fixes**

- Sidebar: clicking to add a tab no longer misbehaves

## [0.6.4] - 2026-07-25

## Features

- Pop a pane out into its own window from the context menu

## Fixes

- Keyboard shortcuts now work in popped-out windows

## [0.6.3] - 2026-07-25

**Features**

- Toggle named preview URLs per project
- Home surface (renamed from Orchestrator) with a real working directory and prewarming
- Navigation history: back/forward through views with Cmd+Ctrl+[ and Cmd+Ctrl+], plus titlebar buttons
- Tear off a tab into its own floating window, and drag it back to reattach
- "Move Tab to New Window" menu item
- Drag panes out of a split into a new window with native drag-and-drop
- Tab context menu: Close Others and Close to the Right, with shortcut hints
- Orchestrator tools: list running tasks, send input to a session, and read session output
- Orchestrator settings and harness preferences
- `screenshot_webview` can now save a PNG to disk

**Fixes**

- PR notifications no longer get dropped while a webview has focus
- Home is restored as the active surface after relaunch
- Detached windows no longer open empty or refuse to move
- Empty-workspace views are recorded and replayed correctly in history

**Improvements**

- Status bar drops back/forward buttons in favor of a Home label
- Load-more control in tasks no longer looks like a button

## [0.6.2] - 2026-07-08

**Features**

- Browse and read Linear issues directly in Manor, alongside GitHub issues
- View full issue details without leaving the app
- New MCP tools for pane control: split a pane, open a terminal, open a browser
- New MCP tool to report the current workspace and project context
- Creating a workspace now runs the project's setup script, and the workspace name is optional

**Fixes**

- Issue lists no longer silently come up empty when the `gh` CLI fails — errors now surface
- The sidebar refreshes when projects change from an MCP action
- Linear issue identifiers are accepted in lowercase
- Failures when assigning or closing an issue are now reported instead of silently ignored
- Failures when unlinking an issue now surface in the popover and detail view

**Improvements**

- Pane tools act on the pane that invoked them rather than stealing your focus
- Consistent error messages across issue views

## [0.6.1] - 2026-07-08

- Manor now includes MCP tools for managing projects and workspaces
- Orchestrate agents directly through MCP with new `list_issues`, `start_agent`, and batch workspace creation tools
- Get desktop notifications when your pull requests receive updates and events
- Added settings toggles to control which PR notifications you receive
- PR badges and popovers now show comment counts

Fixes

- PR badges and popovers now update live as pull request fields change

## [0.6.0] - 2026-07-03

Features

- Add setup and teardown scripts as re-runnable commands in the command palette
- Reorder project commands by dragging them in settings

Fixes

- Dismiss the "checking for updates" toast once an update is found
- Open the SearchableSelect menu with the ArrowDown key when its trigger is focused
- Hide Merge & Delete actions for pull requests that are already merged
- Keep workspaces dimmed while a full deletion is in progress

## [0.5.13] - 2026-06-17

Features:

- Browser popups that communicate with their opener now open in a managed child window
- Links set to open in the background now correctly open in a new background tab

Fixes:

- Popups and new windows now open reliably using native window handling
- The browser now opens explicit `file:`, `data:`, and `about:` URLs directly instead of running a search
- Browser popups no longer fail to open due to an incorrectly formatted setting
- Shell sessions no longer leak history into the wrong file, and now run `.zlogout` cleanly on exit
- Nested terminal launches no longer break shell environment setup
- Webview automation now reconnects correctly after Manor restarts
- The diff watcher no longer errors on directories that aren't git repositories

## [0.5.12] - 2026-06-12

**Features**

- Sessions now automatically resume where they left off when relaunching the app
- Default branch is detected when a project is created and re-checked at startup to catch drift

**Fixes**

- Branch name casing is now preserved instead of being normalized
- Resume commands now preserve custom flags and no longer append duplicate arguments
- Shell history now respects your global HISTFILE setting instead of overriding it

**Improvements**

- Branch names are handled consistently across the app
- Remote branch lists now refresh origin/HEAD for more accurate default-branch detection

## [0.5.11] - 2026-06-05

Features

- Search terminal scrollback with cmd+f
- Hide and unhide workspaces from the sidebar
- Share a single zsh history file across all panes

Fixes

- Diff view now sizes to full content instead of being capped by a max height
- Hidden workspaces submenu now matches the workspace-list layout

## [0.5.10] - 2026-06-01

**Features**

- Right-click the Projects header in the sidebar to open a context menu

**Fixes**

- Orphaned active tasks no longer linger in the sidebar
- Fixed pane ownership not transferring correctly when creating a task

## [0.5.9] - 2026-06-01

Features:

- Add a "New Project" command to the command palette
- Open the new workspace dialog with a playful empty state when a search returns no results

Fixes:

- Reliably focus the name input when opening the new workspace dialog

Improvements:

- Always keep the Projects section expanded in the sidebar and remove the collapse toggle
- Streamline the sidebar by removing add buttons and tidying the diff file list layout

## [0.5.8] - 2026-05-03

### Features

- Check for Updates menu item in native app menu
- AboutModal now shows Check button, last-checked time, and restart row
- Toasts gain secondary action button and dismiss control

### Improvements

- Update notifications surface via toasts with live status
- Faster, more reliable update checks with periodic background polling

## [0.5.7] - 2026-05-02

Features

- Stream `git push` output live with progress toasts in DiffPane
- Click toasts to expand and view full push output, with auto-expand on errors

Improvements

- Cancel in-flight pushes from the UI
- Clearer push error messages via categorized failure types

## [0.5.6] - 2026-05-02

### Fixes

- Late hook events on responded sessions now dropped correctly

### Improvements

- Hook event handling refactored with typed events and pure state transitions for reliability

## [0.5.5] - 2026-04-29

### Features

- Diff pane: sticky action bar, sidebar layout at wide widths, grouped push+commit action
- Task list: pagination with retention pruning for faster loads
- Working directory now refreshes live from terminal `cd` events

### Fixes

- Generic terminal notifications no longer flip task status incorrectly
- Recover stuck "requires input" tasks during sweeps, bridge handoff, and replacement
- Hook events buffered until the relay connects, preventing lost signals
- Pending Stop signals now apply before sessions transition to completed
- Stale task reconciliation now keys off paneId instead of agent session ID
- Skip spurious agent-detection flip on session start

### Improvements

- More robust hook script (Node-based JSON parsing replaces bash)
- Atomic write for `~/.manor/hook-port` to avoid partial reads
- Validate `agentKind` values and inject `MANOR_AGENT_KIND` per connector
- Monotonic clock for idle sweep math (immune to wall-clock jumps)
- Main process is now authoritative for unseen flags and `resumedAt` timestamps
- Atomic task navigation via a single store action
- Allowlisted fields for `tasks:update` IPC for tighter safety
- O(1) task lookups via id-index
- Removed dead `unlinkPane` code path

## [0.5.4] - 2026-04-22

**Features**

- Duplicate tab now preserves the full pane layout
- Push button added to the diff pane for pushing commits directly from Manor
- Auto-resume active Claude sessions after Manor restarts
- Background setup scripts show a persistent toast and can be reattached via MiniTerminal
- Better tracking of agent subagent start/stop activity

**Fixes**

- Fixed a race when creating new terminals that could miss the initial working directory
- Unified agent status across the tab bar and sidebar
- Orphaned daemon sessions now appear in the Processes view
- Daemon sessions survive version upgrades via a stable socket path
- Task-input toast clears on sidebar navigation; diff watcher quieter for local-only repos
- Previous pane task is properly unlinked on auto-resume
- Handle PTY creation failures gracefully in the terminal lifecycle
- Corrected agent title and status handling
- Commit modal keeps its own state instead of relying on a toast

**Improvements**

- Stale and orphaned tasks are now reconciled on startup and when panes close
- More reliable detection of finished agent runs with inactivity and gone-state sweeps
- Cleaner shell environment inheritance for spawned terminals
- Existing worktrees are handled more gracefully
- Centralized filesystem paths for a more consistent ~/.manor layout

## [0.5.3] - 2026-04-11

**Features**

- Add restart button for portless proxies in the Processes view

**Fixes**

- Include local branches in the existing branch dropdown when creating workspaces
- Clear stale greyed-out state when workspaces change
- Pass base branch and existing branch options through the full worktree creation flow
- Unpack MCP webview server from asar so agents can read it
- Use React state for favicon error handling instead of imperative DOM manipulation
- Fix panel layout crash by keying on workspace path

**Improvements**

- Add recursion guard and fail-fast to uncaught exception handler

## [0.5.2] - 2026-04-07

**Fixes**

- Reset terminal now properly kills the old shell and starts a fresh session
- Startup commands no longer fire before the shell is ready
- Feedback dialog automatically focuses the title field when opened

**Features**

- Screenshots now render inline in Linear ticket detail view

## [0.5.1] - 2026-04-06

**Features**

- Pre-warmed terminal sessions for instant new task startup
- Agent command injection during prewarm for faster session initialization

**Fixes**

- Fixed macOS notification permissions not registering correctly
- Fixed agent command not starting in certain prewarm scenarios
- Fixed potential blocking when writing to prewarmed sessions

## [0.5.0] - 2026-04-06

**Features**

- Add process kill support from the command palette
- Add confirmation dialog for "Kill All" action
- Add "New Workspace" action to the local workspace empty state
- Add processes management to the command palette
- Add colored bottom borders to tabs by content type
- CMD+click on file paths in the terminal now opens them in your editor
- Tasks now display a unified title and status from agent streams

**Fixes**

- Fix garbled and wavy text in terminal rendering
- Fix errors when the daemon is unreachable and empty filter edge case
- Fix dock badge notification dot appearance
- Fix periodic page refreshes caused by proxy server timeouts

## [0.4.2] - 2026-04-05

**Improvements**

- Added a helpful hint when prompted to save your Linear API key to the keychain

## [0.4.1] - 2026-04-05

**Features**

- Added a keyboard shortcut to open diffs directly from the terminal
- Added a toggle in General Settings to configure diff behavior

## [0.4.0] - 2026-04-05

**Fixes**

- Fixed WebGL text rendering glitches after resizing the terminal
- Updated app icon with correct colors
