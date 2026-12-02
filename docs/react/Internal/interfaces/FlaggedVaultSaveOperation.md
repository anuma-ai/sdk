# FlaggedVaultSaveOperation

Defined in: [src/lib/memoryVault/tool.ts:176](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#176)

A save the injection screen flagged, passed to
[MemoryVaultToolOptions.confirmFlaggedSave](MemoryVaultToolOptions.md#confirmflaggedsave) for the user to decide.

## Extends

* [`VaultSaveOperation`](VaultSaveOperation.md)

## Properties

### action

> **action**: `"update"` | `"add"`

Defined in: [src/lib/memoryVault/tool.ts:161](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#161)

Whether this is a new memory or an update to an existing one

**Inherited from**

[`VaultSaveOperation`](VaultSaveOperation.md).[`action`](VaultSaveOperation.md#action)

***

### content

> **content**: `string`

Defined in: [src/lib/memoryVault/tool.ts:163](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#163)

The memory content to save

**Inherited from**

[`VaultSaveOperation`](VaultSaveOperation.md).[`content`](VaultSaveOperation.md#content)

***

### flag

> **flag**: `object`

Defined in: [src/lib/memoryVault/tool.ts:178](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#178)

Why the screen flagged the content. Carries no content, so it is safe to log.

**reason**

> **reason**: [`InjectionReason`](../type-aliases/InjectionReason.md)

**signature**

> **signature**: `string`

***

### id?

> `optional` **id**: `string`

Defined in: [src/lib/memoryVault/tool.ts:167](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#167)

The ID of the memory being updated (only present for updates)

**Inherited from**

[`VaultSaveOperation`](VaultSaveOperation.md).[`id`](VaultSaveOperation.md#id)

***

### previousContent?

> `optional` **previousContent**: `string`

Defined in: [src/lib/memoryVault/tool.ts:169](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#169)

The previous content of the memory (only present for updates, for diff display)

**Inherited from**

[`VaultSaveOperation`](VaultSaveOperation.md).[`previousContent`](VaultSaveOperation.md#previouscontent)

***

### scope?

> `optional` **scope**: `string`

Defined in: [src/lib/memoryVault/tool.ts:165](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#165)

The scope of the memory (only present for add operations)

**Inherited from**

[`VaultSaveOperation`](VaultSaveOperation.md).[`scope`](VaultSaveOperation.md#scope)
