# StreamResumeHandle

> **StreamResumeHandle** = `object`

Defined in: [src/lib/chat/toolLoop.ts:725](https://github.com/anuma-ai/sdk/blob/main/src/lib/chat/toolLoop.ts#725)

Everything resumeStream() needs to replay a detached stream.

## Properties

### apiType

> **apiType**: `Exclude`<`ApiType`, `"auto"`>

Defined in: [src/lib/chat/toolLoop.ts:730](https://github.com/anuma-ai/sdk/blob/main/src/lib/chat/toolLoop.ts#730)

The RESOLVED api type (never "auto") — resolveApiType() already ran inside runToolLoop.

***

### assistantMessageId?

> `optional` **assistantMessageId**: `string`

Defined in: [src/lib/chat/toolLoop.ts:728](https://github.com/anuma-ai/sdk/blob/main/src/lib/chat/toolLoop.ts#728)

The reply id the storage hook writes this turn's answer under, when it chose one.

***

### conversationId?

> `optional` **conversationId**: `string`

Defined in: [src/lib/chat/toolLoop.ts:732](https://github.com/anuma-ai/sdk/blob/main/src/lib/chat/toolLoop.ts#732)

***

### inferenceId

> **inferenceId**: `string`

Defined in: [src/lib/chat/toolLoop.ts:726](https://github.com/anuma-ai/sdk/blob/main/src/lib/chat/toolLoop.ts#726)

***

### model?

> `optional` **model**: `string`

Defined in: [src/lib/chat/toolLoop.ts:731](https://github.com/anuma-ai/sdk/blob/main/src/lib/chat/toolLoop.ts#731)

***

### preProcessed?

> `optional` **preProcessed**: `boolean`

Defined in: [src/lib/chat/toolLoop.ts:734](https://github.com/anuma-ai/sdk/blob/main/src/lib/chat/toolLoop.ts#734)

Whether pre-processors added context to the turn; tool calls the answer leaves for later read it.
