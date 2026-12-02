# VaultSaveOperation

Defined in: [src/lib/memoryVault/tool.ts:149](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#149)

Describes a pending vault save operation for UI confirmation.

## Properties

### action

> **action**: `"update"` | `"add"`

Defined in: [src/lib/memoryVault/tool.ts:151](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#151)

Whether this is a new memory or an update to an existing one

***

### content

> **content**: `string`

Defined in: [src/lib/memoryVault/tool.ts:153](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#153)

The memory content to save

***

### id?

> `optional` **id**: `string`

Defined in: [src/lib/memoryVault/tool.ts:157](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#157)

The ID of the memory being updated (only present for updates)

***

### previousContent?

> `optional` **previousContent**: `string`

Defined in: [src/lib/memoryVault/tool.ts:159](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#159)

The previous content of the memory (only present for updates, for diff display)

***

### scope?

> `optional` **scope**: `string`

Defined in: [src/lib/memoryVault/tool.ts:155](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#155)

The scope of the memory (only present for add operations)
