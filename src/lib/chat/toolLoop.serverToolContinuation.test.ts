import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as sseModule from "../../client/core/serverSentEvents.gen";
import type { LlmapiMessage } from "../../client";
import * as embeddingsModule from "../memoryEngine/embeddings";
import type { ModelCallStartEvent } from "./runHooks";
import { runToolLoop } from "./toolLoop";
import { getAnswerSummary } from "./useChat/strategies/types";
import type { AnswerSummary, ToolExecutionContext } from "./useChat/types";

vi.mock("../../client/core/serverSentEvents.gen", async (importOriginal) => {
  const orig = await importOriginal<typeof sseModule>();
  return { ...orig, createSseClient: vi.fn() };
});

vi.mock("../memoryEngine/embeddings", async (importOriginal) => {
  const orig = await importOriginal<typeof embeddingsModule>();
  return { ...orig, generateEmbedding: vi.fn() };
});

const mockCreateSseClient = vi.mocked(sseModule.createSseClient);
const mockGenerateEmbedding = vi.mocked(embeddingsModule.generateEmbedding);

type ToolCallEvent = { id: string; name: string; arguments: string; output?: string };

function makeClientToolStream(opts: {
  callId: string;
  name: string;
  toolCallEvents: ToolCallEvent[];
  answerSummary?: AnswerSummary;
}) {
  return (async function* () {
    yield { type: "response.created", response: { id: "r", model: "m" } };
    yield {
      type: "response.output_item.added",
      item: {
        id: `item_${opts.callId}`,
        call_id: opts.callId,
        type: "function_call",
        name: opts.name,
        arguments: "",
      },
    };
    yield {
      type: "response.function_call_arguments.done",
      item_id: `item_${opts.callId}`,
      call_id: opts.callId,
      arguments: "{}",
    };
    if (opts.answerSummary) yield { usage: {}, answer_summary: opts.answerSummary };
    yield {
      type: "response.completed",
      response: {
        usage: { input_tokens: 10, output_tokens: 10 },
        tool_call_events: opts.toolCallEvents,
      },
    };
  })();
}

function makeTextStream(text: string, answerSummary?: AnswerSummary) {
  return (async function* () {
    yield { type: "response.created", response: { id: "r", model: "m" } };
    yield { type: "response.output_text.delta", delta: { OfString: text } };
    if (answerSummary) yield { usage: {}, answer_summary: answerSummary };
    yield {
      type: "response.completed",
      response: { usage: { input_tokens: 1, output_tokens: 1 } },
    };
  })();
}

const confirmTool = {
  type: "function" as const,
  function: { name: "prompt_user_confirm", parameters: { type: "object", properties: {} } },
  executor: async () => ({ confirmed: true }),
};

const findEvent: ToolCallEvent = {
  id: "s1",
  name: "AnumaPaymentsMCP-anuma_find_restaurant",
  arguments: '{"query":"sushi"}',
  output: '{"restaurants":[{"id":"r42"}]}',
};

async function captureRequestInputs(): Promise<LlmapiMessage[][]> {
  const inputs: LlmapiMessage[][] = [];
  const result = await runToolLoop({
    messages: [{ role: "user", content: [{ type: "text", text: "book sushi for two" }] }],
    model: "test-model",
    token: "token",
    tools: [confirmTool],
    hooks: {
      beforeModelCall: (e: ModelCallStartEvent) => {
        inputs.push((e.requestBody as { input: LlmapiMessage[] }).input);
      },
    },
  });
  expect(result.error).toBeNull();
  return inputs;
}

function toolCallIndex(input: LlmapiMessage[], id: string): number {
  return input.findIndex((m) => m.tool_calls?.some((tc) => tc.id === id));
}

function toolResultIndex(input: LlmapiMessage[], id: string): number {
  return input.findIndex((m) => m.role === "tool" && m.tool_call_id === id);
}

describe("runToolLoop continuation keeps server-executed tool results", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGenerateEmbedding.mockResolvedValue([0.1]);
  });

  it("sends the round's server tool calls and outputs before the client tool call", async () => {
    mockCreateSseClient
      .mockReturnValueOnce({
        stream: makeClientToolStream({
          callId: "c1",
          name: "prompt_user_confirm",
          toolCallEvents: [
            findEvent,
            { id: "c1", name: "prompt_user_confirm", arguments: "{}", output: "" },
          ],
        }),
      } as never)
      .mockReturnValueOnce({ stream: makeTextStream("booked") } as never);

    const inputs = await captureRequestInputs();
    expect(inputs).toHaveLength(2);
    const continuation = inputs[1];

    const serverCall = toolCallIndex(continuation, "s1");
    const serverResult = toolResultIndex(continuation, "s1");
    const clientCall = toolCallIndex(continuation, "c1");
    const clientResult = toolResultIndex(continuation, "c1");

    expect(serverCall).toBeGreaterThan(-1);
    expect(continuation[serverCall].tool_calls).toEqual([
      {
        id: "s1",
        type: "function",
        function: { name: findEvent.name, arguments: findEvent.arguments },
      },
    ]);
    expect(continuation[serverResult].content).toEqual([{ type: "text", text: findEvent.output }]);
    expect(serverCall).toBeLessThan(serverResult);
    expect(serverResult).toBeLessThan(clientCall);
    expect(clientCall).toBeLessThan(clientResult);
  });

  it("keeps a server tool that returned an empty result", async () => {
    const emptyEvent: ToolCallEvent = {
      id: "s3",
      name: "AnumaPaymentsMCP-anuma_find_restaurant",
      arguments: '{"query":"nothing"}',
      output: "",
    };
    mockCreateSseClient
      .mockReturnValueOnce({
        stream: makeClientToolStream({
          callId: "c1",
          name: "prompt_user_confirm",
          toolCallEvents: [emptyEvent, { id: "c1", name: "prompt_user_confirm", arguments: "{}" }],
        }),
      } as never)
      .mockReturnValueOnce({ stream: makeTextStream("done") } as never);

    const continuation = (await captureRequestInputs())[1];

    expect(toolCallIndex(continuation, "s3")).toBeGreaterThan(-1);
    expect(continuation[toolResultIndex(continuation, "s3")].content).toEqual([
      { type: "text", text: "" },
    ]);
  });

  it("strips generated image URLs from a server image tool's result", async () => {
    const imageEvent: ToolCallEvent = {
      id: "s4",
      name: "AnumaMediaMCP-anuma_create_image",
      arguments: '{"prompt":"a cat"}',
      output: '{"output_images":[{"url":"https://x.test/cat.png"}],"model":"m1"}',
    };
    mockCreateSseClient
      .mockReturnValueOnce({
        stream: makeClientToolStream({
          callId: "c1",
          name: "prompt_user_confirm",
          toolCallEvents: [imageEvent, { id: "c1", name: "prompt_user_confirm", arguments: "{}" }],
        }),
      } as never)
      .mockReturnValueOnce({ stream: makeTextStream("done") } as never);

    const continuation = (await captureRequestInputs())[1];

    expect(continuation[toolResultIndex(continuation, "s4")].content).toEqual([
      { type: "text", text: '{"model":"m1"}' },
    ]);
  });

  it("does not repeat a server tool call the portal reports again on a later round", async () => {
    const availabilityEvent: ToolCallEvent = {
      id: "s2",
      name: "AnumaPaymentsMCP-anuma_check_restaurant_availability",
      arguments: '{"id":"r42"}',
      output: '{"slots":["19:00"]}',
    };
    mockCreateSseClient
      .mockReturnValueOnce({
        stream: makeClientToolStream({
          callId: "c1",
          name: "prompt_user_confirm",
          toolCallEvents: [findEvent, { id: "c1", name: "prompt_user_confirm", arguments: "{}" }],
        }),
      } as never)
      .mockReturnValueOnce({
        stream: makeClientToolStream({
          callId: "c2",
          name: "prompt_user_confirm",
          toolCallEvents: [
            findEvent,
            availabilityEvent,
            { id: "c2", name: "prompt_user_confirm", arguments: "{}" },
          ],
        }),
      } as never)
      .mockReturnValueOnce({ stream: makeTextStream("booked") } as never);

    const inputs = await captureRequestInputs();
    expect(inputs).toHaveLength(3);
    const last = inputs[2];

    const countCalls = (id: string) =>
      last.filter((m) => m.tool_calls?.some((tc) => tc.id === id)).length;
    const countResults = (id: string) =>
      last.filter((m) => m.role === "tool" && m.tool_call_id === id).length;

    expect(countCalls("s1")).toBe(1);
    expect(countResults("s1")).toBe(1);
    expect(countCalls("s2")).toBe(1);
    expect(countResults("s2")).toBe(1);
    expect(toolResultIndex(last, "c1")).toBeLessThan(toolCallIndex(last, "s2"));
    expect(toolResultIndex(last, "s2")).toBeLessThan(toolCallIndex(last, "c2"));
  });
});

describe("runToolLoop answer_summary across continuation rounds", () => {
  const searchSource = { name: "AnumaSearchMCP-anuma_text_search", status: "ok" } as const;
  const firstRound: AnswerSummary = { duration_ms: 1000, source_count: 1, sources: [searchSource] };
  const secondRound: AnswerSummary = { duration_ms: 500, source_count: 0, sources: [] };
  const clientToolRound = () =>
    makeClientToolStream({
      callId: "c1",
      name: "prompt_user_confirm",
      toolCallEvents: [{ id: "c1", name: "prompt_user_confirm", arguments: "{}" }],
      answerSummary: firstRound,
    });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockGenerateEmbedding.mockResolvedValue([0.1]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function runBooking(onStreamRetry?: () => void) {
    const promise = runToolLoop({
      messages: [{ role: "user", content: [{ type: "text", text: "book sushi for two" }] }],
      model: "test-model",
      token: "token",
      tools: [confirmTool],
      onStreamRetry,
    });
    await vi.runAllTimersAsync();
    const result = await promise;
    expect(result.error).toBeNull();
    return getAnswerSummary(result.data!);
  }

  it("keeps an earlier round's sources and sums durations", async () => {
    mockCreateSseClient
      .mockReturnValueOnce({ stream: clientToolRound() } as never)
      .mockReturnValueOnce({ stream: makeTextStream("booked", secondRound) } as never);

    expect(await runBooking()).toEqual({
      duration_ms: 1500,
      source_count: 1,
      sources: [searchSource],
    });
  });

  it("counts a retried round's duration once", async () => {
    const failedAttempt = (async function* () {
      yield { type: "response.created", response: { id: "r", model: "m" } };
      yield { usage: {}, answer_summary: secondRound };
      throw new Error("terminated");
    })();
    mockCreateSseClient
      .mockReturnValueOnce({ stream: clientToolRound() } as never)
      .mockReturnValueOnce({ stream: failedAttempt } as never)
      .mockReturnValueOnce({ stream: makeTextStream("booked", secondRound) } as never);
    const onStreamRetry = vi.fn();

    const summary = await runBooking(onStreamRetry);

    expect(onStreamRetry).toHaveBeenCalledTimes(1);
    expect(summary?.duration_ms).toBe(1500);
  });
});

describe("runToolLoop tool execution context", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGenerateEmbedding.mockResolvedValue([0.1]);
  });

  async function contextOfCall(opts: {
    answerSummary?: AnswerSummary;
    turnMessageIds?: string[];
    preProcessed?: boolean;
  }): Promise<ToolExecutionContext | undefined> {
    let seen: ToolExecutionContext | undefined;
    mockCreateSseClient
      .mockReturnValueOnce({
        stream: makeClientToolStream({
          callId: "c1",
          name: "memory_vault_save",
          toolCallEvents: [],
          answerSummary: opts.answerSummary,
        }),
      } as never)
      .mockReturnValueOnce({ stream: makeTextStream("saved") } as never);
    const result = await runToolLoop({
      messages: [{ role: "user", content: [{ type: "text", text: "remember this" }] }],
      model: "test-model",
      token: "token",
      tools: [
        {
          type: "function" as const,
          function: { name: "memory_vault_save", parameters: { type: "object", properties: {} } },
          executor: (_args: unknown, _signal?: AbortSignal, context?: ToolExecutionContext) => {
            seen = context;
            return "ok";
          },
        },
      ],
      ...(opts.turnMessageIds && { turnMessageIds: opts.turnMessageIds }),
      ...(opts.preProcessed !== undefined && {
        preProcessors: [
          async () =>
            opts.preProcessed
              ? [{ role: "system" as const, content: [{ type: "text" as const, text: "news" }] }]
              : [],
        ],
      }),
    });
    expect(result.error).toBeNull();
    return seen;
  }

  it("names the server tools that answered before the call, skipping failed ones", async () => {
    const context = await contextOfCall({
      answerSummary: {
        duration_ms: 10,
        source_count: 1,
        sources: [
          { name: "AnumaJinaMCP-search_web", status: "ok" },
          { name: "AnumaSearchMCP-anuma_scrape_url", status: "failed" },
        ],
      },
    });
    expect(context?.serverTools).toEqual(["AnumaJinaMCP-search_web"]);
    expect(context?.preProcessed).toBeUndefined();
  });

  it("passes the turn's message ids through", async () => {
    const context = await contextOfCall({ turnMessageIds: ["msg_user", "msg_reply"] });
    expect(context?.messageIds).toEqual(["msg_user", "msg_reply"]);
    expect(context?.serverTools).toBeUndefined();
  });

  it("gives the executor the text the user typed, not the context a pre-processor added", async () => {
    const context = await contextOfCall({ preProcessed: true });
    expect(context?.userText).toBe("remember this");
  });

  it("marks a turn a pre-processor added context to, and only that one", async () => {
    expect((await contextOfCall({ preProcessed: true }))?.preProcessed).toBe(true);
    expect((await contextOfCall({ preProcessed: false }))?.preProcessed).toBeUndefined();
  });
});
