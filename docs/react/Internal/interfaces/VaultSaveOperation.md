# VaultSaveOperation

Defined in: [src/lib/memoryVault/tool.ts:159](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#159)

Describes a pending vault save operation for UI confirmation.

## Extended by

* [`FlaggedVaultSaveOperation`](FlaggedVaultSaveOperation.md)

## Properties

### action

> **action**: `"update"` | `"add"`

Defined in: [src/lib/memoryVault/tool.ts:161](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#161)

Whether this is a new memory or an update to an existing one

***

### content

> **content**: `string`

Defined in: [src/lib/memoryVault/tool.ts:163](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#163)

The memory content to save

***

### id?

> `optional` **id**: `string`

Defined in: [src/lib/memoryVault/tool.ts:167](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#167)

The ID of the memory being updated (only present for updates)

***

### previousContent?

> `optional` **previousContent**: `string`

Defined in: [src/lib/memoryVault/tool.ts:169](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#169)

The previous content of the memory (only present for updates, for diff display)

***

### scope?

> `optional` **scope**: `string`

Defined in: [src/lib/memoryVault/tool.ts:165](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#165)

The scope of the memory (only present for add operations)
