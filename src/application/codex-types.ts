export type Mode = "split" | "single";
export type Intent = "discuss" | "implement";
export type Target = {
  plan: string;
  actor: string;
  mode: Mode;
  intent: Intent;
  stage?: string;
  linkId?: string;
  newChat?: boolean;
};
export type Preview = {
  permissions?: "desktop-current";
  requestId: string;
  digest: string;
  revision: string;
  text: string;
  claim: boolean;
  copyOnly: boolean;
  branch: string;
  head: string;
  target: Target;
};
export type Confirm = { requestId: string; digest: string };
export type Phase =
  | "reserved"
  | "claiming"
  | "creating"
  | "opening"
  | "sending"
  | "queued"
  | "accepted"
  | "running"
  | "answered"
  | "completed"
  | "failed"
  | "interrupted"
  | "unknown"
  | "dismissed";
export type View = {
  requestId: string;
  linkId?: string;
  phase: Phase;
  updatedAt: string;
  stale: boolean;
  reason?: string;
  excerpt?: string;
  dismissDigest?: string;
};
export type Result<T> = { status: "READY"; value: T } | { status: "BLOCKED" | "UNKNOWN"; reasons: string[] };

export type Thread = {
  id: string;
  cwd: string;
  status: { type: "idle" | "active" | "notLoaded" | "systemError" };
};
export type Capabilities = {
  permissions?: "desktop-current";
  profileHash: string;
  canOpen: boolean;
  canDiscuss: boolean;
  canImplement: boolean;
  canPlan?: boolean;
  reasons: string[];
};
type Page<T> = { data: T[]; nextCursor: string | null };
type Submission = { id: string; clientUserMessageId: string };
type Turn = {
  id: string;
  status: "completed" | "interrupted" | "failed" | "inProgress";
  completedAt: number | null;
};
type Item =
  | { type: "userMessage"; clientId: string | null }
  | { type: "agentMessage"; text: string; phase: "commentary" | "partial_answer" | "final_answer" | null }
  | { type: "other" };
export interface Desktop {
  /** Имя доверенной команды в PATH или путь к CLI этой установки. Поддерживает codex check REQUEST_ID --json с теми же адаптерами. */
  checkCommand?: string;
  /** Доверенная команда в PATH либо локальный CLI этой установки с поддержкой planning. */
  planningCommand?: string;
  probe(): Promise<Capabilities>;
  create(name: string, intent: Intent): Promise<Thread>;
  read(threadId: string): Promise<Thread>;
  open(threadId: string): Promise<void>;
  /** Проверка без изменения чата, доступная до и после его открытия. */
  confirmIntent?(threadId: string, intent: Intent): Promise<boolean>;
  enqueue(threadId: string, clientUserMessageId: string, text: string): Promise<{ queueId: string }>;
  /** Одно подтверждение доставки в очереди или истории. Выполнение задания проверяется отдельно. */
  lookup?(threadId: string, operationId: string): Promise<
    {status:"READY";queueId:string} | {status:"READY";turnId:string} | {status:"UNKNOWN"|"BLOCKED"}
  >;
  queue(threadId: string, cursor?: string): Promise<Page<Submission>>;
  /** От новых ходов к старым, в том числе между страницами. */
  turns(threadId: string, cursor?: string): Promise<Page<Turn>>;
  items(threadId: string, turnId: string, cursor?: string): Promise<Page<{ turnId: string; item: Item }>>;
  close?(): void;
}

export type ChatGroup = {
  mode: Mode;
  generation: number;
  links: {
    linkId: string;
    role: "main" | "stage";
    stage?: string;
    state: "current" | "history";
    canOpen: boolean;
    planning?: true;
    requests: (View & { intent: Intent; stage?: string; revision: string })[];
  }[];
};

export interface Codex {
  capabilities(): Promise<Result<Omit<Capabilities, "profileHash">>>;
  preview(target: Omit<Target,"actor"> & { actor?: string }): Promise<Result<Preview>>;
  send(input: Confirm & { acceptDesktopPermissions?: true }): Promise<Result<View>>;
  reconcile(input: { plan: string; actor?: string; requestId: string }): Promise<Result<{ recorded: boolean }>>;
  open(linkId: string): Promise<Result<{ opened: boolean }>>;
  history(plan: string, actor?: string): Promise<Result<ChatGroup[]>>;
  refresh(requestId: string, includeExcerpt?: boolean): Promise<Result<View>>;
  check(requestId: string): Promise<Result<{ plan: string; stage: string; revision: string; actor: string }>>;
  dismiss(input: Confirm): Promise<Result<View>>;
}
