export type Mode = "supervised" | "auto" | "full";
export type ToolKind = "read" | "edit" | "act";
export type ThreadKind = "direct" | "group" | "routine" | "task";
export type Audience = "private" | "shared";

export type Author = { kind: "user" } | { kind: "bot"; botId: string } | { kind: "system" };

export type MessageKind = "chat" | "handoff" | "handoff_result" | "routine_prompt" | "episode_break";

export type Thread = {
  id: string;
  kind: ThreadKind;
  title: string;
  audience: Audience;
  mode: Mode;
  members: string[];
  parentThreadId: string | null;
  routineId: string | null;
  lastSeq: number;
  lastActivityAt: string;
  createdAt: string;
};

export type Episode = {
  id: string;
  threadId: string;
  n: number;
  openedAt: string;
  closedAt: string | null;
  carryOver: string | null;
};

export type Message = {
  id: string;
  threadId: string;
  seq: number;
  episodeId: string;
  author: Author;
  kind: MessageKind;
  text: string;
  createdAt: string;
};

export type SearchHit = {
  messageId: string;
  threadId: string;
  threadTitle: string;
  author: Author;
  createdAt: string;
  snippet: string;
};

export type RoutineOutcome = "ran" | "failed" | "skipped_overlap" | "missed";

export interface Store {
  createThread(input: {
    id?: string;
    kind: ThreadKind;
    title: string;
    members: string[];
    audience?: Audience;
    mode?: Mode;
    parentThreadId?: string;
    routineId?: string;
  }): Thread;
  thread(id: string): Thread | undefined;
  listThreads(filter?: { query?: string; memberBot?: string }): Thread[];
  setMembers(threadId: string, members: string[]): Thread;
  setMode(threadId: string, mode: Mode): Thread;
  setTitle(threadId: string, title: string): Thread;
  deleteThread(threadId: string): void;

  openEpisode(threadId: string): Episode;
  newEpisode(threadId: string, carryOver?: string): Episode;

  addMessage(input: { threadId: string; author: Author; text: string; kind?: MessageKind }): Message;
  history(threadId: string, page?: { beforeSeq?: number; limit?: number }): Message[];
  readAround(threadId: string, at?: { aroundMessageId?: string; limit?: number }): Message[];
  search(input: { query: string; limit?: number; memberBot?: string; audience?: Audience }): SearchHit[];

  routineEnabled(routineId: string): boolean;
  setRoutineEnabled(routineId: string, enabled: boolean): void;
  claimRoutineSlot(routineId: string, scheduledFor: string): boolean;
  finishRoutineSlot(routineId: string, scheduledFor: string, outcome: RoutineOutcome): void;
  lastRoutineSlot(routineId: string): string | undefined;

  close(): void;
}

export type BotInfo = { id: string; description: string };

export type ControlEvent = { type: string; threadId: string; [field: string]: unknown };

export interface ControlHost {
  store: Store;
  bots(): BotInfo[];
  send(input: {
    threadId: string;
    author: Author;
    text: string;
    wake?: boolean;
    from?: { threadId: string; botId: string };
  }): Message;
  subscribe(listener: (event: ControlEvent) => void): () => void;
}
