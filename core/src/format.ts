import type { Author, BotInfo, Message, SearchHit, Thread } from "./domain.ts";

export const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function authorName(author: Author): string {
  return author.kind === "bot" ? author.botId : author.kind;
}

export function messageLine(message: Message): string {
  return `[${authorName(message.author)}] ${message.text}`;
}

export function formatBots(bots: BotInfo[]): string {
  if (bots.length === 0) return "No bots.";
  return bots.map((bot) => (bot.description ? `${bot.id} — ${bot.description}` : bot.id)).join("\n");
}

export function formatThreads(threads: Thread[]): string {
  if (threads.length === 0) return "No threads.";
  return threads
    .map((thread) => `${thread.id} · ${thread.title} · members: ${thread.members.join(", ")} · last activity: ${thread.lastActivityAt}`)
    .join("\n");
}

export function formatSearch(hits: SearchHit[]): string {
  if (hits.length === 0) return "No messages found.";
  return hits
    .map((hit) => `${hit.threadTitle} (${hit.threadId}) · ${hit.createdAt} · ${authorName(hit.author)} · ${hit.messageId}\n${hit.snippet}`)
    .join("\n\n");
}
