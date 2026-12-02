# vaultWriteProvenance

> **vaultWriteProvenance**(`input`: `Pick`<[`VaultWriteInput`](../interfaces/VaultWriteInput.md), `"origin"`>): `object`

Defined in: [src/lib/memoryVault/tool.ts:78](https://github.com/anuma-ai/sdk/blob/main/src/lib/memoryVault/tool.ts#78)

The `source` and `sourceChunkIds` to store a vault write with.

## Parameters

<table>
<thead>
<tr>
<th>Parameter</th>
<th>Type</th>
</tr>
</thead>
<tbody>
<tr>
<td>

`input`

</td>
<td>

`Pick`<[`VaultWriteInput`](../interfaces/VaultWriteInput.md), `"origin"`>

</td>
</tr>
</tbody>
</table>

## Returns

`object`

### source

> **source**: `"manual"` | `"assistant"` | `"assistant-web"`

### sourceChunkIds?

> `optional` **sourceChunkIds**: `string`\[]
