export const MODES = ["supervised", "auto", "full"] as const;
export type Mode = (typeof MODES)[number];
export const isMode = (value: unknown): value is Mode => MODES.includes(value as Mode);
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

export const SETTING_KEYS = ["workspace", "model", "memory"] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

export interface Store {
  getSetting(key: SettingKey): string | undefined;
  setSetting(key: SettingKey, value: string): void;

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

export type Ask = { id: string; threadId: string; bot: string; tool: string; input: unknown; toolKind: ToolKind };

export type AskAnswer = { decision: "allow" | "allow_chat" | "deny"; note?: string };

export type RoutineInfo = { id: string; description: string; enabled: boolean };

export type RoutineHost = {
  routines(): RoutineInfo[];
  setRoutine(id: string, enabled: boolean): void;
  runRoutine(id: string): void;
  wake(): void;
};

export type ModelInfo = { id: string; name: string };

export type SettingsInfo = { workspace: string; model: string; memory: string; stateDir: string; models: ModelInfo[] };

export type SettingsHost = {
  settings(): SettingsInfo;
  setSetting(key: SettingKey, value: string): SettingsInfo;
};

export type ControlEvent = { type: string; threadId: string; [field: string]: unknown };

export interface ControlHost extends RoutineHost, SettingsHost {
  store: Store;
  requireModel(): void;
  stop(threadId: string): void;
  remove(threadId: string): void;
  answer(id: string, answer: AskAnswer): void;
  asks(): Ask[];
  running(): { threadId: string; botId: string; run: number }[];
  bots(): BotInfo[];
  send(input: {
    threadId: string;
    author: Author;
    text: string;
    wake?: boolean;
    from?: { threadId: string; botId: string };
  }): { message: Message; started: boolean };
  subscribe(listener: (event: ControlEvent) => void): () => void;
}
