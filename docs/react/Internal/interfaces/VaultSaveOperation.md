# VaultSaveOperation

Defined in: [src/lib/memoryVault/tool.ts:136](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#136)

Describes a pending vault save operation for UI confirmation.

## Properties

### action

> **action**: `"update"` | `"add"`

Defined in: [src/lib/memoryVault/tool.ts:138](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#138)

Whether this is a new memory or an update to an existing one

***

### content

> **content**: `string`

Defined in: [src/lib/memoryVault/tool.ts:140](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#140)

The memory content to save

***

### id?

> `optional` **id**: `string`

Defined in: [src/lib/memoryVault/tool.ts:144](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#144)

The ID of the memory being updated (only present for updates)

***

### previousContent?

> `optional` **previousContent**: `string`

Defined in: [src/lib/memoryVault/tool.ts:146](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#146)

The previous content of the memory (only present for updates, for diff display)

***

### scope?

> `optional` **scope**: `string`

Defined in: [src/lib/memoryVault/tool.ts:142](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#142)

The scope of the memory (only present for add operations)
