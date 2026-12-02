# FlaggedVaultSaveOperation

Defined in: [src/lib/memoryVault/tool.ts:243](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#243)

A save the injection screen flagged, passed to
[MemoryVaultToolOptions.confirmFlaggedSave](MemoryVaultToolOptions.md#confirmflaggedsave) for the user to decide.

## Extends

* [`VaultSaveOperation`](VaultSaveOperation.md)

## Properties

### action

> **action**: `"update"` | `"add"`

Defined in: [src/lib/memoryVault/tool.ts:228](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#228)

Whether this is a new memory or an update to an existing one

**Inherited from**

[`VaultSaveOperation`](VaultSaveOperation.md).[`action`](VaultSaveOperation.md#action)

***

### content

> **content**: `string`

Defined in: [src/lib/memoryVault/tool.ts:230](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#230)

The memory content to save

**Inherited from**

[`VaultSaveOperation`](VaultSaveOperation.md).[`content`](VaultSaveOperation.md#content)

***

### flag

> **flag**: `object`

Defined in: [src/lib/memoryVault/tool.ts:245](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#245)

Why the screen flagged the content. Carries no content, so it is safe to log.

**reason**

> **reason**: [`InjectionReason`](../type-aliases/InjectionReason.md)

**signature**

> **signature**: `string`

***

### id?

> `optional` **id**: `string`

Defined in: [src/lib/memoryVault/tool.ts:234](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#234)

The ID of the memory being updated (only present for updates)

**Inherited from**

[`VaultSaveOperation`](VaultSaveOperation.md).[`id`](VaultSaveOperation.md#id)

***

### previousContent?

> `optional` **previousContent**: `string`

Defined in: [src/lib/memoryVault/tool.ts:236](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#236)

The previous content of the memory (only present for updates, for diff display)

**Inherited from**

[`VaultSaveOperation`](VaultSaveOperation.md).[`previousContent`](VaultSaveOperation.md#previouscontent)

***

### scope?

> `optional` **scope**: `string`

Defined in: [src/lib/memoryVault/tool.ts:232](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#232)

The scope of the memory (only present for add operations)

**Inherited from**

[`VaultSaveOperation`](VaultSaveOperation.md).[`scope`](VaultSaveOperation.md#scope)
