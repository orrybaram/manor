# Manor

A desktop workspace manager for running coding agents (Claude, Codex, pi, opencode)
in terminal panes across local and remote hosts.

## Language

### Agents

**Agent**:
One coding-agent session running in a terminal pane, persisted in `agents.json`.
_Avoid_: task (older name, still in some code), session (that is the hook-level id)

**Session**:
One conversation in an agent CLI's own store on a host (Claude's `~/.claude/projects`,
Codex's `$CODEX_HOME`, opencode's database, pi's sessions directory), whether or not
Manor launched it. An **Agent** is a **Session** Manor launched or resumed in a pane;
the two share the CLI's session id. Manor reads these stores and never writes them.
_Avoid_: conversation, thread, chat (each CLI's own word), history entry

**Agent kind**:
Which agent CLI an **Agent** is: `claude`, `codex`, `pi`, `opencode`, `gemini` (Gemini CLI),
`copilot` (Copilot CLI), `crush`, or `agy` (Antigravity). Crush has no hooks: its **Agent status**
comes from its process and output alone.
_Avoid_: harness, agent type

**Agent status**:
The one live state shown for an **Agent**'s pane (thinking, working, requires input,
responded, error, idle), decided only by the **Status reconciler**. Separate from the
**Agent**'s persisted lifecycle (`active`/`completed`/`abandoned`/`error`).
_Avoid_: dot state, detector status, live status, "complete" (use responded, or the lifecycle)

**Status signal**:
One piece of evidence about an **Agent**'s state: a hook event, the daemon's foreground
process, terminal title or output pattern, or a **tick** (the current time, which drives
every time-based rule).
_Avoid_: fallback status, hint

**Pane facts**:
The daemon's latest snapshot of a pane (foreground process, title, last output hint);
a source of **Status signals**, never an **Agent status**.
_Avoid_: detector state, agent state

**Status reconciler**:
The one module, in Electron main, that turns a pane's **Status signals** into its **Agent status**.
_Avoid_: detector, relay

**Resume record**:
What the **Daemon** keeps of a program's verified OSC 7577 report in a plain pane: the
command (argv and directory) that brings the program back after a cold restore, owned
by its process and persisted under `~/.manor/resume` on the host that runs the pane.
Offered back in the pane's resume strip, or run without asking for a program trusted in
Settings › Terminal. Agent panes have none; Manor resumes the **Agent** itself.
_Avoid_: resume command (that is an **Agent**'s), session restore, resurrect

**Resume rule**:
Per **Agent kind**, the arguments that resume or fork a **Session**, and each flag the
agent was launched with, kept (it shapes the session: model, permissions) or dropped
(it picks a session or runs one prompt). Applies to resume, fork and fresh launches.
_Avoid_: resume flags, session args

**Program status**:
What a program in a pane reported about itself over OSC 7501 (idle, working, done,
blocked on a permission, question or login, error), kept by the **Daemon** as records
per pane and sent with its **Pane facts**. Any program can report one. A plain pane shows
it on its tab, in Needs you and as notifications; on an agent pane it is one more
**Status signal**, below hooks and above the output and title heuristics.
_Avoid_: agent status (that is the reconciler's), progress, activity, OSC status

**PR brief**:
A request Manor delivered to an **Agent** to fix one blocker (conflicts, checks, requested
changes, threads) on one PR, kept in memory per pane by the pane's **Manor server** until
the agent's turn ends. Needs you leaves that PR out meanwhile. A request the user typed
is not one.
_Avoid_: claim, lock, assignment, fix job

### Reaching the machine

**Desktop app**:
The Electron window; the reference experience every other surface mirrors.
_Avoid_: native app, main app

**Web app**:
The desktop app's own renderer, served to a browser and made responsive; one codebase,
full functionality. There is no separate mobile app.
_Avoid_: mobile app, mobile client, mobile/web experience, responsive client

**Pairing ticket**:
The single-use, 10-minute secret a pairing link carries. The long-lived device token is
never in a link, QR code or reply.
_Avoid_: pairing token, invite code, pairing code

**Paired device**:
A phone or browser holding a per-device token for a **Room**. Pairing with the desktop
also pairs it with every host the desktop can reach.
_Avoid_: remote, client device, session

**Relay**:
The hosted blind pipe (`apps/relay/`, a Cloudflare Worker) that desktops and devices dial out
to; it forwards Noise ciphertext it cannot read and serves the web app.
_Avoid_: server, proxy, tunnel, listener (nothing on the machine listens; it dials out)

**Room**:
One Manor server's place on the **Relay**: one host and a few **Channels**.
_Avoid_: session, channel

**Channel**:
One viewer's encrypted stream inside a **Room**.
_Avoid_: connection, socket (and not the `bridge:*` IPC channel name)

### Where things run

**Renderer**:
The React client, the same code in the Electron window or a browser. Holds no
authoritative state; reaches everything through the **Bridge**.
_Avoid_: frontend, UI, the app

**Manor server**:
Everything in `apps/desktop/electron/` that is not Electron: projects, routes, integrations,
notifications, remote control, and the layout authority.
_Avoid_: main process, backend, the API

**Daemon**:
`apps/desktop/electron/terminal-host/`, the process that owns PTYs, scrollback and agent detection.
_Avoid_: terminal host, pty server

**Host**:
A place sessions run, the local machine or a remote box: always one **Manor server**
plus one **Daemon**.
_Avoid_: backend, cloud, remote

**Host server**:
The headless **Manor server** on a remote **Host** (`manor-host serve`,
`apps/desktop/electron/host-server/`). It is the authority for its host: projects, workspaces,
layout and agents.
_Avoid_: remote server, box server, cloud server, the daemon. "Remote" alone is
ambiguous: say **remote host** / **host server** for another machine, **paired device**
for a phone reaching this one.

**Owner channel**:
The desktop's own connection to a **Host server**, over SSH, as **Caller class** `owner`.
_Avoid_: control channel, sync channel, admin connection

**Adoption**:
The one-time hand-over of a desktop's records for a remote **Host** to its **Host server**.
_Avoid_: migration, sync, import

**Recipe**:
The user's own commands that start, stop and delete one remote **Host**, in
`~/.manor/host-recipes/<id>/`.
_Avoid_: environment, template (a template is what a recipe is made from), provisioner

**Host profile**:
A recipe template plus the answers every host made from it shares.
_Avoid_: preset, cluster config, environment

**Project's pod**:
A **Host** made for one project ("In a new pod"), marked by `forProject`.
_Avoid_: dedicated host, project host, workspace pod

**Forward**:
A port on this machine that reaches one port on a remote **Host**'s loopback, at the
same number when that is free here. Opening one server of a workspace forwards all of its
ports. A forward on another number has *moved*.
_Avoid_: tunnel, mapping, proxy (portless is the proxy)

**Remote open**:
A program on a remote **Host** asking for a page in this machine's browser, through the
`BROWSER` its panes get. The desktop decides, by that host's setting: ask, always or never.
_Avoid_: browser hook, open request, link (a link is clicked here)

**Supervisor**:
What keeps a **Host**'s **Daemon** and **Host server** running across a reboot
(systemd, launchd, or `manor-host supervise`).
_Avoid_: service, init, watchdog

**Asleep**:
A remote **Host** its provider reports as `sleeping`. Only an action that uses it wakes
it; reads never do.
_Avoid_: offline, stopped (in UI copy), suspended

**Project**:
A repo, set up on one or more **Hosts**, with at most one checkout per host.
_Avoid_ in UI copy: group, member, linked project

**Setup facts**:
What the local **Manor server** finds on this machine for a new user: each agent CLI's
path and version, `gh` and its sign-in, the Ghostty theme, and recent git repos under
the usual code folders. Each is found best-effort, and one it can't check says so.
_Avoid_: environment, diagnostics, health check (that is a remote project's)

**Welcome**:
The desktop app's first run with zero projects: five guided steps (Your agent, GitHub,
Theme, First project, Finish) filled from **Setup facts**. Each step can be skipped; a
project added from it skips the project setup wizard. "Run Manor setup…" (the palette,
Settings › General) opens it again over the app, on what's already set up and the active
project. The web app keeps the plain "Add a project" card.
_Avoid_: onboarding (the older card, still the web app's), setup wizard (that is a project's), checklist

**Setup agent**:
The agent **Welcome**'s "Finish with <agent>" starts in the new project's main workspace,
briefed with what Manor found in its checkout (names, never contents) and the only `manor`
commands it may run. It writes the project's start script, run command and commands, tests
them in a scratch workspace, and reports in four lists. The brief is a Settings › Prompts template.
_Avoid_: onboarding agent, setup wizard (that is a project's), bootstrap

**Set up on** / **Remove from host**:
Adding a project's repo to a host (clone or adopt a checkout), and dropping a host's
checkout without deleting files. A "move" is both.
_Avoid_: copy to, move to, link, unlink, clone onto

**Bridge**:
The one interface a renderer uses to reach a Manor server, over any **Transport**;
renderer code calls `window.electronAPI`.
_Avoid_: preload, window.electron, API client

**Server set** / **Router** / **Source**:
The renderer's Manor servers (`apps/desktop/src/bridge/server-set.ts`), the `window.electronAPI` that
routes each call across them (`apps/desktop/src/bridge/router.ts`), and the server answering for a
remote host right now. A host's data never arrives through two sources at once.
_Avoid_: connections, bridges, proxy, dispatcher, upstream

**Host surface**:
The handler table (`apps/desktop/electron/bridge/handlers.ts`), keyed `ns.method`. An unplaced
method is a compile error.
_Avoid_: API, route table (that is `apps/desktop/electron/routes/`)

**Transport**:
How a frame reaches the host surface (IPC or WebSocket). Never where behaviour lives.
_Avoid_: connection, channel

**Caller class**:
`local` (an Electron window), `owner` (desktop over SSH) or `device` (a paired device).
`device` may not call `LOCAL_ONLY` methods.
_Avoid_: tier

### Viewing a session

**Winsize owner**:
The one viewer whose grid the PTY follows: the desktop while it has the pane mounted,
otherwise the most recent web-app viewer.
_Avoid_: primary, master, resize authority

**Follower**:
A viewer that renders the winsize owner's grid as-is and never resizes; it may still type.
_Avoid_: mirror, read-only viewer

**Held output**:
PTY output a viewer has received for a pane it isn't showing and hasn't written to its
terminal yet; written when the pane is shown, typed into, or asked a terminal query.
_Avoid_: buffer, backlog, paused output

**Layout command**:
A named request to change layout structure (split, close, move, new tab, pin); only the
Manor server runs the reducer.
_Avoid_: action (the zustand word), mutation, app-command

**Viewport**:
What one renderer is looking at (workspace, panel, tab, pane); per renderer, never
authoritative on the host.
_Avoid_: view state, UI state, selection

**Claim**:
A desktop window's exclusive hold on one tab; a **detached window** is a window whose
viewport is a single claim.
_Avoid_: detach payload, hand-off, ownership, popup, popout

**Layout mode**:
`phone` or `desk`, chosen by width alone (`useLayoutMode()`, ~768 px), never by platform;
a detached window is always `desk`.
_Avoid_: mobile mode, responsive view, breakpoint

**Toast**:
A short in-app notice, bottom-right, that goes on its own. Its **subject** (an agent, a
pane or a workspace) is what it is about: while the subject is on screen in any window
the toast never appears, and one already up leaves when the subject gets there.
_Avoid_: notification (the native banner and the bell's log), snackbar, alert

**Inbox**:
GitHub's or Linear's own notification list for the signed-in user, which the desktop polls
to add items to the bell. Only items from repos and teams linked to a project count.
_Avoid_: feed, webhook (nothing is pushed to Manor)

## Rules that span files

- Hook signals decide an **Agent**'s turn statuses once its root session has sent one.
  Daemon signals decide only liveness, unless the agent has never sent a hook signal;
  then its **Program status**, when it reports one, outranks the other **Pane facts**.
- Child sessions (subagents) may show their activity as the pane's status, but only the
  root's own signals end a turn.
- The **Status reconciler** is the only writer of an agent's lifecycle and status; the
  renderer displays it and does not re-derive it.
- Layout structure is shared by every renderer of a host; viewport is per renderer.
- A remote host's **Host server** owns its state and is the only reader of its hook journal.
