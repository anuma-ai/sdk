import type { Database } from "@nozbe/watermelondb";
import { v7 as uuidv7 } from "uuid";

import type {
  LlmapiChatCompletionTool,
  LlmapiMessage,
  LlmapiResponseReasoning,
  LlmapiResponseResponse,
  LlmapiThinkingOptions,
  LlmapiToolCallEvent,
} from "../../../client";
import { isAttachedFilesText } from "../../chat/fileContext";
import type { PromptPreProcessor } from "../../chat/preProcessor";
import type { RunHooks } from "../../chat/runHooks";
import {
  type ApiResponse,
  getAnswerSummary,
  getCostMicroUsd,
  getCreditsExhausted,
  getCreditsUsed,
} from "../../chat/useChat/strategies/types";
import type { StreamSmoothingConfig } from "../../chat/useChat/StreamSmoother";
import type { AnswerSource } from "../../chat/useChat/types";
import type { ServerToolCallEvent, ToolCallArgumentsDeltaEvent } from "../../chat/useChat/utils";
import type { ChatJson } from "../../chatStore/types";
import type { MemoryStore } from "../../memory/store/types";
import type { NerDetector } from "../../pii/ner";
import type { PiiMatch, PiiRedactor } from "../../pii/redactor";
import type { FileProcessor } from "../../processors/types";
import type { ChatBackendFactory } from "../../storage/ChatBackend";
import type { DeferLoadingConfig, ServerTool, ToolsCacheBackend } from "../../tools";

/**
 * Function type for dynamic server tools filtering based on prompt embeddings.
 * Receives the prompt embedding(s) and all available tools, returns tool names to include.
 *
 * @param embeddings - Single embedding or array of embeddings (for chunked messages)
 * @param tools - All available server tools with embeddings
 * @returns Array of tool names to include
 */
export type ServerToolsFilterFn = (
  embeddings: number[] | number[][],
  tools: ServerTool[]
) => string[];

/**
 * Server tools filter: static list of names or dynamic function.
 * - string[]: Static list of tool names to include
 * - ServerToolsFilterFn: Dynamic filter based on prompt embeddings
 */
export type ServerToolsFilter = string[] | ServerToolsFilterFn;

/**
 * Function type for dynamic client tools filtering based on prompt embeddings.
 * Receives the prompt embedding(s) (or null for short messages where no embedding
 * was generated) and all client tools, returns tool names to include.
 *
 * @param embeddings - Single embedding, array of embeddings, or null (short message)
 * @param tools - All client tools passed to sendMessage
 * @returns Array of tool names to include
 */
export type ClientToolsFilterFn = (
  embeddings: number[] | number[][] | null,
  tools: LlmapiChatCompletionTool[]
) => string[];

export type ChatRole = "user" | "assistant" | "system";

/**
 * Feedback type for message like/dislike.
 * - 'like': User liked the response (thumbs up)
 * - 'dislike': User disliked the response (thumbs down)
 * - null/undefined: No feedback given
 */
export type MessageFeedback = "like" | "dislike" | null;

/**
 * Provenance for a row that needs handling the content cannot justify. Set at
 * write time by whoever produced or repaired the row; a union so further kinds
 * can be added without another column.
 *
 * Read it as an enum, never as a boolean. The values do NOT share a meaning:
 * `tool_result` marks a synthetic row that is both unindexed and hidden, while
 * `chunks_discarded` marks an ordinary typed message that is unindexed and still
 * rendered. Any predicate that collapses this to "has an origin" hides real
 * messages (see `isToolResultsRow`).
 *
 * - `tool_result`: the hidden `[Tool Execution Results]` row built from a
 *   turn's auto-executed tool results. Skipped by the embedding sweep (see
 *   `memoryEngine/embeddings`) AND hidden from the transcript.
 * - `message`: an ordinary message with an index after explicit repair.
 * - `chunks_discarded`: an ordinary, still-rendered message whose chunk vectors
 *   were built over `enc:v3:` ciphertext (sdk#864) and have been discarded
 *   rather than re-embedded at the user's own expense (client#5618). Skipped by
 *   the embedding sweep so nothing re-embeds it, but NOT hidden — only
 *   `tool_result` hides a row, and `isToolResultsRow` is what draws that line.
 * - undefined/null: a normal message, or any row written before v44.
 *
 * Stored in the plaintext `origin` column — never encrypted. The deferred
 * embedding sweep that has to honour it runs without wallet context, so an
 * encrypted flag would be unreadable exactly where it matters and the skip
 * would fail open.
 */
export type MessageOrigin = "tool_result" | "chunks_discarded" | "message";

/** Why an Anuma 1:1 turn exists: a daily intro or a reply to the user. */
export type AnumaTurnOrigin = "intro" | "reply";

/** One Anuma 1:1 turn: 1-3 ordered bubbles sealed inside the message payload. */
export interface AnumaTurn {
  turnId: string;
  bubbles?: string[];
  origin?: AnumaTurnOrigin;
}

/**
 * Metadata for files attached to messages.
 *
 * Note the distinction between `url` and `sourceUrl`:
 * - `url`: Content URL that gets sent to the AI as part of the message (e.g., data URIs for user uploads)
 * - `sourceUrl`: Original external URL for locally-cached files (for lookup only, never sent to AI)
 */
export interface FileMetadata {
  /** Unique identifier for the file (used as OPFS key for cached files) */
  id: string;
  /** Display name of the file */
  name: string;
  /** MIME type (e.g., "image/png") */
  type: string;
  /** File size in bytes */
  size: number;
  /**
   * Content URL to include when sending this message to the AI.
   * When present, this URL is added as an `image_url` content part.
   * Typically used for user-uploaded files (data URIs) that should be sent with the message.
   *
   * NOT used for MCP-cached files - those use `sourceUrl` for lookup and render from OPFS.
   */
  url?: string;
  /**
   * Original external URL for files downloaded and cached locally (e.g., from MCP R2).
   * Used purely for URL→OPFS mapping to enable fallback when the source returns 404.
   *
   * This is metadata for local lookup only - it is NOT sent to the AI or rendered directly.
   * The file content is served from OPFS using the `id` field.
   */
  sourceUrl?: string;
}

/** Points a message's local file (`FileMetadata.id` or a `fileIds` media id) at its encrypted copy in vault, so any device can fetch it. */
export interface VaultAttachmentRef {
  attachmentId: string;
  fileId: string;
  name: string;
  type: string;
  size: number;
}

export interface ChatCompletionUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  costMicroUsd?: number;
  creditsUsed?: number;
  /** Per-step out-of-credits marker (ai-portal #1146): true when the run ended
   *  via the mid-loop wrap-up. Passed through like creditsUsed (not summed) so
   *  it reaches message.usage for the out-of-credits UX. */
  creditsExhausted?: boolean;
  answerSummary?: StoredAnswerSummary;
}

/** Stored form of the portal's answer summary, with `durationMs` summed across tool-loop rounds. */
export interface StoredAnswerSummary {
  durationMs: number;
  /** Number of distinct server tools that returned ok, not cited pages; show `StoredMessage.sources` for a citation count. */
  sourceCount: number;
  sources: AnswerSource[];
}

export interface SearchSource {
  title?: string;
  url?: string;
  snippet?: string;
  date?: string;
}

/** Options for paginated message reads ({@link getMessagesPageOp}). */
export interface GetMessagesPageOptions {
  /**
   * Upper-bound cursor. Without `boundaryExcludeUniqueIds` it is EXCLUSIVE:
   * only messages with `messageId < beforeMessageId` are returned. Omit to
   * fetch the newest page (the conversation tail).
   */
  beforeMessageId?: number;
  /**
   * uniqueIds of the rows the caller already holds AT the `beforeMessageId`
   * boundary. `message_id` is not guaranteed unique in legacy data (ids were
   * assigned count-based, so a mid-thread delete let the next create reuse a
   * freed id) — with an exclusive cursor, an unseen row sharing the boundary
   * id would be silently skipped by every page. When this is provided, the
   * boundary id is fetched INCLUSIVELY and these known rows are filtered
   * out, so a duplicated boundary row is returned exactly once.
   */
  boundaryExcludeUniqueIds?: string[];
  /**
   * Maximum rows to return — the NEWEST `limit` rows of the matching range.
   * Must be a positive integer: non-positive or non-finite values yield an
   * EMPTY page (never an unbounded read — SQLite treats `LIMIT -1` as "no
   * limit"), and fractional values are floored.
   */
  limit: number;
}

/** Options for keyset-paginated conversation-list reads ({@link getConversationsPageOp}). */
export interface GetConversationsPageOptions {
  /**
   * Upper-bound `created_at` cursor (epoch ms). Without
   * `boundaryExcludeUniqueIds` it is EXCLUSIVE: only conversations with
   * `createdAt < before` are returned. Omit to fetch the newest page.
   */
  before?: number;
  /**
   * uniqueIds of the rows the caller already holds AT the `before` boundary.
   * `created_at` is NOT unique (a bulk restore/import writes many rows with the
   * same timestamp) — with an exclusive cursor, an unseen row sharing the
   * boundary timestamp would be silently skipped by every page. When provided,
   * the boundary timestamp is fetched INCLUSIVELY and these known rows are
   * filtered out, so a boundary-timestamp row is returned exactly once. Mirrors
   * {@link GetMessagesPageOptions.boundaryExcludeUniqueIds}.
   */
  boundaryExcludeUniqueIds?: string[];
  /**
   * Maximum rows to return — the NEWEST `limit` rows of the matching range.
   * Defaults to 200. A non-positive or non-finite value yields an EMPTY page
   * (never an unbounded read — SQLite treats `LIMIT -1` as "no limit");
   * fractional values are floored.
   */
  limit?: number;
}

/**
 * Lightweight, mostly-undecrypted projection of a message row. Contains just
 * enough for consumers to build the conversation's branch tree (parent/child
 * structure) without paying the decrypt + embedding-parse cost of a full
 * {@link StoredMessage} read.
 *
 * `content` is populated (decrypted) ONLY for user-role rows whose parent is
 * also a user-role row — the regeneration artifacts that branch logic must
 * classify by content prefix. All other rows leave `content` undefined.
 */
export interface MessageSkeleton {
  uniqueId: string;
  messageId: number;
  conversationId: string;
  role: ChatRole;
  createdAt: Date;
  parentMessageId?: string;
  model?: string;
  /** See interface docs — only set for user rows with a user-role parent. */
  content?: string;
}

export interface StoredMessage {
  uniqueId: string;
  messageId: number;
  conversationId: string;
  role: ChatRole;
  content: string;
  model?: string;
  /** Image generation model used for this message (e.g., "nano-banana-flash") */
  imageModel?: string;
  /** @deprecated Use fileIds with media table instead */
  files?: FileMetadata[];
  /** Array of media_id references for direct lookup in media table */
  fileIds?: string[];
  vaultAttachments?: VaultAttachmentRef[];
  createdAt: Date;
  updatedAt: Date;
  vector?: number[];
  embeddingModel?: string;
  /** Chunks of this message with individual embeddings for fine-grained search */
  chunks?: MessageChunk[];
  usage?: ChatCompletionUsage;
  sources?: SearchSource[];
  responseDuration?: number;
  wasStopped?: boolean;
  /** If set, indicates the message failed with this error */
  error?: string;
  thoughtProcess?: ActivityPhase[];
  /** Reasoning/thinking content from models that support extended thinking */
  thinking?: string;
  /** Parent message ID for branching (edit/regenerate). Null for root messages. */
  parentMessageId?: string;
  /** User feedback: 'like', 'dislike', or null for no feedback */
  feedback?: MessageFeedback;
  /** Tool call events from the backend response (for reconstructing tool call history) */
  toolCallEvents?: LlmapiToolCallEvent[];
  /** Provenance for synthetic rows; undefined for typed messages and pre-v44 rows */
  origin?: MessageOrigin;
  /** Anuma 1:1 turn fields; only vault chat backends store them. */
  anuma?: AnumaTurn;
  /**
   * Set when `content` could not be decrypted on read (#561).
   * The `content` field still holds the original ciphertext — never a
   * `[Decryption Failed]` placeholder — so a later unlock can recover.
   * - `key_missing`: no key for this field's `enc:vN:` version in the store
   * - `auth_mismatch`: a key was present but AES-GCM auth failed (wrong key)
   * - `invalid_payload`: malformed ciphertext envelope
   */
  decryptionStatus?: "key_missing" | "auth_mismatch" | "invalid_payload";
}

export interface ActivityPhase {
  id: string;
  label: string;
  timestamp: number;
  status: "pending" | "active" | "completed";
  data?: unknown[];
}

export interface StoredConversation {
  uniqueId: string;
  conversationId: string;
  title: string;
  /** Optional project ID this conversation belongs to */
  projectId?: string;
  createdAt: Date;
  updatedAt: Date;
  isDeleted: boolean;
  /** When the conversation was pinned to the top of the list; null/unset = not pinned.
   * `null` (not `undefined`) at runtime for unpinned rows — mirrors the model field. */
  pinnedAt?: Date | null;
  /** Per-conversation app state kept with the conversation in vault, keyed by the app; absent on local storage. */
  context?: { [key: string]: ChatJson };
}

/**
 * Lazy variant of {@link StoredConversation}.
 *
 * Identical to `StoredConversation` except `title` is replaced with
 * `encryptedTitle` — the raw value as persisted in WatermelonDB. The
 * caller is responsible for decrypting the title when (and only when)
 * the row is actually rendered, typically via `decryptConversationTitle`
 * inside an IntersectionObserver callback or a virtualized list.
 *
 * For users with thousands of conversations this means plaintext titles
 * for the off-screen rows never enter client RAM.
 *
 * The string in `encryptedTitle` may also be plaintext (legacy/unencrypted
 * conversations); `decryptConversationTitle` handles both transparently.
 */
export interface LazyStoredConversation extends Omit<StoredConversation, "title"> {
  /**
   * Raw stored title — either ciphertext (`enc:v3:...`) or plaintext for
   * legacy rows. Pass to `decryptConversationTitle(encryptedTitle, address)`
   * when the row needs to be rendered.
   */
  encryptedTitle: string;
}

export interface StoredMessageWithSimilarity extends StoredMessage {
  similarity: number;
}

/**
 * Cached conversation summary for progressive history summarization.
 *
 * Instead of sending all conversation history verbatim on every message,
 * older messages are progressively summarized into a compact text.
 * This reduces input tokens by 50-70% for long conversations.
 */
export interface StoredConversationSummary {
  /** WatermelonDB record ID */
  uniqueId: string;
  /** Conversation this summary belongs to */
  conversationId: string;
  /** The progressive summary text */
  summary: string;
  /** uniqueId of the last message included in the summary */
  summarizedUpTo: string;
  /** Approximate token count of the summary (chars / 4) */
  tokenCount: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * A chunk of a message with its own embedding for fine-grained search
 */
export interface MessageChunk {
  /**
   * The chunk text — IN MEMORY ONLY. Not persisted (sdk#880).
   *
   * `chunkText` covers a message end to end with a 50-character overlap, so the
   * chunk set of any message over 400 characters reconstructs the whole thing.
   * Storing it put a fully readable copy of the message next to its own
   * ciphertext `content` on devices with at-rest encryption enabled.
   *
   * `updateMessageChunksOp` now strips this before writing and readers rebuild
   * the snippet from {@link startOffset}/{@link endOffset} against the message's
   * own (decrypted) `content` — so the text exists exactly once, under the
   * protection `content` already has. Encrypting the column instead was
   * rejected: the client reads this column raw and `JSON.parse`s it in four
   * places, each swallowing the throw and silently scoring 0.
   *
   * Optional because rows written before that change still carry it, and
   * readers prefer a stored value when present. It is populated in memory by
   * `chunkText()` and on the way out of a search.
   */
  text?: string;
  /**
   * Embedding vector for this chunk.
   *
   * Read it through `decodeChunkVector` rather than passing it straight to a
   * numeric call site. This stays `number[]` only while the writer still emits
   * JSON arrays; it widens to `number[] | string` in the release that flips the
   * writer to base64 float32 (sdk#862), and that widening is the whole reason
   * that release is a major. Readers already accept both, so code written
   * against the decoder today needs no change when it happens — code written
   * against the raw array degrades silently, because a string handed to
   * `Float32Array.from` yields one NaN per character rather than an error.
   */
  vector: number[];
  /** Character offset where this chunk starts in the original message */
  startOffset: number;
  /** Character offset where this chunk ends in the original message */
  endOffset: number;
}

/**
 * Search result from chunk-based search
 */
export interface ChunkSearchResult {
  /** The matching chunk text */
  chunkText: string;
  /** The full message containing this chunk */
  message: StoredMessage;
  /** Similarity score of the chunk */
  similarity: number;
}

/**
 * File metadata with conversation context for file browsing.
 * Extends FileMetadata with information about where the file was used.
 */
export interface StoredFileWithContext extends FileMetadata {
  /** ID of the conversation where this file was attached */
  conversationId: string;
  /** Timestamp when the file was stored (from the message) */
  createdAt: Date;
  /** Role of the message that contains this file */
  messageRole: ChatRole;
}

export interface CreateMessageOptions {
  conversationId: string;
  role: ChatRole;
  content: string;
  model?: string;
  /** Image generation model used for this message */
  imageModel?: string;
  /** @deprecated Use fileIds with media table instead */
  files?: FileMetadata[];
  /** Array of media_id references for direct lookup in media table */
  fileIds?: string[];
  vaultAttachments?: VaultAttachmentRef[];
  usage?: ChatCompletionUsage;
  sources?: SearchSource[];
  responseDuration?: number;
  vector?: number[];
  embeddingModel?: string;
  wasStopped?: boolean;
  /** If set, indicates the message failed with this error */
  error?: string;
  thoughtProcess?: ActivityPhase[];
  /** Reasoning/thinking content from models that support extended thinking */
  thinking?: string;
  /** Parent message ID for branching (edit/regenerate). */
  parentMessageId?: string;
  /** Tool call events from the backend response (for reconstructing tool call history) */
  toolCallEvents?: LlmapiToolCallEvent[];
  /** Provenance for synthetic rows; set by the producer, never by user input */
  origin?: MessageOrigin;
  /** Anuma 1:1 turn fields; only vault chat backends store them. */
  anuma?: AnumaTurn;
  /**
   * Optional pre-generated unique ID for this message.
   * When provided, used as the WatermelonDB record ID instead of auto-generating one.
   * Consumers can pre-allocate this ID before streaming starts so the in-flight
   * placeholder and the eventually-persisted message share the same React key,
   * eliminating the unmount/remount flash when streaming completes.
   */
  uniqueId?: string;
}

export interface CreateConversationOptions {
  conversationId?: string;
  title?: string;
  /** Optional project ID to associate this conversation with */
  projectId?: string;
}

export interface UpdateMessageOptions {
  content?: string;
  model?: string;
  /** Image generation model used for this message */
  imageModel?: string;
  /** @deprecated Use fileIds with media table instead */
  files?: FileMetadata[];
  /** Array of media_id references for direct lookup in media table */
  fileIds?: string[];
  usage?: ChatCompletionUsage;
  sources?: SearchSource[];
  responseDuration?: number;
  vector?: number[];
  embeddingModel?: string;
  wasStopped?: boolean;
  error?: string | null;
  thoughtProcess?: ActivityPhase[];
  /** Reasoning/thinking content from models that support extended thinking */
  thinking?: string | null;
  /** User feedback: 'like', 'dislike', or null for no feedback */
  feedback?: MessageFeedback | null;
  /** Tool call events from the backend response (for reconstructing tool call history) */
  toolCallEvents?: LlmapiToolCallEvent[];
}

/**
 * Base options for useChatStorage hook
 * @inline
 */
export interface BaseUseChatStorageOptions {
  /** Run lifecycle hooks for telemetry and tracing, for example from `createMetricsHooks` */
  hooks?: RunHooks | RunHooks[];
  /** WatermelonDB database instance for storing conversations and messages */
  database: Database;
  /** Route memory operations through this store; `null` disables memory access while `undefined` uses the local vault. Folders are unsupported. With `piiRedaction` on, build the store with `embeddingOptions.maskInput` or its memory calls throw. */
  memoryStore?: MemoryStore | null;
  /** Builds the chat storage backend (default: this `database`); keep it stable across renders, since a new factory rebuilds the backend and every callback. */
  chatBackend?: ChatBackendFactory;
  /** ID of an existing conversation to load and continue */
  conversationId?: string;
  /** Automatically create a new conversation if none is set (default: true) */
  autoCreateConversation?: boolean;
  /** Title for auto-created conversations (default: "New conversation") */
  defaultConversationTitle?: string;
  /** Function to retrieve the auth token for API requests */
  getToken?: () => Promise<string | null>;
  /** Base URL for the chat API endpoint */
  baseUrl?: string;
  /** Callback invoked with each streamed response chunk */
  onData?: (chunk: string) => void;
  /** Callback invoked when thinking/reasoning content is received (from `<think>` tags or API reasoning) */
  onThinking?: (chunk: string) => void;
  /** Callback invoked when the response completes successfully */
  onFinish?: (response: LlmapiResponseResponse) => void;
  /** Callback invoked when an error occurs during the request */
  onError?: (error: Error) => void;
  /**
   * Callback invoked when a server-side tool (MCP) is called during streaming.
   * Use this to show activity indicators like "Searching..." in the UI.
   */
  onServerToolCall?: (toolCall: ServerToolCallEvent) => void;
  /**
   * Called with partial tool call arguments as they stream in.
   * Use for live preview of artifacts (HTML, slides) being generated.
   */
  onToolCallArgumentsDelta?: (event: ToolCallArgumentsDeltaEvent) => void;
  /**
   * File preprocessors to use for automatic text extraction.
   * - undefined (default): Use all built-in processors (PDF, Excel, Word)
   * - null or []: Disable preprocessing
   * - FileProcessor[]: Use specific processors
   */
  fileProcessors?: FileProcessor[] | null;
  /**
   * Options for file preprocessing behavior
   */
  fileProcessingOptions?: {
    /** Whether to keep original file attachments (default: true) */
    keepOriginalFiles?: boolean;
    /** Max file size to process in bytes (default: 10MB) */
    maxFileSizeBytes?: number;
    /** Callback for progress updates */
    onProgress?: (current: number, total: number, fileName: string) => void;
    /** Callback for errors (non-fatal) */
    onError?: (fileName: string, error: Error) => void;
  };
  /** Configuration for the server tools cache and tool selection. */
  serverTools?: {
    /** Cache expiration time in milliseconds (default: 86400000 = 1 day) */
    cacheExpirationMs?: number;
    /**
     * Opt-in defer-loading (Phase 3). OFF by default → tools are sent exactly as today. When
     * `enabled`, the full server catalog is emitted every turn in a deterministic, byte-stable order
     * (`[tool-search] → [hot] → [deferred, name-sorted]`) with `defer_loading:true` on non-hot tools and
     * an Anthropic tool-search tool prepended, so the leading `tools` prefix stays cacheable. See
     * {@link DeferLoadingConfig}.
     */
    deferLoading?: DeferLoadingConfig;
    /** Cache backend; defaults to localStorage with a memory fallback on platforms without localStorage. */
    cache?: ToolsCacheBackend;
  };
  /**
   * Automatically generate embeddings for messages after saving.
   * Enables semantic search over past conversations via searchMessages().
   * @default true
   */
  autoEmbedMessages?: boolean;
  /**
   * Embedding model to use when autoEmbedMessages is enabled.
   * @default DEFAULT_API_EMBEDDING_MODEL
   */
  embeddingModel?: string;
  /**
   * Minimum content length required to generate embeddings.
   * Messages shorter than this are skipped as they provide limited semantic value.
   * @default 10
   */
  minContentLength?: number;
  /**
   * R2 domain for identifying MCP-generated image URLs.
   * When set, enables OPFS caching of generated images.
   * Defaults to the hardcoded MCP_R2_DOMAIN from clientConfig.
   */
  mcpR2Domain?: string;
  /**
   * Tool names whose persisted results must never be replayed to the model.
   *
   * A turn's auto-executed tool results are stored as a synthetic
   * `[Tool Execution Results]` row and, on a replayed send, folded back onto the
   * assistant turn they belong to — that is what lets a follow-up question about a
   * tool's output work after a reload. Name a tool here when its payload exists for
   * the RENDERER rather than the model: a display card can carry data the model was
   * deliberately never given (People Nearby's card holds third parties' snapped
   * coordinates, which the search result strips), and replaying it would hand that
   * data straight back.
   *
   * Hook-level rather than per-send on purpose: an exclusion that has to be
   * remembered at every call site is one bad send away from leaking.
   */
  toolResultsHistoryExclude?: string[];
  /**
   * Fold persisted `[Tool Execution Results]` rows onto the assistant turn that produced them
   * when replaying stored history, instead of dropping them.
   *
   * **Defaults to `false`, and that default is deliberate.** Folding is the better behaviour —
   * it is what lets a follow-up about a tool's output work after a reload — but it moves the
   * payload from a `role: "user"` row onto an `assistant` row. Any consumer that scrubs these
   * rows by checking `role === "user"` plus the content prefix (which is how both apps did it
   * before this option existed) stops catching them the moment folding turns on, and starts
   * replaying whatever the row held. Opting in is therefore a statement that the caller has
   * checked its own filters and set {@link toolResultsHistoryExclude} for any payload that must
   * not reach the model.
   *
   * With it off, rows are dropped from the replayed history rather than sent verbatim. Verbatim
   * would put two consecutive `user` turns on the wire, and the model answers the previous turn
   * instead of the new prompt.
   */
  foldToolResultsInHistory?: boolean;
  /**
   * Pre-processors run after the last user message is received but before
   * the first LLM request. Each receives the prompt text and a shared
   * embedding (computed once per request) and may return messages to
   * enrich the conversation. Forwarded to the underlying `useChat` hook.
   * See `createWebSearchPreProcessor`, `createCryptoPricePreProcessor`,
   * `createStockPricePreProcessor`, `createWeatherPreProcessor`, or write
   * a custom one matching `PromptPreProcessor`.
   */
  preProcessors?: PromptPreProcessor[];
  /** Output pacing forwarded to useChat. Set false when the UI batches streamed updates. */
  smoothing?: StreamSmoothingConfig | boolean;
  /**
   * Enable best-effort, client-side PII obfuscation (NOT a compliance
   * guarantee). Outbound message text is scanned for personally identifiable
   * information and replaced with tagged placeholders before reaching the LLM
   * provider; responses are de-anonymized automatically. Embedding inputs and
   * the summarization prompt are redacted too. Regex-based detection does not
   * cover names, non-text content, or tool-call arguments.
   *
   * - `true`: one redactor is shared per conversation
   * - `PiiRedactor` instance: bring your own (tune via constructor options)
   */
  piiRedaction?: boolean | PiiRedactor;
  /**
   * Called with the PII matches found whenever outbound messages are redacted.
   * Only fired when `piiRedaction` is active and at least one match was found.
   */
  onPiiRedacted?: (matches: PiiMatch[]) => void;
  /**
   * Optional on-device NER detector for *unstructured* PII (names, locations,
   * organizations) that regex can't catch. When supplied AND `piiRedaction` is
   * active, the conversation redactor merges its spans into the outbound
   * message redaction (chat-send path only). Supply e.g.
   * `createTransformersNerDetector()` from `@anuma/sdk/pii/transformers` on web.
   * Ignored when `piiRedaction` is off. See {@link NerDetector}.
   */
  nerDetector?: NerDetector;
}

/**
 * Base arguments for sending a message with automatic storage.
 *
 * These arguments control both the AI request and how the message
 * is persisted to the local database.
 * @inline
 */
export interface BaseSendMessageWithStorageArgs {
  /**
   * The message array to send to the AI.
   *
   * Uses the modern array format that supports multimodal content (text, images, files).
   * The last user message in this array will be extracted and stored in the database.
   *
   * When `includeHistory` is true (default), conversation history is prepended.
   * When `includeHistory` is false, only these messages are sent.
   *
   * @example
   * ```ts
   * // Simple usage
   * sendMessage({
   *   messages: [
   *     { role: "user", content: [{ type: "text", text: "Hello!" }] }
   *   ]
   * })
   *
   * // With system prompt and history disabled
   * sendMessage({
   *   messages: [
   *     { role: "system", content: [{ type: "text", text: "You are helpful" }] },
   *     { role: "user", content: [{ type: "text", text: "Question" }] },
   *   ],
   *   includeHistory: false
   * })
   *
   * // With images
   * sendMessage({
   *   messages: [
   *     { role: "user", content: [
   *       { type: "text", text: "What's in this image?" },
   *       { type: "image_url", image_url: { url: "data:image/png;base64,..." } }
   *     ]}
   *   ]
   * })
   * ```
   */
  messages: LlmapiMessage[];

  /**
   * The model identifier to use for this request (e.g., "fireworks/accounts/fireworks/models/kimi-k2p5").
   * If not specified, uses the default model configured on the server.
   */
  model?: string;

  /**
   * Skip all storage operations (conversation, messages, embeddings, media).
   * Use this for one-off tasks like title generation where you don't want
   * to pollute the database with utility messages.
   *
   * When true:
   * - No conversation is created or required
   * - Messages are not stored in the database
   * - No embeddings are generated
   * - No media/files are processed for storage
   * - Result will not include userMessage or assistantMessage
   *
   * @default false
   *
   * @example
   * ```ts
   * // Generate a title without storing anything
   * const { data } = await sendMessage({
   *   messages: [{ role: "user", content: [{ type: "text", text: "Generate a title for: ..." }] }],
   *   skipStorage: true,
   *   includeHistory: false,
   * });
   * ```
   */
  skipStorage?: boolean;

  /**
   * Whether to automatically include previous messages from the conversation as context.
   * When true, fetches stored messages and prepends them to the request.
   * Ignored if `messages` is provided.
   * @default true
   */
  includeHistory?: boolean;

  /**
   * Maximum number of historical messages to include when `includeHistory` is true.
   * Only the most recent N messages are included to manage context window size.
   * @default 50
   */
  maxHistoryMessages?: number;

  /**
   * Enable progressive summarization of conversation history.
   *
   * When enabled, older messages are summarized into a compact text using a cheap
   * model, while recent messages are kept verbatim. This reduces input tokens by
   * 50-70% for long conversations.
   *
   * Requires `includeHistory` to be true (default). When `includeHistory` is false
   * or `summarizeHistory` is false, all history is sent verbatim (current behavior).
   *
   * @default false
   */
  summarizeHistory?: boolean;

  /**
   * Token threshold for conversation history before summarization triggers.
   *
   * When the total token count of the cached summary + unsummarized messages
   * exceeds this value, older messages are summarized to fit within the budget.
   *
   * How to choose a value:
   * - Lower (2000-3000): aggressive summarization, lowest cost, less verbatim context.
   * - Default (4000): balanced — keeps history under ~$0.01/message at typical pricing
   *   ($2.50/1M tokens). Triggers for most conversations after 5-10 turns.
   * - Higher (8000-16000): less frequent summarization, more context, higher cost.
   *   Good for code review or legal conversations needing precise recall.
   *
   * The fixed overhead (system prompt + tools + memory ≈ 3,500 tokens) is NOT
   * included — it is additive. Total input ≈ overhead + threshold + current message.
   *
   * @default 4000
   */
  summaryTokenThreshold?: number;

  /**
   * Minimum number of recent messages to always keep verbatim (never summarized).
   * Ensures the LLM always has immediate conversational context.
   * Even if these messages exceed the token threshold, they are kept.
   *
   * @default 4 (2 user-assistant turns)
   */
  summaryMinWindowMessages?: number;

  /**
   * Model to use for generating conversation summaries.
   * Should be a cheap, fast model since summarization is a straightforward task.
   *
   * @default 'cerebras/qwen-3-235b-a22b-instruct-2507' ($0.60/1M input tokens)
   */
  summaryModel?: string;

  /**
   * File attachments to include with the message (images, documents, etc.).
   * Files with image MIME types and URLs are sent as image content parts.
   * File metadata is stored with the message (URLs are stripped if they're data URIs).
   */
  files?: FileMetadata[];

  /**
   * Override the text content persisted for the user message, instead of
   * extracting it from the last user turn of `messages`.
   *
   * The wire payload (`messages`) and the stored/displayed/embedded user
   * message are normally the same text — the last user turn's joined text is
   * both sent and persisted. When the caller injects per-request context into
   * that turn for the model (e.g. recalled memory or a precise timestamp), the
   * wire needs the context but storage must NOT: otherwise the injected labels
   * are persisted, shown in the user's bubble, and re-fed as history every turn.
   *
   * Set this to the user's actual text so the wire keeps the injected context
   * while the persisted user content reflects only what the user typed. This
   * drives everything derived from the stored user text: the DB row, the chat
   * bubble, the stored message embedding, the embedding reused for
   * server/client tool selection (so tool filtering keys off the typed text,
   * not the injected context), AND the prompt and embedding handed to
   * `preProcessors`. Files are still taken from `files` (or
   * extracted) independently of this override.
   *
   * Pass `undefined` to fall back to extracting the last user turn's text (the
   * prior behavior); an empty string is a real override that persists empty
   * user content (matching a textless turn), NOT a request to fall back.
   */
  storedUserContent?: string;

  /**
   * Optional embedding cache, shared with the caller.
   *
   * Every send that needs tool selection embeds the user text once (see
   * `storedUserContent`). A caller that ALSO needs that vector — to rank tools itself, say, or to
   * hand a server a prompt-aware shortlist — otherwise pays for a second, identical embedding of
   * the same text in the same turn. Pass a `Map` here and into your own
   * `generateEmbedding`/`generateEmbeddings` call and whichever runs first fills it; the other is a
   * cache hit, so the turn embeds once.
   *
   * Keyed on the text **as passed in** (before `maskInput` is applied to the request body), prefixed
   * with a marker for this send's masking decision — `"r:"` raw, `"m:"` masked — so a mismatched
   * masking decision cannot silently serve the wrong vector: masked and unmasked occupy different
   * entries. `generateEmbedding`'s own contract is unchanged; it still keys on the text alone, and
   * the prefixing is a view this send wraps around the `Map` you hand it.
   *
   * WHICH MEANS SHARING TAKES ONE MORE STEP, and skipping it costs you the dedupe silently: pass
   * the plain `Map` here, and wrap it with `maskScopedEmbeddingCache(map, masked)` for your OWN
   * `generateEmbedding` call, so both sides look under the same key. Hand the raw `Map` to both and
   * your call writes `"hello"` while this one reads `"r:hello"` — no hit, and the second embedding
   * you were trying to avoid still happens.
   *
   * **Long messages are not deduped.** Past `DEFAULT_CHUNK_SIZE` (400 chars) the send embeds one
   * vector per chunk and keys each entry on its chunk text, so a caller that embedded the whole
   * prompt in one call finds nothing and both sides still pay. Making that hit would mean the caller
   * reproducing the SDK's chunking, which is a worse contract than admitting the gap: short prompts
   * — the overwhelming majority — dedupe, long ones do not.
   *
   * Omit it and nothing changes: every send embeds independently, exactly as before.
   */
  embeddingCache?: Map<string, Float32Array>;

  /**
   * Per-request callback invoked with each streamed response chunk.
   * Overrides the hook-level `onData` callback for this request only.
   * Use this to update UI as the response streams in.
   */
  onData?: (chunk: string) => void;

  /**
   * Additional context from memory/RAG system to include in the request.
   * Typically contains retrieved relevant information from past conversations.
   */
  memoryContext?: string;

  /**
   * Additional context from search results to include in the request.
   * Typically contains relevant information from web or document searches.
   */
  searchContext?: string;

  /**
   * Additional context from preprocessed file attachments.
   * Contains extracted text from Excel, Word, PDF, and other document files.
   * Injected as a system message so it's available throughout the conversation.
   */
  fileContext?: string;

  /**
   * Search sources to attach to the stored message for citation/reference.
   * Note: Sources are also automatically extracted from tool_call_events in the response.
   */
  sources?: SearchSource[];

  /**
   * Activity phases for tracking the request lifecycle in the UI.
   * Each phase represents a step like "Searching", "Thinking", "Generating".
   * The final phase is automatically marked as completed when stored.
   *
   * Note: If you need activity phases that are added during streaming (e.g., server tool calls),
   * use `getThoughtProcess` callback instead, which captures phases AFTER streaming completes.
   */
  thoughtProcess?: ActivityPhase[];

  /**
   * Callback to get activity phases AFTER streaming completes.
   * Use this instead of `thoughtProcess` when phases are added dynamically during streaming
   * (e.g., via server tool call events like "Searching...", "Generating image...").
   *
   * If both `thoughtProcess` and `getThoughtProcess` are provided, `getThoughtProcess` takes precedence.
   */
  getThoughtProcess?: () => ActivityPhase[];

  /**
   * Controls randomness in the response (0.0 to 2.0).
   * Lower values make output more deterministic, higher values more creative.
   */
  temperature?: number;

  /**
   * Maximum number of tokens to generate in the response.
   * Use this to limit response length and control costs.
   */
  maxOutputTokens?: number;

  /**
   * Client-side tools with optional executors.
   * These tools run in the browser/app and can have JavaScript executor functions.
   */
  clientTools?: LlmapiChatCompletionTool[];

  /**
   * Server-side tools to include from /api/v1/tools.
   * - undefined: Include all server-side tools (default)
   * - string[]: Include only tools with these names
   * - []: Include no server-side tools
   * - function: Dynamic filter that receives prompt embedding(s) and all tools,
   *   returns tool names to include. Useful for semantic tool matching.
   *
   * @example
   * // Include only specific server tools
   * serverTools: ["anuma_create_image", "perplexity_search"]
   *
   * // Disable server tools for this request
   * serverTools: []
   *
   * // Semantic tool matching based on prompt
   * serverTools: (embeddings, tools) => {
   *   const matches = findMatchingTools(embeddings, tools, { limit: 5 });
   *   return matches.map(m => m.tool.name);
   * }
   */
  serverTools?: ServerToolsFilter;

  /**
   * Server-tool names to add to this send's selection even when `serverTools` or
   * `deferLoading.excludeTools` would drop them. Only names in the catalog are added, nothing is
   * added when `serverTools` is `[]`, and with defer-loading on they are sent non-deferred.
   */
  includeServerTools?: readonly string[];

  /**
   * Dynamic filter for client-side tools based on prompt embeddings.
   * Receives the prompt embedding(s) (or null for short messages) and all client tools,
   * returns tool names to include. Tools not in the returned list are excluded from the request.
   *
   * @example
   * clientToolsFilter: (embeddings, tools) => {
   *   if (!embeddings) return []; // Short message — no client tools
   *   const matches = findMatchingTools(embeddings, pseudoServerTools);
   *   return matches.map(m => m.tool.name);
   * }
   */
  clientToolsFilter?: ClientToolsFilterFn;

  /**
   * Controls which tool the model should use:
   * - "auto": Model decides whether to use a tool (default)
   * - "any": Model must use one of the provided tools
   * - "none": Model cannot use any tools
   * - "required": Model must use a tool
   * - Specific tool name: Model must use that specific tool
   */
  toolChoice?: string;

  /**
   * Maximum number of tool execution rounds before forcing the model to respond with text.
   * After this many rounds, `toolChoice` is set to `"none"` on the next continuation,
   * so the model produces a text answer using whatever tool results it has gathered.
   * @default 3
   */
  maxToolRounds?: number;

  /**
   * Reasoning configuration for o-series and other reasoning models.
   * Controls reasoning effort level and whether to include reasoning summary.
   */
  reasoning?: LlmapiResponseReasoning;

  /**
   * Extended thinking configuration for Anthropic models (Claude).
   * Enables the model to think through complex problems step by step
   * before generating the final response.
   */
  thinking?: LlmapiThinkingOptions;

  /** User-selected image generation model for server-side enforcement. */
  imageModel?: string;

  /**
   * Per-request callback for thinking/reasoning chunks.
   * Called with delta chunks as the model "thinks" through a problem.
   * Use this to display thinking progress in the UI.
   */
  onThinking?: (chunk: string) => void;

  /** Parent message ID for branching (edit/regenerate). Sets on the user message. */
  parentMessageId?: string;

  /**
   * Pre-generated unique ID for the assistant response message.
   * When provided, the persisted assistant message will use this ID instead of
   * an auto-generated one. This lets the consumer show an in-flight streaming
   * placeholder under the same React key, avoiding an unmount/remount flash
   * when streaming completes and the message is loaded from the database.
   */
  assistantUniqueId?: string;
}

export interface BaseSendMessageSuccessResult {
  data: ApiResponse;
  error: null;
  userMessage: StoredMessage;
  assistantMessage: StoredMessage;
  /** Results from tools the SDK auto-executed this turn (e.g. display tools). */
  autoExecutedToolResults?: { name: string; result: unknown }[];
  /**
   * The synthetic `[Tool Execution Results]` row those results were persisted as.
   *
   * Returned so a caller can key its transient overlay on the id the SDK actually wrote instead of
   * deriving one and hoping the two agree — that guesswork is what mobile's per-card persist
   * workarounds existed to do (#5519). Absent when the turn executed no tools, or when the row write
   * failed (non-fatal: the assistant reply is already stored).
   */
  toolResultsMessage?: StoredMessage;
}

export interface BaseSendMessageSkippedResult {
  data: ApiResponse;
  error: null;
  userMessage?: undefined;
  assistantMessage?: undefined;
  autoExecutedToolResults?: { name: string; result: unknown }[];
  /** Indicates this was a skipStorage request - no messages were persisted */
  skipped: true;
}

export interface BaseSendMessageErrorResult {
  data: null;
  error: string;
  userMessage?: StoredMessage;
  assistantMessage?: undefined;
}

export type BaseSendMessageWithStorageResult =
  | BaseSendMessageSuccessResult
  | BaseSendMessageSkippedResult
  | BaseSendMessageErrorResult;

export interface BaseUseChatStorageResult {
  isLoading: boolean;
  stop: () => void;
  conversationId: string | null;
  setConversationId: (id: string | null) => void;
  createConversation: (options?: CreateConversationOptions) => Promise<StoredConversation>;
  getConversation: (id: string) => Promise<StoredConversation | null>;
  getConversations: () => Promise<StoredConversation[]>;
  updateConversationTitle: (id: string, title: string) => Promise<boolean>;
  updateConversationPinned: (id: string, pinned: boolean) => Promise<boolean>;
  deleteConversation: (id: string) => Promise<boolean>;
  getMessages: (conversationId: string) => Promise<StoredMessage[]>;
  /**
   * Paginated display read: the newest `limit` messages (optionally below
   * `beforeMessageId`), ascending, with embedding columns skipped.
   */
  getMessagesPage: (
    conversationId: string,
    options: GetMessagesPageOptions
  ) => Promise<StoredMessage[]>;
  /** Whole-thread branch-tree skeleton — no field decryption. */
  getMessageSkeletons: (conversationId: string) => Promise<MessageSkeleton[]>;
  /** Total message count for a conversation. */
  getMessageCount: (conversationId: string) => Promise<number>;
}

export function generateConversationId(): string {
  return `conv_${uuidv7()}`;
}

/**
 * Convert a chat/responses API response's usage into the stored shape.
 *
 * Token counts come straight from `usage`. The cost/credit fields differ by
 * API — Chat Completions nests them under `portal`, the Responses API keeps
 * them in `usage` — but that precedence rule lives in exactly one place
 * (`getCostMicroUsd` / `getCreditsUsed`), which this function defers to rather
 * than re-implementing. Pass the whole response; `null`/`undefined` yields
 * `undefined`.
 */
export function convertUsageToStored(
  response?: ApiResponse | null
): ChatCompletionUsage | undefined {
  if (!response) return undefined;
  const usage = response.usage;
  const costMicroUsd = getCostMicroUsd(response);
  const creditsUsed = getCreditsUsed(response);
  const creditsExhausted = getCreditsExhausted(response);
  const answerSummary = getAnswerSummary(response);
  if (
    !usage &&
    costMicroUsd === undefined &&
    creditsUsed === undefined &&
    creditsExhausted === undefined &&
    !answerSummary
  ) {
    return undefined;
  }
  return {
    promptTokens: usage?.prompt_tokens,
    completionTokens: usage?.completion_tokens,
    totalTokens: usage?.total_tokens,
    costMicroUsd,
    creditsUsed,
    ...(creditsExhausted !== undefined && { creditsExhausted }),
    ...(answerSummary && {
      answerSummary: {
        durationMs: answerSummary.duration_ms,
        sourceCount: answerSummary.source_count,
        sources: answerSummary.sources,
      },
    }),
  };
}

/**
 * Marks the last phase in a thought process as completed.
 * Used when storing messages to finalize the activity tracking state.
 */
export function finalizeThoughtProcess(
  thoughtProcess?: ActivityPhase[]
): ActivityPhase[] | undefined {
  if (!thoughtProcess?.length) return thoughtProcess;
  return thoughtProcess.map((phase, idx) =>
    idx === thoughtProcess.length - 1 ? { ...phase, status: "completed" as const } : phase
  );
}

/**
 * Result of extracting user message content from a messages array.
 */
interface ExtractedUserMessage {
  /** The extracted text content */
  content: string;
  /** File metadata extracted from image_url parts */
  files?: FileMetadata[];
}

/**
 * Resolve the user text to persist/embed for a send.
 *
 * Single source of truth for the `storedUserContent` override contract: when a
 * caller passes `storedUserContent`, that text is used for the DB row, the
 * stored embedding, and the tool-selection embedding — so injected wire context
 * (e.g. recalled memory, a precise timestamp) stays out of storage/history while
 * remaining in the wire `messages`. When `storedUserContent` is `undefined`, we
 * fall back to the extracted last-user text (prior behavior). An empty string is
 * a real override (persists empty content), NOT a fallback request — hence `??`,
 * not `||`.
 *
 * @param storedUserContent - Caller override, or undefined to fall back
 * @param extractedContent - The last-user text extracted from `messages`
 */
export function resolveStoredUserContent(
  storedUserContent: string | undefined,
  extractedContent: string
): string {
  return storedUserContent ?? extractedContent;
}

/**
 * Extracts the text content and files from the last user message in a messages array.
 * Used for storing the user's message when `content` is not provided.
 *
 * @param messages - The messages array to extract from
 * @returns The extracted content and files, or null if no user message found
 */
export function extractUserMessageFromMessages(
  messages?: LlmapiMessage[]
): ExtractedUserMessage | null {
  if (!messages || messages.length === 0) {
    return null;
  }

  const userMessages = messages.filter((m) => m.role === "user");
  const lastUserMessage = userMessages[userMessages.length - 1];

  if (!lastUserMessage || !lastUserMessage.content) {
    return null;
  }

  const textParts: string[] = [];
  const files: FileMetadata[] = [];

  for (const part of lastUserMessage.content) {
    if (part.type === "text" && part.text && !isAttachedFilesText(part.text)) {
      textParts.push(part.text);
    } else if (part.type === "image_url" && part.image_url?.url) {
      files.push({
        id: `img_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
        name: "image",
        type: "image/unknown",
        size: 0,
        url: part.image_url.url,
      });
    } else if (part.type === "input_file" && part.file) {
      const fileUrl = part.file.file_url || part.file.file_data;
      if (fileUrl) {
        files.push({
          id:
            part.file.file_id || `file_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
          name: part.file.filename || "file",
          type: "application/octet-stream",
          size: 0,
          url: fileUrl,
        });
      }
    }
  }

  const content = textParts.join("\n");

  return {
    content,
    files: files.length > 0 ? files : undefined,
  };
}
