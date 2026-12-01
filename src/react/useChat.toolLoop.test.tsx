import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { useChat } from "./useChat";
import * as sseModule from "../client/core/serverSentEvents.gen";
import type { ToolConfig } from "../lib/chat/useChat/types";

type SendMessageResult = Awaited<ReturnType<ReturnType<typeof useChat>["sendMessage"]>>;

vi.mock("../client/core/serverSentEvents.gen", async (importOriginal) => {
  const orig = await importOriginal<typeof sseModule>();
  return {
    ...orig,
    createSseClient: vi.fn(),
  };
});

const mockCreateSseClient = vi.mocked(sseModule.createSseClient);

function makeMockStream(chunks: unknown[]) {
  const stream = (async function* () {
    for (const chunk of chunks) {
      yield chunk;
    }
  })();
  return { stream };
}

function makeToolCallStream(toolName: string, toolArgs: Record<string, unknown>) {
  return [
    {
      type: "response.created",
      response: { id: "resp-1", model: "test-model" },
    },
    {
      type: "response.output_item.added",
      item: {
        id: "fc-1",
        type: "function_call",
        name: toolName,
        call_id: "call-1",
        arguments: "",
      },
    },
    {
      type: "response.function_call_arguments.done",
      item_id: "fc-1",
      call_id: "call-1",
      arguments: JSON.stringify(toolArgs),
    },
    {
      type: "response.completed",
      response: { usage: { input_tokens: 10, output_tokens: 5 } },
    },
  ];
}

function makeTextStream(text: string) {
  return [
    {
      type: "response.created",
      response: { id: "resp-2", model: "test-model" },
    },
    {
      type: "response.output_text.delta",
      delta: { OfString: text },
    },
    {
      type: "response.completed",
      response: { usage: { input_tokens: 10, output_tokens: 5 } },
    },
  ];
}

function makeAutoTool(
  name: string,
  executor: (args: Record<string, unknown>) => Promise<unknown>
): ToolConfig {
  return {
    type: "function",
    function: {
      name,
      description: name,
      arguments: { type: "object", properties: {} },
    },
    executor,
  };
}

function getRequestBody(callIndex: number): any {
  const opts = mockCreateSseClient.mock.calls[callIndex][0] as any;
  return JSON.parse(opts.serializedBody);
}

describe("useChat multi-turn tool loop", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each(["stop", "unmount", "changed-options"] as const)(
    "cancels buffered generation on %s",
    async (action) => {
      const onStreamMeta = vi.fn();
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(new Response(null, { headers: { "X-Inference-ID": "running" } }))
        .mockResolvedValue(new Response(null, { status: 200 }));
      mockCreateSseClient.mockImplementation(
        (options) =>
          ({
            stream: (async function* () {
              await options.fetch!("https://portal.example/responses");
              yield { type: "response.created", response: { id: "resp" } };
              await new Promise<void>((resolve) =>
                options.signal?.addEventListener("abort", () => resolve(), { once: true })
              );
            })(),
          }) as ReturnType<typeof sseModule.createSseClient>
      );
      try {
        const { result, unmount, rerender } = renderHook(
          ({ baseUrl, resumable }) =>
            useChat({ getToken: async () => "token", baseUrl, resumable, onStreamMeta }),
          { initialProps: { baseUrl: "https://portal.example", resumable: true } }
        );
        let pending: Promise<SendMessageResult> | undefined;
        act(() => {
          pending = result.current.sendMessage({
            messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
            model: "auto",
          });
        });
        await waitFor(() => expect(onStreamMeta).toHaveBeenCalledOnce());
        if (action === "changed-options")
          rerender({ baseUrl: "https://other.example", resumable: false });
        if (action === "unmount") unmount();
        else act(() => result.current.stop());
        await act(async () => {
          await pending;
        });
        await waitFor(() =>
          expect(fetchSpy).toHaveBeenCalledWith(
            "https://portal.example/api/v1/chat/streams/running/cancel",
            {
              method: "POST",
              headers: { Authorization: "Bearer token" },
            }
          )
        );
      } finally {
        fetchSpy.mockRestore();
      }
    }
  );

  it("cancels a failed buffered stream before dropping its handle", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { headers: { "X-Inference-ID": "failed" } }))
      .mockResolvedValue(new Response(null, { status: 200 }));
    mockCreateSseClient.mockImplementation(
      (options) =>
        ({
          stream: (async function* () {
            await options.fetch!("https://portal.example/responses");
            yield { type: "response.output_text.delta", delta: "partial" };
            throw new Error("connection lost");
          })(),
        }) as ReturnType<typeof sseModule.createSseClient>
    );
    try {
      const { result } = renderHook(() =>
        useChat({
          getToken: async () => "token",
          baseUrl: "https://portal.example",
          resumable: true,
        })
      );
      await act(async () => {
        await result.current.sendMessage({
          messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
          model: "auto",
        });
      });
      await waitFor(() =>
        expect(fetchSpy).toHaveBeenCalledWith(
          "https://portal.example/api/v1/chat/streams/failed/cancel",
          { method: "POST", headers: { Authorization: "Bearer token" } }
        )
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  describe("background", () => {
    function hangingStream(inferenceId: string) {
      mockCreateSseClient.mockImplementation(
        (options) =>
          ({
            stream: (async function* () {
              await options.fetch!("https://portal.example/responses");
              yield { type: "response.output_text.delta", delta: "partial" };
              await new Promise<void>((_resolve, reject) =>
                options.signal?.addEventListener(
                  "abort",
                  () => reject(new DOMException("aborted", "AbortError")),
                  { once: true }
                )
              );
            })(),
          }) as ReturnType<typeof sseModule.createSseClient>
      );
      return vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(new Response(null, { headers: { "X-Inference-ID": inferenceId } }))
        .mockResolvedValue(new Response(null, { status: 200 }));
    }

    const isCancel = (call: unknown[]) => String(call[0]).endsWith("/cancel");

    it("reports a failed stream as detached with its resume handle and keeps it running", async () => {
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(new Response(null, { headers: { "X-Inference-ID": "bg-failed" } }))
        .mockResolvedValue(new Response(null, { status: 200 }));
      mockCreateSseClient.mockImplementation(
        (options) =>
          ({
            stream: (async function* () {
              await options.fetch!("https://portal.example/responses");
              yield { type: "response.output_text.delta", delta: "partial" };
              throw new Error("connection lost");
            })(),
          }) as ReturnType<typeof sseModule.createSseClient>
      );
      try {
        const onError = vi.fn();
        const { result } = renderHook(() =>
          useChat({
            getToken: async () => "token",
            baseUrl: "https://portal.example",
            resumable: true,
            background: true,
            onError,
          })
        );
        let response: SendMessageResult | undefined;
        await act(async () => {
          response = await result.current.sendMessage({
            messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
            model: "auto",
            conversationId: "conv_1",
          });
        });
        expect(onError).not.toHaveBeenCalled();
        expect(response).toMatchObject({
          error: "Request detached",
          detached: true,
          resume: {
            inferenceId: "bg-failed",
            apiType: "responses",
            model: "auto",
            conversationId: "conv_1",
          },
        });
        expect(fetchSpy.mock.calls.filter(isCancel)).toEqual([]);
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("reports a provider error after the stream started instead of detaching", async () => {
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(new Response(null, { headers: { "X-Inference-ID": "bg-provider" } }))
        .mockResolvedValue(new Response(null, { status: 200 }));
      mockCreateSseClient.mockImplementation(
        (options) =>
          ({
            stream: (async function* () {
              await options.fetch!("https://portal.example/responses");
              yield { type: "response.output_text.delta", delta: "partial" };
              yield { error: { code: "rate_limited", message: "Provider rate limited" } };
            })(),
          }) as ReturnType<typeof sseModule.createSseClient>
      );
      try {
        const onError = vi.fn();
        const { result } = renderHook(() =>
          useChat({
            getToken: async () => "token",
            baseUrl: "https://portal.example",
            resumable: true,
            background: true,
            onError,
          })
        );
        let response: SendMessageResult | undefined;
        await act(async () => {
          response = await result.current.sendMessage({
            messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
            model: "auto",
          });
        });
        expect(response?.error).toBe("Provider rate limited");
        expect(response).not.toHaveProperty("detached");
        expect(onError).toHaveBeenCalledOnce();
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("still reports a background failure that happens before any stream starts", async () => {
      mockCreateSseClient.mockImplementation(
        () =>
          ({
            stream: (async function* () {
              throw new Error("SSE failed: 503 Service Unavailable");
            })(),
          }) as ReturnType<typeof sseModule.createSseClient>
      );
      const onError = vi.fn();
      const { result } = renderHook(() =>
        useChat({ getToken: async () => "token", resumable: true, background: true, onError })
      );
      let response: SendMessageResult | undefined;
      await act(async () => {
        response = await result.current.sendMessage({
          messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
          model: "auto",
        });
      });
      expect(response?.error).not.toBe("Request detached");
      expect(onError).toHaveBeenCalledOnce();
    });

    it("detaches instead of cancelling on unmount", async () => {
      const fetchSpy = hangingStream("bg-unmount");
      try {
        const onStreamMeta = vi.fn();
        const { result, unmount } = renderHook(() =>
          useChat({
            getToken: async () => "token",
            baseUrl: "https://portal.example",
            resumable: true,
            background: true,
            onStreamMeta,
          })
        );
        let pending: Promise<SendMessageResult> | undefined;
        act(() => {
          pending = result.current.sendMessage({
            messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
            model: "auto",
          });
        });
        await waitFor(() => expect(onStreamMeta).toHaveBeenCalledOnce());
        unmount();
        let response: SendMessageResult | undefined;
        await act(async () => {
          response = await pending;
        });
        expect(response).toMatchObject({
          error: "Request detached",
          detached: true,
          resume: { inferenceId: "bg-unmount" },
        });
        expect(fetchSpy.mock.calls.filter(isCancel)).toEqual([]);
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("still cancels on stop", async () => {
      const fetchSpy = hangingStream("bg-stop");
      try {
        const onStreamMeta = vi.fn();
        const { result } = renderHook(() =>
          useChat({
            getToken: async () => "token",
            baseUrl: "https://portal.example",
            resumable: true,
            background: true,
            onStreamMeta,
          })
        );
        let pending: Promise<SendMessageResult> | undefined;
        act(() => {
          pending = result.current.sendMessage({
            messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
            model: "auto",
          });
        });
        await waitFor(() => expect(onStreamMeta).toHaveBeenCalledOnce());
        act(() => result.current.stop());
        let response: SendMessageResult | undefined;
        await act(async () => {
          response = await pending;
        });
        expect(response?.error).toBe("Request aborted");
        await waitFor(() =>
          expect(fetchSpy).toHaveBeenCalledWith(
            "https://portal.example/api/v1/chat/streams/bg-stop/cancel",
            { method: "POST", headers: { Authorization: "Bearer token" } }
          )
        );
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("cancels the replayed generation when stop() interrupts a foreground replay", async () => {
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(new Response(null, { status: 200 }));
      mockCreateSseClient.mockImplementation(
        (options) =>
          ({
            stream: (async function* () {
              yield { type: "response.output_text.delta", delta: "partial" };
              await new Promise<void>((_resolve, reject) =>
                options.signal?.addEventListener(
                  "abort",
                  () => reject(new DOMException("aborted", "AbortError")),
                  { once: true }
                )
              );
            })(),
          }) as ReturnType<typeof sseModule.createSseClient>
      );
      try {
        const { result } = renderHook(() =>
          useChat({
            getToken: async () => "token",
            baseUrl: "https://portal.example",
            resumable: true,
            background: true,
          })
        );
        let pending: Promise<unknown> | undefined;
        act(() => {
          pending = result.current.resumeStream({ inferenceId: "replayed", apiType: "responses" });
        });
        await waitFor(() => expect(mockCreateSseClient).toHaveBeenCalledOnce());
        act(() => result.current.stop());
        await act(async () => {
          await pending;
        });
        await waitFor(() =>
          expect(fetchSpy).toHaveBeenCalledWith(
            "https://portal.example/api/v1/chat/streams/replayed/cancel",
            expect.objectContaining({ method: "POST" })
          )
        );
        expect(result.current.isLoading).toBe(false);
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("does not start a replay that was stopped while the token was loading", async () => {
      const waiting: Array<(token: string) => void> = [];
      const releaseToken = (token: string) =>
        waiting.splice(0).forEach((resolve) => resolve(token));
      const getToken = vi.fn(() => new Promise<string>((resolve) => waiting.push(resolve)));
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(new Response(null, { status: 200 }));
      try {
        const { result } = renderHook(() =>
          useChat({
            getToken,
            baseUrl: "https://portal.example",
            resumable: true,
            background: true,
          })
        );
        let pending: Promise<Awaited<ReturnType<typeof result.current.resumeStream>>> | undefined;
        act(() => {
          pending = result.current.resumeStream({ inferenceId: "late", apiType: "responses" });
        });
        act(() => result.current.stop());
        let replay: Awaited<typeof pending> | undefined;
        await act(async () => {
          releaseToken("token");
          replay = await pending;
        });
        expect(replay).toMatchObject({ error: "Resume aborted", interrupted: true });
        expect(mockCreateSseClient).not.toHaveBeenCalled();
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("refuses a foreground replay while another foreground request runs", async () => {
      const fetchSpy = hangingStream("busy");
      try {
        const onStreamMeta = vi.fn();
        const { result } = renderHook(() =>
          useChat({
            getToken: async () => "token",
            baseUrl: "https://portal.example",
            resumable: true,
            background: true,
            onStreamMeta,
          })
        );
        let sending: Promise<SendMessageResult> | undefined;
        act(() => {
          sending = result.current.sendMessage({
            messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
            model: "auto",
          });
        });
        await waitFor(() => expect(onStreamMeta).toHaveBeenCalledOnce());
        let replay: Awaited<ReturnType<typeof result.current.resumeStream>> | undefined;
        await act(async () => {
          replay = await result.current.resumeStream({
            inferenceId: "other",
            apiType: "responses",
          });
        });
        expect(replay).toMatchObject({ error: "A request is already in progress" });
        act(() => result.current.stop());
        await act(async () => {
          await sending;
        });
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("returns a token failure as a replay error and reports it", async () => {
      const onError = vi.fn();
      const { result } = renderHook(() =>
        useChat({
          getToken: async () => {
            throw new Error("refresh failed");
          },
          onError,
          resumable: true,
          background: true,
        })
      );
      let replay: Awaited<ReturnType<typeof result.current.resumeStream>> | undefined;
      await act(async () => {
        replay = await result.current.resumeStream({ inferenceId: "x", apiType: "responses" });
      });
      expect(replay).toEqual({ data: null, error: "refresh failed", interrupted: false });
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "refresh failed" }));
      expect(result.current.isLoading).toBe(false);
    });

    it("does not offer a finished tool round as recoverable when unmounted between rounds", async () => {
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(new Response(null, { headers: { "X-Inference-ID": "round-0" } }))
        .mockResolvedValue(new Response(null, { status: 200 }));
      mockCreateSseClient.mockImplementation(
        (options) =>
          ({
            stream: (async function* () {
              await options.fetch!("https://portal.example/responses");
              for (const chunk of makeToolCallStream("lookup", {})) yield chunk;
            })(),
          }) as ReturnType<typeof sseModule.createSseClient>
      );
      let toolStarted: () => void = () => {};
      const started = new Promise<void>((resolve) => {
        toolStarted = resolve;
      });
      let finishTool: (value: string) => void = () => {};
      const lookup = makeAutoTool("lookup", () => {
        toolStarted();
        return new Promise<string>((resolve) => {
          finishTool = resolve;
        });
      });
      try {
        const { result, unmount } = renderHook(() =>
          useChat({
            getToken: async () => "token",
            baseUrl: "https://portal.example",
            resumable: true,
            background: true,
          })
        );
        let pending: Promise<SendMessageResult> | undefined;
        act(() => {
          pending = result.current.sendMessage({
            messages: [{ role: "user", content: [{ type: "text", text: "Look it up" }] }],
            model: "auto",
            tools: [lookup],
          });
        });
        await act(async () => {
          await started;
        });
        unmount();
        let response: SendMessageResult | undefined;
        await act(async () => {
          finishTool("found");
          response = await pending;
        });
        expect(response).toMatchObject({ error: "Request detached", detached: true, resume: null });
        expect(fetchSpy.mock.calls.filter(isCancel)).toEqual([]);
        expect(mockCreateSseClient).toHaveBeenCalledOnce();
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("does not offer a finished tool round as recoverable when the next round fails", async () => {
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(new Response(null, { headers: { "X-Inference-ID": "round-0" } }))
        .mockResolvedValue(new Response(null, { status: 200 }));
      let round = 0;
      mockCreateSseClient.mockImplementation((options) => {
        const current = round++;
        return {
          stream: (async function* () {
            if (current === 0) {
              await options.fetch!("https://portal.example/responses");
              for (const chunk of makeToolCallStream("lookup", {})) yield chunk;
              return;
            }
            throw new Error("connection lost");
          })(),
        } as ReturnType<typeof sseModule.createSseClient>;
      });
      try {
        const { result } = renderHook(() =>
          useChat({
            getToken: async () => "token",
            baseUrl: "https://portal.example",
            resumable: true,
            background: true,
          })
        );
        let response: SendMessageResult | undefined;
        await act(async () => {
          response = await result.current.sendMessage({
            messages: [{ role: "user", content: [{ type: "text", text: "Look it up" }] }],
            model: "auto",
            tools: [makeAutoTool("lookup", async () => "found")],
          });
        });
        expect(response?.error).not.toBe("Request detached");
        expect(response).not.toHaveProperty("resume");
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("replays a stream with a fresh token through resumeStream", async () => {
      const getToken = vi.fn(async () => "fresh-token");
      mockCreateSseClient.mockReturnValue(
        makeMockStream([
          { type: "response.output_text.delta", delta: "Recovered" },
          { type: "response.output_text.delta", delta: " answer" },
          { type: "response.completed", response: { id: "resp" } },
        ]) as ReturnType<typeof sseModule.createSseClient>
      );
      const { result } = renderHook(() =>
        useChat({ getToken, baseUrl: "https://portal.example", resumable: true, background: true })
      );
      let replay: Awaited<ReturnType<typeof result.current.resumeStream>> | undefined;
      await act(async () => {
        replay = await result.current.resumeStream(
          { inferenceId: "bg-replay", apiType: "responses" },
          { headless: true, smoothing: false }
        );
      });
      expect(replay?.error).toBeNull();
      const output = (replay?.data as { output?: Array<{ content?: Array<{ text?: string }> }> })
        ?.output;
      expect(JSON.stringify(output)).toContain("Recovered answer");
      const call = mockCreateSseClient.mock.calls[0][0] as { url: string; method?: string };
      expect(call.url).toBe("https://portal.example/api/v1/chat/streams/bg-replay");
      expect(getToken).toHaveBeenCalledOnce();
    });
  });

  it("reports portal inference IDs for every tool continuation", async () => {
    const onStreamMeta = vi.fn();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { headers: { "X-Inference-ID": "first" } }))
      .mockResolvedValueOnce(new Response(null, { headers: { "X-Inference-ID": "second" } }));
    let round = 0;
    mockCreateSseClient.mockImplementation((options) => {
      const current = round++;
      return {
        stream: (async function* () {
          await options.fetch!("https://portal.example/responses");
          for (const chunk of current === 0
            ? makeToolCallStream("lookup", {})
            : makeTextStream("Tool result received."))
            yield chunk;
        })(),
      } as ReturnType<typeof sseModule.createSseClient>;
    });
    try {
      const { result } = renderHook(() =>
        useChat({
          getToken: async () => "token",
          resumable: true,
          onStreamMeta,
        })
      );
      let response: SendMessageResult | undefined;
      await act(async () => {
        response = await result.current.sendMessage({
          messages: [{ role: "user", content: [{ type: "text", text: "Look it up" }] }],
          model: "auto",
          tools: [makeAutoTool("lookup", async () => "found")],
        });
      });
      expect(response?.error).toBeNull();
      expect(onStreamMeta.mock.calls).toEqual([
        [{ inferenceId: "first", round: 0, apiType: "responses", model: "auto" }],
        [{ inferenceId: "second", round: 1, apiType: "responses", model: "auto" }],
      ]);
      expect(mockCreateSseClient.mock.calls[0][0].headers).toEqual(
        expect.objectContaining({ "X-Stream-Resumable": "1" })
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("auto-executes a tool, sends result back, and completes with final text", async () => {
    const autoTool = makeAutoTool("auto_tool", async (args) => `result for ${args.input}`);

    mockCreateSseClient
      .mockReturnValueOnce(
        makeMockStream(makeToolCallStream("auto_tool", { input: "hello" })) as any
      )
      .mockReturnValueOnce(makeMockStream(makeTextStream("Here is the result.")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    let response: SendMessageResult | undefined;
    await act(async () => {
      response = await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Do something" }] }],
        model: "test-model",
        tools: [autoTool],
      });
    });

    expect(response?.error).toBeNull();
    expect(mockCreateSseClient).toHaveBeenCalledTimes(2);

    const continuationBody = getRequestBody(1);
    const toolResultMsg = continuationBody.input.find((m: any) => m.role === "tool");
    expect(toolResultMsg).toBeDefined();
    expect(toolResultMsg.content[0].text).toContain("result for hello");
  });

  it("injects toolGuidance as a system message", async () => {
    mockCreateSseClient.mockReturnValueOnce(makeMockStream(makeTextStream("ok")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));
    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Build a todo list" }] }],
        model: "test-model",
        toolGuidance: "APP_BUILDER_GUIDANCE_MARKER",
      });
    });

    const body = getRequestBody(0);
    const systemTexts = body.input
      .filter((m: any) => m.role === "system")
      .flatMap((m: any) => (m.content ?? []).map((c: any) => c.text));
    expect(systemTexts).toContain("APP_BUILDER_GUIDANCE_MARKER");
  });

  it("does not add a guidance system message when toolGuidance is absent", async () => {
    mockCreateSseClient.mockReturnValueOnce(makeMockStream(makeTextStream("ok")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));
    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
        model: "test-model",
      });
    });

    const body = getRequestBody(0);
    const systemTexts = body.input
      .filter((m: any) => m.role === "system")
      .flatMap((m: any) => (m.content ?? []).map((c: any) => c.text));
    expect(systemTexts).not.toContain("APP_BUILDER_GUIDANCE_MARKER");
  });

  it("emits onToolCall for tools without an executor", async () => {
    const noExecutorTool: ToolConfig = {
      type: "function",
      function: {
        name: "server_tool",
        description: "Server-side tool",
        arguments: { type: "object", properties: {} },
      },
    };

    mockCreateSseClient.mockReturnValue(
      makeMockStream(makeToolCallStream("server_tool", { input: "test" })) as any
    );

    const onToolCall = vi.fn();
    const { result } = renderHook(() => useChat({ getToken: async () => "token", onToolCall }));

    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Do something" }] }],
        model: "test-model",
        tools: [noExecutorTool],
      });
    });

    expect(onToolCall).toHaveBeenCalledWith(
      expect.objectContaining({
        function: expect.objectContaining({ name: "server_tool" }),
      })
    );
    expect(mockCreateSseClient).toHaveBeenCalledTimes(1);
  });

  it("handles multiple rounds of tool calls before final response", async () => {
    const stepTool = makeAutoTool("step_tool", async (args) => `step ${args.step} done`);

    mockCreateSseClient
      .mockReturnValueOnce(makeMockStream(makeToolCallStream("step_tool", { step: 1 })) as any)
      .mockReturnValueOnce(makeMockStream(makeToolCallStream("step_tool", { step: 2 })) as any)
      .mockReturnValueOnce(makeMockStream(makeTextStream("All steps completed.")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    let response: SendMessageResult | undefined;
    await act(async () => {
      response = await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Run steps" }] }],
        model: "test-model",
        tools: [stepTool],
      });
    });

    expect(response?.error).toBeNull();
    expect(mockCreateSseClient).toHaveBeenCalledTimes(3);
  });

  it("executes multiple tools with executors in same response", async () => {
    const toolA = makeAutoTool("tool_a", async () => "result a");
    const toolB = makeAutoTool("tool_b", async () => "result b");

    const bothToolsStream = [
      {
        type: "response.created",
        response: { id: "resp-1", model: "test-model" },
      },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-1",
          type: "function_call",
          name: "tool_a",
          call_id: "call-1",
          arguments: "",
        },
      },
      {
        type: "response.function_call_arguments.done",
        item_id: "fc-1",
        arguments: "{}",
      },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-2",
          type: "function_call",
          name: "tool_b",
          call_id: "call-2",
          arguments: "",
        },
      },
      {
        type: "response.function_call_arguments.done",
        item_id: "fc-2",
        arguments: "{}",
      },
      {
        type: "response.completed",
        response: { usage: { input_tokens: 10, output_tokens: 5 } },
      },
    ];

    mockCreateSseClient
      .mockReturnValueOnce(makeMockStream(bothToolsStream) as any)
      .mockReturnValueOnce(makeMockStream(makeTextStream("Done with both tools.")) as any);

    const onToolCall = vi.fn();
    const { result } = renderHook(() => useChat({ getToken: async () => "token", onToolCall }));

    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Do both" }] }],
        model: "test-model",
        tools: [toolA, toolB],
      });
    });

    expect(onToolCall).not.toHaveBeenCalled();
    expect(mockCreateSseClient).toHaveBeenCalledTimes(2);
    const continuationBody = getRequestBody(1);
    const toolResults = continuationBody.input.filter((m: any) => m.role === "tool");
    expect(toolResults).toHaveLength(2);
  });

  it("calls onFinish with the final response after tool loop completes", async () => {
    const autoTool = makeAutoTool("auto_tool", async () => "result");

    mockCreateSseClient
      .mockReturnValueOnce(makeMockStream(makeToolCallStream("auto_tool", {})) as any)
      .mockReturnValueOnce(makeMockStream(makeTextStream("Final answer")) as any);

    const onFinish = vi.fn();
    const { result } = renderHook(() => useChat({ getToken: async () => "token", onFinish }));

    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Go" }] }],
        model: "test-model",
        tools: [autoTool],
      });
    });

    expect(onFinish).toHaveBeenCalledTimes(1);
    const finishArg = onFinish.mock.calls[0][0];
    const messageOutput = finishArg.output?.find((o: any) => o.type === "message");
    expect(messageOutput?.content?.[0]?.text).toBe("Final answer");
  });

  it("stops at the hard cap (maxToolRounds + 5) even if model keeps requesting tools", async () => {
    const loopTool = makeAutoTool("loop_tool", async (args) => `iteration ${args.n}`);

    let callCount = 0;
    mockCreateSseClient.mockImplementation(() => {
      callCount++;
      return makeMockStream(makeToolCallStream("loop_tool", { n: callCount })) as any;
    });

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    let response: SendMessageResult | undefined;
    await act(async () => {
      response = await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Loop" }] }],
        model: "test-model",
        tools: [loopTool],
        maxToolRounds: 3,
      });
    });

    expect(mockCreateSseClient).toHaveBeenCalledTimes(9);
    expect(response).toBeDefined();
    expect(response?.error).toBeNull();
    expect(result.current.isLoading).toBe(false);
  });

  it("sends error back to model when tool executor throws", async () => {
    const failingTool = makeAutoTool("failing_tool", async () => {
      throw new Error("Tool crashed");
    });

    mockCreateSseClient
      .mockReturnValueOnce(makeMockStream(makeToolCallStream("failing_tool", {})) as any)
      .mockReturnValueOnce(makeMockStream(makeTextStream("I see the tool failed.")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    let response: SendMessageResult | undefined;
    await act(async () => {
      response = await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Call it" }] }],
        model: "test-model",
        tools: [failingTool],
      });
    });

    expect(response?.error).toBeNull();
    expect(mockCreateSseClient).toHaveBeenCalledTimes(2);

    const continuationBody = getRequestBody(1);
    const toolResultMsg = continuationBody.input.find((m: any) => m.role === "tool");
    expect(toolResultMsg).toBeDefined();
    expect(toolResultMsg.content[0].text).toContain("Tool execution failed");
    expect(toolResultMsg.content[0].text).toContain("Tool crashed");
  });

  it("handles abort during the continuation stream after tool execution", async () => {
    const autoTool = makeAutoTool("auto_tool", async () => "result");

    mockCreateSseClient
      .mockReturnValueOnce(makeMockStream(makeToolCallStream("auto_tool", {})) as any)
      .mockReturnValueOnce({
        stream: (async function* () {
          yield {
            type: "response.created",
            response: { id: "resp-2", model: "test-model" },
          };
          const error = new Error("The operation was aborted");
          error.name = "AbortError";
          throw error;
        })(),
      } as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    let response: SendMessageResult | undefined;
    await act(async () => {
      response = await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Go" }] }],
        model: "test-model",
        tools: [autoTool],
      });
    });

    expect(response?.error).toBe("Request aborted");
    expect(result.current.isLoading).toBe(false);
  });

  it("times out a tool with a short executorTimeout", async () => {
    const slowTool: ToolConfig = {
      type: "function",
      function: {
        name: "slow_tool",
        description: "Slow tool",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => {
        await new Promise((r) => setTimeout(r, 5000));
        return "done";
      },
      executorTimeout: 50,
    };

    mockCreateSseClient
      .mockReturnValueOnce(makeMockStream(makeToolCallStream("slow_tool", {})) as any)
      .mockReturnValueOnce(makeMockStream(makeTextStream("Tool timed out.")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Go" }] }],
        model: "test-model",
        tools: [slowTool],
      });
    });

    expect(mockCreateSseClient).toHaveBeenCalledTimes(2);

    const continuationBody = getRequestBody(1);
    const toolResultMsg = continuationBody.input.find((m: any) => m.role === "tool");
    expect(toolResultMsg).toBeDefined();
    expect(toolResultMsg.content[0].text).toContain("timed out");
  });

  it("removes tool from continuation request after successful execution when removeAfterExecution is true", async () => {
    const removableTool: ToolConfig = {
      type: "function",
      function: {
        name: "save_tool",
        description: "Save tool",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => "saved",
      removeAfterExecution: true,
    };

    mockCreateSseClient
      .mockReturnValueOnce(makeMockStream(makeToolCallStream("save_tool", { data: "test" })) as any)
      .mockReturnValueOnce(makeMockStream(makeTextStream("Memory saved!")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Remember this" }] }],
        model: "test-model",
        tools: [removableTool],
      });
    });

    expect(mockCreateSseClient).toHaveBeenCalledTimes(2);

    const continuationBody = getRequestBody(1);
    expect(continuationBody.tools).toBeUndefined();
  });

  const declined = (result: unknown) =>
    typeof result === "object" && result !== null && "declined" in result;
  const familyTool = (name: string, executor: () => unknown): ToolConfig => ({
    type: "function",
    function: { name, description: name, arguments: { type: "object", properties: {} } },
    executor: async () => executor(),
    removeAfterResult: declined,
  });
  const continuationToolNames = () =>
    getRequestBody(1).tools?.map((t: any) => t.function?.name ?? t.name) ?? [];

  async function runOneToolRound(calledTool: string, tools: ToolConfig[]) {
    mockCreateSseClient
      .mockReturnValueOnce(makeMockStream(makeToolCallStream(calledTool, {})) as any)
      .mockReturnValueOnce(makeMockStream(makeTextStream("Which neighbourhood?")) as any);
    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));
    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "food near me" }] }],
        model: "test-model",
        tools,
      });
    });
  }

  it("removes every tool whose removeAfterResult accepts a result, not just the one that ran", async () => {
    const other: ToolConfig = {
      type: "function",
      function: {
        name: "other_tool",
        description: "Other",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => "ok",
    };
    await runOneToolRound("search_a", [
      familyTool("search_a", () => ({ declined: true })),
      familyTool("display_a", () => "card"),
      other,
    ]);

    expect(continuationToolNames()).not.toContain("search_a");
    expect(continuationToolNames()).not.toContain("display_a");
    expect(continuationToolNames()).toContain("other_tool");
  });

  it("keeps the family when no result matches", async () => {
    await runOneToolRound("search_a", [
      familyTool("search_a", () => ({ rows: [1] })),
      familyTool("display_a", () => "card"),
    ]);

    expect(continuationToolNames()).toEqual(expect.arrayContaining(["search_a", "display_a"]));
  });

  it("never removes on an error result, even one the predicate would accept", async () => {
    await runOneToolRound("search_a", [
      familyTool("search_a", () => ({ declined: true, error: "Network error" })),
      familyTool("display_a", () => "card"),
    ]);

    expect(continuationToolNames()).toEqual(expect.arrayContaining(["search_a", "display_a"]));
  });

  it("treats a predicate that throws on a sibling's result as not matching", async () => {
    const fragile: ToolConfig = {
      ...familyTool("display_a", () => "card"),
      removeAfterResult: (result) => (result as { declined: boolean }).declined,
    };
    await runOneToolRound("other_tool", [
      {
        type: "function",
        function: {
          name: "other_tool",
          description: "Other",
          arguments: { type: "object", properties: {} },
        },
        executor: async () => undefined,
      },
      fragile,
    ]);

    expect(continuationToolNames()).toContain("display_a");
  });

  it("does not send removeAfterResult to the API", async () => {
    await runOneToolRound("search_a", [familyTool("search_a", () => ({ rows: [1] }))]);

    const firstTools = getRequestBody(0).tools ?? [];
    expect(firstTools.length).toBe(1);
    expect(firstTools[0]).not.toHaveProperty("removeAfterResult");
  });

  it("keeps tool in continuation request when executor errors and removeAfterExecution is true", async () => {
    const failingRemovableTool: ToolConfig = {
      type: "function",
      function: {
        name: "flaky_tool",
        description: "Flaky tool",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => {
        throw new Error("Network error");
      },
      removeAfterExecution: true,
    };

    mockCreateSseClient
      .mockReturnValueOnce(makeMockStream(makeToolCallStream("flaky_tool", {})) as any)
      .mockReturnValueOnce(makeMockStream(makeTextStream("I see the tool failed.")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Try it" }] }],
        model: "test-model",
        tools: [failingRemovableTool],
      });
    });

    expect(mockCreateSseClient).toHaveBeenCalledTimes(2);

    const continuationBody = getRequestBody(1);
    const toolNames = continuationBody.tools?.map((t: any) => t.function?.name ?? t.name);
    expect(toolNames).toContain("flaky_tool");
  });

  it("prevents tool loop exhaustion: model keeps calling removed tool but loop stops early", async () => {
    const saveTool: ToolConfig = {
      type: "function",
      function: {
        name: "memory_save",
        description: "Save memory",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => "saved",
      removeAfterExecution: true,
    };

    mockCreateSseClient
      .mockReturnValueOnce(
        makeMockStream(makeToolCallStream("memory_save", { content: "pasta" })) as any
      )
      .mockReturnValueOnce(makeMockStream(makeTextStream("Got it, I'll remember that!")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    let response: SendMessageResult | undefined;
    await act(async () => {
      response = await result.current.sendMessage({
        messages: [
          {
            role: "user",
            content: [{ type: "text", text: "remember my favorite food is pasta" }],
          },
        ],
        model: "test-model",
        tools: [saveTool],
      });
    });

    expect(mockCreateSseClient).toHaveBeenCalledTimes(2);
    expect(response?.error).toBeNull();

    const continuationBody = getRequestBody(1);
    expect(continuationBody.tools).toBeUndefined();
  });

  it("executes dependent tool after its dependency completes", async () => {
    const executionOrder: string[] = [];

    const createFile: ToolConfig = {
      type: "function",
      function: {
        name: "create_file",
        description: "Create a file",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => {
        executionOrder.push("create_file");
        return "file created";
      },
    };

    const notifyUser: ToolConfig = {
      type: "function",
      function: {
        name: "notify_user",
        description: "Notify the user",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => {
        executionOrder.push("notify_user");
        return "app displayed";
      },
      dependsOn: ["create_file"],
    };

    const bothToolsStream = [
      {
        type: "response.created",
        response: { id: "resp-1", model: "test-model" },
      },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-1",
          type: "function_call",
          name: "notify_user",
          call_id: "call-1",
          arguments: "",
        },
      },
      {
        type: "response.function_call_arguments.done",
        item_id: "fc-1",
        arguments: "{}",
      },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-2",
          type: "function_call",
          name: "create_file",
          call_id: "call-2",
          arguments: "",
        },
      },
      {
        type: "response.function_call_arguments.done",
        item_id: "fc-2",
        arguments: "{}",
      },
      {
        type: "response.completed",
        response: { usage: { input_tokens: 10, output_tokens: 5 } },
      },
    ];

    mockCreateSseClient
      .mockReturnValueOnce(makeMockStream(bothToolsStream) as any)
      .mockReturnValueOnce(makeMockStream(makeTextStream("Done.")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Build app" }] }],
        model: "test-model",
        tools: [createFile, notifyUser],
      });
    });

    expect(executionOrder).toEqual(["create_file", "notify_user"]);
  });

  it("executes multi-level dependency chains in correct order (A → B → C)", async () => {
    const executionOrder: string[] = [];

    const toolA: ToolConfig = {
      type: "function",
      function: {
        name: "tool_a",
        description: "Tool A",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => {
        executionOrder.push("tool_a");
        return "a";
      },
    };

    const toolB: ToolConfig = {
      type: "function",
      function: {
        name: "tool_b",
        description: "Tool B",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => {
        executionOrder.push("tool_b");
        return "b";
      },
      dependsOn: ["tool_a"],
    };

    const toolC: ToolConfig = {
      type: "function",
      function: {
        name: "tool_c",
        description: "Tool C",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => {
        executionOrder.push("tool_c");
        return "c";
      },
      dependsOn: ["tool_b"],
    };

    const threeToolsStream = [
      {
        type: "response.created",
        response: { id: "resp-1", model: "test-model" },
      },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-1",
          type: "function_call",
          name: "tool_c",
          call_id: "call-1",
          arguments: "",
        },
      },
      { type: "response.function_call_arguments.done", item_id: "fc-1", arguments: "{}" },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-2",
          type: "function_call",
          name: "tool_b",
          call_id: "call-2",
          arguments: "",
        },
      },
      { type: "response.function_call_arguments.done", item_id: "fc-2", arguments: "{}" },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-3",
          type: "function_call",
          name: "tool_a",
          call_id: "call-3",
          arguments: "",
        },
      },
      { type: "response.function_call_arguments.done", item_id: "fc-3", arguments: "{}" },
      {
        type: "response.completed",
        response: { usage: { input_tokens: 10, output_tokens: 5 } },
      },
    ];

    mockCreateSseClient
      .mockReturnValueOnce(makeMockStream(threeToolsStream) as any)
      .mockReturnValueOnce(makeMockStream(makeTextStream("Done.")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Run chain" }] }],
        model: "test-model",
        tools: [toolA, toolB, toolC],
      });
    });

    expect(executionOrder).toEqual(["tool_a", "tool_b", "tool_c"]);
  });

  it("returns error results for all tools in a dependency cycle", async () => {
    const toolX: ToolConfig = {
      type: "function",
      function: {
        name: "tool_x",
        description: "Tool X",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => "x",
      dependsOn: ["tool_y"],
    };

    const toolY: ToolConfig = {
      type: "function",
      function: {
        name: "tool_y",
        description: "Tool Y",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => "y",
      dependsOn: ["tool_x"],
    };

    const cycleStream = [
      {
        type: "response.created",
        response: { id: "resp-1", model: "test-model" },
      },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-1",
          type: "function_call",
          name: "tool_x",
          call_id: "call-1",
          arguments: "",
        },
      },
      { type: "response.function_call_arguments.done", item_id: "fc-1", arguments: "{}" },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-2",
          type: "function_call",
          name: "tool_y",
          call_id: "call-2",
          arguments: "",
        },
      },
      { type: "response.function_call_arguments.done", item_id: "fc-2", arguments: "{}" },
      {
        type: "response.completed",
        response: { usage: { input_tokens: 10, output_tokens: 5 } },
      },
    ];

    mockCreateSseClient
      .mockReturnValueOnce(makeMockStream(cycleStream) as any)
      .mockReturnValueOnce(makeMockStream(makeTextStream("Cycle detected.")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Go" }] }],
        model: "test-model",
        tools: [toolX, toolY],
      });
    });

    expect(mockCreateSseClient).toHaveBeenCalledTimes(2);

    const continuationBody = getRequestBody(1);
    const toolResults = continuationBody.input.filter((m: any) => m.role === "tool");
    expect(toolResults).toHaveLength(2);
    for (const tr of toolResults) {
      expect(tr.content[0].text).toContain("dependency cycle");
    }
  });

  it("does not execute dependent tool when its dependency fails", async () => {
    const executionOrder: string[] = [];

    const createFile: ToolConfig = {
      type: "function",
      function: {
        name: "create_file",
        description: "Create a file",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => {
        executionOrder.push("create_file");
        throw new Error("Write failed");
      },
    };

    const notifyUser: ToolConfig = {
      type: "function",
      function: {
        name: "notify_user",
        description: "Notify the user",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => {
        executionOrder.push("notify_user");
        return "displayed";
      },
      dependsOn: ["create_file"],
    };

    const bothToolsStream = [
      {
        type: "response.created",
        response: { id: "resp-1", model: "test-model" },
      },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-1",
          type: "function_call",
          name: "create_file",
          call_id: "call-1",
          arguments: "",
        },
      },
      { type: "response.function_call_arguments.done", item_id: "fc-1", arguments: "{}" },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-2",
          type: "function_call",
          name: "notify_user",
          call_id: "call-2",
          arguments: "",
        },
      },
      { type: "response.function_call_arguments.done", item_id: "fc-2", arguments: "{}" },
      {
        type: "response.completed",
        response: { usage: { input_tokens: 10, output_tokens: 5 } },
      },
    ];

    mockCreateSseClient
      .mockReturnValueOnce(makeMockStream(bothToolsStream) as any)
      .mockReturnValueOnce(makeMockStream(makeTextStream("File write failed.")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Build app" }] }],
        model: "test-model",
        tools: [createFile, notifyUser],
      });
    });

    expect(executionOrder).toEqual(["create_file"]);

    const continuationBody = getRequestBody(1);
    const toolResults = continuationBody.input.filter((m: any) => m.role === "tool");
    expect(toolResults).toHaveLength(2);

    const displayResult = toolResults.find((m: any) => m.tool_call_id === "call-2");
    expect(displayResult?.content[0].text).toContain("failed dependencies: create_file");
  });

  it("blocks dependent when executor returns an error object instead of throwing", async () => {
    const executionOrder: string[] = [];

    const createFile: ToolConfig = {
      type: "function",
      function: {
        name: "create_file",
        description: "Create a file",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => {
        executionOrder.push("create_file");
        return { error: "Failed to create file: quota exceeded" };
      },
    };

    const notifyUser: ToolConfig = {
      type: "function",
      function: {
        name: "notify_user",
        description: "Notify the user",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => {
        executionOrder.push("notify_user");
        return "displayed";
      },
      dependsOn: ["create_file"],
    };

    const bothToolsStream = [
      {
        type: "response.created",
        response: { id: "resp-1", model: "test-model" },
      },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-1",
          type: "function_call",
          name: "create_file",
          call_id: "call-1",
          arguments: "",
        },
      },
      { type: "response.function_call_arguments.done", item_id: "fc-1", arguments: "{}" },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-2",
          type: "function_call",
          name: "notify_user",
          call_id: "call-2",
          arguments: "",
        },
      },
      { type: "response.function_call_arguments.done", item_id: "fc-2", arguments: "{}" },
      {
        type: "response.completed",
        response: { usage: { input_tokens: 10, output_tokens: 5 } },
      },
    ];

    mockCreateSseClient
      .mockReturnValueOnce(makeMockStream(bothToolsStream) as any)
      .mockReturnValueOnce(makeMockStream(makeTextStream("File failed.")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Build app" }] }],
        model: "test-model",
        tools: [createFile, notifyUser],
      });
    });

    expect(executionOrder).toEqual(["create_file"]);
  });

  it("classifies transitive failures correctly in A → B → C chains", async () => {
    const executionOrder: string[] = [];

    const toolA: ToolConfig = {
      type: "function",
      function: {
        name: "tool_a",
        description: "Tool A",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => {
        executionOrder.push("tool_a");
        throw new Error("A failed");
      },
    };

    const toolB: ToolConfig = {
      type: "function",
      function: {
        name: "tool_b",
        description: "Tool B",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => {
        executionOrder.push("tool_b");
        return "b";
      },
      dependsOn: ["tool_a"],
    };

    const toolC: ToolConfig = {
      type: "function",
      function: {
        name: "tool_c",
        description: "Tool C",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => {
        executionOrder.push("tool_c");
        return "c";
      },
      dependsOn: ["tool_b"],
    };

    const threeToolsStream = [
      {
        type: "response.created",
        response: { id: "resp-1", model: "test-model" },
      },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-1",
          type: "function_call",
          name: "tool_a",
          call_id: "call-1",
          arguments: "",
        },
      },
      { type: "response.function_call_arguments.done", item_id: "fc-1", arguments: "{}" },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-2",
          type: "function_call",
          name: "tool_b",
          call_id: "call-2",
          arguments: "",
        },
      },
      { type: "response.function_call_arguments.done", item_id: "fc-2", arguments: "{}" },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-3",
          type: "function_call",
          name: "tool_c",
          call_id: "call-3",
          arguments: "",
        },
      },
      { type: "response.function_call_arguments.done", item_id: "fc-3", arguments: "{}" },
      {
        type: "response.completed",
        response: { usage: { input_tokens: 10, output_tokens: 5 } },
      },
    ];

    mockCreateSseClient
      .mockReturnValueOnce(makeMockStream(threeToolsStream) as any)
      .mockReturnValueOnce(makeMockStream(makeTextStream("A failed.")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Run chain" }] }],
        model: "test-model",
        tools: [toolA, toolB, toolC],
      });
    });

    expect(executionOrder).toEqual(["tool_a"]);

    const continuationBody = getRequestBody(1);
    const toolResults = continuationBody.input.filter((m: any) => m.role === "tool");
    expect(toolResults).toHaveLength(3);

    const toolBResult = toolResults.find((m: any) => m.tool_call_id === "call-2");
    expect(toolBResult?.content[0].text).toContain("failed dependencies");
    expect(toolBResult?.content[0].text).not.toContain("dependency cycle");

    const toolCResult = toolResults.find((m: any) => m.tool_call_id === "call-3");
    expect(toolCResult?.content[0].text).toContain("failed dependencies");
    expect(toolCResult?.content[0].text).not.toContain("dependency cycle");
  });

  it("classifies transitive failures correctly when stream emits tools in reverse order (C, B, A)", async () => {
    const executionOrder: string[] = [];

    const toolA: ToolConfig = {
      type: "function",
      function: {
        name: "tool_a",
        description: "Tool A",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => {
        executionOrder.push("tool_a");
        throw new Error("A failed");
      },
    };

    const toolB: ToolConfig = {
      type: "function",
      function: {
        name: "tool_b",
        description: "Tool B",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => {
        executionOrder.push("tool_b");
        return "b";
      },
      dependsOn: ["tool_a"],
    };

    const toolC: ToolConfig = {
      type: "function",
      function: {
        name: "tool_c",
        description: "Tool C",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => {
        executionOrder.push("tool_c");
        return "c";
      },
      dependsOn: ["tool_b"],
    };

    const reverseStream = [
      {
        type: "response.created",
        response: { id: "resp-1", model: "test-model" },
      },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-1",
          type: "function_call",
          name: "tool_c",
          call_id: "call-1",
          arguments: "",
        },
      },
      { type: "response.function_call_arguments.done", item_id: "fc-1", arguments: "{}" },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-2",
          type: "function_call",
          name: "tool_b",
          call_id: "call-2",
          arguments: "",
        },
      },
      { type: "response.function_call_arguments.done", item_id: "fc-2", arguments: "{}" },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-3",
          type: "function_call",
          name: "tool_a",
          call_id: "call-3",
          arguments: "",
        },
      },
      { type: "response.function_call_arguments.done", item_id: "fc-3", arguments: "{}" },
      {
        type: "response.completed",
        response: { usage: { input_tokens: 10, output_tokens: 5 } },
      },
    ];

    mockCreateSseClient
      .mockReturnValueOnce(makeMockStream(reverseStream) as any)
      .mockReturnValueOnce(makeMockStream(makeTextStream("A failed.")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Run chain" }] }],
        model: "test-model",
        tools: [toolA, toolB, toolC],
      });
    });

    expect(executionOrder).toEqual(["tool_a"]);

    const continuationBody = getRequestBody(1);
    const toolResults = continuationBody.input.filter((m: any) => m.role === "tool");
    expect(toolResults).toHaveLength(3);

    const toolCResult = toolResults.find((m: any) => m.tool_call_id === "call-1");
    expect(toolCResult?.content[0].text).toContain("failed dependencies");
    expect(toolCResult?.content[0].text).not.toContain("dependency cycle");

    const toolBResult = toolResults.find((m: any) => m.tool_call_id === "call-2");
    expect(toolBResult?.content[0].text).toContain("failed dependencies");
    expect(toolBResult?.content[0].text).not.toContain("dependency cycle");
  });

  it("keeps tool with removeAfterExecution when it returns an error object", async () => {
    const saveTool: ToolConfig = {
      type: "function",
      function: {
        name: "save_tool",
        description: "Save tool",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => ({ error: "quota exceeded" }),
      removeAfterExecution: true,
    };

    mockCreateSseClient
      .mockReturnValueOnce(makeMockStream(makeToolCallStream("save_tool", {})) as any)
      .mockReturnValueOnce(makeMockStream(makeTextStream("Save failed.")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Save" }] }],
        model: "test-model",
        tools: [saveTool],
      });
    });

    expect(mockCreateSseClient).toHaveBeenCalledTimes(2);

    const continuationBody = getRequestBody(1);
    const toolNames = continuationBody.tools?.map((t: any) => t.function?.name ?? t.name);
    expect(toolNames).toContain("save_tool");
  });

  it("removes dependency tool with removeAfterExecution after success, dependent still runs", async () => {
    const executionOrder: string[] = [];

    const createFile: ToolConfig = {
      type: "function",
      function: {
        name: "create_file",
        description: "Create a file",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => {
        executionOrder.push("create_file");
        return "created";
      },
      removeAfterExecution: true,
    };

    const notifyUser: ToolConfig = {
      type: "function",
      function: {
        name: "notify_user",
        description: "Notify the user",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => {
        executionOrder.push("notify_user");
        return "displayed";
      },
      dependsOn: ["create_file"],
    };

    const bothToolsStream = [
      {
        type: "response.created",
        response: { id: "resp-1", model: "test-model" },
      },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-1",
          type: "function_call",
          name: "create_file",
          call_id: "call-1",
          arguments: "",
        },
      },
      { type: "response.function_call_arguments.done", item_id: "fc-1", arguments: "{}" },
      {
        type: "response.output_item.added",
        item: {
          id: "fc-2",
          type: "function_call",
          name: "notify_user",
          call_id: "call-2",
          arguments: "",
        },
      },
      { type: "response.function_call_arguments.done", item_id: "fc-2", arguments: "{}" },
      {
        type: "response.completed",
        response: { usage: { input_tokens: 10, output_tokens: 5 } },
      },
    ];

    mockCreateSseClient
      .mockReturnValueOnce(makeMockStream(bothToolsStream) as any)
      .mockReturnValueOnce(makeMockStream(makeTextStream("Done.")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Build" }] }],
        model: "test-model",
        tools: [createFile, notifyUser],
      });
    });

    expect(executionOrder).toEqual(["create_file", "notify_user"]);

    const continuationBody = getRequestBody(1);
    const toolNames = continuationBody.tools?.map((t: any) => t.function?.name ?? t.name);
    expect(toolNames).not.toContain("create_file");
    expect(toolNames).toContain("notify_user");
  });

  it("does not send dependsOn to the API in the tool definition payload", async () => {
    const toolWithDeps: ToolConfig = {
      type: "function",
      function: {
        name: "notify_user",
        description: "Notify the user",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => "displayed",
      dependsOn: ["create_file"],
    };

    mockCreateSseClient.mockReturnValueOnce(makeMockStream(makeTextStream("Hello")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
        model: "test-model",
        tools: [toolWithDeps],
      });
    });

    const body = getRequestBody(0);
    const sentTool = body.tools[0];
    expect(sentTool.dependsOn).toBeUndefined();
    expect(sentTool.executor).toBeUndefined();
  });

  it("removes only flagged tools when mixed with non-flagged tools", async () => {
    const saveTool: ToolConfig = {
      type: "function",
      function: {
        name: "memory_save",
        description: "Save memory",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => "saved",
      removeAfterExecution: true,
    };

    const searchTool: ToolConfig = {
      type: "function",
      function: {
        name: "web_search",
        description: "Search the web",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => "results",
    };

    mockCreateSseClient
      .mockReturnValueOnce(
        makeMockStream(makeToolCallStream("memory_save", { content: "test" })) as any
      )
      .mockReturnValueOnce(makeMockStream(makeTextStream("Done!")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "save this" }] }],
        model: "test-model",
        tools: [saveTool, searchTool],
      });
    });

    expect(mockCreateSseClient).toHaveBeenCalledTimes(2);

    const continuationBody = getRequestBody(1);
    const toolNames = continuationBody.tools?.map((t: any) => t.function?.name ?? t.name);
    expect(toolNames).not.toContain("memory_save");
    expect(toolNames).toContain("web_search");
  });

  it("surfaces a provider-sent in-stream error (e.g. timeout) as a real error", async () => {
    mockCreateSseClient.mockReturnValueOnce({
      stream: (async function* () {
        yield {
          type: "response.created",
          response: { id: "resp-1", model: "test-model" },
        };
        yield {
          error: {
            code: "timeout",
            message: "The request timed out while calling the model provider.",
          },
        };
      })(),
    } as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    let response: SendMessageResult | undefined;
    await act(async () => {
      response = await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
        model: "test-model",
      });
    });

    expect(response?.error).toBeTruthy();
    expect(response?.error).toContain("timed out");
    expect(result.current.isLoading).toBe(false);
  });

  it("continues the loop (despite skipContinuation) when a skipContinuation tool errors", async () => {
    const flakyQuietTool: ToolConfig = {
      type: "function",
      function: {
        name: "quiet_tool",
        description: "A skipContinuation tool that fails",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => {
        throw new Error("Upstream unavailable");
      },
      skipContinuation: true,
    };

    mockCreateSseClient
      .mockReturnValueOnce(makeMockStream(makeToolCallStream("quiet_tool", {})) as any)
      .mockReturnValueOnce(makeMockStream(makeTextStream("Sorry, that failed.")) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "run it" }] }],
        model: "test-model",
        tools: [flakyQuietTool],
      });
    });

    expect(mockCreateSseClient).toHaveBeenCalledTimes(2);

    const continuationBody = getRequestBody(1);
    const toolResultMsg = continuationBody.input.find((m: any) => m.role === "tool");
    expect(toolResultMsg).toBeDefined();
    expect(toolResultMsg.content[0].text).toContain("Upstream unavailable");
  });

  it("gives an executor the text written so far in the turn, so a turn-ending tool can refuse until there is some", async () => {
    const seen: (string | undefined)[] = [];
    const askTool: ToolConfig = {
      type: "function",
      function: {
        name: "ask_tool",
        description: "Ends the turn once the answer is written",
        arguments: { type: "object", properties: {} },
      },
      executor: async (_args, _signal, context) => {
        seen.push(context?.assistantText);
        return context?.assistantText?.trim() ? "shown" : { error: "Write the answer first." };
      },
      skipContinuation: true,
    };
    const [created, ...call] = makeToolCallStream("ask_tool", {});
    const textThenCall = [
      created,
      { type: "response.output_text.delta", delta: { OfString: "Here is the answer." } },
      ...call,
    ];

    mockCreateSseClient
      .mockReturnValueOnce(makeMockStream(makeToolCallStream("ask_tool", {})) as any)
      .mockReturnValueOnce(makeMockStream(textThenCall) as any);

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "run it" }] }],
        model: "test-model",
        tools: [askTool],
      });
    });

    expect(seen).toEqual(["", "Here is the answer."]);
    expect(mockCreateSseClient).toHaveBeenCalledTimes(2);
  });

  it("ends the loop (as usual) when a skipContinuation tool succeeds", async () => {
    const quietTool: ToolConfig = {
      type: "function",
      function: {
        name: "quiet_tool",
        description: "A skipContinuation tool",
        arguments: { type: "object", properties: {} },
      },
      executor: async () => "ok",
      skipContinuation: true,
    };

    mockCreateSseClient.mockReturnValueOnce(
      makeMockStream(makeToolCallStream("quiet_tool", {})) as any
    );

    const { result } = renderHook(() => useChat({ getToken: async () => "token" }));

    await act(async () => {
      await result.current.sendMessage({
        messages: [{ role: "user", content: [{ type: "text", text: "run it" }] }],
        model: "test-model",
        tools: [quietTool],
      });
    });

    expect(mockCreateSseClient).toHaveBeenCalledTimes(1);
  });
});
