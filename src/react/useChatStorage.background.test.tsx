// @vitest-environment happy-dom

import { Database } from "@nozbe/watermelondb";
import LokiJSAdapter from "@nozbe/watermelondb/adapters/lokijs";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { sdkMigrations, sdkModelClasses, sdkSchema } from "../lib/db/schema";

vi.mock("../lib/chat/toolLoop", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../lib/chat/toolLoop")>();
  return { ...orig, runToolLoop: vi.fn() };
});
vi.mock("../lib/chat/resumeStream", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../lib/chat/resumeStream")>();
  return { ...orig, resumeStream: vi.fn(), listActiveStreams: vi.fn() };
});
vi.mock("../lib/memoryEngine/generate", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../lib/memoryEngine/generate")>();
  return {
    ...orig,
    generateEmbedding: () => Promise.resolve([0.1, 0.2, 0.3]),
    generateEmbeddings: (texts: string[]) => Promise.resolve(texts.map(() => [0.1, 0.2, 0.3])),
  };
});

import { sealInboxItem, sealInboxText } from "../lib/chat/fixtures/sealInboxItem";
import { type InboxItem, openInboxSealedText, type VaultInbox } from "../lib/chat/inbox";
import { listActiveStreams, resumeStream } from "../lib/chat/resumeStream";
import { runToolLoop } from "../lib/chat/toolLoop";
import { localChatBackend } from "../lib/storage/WatermelonChatStorageAdapter";
import { useChatStorage } from "./useChatStorage";

function makeDatabase(): Database {
  const adapter = new LokiJSAdapter({
    schema: sdkSchema,
    migrations: sdkMigrations,
    useWebWorker: false,
    useIncrementalIndexedDB: false,
    dbName: `background-${Math.random().toString(36).slice(2)}`,
  });
  return new Database({ adapter, modelClasses: sdkModelClasses });
}

function answer(text: string) {
  return {
    id: "resp",
    model: "anthropic/claude-opus-5-5",
    object: "response",
    output: [
      {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text }],
        status: "completed",
      },
    ],
  };
}

const userTurn = {
  messages: [{ role: "user" as const, content: [{ type: "text" as const, text: "hello" }] }],
  model: "auto",
  serverTools: [] as string[],
};

function renderStorage(options: { background?: boolean } = {}) {
  const database = makeDatabase();
  return renderHook(() =>
    useChatStorage({
      database,
      conversationId: "conv_bg",
      getToken: () => Promise.resolve("tok"),
      baseUrl: "https://portal.example",
      resumable: true,
      background: options.background ?? true,
    })
  );
}

describe("useChatStorage background turns", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("stores the live answer under the turn's reply id and tells portal both ids", async () => {
    vi.mocked(runToolLoop).mockImplementation((options) => {
      options.onStreamMeta?.({ inferenceId: "0xround0", round: 0 });
      options.onStreamMeta?.({ inferenceId: "0xround1", round: 1 });
      return Promise.resolve({ data: answer("Final."), error: null } as never);
    });
    const { result } = renderStorage();

    let sent: Awaited<ReturnType<typeof result.current.sendMessage>> | undefined;
    await act(async () => {
      sent = await result.current.sendMessage(userTurn);
    });

    const headers = vi.mocked(runToolLoop).mock.calls[0][0].headers ?? {};
    expect(headers["X-Assistant-Message-ID"]).toMatch(/^msg_bg_/);
    expect(headers["X-Parent-Message-ID"]).toBe(sent?.userMessage?.uniqueId);
    expect(sent?.assistantMessage?.uniqueId).toBe(headers["X-Assistant-Message-ID"]);
  });

  it("uses the caller's assistantUniqueId as the turn's reply id", async () => {
    vi.mocked(runToolLoop).mockResolvedValue({ data: answer("Final."), error: null } as never);
    const { result } = renderStorage();

    let sent: Awaited<ReturnType<typeof result.current.sendMessage>> | undefined;
    await act(async () => {
      sent = await result.current.sendMessage({ ...userTurn, assistantUniqueId: "msg_mine" });
    });

    expect(vi.mocked(runToolLoop).mock.calls[0][0].headers).toMatchObject({
      "X-Assistant-Message-ID": "msg_mine",
    });
    expect(sent?.assistantMessage?.uniqueId).toBe("msg_mine");
  });

  it("writes no assistant or error row when the turn detaches", async () => {
    vi.mocked(runToolLoop).mockImplementation((options) => {
      options.onStreamMeta?.({ inferenceId: "0xdetached", round: 0 });
      return Promise.resolve({ data: null, error: "network error", connectionLost: true } as never);
    });
    const { result } = renderStorage();

    let sent: Awaited<ReturnType<typeof result.current.sendMessage>> | undefined;
    await act(async () => {
      sent = await result.current.sendMessage(userTurn);
    });

    expect(sent).toMatchObject({
      error: "Request detached",
      detached: true,
      resume: { inferenceId: "0xdetached" },
    });
    const messages = await result.current.getMessages("conv_bg");
    expect(messages.map((m) => m.role)).toEqual(["user"]);
    expect(messages[0].error).toBeFalsy();
  });

  it("stores a provider error under the turn's reply id instead of detaching", async () => {
    vi.mocked(runToolLoop).mockImplementation((options) => {
      options.onStreamMeta?.({ inferenceId: "0xprovider", round: 0 });
      return Promise.resolve({ data: null, error: "Provider rate limited" } as never);
    });
    const { result } = renderStorage();

    let sent: Awaited<ReturnType<typeof result.current.sendMessage>> | undefined;
    await act(async () => {
      sent = await result.current.sendMessage(userTurn);
    });

    expect(sent).not.toHaveProperty("detached");
    const replyId = vi.mocked(runToolLoop).mock.calls[0][0].headers?.["X-Assistant-Message-ID"];
    const messages = await result.current.getMessages("conv_bg");
    expect(messages.map((m) => [m.role, m.error ?? null])).toEqual([
      ["user", "Provider rate limited"],
      ["assistant", "Provider rate limited"],
    ]);
    expect(messages[1].uniqueId).toBe(replyId);
  });

  it("stores a stopped answer under the turn's reply id", async () => {
    vi.mocked(runToolLoop).mockResolvedValue({
      data: answer("Half"),
      error: "Request aborted",
    } as never);
    const { result } = renderStorage();

    let sent: Awaited<ReturnType<typeof result.current.sendMessage>> | undefined;
    await act(async () => {
      sent = await result.current.sendMessage(userTurn);
    });

    const replyId = vi.mocked(runToolLoop).mock.calls[0][0].headers?.["X-Assistant-Message-ID"];
    expect(sent?.assistantMessage).toMatchObject({ uniqueId: replyId, wasStopped: true });
  });

  it("sends no turn headers without background", async () => {
    vi.mocked(runToolLoop).mockResolvedValue({ data: answer("Done."), error: null } as never);
    const { result } = renderStorage({ background: false });

    await act(async () => {
      await result.current.sendMessage(userTurn);
    });

    const headers = vi.mocked(runToolLoop).mock.calls[0][0].headers ?? {};
    expect(headers).not.toHaveProperty("X-Parent-Message-ID");
    expect(headers).not.toHaveProperty("X-Assistant-Message-ID");
  });

  it("lists running generations from the portal", async () => {
    const running = [
      {
        inferenceId: "0xlive",
        assistantMessageId: "msg_bg_live",
        conversationId: "conv_bg",
        parentMessageId: "msg_user",
        apiType: "responses" as const,
        startedAt: "2026-11-02T12:00:00Z",
      },
    ];
    vi.mocked(listActiveStreams).mockResolvedValue(running);
    const { result } = renderStorage();

    let streams: Awaited<ReturnType<typeof result.current.getActiveStreams>> | undefined;
    await act(async () => {
      streams = await result.current.getActiveStreams("conv_bg");
    });

    expect(streams).toEqual(running);
    expect(listActiveStreams).toHaveBeenCalledWith({
      token: "tok",
      baseUrl: "https://portal.example",
      conversationId: "conv_bg",
    });
  });

  it("shows a running generation without storing anything", async () => {
    vi.mocked(resumeStream).mockResolvedValue({
      data: answer("Watched answer.") as never,
      error: null,
      interrupted: false,
    });
    const { result } = renderStorage();

    let watched: Awaited<ReturnType<typeof result.current.watchStream>> | undefined;
    await act(async () => {
      watched = await result.current.watchStream({
        inferenceId: "0xlive",
        assistantMessageId: "msg_bg_live",
        conversationId: "conv_bg",
        parentMessageId: "msg_user",
        apiType: "responses",
        model: "anthropic/claude-opus-5-5",
        startedAt: "2026-11-02T12:00:00Z",
      });
    });

    expect(watched?.error).toBeNull();
    expect(vi.mocked(resumeStream).mock.calls[0][0].handle).toEqual({
      inferenceId: "0xlive",
      apiType: "responses",
      model: "anthropic/claude-opus-5-5",
      conversationId: "conv_bg",
    });
    expect(await result.current.getMessages("conv_bg")).toEqual([]);
  });

  describe("inbox", () => {
    const fromB64url = (value: string) => {
      const padded = value.replace(/-/g, "+").replace(/_/g, "/");
      return Uint8Array.from(atob(padded + "=".repeat((4 - (padded.length % 4)) % 4)), (c) =>
        c.charCodeAt(0)
      );
    };

    function sealedAnswer(id: string, parent: string | null, status = "completed") {
      return {
        v: 1,
        inference_id: id,
        conversation_id: "conv_bg",
        parent_message_id: parent,
        api_type: "responses",
        model: "anthropic/claude-opus-5-5",
        status,
        pending_tool: status === "tool_request" ? "get_location" : null,
        response: answer("Answer from the inbox."),
        finished_at: "2026-11-02T12:00:00Z",
      };
    }

    function fakeInbox(entries: Array<{ id: string; plaintext?: unknown; sealed?: string }>) {
      let publicKey: string | null = null;
      const removed: string[] = [];
      const registered: string[] = [];
      const inbox: VaultInbox = {
        putPublicKey: (key) => {
          publicKey = key;
          registered.push(key);
          return Promise.resolve();
        },
        list: async () => {
          const items: InboxItem[] = [];
          for (const entry of entries) {
            if (removed.includes(entry.id)) continue;
            items.push({
              id: entry.id,
              sealed: entry.sealed ?? (await sealInboxItem(publicKey!, entry.id, entry.plaintext)),
              created_at: "t",
            });
          }
          return items;
        },
        remove: (id) => {
          removed.push(id);
          return Promise.resolve();
        },
      };
      return { inbox, removed, registered };
    }

    const walletSigner = vi.fn(() => Promise.resolve("0x" + "ab".repeat(65)));

    async function deviceWithTurn(...parents: string[]): Promise<Database> {
      const database = makeDatabase();
      const local = localChatBackend(database)({});
      await local.createConversation({ conversationId: "conv_bg" });
      for (const uniqueId of parents) {
        await local.createMessage({
          conversationId: "conv_bg",
          role: "user",
          content: "question",
          model: "",
          uniqueId,
        });
      }
      return database;
    }

    function renderWithInbox(
      inbox: VaultInbox,
      database: Database,
      extra: Partial<Parameters<typeof useChatStorage>[0]> = {}
    ) {
      return renderHook(() =>
        useChatStorage({
          database,
          conversationId: "conv_bg",
          getToken: () => Promise.resolve("tok"),
          walletAddress: "0x1111111111111111111111111111111111111111",
          signMessage: walletSigner,
          resumable: true,
          background: true,
          inbox,
          ...extra,
        })
      );
    }

    describe("openSealedWithInboxKey", () => {
      async function registeredKey(database: Database) {
        const box = fakeInbox([]);
        const view = renderWithInbox(box.inbox, database);
        await act(async () => {
          await view.result.current.deliverInbox();
        });
        return { ...box, view };
      }

      it("opens a reward code sealed to the key that deliverInbox registers", async () => {
        const database = await deviceWithTurn("msg_parent");
        const { registered, removed, view } = await registeredKey(database);
        const sealed = await sealInboxText(
          registered[0],
          "referral-reward-claim-7",
          "TEST-REWARD-CODE-0007"
        );
        const before = await view.result.current.getMessages("conv_bg");

        await expect(
          view.result.current.openSealedWithInboxKey(sealed, "referral-reward-claim-7")
        ).resolves.toBe("TEST-REWARD-CODE-0007");
        await expect(
          view.result.current.openSealedWithInboxKey(sealed, "referral-reward-claim-8")
        ).rejects.toThrow();
        expect(registered).toHaveLength(1);
        expect(removed).toEqual([]);
        expect(await view.result.current.getMessages("conv_bg")).toEqual(before);
      });

      it("opens an envelope to the same text as openInboxSealedText", async () => {
        const database = await deviceWithTurn("msg_parent");
        const { registered, view } = await registeredKey(database);
        const sealed = await sealInboxText(
          registered[0],
          "referral-reward-claim-9",
          "TEST-REWARD-CODE-0009"
        );
        const fromHook = await view.result.current.openSealedWithInboxKey(
          sealed,
          "referral-reward-claim-9"
        );
        const standalone = await openInboxSealedText(
          {
            walletAddress: "0x1111111111111111111111111111111111111111",
            signMessage: walletSigner,
          },
          sealed,
          "referral-reward-claim-9"
        );
        expect(fromHook).toBe("TEST-REWARD-CODE-0009");
        expect(standalone).toBe(fromHook);
      });

      it("throws a clear error before the inbox key exists", async () => {
        const { result } = renderHook(() =>
          useChatStorage({
            database: makeDatabase(),
            conversationId: "conv_bg",
            getToken: () => Promise.resolve("tok"),
            inbox: fakeInbox([]).inbox,
          })
        );
        await expect(
          result.current.openSealedWithInboxKey("{}", "referral-reward-claim-7")
        ).rejects.toThrow("No inbox key");
      });
    });

    it("treats an inbox answer as pre-processed when the hook has pre-processors, since the flag is not known", async () => {
      const draw = vi.fn((args: Record<string, unknown>) => Promise.resolve({ chart: args.title }));
      const response = answer("Here is the chart.");
      (response.output as unknown[]).push({
        type: "function_call",
        call_id: "call_chart",
        name: "display_chart",
        arguments: '{"title":"Rain"}',
      });
      const { inbox } = fakeInbox([
        {
          id: "0xchart",
          plaintext: {
            ...sealedAnswer("0xchart", "msg_parent"),
            assistant_message_id: "msg_chart_turn",
            response,
          },
        },
      ]);
      const { result } = renderWithInbox(inbox, await deviceWithTurn("msg_parent"), {
        detachedTools: [
          {
            type: "function",
            function: { name: "display_chart", arguments: {} },
            executor: draw,
            detachedClass: "render",
          },
        ],
        preProcessors: [() => Promise.resolve([])],
      });

      await act(async () => {
        await result.current.deliverInbox();
      });

      expect(draw).toHaveBeenCalledWith({ title: "Rain" }, undefined, {
        detached: true,
        messageIds: ["msg_parent", "msg_chart_turn"],
        preProcessed: true,
        userText: "question",
      });
    });

    it("draws the card a detached turn ended on, from the device's own display tool", async () => {
      const draw = vi.fn((args: Record<string, unknown>) => Promise.resolve({ chart: args.title }));
      const response = answer("Here is the chart.");
      (response.output as unknown[]).push({
        type: "function_call",
        call_id: "call_chart",
        name: "display_chart",
        arguments: '{"title":"Rain"}',
      });
      const { inbox } = fakeInbox([
        {
          id: "0xchart",
          plaintext: {
            ...sealedAnswer("0xchart", "msg_parent"),
            assistant_message_id: "msg_chart_turn",
            response,
          },
        },
      ]);
      const { result } = renderWithInbox(inbox, await deviceWithTurn("msg_parent"), {
        detachedTools: [
          {
            type: "function",
            function: { name: "display_chart", arguments: {} },
            executor: draw,
            detachedClass: "render",
          },
        ],
      });

      await act(async () => {
        await result.current.deliverInbox();
      });

      expect(draw).toHaveBeenCalledWith({ title: "Rain" }, undefined, {
        detached: true,
        messageIds: ["msg_parent", "msg_chart_turn"],
        userText: "question",
      });
      const rows = await result.current.getMessages("conv_bg");
      const toolRow = rows.find((row) => row.parentMessageId === "msg_chart_turn");
      expect(toolRow).toMatchObject({ role: "user", origin: "tool_result" });
      expect(toolRow?.content).toContain('Tool "display_chart" returned: {"chart":"Rain"}');
    });

    it("never saves a memory the portal left unanswered when the turn paused", async () => {
      const save = vi.fn(() => Promise.resolve("Memory saved."));
      const response = answer("Let me save that.");
      (response.output as unknown[]).push({
        type: "function_call",
        call_id: "call_save",
        name: "memory_vault_save",
        arguments: '{"content":"likes tea"}',
      });
      const { inbox } = fakeInbox([
        {
          id: "0xpaused",
          plaintext: {
            ...sealedAnswer("0xpaused", "msg_parent", "tool_request"),
            assistant_message_id: "msg_paused_turn",
            response,
          },
        },
      ]);
      const { result } = renderWithInbox(inbox, await deviceWithTurn("msg_parent"), {
        detachedTools: [
          {
            type: "function",
            function: { name: "memory_vault_save", arguments: {} },
            executor: save,
            detachedClass: "deferred",
          },
        ],
      });

      await act(async () => {
        await result.current.deliverInbox();
      });

      expect(save).not.toHaveBeenCalled();
    });

    it("keeps the item when the card's result cannot be saved, and saves it on the next delivery", async () => {
      let attempt = 0;
      const draw = vi.fn(() =>
        Promise.resolve(++attempt === 1 ? { size: BigInt(1) } : { chart: "Rain" })
      );
      const response = answer("Here is the chart.");
      (response.output as unknown[]).push({
        type: "function_call",
        call_id: "call_chart",
        name: "display_chart",
        arguments: '{"title":"Rain"}',
      });
      const { inbox, removed } = fakeInbox([
        {
          id: "0xretry",
          plaintext: {
            ...sealedAnswer("0xretry", "msg_parent"),
            assistant_message_id: "msg_retry_turn",
            response,
          },
        },
      ]);
      const { result } = renderWithInbox(inbox, await deviceWithTurn("msg_parent"), {
        detachedTools: [
          {
            type: "function",
            function: { name: "display_chart", arguments: {} },
            executor: draw,
            detachedClass: "render",
          },
        ],
      });

      let first: Awaited<ReturnType<typeof result.current.deliverInbox>> | undefined;
      await act(async () => {
        first = await result.current.deliverInbox();
      });
      expect(first?.[0]?.status).toBe("retry");
      expect(removed).toEqual([]);

      await act(async () => {
        await result.current.deliverInbox();
      });
      expect(removed).toEqual(["0xretry"]);
      const rows = await result.current.getMessages("conv_bg");
      expect(rows.find((row) => row.uniqueId === "msg_retry_turn_tool_results")?.content).toContain(
        '"chart":"Rain"'
      );
    });

    it("stores a sealed answer once under the sender's reply id and registers the key once", async () => {
      const { inbox, removed, registered } = fakeInbox([
        {
          id: "0xinbox",
          plaintext: {
            ...sealedAnswer("0xinbox", "msg_parent"),
            assistant_message_id: "msg_bg_turn",
          },
        },
      ]);
      const { result } = renderWithInbox(inbox, await deviceWithTurn("msg_parent"));

      let delivered: Awaited<ReturnType<typeof result.current.deliverInbox>> | undefined;
      await act(async () => {
        delivered = await result.current.deliverInbox();
      });
      await act(async () => {
        await result.current.deliverInbox();
      });

      expect(delivered).toMatchObject([
        {
          id: "0xinbox",
          status: "stored",
          assistantMessage: {
            uniqueId: "msg_bg_turn",
            content: "Answer from the inbox.",
            parentMessageId: "msg_parent",
            model: "anthropic/claude-opus-5-5",
          },
        },
      ]);
      expect(removed).toEqual(["0xinbox"]);
      expect(registered).toHaveLength(1);
      expect(fromB64url(registered[0])).toHaveLength(65);
    });

    it("keeps the answer summary the portal sealed with the answer", async () => {
      const sources = [
        { name: "AnumaSearchMCP-anuma_text_search", status: "ok" },
        { name: "context:coinmarketcap", status: "ok" },
      ];
      const { inbox } = fakeInbox([
        {
          id: "0xsum",
          plaintext: {
            ...sealedAnswer("0xsum", "msg_parent"),
            assistant_message_id: "msg_bg_turn",
            response: {
              ...answer("Answer from the inbox."),
              answer_summary: { duration_ms: 4200, source_count: 2, sources },
            },
          },
        },
      ]);
      const { result } = renderWithInbox(inbox, await deviceWithTurn("msg_parent"));

      await act(async () => {
        await result.current.deliverInbox();
      });

      const stored = (await result.current.getMessages("conv_bg")).find(
        (message) => message.uniqueId === "msg_bg_turn"
      );
      expect(stored?.usage?.answerSummary).toEqual({ durationMs: 4200, sourceCount: 2, sources });
    });

    it("registers the key with a new inbox handed to the same hook", async () => {
      const first = fakeInbox([]);
      const second = fakeInbox([]);
      const database = await deviceWithTurn();
      const { result, rerender } = renderHook(
        ({ inbox }: { inbox: VaultInbox }) =>
          useChatStorage({
            database,
            conversationId: "conv_bg",
            getToken: () => Promise.resolve("tok"),
            walletAddress: "0x1111111111111111111111111111111111111111",
            signMessage: walletSigner,
            resumable: true,
            background: true,
            inbox,
          }),
        { initialProps: { inbox: first.inbox } }
      );
      await act(async () => {
        await result.current.deliverInbox();
      });
      rerender({ inbox: second.inbox });
      await act(async () => {
        await result.current.deliverInbox();
      });

      expect(first.registered).toHaveLength(1);
      expect(second.registered).toEqual(first.registered);
    });

    it("falls back to the inference id when the sender sent no reply id", async () => {
      const { inbox } = fakeInbox([{ id: "0xnoid", plaintext: sealedAnswer("0xnoid", null) }]);
      const { result } = renderWithInbox(inbox, await deviceWithTurn());

      let delivered: Awaited<ReturnType<typeof result.current.deliverInbox>> | undefined;
      await act(async () => {
        delivered = await result.current.deliverInbox();
      });

      expect(delivered).toMatchObject([
        { status: "stored", assistantMessage: { uniqueId: "msg_bg_0xnoid" } },
      ]);
    });

    it("never overwrites an answer the live client already stored", async () => {
      const database = await deviceWithTurn("msg_parent");
      await localChatBackend(database)({}).createMessage({
        conversationId: "conv_bg",
        role: "assistant",
        content: "Live answer.",
        model: "m",
        uniqueId: "msg_bg_live",
      });
      const { inbox, removed } = fakeInbox([
        {
          id: "0xlive",
          plaintext: {
            ...sealedAnswer("0xlive", "msg_parent"),
            assistant_message_id: "msg_bg_live",
          },
        },
      ]);
      const { result } = renderWithInbox(inbox, database);

      let delivered: Awaited<ReturnType<typeof result.current.deliverInbox>> | undefined;
      await act(async () => {
        delivered = await result.current.deliverInbox();
      });

      expect(delivered).toMatchObject([{ status: "delivered" }]);
      expect(removed).toEqual(["0xlive"]);
      const assistants = (await result.current.getMessages("conv_bg")).filter(
        (m) => m.role === "assistant"
      );
      expect(assistants.map((m) => m.content)).toEqual(["Live answer."]);
    });

    it("replaces a stopped partial under the reply id with the finished answer", async () => {
      const database = await deviceWithTurn("msg_parent");
      await localChatBackend(database)({}).createMessage({
        conversationId: "conv_bg",
        role: "assistant",
        content: "Half an",
        model: "m",
        wasStopped: true,
        parentMessageId: "msg_parent",
        uniqueId: "msg_bg_cut",
      });
      const { inbox, removed } = fakeInbox([
        {
          id: "0xcut",
          plaintext: { ...sealedAnswer("0xcut", "msg_parent"), assistant_message_id: "msg_bg_cut" },
        },
      ]);
      const { result } = renderWithInbox(inbox, database);

      let delivered: Awaited<ReturnType<typeof result.current.deliverInbox>> | undefined;
      await act(async () => {
        delivered = await result.current.deliverInbox();
      });

      expect(delivered).toMatchObject([{ status: "stored" }]);
      expect(removed).toEqual(["0xcut"]);
      const assistants = (await result.current.getMessages("conv_bg")).filter(
        (m) => m.role === "assistant"
      );
      expect(assistants.map((m) => [m.uniqueId, m.content, !!m.wasStopped])).toEqual([
        ["msg_bg_cut", "Answer from the inbox.", false],
      ]);
    });

    it("replaces the error row of a turn that dropped before portal's id arrived", async () => {
      vi.mocked(runToolLoop).mockResolvedValueOnce({
        data: null,
        error: "network error",
        connectionLost: true,
      } as never);
      const entries: Array<{ id: string; plaintext: unknown }> = [];
      const { inbox, removed } = fakeInbox(entries);
      const { result } = renderWithInbox(inbox, await deviceWithTurn());

      let sent: Awaited<ReturnType<typeof result.current.sendMessage>> | undefined;
      await act(async () => {
        sent = await result.current.sendMessage(userTurn);
      });
      const replyId = vi.mocked(runToolLoop).mock.calls[0][0].headers?.["X-Assistant-Message-ID"];
      const rows = () => result.current.getMessages("conv_bg");
      expect((await rows()).map((m) => [m.role, m.uniqueId === replyId, m.error ?? null])).toEqual([
        ["user", false, "network error"],
        ["assistant", true, "network error"],
      ]);
      entries.push({
        id: "0xdrop",
        plaintext: {
          ...sealedAnswer("0xdrop", sent!.userMessage!.uniqueId),
          assistant_message_id: replyId,
        },
      });

      let delivered: Awaited<ReturnType<typeof result.current.deliverInbox>> | undefined;
      await act(async () => {
        delivered = await result.current.deliverInbox();
      });

      expect(delivered).toMatchObject([{ status: "stored" }]);
      expect(delivered?.[0].assistantMessage?.error).toBeFalsy();
      expect((await rows()).map((m) => [m.role, m.content, !!m.error, !!m.wasStopped])).toEqual([
        ["user", "hello", false, false],
        ["assistant", "Answer from the inbox.", false, false],
      ]);
      expect(removed).toEqual(["0xdrop"]);
    });

    it("leaves an answer for the device that has the turn", async () => {
      const { inbox, removed } = fakeInbox([
        {
          id: "0xother",
          plaintext: {
            ...sealedAnswer("0xother", "msg_on_laptop"),
            assistant_message_id: "msg_bg_x",
          },
        },
        { id: "0xnoparent", plaintext: sealedAnswer("0xnoparent", null) },
      ]);
      const phone = makeDatabase();
      const { result } = renderWithInbox(inbox, phone);

      let delivered: Awaited<ReturnType<typeof result.current.deliverInbox>> | undefined;
      await act(async () => {
        delivered = await result.current.deliverInbox();
      });

      expect(delivered).toMatchObject([
        { id: "0xother", status: "elsewhere", assistantMessage: null },
        { id: "0xnoparent", status: "elsewhere", assistantMessage: null },
      ]);
      expect(removed).toEqual([]);
      expect(await localChatBackend(phone)({}).getMessagesByIds(["msg_bg_x"])).toEqual([]);
    });

    it("keeps an item it cannot open", async () => {
      const { inbox, removed } = fakeInbox([{ id: "0xbad", sealed: '{"v":9}' }]);
      const { result } = renderWithInbox(inbox, await deviceWithTurn());

      let delivered: Awaited<ReturnType<typeof result.current.deliverInbox>> | undefined;
      await act(async () => {
        delivered = await result.current.deliverInbox();
      });

      expect(delivered).toMatchObject([{ id: "0xbad", status: "unreadable" }]);
      expect(removed).toEqual([]);
    });

    it("stores a turn that stopped for a device tool as stopped", async () => {
      const { inbox } = fakeInbox([
        { id: "0xtool", plaintext: sealedAnswer("0xtool", "msg_tool_parent", "tool_request") },
      ]);
      const { result } = renderWithInbox(inbox, await deviceWithTurn("msg_tool_parent"));

      let delivered: Awaited<ReturnType<typeof result.current.deliverInbox>> | undefined;
      await act(async () => {
        delivered = await result.current.deliverInbox();
      });

      expect(delivered).toMatchObject([
        { status: "stored", assistantMessage: { wasStopped: true } },
      ]);
    });

    it("does nothing without a signed-in wallet", async () => {
      const putPublicKey = vi.fn<VaultInbox["putPublicKey"]>();
      const list = vi.fn<VaultInbox["list"]>(() => Promise.resolve([]));
      const inbox: VaultInbox = { putPublicKey, list, remove: vi.fn() };
      const database = makeDatabase();
      const { result } = renderHook(() =>
        useChatStorage({ database, conversationId: "conv_bg", inbox })
      );

      let delivered: Awaited<ReturnType<typeof result.current.deliverInbox>> | undefined;
      await act(async () => {
        delivered = await result.current.deliverInbox();
      });

      expect(delivered).toEqual([]);
      expect(putPublicKey).not.toHaveBeenCalled();
      expect(list).not.toHaveBeenCalled();
    });
  });
});
