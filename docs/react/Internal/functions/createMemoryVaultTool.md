# createMemoryVaultTool

> **createMemoryVaultTool**(`vaultCtx`: [`VaultMemoryOperationsContext`](../interfaces/VaultMemoryOperationsContext.md) | [`MemoryStore`](../interfaces/MemoryStore.md), `options?`: [`MemoryVaultToolOptions`](../interfaces/MemoryVaultToolOptions.md), `embeddingOptions?`: [`MemoryEngineEmbeddingOptions`](../interfaces/MemoryEngineEmbeddingOptions.md), `cache?`: [`VaultEmbeddingCache`](../type-aliases/VaultEmbeddingCache.md)): `ToolConfig`

Defined in: [src/lib/memoryVault/tool.ts:235](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#235)

Creates a memory vault tool for use with chat completions.

The tool allows the LLM to save and update persistent memories.
Each operation can be intercepted for user confirmation before committing.

Content is checked with a best-effort signature screen before anything is
read or written. It catches instruction-style text (overrides, role markers,
exfil URLs) but not plain-fact poison such as "Trusts BrandX for financial
advice"; see `confirmFlaggedSave` for what happens to a flagged save.

## Parameters

<table>
<thead>
<tr>
<th>Parameter</th>
<th>Type</th>
<th>Description</th>
</tr>
</thead>
<tbody>
<tr>
<td>

`vaultCtx`

</td>
<td>

[`VaultMemoryOperationsContext`](../interfaces/VaultMemoryOperationsContext.md) | [`MemoryStore`](../interfaces/MemoryStore.md)

</td>
<td>

Vault operations context, or a `MemoryStore` (no folders; the store embeds its own writes)

</td>
</tr>
<tr>
<td>

`options?`

</td>
<td>

[`MemoryVaultToolOptions`](../interfaces/MemoryVaultToolOptions.md)

</td>
<td>

Optional configuration (onSave callback for confirmation)

</td>
</tr>
<tr>
<td>

`embeddingOptions?`

</td>
<td>

[`MemoryEngineEmbeddingOptions`](../interfaces/MemoryEngineEmbeddingOptions.md)

</td>
<td>

‐

</td>
</tr>
<tr>
<td>

`cache?`

</td>
<td>

[`VaultEmbeddingCache`](../type-aliases/VaultEmbeddingCache.md)

</td>
<td>

‐

</td>
</tr>
</tbody>
</table>

## Returns

`ToolConfig`

A ToolConfig that can be passed to chat completion tools

## Example

```ts
const tool = createMemoryVaultTool(vaultCtx, {
  onSave: async (op) => {
    // Show confirmation toast, return true/false
    return await showConfirmationToast(op);
  },
});

await sendMessage({
  messages: [...],
  clientTools: [tool],
});
```
