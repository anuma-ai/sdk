# VaultSaveOperation

Defined in: [src/lib/memoryVault/tool.ts:226](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#226)

Describes a pending vault save operation for UI confirmation.

## Extended by

* [`FlaggedVaultSaveOperation`](FlaggedVaultSaveOperation.md)

## Properties

### action

> **action**: `"update"` | `"add"`

Defined in: [src/lib/memoryVault/tool.ts:228](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#228)

Whether this is a new memory or an update to an existing one

***

### content

> **content**: `string`

Defined in: [src/lib/memoryVault/tool.ts:230](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#230)

The memory content to save

***

### id?

> `optional` **id**: `string`

Defined in: [src/lib/memoryVault/tool.ts:234](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#234)

The ID of the memory being updated (only present for updates)

***

### previousContent?

> `optional` **previousContent**: `string`

Defined in: [src/lib/memoryVault/tool.ts:236](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#236)

The previous content of the memory (only present for updates, for diff display)

***

### scope?

> `optional` **scope**: `string`

Defined in: [src/lib/memoryVault/tool.ts:232](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#232)

The scope of the memory (only present for add operations)
