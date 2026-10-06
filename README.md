# Folio

A reading-first Mac skin for Claude Code: our own window chrome — session
cards, live progress, a task tray and a typeset reader panel — wrapped around
an existing embedded terminal engine that runs stock `claude`. Claude Code
hooks drive the skin.

Status: **v0.2 plugin** — `plugin/` is a Claude Code plugin (function hooks)
covering the requirements a terminal can meet; the separate app is not built.

- Requirements, architecture sketch and open decisions: [`spec/requirements.md`](spec/requirements.md)
- Plugin: [`plugin/`](plugin/) — `claude plugin validate plugin` · `claude plugin test plugin`
- Load it in any session: `claude --plugin-dir ~/Desktop/codingProjects/Folio/plugin`
- In cmux, `/folio reader` opens the serif reader beside the terminal
