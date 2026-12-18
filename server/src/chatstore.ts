import { appendFile, mkdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import type { ChatConversation, ChatMessage, ThinkView } from "../../shared/types.ts";

function cloneThink(think: ThinkView): ThinkView {
  return {
    ...think,
    criteria: [...think.criteria],
    steps: think.steps.map((step) => ({ ...step })),
  };
}

function cloneMessage(message: ChatMessage): ChatMessage {
  return {
    ...message,
    ...(message.files ? { files: [...message.files] } : {}),
    ...(message.think ? { think: cloneThink(message.think) } : {}),
  };
}

function cloneConversation(conversation: ChatConversation): ChatConversation {
  return {
    ...conversation,
    messages: conversation.messages.map(cloneMessage),
  };
}

/**
 * Older chats stored the build folder only on their messages. Promote the
 * latest folder-tagged message so those conversations stay project-scoped
 * instead of leaking into general chats.
 */
function withFolderScope(conversation: ChatConversation): ChatConversation {
  if (conversation.folder) return conversation;
  for (let index = conversation.messages.length - 1; index >= 0; index -= 1) {
    const folder = conversation.messages[index]?.folder;
    if (folder) return { ...conversation, folder };
  }
  return conversation;
}

function validMessage(value: unknown): value is ChatMessage {
  const message = value as ChatMessage;
  return (
    !!message &&
    typeof message.id === "string" &&
    (message.role === "user" || message.role === "assistant") &&
    typeof message.text === "string" &&
    typeof message.at === "number"
  );
}

function validConversation(value: unknown): value is ChatConversation {
  const conversation = value as ChatConversation;
  return (
    !!conversation &&
    typeof conversation.id === "string" &&
    typeof conversation.title === "string" &&
    typeof conversation.createdAt === "number" &&
    typeof conversation.updatedAt === "number" &&
    Array.isArray(conversation.messages) &&
    conversation.messages.every(validMessage)
  );
}

/**
 * Local, append-only chat history. Every change appends a full snapshot of
 * the affected conversation to archive/chats.jsonl; replay keeps the last
 * snapshot per conversation id. Nothing leaves this PC.
 */
export class ChatStore {
  private queue: Promise<void> = Promise.resolve();
  private ready: Promise<void>;

  constructor(readonly filePath: string) {
    this.ready = mkdir(dirname(filePath), { recursive: true }).then(() => undefined);
  }

  async load(): Promise<ChatConversation[]> {
    await this.ready;
    if (!existsSync(this.filePath)) return [];

    const latest = new Map<string, ChatConversation>();
    try {
      const raw = await readFile(this.filePath, "utf8");
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line);
          if (!validConversation(parsed)) continue;
          latest.set(parsed.id, withFolderScope(cloneConversation(parsed)));
        } catch {
          // A torn trailing line from a hard shutdown is skipped.
        }
      }
    } catch {
      // Unreadable history starts empty; new messages still append.
    }

    return [...latest.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** Queue a durable snapshot of one conversation. Never rejects. */
  save(conversation: ChatConversation): Promise<void> {
    const line = `${JSON.stringify(cloneConversation(conversation))}\n`;
    this.queue = this.queue
      .then(() => this.ready)
      .then(() => appendFile(this.filePath, line, "utf8"))
      .catch(() => undefined);
    return this.queue;
  }

  async flush(): Promise<void> {
    await this.queue;
  }
}
