import type { EntityInput } from "../../db/entities/operations.js";
import type { StoredEntity } from "../../db/entities/types.js";
import type { MemoriesNeedingTopicExtraction } from "../../db/memoryVault/operations.js";
import type {
  CreateVaultMemoryOptions,
  StoredVaultMemory,
  UpdateVaultMemoryOptions,
  VaultMemoryProjection,
  VaultMemoryVisibility,
} from "../../db/memoryVault/types.js";
import type { CreateDecaySweeperOptions, DecaySweeper } from "../decayWorker.js";
import type { TopicExtractionRunResult, TopicExtractOptions } from "../topicExtract.js";
import type {
  RecallFactSource,
  RecallOptions,
  RecallResult,
  RetainOptions,
  RetainResult,
} from "../types.js";

/**
 * Read filter for {@link MemoryStore.list}. Same semantics as the vault read
 * ops: every non-visible state (deleted, archived, quarantined, superseded) is
 * hidden by default and has its own opt-in flag.
 * @public
 */
export interface MemoryListOptions {
  scopes?: string[];
  /** Only memories updated after this instant (results then sort by `updatedAt`). */
  since?: Date;
  limit?: number;
  /** Restrict to these ids. Absent or foreign ids are dropped, never an error. */
  memoryIds?: string[];
  factTypes?: string[];
  /** People Nearby visibility filter; a legacy NULL column reads as "private". */
  visibility?: VaultMemoryVisibility[];
  /** Memory Graph "forgotten" nodes — rows carry `isDeleted: true`. */
  includeDeleted?: boolean;
  includeArchived?: boolean;
  includeQuarantined?: boolean;
  /** Memory history — rows carry `supersededBy`. */
  includeSuperseded?: boolean;
  /** `false` lets a remote store skip downloading vectors; its rows then carry a null `embedding`. */
  withEmbeddings?: boolean;
  /** Leave out memories the user switched off. */
  excludeDisabled?: boolean;
}

/**
 * A manual memory save. Creation uses private visibility, manual provenance
 * and a proof count of one. Missing embeddings are filled in the background.
 * Publication uses `setVisibility`; extraction uses `retain`. Migration and
 * restore use the dedicated lower-level vault/import operations rather than
 * passing provenance, trust or publication metadata through manual creation.
 * @public
 */
export type MemoryCreate = Pick<
  CreateVaultMemoryOptions,
  | "content"
  | "scope"
  | "factType"
  | "eventTime"
  | "embedding"
  | "embeddingModel"
  | "geohash"
  | "kind"
  | "kindValue"
  | "level"
>;

/**
 * The edits an app makes to an existing memory. Deliberately narrower than
 * {@link UpdateVaultMemoryOptions}: the re-observation knobs (`proofCountIncrement`,
 * `observationSourceIds`, `preserveUpdatedAt`, `restore`, `lastObservedAt`, …)
 * belong to `retain()` and backup sync, and an HTTP backend should never have
 * to accept them from a client. No `folderId` either: vault folders are gone
 * from the server surface (they leaked across tenants), so a remote backend
 * could not honour it.
 *
 * Omitting `embedding` drops the stored vector (and its model tag) and the
 * store re-embeds the new content in the background — useChatStorage's edit
 * behaviour, so an edit never keeps a vector for text that is gone. Pass
 * `embedding` (with `embeddingModel`) only when you already have the new one.
 * @public
 */
export type MemoryUpdate = Pick<
  UpdateVaultMemoryOptions,
  | "scope"
  | "factType"
  | "eventTime"
  | "embedding"
  | "embeddingModel"
  | "kind"
  | "kindValue"
  | "level"
  | "source"
  | "sourceChunkIds"
> & { content: string };

/**
 * Fact-only recall. Conversation chunks are message storage, not memory, so
 * the chunk-lane knobs are not part of this surface; nor is `folderId` (see
 * {@link MemoryUpdate}).
 *
 * DEVICE-LOCAL: `decomposeOptions` (portal credentials) and `onDiagnostics` (a
 * callback) configure work on the device, including with a remote store.
 * Query embedding/decomposition and the decrypted recall pipeline stay on the
 * device. Nearby ranks encrypted rows using embeddings and metadata; credentials
 * and callbacks are never forwarded to it.
 * @public
 */
export type MemoryRecallOptions = Omit<
  RecallOptions,
  "types" | "includeChunks" | "conversationId" | "excludeConversationId" | "folderId"
>;

/**
 * `retain()` options minus `folderId` (see {@link MemoryUpdate}).
 *
 * DEVICE-LOCAL: `consolidateOptions` carries portal credentials, an `onFallback`
 * callback and possibly a `PiiRedactor` instance — it configures the
 * consolidation LLM call on the device. A remote store fetches encrypted
 * candidates, decrypts and consolidates them on the device, then persists
 * encrypted results through versioned writes. Nearby holds no decryption key
 * and never receives these credentials, callbacks or redactor instances.
 * @public
 */
export type MemoryRetainOptions = Omit<RetainOptions, "folderId"> & {
  /** Reject writes when the originating extraction is no longer eligible. */
  canWrite?: () => Promise<boolean>;
  /** Abort pending remote requests when the originating extraction is cancelled. */
  signal?: AbortSignal;
};

/**
 * A topic and how many memories link to it.
 * @public
 */
export interface MemoryTopic {
  name: string;
  kind: string | null;
  memoryCount: number;
}

/** @public */
export interface MemoryCounts {
  live: number;
  archived: number;
  quarantined: number;
}

/** @public */
export interface MemorySubscribeOptions {
  /**
   * Watch the whole table, soft-deleted rows included, and fire on row-SET
   * changes only (create / delete / undelete) — the Memory Graph's mode. A
   * column-aware watch would re-fire on every row a decay sweep archives.
   * Default `false`: watch live rows for user-visible edits and list membership
   * changes. Background embedding, proof and watermark bookkeeping does not
   * trigger default notifications.
   */
  includeDeleted?: boolean;
  /** Also fire when topic (entity / link) state changes. Default `false`. */
  topics?: boolean;
  /**
   * Also fire for embedding vector/model changes. Default `false`.
   * Ignored when `includeDeleted` is `true`, which remains membership-only.
   */
  embeddings?: boolean;
}

/** @public */
export type MemoryDecaySweeperOptions = Pick<
  CreateDecaySweeperOptions,
  "now" | "policy" | "profile" | "onSwept" | "onError"
>;

/**
 * Rule-based memory decay over a store's metadata, on any backend.
 * @public
 */
export interface MemoryDecay {
  /** A rule-based decay sweeper over this store's memories. */
  createDecaySweeper(options?: MemoryDecaySweeperOptions): DecaySweeper;
}

/**
 * Background jobs that keep a LOCAL store healthy.
 *
 * TRANSITIONAL local-vault plumbing. A remote store may omit these hooks, but
 * their absence does not mean plaintext-dependent work moves to nearby.
 * Topic extraction and other jobs that need decrypted memory content remain
 * on the device and persist encrypted rows/metadata through the remote store.
 * Metadata-only maintenance can run server-side. Nothing here should gain a
 * new caller that isn't a background worker.
 *
 * Not here on purpose: the client's quality sweep (`list` + `delete`) and
 * folder→topic migration (`list` + `topicsByMemories` + `addTopics`) compose
 * from the main interface.
 * @public
 */
export interface MemoryMaintenance extends MemoryTopicMaintenance {
  /** Decay sweeper bound to this store's vault (see `createDecaySweeper`). */
  createDecaySweeper(options?: Omit<CreateDecaySweeperOptions, "vaultCtx">): DecaySweeper;
  /** One page of the topic-extraction backlog (see `getMemoriesNeedingTopicExtractionOp`). */
  getTopicBacklog(options?: { limit?: number }): Promise<MemoriesNeedingTopicExtraction>;
}

/** @public */
export interface MemoryTopicBacklog {
  pending: readonly { uniqueId: string }[];
  linkedUnstamped: readonly string[];
  topicsToRelink: readonly string[];
  topicsBackfill: readonly string[];
}

/**
 * Topic-extraction upkeep for either backend. On a remote store `pending` carries ids only, the
 * other backlog lists are always empty, and `relinkTopics` / `backfillTopics` do nothing.
 * @public
 */
export interface MemoryTopicMaintenance {
  /** One page of the topic-extraction backlog, edited or outdated rows first. */
  getTopicBacklog(options?: { limit?: number }): Promise<MemoryTopicBacklog>;
  /** LLM topic extraction + link + stamp for these memories. */
  extractTopics(
    memoryIds: readonly string[],
    options: TopicExtractOptions & { now?: number }
  ): Promise<TopicExtractionRunResult>;
  /** Grandfather already-linked rows without an LLM call. Returns the ids stamped. */
  stampTopicsExtracted(
    memoryIds: readonly string[],
    extractedAt: number,
    version?: number
  ): Promise<string[]>;
  /** Rebuild the local link index from each row's synced `topics`. Returns the ids relinked. */
  relinkTopics(memoryIds: readonly string[]): Promise<string[]>;
  /** Fill `topics` on pre-v42 rows from their existing links. Returns the ids filled. */
  backfillTopics(memoryIds: readonly string[]): Promise<string[]>;
}

/** @public */
export interface EmbeddingRepairOptions {
  /** Most memories one run re-embeds. Default 50. */
  maxRows?: number;
  /** Most memories one run inspects. Default 2000. */
  maxScan?: number;
  /** Where to resume the scan, from a previous result. Defaults to where this store's last run stopped. */
  cursor?: string;
}

/** @public */
export interface EmbeddingRepairResult {
  /** Another device owns the work; preserve the cursor and retry later. */
  deferred?: boolean;
  scanned: number;
  reembedded: number;
  failed: number;
  skippedConflict: number;
  /** Where the next run resumes; absent when the next run starts over from the newest memory. */
  cursor?: string;
}

/**
 * One user's memories, pitched at what the apps do with them rather than at
 * the storage ops underneath. Two backends are intended: the on-device
 * WatermelonDB vault ({@link createLocalMemoryStore}) and, later, an HTTP
 * client for the server-side store.
 *
 * Every value crossing this interface is plain data — no WatermelonDB Model,
 * Query or Collection — so a remote backend can serialize it. The one
 * exception is the DEVICE-LOCAL LLM-call knobs on {@link MemoryRecallOptions}
 * and {@link MemoryRetainOptions}, which a remote store uses on the device
 * rather than forwarding to nearby. Server persistence is authoritative;
 * content decryption and plaintext-dependent processing remain on the device. Reads are
 * whole-result rather than per-row so a chat turn costs a handful of calls
 * (`recall`, then `retain` per fact), not one per memory.
 *
 * Writes resolve `null` / `false` for a memory that is missing, deleted or
 * not owned by this store's user; they don't throw for it.
 * @public
 */
export interface MemoryStore {
  /** Creates an account-scoped topic without requiring a memory. */
  createTopic?(name: string): Promise<string | null>;
  /** Imports local topic metadata without replacing server entries or tombstones. */
  importTopics?(topics: readonly { name: string; kind?: string }[]): Promise<void>;
  /** Metadata-only counts for the live, archived and quarantined lists. */
  counts?(): Promise<MemoryCounts>;
  /** Memories newest-first, decrypted, WITH `embedding` (Memory Graph edges read it). */
  list(options?: MemoryListOptions): Promise<StoredVaultMemory[]>;
  get(id: string): Promise<StoredVaultMemory | null>;
  /** Decay-archived memories (not deleted, quarantined or superseded), most recently archived first. */
  listArchived(): Promise<StoredVaultMemory[]>;
  /** Memory id → which of `names` it is linked to. Names are matched case-insensitively. */
  memoriesByTopics(names: readonly string[]): Promise<Map<string, Set<string>>>;
  /** Memory id → its canonical (lowercased) topic names. Unlinked ids are absent. */
  topicsByMemories(memoryIds: readonly string[]): Promise<Map<string, Set<string>>>;
  /** Every topic by canonical name, with its kind and linked-memory count. */
  listTopics(): Promise<MemoryTopic[]>;
  /** The memories {@link MemoryStore.list} would return, without decrypting content. */
  listProjections(options?: MemoryListOptions): Promise<VaultMemoryProjection[]>;

  /** Manual save; missing embeddings are filled in the background. */
  create(input: MemoryCreate): Promise<StoredVaultMemory>;
  /** One write for a batch of manual saves; migration/restore uses lower-level operations. */
  createMany(inputs: MemoryCreate[]): Promise<StoredVaultMemory[]>;
  update(id: string, patch: MemoryUpdate): Promise<StoredVaultMemory | null>;
  /** Soft delete; also drops the memory's topic links. */
  delete(id: string): Promise<boolean>;
  /** Retire `id` behind the newer `supersededById` (both must be live and owned). */
  supersede(id: string, supersededById: string): Promise<boolean>;
  archive(id: string): Promise<boolean>;
  restore(id: string): Promise<boolean>;
  /** Replace the memory's topics with a user-chosen set and stop auto-tagging it. */
  setTopics(memoryId: string, topics: readonly EntityInput[]): Promise<StoredVaultMemory | null>;
  /** Add topics alongside the existing ones (auto-tagging stays on). */
  addTopics(
    memoryId: string,
    topics: readonly EntityInput[],
    options?: {
      unlessUserManaged?: boolean;
      canWrite?: () => Promise<boolean>;
      signal?: AbortSignal;
    }
  ): Promise<StoredEntity[]>;
  setVisibility(
    id: string,
    visibility: VaultMemoryVisibility,
    options?: { twinOptIn?: boolean }
  ): Promise<StoredVaultMemory | null>;
  /** Switch a memory on or off for answers; a switched-off memory stays listed but is never recalled. */
  setEnabled?(id: string, enabled: boolean): Promise<StoredVaultMemory | null>;
  /** Count one answer for each memory in `memoryIds`; call it once after the answer finishes, with the pre-retrieved ids plus any the memory tool recalled during it, so stopped and failed answers are not counted. */
  recordRecalls?(memoryIds: readonly string[]): Promise<void>;

  recall(query: string, options?: MemoryRecallOptions): Promise<RecallResult>;
  retain(content: string, options?: MemoryRetainOptions): Promise<RetainResult>;
  /** The fact lane of `recall`, for callers that fuse it with other lanes such as conversation chunks. */
  readonly factSource: RecallFactSource;
  /** True when the store was built with `embeddingOptions.maskInput`, so every embedding request it makes is masked. */
  readonly masksEmbeddingInput: boolean;

  /**
   * Call `onChange` after the store's memories change; re-read to see what
   * changed. Does not fire for the state at subscription time — read once
   * after subscribing. Returns the unsubscribe function.
   */
  subscribe(onChange: () => void, options?: MemorySubscribeOptions): () => void;

  /** Re-embeds memories the backend cannot rank with the current model. Absent where recall re-embeds lazily. */
  repairEmbeddings?(options?: EmbeddingRepairOptions): Promise<EmbeddingRepairResult>;

  /** TRANSITIONAL — see {@link MemoryMaintenance}. Absent on a remote backend. */
  maintenance?: MemoryMaintenance;
  /** Rule-based decay, available without the local-only {@link MemoryMaintenance}. */
  readonly decay?: MemoryDecay;
  /** Topic-extraction upkeep, available on every backend. */
  readonly topicMaintenance: MemoryTopicMaintenance;
}
