# VaultWriteOrigin

Defined in: [src/lib/memoryVault/tool.ts:58](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#58)

The chat turn a model-initiated save came from; a write without it is the user's own (`source: "manual"`).

## Properties

### messageIds

> **messageIds**: `string`\[]

Defined in: [src/lib/memoryVault/tool.ts:60](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#60)

Stored ids of the turn's messages, empty when the tool ran outside a stored turn.

***

### readExternalContent

> **readExternalContent**: `boolean`

Defined in: [src/lib/memoryVault/tool.ts:62](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#62)

The model had read server tool results or pre-processor context earlier in the turn.

***

### userRequested?

> `optional` **userRequested**: `boolean`

Defined in: [src/lib/memoryVault/tool.ts:64](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#64)

The user's own typed message this turn asked to remember or save something.
