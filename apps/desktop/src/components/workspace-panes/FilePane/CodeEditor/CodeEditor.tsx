import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import ArrowRightToLine from "lucide-react/dist/esm/icons/arrow-right-to-line";
import TextSearch from "lucide-react/dist/esm/icons/text-search";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching,
  codeFolding,
  foldGutter,
  foldKeymap,
} from "@codemirror/language";
import {
  highlightSelectionMatches,
  openSearchPanel,
  search,
  searchKeymap,
} from "@codemirror/search";
import { useMountEffect } from "../../../../hooks/useMountEffect";
import { formatCombo, getPlatform } from "../../../../lib/keybindings";
import { onUiRequest } from "../../../../utils/ui-request";
import { languageFor, loadLanguage } from "../file-languages";
import type { EditorAsk } from "../markdown-preview";
import { manorEditorTheme } from "../editor-theme";
import { EditorFile, toText } from "../file-text";
import type { ShownBlame } from "../file-blame";
import { pendingLines, type LineRequest } from "../pending-line";
import { pendingComments } from "../pending-comment";
import { stepEdit } from "../file-changes";
import { registerEditJumper, useFileEditNav } from "../file-edit-nav";
import {
  agentEdits,
  changeMarks,
  flashLine,
  laneMarks,
  setAgentMarks,
  setCleanDoc,
  type AgentMarks,
  type LaneMark,
} from "./change-marks";
import { blameGutter, setBlame } from "./blame-gutter";
import { useWrapPref } from "../file-wrap";
import { unfoldAt, unifiedDiff } from "./diff-view";
import { createFindPanel } from "./search-panel";
import { commentPosition, diffComments, flashComment, reviewComments } from "./diff-comments";
import {
  definitionNav,
  identifierAtCursor,
  identifierUnder,
  isCodeTarget,
  navSource,
  type CodeNavHandler,
  type CodeNavKind,
} from "./definition-nav";
import styles from "./CodeEditor.module.css";

// ⇧⌘G is the app's Open Source Control, so it is not the editor's Find Previous (⇧F3 still is).
const editorSearchKeymap = searchKeymap.map((binding) =>
  binding.key === "Mod-g" ? { ...binding, shift: undefined } : binding,
);

/** How long a line jumped to stays lit. */
const FLASH_MS = 1200;
/** How long a comment card jumped to stays lit: its outline's fade. */
const COMMENT_FLASH_MS = 1400;

/** Where the open file's change marks come from: `follow` hears each new set. */
export type AgentMarksSource = {
  follow(onChange: (marks: AgentMarks | null) => void): () => void;
};

/** Where the open file's blame comes from: `follow` hears each new one, or null for none. */
export type BlameSource = {
  follow(onChange: (blame: ShownBlame | null) => void): () => void;
};

type Lane = { marks: LaneMark[]; lines: number };

export type CodeEditorRef = {
  /**
   * Show `content` as the clean copy, dropping any edits, and keep the
   * selection where it fits.
   */
  replaceContent(content: string): void;
  /** What a save writes: the text, its own line breaks and any BOM. */
  content(): string;
  /** `written` is now on disk. Returns whether the editor still differs from it. */
  markClean(written: string): boolean;
  /** The main selection's text; empty when nothing is selected. */
  selection(): string;
};

type CodeEditorProps = {
  /** The pane it is in, for Edit › Find… aimed at it. */
  paneId: string;
  /** Workspace-relative path; picks the language. */
  path: string;
  /** The clean copy: what is on disk. Later ones go through `replaceContent`. */
  base: string;
  /** Unsaved edits to show instead of `base`, kept across a remount. */
  draft: string | null;
  /** The phone: shown, never edited, and no soft keyboard. */
  readOnly: boolean;
  /** Read once, on mount: the text started or stopped differing from the clean copy. */
  onDirtyChange: (dirty: boolean) => void;
  /** Read once, on mount: the editor is going away, with this text. */
  onDispose: (content: string, dirty: boolean) => void;
  /** Read once, on mount: the file's changed lines, as the workspace diff has them. */
  agentMarks?: AgentMarksSource;
  /** Read once, on mount: the file's blame, for the blame column; none shows it off. */
  blame?: BlameSource;
  /**
   * Show the text as a unified diff against this (the diff's old side, as
   * the file is written on disk); null for the plain editor. Switching keeps
   * the editor, its edits and its undo history.
   */
  diffBase?: string | null;
  /**
   * The review store's workspace (its path): the diff view shows this file's
   * draft comments from it, and takes new ones on selected lines.
   */
  reviewWorkspace?: string;
  /**
   * Read once, on mount: told before the editor acts on a request from outside
   * (a line, Find, a change jump), for a view that may be hiding it.
   */
  onAsk?: (ask: EditorAsk) => void;
  /**
   * Go to Definition (F12, ⌘-click) or Find Usages (⇧F12) on an identifier,
   * also in the right-click menu; none leaves them out.
   */
  onNavigate?: CodeNavHandler;
  ref?: Ref<CodeEditorRef>;
};

/**
 * A CodeMirror 6 editor for one file. Mount it keyed by the file: the view is
 * made once, on mount, and its language pack arrives when loaded. It says
 * when the text starts or stops differing from the clean copy; saving is the
 * pane's.
 *
 * Its gutter marks the file's changes since the last commit (orange, or
 * green for a new file) and your unsaved lines (blue), and a lane on its
 * right edge marks where they are in the whole file. ⌥↑/⌥↓, and the pane
 * header's ↑/↓ (`jumpToEdit`), move between the changes while nothing is
 * unsaved. With blame on, a column right of the code says which commit
 * each line came from. Long lines wrap while wrapping is on (`useWrapPref`).
 *
 * With a `diffBase` it shows the file as a diff against it instead, still
 * editable, and the change marks step aside: the diff marks every change.
 * There, selected lines take a review comment (with a `reviewWorkspace`),
 * and the file's comments show as cards under their lines.
 *
 * With `onNavigate`, F12 and ⌘-click go to an identifier's definition and
 * ⇧F12 finds its usages; its right-click menu offers both.
 */
export function CodeEditor({
  paneId,
  path,
  base,
  draft,
  readOnly,
  onDirtyChange,
  onDispose,
  agentMarks,
  blame,
  diffBase = null,
  reviewWorkspace,
  onAsk,
  onNavigate,
  ref,
}: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [lane, setLane] = useState<Lane>({ marks: [], lines: 1 });
  /** Go to a lane mark's line, counting it as the edit it is; set on mount. */
  const markClickedRef = useRef<((mark: LaneMark) => void) | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  // How a save writes the editor's text (its BOM, never part of the
  // document, and the file's line breaks, which the document normalizes),
  // and the clean copy it is dirty against.
  const fileRef = useRef<EditorFile | null>(null);
  const dirtyRef = useRef(false);
  /** Switch between the plain editor and the diff; set on mount. */
  const showDiffRef = useRef<((base: string | null) => void) | null>(null);
  // The latest handler: the pane's, which may close over newer state than the mount's.
  const navigateRef = useRef(onNavigate);
  navigateRef.current = onNavigate;
  /** The identifier the right-click menu is for; null off one. */
  const [menuWord, setMenuWord] = useState<string | null>(null);
  /** A menu item ran: it says where the keyboard goes, not the menu's close. */
  const menuChoseRef = useRef(false);

  const isDirty = (view: EditorView) => fileRef.current?.isDirty(view.state.doc) ?? false;
  const settle = (view: EditorView) => {
    const dirty = isDirty(view);
    if (dirty === dirtyRef.current) return dirty;
    dirtyRef.current = dirty;
    onDirtyChange(dirty);
    return dirty;
  };

  useImperativeHandle(ref, () => ({
    replaceContent(content: string) {
      const view = viewRef.current;
      const file = fileRef.current;
      if (!view || !file) return;
      const { text: clean } = file.replace(content);
      if (!view.state.doc.eq(clean)) {
        const head = Math.min(view.state.selection.main.head, clean.length);
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: clean },
          selection: { anchor: head },
          effects: setCleanDoc.of(clean),
        });
      } else {
        view.dispatch({ effects: setCleanDoc.of(clean) });
      }
      settle(view);
    },
    content() {
      const view = viewRef.current;
      const file = fileRef.current;
      return view && file ? file.write(view.state.doc) : "";
    },
    markClean(written: string) {
      const view = viewRef.current;
      const file = fileRef.current;
      if (!view || !file) return false;
      file.markClean(written);
      view.dispatch({ effects: setCleanDoc.of(file.cleanDoc) });
      return settle(view);
    },
    selection() {
      const view = viewRef.current;
      if (!view) return "";
      const { from, to } = view.state.selection.main;
      return view.state.sliceDoc(from, to);
    },
  }));

  // The diff's old side is CodeMirror's to hold, so a new one is handed over
  // as it arrives; before the view exists, the mount below reads the prop.
  useLayoutEffect(() => {
    showDiffRef.current?.(diffBase);
  }, [diffBase]);

  useMountEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const language = new Compartment();
    const diff = new Compartment();
    const marks = new Compartment();
    const blameColumn = new Compartment();
    const wrap = new Compartment();
    const wrapping = (on: boolean) => (on ? EditorView.lineWrapping : []);
    let blameShown = false;
    let shownBase = diffBase;
    // The last marks the diff sent, to put back when the diff view leaves.
    let lastMarks: AgentMarks | null = null;
    const { file, shown } = EditorFile.open(base, draft);
    const comments = reviewWorkspace !== undefined;
    const diffView = (base: string) => (comments ? [unifiedDiff(base), diffComments()] : unifiedDiff(base));
    fileRef.current = file;

    // The change last jumped to, for the header's "N of M".
    let current: number | null = null;
    let flashTimer: ReturnType<typeof setTimeout> | undefined;
    let commentFlashTimer: ReturnType<typeof setTimeout> | undefined;
    let destroyed = false;
    // Lane and header follow the marks; re-set only when they changed.
    const publish = (view: EditorView) => {
      const edits = agentEdits(view.state);
      if (current !== null && current >= edits.length) current = null;
      useFileEditNav
        .getState()
        .set(paneId, edits.length > 0 ? { count: edits.length, current } : null);
      const marks = laneMarks(view.state);
      const lines = view.state.doc.lines;
      setLane((prev) =>
        prev.lines === lines && sameMarks(prev.marks, marks) ? prev : { marks, lines },
      );
    };
    const goTo = (view: EditorView, line: number) => {
      onAsk?.("place");
      const target = view.state.doc.line(Math.min(Math.max(line, 1), view.state.doc.lines));
      view.dispatch({
        selection: { anchor: target.from },
        effects: [EditorView.scrollIntoView(target.from, { y: "center" }), flashLine.of(target.number)],
      });
      view.focus();
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => {
        if (!destroyed) view.dispatch({ effects: flashLine.of(null) });
      }, FLASH_MS);
    };
    const jump = (view: EditorView, direction: 1 | -1): boolean => {
      // Only while the header shows the jumps: with unsaved edits it says
      // "⌘S to save" instead, and ⌥↑/⌥↓ move the line.
      if (dirtyRef.current) return false;
      const edits = agentEdits(view.state);
      const next = stepEdit(edits.length, current, direction);
      if (next === null) return false;
      current = next;
      goTo(view, edits[next].from);
      publish(view);
      return true;
    };
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: shown,
        extensions: [
          EditorState.readOnly.of(readOnly),
          // Not editable on the phone, so a tap never opens the keyboard.
          EditorView.editable.of(!readOnly),
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          history(),
          drawSelection(),
          codeFolding(),
          foldGutter(),
          blameColumn.of([]),
          wrap.of(wrapping(useWrapPref.getState().on)),
          bracketMatching(),
          highlightSelectionMatches(),
          search({ top: true, createPanel: createFindPanel }),
          onNavigate
            ? definitionNav(
                (kind, word, source) => navigateRef.current?.(kind, word, source),
                getPlatform() === "mac",
              )
            : [],
          // ⌥↑/⌥↓ move between the changes; with none, or unsaved edits, they move the line.
          Prec.high(
            keymap.of([
              { key: "Alt-ArrowDown", run: (v) => jump(v, 1) },
              { key: "Alt-ArrowUp", run: (v) => jump(v, -1) },
            ]),
          ),
          marks.of(shownBase === null ? changeMarks(file.cleanDoc) : []),
          diff.of(shownBase === null ? [] : diffView(shownBase)),
          reviewWorkspace === undefined ? [] : reviewComments({ workspacePath: reviewWorkspace, path }),
          keymap.of([
            ...editorSearchKeymap,
            ...foldKeymap,
            ...historyKeymap,
            ...defaultKeymap,
            indentWithTab,
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) settle(update.view);
            if (
              update.docChanged ||
              update.transactions.some((tr) => tr.reconfigured) ||
              update.transactions.some((tr) =>
                tr.effects.some((e) => e.is(setAgentMarks) || e.is(setCleanDoc)),
              )
            ) {
              publish(update.view);
            }
          }),
          manorEditorTheme,
          language.of([]),
        ],
      }),
    });
    viewRef.current = view;
    dirtyRef.current = isDirty(view);
    if (dirtyRef.current) onDirtyChange(true);
    publish(view);
    markClickedRef.current = (mark) => {
      if (mark.kind === "agent") {
        const index = agentEdits(view.state).findIndex((e) => e.from === mark.from);
        if (index >= 0) current = index;
      }
      goTo(view, mark.from);
      publish(view);
    };
    const stopJumps = registerEditJumper(paneId, (direction) => {
      jump(view, direction);
    });
    const stopMarks = agentMarks?.follow((next) => {
      lastMarks = next;
      if (!destroyed) view.dispatch({ effects: setAgentMarks.of(next) });
    });
    const stopBlame = blame?.follow((next) => {
      if (destroyed) return;
      // Already showing, the column stays and takes the new blame, so it doesn't blink.
      const doc = next ? toText(next.text) : null;
      view.dispatch({
        effects: !next || !doc
          ? blameColumn.reconfigure([])
          : blameShown
            ? setBlame.of({ blame: next, doc })
            : blameColumn.reconfigure(blameGutter(next, doc)),
      });
      blameShown = next !== null;
    });
    const stopWrap = useWrapPref.subscribe(({ on }) => {
      if (!destroyed) view.dispatch({ effects: wrap.reconfigure(wrapping(on)) });
    });
    showDiffRef.current = (base) => {
      if (destroyed || base === shownBase) return;
      const wasDiff = shownBase !== null;
      shownBase = base;
      if (base !== null) {
        // A new old side for the same file keeps the marks off; only the diff is rebuilt.
        view.dispatch({
          effects: wasDiff
            ? diff.reconfigure(diffView(base))
            : [diff.reconfigure(diffView(base)), marks.reconfigure([])],
        });
        // A jump asked for while the plain editor showed lands now.
        showPendingComment();
        return;
      }
      // Back to the plain editor: the marks start again from the clean copy,
      // then take the diff's lines (a field sees effects only once it exists).
      view.dispatch({
        effects: [diff.reconfigure([]), marks.reconfigure(changeMarks(file.cleanDoc))],
      });
      view.dispatch({ effects: setAgentMarks.of(lastMarks) });
    };

    const lang = languageFor(path);
    if (lang) {
      loadLanguage(lang)
        .then((extension) => {
          if (!destroyed) view.dispatch({ effects: language.reconfigure(extension) });
        })
        .catch(() => {
          // No pack is plain text, which the editor already shows.
        });
    }
    // A terminal link's `:line:col`, asked for before or after this opened.
    const showPendingLine = () => {
      if (destroyed) return;
      const request = pendingLines.take(paneId, path);
      if (!request) return;
      onAsk?.(request.line ? "place" : "keyboard");
      showLine(view, request);
    };
    // Out of this effect: `onAsk` may need to render before the line can focus.
    queueMicrotask(showPendingLine);
    const stopLines = pendingLines.subscribe(paneId, showPendingLine);
    // The review list's jump to a comment on this file: centre its card and
    // light it, unfolding the unchanged stretch it is in. Only the diff shows
    // cards, so the plain editor leaves the request for the diff to take.
    const showPendingComment = () => {
      if (shownBase === null) return;
      const request = pendingComments.waiting(paneId);
      if (!request || request.path !== path) return;
      pendingComments.take(paneId, path);
      // Gone, or never on a line of this file: nothing to show, and nothing to keep asking.
      const pos = commentPosition(view.state, request.commentId);
      if (pos === null) return;
      view.dispatch({ effects: unfoldAt(view.state, pos) });
      view.dispatch({
        effects: [EditorView.scrollIntoView(pos, { y: "center" }), flashComment.of(request.commentId)],
      });
      clearTimeout(commentFlashTimer);
      commentFlashTimer = setTimeout(() => {
        if (!destroyed) view.dispatch({ effects: flashComment.of(null) });
      }, COMMENT_FLASH_MS);
    };
    showPendingComment();
    const stopComments = pendingComments.subscribe(paneId, showPendingComment);
    // Edit › Find… (⌘F from the menu) names the focused pane.
    const stopFind = onUiRequest((request) => {
      if (request.type === "pane-search" && request.paneId === paneId) {
        onAsk?.("place");
        openSearchPanel(view);
      }
    });
    return () => {
      destroyed = true;
      clearTimeout(flashTimer);
      clearTimeout(commentFlashTimer);
      stopComments();
      stopMarks?.();
      stopBlame?.();
      stopWrap();
      showDiffRef.current = null;
      stopJumps();
      markClickedRef.current = null;
      useFileEditNav.getState().set(paneId, null);
      stopFind();
      stopLines();
      onDispose(file.write(view.state.doc), dirtyRef.current);
      viewRef.current = null;
      view.destroy();
    };
  });

  const host = <div ref={hostRef} className={styles.editor} data-testid="file-pane-editor" />;
  const runMenu = (kind: CodeNavKind) => {
    if (!menuWord) return;
    menuChoseRef.current = true;
    const view = viewRef.current;
    if (view) navigateRef.current?.(kind, menuWord, navSource(view));
  };

  return (
    <div className={styles.frame}>
      {onNavigate ? (
        <ContextMenu.Root
          onOpenChange={(open) => {
            if (open) menuChoseRef.current = false;
          }}
        >
          <ContextMenu.Trigger
            asChild
            // The phone only reads, and a long press there selects.
            disabled={readOnly}
            onContextMenu={(e) => {
              const view = viewRef.current;
              // A field in the editor (Find's, a comment's) holds no code: no menu there.
              const target = e.target as HTMLElement;
              if (!view || target.closest("input, textarea")) {
                e.preventDefault();
                return;
              }
              // Off the code (the gutter, a comment card): nothing to look up, nothing moves.
              if (!isCodeTarget(view, e.target)) {
                setMenuWord(null);
                return;
              }
              // As in VS Code: a right-click off the selection moves the cursor there.
              const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
              const { from, to } = view.state.selection.main;
              if (pos === null || (pos >= from && pos <= to)) {
                setMenuWord(identifierAtCursor(view.state));
                return;
              }
              view.dispatch({ selection: { anchor: pos } });
              setMenuWord(identifierUnder(view, e.clientX, e.clientY)?.word ?? null);
            }}
          >
            {host}
          </ContextMenu.Trigger>
          <ContextMenu.Portal>
            <ContextMenu.Content
              className={styles.contextMenu}
              data-testid="file-pane-editor-menu"
              onCloseAutoFocus={(e) => {
                // A run item hands the keyboard on itself (the file it opens, the Search view).
                e.preventDefault();
                if (!menuChoseRef.current) viewRef.current?.focus();
              }}
            >
              <ContextMenu.Item
                className={styles.contextMenuItem}
                data-testid="file-pane-editor-go-to-definition"
                disabled={menuWord === null}
                onSelect={() => runMenu("definition")}
              >
                <ArrowRightToLine size={14} />
                Go to Definition
                <span className={styles.contextMenuHint}>{NAV_KEYS.definition}</span>
              </ContextMenu.Item>
              <ContextMenu.Item
                className={styles.contextMenuItem}
                data-testid="file-pane-editor-find-usages"
                disabled={menuWord === null}
                onSelect={() => runMenu("usages")}
              >
                <TextSearch size={14} />
                Find Usages
                <span className={styles.contextMenuHint}>{NAV_KEYS.usages}</span>
              </ContextMenu.Item>
            </ContextMenu.Content>
          </ContextMenu.Portal>
        </ContextMenu.Root>
      ) : (
        host
      )}
      <MarkLane lane={lane} onPick={(mark) => markClickedRef.current?.(mark)} />
    </div>
  );
}

/** The menu items' keys: F12 and ⇧F12 (Shift+F12 off a Mac). */
const NAV_KEYS: Record<CodeNavKind, string> = {
  definition: formatCombo({ key: "F12", meta: false, ctrl: false, shift: false, alt: false }),
  usages: formatCombo({ key: "F12", meta: false, ctrl: false, shift: true, alt: false }),
};

function sameMarks(a: readonly LaneMark[], b: readonly LaneMark[]): boolean {
  return (
    a.length === b.length &&
    a.every((m, i) => m.from === b[i].from && m.to === b[i].to && m.kind === b[i].kind)
  );
}

const MARK_TITLES: Record<LaneMark["kind"], string> = {
  agent: "Changed",
  mine: "Unsaved",
};

/**
 * The 10px lane on the editor's right edge: a mark for each run of changed
 * lines, placed by its line in the whole file. Clicking one goes there.
 */
function MarkLane({ lane, onPick }: { lane: Lane; onPick: (mark: LaneMark) => void }) {
  return (
    <div className={styles.lane} data-testid="file-pane-mark-lane">
      {lane.marks.map((mark) => (
        <button
          key={`${mark.kind}:${mark.from}`}
          type="button"
          tabIndex={-1}
          className={`${styles.mark} ${styles[`mark_${mark.kind}`]}`}
          style={{
            top: `${((mark.from - 1) / lane.lines) * 100}%`,
            height: `max(4px, ${((mark.to - mark.from + 1) / lane.lines) * 100}%)`,
          }}
          title={`${MARK_TITLES[mark.kind]}: line ${mark.from}`}
          aria-label={`${MARK_TITLES[mark.kind]}: line ${mark.from}`}
          data-testid="file-pane-mark"
          data-kind={mark.kind}
          data-line={mark.from}
          // The editor keeps the keyboard.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(mark)}
        />
      ))}
    </div>
  );
}

/**
 * Put the cursor on `request`'s line (and column), centred, if it has one;
 * either way, give the editor the keyboard.
 */
function showLine(view: EditorView, { line, col }: LineRequest): void {
  if (line) {
    const doc = view.state.doc;
    const target = doc.line(Math.min(Math.max(line, 1), doc.lines));
    const pos = target.from + Math.min(Math.max((col ?? 1) - 1, 0), target.length);
    view.dispatch({
      selection: { anchor: pos },
      effects: EditorView.scrollIntoView(pos, { y: "center" }),
    });
  }
  view.focus();
}
