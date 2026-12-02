# VaultWriteOrigin

Defined in: [src/lib/memoryVault/tool.ts:57](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#57)

The chat turn a model-initiated save came from; a write without it is the user's own (`source: "manual"`).

## Properties

### messageIds

> **messageIds**: `string`\[]

Defined in: [src/lib/memoryVault/tool.ts:59](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#59)

Stored ids of the turn's messages, empty when the tool ran outside a stored turn.

***

### readExternalContent

> **readExternalContent**: `boolean`

Defined in: [src/lib/memoryVault/tool.ts:61](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#61)

The model had read server tool results or pre-processor context earlier in the turn.

***

### userRequested?

> `optional` **userRequested**: `boolean`

Defined in: [src/lib/memoryVault/tool.ts:63](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#63)

The user's own typed message this turn asked to remember or save something.
