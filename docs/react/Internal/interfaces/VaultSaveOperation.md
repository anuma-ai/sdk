# VaultSaveOperation

Defined in: [src/lib/memoryVault/tool.ts:170](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#170)

Describes a pending vault save operation for UI confirmation.

## Properties

### action

> **action**: `"update"` | `"add"`

Defined in: [src/lib/memoryVault/tool.ts:172](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#172)

Whether this is a new memory or an update to an existing one

***

### content

> **content**: `string`

Defined in: [src/lib/memoryVault/tool.ts:174](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#174)

The memory content to save

***

### id?

> `optional` **id**: `string`

Defined in: [src/lib/memoryVault/tool.ts:178](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#178)

The ID of the memory being updated (only present for updates)

***

### previousContent?

> `optional` **previousContent**: `string`

Defined in: [src/lib/memoryVault/tool.ts:180](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#180)

The previous content of the memory (only present for updates, for diff display)

***

### scope?

> `optional` **scope**: `string`

Defined in: [src/lib/memoryVault/tool.ts:176](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#176)

The scope of the memory (only present for add operations)
