import type {
  LlmapiChatCompletionTool,
  LlmapiMessage,
  LlmapiResponseReasoning,
  LlmapiResponseUsage,
  LlmapiThinkingOptions,
  LlmapiToolCall,
} from "../../../client";
import type { PiiMatch, PiiRedactor } from "../../pii/redactor";
import type { PromptPreProcessor } from "../preProcessor";
import type { RunHooks } from "../runHooks";
import type { StepFinishEvent } from "../toolLoop";
import type { ApiResponse } from "./strategies/types";
import type { StreamSmoothingConfig } from "./StreamSmoother";
import type { ServerToolCallEvent, ToolCallArgumentsDeltaEvent } from "./utils";

/**
 * `LlmapiResponseUsage` plus the per-step out-of-credits marker. ai-portal
 * (#1146) injects `credits_exhausted: true` into the `usage` object at runtime
 * via MarshalJSON — it is NOT a declared field on the OpenAPI usage schema, so
 * codegen omits it from `LlmapiResponseUsage`. We expose it hand-written here
 * (the runtime value is retained by JSON.parse) and pass it through alongside
 * `credits_used`, so it survives the next codegen. Terminal boolean — passed
 * through as-is, never summed.
 */
export type ResponseUsage = LlmapiResponseUsage & { credits_exhausted?: boolean };

/** Outcome of one server tool the portal ran for an answer. */
export type AnswerSourceStatus = "ok" | "failed" | "rejected" | "canceled";

/** One server tool the portal ran for an answer, with its best outcome. */
export type AnswerSource = { name: string; status: AnswerSourceStatus };

/** Portal summary of an answer; `duration_ms` is portal server time summed across tool-loop rounds, not wall-clock time. */
export type AnswerSummary = {
  duration_ms: number;
  /** Number of distinct server tools that returned ok, not cited pages; show `StoredMessage.sources` for a citation count. */
  source_count: number;
  sources: AnswerSource[];
};

/**
 * Streaming chunk structure received from SSE events (Responses API format)
 */
export type StreamingChunk = {
  id?: string;
  model?: string;
  type?: string;
  delta?: string | { OfString?: string; OfResponseReasoningSummaryDeltaEventDelta?: string };
  usage?: ResponseUsage;
  response?: {
    id?: string;
    model?: string;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cost_micro_usd?: number;
      credits_used?: number;
      credits_exhausted?: boolean;
    };
    /** Checksum of tools used to generate this response */
    tools_checksum?: string;
    /** Tool call events from server-side tool execution */
    tool_call_events?: Array<{
      id?: string;
      type?: string;
      name?: string;
      arguments?: string;
      output?: string;
    }>;
  };
  /** Checksum of tools used to generate this response (top-level for some APIs) */
  tools_checksum?: string;
  answer_summary?: AnswerSummary;
  /** Tool call events from server-side tool execution (top-level for some APIs) */
  tool_call_events?: Array<{
    id?: string;
    type?: string;
    name?: string;
    arguments?: string;
    output?: string;
  }>;
  content_index?: number;
  output_index?: number;
  item?: {
    id?: string;
    type?: string;
    name?: string;
    arguments?: string;
    call_id?: string;
    status?: string;
  };
  item_id?: string;
  call_id?: string;
  arguments?: string;
};

/**
 * Tool executor function type
 */
/* eslint-disable @typescript-eslint/no-redundant-type-constituents -- intentional: allows synchronous return values from tool executors */
export type ToolExecutor = (
  args: Record<string, unknown>,
  signal?: AbortSignal,
  context?: ToolExecutionContext
) => Promise<unknown> | unknown;
/* eslint-enable @typescript-eslint/no-redundant-type-constituents */

/** How the portal treats a call to this device tool while the device is away. */
export type DetachedToolClass = "render" | "deferred";

/** Context for one executor run; `detached` marks a call from an answer finished while the device was away, `assistantText` is the text the model has written in this turn up to and including the reply that made the call. */
export type ToolExecutionContext = {
  detached?: boolean;
  assistantText?: string;
  /** Stored ids of the turn's messages: the user message, and the assistant reply when its id is known up front. */
  messageIds?: string[];
  /** Server tools that returned a result in this turn before the call (for a detached call, in the whole answer). */
  serverTools?: string[];
  /** True when pre-processors added context, such as live search results, to this turn. */
  preProcessed?: boolean;
  /** Text the user typed this turn, never model output; the vault tool reads it to tell a save the user asked for. */
  userText?: string;
};

/**
 * Tool configuration with optional executor
 */
export type ToolConfig = LlmapiChatCompletionTool & {
  /**
   * Function to execute when the tool is called.
   * If provided, the tool will be executed automatically when the LLM calls it.
   * If not provided, an onToolCall event will be emitted instead.
   */
  executor?: ToolExecutor;
  /**
   * Whether to skip sending the tool result back to the model as a continuation.
   * When true, the tool is executed but its result is not fed back to the model.
   * Useful for display-only tools (charts, weather cards) that render client-side
   * and don't need a model follow-up.
   */
  skipContinuation?: boolean;
  /**
   * Whether to remove this tool from the tools list after it has been
   * successfully executed. This prevents smaller models from calling
   * the same tool repeatedly in continuation requests.
   *
   * Only applies when the tool has an executor. The tool is kept if
   * execution fails, allowing the model to retry.
   */
  removeAfterExecution?: boolean;
  /**
   * Remove this tool for the rest of the turn once ANY tool returns a
   * successful result this predicate accepts — its own or another's. Errors
   * never count, as for `removeAfterExecution`.
   *
   * Only results of tools executed on this client are offered; tools the
   * portal runs server-side never reach the predicate. A predicate that throws
   * is treated as not matching.
   *
   * For a family of tools that has to leave together: when one of them
   * declines an out-of-scope request, the model otherwise works through its
   * siblings round after round until the round cap. Give every member the same
   * predicate and the first refusal removes the whole family.
   */
  removeAfterResult?: (result: unknown) => boolean;
  /**
   * Timeout in milliseconds for this tool's executor.
   * Overrides the default 30-second timeout.
   * Set to `Infinity` to disable the timeout (e.g. for interactive tools
   * that wait for user input).
   * @default 30000
   */
  executorTimeout?: number;
  /**
   * When PII redaction is active, de-anonymize this tool's call arguments
   * (restore original values for any `[CATEGORY_n]` placeholders) BEFORE the
   * executor runs, using the same redactor that redacted the request this turn.
   * Opt in only for tools that act on data that stays on the device — e.g.
   * `memory_vault_save`, which must persist the real value, not a placeholder.
   * Leave off for tools that forward arguments off-device (connectors), so PII
   * stays redacted on the wire.
   * @default false
   */
  deAnonymizeArgs?: boolean;
  /**
   * Tool names that this tool depends on. When multiple tools are called in
   * the same response, tools with `dependsOn` will wait for the named tools
   * to finish executing before starting.
   *
   * Example: `display_slides` depends on `create_file` because it reads
   * files from IndexedDB that `create_file` writes.
   */
  dependsOn?: string[];
  /** How the portal handles a call to this tool while the device is away; unset tools pause the turn. */
  detachedClass?: DetachedToolClass;
};

/**
 * Responses API options that can be passed to sendMessage
 */
export type ResponsesApiOptions = {
  /**
   * Controls randomness in the response (0.0 to 2.0).
   * Lower values make output more deterministic.
   */
  temperature?: number;
  /**
   * Maximum number of tokens to generate in the response.
   */
  maxOutputTokens?: number;
  /**
   * Array of tool definitions available to the model.
   * Can include executor functions for automatic tool execution.
   */
  tools?: Array<LlmapiChatCompletionTool | ToolConfig>;
  /**
   * Controls which tool to use: "auto", "any", "none", "required", or a specific tool name.
   */
  toolChoice?: string;
  /**
   * Reasoning configuration for o-series and other reasoning models.
   * Controls reasoning effort and summary output.
   */
  reasoning?: LlmapiResponseReasoning;
  /**
   * Extended thinking configuration.
   * Enables the model to think through complex problems step by step.
   */
  thinking?: LlmapiThinkingOptions;
  /** User-selected image generation model for server-side enforcement. */
  imageModel?: string;
  /**
   * Maximum number of tool execution rounds before forcing the model to respond with text.
   * After this many rounds, `toolChoice` is set to `"none"` on the next continuation,
   * so the model produces a text answer using whatever tool results it has gathered.
   * A hard safety cap of `maxToolRounds + 5` iterations applies on top, in case the
   * model ignores `toolChoice: "none"` and keeps emitting tool calls.
   * @default 20
   */
  maxToolRounds?: number;
};

/**
 * Base arguments for sending a message
 */
export type BaseSendMessageArgs = ResponsesApiOptions & {
  messages: LlmapiMessage[];
  model?: string;
  /**
   * Per-request callback for data chunks. Called in addition to the global
   * `onData` callback if provided in `useChat` options.
   *
   * @param chunk - The content delta from the current chunk
   */
  onData?: (chunk: string) => void;
  /** Groups requests belonging to the same conversation for observability. Pass-through only — not forwarded to the LLM provider. */
  conversationId?: string;
  /**
   * Per-request override for the API path. When set, this request is sent to the
   * given path instead of the model-resolved endpoint. The request/response
   * contract is unchanged — only the path differs. Omit to use the default path.
   */
  endpointOverride?: string;
  /**
   * Per-request override for PII redaction. When set, takes precedence over the
   * hook-level `piiRedaction` for this call only — e.g. pass `false` to disable
   * redaction for a single request, or a specific `PiiRedactor` instance. When
   * omitted, the hook-level setting applies.
   */
  piiRedaction?: boolean | PiiRedactor;
  /**
   * Text the user typed, given to pre-processors in place of the last user message when that message carries injected context.
   */
  preProcessorPrompt?: string;
  /** Stored ids of this turn's messages, passed to tool executors as `ToolExecutionContext.messageIds`. */
  turnMessageIds?: string[];
};

/**
 * Base options for useChat hook
 * @inline
 */
export type BaseUseChatOptions = {
  getToken?: () => Promise<string | null>;
  baseUrl?: string;
  /** Run lifecycle hooks for telemetry and tracing, for example from `createMetricsHooks` */
  hooks?: RunHooks | RunHooks[];
  /**
   * Callback function to be called when a new data chunk is received.
   */
  onData?: (chunk: string) => void;
  /**
   * Callback function to be called when thinking/reasoning content is received.
   * This is called with delta chunks as the model "thinks" through a problem.
   */
  onThinking?: (chunk: string) => void;
  /**
   * Callback function to be called when the chat completion finishes successfully.
   * Receives raw API response - either Responses API or Completions API format.
   */
  onFinish?: (response: ApiResponse) => void;
  /**
   * Callback function to be called when an unexpected error is encountered.
   *
   * **Note:** This callback is NOT called for aborted requests (via `stop()` or
   * component unmount). Aborts are intentional actions and are not considered
   * errors. To detect aborts, check the `error` field in the `sendMessage` result:
   * `result.error === "Request aborted"`.
   *
   * @param error - The error that occurred (never an AbortError)
   */
  onError?: (error: Error) => void;
  /**
   * Callback function to be called when a tool call is requested by the LLM
   * but no executor is registered for it (e.g. server-side tools).
   *
   * @param toolCall - The tool call requested by the LLM
   */
  onToolCall?: (toolCall: LlmapiToolCall) => void;
  /**
   * Callback function to be called when a server-side tool (MCP) is invoked during streaming.
   * Use this to show activity indicators like "Searching..." in the UI.
   *
   * @param toolCall - Info about the server tool being called
   * @param toolCall.name - The tool name (e.g., "BraveSearchMCP_brave_web_search")
   * @param toolCall.status - "started" when tool begins, "completed" when done
   * @param toolCall.arguments - The arguments passed to the tool (JSON string)
   */
  onServerToolCall?: (toolCall: ServerToolCallEvent) => void;
  /**
   * Called with partial tool call arguments as they stream in.
   * Use for live preview of artifacts (HTML, slides) being generated.
   */
  onToolCallArgumentsDelta?: (event: ToolCallArgumentsDeltaEvent) => void;
  /**
   * Controls adaptive output smoothing for streaming responses.
   * Fast models can return text faster than is comfortable to read — smoothing
   * buffers incoming chunks and releases them at a consistent, adaptive pace.
   *
   * - `true` or omitted: enabled with defaults (200→400 chars/sec over 3s)
   * - `false`: disabled, callbacks fire immediately with raw chunks
   * - `StreamSmoothingConfig`: custom speed/ramp configuration
   *
   * @default true
   */
  smoothing?: StreamSmoothingConfig | boolean;
  /**
   * Called after each tool execution round completes.
   * Receives the round index, model content, tool calls, results, and token usage.
   * Useful for progress indicators, cost tracking, and custom early-exit logic.
   */
  onStepFinish?: (event: StepFinishEvent) => void;
  /**
   * Pre-processors run after the last user message is received but before the
   * first LLM request. Each receives the prompt text and a shared embedding
   * (computed once per request) and may return messages to enrich the
   * conversation. See `createWebSearchPreProcessor`,
   * `createCryptoPricePreProcessor`, `createStockPricePreProcessor`,
   * `createWeatherPreProcessor`, or write a custom one matching
   * `PromptPreProcessor`.
   */
  preProcessors?: PromptPreProcessor[];
  /**
   * Enable best-effort, client-side PII obfuscation (NOT a compliance
   * guarantee). Outbound message text is scanned for personally identifiable
   * information (emails, phone numbers, SSNs, credit cards, API keys,
   * addresses) and matches are replaced with tagged placeholders before
   * reaching the LLM provider; both streamed and final responses are
   * de-anonymized automatically.
   *
   * Detection is regex-based and does not cover names, non-text content
   * (images/files/attachments), or model-generated tool-call arguments.
   *
   * - `true`: the hook keeps one redactor and shares placeholder state across
   *   turns (per conversation in `useChatStorage`)
   * - `PiiRedactor` instance: bring your own; tune categories via
   *   `new PiiRedactor({ excludeCategories, extraPatterns })`
   */
  piiRedaction?: boolean | PiiRedactor;
  /**
   * Called with the PII matches found whenever outbound messages are redacted.
   * Useful for surfacing what was redacted to the user. Only fired when
   * `piiRedaction` is active and at least one match was found.
   */
  onPiiRedacted?: (matches: PiiMatch[]) => void;
};

/**
 * Base result type for useChat hook
 */
export type BaseUseChatResult = {
  isLoading: boolean;
  /**
   * Aborts the current streaming request if one is in progress.
   *
   * When a request is aborted, `sendMessage` will return with
   * `{ data: null, error: "Request aborted" }`. The `onError` callback
   * will NOT be called, as aborts are intentional actions, not errors.
   */
  stop: () => void;
};

/**
 * Tool call being accumulated during streaming
 */
export type AccumulatedToolCall = {
  id: string;
  type: string;
  name: string;
  arguments: string;
  status: "pending" | "completed" | "error";
  result?: unknown;
  error?: string;
};

/**
 * Accumulated stream state during SSE processing
 */
export type StreamAccumulator = {
  content: string;
  thinking: string;
  responseId: string;
  responseModel: string;
  usage: Partial<ResponseUsage>;
  toolCalls: Map<string, AccumulatedToolCall>;
  /** Track incomplete reasoning tags across chunks */
  partialReasoningTag?: string;
  /** Track whether we're currently inside a reasoning block */
  insideReasoning?: boolean;
  /**
   * Track if this model uses implicit reasoning start (no opening tag).
   * Some models like Qwen start reasoning immediately without `<think>` tag
   * and only use `</think>` to mark the end.
   * - undefined: not yet determined
   * - true: model uses implicit reasoning (assume inside reasoning until </think>)
   * - false: model uses explicit tags or no reasoning
   */
  implicitReasoningStart?: boolean;
  /**
   * The provider's own `finish_reason` for this response, as sent.
   *
   * Kept verbatim so callers can tell a clean stop from a truncation.
   * `buildFinalResponse` used to synthesize this field from whether any tool
   * calls were present, which made `"length"` indistinguishable from `"stop"`
   * — a completion cut off mid-tool-call looked exactly like a model that had
   * decided it was done. See the truncation guard in `runToolLoop`.
   */
  finishReason?: string;
  /**
   * Response-level terminal state, Responses API only, as sent.
   *
   * `finishReason` above is the *normalized* signal — the Responses strategy
   * sets it to `"length"` only for `incomplete_details.reason ===
   * "max_output_tokens"`, because that is the one case the tool loop treats as
   * a truncation. These two fields keep the unnormalized terminal state so
   * `buildFinalResponse` can put it back on the response, where a caller can
   * read it. Without them a Responses consumer cannot see truncation at all,
   * while a completions consumer reads `choices[0].finish_reason` (#805).
   *
   * Absent on the completions path, which has no equivalent envelope.
   */
  responseStatus?: string;
  /** Reason accompanying `responseStatus === "incomplete"`, e.g. `"max_output_tokens"`. */
  incompleteReason?: string;
  /** Checksum of tools used to generate this response */
  toolsChecksum?: string;
  /** Image model the portal resolved when an image-generation tool ran */
  imageModel?: string;
  /** Tool call events from server-side tool execution */
  toolCallEvents?: Array<{
    id: string;
    name: string;
    arguments: string;
    output: string;
  }>;
  answerSummary?: AnswerSummary;
};
