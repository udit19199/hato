# Product

Hato is an open-source app for custom bots. Each user runs their own copy with their own model provider; there is no Hato server or account.

- **Bots are files.** Each bot is `.agents/bots/<bot>.md` in the user's workspace, with skills in `.agents/skills/`. Other agent tools can read the same files.
- **Threads stay separate.** A bot in three chats runs as three separate contexts. It keeps its open work and lasting facts across all of them, so nothing is forgotten and nothing leaks between chats.
- **Groups and hand-offs.** A chat can hold several bots; bots pass work to each other.
- **Routines.** Bots run on a schedule, with the window closed.
- **Access modes.** Each chat is Supervised, Auto or Full access, like a coding agent's permission mode.
- **Open memory.** Memory is a folder of Markdown files in the Agent Memory Repo format, shared with the user's other agent tools.
- **Bots run the app.** A bot can read, message and start other chats.
- **Any model.** Any pi provider; Relay is one option.
- **The first version is the app, the bots and the agent loop.** Mail, calendar and iMessage are not in it.

Design: `docs/architecture/` (system) and `docs/DESIGN.md` (screens).
