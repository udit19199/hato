# Security

## 1. What we protect

| Asset | Worst case |
|---|---|
| The user's files: workspace, memory repo, state files | Changed by injected text so a bot keeps doing harm later |
| Model keys and MCP credentials | Stolen and used elsewhere |
| The Mac | A bot command deletes files or installs something |
| Message content | Read by another local program |

## 2. Trust boundaries

```
untrusted content (web results, tool output, files a bot reads, MCP results)
        │
        ▼
      model ── tool calls ──► the tool_call gate (kind, mode, never-list) ──► tools and files
        ▲                                      │
        │                                      ▼
   context blocks built by the core        ask → client → user
```

- **The model is untrusted.** Every effect passes the gate in code ([permissions.md](permissions.md), [`core/src/permissions.ts`](../../core/src/permissions.ts)). No prompt decides a permission.
- **The socket is the only door to the core.** `<state>/control.sock`, mode 0600, no network port. Clients are local programs the user runs. The stdio path exists only when the core is the child of the SwiftUI app.
- **Workspace files are the user's**, not the core's. The core reads and watches them.

## 3. Prompt injection

The design does not depend on the model resisting injection. What limits the harm:

1. A run with nobody watching refuses every call that would ask (permissions.md §5).
2. In a `shared` thread the memory and state sections are not built and private files cannot be read (context.md §6).
3. Every line of a run's prompt is labelled with its author (`author: text`), so text from a tool or another thread arrives under its own label.
4. The never-list blocks the state folder, `~/.ssh` and `~/Library/Keychains` in every mode.

There is no warning system beyond this: no proposals, no `from_untrusted_content` flags, no undo list (D16).

## 4. File and shell access

- A bot's file tools run with the workspace as their working folder. The never-list stops `~/.ssh`, `~/Library/Keychains` and the state folder. **The core does not block the workspace itself:** a bot with `write` or `edit`, in a mode that allows it, can change bot files, skills, routines and `mcp.json`. Give a bot only the tools it needs in `hato.tools`, and use `supervised` or `auto` on threads where that matters.
- `bash` is a pi built-in. A bot gets it when `hato.tools` lists it, or by default when the bot file has no `hato.tools` key. It runs as the user with no sandbox. The never-list blocks obvious destruction by command text; a command built to get around it will. Treat a bot with `bash` as having the user's account (permissions.md §6).
- In a shared thread `bash` is always refused.

## 5. Secrets

- Model keys and MCP credentials are read by the core from the models and auth files given at start (`--models`, `--auth`), and from `.agents/mcp.json` for MCP servers. They are not copied into the store.
- The store is mode 0600 in a state folder mode 0700. Message text and tool arguments are stored; keys are not.
- The core's stderr carries operational lines (`[server] …`), not message text.

## 6. Data leaving the machine

Only to:

- The model provider the user chose, including the model's built-in web search. That is the only web access a bot has.
- MCP servers the user lists in `.agents/mcp.json`.
- The memory repo's remote, if it is a git repo with one, on each memory write.

No telemetry, no crash upload, no update check.
