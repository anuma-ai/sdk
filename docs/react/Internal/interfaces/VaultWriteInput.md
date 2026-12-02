# VaultWriteInput

Defined in: [src/lib/memoryVault/tool.ts:68](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#68)

A NEW memory the tool wants written — `id`-addressed updates never come here.

## Properties

### content

> **content**: `string`

Defined in: [src/lib/memoryVault/tool.ts:69](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#69)

***

### factType?

> `optional` **factType**: `"other"` | `"identity"` | `"preference"` | `"relationship"` | `"plan"` | `"ongoing_context"` | `"constraint"`

Defined in: [src/lib/memoryVault/tool.ts:72](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#72)

***

### folderId?

> `optional` **folderId**: `string`

Defined in: [src/lib/memoryVault/tool.ts:71](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#71)

***

### origin?

> `optional` **origin**: [`VaultWriteOrigin`](VaultWriteOrigin.md)

Defined in: [src/lib/memoryVault/tool.ts:74](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#74)

Set by the vault tool for a save the model asked for.

***

### scope

> **scope**: `string`

Defined in: [src/lib/memoryVault/tool.ts:70](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#70)
