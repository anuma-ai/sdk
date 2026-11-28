# ExtractionSourceMessage

Defined in: [src/lib/memory/durableExtraction.ts:19](https://github.com/anuma-ai/sdk/blob/main/src/lib/memory/durableExtraction.ts#19)

A message a [ExtractionMessageSource](ExtractionMessageSource.md) resolves from a queued id.

## Properties

### content

> **content**: `string`

Defined in: [src/lib/memory/durableExtraction.ts:22](https://github.com/anuma-ai/sdk/blob/main/src/lib/memory/durableExtraction.ts#22)

***

### id

> **id**: `string`

Defined in: [src/lib/memory/durableExtraction.ts:20](https://github.com/anuma-ai/sdk/blob/main/src/lib/memory/durableExtraction.ts#20)

***

### role

> **role**: `"user"` | `"assistant"`

Defined in: [src/lib/memory/durableExtraction.ts:21](https://github.com/anuma-ai/sdk/blob/main/src/lib/memory/durableExtraction.ts#21)

***

### seq

> **seq**: `number`

Defined in: [src/lib/memory/durableExtraction.ts:24](https://github.com/anuma-ai/sdk/blob/main/src/lib/memory/durableExtraction.ts#24)

Position in the conversation; must increase with send order.
