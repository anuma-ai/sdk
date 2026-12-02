# Overview

React Native hooks for building AI-powered mobile applications.

The `@anuma/sdk/expo` package provides React hooks optimized for
Expo and React Native environments. These hooks exclude web-only
dependencies (like pdfjs-dist) that aren't compatible with React Native.

## Installation & Setup

Before using this package, you must set up polyfills for React Native compatibility.
See the polyfills module documentation for complete setup instructions.

Quick setup summary:

```bash
pnpm install @anuma/sdk web-streams-polyfill react-native-get-random-values @ethersproject/shims buffer
```

Then create an entrypoint file with all required polyfills. See
[ai-example-expo](https://github.com/zeta-chain/ai-example-expo) for a complete
working example.

## Differences from React Package

The Expo package is a lightweight subset of `@anuma/sdk/react`:

* No PDF text extraction (pdfjs-dist is web-only)
* Uses XMLHttpRequest for streaming (fetch streaming isn't supported in RN)

## Authentication

Use `@privy-io/expo` for authentication in React Native:

```typescript
import { PrivyProvider, usePrivy } from "@privy-io/expo";
import { useIdentityToken } from "@privy-io/expo";

// Wrap your app with PrivyProvider
<PrivyProvider appId="your-app-id" clientId="your-client-id">
  <App />
</PrivyProvider>;

// Get identity token for API calls
const { getIdentityToken } = useIdentityToken();
```

## Quick Start

```tsx
import { useIdentityToken } from "@privy-io/expo";
import { useChat } from "@anuma/sdk/expo";

function ChatScreen() {
  const { getIdentityToken } = useIdentityToken();

  const { isLoading, sendMessage, stop } = useChat({
    getToken: getIdentityToken,
    baseUrl: "https://portal.anuma-dev.ai",
    onData: (chunk) => {
      // Handle streaming chunks
      const content =
        typeof chunk === "string"
          ? chunk
          : chunk.choices?.[0]?.delta?.content || "";
      console.log("Received:", content);
    },
    onFinish: () => console.log("Stream finished"),
    onError: (error) => console.error("Error:", error),
  });

  const handleSend = async () => {
    await sendMessage({
      messages: [{ role: "user", content: [{ type: "text", text: "Hello!" }] }],
      model: "fireworks/accounts/fireworks/models/kimi-k2p5",
    });
  };

  return (
    <View>
      <Button onPress={handleSend} disabled={isLoading} title="Send" />
      {isLoading && <Button onPress={stop} title="Stop" />}
    </View>
  );
}
```

## Hooks

| Function | Description |
| ------ | ------ |
| [useChat](Hooks/useChat.md) | A React hook for managing chat completions with authentication. |
| [useChatStorage](Hooks/useChatStorage.md) | A React hook that wraps useChat with automatic message persistence using WatermelonDB. |

## Other

### ActiveStream

Re-exports [ActiveStream](../react/Internal/type-aliases/ActiveStream.md)

***

### addConversationMemoriesOp

Re-exports [addConversationMemoriesOp](../react/Internal/functions/addConversationMemoriesOp.md)

***

### AnswerSource

Re-exports [AnswerSource](../react/Internal/type-aliases/AnswerSource.md)

***

### AnswerSourceStatus

Re-exports [AnswerSourceStatus](../react/Internal/type-aliases/AnswerSourceStatus.md)

***

### ANUMA\_CONVERSATION\_ID

Re-exports [ANUMA\_CONVERSATION\_ID](../react/Internal/variables/ANUMA_CONVERSATION_ID.md)

***

### anumaLastReadSortKey

Re-exports [anumaLastReadSortKey](../react/Internal/functions/anumaLastReadSortKey.md)

***

### AnumaTurn

Re-exports [AnumaTurn](../react/Internal/interfaces/AnumaTurn.md)

***

### anumaTurnContent

Re-exports [anumaTurnContent](../react/Internal/functions/anumaTurnContent.md)

***

### AnumaTurnOrigin

Re-exports [AnumaTurnOrigin](../react/Internal/type-aliases/AnumaTurnOrigin.md)

***

### AppFile

Re-exports [AppFile](../react/Internal/interfaces/AppFile.md)

***

### appFileId

Re-exports [appFileId](../react/Internal/functions/appFileId.md)

***

### AppFileIndex

Re-exports [AppFileIndex](../react/Internal/interfaces/AppFileIndex.md)

***

### AppFileSeedResult

Re-exports [AppFileSeedResult](../react/Internal/interfaces/AppFileSeedResult.md)

***

### archiveVaultMemoryOp

Re-exports [archiveVaultMemoryOp](../react/Internal/functions/archiveVaultMemoryOp.md)

***

### assembleMemoryContext

Re-exports [assembleMemoryContext](../react/Internal/functions/assembleMemoryContext.md)

***

### attachFileContextToLastUserMessage

Re-exports [attachFileContextToLastUserMessage](../react/Internal/functions/attachFileContextToLastUserMessage.md)

***

### AutoExtractMessage

Re-exports [AutoExtractMessage](../react/Internal/interfaces/AutoExtractMessage.md)

***

### AutoExtractor

Re-exports [AutoExtractor](../react/Internal/interfaces/AutoExtractor.md)

***

### backfillMemoryTopicsOp

Re-exports [backfillMemoryTopicsOp](../react/Internal/functions/backfillMemoryTopicsOp.md)

***

### Budget

Re-exports [Budget](../react/Internal/type-aliases/Budget.md)

***

### buildAttachedFilesText

Re-exports [buildAttachedFilesText](../react/Internal/functions/buildAttachedFilesText.md)

***

### CachedChunkVectors

Re-exports [CachedChunkVectors](../react/Internal/interfaces/CachedChunkVectors.md)

***

### CachedServerTools

Re-exports [CachedServerTools](../react/Internal/interfaces/CachedServerTools.md)

***

### capHopsForDensity

Re-exports [capHopsForDensity](../react/Internal/functions/capHopsForDensity.md)

***

### ChatAccount

Re-exports [ChatAccount](../react/Internal/interfaces/ChatAccount.md)

***

### ChatAccountState

Re-exports [ChatAccountState](../react/Internal/type-aliases/ChatAccountState.md)

***

### ChatAttachment

Re-exports [ChatAttachment](../react/Internal/interfaces/ChatAttachment.md)

***

### ChatAttachmentOwnerKind

Re-exports [ChatAttachmentOwnerKind](../react/Internal/type-aliases/ChatAttachmentOwnerKind.md)

***

### ChatAttachments

Re-exports [ChatAttachments](../react/Internal/interfaces/ChatAttachments.md)

***

### ChatBackend

Re-exports [ChatBackend](../react/Internal/interfaces/ChatBackend.md)

***

### ChatBackendFactory

Re-exports [ChatBackendFactory](../react/Internal/type-aliases/ChatBackendFactory.md)

***

### ChatBackendSigner

Re-exports [ChatBackendSigner](../react/Internal/interfaces/ChatBackendSigner.md)

***

### ChatCacheStorage

Re-exports [ChatCacheStorage](../react/Internal/interfaces/ChatCacheStorage.md)

***

### ChatChanges

Re-exports [ChatChanges](../react/Internal/interfaces/ChatChanges.md)

***

### ChatChunkSearchOptions

Re-exports [ChatChunkSearchOptions](../react/Internal/interfaces/ChatChunkSearchOptions.md)

***

### ChatConversation

Re-exports [ChatConversation](../react/Internal/classes/ChatConversation.md)

***

### ChatImport

Re-exports [ChatImport](../react/Internal/interfaces/ChatImport.md)

***

### ChatJson

Re-exports [ChatJson](../react/Internal/type-aliases/ChatJson.md)

***

### ChatKeywordSearchOptions

Re-exports [ChatKeywordSearchOptions](../react/Internal/interfaces/ChatKeywordSearchOptions.md)

***

### ChatListOptions

Re-exports [ChatListOptions](../react/Internal/interfaces/ChatListOptions.md)

***

### ChatMessage

Re-exports [ChatMessage](../react/Internal/classes/ChatMessage.md)

***

### ChatMigrationOptions

Re-exports [ChatMigrationOptions](../react/Internal/interfaces/ChatMigrationOptions.md)

***

### ChatMigrationProgress

Re-exports [ChatMigrationProgress](../react/Internal/interfaces/ChatMigrationProgress.md)

***

### ChatMigrationResult

Re-exports [ChatMigrationResult](../react/Internal/interfaces/ChatMigrationResult.md)

***

### ChatMigrationSkip

Re-exports [ChatMigrationSkip](../react/Internal/interfaces/ChatMigrationSkip.md)

***

### ChatMultipartAttachments

Re-exports [ChatMultipartAttachments](../react/Internal/interfaces/ChatMultipartAttachments.md)

***

### ChatOutboxLocks

Re-exports [ChatOutboxLocks](../react/Internal/interfaces/ChatOutboxLocks.md)

***

### ChatOutboxStorage

Re-exports [ChatOutboxStorage](../react/Internal/interfaces/ChatOutboxStorage.md)

***

### ChatPage

Re-exports [ChatPage](../react/Internal/interfaces/ChatPage.md)

***

### ChatPresignedPart

Re-exports [ChatPresignedPart](../react/Internal/interfaces/ChatPresignedPart.md)

***

### ChatPresignedUrl

Re-exports [ChatPresignedUrl](../react/Internal/interfaces/ChatPresignedUrl.md)

***

### ChatRecord

Re-exports [ChatRecord](../react/Internal/interfaces/ChatRecord.md)

***

### ChatRecordKind

Re-exports [ChatRecordKind](../react/Internal/type-aliases/ChatRecordKind.md)

***

### ChatRef

Re-exports [ChatRef](../react/Internal/interfaces/ChatRef.md)

***

### ChatRevision

Re-exports [ChatRevision](../react/Internal/interfaces/ChatRevision.md)

***

### ChatRole

Re-exports [ChatRole](../react/Internal/type-aliases/ChatRole.md)

***

### ChatSearchHit

Re-exports [ChatSearchHit](../react/Internal/interfaces/ChatSearchHit.md)

***

### ChatSearchOptions

Re-exports [ChatSearchOptions](../react/Internal/interfaces/ChatSearchOptions.md)

***

### ChatSnapshot

Re-exports [ChatSnapshot](../react/Internal/interfaces/ChatSnapshot.md)

***

### chatStorageMigrations

Re-exports [chatStorageMigrations](../react/Internal/variables/chatStorageMigrations.md)

***

### chatStorageSchema

Re-exports [chatStorageSchema](../react/Internal/variables/chatStorageSchema.md)

***

### ChatStore

Re-exports [ChatStore](../react/Internal/interfaces/ChatStore.md)

***

### ChatStoreError

Re-exports [ChatStoreError](../react/Internal/classes/ChatStoreError.md)

***

### ChatTermSearchOptions

Re-exports [ChatTermSearchOptions](../react/Internal/interfaces/ChatTermSearchOptions.md)

***

### ChatTermsPage

Re-exports [ChatTermsPage](../react/Internal/interfaces/ChatTermsPage.md)

***

### ChatWrite

Re-exports [ChatWrite](../react/Internal/interfaces/ChatWrite.md)

***

### chunkAndEmbedAllMessages

Re-exports [chunkAndEmbedAllMessages](../react/Internal/functions/chunkAndEmbedAllMessages.md)

***

### chunkAndEmbedMessage

Re-exports [chunkAndEmbedMessage](../react/Internal/functions/chunkAndEmbedMessage.md)

***

### ChunkingOptions

Re-exports [ChunkingOptions](../react/Internal/interfaces/ChunkingOptions.md)

***

### CHUNKS\_DISCARDED\_ORIGIN

Re-exports [CHUNKS\_DISCARDED\_ORIGIN](../react/Internal/variables/CHUNKS_DISCARDED_ORIGIN.md)

***

### ChunkSearchStats

Re-exports [ChunkSearchStats](../react/Internal/interfaces/ChunkSearchStats.md)

***

### chunkText

Re-exports [chunkText](../react/Internal/functions/chunkText.md)

***

### ChunkVectorCache

Re-exports [ChunkVectorCache](../react/Internal/type-aliases/ChunkVectorCache.md)

***

### classifyCryptoPrice

Re-exports [classifyCryptoPrice](../react/Internal/functions/classifyCryptoPrice.md)

***

### classifyCryptoPriceBatch

Re-exports [classifyCryptoPriceBatch](../react/Internal/functions/classifyCryptoPriceBatch.md)

***

### classifyDecay

Re-exports [classifyDecay](../react/Internal/functions/classifyDecay.md)

***

### classifyInjectionCandidates

Re-exports [classifyInjectionCandidates](../react/Internal/functions/classifyInjectionCandidates.md)

***

### classifyObservationTrend

Re-exports [classifyObservationTrend](../react/Internal/functions/classifyObservationTrend.md)

***

### classifyStockPrice

Re-exports [classifyStockPrice](../react/Internal/functions/classifyStockPrice.md)

***

### classifyStockPriceBatch

Re-exports [classifyStockPriceBatch](../react/Internal/functions/classifyStockPriceBatch.md)

***

### classifyWeather

Re-exports [classifyWeather](../react/Internal/functions/classifyWeather.md)

***

### classifyWeatherBatch

Re-exports [classifyWeatherBatch](../react/Internal/functions/classifyWeatherBatch.md)

***

### classifyWebSearch

Re-exports [classifyWebSearch](../react/Internal/functions/classifyWebSearch.md)

***

### classifyWebSearchBatch

Re-exports [classifyWebSearchBatch](../react/Internal/functions/classifyWebSearchBatch.md)

***

### clearAllEncryptionKeys

Re-exports [clearAllEncryptionKeys](../react/Internal/functions/clearAllEncryptionKeys.md)

***

### clearAllEncryptionState

Re-exports [clearAllEncryptionState](../react/Internal/functions/clearAllEncryptionState.md)

***

### clearConversationMemoriesOp

Re-exports [clearConversationMemoriesOp](../react/Internal/functions/clearConversationMemoriesOp.md)

***

### clearEncryptionKey

Re-exports [clearEncryptionKey](../react/Internal/functions/clearEncryptionKey.md)

***

### clearLazyTitleCache

Re-exports [clearLazyTitleCache](../react/Internal/functions/clearLazyTitleCache.md)

***

### clearModelsCache

Re-exports [clearModelsCache](../react/Internal/functions/clearModelsCache.md)

***

### clearServerToolsCache

Re-exports [clearServerToolsCache](../react/Internal/functions/clearServerToolsCache.md)

***

### consoleLogger

Re-exports [consoleLogger](../react/Internal/variables/consoleLogger.md)

***

### ConsolidationAction

Re-exports [ConsolidationAction](../react/Internal/type-aliases/ConsolidationAction.md)

***

### ConsolidationFallbackReason

Re-exports [ConsolidationFallbackReason](../react/Internal/type-aliases/ConsolidationFallbackReason.md)

***

### ConversationMemoryInput

Re-exports [ConversationMemoryInput](../react/Internal/interfaces/ConversationMemoryInput.md)

***

### ConversationMemoryModel

Re-exports [ConversationMemoryModel](../react/Internal/classes/ConversationMemoryModel.md)

***

### ConversationMemoryOperationsContext

Re-exports [ConversationMemoryOperationsContext](../react/Internal/interfaces/ConversationMemoryOperationsContext.md)

***

### conversationMemoryToStored

Re-exports [conversationMemoryToStored](../react/Internal/functions/conversationMemoryToStored.md)

***

### cosineInt8

Re-exports [cosineInt8](../react/Internal/functions/cosineInt8.md)

***

### countUnreadAnumaTurns

Re-exports [countUnreadAnumaTurns](../react/Internal/functions/countUnreadAnumaTurns.md)

***

### createAppFileIndex

Re-exports [createAppFileIndex](../react/Internal/functions/createAppFileIndex.md)

***

### createAutoExtractor

Re-exports [createAutoExtractor](../react/Internal/functions/createAutoExtractor.md)

***

### CreateAutoExtractorOptions

Re-exports [CreateAutoExtractorOptions](../react/Internal/interfaces/CreateAutoExtractorOptions.md)

***

### createChunkVectorCache

Re-exports [createChunkVectorCache](../react/Internal/functions/createChunkVectorCache.md)

***

### CreateConversationOptions

Re-exports [CreateConversationOptions](../react/Internal/interfaces/CreateConversationOptions.md)

***

### createCryptoPricePreProcessor

Re-exports [createCryptoPricePreProcessor](../react/Internal/functions/createCryptoPricePreProcessor.md)

***

### createDecaySweeper

Re-exports [createDecaySweeper](../react/Internal/functions/createDecaySweeper.md)

***

### CreateDecaySweeperOptions

Re-exports [CreateDecaySweeperOptions](../react/Internal/interfaces/CreateDecaySweeperOptions.md)

***

### createDurableAutoExtractor

Re-exports [createDurableAutoExtractor](../react/Internal/functions/createDurableAutoExtractor.md)

***

### createLlmDecayClassifier

Re-exports [createLlmDecayClassifier](../react/Internal/functions/createLlmDecayClassifier.md)

***

### createLlmNeighborRefiner

Re-exports [createLlmNeighborRefiner](../react/Internal/functions/createLlmNeighborRefiner.md)

***

### createLocalMemoryStore

Re-exports [createLocalMemoryStore](../react/Internal/functions/createLocalMemoryStore.md)

***

### createMemoryEngineTool

Re-exports [createMemoryEngineTool](../react/Internal/functions/createMemoryEngineTool.md)

***

### createMemoryVaultSearchTool

Re-exports [createMemoryVaultSearchTool](../react/Internal/functions/createMemoryVaultSearchTool.md)

***

### createMemoryVaultTool

Re-exports [createMemoryVaultTool](../react/Internal/functions/createMemoryVaultTool.md)

***

### CreateMessageOptions

Re-exports [CreateMessageOptions](../react/Internal/interfaces/CreateMessageOptions.md)

***

### createMessageSourceResolver

Re-exports [createMessageSourceResolver](../react/Internal/functions/createMessageSourceResolver.md)

***

### createPlatformCursorStore

Re-exports [createPlatformCursorStore](../react/Internal/functions/createPlatformCursorStore.md)

***

### createRecallTool

Re-exports [createRecallTool](../react/Internal/functions/createRecallTool.md)

***

### createRemoteChatStore

Re-exports [createRemoteChatStore](../react/Internal/functions/createRemoteChatStore.md)

***

### createRemoteMemoryPersistence

Re-exports [createRemoteMemoryPersistence](../react/Internal/functions/createRemoteMemoryPersistence.md)

***

### createRemoteMemoryPipeline

Re-exports [createRemoteMemoryPipeline](../react/Internal/functions/createRemoteMemoryPipeline.md)

***

### createRemoteMemoryStore

Re-exports [createRemoteMemoryStore](../react/Internal/functions/createRemoteMemoryStore.md)

***

### createSelectPaymentWalletTool

Re-exports [createSelectPaymentWalletTool](../react/Internal/functions/createSelectPaymentWalletTool.md)

***

### CreateSelectPaymentWalletToolOptions

Re-exports [CreateSelectPaymentWalletToolOptions](../react/Internal/type-aliases/CreateSelectPaymentWalletToolOptions.md)

***

### createStockPricePreProcessor

Re-exports [createStockPricePreProcessor](../react/Internal/functions/createStockPricePreProcessor.md)

***

### createVaultAttachments

Re-exports [createVaultAttachments](../react/Internal/functions/createVaultAttachments.md)

***

### createVaultChatBackend

Re-exports [createVaultChatBackend](../react/Internal/functions/createVaultChatBackend.md)

***

### createVaultEmbeddingCache

Re-exports [createVaultEmbeddingCache](../react/Internal/functions/createVaultEmbeddingCache.md)

***

### createVaultFolderOp

Re-exports [createVaultFolderOp](../react/Internal/functions/createVaultFolderOp.md)

***

### CreateVaultFolderOptions

Re-exports [CreateVaultFolderOptions](../react/Internal/interfaces/CreateVaultFolderOptions.md)

***

### createVaultInbox

Re-exports [createVaultInbox](../react/Internal/functions/createVaultInbox.md)

***

### createVaultMediaLibrary

Re-exports [createVaultMediaLibrary](../react/Internal/functions/createVaultMediaLibrary.md)

***

### createVaultMemoriesBatchOp

Re-exports [createVaultMemoriesBatchOp](../react/Internal/functions/createVaultMemoriesBatchOp.md)

***

### createVaultMemoryOp

Re-exports [createVaultMemoryOp](../react/Internal/functions/createVaultMemoryOp.md)

***

### CreateVaultMemoryOptions

Re-exports [CreateVaultMemoryOptions](../react/Internal/interfaces/CreateVaultMemoryOptions.md)

***

### createVaultRealtime

Re-exports [createVaultRealtime](../react/Internal/functions/createVaultRealtime.md)

***

### createWalletPaymentTool

Re-exports [createWalletPaymentTool](../react/Internal/functions/createWalletPaymentTool.md)

***

### CreateWalletPaymentToolOptions

Re-exports [CreateWalletPaymentToolOptions](../react/Internal/type-aliases/CreateWalletPaymentToolOptions.md)

***

### createWeatherPreProcessor

Re-exports [createWeatherPreProcessor](../react/Internal/functions/createWeatherPreProcessor.md)

***

### createWebSearchPreProcessor

Re-exports [createWebSearchPreProcessor](../react/Internal/functions/createWebSearchPreProcessor.md)

***

### CryptoPriceClassification

Re-exports [CryptoPriceClassification](../react/Internal/interfaces/CryptoPriceClassification.md)

***

### CryptoPricePreProcessorOptions

Re-exports [CryptoPricePreProcessorOptions](../react/Internal/interfaces/CryptoPricePreProcessorOptions.md)

***

### DatabaseManager

Re-exports [DatabaseManager](../react/Internal/classes/DatabaseManager.md)

***

### DatabaseManagerLogger

Re-exports [DatabaseManagerLogger](../react/Internal/interfaces/DatabaseManagerLogger.md)

***

### DatabaseManagerOptions

Re-exports [DatabaseManagerOptions](../react/Internal/interfaces/DatabaseManagerOptions.md)

***

### DecayCandidateRaw

Re-exports [DecayCandidateRaw](../react/Internal/interfaces/DecayCandidateRaw.md)

***

### DecayClassifier

Re-exports [DecayClassifier](../react/Internal/interfaces/DecayClassifier.md)

***

### DecayInput

Re-exports [DecayInput](../react/Internal/interfaces/DecayInput.md)

***

### DecayPolicy

Re-exports [DecayPolicy](../react/Internal/interfaces/DecayPolicy.md)

***

### DecaySweeper

Re-exports [DecaySweeper](../react/Internal/interfaces/DecaySweeper.md)

***

### DecaySweepResult

Re-exports [DecaySweepResult](../react/Internal/interfaces/DecaySweepResult.md)

***

### DecayVerdict

Re-exports [DecayVerdict](../react/Internal/type-aliases/DecayVerdict.md)

***

### decodeChunkVector

Re-exports [decodeChunkVector](../react/Internal/functions/decodeChunkVector.md)

***

### decryptConversationTitle

Re-exports [decryptConversationTitle](../react/Internal/functions/decryptConversationTitle.md)

***

### decryptMessageEmbeddingFields

Re-exports [decryptMessageEmbeddingFields](../react/Internal/functions/decryptMessageEmbeddingFields.md)

***

### DEFAULT\_CACHE\_EXPIRATION\_MS

Re-exports [DEFAULT\_CACHE\_EXPIRATION\_MS](../react/Internal/variables/DEFAULT_CACHE_EXPIRATION_MS.md)

***

### DEFAULT\_CHUNK\_CACHE\_SIZE

Re-exports [DEFAULT\_CHUNK\_CACHE\_SIZE](../react/Internal/variables/DEFAULT_CHUNK_CACHE_SIZE.md)

***

### DEFAULT\_CHUNK\_OVERLAP

Re-exports [DEFAULT\_CHUNK\_OVERLAP](../react/Internal/variables/DEFAULT_CHUNK_OVERLAP.md)

***

### DEFAULT\_CHUNK\_SIZE

Re-exports [DEFAULT\_CHUNK\_SIZE](../react/Internal/variables/DEFAULT_CHUNK_SIZE.md)

***

### DEFAULT\_DECAY\_POLICY

Re-exports [DEFAULT\_DECAY\_POLICY](../react/Internal/variables/DEFAULT_DECAY_POLICY.md)

***

### DEFAULT\_MAX\_CLASSIFIER\_CALLS\_PER\_SWEEP

Re-exports [DEFAULT\_MAX\_CLASSIFIER\_CALLS\_PER\_SWEEP](../react/Internal/variables/DEFAULT_MAX_CLASSIFIER_CALLS_PER_SWEEP.md)

***

### DEFAULT\_MIN\_CHUNK\_SIZE

Re-exports [DEFAULT\_MIN\_CHUNK\_SIZE](../react/Internal/variables/DEFAULT_MIN_CHUNK_SIZE.md)

***

### DEFAULT\_PROFILE\_FACETS

Re-exports [DEFAULT\_PROFILE\_FACETS](../react/Internal/variables/DEFAULT_PROFILE_FACETS.md)

***

### DEFAULT\_PROFILE\_FACT\_TYPE\_WEIGHTS

Re-exports [DEFAULT\_PROFILE\_FACT\_TYPE\_WEIGHTS](../react/Internal/variables/DEFAULT_PROFILE_FACT_TYPE_WEIGHTS.md)

***

### DEFAULT\_PROFILE\_PROOF\_ALPHA

Re-exports [DEFAULT\_PROFILE\_PROOF\_ALPHA](../react/Internal/variables/DEFAULT_PROFILE_PROOF_ALPHA.md)

***

### DEFAULT\_PROFILE\_TREND\_MULTIPLIERS

Re-exports [DEFAULT\_PROFILE\_TREND\_MULTIPLIERS](../react/Internal/variables/DEFAULT_PROFILE_TREND_MULTIPLIERS.md)

***

### DEFAULT\_VAULT\_CACHE\_SIZE

Re-exports [DEFAULT\_VAULT\_CACHE\_SIZE](../react/Internal/variables/DEFAULT_VAULT_CACHE_SIZE.md)

***

### deleteAllVaultMemoriesForUserOp

Re-exports [deleteAllVaultMemoriesForUserOp](../react/Internal/functions/deleteAllVaultMemoriesForUserOp.md)

***

### deleteAppFile

Re-exports [deleteAppFile](../react/Internal/functions/deleteAppFile.md)

***

### deleteMessageOp

Re-exports [deleteMessageOp](../react/Internal/functions/deleteMessageOp.md)

***

### deleteSavedTool

Re-exports [deleteSavedTool](../react/Internal/functions/deleteSavedTool.md)

***

### deleteVaultFolderOp

Re-exports [deleteVaultFolderOp](../react/Internal/functions/deleteVaultFolderOp.md)

***

### deleteVaultMemoryOp

Re-exports [deleteVaultMemoryOp](../react/Internal/functions/deleteVaultMemoryOp.md)

***

### dequantizeEmbedding

Re-exports [dequantizeEmbedding](../react/Internal/functions/dequantizeEmbedding.md)

***

### deriveKeyFromSignatureBytes

Re-exports [deriveKeyFromSignatureBytes](../react/Encryption/deriveKeyFromSignatureBytes.md)

***

### deriveMemoryKeyRing

Re-exports [deriveMemoryKeyRing](../react/Internal/functions/deriveMemoryKeyRing.md)

***

### DurableAutoExtractorOptions

Re-exports [DurableAutoExtractorOptions](../react/Internal/interfaces/DurableAutoExtractorOptions.md)

***

### eagerEmbedContent

Re-exports [eagerEmbedContent](../react/Internal/functions/eagerEmbedContent.md)

***

### embedAllMessages

Re-exports [embedAllMessages](../react/Internal/functions/embedAllMessages.md)

***

### EmbeddedWalletSignerFn

Re-exports [EmbeddedWalletSignerFn](../react/Internal/type-aliases/EmbeddedWalletSignerFn.md)

***

### EmbeddingRepairOptions

Re-exports [EmbeddingRepairOptions](../react/Internal/interfaces/EmbeddingRepairOptions.md)

***

### EmbeddingRepairResult

Re-exports [EmbeddingRepairResult](../react/Internal/interfaces/EmbeddingRepairResult.md)

***

### embedMessage

Re-exports [embedMessage](../react/Internal/functions/embedMessage.md)

***

### encodeChunkVector

Re-exports [encodeChunkVector](../react/Internal/functions/encodeChunkVector.md)

***

### EncryptionKeyMissingError

Re-exports [EncryptionKeyMissingError](../react/Internal/classes/EncryptionKeyMissingError.md)

***

### encryptToolCallEventsOp

Re-exports [encryptToolCallEventsOp](../react/Internal/functions/encryptToolCallEventsOp.md)

***

### ensureAnumaConversation

Re-exports [ensureAnumaConversation](../react/Internal/functions/ensureAnumaConversation.md)

***

### ensureDefaultFoldersOp

Re-exports [ensureDefaultFoldersOp](../react/Internal/functions/ensureDefaultFoldersOp.md)

***

### ENTITY\_FANOUT

Re-exports [ENTITY\_FANOUT](../react/Internal/variables/ENTITY_FANOUT.md)

***

### exportInboxPublicKey

Re-exports [exportInboxPublicKey](../react/Internal/functions/exportInboxPublicKey.md)

***

### extractAndLinkEntitiesForMemoriesOp

Re-exports [extractAndLinkEntitiesForMemoriesOp](../react/Internal/functions/extractAndLinkEntitiesForMemoriesOp.md)

***

### extractAndRetain

Re-exports [extractAndRetain](../react/Internal/functions/extractAndRetain.md)

***

### ExtractedCandidate

Re-exports [ExtractedCandidate](../react/Internal/interfaces/ExtractedCandidate.md)

***

### ExtractedEntity

Re-exports [ExtractedEntity](../react/Internal/interfaces/ExtractedEntity.md)

***

### extractEntitiesForMemories

Re-exports [extractEntitiesForMemories](../react/Internal/functions/extractEntitiesForMemories.md)

***

### extractFacts

Re-exports [extractFacts](../react/Internal/functions/extractFacts.md)

***

### ExtractFactsOptions

Re-exports [ExtractFactsOptions](../react/Internal/interfaces/ExtractFactsOptions.md)

***

### ExtractionCursorStore

Re-exports [ExtractionCursorStore](../react/Internal/interfaces/ExtractionCursorStore.md)

***

### ExtractionError

Re-exports [ExtractionError](../react/Internal/classes/ExtractionError.md)

***

### ExtractionErrorCode

Re-exports [ExtractionErrorCode](../react/Internal/type-aliases/ExtractionErrorCode.md)

***

### ExtractionFunnel

Re-exports [ExtractionFunnel](../react/Internal/interfaces/ExtractionFunnel.md)

***

### ExtractionMessageSource

Re-exports [ExtractionMessageSource](../react/Internal/interfaces/ExtractionMessageSource.md)

***

### ExtractionSourceMessage

Re-exports [ExtractionSourceMessage](../react/Internal/interfaces/ExtractionSourceMessage.md)

***

### ExtractionSourceStatus

Re-exports [ExtractionSourceStatus](../react/Internal/type-aliases/ExtractionSourceStatus.md)

***

### ExtractionTimings

Re-exports [ExtractionTimings](../react/Internal/interfaces/ExtractionTimings.md)

***

### ExtractOutcome

Re-exports [ExtractOutcome](../react/Internal/type-aliases/ExtractOutcome.md)

***

### extractReservationReceipts

Re-exports [extractReservationReceipts](../react/Internal/functions/extractReservationReceipts.md)

***

### FactType

Re-exports [FactType](../react/Internal/type-aliases/FactType.md)

***

### FileMetadata

Re-exports [FileMetadata](../react/Internal/interfaces/FileMetadata.md)

***

### FileProcessingReason

Re-exports [FileProcessingReason](../react/Internal/type-aliases/FileProcessingReason.md)

***

### FileProcessingStatus

Re-exports [FileProcessingStatus](../react/Internal/interfaces/FileProcessingStatus.md)

***

### FlaggedVaultSaveOperation

Re-exports [FlaggedVaultSaveOperation](../react/Internal/interfaces/FlaggedVaultSaveOperation.md)

***

### FlushResult

Re-exports [FlushResult](../react/Internal/interfaces/FlushResult.md)

***

### formatFileProcessingNotes

Re-exports [formatFileProcessingNotes](../react/Internal/functions/formatFileProcessingNotes.md)

***

### generateConversationId

Re-exports [generateConversationId](../react/Internal/functions/generateConversationId.md)

***

### generateEmbedding

Re-exports [generateEmbedding](../react/Internal/functions/generateEmbedding.md)

***

### generateEmbeddings

Re-exports [generateEmbeddings](../react/Internal/functions/generateEmbeddings.md)

***

### getAllVaultFoldersOp

Re-exports [getAllVaultFoldersOp](../react/Internal/functions/getAllVaultFoldersOp.md)

***

### getAllVaultMemoriesOp

Re-exports [getAllVaultMemoriesOp](../react/Internal/functions/getAllVaultMemoriesOp.md)

***

### getAllVaultMemoryContentsOp

Re-exports [getAllVaultMemoryContentsOp](../react/Internal/functions/getAllVaultMemoryContentsOp.md)

***

### getAppFile

Re-exports [getAppFile](../react/Internal/functions/getAppFile.md)

***

### getCachedServerTools

Re-exports [getCachedServerTools](../react/Internal/functions/getCachedServerTools.md)

***

### getConversationMemoriesOp

Re-exports [getConversationMemoriesOp](../react/Internal/functions/getConversationMemoriesOp.md)

***

### getConversationsByProjectLazyOp

Re-exports [getConversationsByProjectLazyOp](../react/Internal/functions/getConversationsByProjectLazyOp.md)

***

### getConversationsLazyOp

Re-exports [getConversationsLazyOp](../react/Internal/functions/getConversationsLazyOp.md)

***

### getConversationsPageOp

Re-exports [getConversationsPageOp](../react/Internal/functions/getConversationsPageOp.md)

***

### GetConversationsPageOptions

Re-exports [GetConversationsPageOptions](../react/Internal/interfaces/GetConversationsPageOptions.md)

***

### getDecayCandidatesRawOp

Re-exports [getDecayCandidatesRawOp](../react/Internal/functions/getDecayCandidatesRawOp.md)

***

### getLogger

Re-exports [getLogger](../react/Internal/functions/getLogger.md)

***

### getMemoriesNeedingTopicExtractionOp

Re-exports [getMemoriesNeedingTopicExtractionOp](../react/Internal/functions/getMemoriesNeedingTopicExtractionOp.md)

***

### GetMessagesPageOptions

Re-exports [GetMessagesPageOptions](../react/Internal/interfaces/GetMessagesPageOptions.md)

***

### getServerTools

Re-exports [getServerTools](../react/Internal/functions/getServerTools.md)

***

### getUnfiledVaultMemoriesOp

Re-exports [getUnfiledVaultMemoriesOp](../react/Internal/functions/getUnfiledVaultMemoriesOp.md)

***

### getVaultFolderMemoryCountOp

Re-exports [getVaultFolderMemoryCountOp](../react/Internal/functions/getVaultFolderMemoryCountOp.md)

***

### getVaultMemoriesByIdsOp

Re-exports [getVaultMemoriesByIdsOp](../react/Internal/functions/getVaultMemoriesByIdsOp.md)

***

### getVaultMemoryOp

Re-exports [getVaultMemoryOp](../react/Internal/functions/getVaultMemoryOp.md)

***

### getVaultRankingProjectionsOp

Re-exports [getVaultRankingProjectionsOp](../react/Internal/functions/getVaultRankingProjectionsOp.md)

***

### GraphTraversalOptions

Re-exports [GraphTraversalOptions](../react/Internal/interfaces/GraphTraversalOptions.md)

***

### HARD\_DELETE\_WINDOW\_MS

Re-exports [HARD\_DELETE\_WINDOW\_MS](../react/Internal/variables/HARD_DELETE_WINDOW_MS.md)

***

### hardDeleteDecayedOp

Re-exports [hardDeleteDecayedOp](../react/Internal/functions/hardDeleteDecayedOp.md)

***

### hasEncryptionKey

Re-exports [hasEncryptionKey](../react/Internal/functions/hasEncryptionKey.md)

***

### InboxDeliveryResult

Re-exports [InboxDeliveryResult](../react/Internal/type-aliases/InboxDeliveryResult.md)

***

### InboxItem

Re-exports [InboxItem](../react/Internal/type-aliases/InboxItem.md)

***

### InboxPlaintext

Re-exports [InboxPlaintext](../react/Internal/type-aliases/InboxPlaintext.md)

***

### INFERENCE\_ID\_HEADER

Re-exports [INFERENCE\_ID\_HEADER](../react/Internal/variables/INFERENCE_ID_HEADER.md)

***

### ingestPublishedPhotoMemoriesOp

Re-exports [ingestPublishedPhotoMemoriesOp](../react/Internal/functions/ingestPublishedPhotoMemoriesOp.md)

***

### InjectionClassifierOptions

Re-exports [InjectionClassifierOptions](../react/Internal/interfaces/InjectionClassifierOptions.md)

***

### InjectionReason

Re-exports [InjectionReason](../react/Internal/type-aliases/InjectionReason.md)

***

### InjectionScreenOptions

Re-exports [InjectionScreenOptions](../react/Internal/interfaces/InjectionScreenOptions.md)

***

### injectionSignatureCatalog

Re-exports [injectionSignatureCatalog](../react/Internal/functions/injectionSignatureCatalog.md)

***

### isAttachedFilesText

Re-exports [isAttachedFilesText](../react/Internal/functions/isAttachedFilesText.md)

***

### isDegradedTopicSkip

Re-exports [isDegradedTopicSkip](../react/Internal/functions/isDegradedTopicSkip.md)

***

### isEncrypted

Re-exports [isEncrypted](../react/Internal/functions/isEncrypted.md)

***

### isRecallableMemory

Re-exports [isRecallableMemory](../react/Internal/functions/isRecallableMemory.md)

***

### isRerankerAvailable

Re-exports [isRerankerAvailable](../react/Internal/functions/isRerankerAvailable.md)

***

### LazyStoredConversation

Re-exports [LazyStoredConversation](../react/Internal/interfaces/LazyStoredConversation.md)

***

### listActiveStreams

Re-exports [listActiveStreams](../react/Internal/functions/listActiveStreams.md)

***

### listAppFiles

Re-exports [listAppFiles](../react/Internal/functions/listAppFiles.md)

***

### listEveryAppFile

Re-exports [listEveryAppFile](../react/Internal/functions/listEveryAppFile.md)

***

### LlmDecayClassifierOptions

Re-exports [LlmDecayClassifierOptions](../react/Internal/interfaces/LlmDecayClassifierOptions.md)

***

### LlmNeighborRefinerOptions

Re-exports [LlmNeighborRefinerOptions](../react/Internal/interfaces/LlmNeighborRefinerOptions.md)

***

### loadSavedTools

Re-exports [loadSavedTools](../react/Internal/functions/loadSavedTools.md)

***

### loadSettings

Re-exports [loadSettings](../react/Internal/functions/loadSettings.md)

***

### localChatBackend

Re-exports [localChatBackend](../react/Internal/functions/localChatBackend.md)

***

### LocalMediaItem

Re-exports [LocalMediaItem](../react/Internal/interfaces/LocalMediaItem.md)

***

### LocalMemoryStoreOptions

Re-exports [LocalMemoryStoreOptions](../react/Internal/interfaces/LocalMemoryStoreOptions.md)

***

### LocalMessageAttachment

Re-exports [LocalMessageAttachment](../react/Internal/interfaces/LocalMessageAttachment.md)

***

### Logger

Re-exports [Logger](../react/Internal/interfaces/Logger.md)

***

### LoggerProvider

Re-exports [LoggerProvider](../react/Internal/functions/LoggerProvider.md)

***

### LoggerProviderProps

Re-exports [LoggerProviderProps](../react/Internal/interfaces/LoggerProviderProps.md)

***

### ManualFactType

Re-exports [ManualFactType](../react/Internal/type-aliases/ManualFactType.md)

***

### markAnumaRead

Re-exports [markAnumaRead](../react/Internal/functions/markAnumaRead.md)

***

### maskScopedEmbeddingCache

Re-exports [maskScopedEmbeddingCache](../react/Internal/functions/maskScopedEmbeddingCache.md)

***

### MAX\_HOPS

Re-exports [MAX\_HOPS](../react/Internal/variables/MAX_HOPS.md)

***

### maxVaultAttachmentBytes

Re-exports [maxVaultAttachmentBytes](../react/Internal/variables/maxVaultAttachmentBytes.md)

***

### MediaItem

Re-exports [MediaItem](../react/Internal/interfaces/MediaItem.md)

***

### mediaItemId

Re-exports [mediaItemId](../react/Internal/functions/mediaItemId.md)

***

### MediaItemInput

Re-exports [MediaItemInput](../react/Internal/interfaces/MediaItemInput.md)

***

### MediaSeedOptions

Re-exports [MediaSeedOptions](../react/Internal/interfaces/MediaSeedOptions.md)

***

### MediaSeedResult

Re-exports [MediaSeedResult](../react/Internal/interfaces/MediaSeedResult.md)

***

### MEDIUM\_TTL\_MS

Re-exports [MEDIUM\_TTL\_MS](../react/Internal/variables/MEDIUM_TTL_MS.md)

***

### MemoriesNeedingTopicExtraction

Re-exports [MemoriesNeedingTopicExtraction](../react/Internal/interfaces/MemoriesNeedingTopicExtraction.md)

***

### MEMORY\_KINDS

Re-exports [MEMORY\_KINDS](../react/Internal/variables/MEMORY_KINDS.md)

***

### MEMORY\_LEVELS

Re-exports [MEMORY\_LEVELS](../react/Internal/variables/MEMORY_LEVELS.md)

***

### MemoryAppProfile

Re-exports [MemoryAppProfile](../react/Internal/interfaces/MemoryAppProfile.md)

***

### memoryCipher

Re-exports [memoryCipher](../react/Internal/functions/memoryCipher.md)

***

### MemoryContextItem

Re-exports [MemoryContextItem](../react/Internal/interfaces/MemoryContextItem.md)

***

### MemoryContextLane

Re-exports [MemoryContextLane](../react/Internal/type-aliases/MemoryContextLane.md)

***

### MemoryContextOptions

Re-exports [MemoryContextOptions](../react/Internal/interfaces/MemoryContextOptions.md)

***

### MemoryContextResult

Re-exports [MemoryContextResult](../react/Internal/interfaces/MemoryContextResult.md)

***

### MemoryCounts

Re-exports [MemoryCounts](../react/Internal/interfaces/MemoryCounts.md)

***

### MemoryCreate

Re-exports [MemoryCreate](../react/Internal/type-aliases/MemoryCreate.md)

***

### MemoryDecay

Re-exports [MemoryDecay](../react/Internal/interfaces/MemoryDecay.md)

***

### MemoryDecaySweeperOptions

Re-exports [MemoryDecaySweeperOptions](../react/Internal/type-aliases/MemoryDecaySweeperOptions.md)

***

### MemoryEngineEmbeddingOptions

Re-exports [MemoryEngineEmbeddingOptions](../react/Internal/interfaces/MemoryEngineEmbeddingOptions.md)

***

### MemoryEngineResult

Re-exports [MemoryEngineResult](../react/Internal/interfaces/MemoryEngineResult.md)

***

### MemoryEngineSearchOptions

Re-exports [MemoryEngineSearchOptions](../react/Internal/interfaces/MemoryEngineSearchOptions.md)

***

### MemoryExtractedEvent

Re-exports [MemoryExtractedEvent](../react/Internal/interfaces/MemoryExtractedEvent.md)

***

### MemoryKeyError

Re-exports [MemoryKeyError](../react/Internal/classes/MemoryKeyError.md)

***

### MemoryKeyRing

Re-exports [MemoryKeyRing](../react/Internal/interfaces/MemoryKeyRing.md)

***

### MemoryKind

Re-exports [MemoryKind](../react/Internal/type-aliases/MemoryKind.md)

***

### MemoryLevel

Re-exports [MemoryLevel](../react/Internal/type-aliases/MemoryLevel.md)

***

### MemoryLevelError

Re-exports [MemoryLevelError](../react/Internal/classes/MemoryLevelError.md)

***

### MemoryListOptions

Re-exports [MemoryListOptions](../react/Internal/interfaces/MemoryListOptions.md)

***

### MemoryMaintenance

Re-exports [MemoryMaintenance](../react/Internal/interfaces/MemoryMaintenance.md)

***

### MemoryMigrationOptions

Re-exports [MemoryMigrationOptions](../react/Internal/interfaces/MemoryMigrationOptions.md)

***

### MemoryMigrationProgress

Re-exports [MemoryMigrationProgress](../react/Internal/interfaces/MemoryMigrationProgress.md)

***

### MemoryMigrationResult

Re-exports [MemoryMigrationResult](../react/Internal/interfaces/MemoryMigrationResult.md)

***

### MemoryMigrationSkip

Re-exports [MemoryMigrationSkip](../react/Internal/interfaces/MemoryMigrationSkip.md)

***

### MemoryQuarantinedEvent

Re-exports [MemoryQuarantinedEvent](../react/Internal/interfaces/MemoryQuarantinedEvent.md)

***

### MemoryRecallOptions

Re-exports [MemoryRecallOptions](../react/Internal/type-aliases/MemoryRecallOptions.md)

***

### MemoryRetainOptions

Re-exports [MemoryRetainOptions](../react/Internal/type-aliases/MemoryRetainOptions.md)

***

### MemoryStore

Re-exports [MemoryStore](../react/Internal/interfaces/MemoryStore.md)

***

### MemorySubscribeOptions

Re-exports [MemorySubscribeOptions](../react/Internal/interfaces/MemorySubscribeOptions.md)

***

### MemoryTopic

Re-exports [MemoryTopic](../react/Internal/interfaces/MemoryTopic.md)

***

### MemoryTopicBacklog

Re-exports [MemoryTopicBacklog](../react/Internal/interfaces/MemoryTopicBacklog.md)

***

### MemoryTopicMaintenance

Re-exports [MemoryTopicMaintenance](../react/Internal/interfaces/MemoryTopicMaintenance.md)

***

### MemoryToVerify

Re-exports [MemoryToVerify](../react/Internal/type-aliases/MemoryToVerify.md)

***

### MemoryUpdate

Re-exports [MemoryUpdate](../react/Internal/type-aliases/MemoryUpdate.md)

***

### MemoryVaultSearchOptions

Re-exports [MemoryVaultSearchOptions](../react/Internal/interfaces/MemoryVaultSearchOptions.md)

***

### MemoryVaultToolOptions

Re-exports [MemoryVaultToolOptions](../react/Internal/interfaces/MemoryVaultToolOptions.md)

***

### MemoryVerification

Re-exports [MemoryVerification](../react/Internal/type-aliases/MemoryVerification.md)

***

### MessageAttachmentMigrationOptions

Re-exports [MessageAttachmentMigrationOptions](../react/Internal/interfaces/MessageAttachmentMigrationOptions.md)

***

### MessageAttachmentMigrationResult

Re-exports [MessageAttachmentMigrationResult](../react/Internal/interfaces/MessageAttachmentMigrationResult.md)

***

### MessageSkeleton

Re-exports [MessageSkeleton](../react/Internal/interfaces/MessageSkeleton.md)

***

### migrateChatsToRemote

Re-exports [migrateChatsToRemote](../react/Internal/functions/migrateChatsToRemote.md)

***

### migrateMemoriesToRemote

Re-exports [migrateMemoriesToRemote](../react/Internal/functions/migrateMemoriesToRemote.md)

***

### migrateMessageAttachments

Re-exports [migrateMessageAttachments](../react/Internal/functions/migrateMessageAttachments.md)

***

### moveMemoriesToFolderOp

Re-exports [moveMemoriesToFolderOp](../react/Internal/functions/moveMemoriesToFolderOp.md)

***

### NeighborRefiner

Re-exports [NeighborRefiner](../react/Internal/interfaces/NeighborRefiner.md)

***

### NEVER\_TTL\_MS

Re-exports [NEVER\_TTL\_MS](../react/Internal/variables/NEVER_TTL_MS.md)

***

### NODE\_BUDGET

Re-exports [NODE\_BUDGET](../react/Internal/variables/NODE_BUDGET.md)

***

### noopLogger

Re-exports [noopLogger](../react/Internal/variables/noopLogger.md)

***

### NowSource

Re-exports [NowSource](../react/Internal/type-aliases/NowSource.md)

***

### ObservationTrend

Re-exports [ObservationTrend](../react/Internal/type-aliases/ObservationTrend.md)

***

### ObservationTrendInput

Re-exports [ObservationTrendInput](../react/Internal/interfaces/ObservationTrendInput.md)

***

### onKeyAvailable

Re-exports [onKeyAvailable](../react/Internal/functions/onKeyAvailable.md)

***

### openInboxItem

Re-exports [openInboxItem](../react/Internal/functions/openInboxItem.md)

***

### openInboxSealedText

Re-exports [openInboxSealedText](../react/Internal/functions/openInboxSealedText.md)

***

### parseMedia

Re-exports [parseMedia](../react/Internal/functions/parseMedia.md)

***

### PAST\_EVENT\_GRACE\_MS

Re-exports [PAST\_EVENT\_GRACE\_MS](../react/Internal/variables/PAST_EVENT_GRACE_MS.md)

***

### PaymentWallet

Re-exports [PaymentWallet](../react/Internal/type-aliases/PaymentWallet.md)

***

### PhotoIngestResult

Re-exports [PhotoIngestResult](../react/Internal/interfaces/PhotoIngestResult.md)

***

### PhotoMediaRef

Re-exports [PhotoMediaRef](../react/Internal/interfaces/PhotoMediaRef.md)

***

### PlatformStorage

Re-exports [PlatformStorage](../react/Internal/interfaces/PlatformStorage.md)

***

### PortalLlmAuth

Re-exports [PortalLlmAuth](../react/Internal/interfaces/PortalLlmAuth.md)

***

### PortalLlmFailure

Re-exports [PortalLlmFailure](../react/Internal/interfaces/PortalLlmFailure.md)

***

### PortalLlmFailureReason

Re-exports [PortalLlmFailureReason](../react/Internal/type-aliases/PortalLlmFailureReason.md)

***

### preEmbedVaultMemories

Re-exports [preEmbedVaultMemories](../react/Internal/functions/preEmbedVaultMemories.md)

***

### primaryTopic

Re-exports [primaryTopic](../react/Internal/functions/primaryTopic.md)

***

### PROFILE\_DOC\_VERSION

Re-exports [PROFILE\_DOC\_VERSION](../react/Internal/variables/PROFILE_DOC_VERSION.md)

***

### ProfileConfigFingerprint

Re-exports [ProfileConfigFingerprint](../react/Internal/interfaces/ProfileConfigFingerprint.md)

***

### ProfileDoc

Re-exports [ProfileDoc](../react/Internal/interfaces/ProfileDoc.md)

***

### ProfileFacet

Re-exports [ProfileFacet](../react/Internal/interfaces/ProfileFacet.md)

***

### ProfileFacetKey

Re-exports [ProfileFacetKey](../react/Internal/type-aliases/ProfileFacetKey.md)

***

### ProfileSalienceInput

Re-exports [ProfileSalienceInput](../react/Internal/interfaces/ProfileSalienceInput.md)

***

### ProfileSection

Re-exports [ProfileSection](../react/Internal/interfaces/ProfileSection.md)

***

### PromptPreProcessor

Re-exports [PromptPreProcessor](../react/Internal/type-aliases/PromptPreProcessor.md)

***

### PromptPreProcessorContext

Re-exports [PromptPreProcessorContext](../react/Internal/type-aliases/PromptPreProcessorContext.md)

***

### PublishedPhotoMemory

Re-exports [PublishedPhotoMemory](../react/Internal/interfaces/PublishedPhotoMemory.md)

***

### QuantizedEmbedding

Re-exports [QuantizedEmbedding](../react/Internal/interfaces/QuantizedEmbedding.md)

***

### quantizeEmbedding

Re-exports [quantizeEmbedding](../react/Internal/functions/quantizeEmbedding.md)

***

### QuarantinedMemoryInfo

Re-exports [QuarantinedMemoryInfo](../react/Internal/interfaces/QuarantinedMemoryInfo.md)

***

### queueManager

Re-exports [queueManager](../react/Internal/variables/queueManager.md)

***

### QueueManager

Re-exports [QueueManager](../react/Internal/classes/QueueManager.md)

***

### QueueStatus

Re-exports [QueueStatus](../react/Internal/interfaces/QueueStatus.md)

***

### RankableVaultMemory

Re-exports [RankableVaultMemory](../react/Internal/interfaces/RankableVaultMemory.md)

***

### RankedMemory

Re-exports [RankedMemory](../react/Internal/interfaces/RankedMemory.md)

***

### RankedProfileCandidate

Re-exports [RankedProfileCandidate](../react/Internal/interfaces/RankedProfileCandidate.md)

***

### rankProfileCandidates

Re-exports [rankProfileCandidates](../react/Internal/functions/rankProfileCandidates.md)

***

### readAnumaTurn

Re-exports [readAnumaTurn](../react/Internal/functions/readAnumaTurn.md)

***

### recall

Re-exports [recall](../react/Internal/functions/recall.md)

***

### RECALL\_MAX\_LIMIT

Re-exports [RECALL\_MAX\_LIMIT](../react/Internal/variables/RECALL_MAX_LIMIT.md)

***

### RECALL\_TOOL\_NAME

Re-exports [RECALL\_TOOL\_NAME](../react/Internal/variables/RECALL_TOOL_NAME.md)

***

### RecallContext

Re-exports [RecallContext](../react/Internal/interfaces/RecallContext.md)

***

### RecallDegradation

Re-exports [RecallDegradation](../react/Internal/type-aliases/RecallDegradation.md)

***

### RecallDiagnostics

Re-exports [RecallDiagnostics](../react/Internal/interfaces/RecallDiagnostics.md)

***

### RecallEmptyReason

Re-exports [RecallEmptyReason](../react/Internal/type-aliases/RecallEmptyReason.md)

***

### RecallOptions

Re-exports [RecallOptions](../react/Internal/interfaces/RecallOptions.md)

***

### RecallRefusalReason

Re-exports [RecallRefusalReason](../react/Internal/type-aliases/RecallRefusalReason.md)

***

### RecallResult

Re-exports [RecallResult](../react/Internal/interfaces/RecallResult.md)

***

### RecallScoreScale

Re-exports [RecallScoreScale](../react/Internal/type-aliases/RecallScoreScale.md)

***

### RecallTelemetryCallbacks

Re-exports [RecallTelemetryCallbacks](../react/Internal/interfaces/RecallTelemetryCallbacks.md)

***

### RecallToolCallbacks

Re-exports [RecallToolCallbacks](../react/Internal/interfaces/RecallToolCallbacks.md)

***

### RecallToolOptions

Re-exports [RecallToolOptions](../react/Internal/interfaces/RecallToolOptions.md)

***

### RecallTruncation

Re-exports [RecallTruncation](../react/Internal/interfaces/RecallTruncation.md)

***

### RecencyOptions

Re-exports [RecencyOptions](../react/Internal/interfaces/RecencyOptions.md)

***

### recordVaultMemoryRecallsOp

Re-exports [recordVaultMemoryRecallsOp](../react/Internal/functions/recordVaultMemoryRecallsOp.md)

***

### reencryptMemoryField

Re-exports [reencryptMemoryField](../react/Internal/functions/reencryptMemoryField.md)

***

### reflect

Re-exports [reflect](../react/Internal/functions/reflect.md)

***

### ReflectOptions

Re-exports [ReflectOptions](../react/Internal/interfaces/ReflectOptions.md)

***

### ReflectResult

Re-exports [ReflectResult](../react/Internal/interfaces/ReflectResult.md)

***

### refreshEncryptionKeyIfMatches

Re-exports [refreshEncryptionKeyIfMatches](../react/Internal/functions/refreshEncryptionKeyIfMatches.md)

***

### relinkMemoryTopicsOp

Re-exports [relinkMemoryTopicsOp](../react/Internal/functions/relinkMemoryTopicsOp.md)

***

### RemoteChatStoreOptions

Re-exports [RemoteChatStoreOptions](../react/Internal/interfaces/RemoteChatStoreOptions.md)

***

### RemoteMemoryCandidateOptions

Re-exports [RemoteMemoryCandidateOptions](../react/Internal/interfaces/RemoteMemoryCandidateOptions.md)

***

### RemoteMemoryDecodeFailure

Re-exports [RemoteMemoryDecodeFailure](../react/Internal/interfaces/RemoteMemoryDecodeFailure.md)

***

### RemoteMemoryError

Re-exports [RemoteMemoryError](../react/Internal/classes/RemoteMemoryError.md)

***

### RemoteMemoryListOptions

Re-exports [RemoteMemoryListOptions](../react/Internal/interfaces/RemoteMemoryListOptions.md)

***

### RemoteMemoryMetadataPage

Re-exports [RemoteMemoryMetadataPage](../react/Internal/interfaces/RemoteMemoryMetadataPage.md)

***

### RemoteMemoryMetadataRecord

Re-exports [RemoteMemoryMetadataRecord](../react/Internal/interfaces/RemoteMemoryMetadataRecord.md)

***

### RemoteMemoryPage

Re-exports [RemoteMemoryPage](../react/Internal/interfaces/RemoteMemoryPage.md)

***

### RemoteMemoryPartialCreateError

Re-exports [RemoteMemoryPartialCreateError](../react/Internal/classes/RemoteMemoryPartialCreateError.md)

***

### RemoteMemoryPersistence

Re-exports [RemoteMemoryPersistence](../react/Internal/interfaces/RemoteMemoryPersistence.md)

***

### RemoteMemoryPersistenceOptions

Re-exports [RemoteMemoryPersistenceOptions](../react/Internal/interfaces/RemoteMemoryPersistenceOptions.md)

***

### RemoteMemoryPipeline

Re-exports [RemoteMemoryPipeline](../react/Internal/interfaces/RemoteMemoryPipeline.md)

***

### RemoteMemoryPipelineOptions

Re-exports [RemoteMemoryPipelineOptions](../react/Internal/interfaces/RemoteMemoryPipelineOptions.md)

***

### RemoteMemoryQueryOptions

Re-exports [RemoteMemoryQueryOptions](../react/Internal/interfaces/RemoteMemoryQueryOptions.md)

***

### RemoteMemoryQueryPage

Re-exports [RemoteMemoryQueryPage](../react/Internal/interfaces/RemoteMemoryQueryPage.md)

***

### RemoteMemoryReadFilters

Re-exports [RemoteMemoryReadFilters](../react/Internal/interfaces/RemoteMemoryReadFilters.md)

***

### RemoteMemoryRecord

Re-exports [RemoteMemoryRecord](../react/Internal/interfaces/RemoteMemoryRecord.md)

***

### RemoteMemoryRow

Re-exports [RemoteMemoryRow](../react/Internal/interfaces/RemoteMemoryRow.md)

***

### RemoteMemoryStoreOptions

Re-exports [RemoteMemoryStoreOptions](../react/Internal/interfaces/RemoteMemoryStoreOptions.md)

***

### RemoteMemoryTopic

Re-exports [RemoteMemoryTopic](../react/Internal/interfaces/RemoteMemoryTopic.md)

***

### RemoteMemoryWorkKind

Re-exports [RemoteMemoryWorkKind](../react/Internal/type-aliases/RemoteMemoryWorkKind.md)

***

### RemoteMemoryWorkLease

Re-exports [RemoteMemoryWorkLease](../react/Internal/interfaces/RemoteMemoryWorkLease.md)

***

### RemoteMemoryWorkPersistence

Re-exports [RemoteMemoryWorkPersistence](../react/Internal/interfaces/RemoteMemoryWorkPersistence.md)

***

### RemoteTopicPersistence

Re-exports [RemoteTopicPersistence](../react/Internal/interfaces/RemoteTopicPersistence.md)

***

### requestEncryptionKey

Re-exports [requestEncryptionKey](../react/Internal/functions/requestEncryptionKey.md)

***

### RequestEncryptionKeyOptions

Re-exports [RequestEncryptionKeyOptions](../react/Internal/interfaces/RequestEncryptionKeyOptions.md)

***

### RerankerUnavailableError

Re-exports [RerankerUnavailableError](../react/Internal/classes/RerankerUnavailableError.md)

***

### ReservationReceipt

Re-exports [ReservationReceipt](../react/Internal/type-aliases/ReservationReceipt.md)

***

### restoreVaultMemoryOp

Re-exports [restoreVaultMemoryOp](../react/Internal/functions/restoreVaultMemoryOp.md)

***

### resumeStream

Re-exports [resumeStream](../react/Internal/functions/resumeStream.md)

***

### ResumeStreamOptions

Re-exports [ResumeStreamOptions](../react/Internal/interfaces/ResumeStreamOptions.md)

***

### ResumeStreamResult

Re-exports [ResumeStreamResult](../react/Internal/type-aliases/ResumeStreamResult.md)

***

### retain

Re-exports [retain](../react/Internal/functions/retain.md)

***

### RetainAction

Re-exports [RetainAction](../react/Internal/type-aliases/RetainAction.md)

***

### RetainContext

Re-exports [RetainContext](../react/Internal/interfaces/RetainContext.md)

***

### RetainOptions

Re-exports [RetainOptions](../react/Internal/interfaces/RetainOptions.md)

***

### RetainResult

Re-exports [RetainResult](../react/Internal/interfaces/RetainResult.md)

***

### RetainSource

Re-exports [RetainSource](../react/Internal/type-aliases/RetainSource.md)

***

### saveAppFile

Re-exports [saveAppFile](../react/Internal/functions/saveAppFile.md)

***

### SavedTool

Re-exports [SavedTool](../react/Internal/interfaces/SavedTool.md)

***

### SavedToolData

Re-exports [SavedToolData](../react/Internal/interfaces/SavedToolData.md)

***

### saveSavedTool

Re-exports [saveSavedTool](../react/Internal/functions/saveSavedTool.md)

***

### saveSetting

Re-exports [saveSetting](../react/Internal/functions/saveSetting.md)

***

### ScoreBreakdown

Re-exports [ScoreBreakdown](../react/Internal/interfaces/ScoreBreakdown.md)

***

### scoreProfileSalience

Re-exports [scoreProfileSalience](../react/Internal/functions/scoreProfileSalience.md)

***

### ScoreProfileSalienceOptions

Re-exports [ScoreProfileSalienceOptions](../react/Internal/interfaces/ScoreProfileSalienceOptions.md)

***

### screenCandidatesForInjection

Re-exports [screenCandidatesForInjection](../react/Internal/functions/screenCandidatesForInjection.md)

***

### ScreenedCandidate

Re-exports [ScreenedCandidate](../react/Internal/interfaces/ScreenedCandidate.md)

***

### ScreenResult

Re-exports [ScreenResult](../react/Internal/interfaces/ScreenResult.md)

***

### SDK\_SCHEMA\_VERSION

Re-exports [SDK\_SCHEMA\_VERSION](../react/Internal/variables/SDK_SCHEMA_VERSION.md)

***

### sdkMigrations

Re-exports [sdkMigrations](../react/Internal/variables/sdkMigrations.md)

***

### sdkModelClasses

Re-exports [sdkModelClasses](../react/Internal/variables/sdkModelClasses.md)

***

### sdkSchema

Re-exports [sdkSchema](../react/Internal/variables/sdkSchema.md)

***

### sealLegacyMessageEmbeddingsOp

Re-exports [sealLegacyMessageEmbeddingsOp](../react/Internal/functions/sealLegacyMessageEmbeddingsOp.md)

***

### SearchSource

Re-exports [SearchSource](../react/Internal/interfaces/SearchSource.md)

***

### searchVaultMemories

Re-exports [searchVaultMemories](../react/Internal/functions/searchVaultMemories.md)

***

### seedAppFilesToVault

Re-exports [seedAppFilesToVault](../react/Internal/functions/seedAppFilesToVault.md)

***

### seedEncryptionKeys

Re-exports [seedEncryptionKeys](../react/Internal/functions/seedEncryptionKeys.md)

***

### seedMediaToVault

Re-exports [seedMediaToVault](../react/Internal/functions/seedMediaToVault.md)

***

### SELECT\_PAYMENT\_WALLET\_TOOL\_NAME

Re-exports [SELECT\_PAYMENT\_WALLET\_TOOL\_NAME](../react/Internal/variables/SELECT_PAYMENT_WALLET_TOOL_NAME.md)

***

### SelectPaymentWalletResult

Re-exports [SelectPaymentWalletResult](../react/Internal/type-aliases/SelectPaymentWalletResult.md)

***

### ServerToolsOptions

Re-exports [ServerToolsOptions](../react/Internal/interfaces/ServerToolsOptions.md)

***

### ServerToolsResponse

Re-exports [ServerToolsResponse](../react/Internal/type-aliases/ServerToolsResponse.md)

***

### setLogger

Re-exports [setLogger](../react/Internal/functions/setLogger.md)

***

### setMemoryVisibilityOp

Re-exports [setMemoryVisibilityOp](../react/Internal/functions/setMemoryVisibilityOp.md)

***

### Setting

Re-exports [Setting](../react/Internal/interfaces/Setting.md)

***

### setVaultMemoryEnabledOp

Re-exports [setVaultMemoryEnabledOp](../react/Internal/functions/setVaultMemoryEnabledOp.md)

***

### SHORT\_TTL\_MS

Re-exports [SHORT\_TTL\_MS](../react/Internal/variables/SHORT_TTL_MS.md)

***

### shouldChunkMessage

Re-exports [shouldChunkMessage](../react/Internal/functions/shouldChunkMessage.md)

***

### shouldRecallMemory

Re-exports [shouldRecallMemory](../react/Internal/functions/shouldRecallMemory.md)

***

### SignMessageFn

Re-exports [SignMessageFn](../react/Internal/type-aliases/SignMessageFn.md)

***

### stampTopicsExtractedAtOp

Re-exports [stampTopicsExtractedAtOp](../react/Internal/functions/stampTopicsExtractedAtOp.md)

***

### StockPriceClassification

Re-exports [StockPriceClassification](../react/Internal/interfaces/StockPriceClassification.md)

***

### StockPricePreProcessorOptions

Re-exports [StockPricePreProcessorOptions](../react/Internal/interfaces/StockPricePreProcessorOptions.md)

***

### StoredAnswerSummary

Re-exports [StoredAnswerSummary](../react/Internal/interfaces/StoredAnswerSummary.md)

***

### StoredChatCompletionUsage

Re-exports [StoredChatCompletionUsage](../react/Internal/interfaces/StoredChatCompletionUsage.md)

***

### StoredConversation

Re-exports [StoredConversation](../react/Internal/interfaces/StoredConversation.md)

***

### StoredConversationMemory

Re-exports [StoredConversationMemory](../react/Internal/interfaces/StoredConversationMemory.md)

***

### StoredMessage

Re-exports [StoredMessage](../react/Internal/interfaces/StoredMessage.md)

***

### StoredMessageWithSimilarity

Re-exports [StoredMessageWithSimilarity](../react/Internal/interfaces/StoredMessageWithSimilarity.md)

***

### StoredTopic

Re-exports [StoredTopic](../react/Internal/interfaces/StoredTopic.md)

***

### StoredVaultFolder

Re-exports [StoredVaultFolder](../react/Internal/interfaces/StoredVaultFolder.md)

***

### StoredVaultFolderModel

Re-exports [StoredVaultFolderModel](../react/Internal/classes/StoredVaultFolderModel.md)

***

### StoredVaultMemory

Re-exports [StoredVaultMemory](../react/Internal/interfaces/StoredVaultMemory.md)

***

### StoredVaultMemoryModel

Re-exports [StoredVaultMemoryModel](../react/Internal/classes/StoredVaultMemoryModel.md)

***

### STREAM\_RESUMABLE\_HEADER

Re-exports [STREAM\_RESUMABLE\_HEADER](../react/Internal/variables/STREAM_RESUMABLE_HEADER.md)

***

### streamCancelPath

Re-exports [streamCancelPath](../react/Internal/functions/streamCancelPath.md)

***

### StreamExpiredError

Re-exports [StreamExpiredError](../react/Internal/classes/StreamExpiredError.md)

***

### StreamMetaEvent

Re-exports [StreamMetaEvent](../react/Internal/type-aliases/StreamMetaEvent.md)

***

### streamReplayPath

Re-exports [streamReplayPath](../react/Internal/functions/streamReplayPath.md)

***

### StreamResumeHandle

Re-exports [StreamResumeHandle](../react/Internal/type-aliases/StreamResumeHandle.md)

***

### StreamSmoothingConfig

Re-exports [StreamSmoothingConfig](../react/Internal/type-aliases/StreamSmoothingConfig.md)

***

### stripLegacyChunkTextOp

Re-exports [stripLegacyChunkTextOp](../react/Internal/functions/stripLegacyChunkTextOp.md)

***

### summarizeObservationTrends

Re-exports [summarizeObservationTrends](../react/Internal/functions/summarizeObservationTrends.md)

***

### supersedeVaultMemoryOp

Re-exports [supersedeVaultMemoryOp](../react/Internal/functions/supersedeVaultMemoryOp.md)

***

### synthesizeProfile

Re-exports [synthesizeProfile](../react/Internal/functions/synthesizeProfile.md)

***

### SynthesizeProfileOptions

Re-exports [SynthesizeProfileOptions](../react/Internal/interfaces/SynthesizeProfileOptions.md)

***

### TextChunk

Re-exports [TextChunk](../react/Internal/interfaces/TextChunk.md)

***

### TOOL\_RESULT\_ORIGIN

Re-exports [TOOL\_RESULT\_ORIGIN](../react/Internal/variables/TOOL_RESULT_ORIGIN.md)

***

### TOPIC\_EXTRACTION\_BATCH\_SIZE

Re-exports [TOPIC\_EXTRACTION\_BATCH\_SIZE](../react/Internal/variables/TOPIC_EXTRACTION_BATCH_SIZE.md)

***

### TOPIC\_SALIENCE\_WEIGHTS

Re-exports [TOPIC\_SALIENCE\_WEIGHTS](../react/Internal/variables/TOPIC_SALIENCE_WEIGHTS.md)

***

### TopicExtractionBatchDiagnostics

Re-exports [TopicExtractionBatchDiagnostics](../react/Internal/interfaces/TopicExtractionBatchDiagnostics.md)

***

### TopicExtractionInput

Re-exports [TopicExtractionInput](../react/Internal/interfaces/TopicExtractionInput.md)

***

### TopicExtractionRunResult

Re-exports [TopicExtractionRunResult](../react/Internal/interfaces/TopicExtractionRunResult.md)

***

### TopicExtractOptions

Re-exports [TopicExtractOptions](../react/Internal/interfaces/TopicExtractOptions.md)

***

### TOPICS\_EXTRACTION\_VERSION

Re-exports [TOPICS\_EXTRACTION\_VERSION](../react/Internal/variables/TOPICS_EXTRACTION_VERSION.md)

***

### TopicSalience

Re-exports [TopicSalience](../react/Internal/type-aliases/TopicSalience.md)

***

### TopicSkipReason

Re-exports [TopicSkipReason](../react/Internal/type-aliases/TopicSkipReason.md)

***

### topicWeight

Re-exports [topicWeight](../react/Internal/functions/topicWeight.md)

***

### traverseGraphLane

Re-exports [traverseGraphLane](../react/Internal/functions/traverseGraphLane.md)

***

### TREND\_RECENT\_WINDOW\_DAYS

Re-exports [TREND\_RECENT\_WINDOW\_DAYS](../react/Internal/variables/TREND_RECENT_WINDOW_DAYS.md)

***

### TREND\_STALE\_WINDOW\_DAYS

Re-exports [TREND\_STALE\_WINDOW\_DAYS](../react/Internal/variables/TREND_STALE_WINDOW_DAYS.md)

***

### ttlForType

Re-exports [ttlForType](../react/Internal/functions/ttlForType.md)

***

### TurnCompleteEvent

Re-exports [TurnCompleteEvent](../react/Internal/interfaces/TurnCompleteEvent.md)

***

### TurnSkippedEvent

Re-exports [TurnSkippedEvent](../react/Internal/interfaces/TurnSkippedEvent.md)

***

### UncheckedReason

Re-exports [UncheckedReason](../react/Internal/type-aliases/UncheckedReason.md)

***

### UnverifiableReason

Re-exports [UnverifiableReason](../react/Internal/type-aliases/UnverifiableReason.md)

***

### updateVaultFolderContextOp

Re-exports [updateVaultFolderContextOp](../react/Internal/functions/updateVaultFolderContextOp.md)

***

### updateVaultFolderOp

Re-exports [updateVaultFolderOp](../react/Internal/functions/updateVaultFolderOp.md)

***

### UpdateVaultFolderOptions

Re-exports [UpdateVaultFolderOptions](../react/Internal/interfaces/UpdateVaultFolderOptions.md)

***

### updateVaultMemoryEmbeddingOp

Re-exports [updateVaultMemoryEmbeddingOp](../react/Internal/functions/updateVaultMemoryEmbeddingOp.md)

***

### updateVaultMemoryOp

Re-exports [updateVaultMemoryOp](../react/Internal/functions/updateVaultMemoryOp.md)

***

### UpdateVaultMemoryOptions

Re-exports [UpdateVaultMemoryOptions](../react/Internal/interfaces/UpdateVaultMemoryOptions.md)

***

### useCredits

Re-exports [useCredits](../react/Hooks/useCredits.md)

***

### UseCreditsOptions

Re-exports [UseCreditsOptions](../react/Internal/type-aliases/UseCreditsOptions.md)

***

### UseCreditsResult

Re-exports [UseCreditsResult](../react/Internal/type-aliases/UseCreditsResult.md)

***

### useEncryption

Re-exports [useEncryption](../react/Hooks/useEncryption.md)

***

### useModels

Re-exports [useModels](../react/Hooks/useModels.md)

***

### UseModelsResult

Re-exports [UseModelsResult](../react/Internal/type-aliases/UseModelsResult.md)

***

### VAULT\_SIZE\_HOP\_CAP

Re-exports [VAULT\_SIZE\_HOP\_CAP](../react/Internal/variables/VAULT_SIZE_HOP_CAP.md)

***

### VaultAttachmentCache

Re-exports [VaultAttachmentCache](../react/Internal/interfaces/VaultAttachmentCache.md)

***

### VaultAttachmentJournal

Re-exports [VaultAttachmentJournal](../react/Internal/interfaces/VaultAttachmentJournal.md)

***

### VaultAttachmentOwner

Re-exports [VaultAttachmentOwner](../react/Internal/interfaces/VaultAttachmentOwner.md)

***

### VaultAttachmentRef

Re-exports [VaultAttachmentRef](../react/Internal/interfaces/VaultAttachmentRef.md)

***

### vaultAttachmentRefs

Re-exports [vaultAttachmentRefs](../react/Internal/functions/vaultAttachmentRefs.md)

***

### VaultAttachments

Re-exports [VaultAttachments](../react/Internal/interfaces/VaultAttachments.md)

***

### VaultAttachmentSink

Re-exports [VaultAttachmentSink](../react/Internal/interfaces/VaultAttachmentSink.md)

***

### VaultAttachmentsOptions

Re-exports [VaultAttachmentsOptions](../react/Internal/interfaces/VaultAttachmentsOptions.md)

***

### VaultAttachmentSource

Re-exports [VaultAttachmentSource](../react/Internal/interfaces/VaultAttachmentSource.md)

***

### VaultAttachmentUploadOptions

Re-exports [VaultAttachmentUploadOptions](../react/Internal/interfaces/VaultAttachmentUploadOptions.md)

***

### VaultChatActivity

Re-exports [VaultChatActivity](../react/Internal/interfaces/VaultChatActivity.md)

***

### vaultChatBackend

Re-exports [vaultChatBackend](../react/Internal/functions/vaultChatBackend.md)

***

### VaultChatBackend

Re-exports [VaultChatBackend](../react/Internal/interfaces/VaultChatBackend.md)

***

### VaultChatBackendOptions

Re-exports [VaultChatBackendOptions](../react/Internal/interfaces/VaultChatBackendOptions.md)

***

### vaultChatEntities

Re-exports [vaultChatEntities](../react/Internal/variables/vaultChatEntities.md)

***

### VaultChatEvent

Re-exports [VaultChatEvent](../react/Internal/type-aliases/VaultChatEvent.md)

***

### VaultEmbeddingCache

Re-exports [VaultEmbeddingCache](../react/Internal/type-aliases/VaultEmbeddingCache.md)

***

### VaultEmbeddingExpectation

Re-exports [VaultEmbeddingExpectation](../react/Internal/interfaces/VaultEmbeddingExpectation.md)

***

### VaultFolderOperationsContext

Re-exports [VaultFolderOperationsContext](../react/Internal/interfaces/VaultFolderOperationsContext.md)

***

### VaultInbox

Re-exports [VaultInbox](../react/Internal/interfaces/VaultInbox.md)

***

### VaultMediaLibrary

Re-exports [VaultMediaLibrary](../react/Internal/interfaces/VaultMediaLibrary.md)

***

### VaultMediaLibraryOptions

Re-exports [VaultMediaLibraryOptions](../react/Internal/interfaces/VaultMediaLibraryOptions.md)

***

### vaultMemoryEntities

Re-exports [vaultMemoryEntities](../react/Internal/variables/vaultMemoryEntities.md)

***

### VaultMemoryKind

Re-exports [VaultMemoryKind](../react/Internal/type-aliases/VaultMemoryKind.md)

***

### VaultMemoryOperationsContext

Re-exports [VaultMemoryOperationsContext](../react/Internal/interfaces/VaultMemoryOperationsContext.md)

***

### VaultMemoryProjection

Re-exports [VaultMemoryProjection](../react/Internal/interfaces/VaultMemoryProjection.md)

***

### VaultMemoryVisibility

Re-exports [VaultMemoryVisibility](../react/Internal/type-aliases/VaultMemoryVisibility.md)

***

### VaultMemoryWriter

Re-exports [VaultMemoryWriter](../react/Internal/type-aliases/VaultMemoryWriter.md)

***

### VaultRealtime

Re-exports [VaultRealtime](../react/Internal/interfaces/VaultRealtime.md)

***

### VaultRealtimeEntity

Re-exports [VaultRealtimeEntity](../react/Internal/type-aliases/VaultRealtimeEntity.md)

***

### VaultRealtimeOptions

Re-exports [VaultRealtimeOptions](../react/Internal/interfaces/VaultRealtimeOptions.md)

***

### VaultRealtimeSocket

Re-exports [VaultRealtimeSocket](../react/Internal/interfaces/VaultRealtimeSocket.md)

***

### VaultRealtimeSocketFactory

Re-exports [VaultRealtimeSocketFactory](../react/Internal/type-aliases/VaultRealtimeSocketFactory.md)

***

### VaultSaveOperation

Re-exports [VaultSaveOperation](../react/Internal/interfaces/VaultSaveOperation.md)

***

### VaultSearchResult

Re-exports [VaultSearchResult](../react/Internal/interfaces/VaultSearchResult.md)

***

### VaultWriteAction

Re-exports [VaultWriteAction](../react/Internal/type-aliases/VaultWriteAction.md)

***

### VaultWriteInput

Re-exports [VaultWriteInput](../react/Internal/interfaces/VaultWriteInput.md)

***

### VaultWriteOrigin

Re-exports [VaultWriteOrigin](../react/Internal/interfaces/VaultWriteOrigin.md)

***

### VaultWriteOutcome

Re-exports [VaultWriteOutcome](../react/Internal/interfaces/VaultWriteOutcome.md)

***

### vaultWriteProvenance

Re-exports [vaultWriteProvenance](../react/Internal/functions/vaultWriteProvenance.md)

***

### VerificationSources

Re-exports [VerificationSources](../react/Internal/interfaces/VerificationSources.md)

***

### verifyMemoriesForPublish

Re-exports [verifyMemoriesForPublish](../react/Internal/functions/verifyMemoriesForPublish.md)

***

### VerifyMemoriesForPublishOptions

Re-exports [VerifyMemoriesForPublishOptions](../react/Internal/interfaces/VerifyMemoriesForPublishOptions.md)

***

### WALLET\_PAYMENT\_TOOL\_NAME

Re-exports [WALLET\_PAYMENT\_TOOL\_NAME](../react/Internal/variables/WALLET_PAYMENT_TOOL_NAME.md)

***

### WalletPaymentOutcome

Re-exports [WalletPaymentOutcome](../react/Internal/type-aliases/WalletPaymentOutcome.md)

***

### WalletPaymentPassenger

Re-exports [WalletPaymentPassenger](../react/Internal/type-aliases/WalletPaymentPassenger.md)

***

### WalletPaymentRequest

Re-exports [WalletPaymentRequest](../react/Internal/type-aliases/WalletPaymentRequest.md)

***

### WalletPaymentResult

Re-exports [WalletPaymentResult](../react/Internal/type-aliases/WalletPaymentResult.md)

***

### WalletPoller

Re-exports [WalletPoller](../react/Internal/classes/WalletPoller.md)

***

### WeatherClassification

Re-exports [WeatherClassification](../react/Internal/interfaces/WeatherClassification.md)

***

### WeatherPreProcessorOptions

Re-exports [WeatherPreProcessorOptions](../react/Internal/interfaces/WeatherPreProcessorOptions.md)

***

### WebSearchClassification

Re-exports [WebSearchClassification](../react/Internal/interfaces/WebSearchClassification.md)

***

### WebSearchPreProcessorOptions

Re-exports [WebSearchPreProcessorOptions](../react/Internal/interfaces/WebSearchPreProcessorOptions.md)

***

### WriteFailureReason

Re-exports [WriteFailureReason](../react/Internal/type-aliases/WriteFailureReason.md)

***

### ZETALABS\_MARKETS\_PROFILE

Re-exports [ZETALABS\_MARKETS\_PROFILE](../react/Internal/variables/ZETALABS_MARKETS_PROFILE.md)
