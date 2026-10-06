# Folio — Requirements

Status: pre-build. No code yet. Written 2026-10-05 from a Ghostty/Claude Code
readability session plus a review of the owner's 18 prior Claude Code sessions
(Sep 3 – Oct 4, 157 typed messages).

## 1. Who it's for

A **reader-first builder** who ships apps late at night in short bursts:

- Runs 2–4 Claude Code sessions in parallel, keeps them open for days
  (six sessions spanned 125–258 hours of wall clock).
- Steers with tiny prompts (median 38 chars: "push it", "do 2", "yeah");
  occasionally pastes long briefs (3–7K chars of App Store review text).
- Mostly *reads*: 1,594 Bash calls vs 131 Edits — the output is build, deploy
  and log text, not code. Assistant replies run to ~1,700 chars at p90.
- Works mostly 2pm–1am, peaking around 10pm. Usually full screen. Sometimes
  continues from a phone.
- Has repeatedly asked for shorter, plainer replies ("no fluff", "extremely
  simple language") and for text that reads "like a google doc".

## 2. Product shape

**A full reskin around an existing terminal engine — not a new terminal and
not a replacement Claude client.**

- A Mac app whose window chrome (tabs, sidebar, panels, tray) is entirely our
  own design.
- In the middle sits a proven, embedded terminal engine running stock
  `claude` unchanged. We never parse or redraw Claude Code's TUI.
- Claude Code **hooks** (and the statusline script) feed structured events to
  the app, which updates the skin: tab cards, progress, the reader panel, the
  task tray.
- Ghostty itself is *not* the host. No reliance on Ghostty's progress bar or
  tab-title escape codes.

Why this shape: terminals force every character into a same-width grid, so
serif type with natural spacing, a real line-length cap and prose indents are
impossible *inside* the terminal (verified in Ghostty 1.3.1 — Times New Roman
renders gappy; `adjust-cell-width` only narrows all cells). Moving reading out
to a typeset panel, and status into native chrome, sidesteps that limit while
keeping 100% of Claude Code's features.

## 2a. Folio plugin v0.1 (built 2026-10-05)

Claude Code's own plugin API (function hooks, `plugin/`) turned out to cover
much of this without a separate app. Running inside cmux, v0.1 delivers:

| Req | How |
|---|---|
| R2, R3 | Every reply is redrawn at an 88-column measure, centered, with first-line paragraph indents |
| R9 | Edit/Write results show a three-line card (For / Changed / Means) written by Haiku in the background; `/folio code` brings diffs back |
| R6 | Command output over 8 lines folds to its last line plus a count; `/folio logs` unfolds |
| S1, S2 | Status line and the cmux sidebar (`cmux set-status folio …`) show what Claude is doing now, then "Done · Ns · waiting for you" |
| I5 | The same message sent twice within 15 s is dropped once |
| R1 (v0.2) | `/folio reader` opens a cmux browser split beside the terminal showing the last reply typeset in Times New Roman (34em measure, first-line indents). The page is `~/.claude/folio/reader-<workspace>.html`, rewritten and reloaded after every reply |
| S4 (v0.2) | Claude's own task list (TodoWrite / TaskCreate / TaskUpdate) shows as a tray at the top of the reader page |
| S2 (v0.2) | The same task list drives the cmux sidebar progress bar: done/total, labelled with the task in hand; cleared when all are done |
| R7 (v0.3) | After a compaction, Haiku rewrites the 12–18K-char summary as a ≤180-word brief (Where things stand / Done / Next / Needs you). It sits at the top of the reader, open until the next prompt, then folded; a manual `/compact` opens the reader. `/folio brief` prints it. Kept beside the page as `reader-<workspace>-brief.md` |
| R8 (v0.4) | Slash-command output (where hook failures land, e.g. after `/compact`) is redrawn with each `<Event> [cmd] failed:` dump folded to one ⚠ line naming the event, script and reason; `/folio hooks` prints the last ones in full. Hook errors printed elsewhere in the transcript have no plugin render point yet |
| S3 (v0.5) | Ten minutes after a prompt with no new one, a "Since you left" box shows above the prompt and at the top of the reader: when you left, when Claude finished and after how many replies, files edited, task progress, the first sentence of the last reply. Goes on the next prompt or Dismiss. Saved to the plugin store as `away:<folder>:<session>` on every change; after a restart, `--continue` or `--resume`, the record whose last reply matches the conversation's is taken back (newest wins, kept 14 days) |
| I2 (v0.6) | A prompt over 1,000 chars or 15 lines draws as its first line, "▸ N more lines folded · 3.5K chars", and its last line (where a question after a paste sits); ctrl+o shows it whole. The model still gets all of it |
| I3 (v0.6) | Reply blocks over 300 chars or with code get dim "copy" / "copy code" buttons (click) in the terminal; the reader has "Copy reply" and a Copy button on each code block. Stock `/copy` also exists. No true single-key shortcut: plugin key chords only bind to existing engine actions |
| S4 (v0.7) | Background jobs (a Bash call with `backgroundTaskId`, an Agent launched async) list under "Background" in the reader with ◌ ✓ ✗ – marks and run time; a task notification (its prompt text or its row's `task`) ends one. A "Background: 2 running · 1 failed" pill in the cmux sidebar (red on a failure). Finished jobs stay 30 min |
| S1 (v0.7) | The cmux workspace description reads "project · branch · status", the status from the worktree's `.claude/session-state.md`; refreshed at start and after each turn. The `folio` pill is colored: green working, blue waiting, red stopped on an error |
| S5 (v0.7) | A permission question still open after 3 s, or any AskUserQuestion, turns the pill yellow "Needs you: …" and posts a cmux notification without a desktop banner (sidebar badge, pane ring); both clear once the call runs or is refused |
| I6 (v0.7) | Choice prompts are drawn with markdown marks taken out of questions, labels and descriptions (previews untouched), and the full question with each option's meaning shows typeset at the top of the reader while it waits |

Still open: S6 (deferred), I1 (partial: no inline images in a terminal plugin). Everything else is built. R1 no longer needs the separate app:
cmux's browser pane gives full CSS typography beside the terminal.

Findings from building v0.2:
- cmux custom sidebars (interpreted SwiftUI/JS) can't read files and only see
  cmux's own workspace data, and `.font(.system(design: .serif))` drew sans —
  so they can't be the reader. A browser pane can.
- cmux's own `todo` checklist belongs to the user (its CLI says agents must not
  write to it unasked), so the task tray lives in the reader page instead.
- Ghostty's `window-padding-x` applies to every pane: the old 330pt margins
  left ~1 column once a split opened. It is now 24pt; the plugin's 88-column
  reply cap does the measure instead.

## 3. Requirements

Legend: **[G]** = Ghostty already does this today, **[✗G]** = Ghostty can't.

### Reading
| # | Requirement | Ghostty | Evidence |
|---|---|---|---|
| R1 | Reader panel: each finished Claude reply shown typeset — serif (Times-like), natural letter spacing | ✗G | Times attempt failed on the cell grid |
| R2 | Hard line-length cap (~80–90 chars), centered, independent of window size | ✗G | Ghostty only fakes it with fixed padding tuned to one screen |
| R3 | Novel-style prose: first-line indents, paragraph spacing | ✗G | Today faked with em spaces via CLAUDE.md |
| R4 | Generous leading and margins, strong contrast, dark low-glare theme | G | Current Ghostty config |
| R5 | Calm UI: no blinking cursor, minimal motion | G | — |
| R6 | Long build/deploy/log output folds to its result, expandable | ✗G | 1,594 Bash calls |
| R7 | `/compact` summaries shown as a short readable document | ✗G | Summaries ran 12–18K chars |
| R8 | Hook errors and noise collapse to one line, expandable | ✗G | One 11K-char error dump |
| R9 | **Change cards instead of diffs.** Each edited file shows a plain-language card with what the file is for, what was added, removed or changed (name, inputs, outputs, side effects), and what it means (behaviour change, what could break, any action needed: migration, env var, redeploy, manual test). Group mechanical edits into one line. Raw diff is one click away, hidden by default. | ✗G (Claude Code always prints the diff; there's no setting to hide it) | "I don't really care what the actual code being changed is" |

### Juggling sessions
| # | Requirement | Ghostty | Evidence |
|---|---|---|---|
| S1 | Rich tab/sidebar cards: project, branch, 🟢/🟡/🔴/✅ status, one-line "currently doing…" | ✗G (title only) | 2–4 parallel sessions; custom `status` hook system |
| S2 | Live progress description updated by hooks as tools run | ✗G | — |
| S3 | "Since you left" marker per session | ✗G | Sessions left open for days |
| S4 | Background-task tray (running / done / failed) | ✗G | 53 background runs, 24 task notifications |
| S5 | "Needs you" flag + desktop notification | G (notifications) | Existing notify hook |
| S6 | Continue a session from the phone | ✗G | "I'm working via mobile" — defer; lean on Claude's own remote/web apps |

### Input and output
| # | Requirement | Ghostty | Evidence |
|---|---|---|---|
| I1 | Paste screenshots; see them inline | partial | 7 screenshots pasted |
| I2 | Long pastes fold into an expandable chip | ✗G | 3.5K / 7.2K pastes |
| I3 | One-key copy of a reply or code block | ✗G (copy-on-select only) | "copy it to my clipboard" |
| I4 | Clickable file paths that open in Finder / editor | G | "open them in finder" |
| I5 | Duplicate-send protection | ✗G | One message sent 4× |
| I6 | Clear, readable choice prompts (AskUserQuestion) | — | 12 prompts |

### Claude behaviour (outside the app, already configured)
- Short, plain replies under ~80 words, novel-style paragraphs —
  `~/.claude/CLAUDE.md`.
- Change summaries instead of code in final replies (the text half of R9) —
  `~/.claude/CLAUDE.md`. Folio's job is the visual half: hiding the diffs
  Claude Code still prints, and showing cards in their place.

## 4. Architecture sketch (not final)

```
┌──────────────────────── Folio window (our skin) ────────────────────────┐
│ Sidebar: session cards (S1–S3)      │  Reader panel (R1–R3, R7)          │
│                                     │  last reply, typeset               │
│ ┌─ embedded terminal engine ──────┐ │                                    │
│ │  stock `claude` TUI             │ │                                    │
│ └─────────────────────────────────┘ │  Task tray (S4)                    │
└─────────────────────────────────────────────────────────────────────────┘
        ▲ hook events (JSON)
        │
  Claude Code hooks: SessionStart · UserPromptSubmit · PreToolUse ·
  PostToolUse · Notification · Stop · SubagentStop · PreCompact
```

- **Session identity:** the app spawns each pane's shell with an env var
  (e.g. `FOLIO_PANE_ID`); hooks inherit it, so every event maps to a pane.
- **Transport:** hooks write JSON to a local Unix socket (fallback: append to
  a per-pane file the app watches). Must be fire-and-forget so a closed app
  never slows or breaks Claude Code.
- **Reader content:** the Stop hook passes `transcript_path`; the app reads the
  last assistant message from the transcript and renders its Markdown.
- **Install:** one hook script registered in `~/.claude/settings.json`; it
  no-ops when `FOLIO_PANE_ID` is unset, so plain terminals are unaffected.

## 5. Open decisions

1. **Terminal engine** (the "already designed terminal in the back") — see
   §5a for the full comparison. Leaning: **start from a cmux fork**, falling
   back to raw libghostty if the fork's licence or codebase doesn't fit.
2. **App stack:** native Swift/AppKit+SwiftUI (fits the owner's iOS skills)
   vs web-based (Tauri). Follows from decision 1.
3. **How much of S1/S2 comes from hooks vs the statusline JSON.**
4. **Mobile (S6):** confirm deferral to Claude's existing remote/web apps.

## 5a. Terminal engine comparison (researched 2026-10-05)

| | libghostty (raw) | cmux fork | SwiftTerm | xterm.js + Tauri |
|---|---|---|---|---|
| What it is | Ghostty's core as a C/Zig library; Metal rendering | Open-source native macOS agent terminal (Swift/AppKit) already built on libghostty | Pure-Swift VT emulator with AppKit/UIKit views | Web terminal (VS Code's) inside a web-view desktop app |
| Rendering quality / speed | Best — identical to Ghostty | Best (same core) | Good; CPU/Core Graphics, slower under heavy output | Good (WebGL addon); heavier memory |
| Reuses current Ghostty config | Possible | **Yes, reads it already** | No | No |
| Head start on requirements | None | **Large**: sidebar tabs with branch/dir, per-pane "needs you" ring, notifications from hooks (`cmux notify`), socket/CLI API | None | None |
| Embedding effort | High: Zig toolchain pinned to Ghostty's version, small but unstable C API (callback struct, ~65 action tags), Swift 6 concurrency friction | Low to start, but you inherit someone else's codebase and must track upstream | **Lowest** — Swift package, drop-in view | Low for terminal; Rust/JS app shell to learn |
| API stability | Not yet stable; changes between releases | Tied to cmux + libghostty churn | Stable | Stable |
| Reader panel / book typography (R1–R3) | SwiftUI/AttributedString — good | Same as libghostty | Same | **Easiest** — full CSS typography |
| Fits owner's skills (Swift/iOS) | Yes (plus some Zig build pain) | Yes | **Yes** | Partly (web yes, Rust no) |
| Native Mac feel | Yes | Yes | Yes | No |
| Main risk | Build/API churn eats time | GPL-3.0-or-later (fine for personal use; distributing a fork means open-sourcing it — the cmux *server* parts are BUSL), upstream divergence, cmux's design choices | Rendering speed during long build logs | Non-native feel, memory |

**Recommendation.** cmux already covers a large part of the "juggling
sessions" requirements (S1, S5, part of S2), runs on the best engine, and reads
the existing Ghostty config. Folio's real addition is the reading layer
(R1–R3, R6–R8) and the richer status (S2–S4). So:

1. **Try cmux as-is first** for a week — it may cover enough of S1/S5 that
   Folio becomes "cmux + a reader panel".
2. **Then fork it** (app is GPL-3.0-or-later — fine for personal use) and add the reader panel
   and task tray, rather than rebuilding the session chrome.
3. **Fallback:** if forking doesn't work out, build fresh on **SwiftTerm**
   for the fastest prototype, and swap to libghostty later if rendering
   speed under heavy log output becomes a problem.

Sources: [libghostty is coming](https://mitchellh.com/writing/libghostty-is-coming),
[cmux](https://github.com/manaflow-ai/cmux),
[embedding libghostty in Swift — six months of lessons](https://dev.to/yuu1ch13/what-it-takes-to-embed-libghostty-in-a-swift-app-six-months-of-lessons-1m64),
[SwiftTerm](https://swiftpackageregistry.com/migueldeicaza/SwiftTerm).

## 6. Out of scope (for now)

- Writing a terminal emulator.
- Re-implementing Claude Code (no Agent SDK client) — stock `claude` only.
- Proportional fonts *inside* the terminal grid.
