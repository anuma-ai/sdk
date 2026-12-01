import type { ChunkVectorCache, StorageOperationsContext } from "../db/chat/operations.js";
import type { EntityOperationsContext } from "../db/entities/operations.js";
import type { VaultMemoryOperationsContext } from "../db/memoryVault/operations.js";
import type { EmbeddingOptions } from "../memoryEngine/types.js";
import type { VaultEmbeddingCache } from "../memoryVault/searchTool.js";
import type { VaultPreparation } from "../memoryVault/vaultPreparation.js";
import type { PiiRedactor } from "../pii/redactor.js";
import type { ChatBackend } from "../storage/ChatBackend.js";
import type { MemoryAppProfile } from "./appProfile.js";
import type { FactType } from "./autoExtract.js";
import type { ObservationTrend } from "./observationTrend.js";
import type { PortalLlmAuth } from "./portalLlm.js";
import type { RecencyOptions } from "./recency.js";

export type { PortalLlmAuth, PortalLlmFailure, PortalLlmFailureReason } from "./portalLlm.js";

export type MemoryKind = "fact" | "chunk";

/**
 * Budget controls retrieval depth/cost. Higher budgets enable more
 * candidate sources and the cross-encoder reranker.
 *
 * - `low`: cosine + BM25 + recency. No reranker. Mobile default.
 * - `mid`: + cross-encoder rerank.
 * - `high`: + multi-hop graph traversal. LLM-free — query decomposition
 *   (when wanted) lives in the tool/agent layer ({@link createRecallTool}),
 *   not inside `recall()` itself (719/B4).
 */
export type Budget = "low" | "mid" | "high";

export interface ScoreBreakdown {
  /** Raw cosine similarity. Set only when callers compute it explicitly
   * (e.g. cosine-only `useFusion: false` search); the fusion path sets
   * {@link fused} instead so the label stays honest. */
  cosine?: number;
  /** Composite score from the fused ranker (cosine + BM25 + RRF + recency
   * + proof boost). What `RankedMemory.score` carries when the fusion
   * pipeline ran. */
  fused?: number;
  bm25?: number;
  recency?: number;
  rerank?: number;
  /** Final RRF rank (1-indexed) before any boost. */
  rrfRank?: number;
}

/**
 * A ranked memory returned by `recall()`. Shape is uniform across kinds —
 * `kind` discriminates, kind-specific metadata is optional.
 */
export interface RankedMemory {
  id: string;
  kind: MemoryKind;
  content: string;
  score: number;
  scoreBreakdown?: ScoreBreakdown;

  sourceChunkIds?: string[];
  proofCount?: number;
  source?: string;
  folderId?: string | null;
  /**
   * C3 re-observation watermark (Unix ms). Null/undefined when the fact
   * has never been merge-reinforced since the column landed.
   */
  lastObservedAt?: number | null;
  /**
   * C2 observation-trend label derived from createdAt / lastObservedAt /
   * proofCount over 30/90-day windows. Fact-only; omitted for chunks.
   */
  observationTrend?: ObservationTrend;
  /**
   * Anchored event-time for the fact (the date the underlying event
   * occurred, not the write time). When present, the recall executor
   * surfaces it to the LLM as `(event: YYYY-MM-DD)` so the answer model
   * can do date arithmetic for temporal-reasoning questions. Null /
   * undefined means the fact has no anchored date.
   */
  eventTimeStart?: number | null;
  eventTimeEnd?: number | null;
  eventTimeKind?: "point" | "range" | "ongoing" | null;
  /**
   * Typed memory (PR1) — the extractor's FactType classification for this
   * fact, threaded through the same channel as the event-time anchors so
   * recall results (and UI) can show the type without a second DB read.
   * Null/undefined on legacy/untyped/manual facts. Kept as a loose string
   * (not narrowed to FactType) since it originates from a stored column.
   */
  factType?: string | null;

  conversationId?: string;
  messageId?: string;
  role?: "user" | "assistant";

  createdAt: Date;
  updatedAt: Date;
}

/** The scale recall scores are on: boosted cosine similarity, BM25-only, reciprocal-rank fusion, `unknown` when the source did not say, or `none` when nothing was returned. */
export type RecallScoreScale = "cosine" | "bm25" | "rrf" | "unknown" | "none";

export interface RecallOptions {
  /** @internal */ vaultPreparation?: VaultPreparation;
  /** App profile supplying the fact-lane score floor and fact-type weights when `minScore` / `factTypeWeights` are not set. */
  profile?: MemoryAppProfile;
  /** Embedding cache shared with the rest of the turn, so the query is embedded once across lanes and the send. */
  embeddingCache?: Map<string, Float32Array>;
  /** Which kinds to search. Default: ['fact']. */
  types?: MemoryKind[];
  /** Max items returned. Default: 8. */
  limit?: number;
  /** Token budget for the result; greedy-truncates after ranking. Not yet enforced; reserved for W1. */
  maxTokens?: number;
  /** Search depth. Default: 'low'. */
  budget?: Budget;
  /** Include source chunks for fact memories that have provenance. Default: false. */
  includeChunks?: boolean;
  /** Vault scope filter. Vault-only. */
  scopes?: string[];
  /** Vault folder filter. Vault-only. */
  folderId?: string | null;
  /**
   * Typed memory (PR1) — restrict fact recall to these FactTypes. Optional
   * and no-op when unset (all types are eligible). Vault-only.
   */
  factTypes?: FactType[];
  /** Restrict fact candidates BEFORE ranking. Empty means no facts. When set,
   * unrestricted chunk search is disabled; it must not escape a topic scope.
   * Asking for `"chunk"` alongside this yields no excerpts and reports
   * `"chunks-scope-restricted"` on {@link RecallDiagnostics.degraded}. */
  memoryIds?: string[];
  /**
   * PR5 — optional per-FactType score multiplier applied in the fusion boost
   * stage (e.g. boost `identity`/`constraint`, down-weight `ongoing_context`).
   * A type absent from the map (and untyped rows) uses 1.0, so an empty/omitted
   * map is a no-op (uniform weighting). Vault-only.
   */
  factTypeWeights?: Partial<Record<FactType, number>>;
  /** Restrict chunk search to one conversation. Chunk-only. */
  conversationId?: string;
  /** Exclude one conversation from chunk search. Chunk-only. */
  excludeConversationId?: string;
  /** Drop results below this score. Default: 0.1 for facts, 0.5 for chunks (mirrors today's defaults). */
  minScore?: number;
  /**
   * Pre-decomposed facet queries for the composite ranker. When ≥2 are
   * supplied, the vault lane runs `rankComposite` over them (no LLM call
   * inside `recall()` — 719/B4). Callers that still want LLM rewrite
   * (e.g. {@link createRecallTool} at `budget: 'high'`) call
   * `decomposeQuery` themselves and pass the result here. A single entry
   * (or omitting this) keeps the single-query path.
   */
  subQueries?: string[];
  /**
   * Auth + endpoint for optional LLM helpers that reuse portal auth —
   * currently {@link RecallOptions.graphRefine} neighbor selection.
   * Query decomposition is **not** driven by this field inside `recall()`
   * (719/B4); {@link createRecallTool} reads the same shape from
   * `RecallToolOptions.decomposeOptions` for tool-layer rewrite.
   *
   * Callers that still pass `{ budget: 'high', decomposeOptions }` without
   * {@link RecallOptions.subQueries} keep compiling but no longer rewrite —
   * `recall()` emits `decompose-moved` on {@link RecallDiagnostics.degraded}
   * so upgrades without a changelog read still leave a telemetry breadcrumb.
   *
   * Auth is the dual pattern — one of `apiKey` / `getToken` is required;
   * see {@link PortalLlmAuth}.
   */
  decomposeOptions?: PortalLlmAuth & {
    baseUrl?: string;
    model?: string;
  };
  /**
   * Reference "now" for resolving relative temporal phrases in the
   * query ("last week", "yesterday", "N days ago"). Default: `Date.now()`.
   * Override for back-dated evaluation harnesses (bench corpora dated
   * 2021–2023) and for deterministic tests — otherwise the W6 lane
   * resolves windows in 2026 and never overlaps stored event_time.
   */
  now?: number;
  /**
   * Best-effort observability hook. Called once per `recall()` with per-lane
   * timings, lane counts, and soft-degradation signals — the raw material for
   * tuning latency/quality and for wiring recall telemetry to PostHog. Invoked
   * synchronously just before `recall()` returns; a throwing callback is
   * swallowed (diagnostics must never break retrieval). Off unless provided.
   */
  onDiagnostics?: (diagnostics: RecallDiagnostics) => void;
  /** Number of candidates fed to the cross-encoder rerank stage. Default: 5;
   *  was 30 until 2026-08-13 — see anuma-ai/sdk#845. */
  rerankTopN?: number;
  /** Multiplicative cross-encoder blend weight. Default: 0.1. */
  ceWeight?: number;
  /**
   * Max ms a `mid`/`high` recall waits for the cross-encoder's FIRST model load
   * before degrading to the fused ranking (reported as `rerank-unavailable`).
   * Default: 10000. The load keeps going in the background for later calls.
   */
  rerankLoadTimeoutMs?: number;
  /**
   * Overall deadline, in ms, for embedding the query — token read, every retry
   * attempt and the backoff between them. Default: 8000. On expiry the fact lane
   * degrades to BM25 and the (cosine-only) chunk lane is skipped, reported as
   * `embeddings-unavailable`, so an embeddings outage costs a turn at most this
   * long rather than ~4 x the per-attempt timeout. `0` disables it.
   */
  queryEmbedTotalTimeoutMs?: number;
  /** Recency boost slope in the fused ranker. Default: 1.0. */
  recencyAlpha?: number;
  /** Recency decay curve overrides (per-year decay slope, floor, no-date multiplier). */
  recency?: RecencyOptions;
  /** Apply MMR diversification after ranking (rerank pipeline only). Default: false. */
  mmr?: boolean;
  /** Supersession score-gap transfer factor. Default: 0.8. */
  supersessionBoost?: number;
  /** Hard cap on the supersession candidate window. Default: 50. */
  supersessionWindow?: number;
  /** Proof-count log-boost scale. Default: 0.1. */
  proofCountAlpha?: number;
  /** Divisor mapping BM25 scores to the admission floor. Default: 50. */
  bm25AdmissionDivisor?: number;
  /** RRF smoothing constant for lane fusion (facts × chunks and side lanes). Default: 60. */
  rrfK?: number;
  /**
   * Decrypt vault memory content only for the top-N ranked candidates
   * instead of the whole vault. Forwarded verbatim to the vault search
   * pipeline's `MemoryVaultSearchOptions`. Default: off (legacy
   * whole-vault decrypt path).
   */
  decryptLast?: boolean;
  /** Total graph hops incl. the seed lookup (hop 1). Default: 1 (seed only). */
  maxHops?: number;
  /** Max neighbor entities expanded per hop. Default: 8. */
  entityFanout?: number;
  /** Hard cap on graph-lane memory IDs — across all hops, and on the single-hop
   *  lane `low`/`mid` run. Default: 64. */
  nodeBudget?: number;
  /**
   * PR5 — enable LLM graph path-refinement: at each traversal hop a model picks
   * which neighbor entities to expand instead of pure co-occurrence ranking.
   * Opt-in (default false); only active on the `high` budget (needs the
   * `traverse` flag) AND when `decomposeOptions` is set (reuses that auth).
   * Falls back to deterministic co-occurrence order on any error. Adds ≤1 LLM
   * call per expansion hop.
   */
  graphRefine?: boolean;
}

export interface RecallFactLanes {
  entityRanking: string[];
  temporalRanking: string[];
  entityFailed?: boolean;
  temporalFailed?: boolean;
}

/** A fact source supplies bounded candidates; recall owns ranking and result handling. */
export interface RecallFactSource {
  search: (
    query: string,
    options?: import("../memoryVault/searchTool.js").MemoryVaultSearchOptions,
    embeddingCache?: Map<string, Float32Array>
  ) => Promise<
    Awaited<
      ReturnType<typeof import("../memoryVault/searchTool.js").searchVaultMemoriesWithSize>
    > & { lanes?: RecallFactLanes }
  >;
  graphRanking: (query: string, traverse: boolean, options: RecallOptions) => Promise<string[]>;
  temporalRanking: (query: string, now?: number) => Promise<string[]>;
  searchWithLanes?: (
    query: string,
    options: RecallOptions
  ) => RecallFactSource["search"] | undefined;
}

export interface RecallContext {
  /** Alternative to a WatermelonDB vault for fact-only recall. */
  factSource?: RecallFactSource;
  /** Required when `types` includes 'fact'. */
  vaultCtx?: VaultMemoryOperationsContext;
  /** Required when `types` includes 'chunk', unless `chats` is given. */
  storageCtx?: StorageOperationsContext;
  /** Chat chunk search; takes precedence over `storageCtx`. */
  chats?: Pick<ChatBackend, "searchChunks">;
  /** Embedding API options. */
  embeddingOptions: EmbeddingOptions;
  /** Vault embedding LRU cache. */
  vaultCache?: VaultEmbeddingCache;
  /**
   * Optional chunk-vector LRU cache. When provided, the chunk lane skips the
   * per-query decrypt + JSON.parse of every message's chunk vectors on warm
   * entries. Build via `createChunkVectorCache`. Omit for legacy behavior.
   */
  chunkCache?: ChunkVectorCache;
  /**
   * Optional — when provided, recall extracts entities from the query
   * and adds a graph lane to the RRF fusion (memories sharing entities
   * with the query rank higher). Build via `entityCollection` +
   * `memoryEntityCollection` from your DatabaseManager.
   */
  entityCtx?: EntityOperationsContext;
}

export interface RecallResult {
  memories: RankedMemory[];
  /** Diagnostic: budget actually used (may downgrade if reranker fails). */
  usedBudget: Budget;
  /** Diagnostic: was the reranker invoked? */
  reranked: boolean;
  /** Diagnostic: total candidates considered before truncation. */
  candidateCount: number;
  /** Diagnostic: total memories in the vault when fact lane was queried. */
  vaultSize?: number;
}

/** Soft-degradation signals surfaced via {@link RecallDiagnostics.degraded}. */
export type RecallDegradation =
  /** Rerank was requested (budget mid/high) but the cross-encoder didn't run
   *  this call — unavailable (e.g. React Native) or a transient failure. */
  | "rerank-unavailable"
  /**
   * @deprecated 719/B4 moved query decomposition out of `recall()`. Budget
   * `high` no longer requires `decomposeOptions` and this signal is never
   * emitted. Prefer `"decompose-moved"` for the upgrade breadcrumb. Kept in
   * the union so existing telemetry consumers stay typed.
   */
  | "decompose-unavailable"
  /**
   * `budget: 'high'` with `decomposeOptions` set but no usable
   * {@link RecallOptions.subQueries}. Pre-B4 this call shape triggered LLM
   * rewrite inside `recall()`; post-B4 it stays on the single-query high
   * path (rerank + graph) and callers must pass facets (or use
   * {@link createRecallTool}). Surfaced so silent quality regressions show
   * up in diagnostics instead of looking healthier than before.
   */
  | "decompose-moved"
  /** There was no usable cosine lane, so results were ranked on BM25 (lexical)
   *  alone: either the query embedding failed (or came back empty), or no
   *  candidate had a vector to score against it because the row (re)embed failed.
   *  Also set when the chunk lane — cosine-only, with no lexical equivalent — was
   *  skipped for the same reason. The embeddings provider is a single upstream
   *  with no fallback, so this is a whole-provider outage rather than a per-item
   *  miss — expect a quality drop, not a total loss.
   *
   *  NOT set for a partial failure that leaves cosine running (a sub-query embed
   *  failing back to the single-query path, or a row batch failing while other
   *  rows keep usable vectors) — those are logged, not reported, so this stays a
   *  reliable outage signal rather than a general embedding-error counter. */
  | "embeddings-unavailable"
  /** The W5 graph (entity) side lane threw and was dropped. Auxiliary, so recall
   *  still returned — but its RRF signal is missing from the ranking, and until
   *  this existed the drop was a log line and nothing else. */
  | "graph-lane-failed"
  /** The W6 temporal side lane threw and was dropped. Same posture as the graph
   *  lane: recall still returned, ranked without the temporal signal. */
  | "temporal-lane-failed"
  /** {@link RecallOptions.memoryIds} was set and `types` asked for `"chunk"`.
   *  Conversation excerpts have no equivalent membership filter, so running the
   *  chunk lane would escape the topic/folder scope — it is dropped instead.
   *  Without this signal a scoped caller asking for excerpts got an empty
   *  result indistinguishable from "the vault had no match". */
  | "chunks-scope-restricted"
  /** `recall()` threw before it could report; the only signal in a diagnostics payload emitted for a failed call. */
  | "recall-failed";

/**
 * Why a recall returned nothing. `""` when it returned something, so the field
 * is always present and groupable rather than being absent on the healthy path.
 *
 * The four are different problems: an empty query is a caller bug, no-lanes is a
 * context wiring bug (the requested kinds have no store), vault-empty is a new
 * user, and no-candidates is the only one that is about retrieval quality. They
 * were previously indistinguishable from outside — every one reported
 * `candidateCount: 0`.
 */
export type RecallEmptyReason =
  | ""
  | "empty-query"
  | "no-lanes"
  | "vault-empty"
  | "no-candidates"
  | "recall-failed";

/**
 * Per-call recall observability payload (see {@link RecallOptions.onDiagnostics}).
 * All timings are wall-clock milliseconds. Lane counts are post-dedupe,
 * pre-fusion. Intended to be forwarded to a metrics sink (e.g. PostHog).
 */
export interface RecallDiagnostics {
  /** Budget actually executed (may have downgraded from the requested one). */
  usedBudget: Budget;
  /** Whether the cross-encoder actually reranked the fact lane this call. */
  reranked: boolean;
  /** Total candidates considered before truncation. */
  candidateCount: number;
  /** Total vault size when the fact lane ran (absent if it didn't). */
  vaultSize?: number;
  /**
   * Which vault read path the fact lane actually executed: `true` for the
   * projected key scan that decrypts only the admission window, `false` for the
   * legacy whole-vault load. Absent when the fact lane didn't run.
   *
   * Reported because "the option was passed" and "the branch ran" are different
   * facts, and #845 needed the second one: the projected path was enabled in
   * production and the p50 did not move, with no way to tell a flag that never
   * reached the bundle from a projection that isn't cheaper at that vault size.
   */
  decryptLast?: boolean;
  /**
   * Rows the fact lane paid to decrypt. Absent when it didn't run.
   *
   * Read against {@link RecallDiagnostics.vaultSize} — that ratio is the whole
   * point. `decryptLast` true with `vaultRowsDecrypted` ≈ `vaultSize` means the
   * admission window is admitting the entire vault and the projection is buying
   * nothing. Far below `vaultSize` with latency unchanged means the decrypt was
   * never the cost.
   */
  vaultRowsDecrypted?: number;
  /**
   * Rows the fact lane had to re-embed through the portal because their stored
   * vector was unusable — stale `embedding_model`, wrong dimension, or
   * unparseable. Absent when the fact lane didn't run.
   *
   * Expected to be 0 on a healthy vault: rows are embedded at write time and the
   * re-embed writes the current model back, so a persistently non-zero value
   * means the writeback is not sticking and every turn is paying for it. On the
   * LEGACY read path this batch is uncapped, so it can be the whole vault.
   */
  vaultRowsEmbedded?: number;
  vaultCacheHits?: number;
  vaultCacheMisses?: number;
  /** Embedded messages the chunk lane considered; absent when the lane did not run. */
  chunkRowsScanned?: number;
  /** Messages whose vectors the chunk lane read from storage on a cache miss. */
  chunkRowsFetched?: number;
  /** Messages the chunk lane scored from the vector cache. */
  chunkCacheHits?: number;
  /** Facts the fact lane returned (post-dedupe, pre-fusion). */
  factCount: number;
  /** Chunks the chunk lane returned (post-dedupe, pre-fusion). */
  chunkCount: number;
  /**
   * Memories actually RETURNED — `memories.length` after fusion, cross-lane
   * dedup and the `limit` slice.
   *
   * `candidateCount` is what was considered; this is what the caller got, and
   * the two are routinely far apart (the fact lane pulls `limit * 2` when fusing).
   * Every consumer that wanted "how many memories did this turn actually get"
   * was reading `candidateCount` and overcounting.
   */
  admittedCount: number;
  /** Highest score among the returned memories; -1 when none were returned. */
  topScore: number;
  /** Lowest score among the returned memories; -1 when none were returned. */
  lowestAdmittedScore: number;
  /** The scale `topScore` and `lowestAdmittedScore` are on; scores on different scales are not comparable. */
  scoreScale?: RecallScoreScale;
  /**
   * The similarity floor the lane that produced these scores actually applied:
   * the fact lane's when it RETURNED results, otherwise the chunk lane's, and
   * **-1 when neither ran** (empty query, unwired context). Gated on results
   * rather than on the lane running, because a fact lane that ran and came
   * back empty filtered none of the scores in the payload — reporting its
   * 0.1 default against chunks that cleared 0.5 corrupted the telemetry.
   * When NOTHING was admitted, the floor a lane did apply is still reported:
   * "searched at this floor, found nothing" is the useful reading.
   *
   * Per-lane rather than one constant because the two defaults differ (0.1 fact
   * / 0.5 chunk), so a single seeded value reported a floor that a chunk-only
   * recall never applied. Reported next to the scores because the scores alone
   * cannot say what they cleared.
   */
  minScoreApplied: number;
  /**
   * Whether the `limit` cut an ELIGIBLE result — recorded at the cut, not
   * derived from `candidateCount > limit`. In the fused path `candidateCount`
   * counts before provenance suppression, so a recall whose suppressed chunks
   * brought it under the limit would otherwise report a truncation that never
   * happened.
   */
  truncated: boolean;
  truncatedByBudget?: boolean;
  /** Memory ids the W5 graph (entity) side lane contributed to the fusion. */
  graphLaneCount: number;
  /** Memory ids the W6 temporal side lane contributed to the fusion. */
  temporalLaneCount: number;
  /** Why nothing came back — see {@link RecallEmptyReason}. `""` when something did. */
  emptyReason: RecallEmptyReason;
  /** Wall-clock phase timings (ms). */
  timings: {
    /** Whole `recall()` call. */
    total: number;
    /** Parallel query-embed + graph/temporal side-lane build. */
    prep: number;
    /** Vault fact-lane search (`searchVaultMemoriesWithSize`). */
    factLane: number;
    /**
     * The cross-encoder's share of {@link factLane} — wall-clock spent inside
     * `rerankPairs`. Billed even when the CE threw partway through, because a
     * rerank that burned three seconds and then failed still cost them.
     *
     * A SUBSET of `factLane`, not a sibling: read `factLane - rerank` for
     * everything else the lane did (query embed, vault read, fused ranking).
     * 0 when the CE did not run; `reranked` is what distinguishes that from a
     * rerank that cost nothing.
     *
     * Exists because #845 spent three rounds arguing about which stage inside
     * the fact lane dominated — whole-vault read, then admission window, then
     * the CE — with one aggregate number for all of them. Every hypothesis was
     * an inference; this makes the question a query.
     */
    rerank: number;
    /**
     * The query embed's share of {@link factLane} — one portal round trip.
     *
     * Also a SUBSET of `factLane`. Together with `rerank` this makes the lane
     * decomposable: `factLane - queryEmbed - rerank` is the local work (vault
     * read, decrypt, BM25/cosine fusion), and each of the three implies a
     * completely different fix.
     *
     * 0 when the lane returned before embedding, which includes every empty
     * vault — `prepareVaultCandidates` short-circuits first. That is why the
     * fast `vault_size = 0` population never established a baseline for this
     * cost, and why the ~850ms floor on the smallest NON-empty vaults had no
     * attributable owner.
     *
     * EXCEPTION — a mixed fact + chunk recall embeds the query ONCE, during
     * {@link prep}, and hands the vector to both lanes. There `queryEmbed` is
     * that shared embed and sits inside `prep`, not `factLane`.
     */
    queryEmbed: number;
    /** Chunk-lane search (`searchChunksOp`). */
    chunkLane: number;
    /** Cross-lane RRF fusion + provenance dedup after both lanes. */
    fuse: number;
    corpusKeys?: number;
    corpusEmbeddingsFetch?: number;
    corpusRowsFetch?: number;
  };
  /** Soft-degradation signals that fired this call (empty when clean). */
  degraded: RecallDegradation[];
}

export interface RecallTruncation {
  requestedLimit: number;
  effectiveLimit: number;
  truncatedByBudget: boolean;
}

export interface RecallTelemetryCallbacks {
  onDiagnostics?: (diagnostics: RecallDiagnostics) => void;
  onTruncated?: (truncation: RecallTruncation) => void;
  onError?: (error: Error) => void;
}

export type RetainAction =
  | "create"
  | "merge"
  | "update"
  | "skip"
  | "suppressed"
  | "supersede"
  | "withheld";

/**
 * The consolidation LLM's decision for a candidate, when it made one. Reported
 * on {@link RetainResult.consolidation} so a host can tell an LLM `noop` (the
 * fact already exists) from a cosine auto-merge — both arrive as
 * `action: "merge"` — and can read how often the model reaches for `supersede`
 * or `update` versus `create`. A degraded fallback create (LLM error, bad
 * response) carries no decision; `onFallback` reports those.
 */
export type ConsolidationAction = "create" | "update" | "noop" | "supersede";
/** How a memory was created; `assistant` and `assistant-web` (after reading server tool results or pre-processor context) are saves the model made with the vault tool. */
export type RetainSource = "manual" | "auto-extracted" | "capsule" | "assistant" | "assistant-web";

/**
 * Why a retain returned "create" instead of applying a consolidation decision.
 * Each value names a DIFFERENT thing to go fix, which is the point of keeping
 * them apart — and one of them is not a fault at all, see `subject_mismatch`:
 *
 * - `llm_error` — the consolidation call never produced a response (network,
 *   timeout, 5xx, 429, empty completion, or missing credentials). Look at the
 *   portal and the auth config.
 * - `invalid_response` — the model answered, but with something unusable: an
 *   unknown action, a targetId that was not in the candidate set, an `update` or
 *   `supersede` with empty content, a `noop` with no target. Look at the prompt
 *   and the model.
 * - `target_vanished` — the model returned a decision that was valid when it was
 *   made, and the row it named was deleted or superseded by a concurrent writer
 *   before the write landed. Nothing is broken in the consolidator; a sustained
 *   rate points at write contention (for example an auto-extraction worker and a
 *   manual write racing over the same vault), which quietly costs you the
 *   dedup that decision would have performed.
 * - `subject_mismatch` — NOT a fault. The model returned a well-formed
 *   `supersede` and we refused it because the two subjects it named were
 *   different people, so retiring the target would have hidden a memory that is
 *   still true (#822 — "User's sister lives in Denver" retiring "User lives in
 *   Denver"). The refusal is the feature; do not alarm on it. What the rate does
 *   tell you is how often the model reaches for a cross-subject supersede, and —
 *   because the guard is inert unless the model fills in its subject fields — a
 *   rate of exactly zero is as likely to mean "the fields are being omitted" as
 *   "the mistake never happens". Check compliance before reading zero as health.
 */
export type ConsolidationFallbackReason =
  | "llm_error"
  | "llm_timeout"
  | "content_flagged"
  | "invalid_response"
  | "target_vanished"
  /**
   * A `supersede` was downgraded to `create` because the model's own stated
   * subjects disagreed: the new fact is about someone other than the fact it
   * wanted to retire (#822 — "User's sister lives in Denver" retiring "User
   * lives in Denver"). NOT an error; the decision was refused on purpose, and
   * the refusal preserved a true memory. Retiring a superseded row hides it from
   * recall, so this is the one fallback that prevents data loss rather than
   * reporting degraded quality.
   */
  | "subject_mismatch";

export interface RetainOptions {
  source?: RetainSource;
  sourceChunkIds?: string[];
  scope?: string;
  folderId?: string | null;
  /** When provided, applies merge-on-write logic instead of plain insert. */
  enableAutoMerge?: boolean;
  /**
   * When true, a would-be create is suppressed if it matches a soft-deleted
   * ("tombstoned") memory above the auto-merge threshold — so auto-extraction
   * can't silently resurrect a fact the user deleted. Off by default so manual
   * and other `retain()` callers are unaffected; auto-extraction opts in.
   * Returns `action: 'suppressed'` with the matched `tombstoneId`.
   */
  respectTombstones?: boolean;
  /** Cosine similarity threshold for auto-merge. Default: 0.8
   *  (`DEFAULT_AUTO_MERGE_THRESHOLD` in retain.ts — the source of truth). */
  autoMergeThreshold?: number;
  /**
   * When provided, runs an LLM-based consolidation pass against the top-K
   * existing memories above `consolidateThreshold` (looser than auto-merge).
   * The LLM emits create/update/noop per Hindsight's facet-dedup rules.
   * Auth/endpoint required — one of `apiKey` / `getToken` (see
   * {@link PortalLlmAuth}); without this option we keep the cosine-only path.
   */
  consolidateOptions?: PortalLlmAuth & {
    baseUrl?: string;
    model?: string;
    endpointOverride?: string;
    /**
     * Invoked when the consolidator degrades to its "create" fallback
     * instead of returning a real decision — `llm_error` for network /
     * timeout / unparseable output, `invalid_response` for well-formed
     * JSON that violates the schema (unknown action, bad targetId).
     * A flaky consolidator silently accumulates duplicate memories;
     * wire this to logging/metrics so the fallback rate is observable.
     *
     * `subject_mismatch` is the odd one out and worth reading separately: the
     * model answered fine and we REFUSED its supersede because its own stated
     * subjects disagreed (#822). A non-zero rate is the guard doing its job, not
     * a problem — the rate to watch is how often it fires, which is also the
     * only signal for how reliably the model fills the subject fields in at all.
     */
    onFallback?: (reason: ConsolidationFallbackReason) => void;
    /**
     * When set, the new fact and existing candidates are PII-redacted before
     * the consolidation model sees them and the result is de-anonymized before
     * persistence. Auto-extraction inherits this from its `extract` options.
     */
    piiRedaction?: boolean | PiiRedactor;
  };
  /** Cosine similarity floor for the consolidator candidate set. Default: 0.55
   *  (`DEFAULT_CONSOLIDATE_THRESHOLD` in retain.ts — the source of truth). */
  consolidateThreshold?: number;
  /** Top-K consolidation candidates to feed the LLM. Default: 20
   *  (`DEFAULT_CONSOLIDATE_TOP_K` in retain.ts — the source of truth). Widened
   *  from 5 so a value change can find and retire ALL stale duplicates of the
   *  old value in one pass, not just the nearest few. */
  consolidateTopK?: number;
  /**
   * W6 temporal lane — when the event in this fact occurred. Persisted to
   * memory_vault.event_time_* columns; recall's temporal lane filters
   * and boosts memories whose event-time overlaps the query window.
   * Auto-extraction emits this; manual writes can omit it.
   */
  eventTime?: {
    kind: "point" | "range" | "ongoing";
    start: number;
    end: number | null;
  } | null;
  /**
   * Typed memory (PR1) — the extractor's classification for this fact.
   * Persisted on create; on merge/consolidate it lazily backfills the target
   * only when the target has no type yet (never overwrites a non-null type).
   * Auto-extraction emits this; manual writes omit it (persisted as null).
   */
  factType?: FactType;
  /**
   * Tier-0 security (PR3) — trust tier for this fact. The write-time
   * injection screen threads `"quarantined"` here for flagged candidates;
   * omit for the default (null/trusted). Persisted only on create (a
   * quarantined candidate is force-created, never merged, so it can't bump
   * or contaminate a clean memory). The DB op re-validates the value
   * against the known set before writing.
   */
  trustTier?: string;
}

export interface RetainResult {
  action: RetainAction;
  memoryId: string;
  /** When action is 'merge' or 'update', the prior memory's id. When action is
   * 'supersede', the stale memory that was retired (`memoryId` is the new one). */
  targetId?: string;
  /**
   * When action is 'suppressed', the id of the soft-deleted memory that blocked
   * re-creation. `memoryId` is set to the same id (no new memory was written).
   */
  tombstoneId?: string;
  /**
   * When action is 'withheld', the id of the private memory that already holds
   * this fact, left untouched instead of publishing a shared copy. `memoryId` is
   * set to the same id (no new memory was written).
   */
  privateMemoryId?: string;
  /** Updated proof_count after this write. 0 when nothing was written (suppressed, withheld). */
  proofCount: number;
  /**
   * How close the write was to the threshold that allowed it. Absent on the
   * actions that have no such score (`create`, `update`, `supersede`, `skip`).
   *
   * The two paths report DIFFERENT things and a dashboard has to know which:
   *
   * - `suppressed` — an exact cosine against the tombstone, computed in
   *   `findTombstoneMatch`.
   * - `withheld` — the ranker's score for the private match, read the same way
   *   as `merge` below.
   * - `merge` — the RANKER's score for the target, not a pure cosine. The
   *   cosine is what cleared `minSimilarity`, but the supersession pass may
   *   then adjust it (`oldScore - delta` / `newScore + delta`) before this
   *   value is read, and can in principle reorder the winner. Read it as
   *   "the score the merge was chosen on", within the supersession delta of
   *   the cosine — not as the raw pairwise similarity.
   */
  similarity?: number;
  /**
   * What the consolidation LLM decided for this candidate, when consolidation
   * ran — see {@link ConsolidationAction}.
   */
  consolidation?: ConsolidationAction;
  /** Set when consolidation ran but produced no usable decision, so this write fell back to an exact-content merge or a plain create. */
  consolidationFallback?: ConsolidationFallbackReason;
}
