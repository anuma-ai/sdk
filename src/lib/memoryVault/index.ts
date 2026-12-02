/**
 * Memory Vault Module
 *
 * Provides a tool for LLMs to save and update persistent memories
 * in the user's local database. Each operation can be intercepted
 * by the host app for confirmation/cancellation.
 *
 * @example
 * ```ts
 * import { createMemoryVaultTool } from "@anthropic/sdk/lib/memoryVault";
 *
 * const tool = createMemoryVaultTool(vaultCtx, {
 *   onSave: async (op) => showConfirmationToast(op),
 * });
 * ```
 */

export { getVaultEmbeddingCache } from "./embeddingCacheRegistry";
export type {
  MemoryVaultSearchOptions,
  VaultEmbeddingCache,
  VaultSearchResult,
} from "./searchTool";
export {
  createVaultEmbeddingCache,
  DEFAULT_VAULT_CACHE_SIZE,
  eagerEmbedContent,
  preEmbedVaultMemories,
  searchVaultMemories,
} from "./searchTool";
export { createMemoryVaultSearchTool } from "./searchToolExecutor";
export type {
  FlaggedVaultSaveOperation,
  ManualFactType,
  MemoryVaultToolOptions,
  VaultMemoryWriter,
  VaultSaveOperation,
  VaultWriteAction,
  VaultWriteInput,
  VaultWriteOrigin,
  VaultWriteOutcome,
} from "./tool";
export { createMemoryVaultTool, vaultWriteProvenance } from "./tool";
