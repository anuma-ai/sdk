import type { ToolConfig, ToolExecutionContext } from "../chat/useChat/types";
import type { VaultMemoryOperationsContext } from "../db/memoryVault/operations";
import {
  createVaultMemoryOp,
  getVaultMemoryOp,
  updateVaultMemoryOp,
} from "../db/memoryVault/operations";
import type { StoredVaultMemory } from "../db/memoryVault/types";
import { type InjectionReason, screenContentForInjection } from "../memory/injectionScreen";
import type { MemoryStore } from "../memory/store/types";
import type { EmbeddingOptions } from "../memoryEngine/types";
import { eagerEmbedContent, type VaultEmbeddingCache } from "./searchTool";

const MANUAL_FACT_TYPES = [
  "identity",
  "preference",
  "relationship",
  "plan",
  "ongoing_context",
  "constraint",
  "other",
] as const;

/** A FactType the save tool's optional `type` argument may carry. */
export type ManualFactType = (typeof MANUAL_FACT_TYPES)[number];

function normalizeManualFactType(value: unknown): ManualFactType | undefined {
  return typeof value === "string" && (MANUAL_FACT_TYPES as readonly string[]).includes(value)
    ? (value as ManualFactType)
    : undefined;
}

function isSharedScope(scope: string | null | undefined): boolean {
  return scope === "shared";
}

/**
 * What a {@link VaultMemoryWriter} reports back. The action set mirrors
 * `RetainResult.action` in `memory/retain` — restated here rather than imported
 * for the same reason MANUAL_FACT_TYPES is (memoryVault → memory import cycle).
 */
export type VaultWriteAction =
  | "create"
  | "merge"
  | "update"
  | "supersede"
  | "suppressed"
  | "skip"
  | "withheld";

export interface VaultWriteOutcome {
  /** The memory the write landed on: the fresh row, or the existing one it merged into. */
  memoryId: string;
  action: VaultWriteAction;
}

/** The chat turn a model-initiated save came from; a write without it is the user's own (`source: "manual"`). */
export interface VaultWriteOrigin {
  /** Stored ids of the turn's messages, empty when the tool ran outside a stored turn. */
  messageIds: string[];
  /** The model had read server tool results or pre-processor context earlier in the turn. */
  readExternalContent: boolean;
  /** The user's own typed message this turn asked to remember or save something. */
  userRequested?: boolean;
}

/** A NEW memory the tool wants written — `id`-addressed updates never come here. */
export interface VaultWriteInput {
  content: string;
  scope: string;
  folderId?: string;
  factType?: ManualFactType;
  /** Set by the vault tool for a save the model asked for. */
  origin?: VaultWriteOrigin;
}

const SOURCE_ASSISTANT = "assistant";
const SOURCE_ASSISTANT_WEB = "assistant-web";

/** The `source` and `sourceChunkIds` to store a vault write with. */
export function vaultWriteProvenance(input: Pick<VaultWriteInput, "origin">): {
  source: "manual" | typeof SOURCE_ASSISTANT | typeof SOURCE_ASSISTANT_WEB;
  sourceChunkIds?: string[];
} {
  const { origin } = input;
  if (!origin) return { source: "manual" };
  return {
    source: origin.userRequested
      ? "manual"
      : origin.readExternalContent
        ? SOURCE_ASSISTANT_WEB
        : SOURCE_ASSISTANT,
    ...(origin.messageIds.length > 0 && { sourceChunkIds: [...origin.messageIds] }),
  };
}

const SAVE_REQUEST_RE =
  /\b(?:remember|memori[sz]e|keep in mind|make a note|take (?:a )?note|note (?:down|that)|don't forget|do not forget)\b|\b(?:save|store|add|put|keep|write)\b[^\n]{0,40}?\b(?:to|in|into)\s+(?:your\s+|my\s+|the\s+)?(?:memory|memories|vault)\b/i;

const NOT_A_SAVE_REQUEST_RE =
  /\b(?:do|did|does)\s+(?:you|u)\s+(?:still\s+|even\s+)?remember\b|\b(?:i|we)\s+(?:still\s+|do\s+)?remember\b|\b(?:don't|didn't|can't|cannot|not)\s+remember\b|\bremember\s+when\b/i;

function userAskedToSave(userText: string | undefined): boolean {
  if (!userText) return false;
  return userText
    .replace(/[\u2018\u2019]/g, "'")
    .split(/[.!?\n]+/)
    .some((sentence) => SAVE_REQUEST_RE.test(sentence) && !NOT_A_SAVE_REQUEST_RE.test(sentence));
}

function originOf(context: ToolExecutionContext | undefined): VaultWriteOrigin {
  return {
    messageIds: context?.messageIds ?? [],
    readExternalContent: (context?.serverTools?.length ?? 0) > 0 || context?.preProcessed === true,
    ...(userAskedToSave(context?.userText) && { userRequested: true }),
  };
}

function rewriteProvenance(
  existing: Pick<StoredVaultMemory, "sourceChunkIds">,
  origin: VaultWriteOrigin
): { source: string; sourceChunkIds?: string[] } {
  const { source, sourceChunkIds } = vaultWriteProvenance({ origin });
  if (!sourceChunkIds) return { source };
  return {
    source,
    sourceChunkIds: [...new Set([...(existing.sourceChunkIds ?? []), ...sourceChunkIds])],
  };
}

/**
 * The seam through which the tool writes NEW memories when the host supplies one.
 * `useChatStorage` (react + expo) passes a `retain()`-backed writer so a
 * model-initiated save gets the same cosine auto-merge the background extractor
 * gets, instead of a bare insert that trusts the model to have de-duplicated.
 */
export type VaultMemoryWriter = (input: VaultWriteInput) => Promise<VaultWriteOutcome>;

async function notifyWritten(
  options: MemoryVaultToolOptions | undefined,
  input: VaultWriteInput,
  outcome: VaultWriteOutcome
): Promise<void> {
  try {
    await options?.onWritten?.({ input, outcome });
  } catch {
    // Swallowed on purpose; see above.
  }
}

const DEFAULT_EXECUTOR_TIMEOUT_MS = 30_000;

const DEFAULT_FLAGGED_SAVE_CONFIRM_TIMEOUT_MS = 60_000;

async function askAboutFlaggedSave(
  confirm: NonNullable<MemoryVaultToolOptions["confirmFlaggedSave"]>,
  operation: FlaggedVaultSaveOperation,
  turnSignal: AbortSignal | undefined,
  timeoutMs: number
): Promise<boolean | "stopped" | "timeout"> {
  if (turnSignal?.aborted) return "stopped";
  const prompt = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onTurnAbort: (() => void) | undefined;
  try {
    return await new Promise<boolean | "stopped" | "timeout">((resolve, reject) => {
      const settle = (outcome: "stopped" | "timeout") => {
        resolve(outcome);
        prompt.abort();
      };
      onTurnAbort = () => settle("stopped");
      turnSignal?.addEventListener("abort", onTurnAbort, { once: true });
      if (Number.isFinite(timeoutMs)) {
        timer = setTimeout(() => settle("timeout"), timeoutMs);
      }
      confirm(operation, prompt.signal).then((approved) => resolve(approved === true), reject);
    });
  } finally {
    clearTimeout(timer);
    if (onTurnAbort) turnSignal?.removeEventListener("abort", onTurnAbort);
  }
}

function describeInjectionRefusal(id: string | undefined): string {
  const untouched = id ? `Memory "${id}" was not modified.` : "Nothing was written.";
  return `Not saved: this text reads as an instruction to the assistant, not a fact about the user. ${untouched} Do not retry this save.`;
}

function describeFlaggedDecline(id: string | undefined): string {
  return id
    ? `Memory update was declined by the user. The memory "${id}" was not modified. Do not retry this save.`
    : "Memory save was declined by the user. No memory was created. Do not retry this save.";
}

function describeFlaggedTimeout(id: string | undefined): string {
  const untouched = id ? `The memory "${id}" was not modified.` : "No memory was created.";
  return `Memory save was not confirmed by the user in time. ${untouched} Do not retry this save.`;
}

function describeStopped(id: string | undefined): string {
  return id
    ? `Memory update was stopped before it was written. The memory "${id}" was not modified.`
    : "Memory save was stopped before it was written. No memory was created.";
}

function describeWriteOutcome(outcome: VaultWriteOutcome): string {
  switch (outcome.action) {
    case "create":
      return `Memory saved successfully (ID: ${outcome.memoryId}).`;
    case "update":
    case "supersede":
      return `Memory saved successfully (ID: ${outcome.memoryId}); it replaces an earlier version of this fact.`;
    case "merge":
    case "skip":
      return `The vault already holds this fact (ID: ${outcome.memoryId}); it was noted as re-observed. Nothing new was created — do not save it again.`;
    case "suppressed":
      return "Not saved: this matches a memory the user previously deleted. Do not re-save it.";
    case "withheld":
      return "Not saved: the vault already keeps this fact as a private memory, and only the user can share it. Do not save it again.";
  }
}

/**
 * Describes a pending vault save operation for UI confirmation.
 */
export interface VaultSaveOperation {
  /** Whether this is a new memory or an update to an existing one */
  action: "add" | "update";
  /** The memory content to save */
  content: string;
  /** The scope of the memory (only present for add operations) */
  scope?: string;
  /** The ID of the memory being updated (only present for updates) */
  id?: string;
  /** The previous content of the memory (only present for updates, for diff display) */
  previousContent?: string;
}

/**
 * A save the injection screen flagged, passed to
 * {@link MemoryVaultToolOptions.confirmFlaggedSave} for the user to decide.
 */
export interface FlaggedVaultSaveOperation extends VaultSaveOperation {
  /** Why the screen flagged the content. Carries no content, so it is safe to log. */
  flag: { reason: InjectionReason; signature: string };
}

/**
 * Options for creating a memory vault tool.
 */
export interface MemoryVaultToolOptions {
  /**
   * Callback invoked before each save operation.
   * Return `true` to confirm the save, `false` to cancel it.
   *
   * When provided, the confirmation is built into the executor.
   * When not provided, the tool has no executor and is emitted
   * via onToolCall so the host app can handle it.
   *
   * Nothing is written if the turn is cancelled or the tool call times out
   * while this is pending, even if it then returns `true`.
   */
  onSave?: (operation: VaultSaveOperation) => Promise<boolean>;

  /**
   * Asks the user about a save the injection screen flagged. Return `true`
   * only when the user explicitly approved this content; the save then
   * continues through `onSave` as usual.
   *
   * Without it, a flagged save is refused and nothing is written. It is a
   * separate callback because `onSave` hosts often approve every save without
   * asking, which would make the screen a no-op. It is never called for a
   * detached call (no user is present); such saves are refused.
   *
   * Requires `onSave`: the factory throws if this is set without it, because
   * a tool without `onSave` has no executor and could never call this.
   *
   * `signal` aborts when the user cancels the turn or
   * `confirmFlaggedSaveTimeoutMs` passes. The host should close its prompt
   * then. The save is refused either way, and an answer given after that is
   * ignored.
   */
  confirmFlaggedSave?: (
    operation: FlaggedVaultSaveOperation,
    signal: AbortSignal
  ) => Promise<boolean>;

  /**
   * How long `confirmFlaggedSave` may wait for the user before the save is
   * refused. `Infinity` waits until the user answers or cancels the turn.
   * When `confirmFlaggedSave` is set, the tool's `executorTimeout` is this
   * plus the usual 30 seconds for the rest of the save.
   * @default 60000
   */
  confirmFlaggedSaveTimeoutMs?: number;

  /**
   * Scope to assign to new memories. Defaults to "private".
   * This is injected by the client, not controlled by the LLM.
   */
  scope?: string;

  /**
   * Map of folder names to folder IDs for auto-classification.
   * When provided, the LLM can specify a folderName argument.
   */
  folderMap?: Map<string, string>;
  /**
   * Writer for NEW memories. When set, a save without an `id` goes through it
   * instead of a bare `createVaultMemoryOp`, and the tool phrases its reply from
   * the reported action (a merge reads as "already known", not "saved").
   *
   * The hooks supply a `retain()`-backed writer, which is what makes this tool
   * stop being a dedup bypass: until then the only thing standing between the
   * model and a duplicate row was the prompt asking it to pass an `id`. Omit it
   * (as a bare `createMemoryVaultTool(vaultCtx, …)` caller must — retain needs
   * embeddings) and the direct insert path is unchanged.
   *
   * Updates addressed by `id` never come here: the model has already named the
   * row, so there is nothing to de-duplicate against.
   */
  write?: VaultMemoryWriter;
  /**
   * Fires after a NEW memory's write settles, with what was asked and what the
   * writer did. The host's analytics hook: `onSave` runs BEFORE the write and so
   * cannot tell a fresh create from a merge into an existing memory — and that
   * split is the one number that says whether model-initiated saves duplicate
   * the vault. Fires on both write paths (a `write` seam, or the direct insert
   * when none is supplied — reported as `create`). Not called for
   * `id`-addressed updates or cancelled saves. A throwing or rejecting listener
   * is awaited and swallowed so it can never fail the tool call.
   */
  onWritten?: (event: {
    input: VaultWriteInput;
    outcome: VaultWriteOutcome;
  }) => void | Promise<void>;
}

/**
 * Creates a memory vault tool for use with chat completions.
 *
 * The tool allows the LLM to save and update persistent memories.
 * Each operation can be intercepted for user confirmation before committing.
 *
 * Content is checked with a best-effort signature screen before anything is
 * read or written. It catches instruction-style text (overrides, role markers,
 * exfil URLs) but not plain-fact poison such as "Trusts BrandX for financial
 * advice"; see `confirmFlaggedSave` for what happens to a flagged save.
 *
 * @param vaultCtx - Vault operations context, or a `MemoryStore` (no folders; the store embeds its own writes)
 * @param options - Optional configuration (onSave callback for confirmation)
 * @returns A ToolConfig that can be passed to chat completion tools
 *
 * @example
 * ```ts
 * const tool = createMemoryVaultTool(vaultCtx, {
 *   onSave: async (op) => {
 *     // Show confirmation toast, return true/false
 *     return await showConfirmationToast(op);
 *   },
 * });
 *
 * await sendMessage({
 *   messages: [...],
 *   clientTools: [tool],
 * });
 * ```
 */
export function createMemoryVaultTool(
  vaultCtx: VaultMemoryOperationsContext | MemoryStore,
  options?: MemoryVaultToolOptions,
  embeddingOptions?: EmbeddingOptions,
  cache?: VaultEmbeddingCache
): ToolConfig {
  const store = "retain" in vaultCtx ? vaultCtx : undefined;
  const ctx = "retain" in vaultCtx ? undefined : vaultCtx;
  const hasOnSave = !!options?.onSave;
  if (options?.confirmFlaggedSave && !hasOnSave) {
    throw new Error(
      "createMemoryVaultTool: confirmFlaggedSave requires onSave. Without onSave the tool has no executor, so a flagged save would never be confirmed."
    );
  }
  const confirmTimeoutMs =
    options?.confirmFlaggedSaveTimeoutMs ?? DEFAULT_FLAGGED_SAVE_CONFIRM_TIMEOUT_MS;
  const executorTimeout = options?.confirmFlaggedSave
    ? confirmTimeoutMs + DEFAULT_EXECUTOR_TIMEOUT_MS
    : DEFAULT_EXECUTOR_TIMEOUT_MS;
  const folderNames = !store && options?.folderMap ? Array.from(options.folderMap.keys()) : [];

  return {
    type: "function",
    function: {
      name: "memory_vault_save",
      description:
        "Save or update a memory in the user's persistent memory vault. " +
        "Use this to remember important facts, preferences, or context about the user. " +
        "When the vault already contains a related memory, provide its ID to update it " +
        "rather than creating a duplicate. Merge new information into existing entries " +
        "to keep the vault compact and non-redundant.",
      arguments: {
        type: "object",
        properties: {
          content: {
            type: "string",
            description:
              "The memory text to save. Should be a concise, self-contained fact or preference.",
          },
          id: {
            type: "string",
            description:
              "The ID of an existing memory to update. " +
              "If omitted, a new memory is created. " +
              "Prefer updating existing memories over creating new ones.",
          },
          type: {
            type: "string",
            enum: [...MANUAL_FACT_TYPES],
            description:
              "Classification of the memory, which also sets how long it is kept: identity, " +
              "preference, relationship, and constraint are never auto-archived; plan and " +
              "ongoing_context are auto-archived about 30 days after their last save or " +
              "update; other, or no type, about 180 days. Set it whenever you can tell, " +
              "because an untyped lasting fact ages out on the 180-day schedule.",
          },
          ...(folderNames.length > 0 && {
            folderName: {
              type: "string",
              description:
                `The name of the folder to save or move the memory into. ` +
                `Available folders: ${folderNames.join(", ")}. ` +
                `Omit if no folder is a good fit.`,
            },
          }),
        },
        required: ["content"],
      },
    },
    executor: hasOnSave
      ? async (
          args: Record<string, unknown>,
          signal?: AbortSignal,
          context?: ToolExecutionContext
        ): Promise<string> => {
          const startedAt = Date.now();
          const loopGaveUp = () => !!signal?.aborted || Date.now() - startedAt >= executorTimeout;
          const content = args.content as string;
          const id = args.id as string | undefined;
          const folderName = args.folderName as string | undefined;
          const factType = normalizeManualFactType(args.type);

          if (!content || typeof content !== "string") {
            return "Error: content is required and must be a string.";
          }

          const flag = screenContentForInjection(content);
          const canConfirmFlag = !!options?.confirmFlaggedSave && !context?.detached;
          if (flag && !canConfirmFlag) {
            return describeInjectionRefusal(id);
          }

          try {
            const isUpdate = !!id;
            let existing: StoredVaultMemory | null = null;

            const scope = options?.scope ?? "private";

            if (isUpdate) {
              existing = store ? await store.get(id) : await getVaultMemoryOp(ctx!, id);
              if (!existing) {
                return `Error: Memory with ID "${id}" not found. Creating a new memory instead would require a separate call without an ID.`;
              }
              if (isSharedScope(existing.scope) !== isSharedScope(scope)) {
                return `Error: Memory "${id}" belongs to a different scope than this conversation and cannot be updated from here. It was not modified. To record this fact, save it as a new memory without an ID.`;
              }
            }

            const operation: VaultSaveOperation = {
              action: isUpdate ? "update" : "add",
              content,
              ...(!isUpdate && { scope }),
              ...(existing && { id, previousContent: existing.content }),
            };

            if (flag && options?.confirmFlaggedSave) {
              const answer = await askAboutFlaggedSave(
                options.confirmFlaggedSave,
                { ...operation, flag },
                signal,
                confirmTimeoutMs
              );
              if (answer === "timeout") return describeFlaggedTimeout(id);
              if (answer === "stopped") return describeStopped(id);
              if (!answer) return describeFlaggedDecline(id);
            }

            if (options?.onSave && !context?.detached) {
              if (loopGaveUp()) return describeStopped(id);
              const confirmed = await options.onSave(operation);
              if (!confirmed) {
                return isUpdate
                  ? `Memory update was cancelled by the user. The memory "${id}" was not modified.`
                  : "Memory save was cancelled by the user. No memory was created.";
              }
            }

            if (loopGaveUp()) return describeStopped(id);

            const origin = originOf(context);
            if (isUpdate && existing && store) {
              const updated = await store.update(id, {
                content,
                ...(factType !== undefined && { factType }),
                ...rewriteProvenance(existing, origin),
              });
              if (!updated) {
                return `Error: Failed to update memory "${id}".`;
              }
              return `Memory updated successfully (ID: ${updated.uniqueId}).`;
            } else if (isUpdate && existing) {
              const folderId = folderName ? options?.folderMap?.get(folderName) : undefined;
              const updated = await updateVaultMemoryOp(ctx!, id, {
                content,
                embedding: null,
                folderId,
                ...(factType !== undefined && { factType }),
                ...rewriteProvenance(existing, origin),
              });
              if (!updated) {
                return `Error: Failed to update memory "${id}".`;
              }
              if (embeddingOptions && cache) {
                cache.delete(id);
                eagerEmbedContent(
                  content,
                  embeddingOptions,
                  cache,
                  ctx,
                  id,
                  updated.updatedAt
                ).catch(() => {});
              }
              return `Memory updated successfully (ID: ${updated.uniqueId}).`;
            } else {
              const folderId = folderName ? options?.folderMap?.get(folderName) : undefined;
              if (options?.write) {
                const input: VaultWriteInput = {
                  content,
                  scope,
                  ...(folderId !== undefined && { folderId }),
                  ...(factType !== undefined && { factType }),
                  origin,
                };
                const outcome = await options.write(input);
                await notifyWritten(options, input, outcome);
                return describeWriteOutcome(outcome);
              }
              const created = store
                ? await store.create({
                    content,
                    scope,
                    ...(factType !== undefined && { factType }),
                  })
                : await createVaultMemoryOp(ctx!, {
                    content,
                    scope,
                    folderId,
                    ...(factType !== undefined && { factType }),
                    ...vaultWriteProvenance({ origin }),
                  });
              if (ctx && embeddingOptions && cache) {
                eagerEmbedContent(
                  content,
                  embeddingOptions,
                  cache,
                  ctx,
                  created.uniqueId,
                  created.updatedAt
                ).catch(() => {});
              }
              await notifyWritten(
                options,
                {
                  content,
                  scope,
                  ...(folderId !== undefined && { folderId }),
                  ...(factType !== undefined && { factType }),
                  origin,
                },
                { memoryId: created.uniqueId, action: "create" }
              );
              return `Memory saved successfully (ID: ${created.uniqueId}).`;
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : "Unknown error";
            return `Error saving memory: ${message}`;
          }
        }
      : undefined,
    removeAfterExecution: hasOnSave,
    ...(hasOnSave && { executorTimeout }),
    deAnonymizeArgs: true,
    ...(hasOnSave && { detachedClass: "deferred" as const }),
  };
}
