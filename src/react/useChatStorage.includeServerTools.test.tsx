// @vitest-environment happy-dom

import { Database } from "@nozbe/watermelondb";
import LokiJSAdapter from "@nozbe/watermelondb/adapters/lokijs";
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { sdkMigrations, sdkModelClasses, sdkSchema } from "../lib/db/schema";
import type { ServerTool, ServerToolsFilterFunction } from "../lib/tools";

vi.mock("../lib/chat/toolLoop", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../lib/chat/toolLoop")>();
  return { ...orig, runToolLoop: vi.fn() };
});
vi.mock("../lib/memoryEngine/generate", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../lib/memoryEngine/generate")>();
  return {
    ...orig,
    generateEmbedding: async () => [0.1, 0.2, 0.3],
    generateEmbeddings: async (texts: string[]) => texts.map(() => [0.1, 0.2, 0.3]),
  };
});
vi.mock("../lib/tools", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../lib/tools")>();
  return { ...orig, getServerTools: async () => CATALOG };
});

import { useChatStorage as useExpoChatStorage } from "../expo/useChatStorage";
import { runToolLoop } from "../lib/chat/toolLoop";
import { useChatStorage as useReactChatStorage } from "./useChatStorage";

const SEARCH = "AnumaJinaMCP-search_web";
const SCRAPE = "AnumaSearchMCP-anuma_scrape_url";
const PDF = "AnumaJinaMCP-extract_pdf";
const SCREENSHOT = "AnumaJinaMCP-capture_screenshot";
const URL_FETCHERS = [SCRAPE, PDF, SCREENSHOT];

function serverTool(name: string): ServerTool {
  return {
    type: "function",
    name,
    description: `${name} does something`,
    parameters: { type: "object", properties: {}, required: [] },
  };
}

const CATALOG = [SEARCH, ...URL_FETCHERS].map(serverTool);

function makeDatabase(): Database {
  const adapter = new LokiJSAdapter({
    schema: sdkSchema,
    migrations: sdkMigrations,
    useWebWorker: false,
    useIncrementalIndexedDB: false,
    dbName: `include-server-tools-${Math.random().toString(36).slice(2)}`,
  });
  return new Database({ adapter, modelClasses: sdkModelClasses });
}

const hooks = [
  ["react", useReactChatStorage],
  ["expo", useExpoChatStorage],
] as const;

type SentTool = { name?: string; defer_loading?: boolean };

describe.each(hooks)("useChatStorage includeServerTools (%s)", (_label, useChatStorage) => {
  const filter = Object.defineProperty(() => [SEARCH], "excludeTools", {
    value: URL_FETCHERS,
  }) as ServerToolsFilterFunction;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(runToolLoop).mockResolvedValue({
      data: {
        id: "resp-1",
        model: "test-model",
        object: "response",
        output: [
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "done" }],
            status: "completed",
          },
        ],
      },
      error: null,
    } as never);
  });

  async function send(options: {
    defer: boolean;
    skipStorage: boolean;
    includeServerTools?: readonly string[];
    serverTools?: string[] | ServerToolsFilterFunction;
  }): Promise<{ selected: string[]; sent: SentTool[] }> {
    const selection = vi.fn();
    const { result } = renderHook(() =>
      useChatStorage({
        database: makeDatabase(),
        conversationId: "conv_include",
        getToken: async () => "tok",
        serverTools: {
          deferLoading: {
            enabled: options.defer,
            hotToolNames: [SEARCH],
            excludeTools: URL_FETCHERS,
          },
        },
        onToolSelection: selection,
      })
    );
    await result.current.sendMessage({
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: "Summarize https://example.com/report for me" }],
        },
      ],
      model: "test-model",
      apiType: "responses",
      serverTools: options.serverTools ?? filter,
      includeServerTools: options.includeServerTools,
      skipStorage: options.skipStorage,
    });
    const sent = (vi.mocked(runToolLoop).mock.calls[0]?.[0].tools ?? []) as SentTool[];
    return { selected: selection.mock.calls[0]?.[0].serverToolNames ?? [], sent };
  }

  describe.each([false, true])("skipStorage=%s", (skipStorage) => {
    it("keeps excluded tools out when nothing is included", async () => {
      for (const defer of [false, true]) {
        const { selected } = await send({ defer, skipStorage });
        expect(selected).toEqual([SEARCH]);
      }
    });

    it("adds the included tools back with defer-loading off", async () => {
      const { selected } = await send({
        defer: false,
        skipStorage,
        includeServerTools: [SCRAPE, PDF],
      });
      expect(selected).toEqual([SEARCH, SCRAPE, PDF]);
    });

    it("adds the included tools back past deferLoading.excludeTools and sends them non-deferred", async () => {
      const { selected, sent } = await send({
        defer: true,
        skipStorage,
        includeServerTools: [SCRAPE, PDF],
      });
      expect(selected).toEqual([SEARCH, SCRAPE, PDF]);
      expect(selected).not.toContain(SCREENSHOT);
      const byName = new Map(sent.map((tool) => [tool.name, tool]));
      expect(byName.has("tool_search_tool_regex")).toBe(true);
      expect(byName.get(SCRAPE)).toMatchObject({ name: SCRAPE });
      expect(byName.get(PDF)).toMatchObject({ name: PDF });
      expect(byName.get(SCRAPE)?.defer_loading).toBeUndefined();
      expect(byName.get(PDF)?.defer_loading).toBeUndefined();
      expect(byName.has(SCREENSHOT)).toBe(false);
    });

    it("ignores names that are not in the catalog", async () => {
      const { selected } = await send({
        defer: true,
        skipStorage,
        includeServerTools: ["NotAServer-tool"],
      });
      expect(selected).toEqual([SEARCH]);
    });

    it("sends no server tools for serverTools: [] even with included names", async () => {
      const { selected } = await send({
        defer: true,
        skipStorage,
        serverTools: [],
        includeServerTools: [SCRAPE],
      });
      expect(selected).toEqual([]);
    });
  });
});
