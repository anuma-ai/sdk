# VaultWriteInput

Defined in: [src/lib/memoryVault/tool.ts:64](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#64)

A NEW memory the tool wants written — `id`-addressed updates never come here.

## Properties

### content

> **content**: `string`

Defined in: [src/lib/memoryVault/tool.ts:65](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#65)

***

### factType?

> `optional` **factType**: `"other"` | `"identity"` | `"preference"` | `"relationship"` | `"plan"` | `"ongoing_context"` | `"constraint"`

Defined in: [src/lib/memoryVault/tool.ts:68](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#68)

***

### folderId?

> `optional` **folderId**: `string`

Defined in: [src/lib/memoryVault/tool.ts:67](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#67)

***

### origin?

> `optional` **origin**: [`VaultWriteOrigin`](VaultWriteOrigin.md)

Defined in: [src/lib/memoryVault/tool.ts:70](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#70)

Set by the vault tool for a save the model asked for.

***

### scope

> **scope**: `string`

Defined in: [src/lib/memoryVault/tool.ts:66](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#66)
