# Folio

A plugin that makes Claude Code comfortable to read. Replies get a sensible line length
and paragraph indents, code diffs become short plain-language cards, long logs fold away,
and a reader pane shows the last reply in a proper serif typeface beside the terminal.

It runs on Claude Code's own plugin hooks, so Claude Code itself is unchanged.

## Install

You need [Claude Code](https://claude.com/claude-code). In any session, type:

```
/plugin marketplace add voltage-egatlov/Folio
/plugin install folio@folio
```

Then restart Claude Code. To remove it, type `/plugin uninstall folio@folio`.

The reader pane, sidebar status and progress bar also need [cmux](https://cmux.com), a Mac
terminal. Everything else works in any terminal.

## Use it

| Command | What it does |
|---|---|
| `/folio reader` | Opens the serif reader beside the terminal (cmux only) |
| `/folio code` | Shows code diffs again instead of the plain-language cards |
| `/folio logs` | Unfolds long command output |
| `/folio brief` | Prints the short summary made after a compaction |
| `/folio hooks` | Shows the last hook errors in full |

The change cards and compaction briefs are written by Claude Haiku in the background, so
they use a little of your Claude usage.

## Work on it

```sh
git clone https://github.com/voltage-egatlov/Folio.git
claude --plugin-dir Folio/plugin
```

Check it with `claude plugin validate plugin` and `claude plugin test plugin`. The full list
of what it does and why is in [`spec/requirements.md`](spec/requirements.md).
