import { describe, expect, it } from "vitest";

import type { ToolConfig } from "../chat/useChat/types";
import { APP_BUILDER_PROMPT } from "../../tools/appBuilderPrompt";
import { CONFIRM_TOOL_NAME } from "../../tools/confirmConstants";
import { FLIGHT_BOOK_TOOL_SET, FLIGHT_SERVER_TOOL_NAMES } from "../../tools/walletPaymentConstants";
import {
  activatedToolSetNames,
  BUILT_IN_TOOL_SETS,
  type CachedServerTools,
  clearServerToolsCache,
  createServerToolsFilter,
  defaultServerToolsFilter,
  deferFormattingConfig,
  getToolsChecksum,
  mergeTools,
  resolveDeferredServerTools,
  SERVER_TOOL_DEPENDENCY_SETS,
  type ServerTool,
  shouldRefreshTools,
  type ToolsCacheBackend,
  type ToolSet,
  toolSetSystemPrompts,
  withActiveToolSetServerTools,
  withIncludedServerTools,
} from "./serverTools";

describe("mergeTools — client-side field preservation", () => {
  const removeAfterResult = (result: unknown) => result === "declined";
  const clientTool: ToolConfig = {
    type: "function",
    function: { name: "memory_vault_save", parameters: { type: "object", properties: {} } },
    executor: async () => "ok",
    skipContinuation: true,
    removeAfterExecution: true,
    removeAfterResult,
    deAnonymizeArgs: true,
    dependsOn: ["other"],
  };

  const argumentsTool: ToolConfig = {
    ...clientTool,
    function: { name: "memory_vault_save", arguments: { type: "object", properties: {} } },
  };

  for (const apiType of ["responses", "completions"] as const) {
    for (const [shape, tool] of [
      ["parameters", clientTool],
      ["arguments", argumentsTool],
    ] as const) {
      it(`preserves client-side fields through ${apiType} normalization (${shape})`, () => {
        const [merged] = mergeTools([], [tool], apiType) as Array<Record<string, unknown>>;
        expect(typeof merged.executor).toBe("function");
        expect(merged.deAnonymizeArgs).toBe(true);
        expect(merged.skipContinuation).toBe(true);
        expect(merged.removeAfterExecution).toBe(true);
        expect(merged.removeAfterResult).toBe(removeAfterResult);
        expect(merged.dependsOn).toEqual(["other"]);
      });
    }
  }
});

describe("toolSetSystemPrompts", () => {
  it("attaches APP_BUILDER_PROMPT to the built-in app-generation set", () => {
    const appSet = BUILT_IN_TOOL_SETS.find((s) => s.name === "app-generation");
    expect(appSet?.systemPrompt).toBe(APP_BUILDER_PROMPT);
  });

  it("returns the app-builder prompt when an app-gen anchor is selected", () => {
    expect(toolSetSystemPrompts(["create_file"])).toEqual([APP_BUILDER_PROMPT]);
    expect(toolSetSystemPrompts(["patch_file", "App.css"])).toEqual([APP_BUILDER_PROMPT]);
  });

  it("activates on anchors only, not on non-anchor members", () => {
    expect(toolSetSystemPrompts(["read_file"])).toEqual([]);
  });

  it("returns nothing when no set's anchor is present", () => {
    expect(toolSetSystemPrompts(["some_unrelated_tool"])).toEqual([]);
    expect(toolSetSystemPrompts([])).toEqual([]);
  });

  it("de-duplicates when multiple anchors of the same set are selected", () => {
    expect(toolSetSystemPrompts(["create_file", "patch_file"])).toEqual([APP_BUILDER_PROMPT]);
  });

  it("skips sets that carry no systemPrompt (e.g. slides today)", () => {
    expect(toolSetSystemPrompts(["plan_deck"])).toEqual([]);
  });

  it("preserves toolSets order and skips promptless sets with a custom list", () => {
    const sets: ToolSet[] = [
      { name: "a", members: ["a1"], anchors: ["a1"], systemPrompt: "PROMPT_A" },
      { name: "b", members: ["b1"], anchors: ["b1"] },
      { name: "c", members: ["c1"], anchors: ["c1"], systemPrompt: "PROMPT_C" },
    ];
    expect(toolSetSystemPrompts(["c1", "a1", "b1"], sets)).toEqual(["PROMPT_A", "PROMPT_C"]);
  });

  it("accepts a Set as input", () => {
    expect(toolSetSystemPrompts(new Set(["create_file"]))).toEqual([APP_BUILDER_PROMPT]);
  });

  it("gates on activatedSetNames when provided", () => {
    expect(toolSetSystemPrompts(["create_file"], BUILT_IN_TOOL_SETS, new Set())).toEqual([]);
    expect(
      toolSetSystemPrompts(["create_file"], BUILT_IN_TOOL_SETS, new Set(["app-generation"]))
    ).toEqual([APP_BUILDER_PROMPT]);
  });
});

describe("activatedToolSetNames", () => {
  it("activates only when an anchor clears anchorMinSimilarity", () => {
    expect(activatedToolSetNames(new Map([["create_file", 0.54]]))).toEqual(new Set());
    expect(activatedToolSetNames(new Map([["create_file", 0.55]]))).toEqual(
      new Set(["app-generation"])
    );
  });

  it("activates a forced set regardless of score", () => {
    expect(
      activatedToolSetNames(
        new Map([["create_file", 0.1]]),
        BUILT_IN_TOOL_SETS,
        new Set(["app-generation"])
      )
    ).toEqual(new Set(["app-generation"]));
  });

  it("does not activate on a non-anchor member's score", () => {
    expect(activatedToolSetNames(new Map([["read_file", 0.99]]))).toEqual(new Set());
  });
});

describe("connector tool sets (#587)", () => {
  it.each([
    [
      "gmail",
      ["gmail_search_messages", "gmail_get_message", "gmail_create_draft", "gmail_send_message"],
    ],
    [
      "google-calendar",
      [
        "google_calendar_list_events",
        "google_calendar_create_event",
        "google_calendar_update_event",
      ],
    ],
    [
      "google-drive",
      [
        "google_drive_search",
        "google_drive_list_recent",
        "google_drive_get_content",
        "google_drive_create_file",
        "google_drive_update_file",
      ],
    ],
    ["notion", ["notion-search", "notion-fetch", "notion-create-pages", "notion-update-page"]],
  ])("defines %s with the expected members and no systemPrompt", (name, members) => {
    const set = BUILT_IN_TOOL_SETS.find((s) => s.name === name);
    expect(set).toBeDefined();
    expect(set?.members).toEqual(members);
    expect(set?.anchorMinSimilarity).toBe(0.53);
    expect(set?.anchors.every((a) => set.members.includes(a))).toBe(true);
    expect(set?.systemPrompt).toBeUndefined();
  });

  it("activates a connector set when its anchor clears the floor, pulling in every member", () => {
    expect(activatedToolSetNames(new Map([["gmail_search_messages", 0.53]]))).toEqual(
      new Set(["gmail"])
    );
    expect(activatedToolSetNames(new Map([["gmail_search_messages", 0.52]]))).toEqual(new Set());
  });
});

describe("mergeTools — defer-loading (Phase 3, opt-in)", () => {
  const st = (name: string): import("./serverTools").ServerTool => ({
    type: "function",
    name,
    description: `desc ${name}`,
    parameters: { type: "object", properties: {}, required: [] },
  });
  const catalog = [
    st("ZetaMCP-z_tool"),
    st("AnumaJinaMCP-read_url"),
    st("AnumaJinaMCP-search_web"),
    st("AnumaSearchMCP-anuma_text_search"),
    st("AnumaImageMCP-edit_cloud_image"),
  ];
  const hot = [
    "AnumaJinaMCP-search_web",
    "AnumaSearchMCP-anuma_text_search",
    "AnumaJinaMCP-read_url",
  ];

  it("OFF (absent/false) is byte-identical to today", () => {
    for (const apiType of ["responses", "completions"] as const) {
      const today = JSON.stringify(mergeTools(catalog, undefined, apiType));
      expect(
        JSON.stringify(
          mergeTools(catalog, undefined, apiType, { enabled: false, hotToolNames: hot })
        )
      ).toBe(today);
    }
  });

  it("ON (responses) emits [search] -> [hot in order] -> [deferred name-sorted] with full defs", () => {
    const merged = mergeTools(catalog, undefined, "responses", {
      enabled: true,
      hotToolNames: hot,
    }) as Array<Record<string, unknown>>;
    expect(merged[0].type).toBe("tool_search_tool_regex_20251119");
    expect(merged[0].name).toBe("tool_search_tool_regex");
    expect(merged[1].name).toBe("AnumaJinaMCP-search_web");
    expect(merged[2].name).toBe("AnumaSearchMCP-anuma_text_search");
    expect(merged[3].name).toBe("AnumaJinaMCP-read_url");
    expect(merged[4].name).toBe("AnumaImageMCP-edit_cloud_image");
    expect(merged[5].name).toBe("ZetaMCP-z_tool");
    expect(merged.slice(0, 4).every((t) => t.defer_loading === undefined)).toBe(true);
    expect(merged[4].defer_loading).toBe(true);
    expect(merged[5].defer_loading).toBe(true);
    expect(merged[4].description).toBe("desc AnumaImageMCP-edit_cloud_image");
    expect(merged[4].parameters).toEqual({ type: "object", properties: {}, required: [] });
  });

  it("ON + completions → defer DISABLED (responses-only): no tool_search, normal completions format", () => {
    const merged = mergeTools(catalog, undefined, "completions", {
      enabled: true,
      hotToolNames: hot,
    }) as Array<Record<string, unknown>>;
    expect(merged.every((t) => t.type !== "tool_search_tool_regex_20251119")).toBe(true);
    expect(merged.every((t) => t.defer_loading === undefined)).toBe(true);
    expect(merged).toEqual(mergeTools(catalog, undefined, "completions"));
  });

  it("ON responses format: flat defs + defer_loading on deferred", () => {
    const merged = mergeTools(catalog, undefined, "responses", {
      enabled: true,
      hotToolNames: hot,
    }) as Array<Record<string, unknown>>;
    expect(merged[0].type).toBe("tool_search_tool_regex_20251119");
    expect(merged[1].name).toBe("AnumaJinaMCP-search_web");
    expect(merged[1].defer_loading).toBeUndefined();
    expect(merged[4].name).toBe("AnumaImageMCP-edit_cloud_image");
    expect(merged[4].defer_loading).toBe(true);
    expect(merged[4].parameters).toEqual({ type: "object", properties: {}, required: [] });
  });

  it("ON is byte-stable across calls (same catalog -> same bytes)", () => {
    const a = JSON.stringify(
      mergeTools(catalog, undefined, "responses", { enabled: true, hotToolNames: hot })
    );
    const b = JSON.stringify(
      mergeTools([...catalog].reverse(), undefined, "responses", {
        enabled: true,
        hotToolNames: hot,
      })
    );
    expect(a).toBe(b);
  });
});

describe("mergeTools — defer-loading edge: empty server catalog + client tools", () => {
  const st = (name: string): import("./serverTools").ServerTool => ({
    type: "function",
    name,
    description: `d ${name}`,
    parameters: { type: "object", properties: {}, required: [] },
  });
  it("empty catalog + defer on → NO tool_search (nothing to load), client tools only", () => {
    const clientTool = {
      type: "function",
      function: { name: "display_chart", parameters: {} },
    } as never;
    const merged = mergeTools([], [clientTool], "responses", {
      enabled: true,
      hotToolNames: [],
    }) as Array<Record<string, unknown>>;
    const names = merged.map((t) => (t.function as { name?: string } | undefined)?.name ?? t.name);
    expect(names).not.toContain("tool_search_tool_regex");
    expect(merged.every((t) => t.type !== "tool_search_tool_regex_20251119")).toBe(true);
    expect(names).toEqual(["display_chart"]);
  });
  it("OFF + empty serverTools + client tools → only client tools (unchanged)", () => {
    const clientTool = {
      type: "function",
      function: { name: "display_chart", parameters: {} },
    } as never;
    const merged = mergeTools([], [clientTool], "completions") as Array<Record<string, unknown>>;
    expect(merged).toHaveLength(1);
    expect((merged[0].function as { name: string }).name).toBe("display_chart");
  });
  it("ON: non-empty catalog + client tools → [search, ...server, ...client] (no drop)", () => {
    const clientTool = {
      type: "function",
      function: { name: "display_chart", parameters: {} },
    } as never;
    const merged = mergeTools([st("AnumaJinaMCP-read_url")], [clientTool], "responses", {
      enabled: true,
      hotToolNames: ["AnumaJinaMCP-read_url"],
    }) as Array<Record<string, unknown>>;
    expect(merged[0].type).toBe("tool_search_tool_regex_20251119");
    const names = merged.map((t) => (t.function as { name?: string } | undefined)?.name ?? t.name);
    expect(names).toContain("AnumaJinaMCP-read_url");
    expect(names).toContain("display_chart");
  });
});

describe("mergeTools — defer-loading: duplicate hot names", () => {
  const st = (name: string): import("./serverTools").ServerTool => ({
    type: "function",
    name,
    description: `d ${name}`,
    parameters: { type: "object", properties: {}, required: [] },
  });
  it("emits each hot tool once even if hotToolNames repeats it", () => {
    const merged = mergeTools([st("AnumaJinaMCP-read_url")], undefined, "responses", {
      enabled: true,
      hotToolNames: ["AnumaJinaMCP-read_url", "AnumaJinaMCP-read_url"],
    }) as Array<Record<string, unknown>>;
    const names = merged.map((t) => (t.function as { name?: string } | undefined)?.name ?? t.name);
    expect(names.filter((n) => n === "AnumaJinaMCP-read_url")).toHaveLength(1);
    expect(merged[0].type).toBe("tool_search_tool_regex_20251119");
  });
});

describe("server-tools cache — pluggable backend (checksum + clear)", () => {
  const payload = (checksum?: string): CachedServerTools => ({
    tools: [],
    timestamp: 0,
    version: "test",
    ...(checksum ? { checksum } : {}),
  });
  const backendWith = (
    get: ToolsCacheBackend["get"],
    clear?: ToolsCacheBackend["clear"]
  ): ToolsCacheBackend => ({ get, set: () => {}, ...(clear ? { clear } : {}) });

  it("getToolsChecksum reads the checksum from the given (sync) backend, not only localStorage", () => {
    expect(getToolsChecksum(backendWith(() => payload("abc")))).toBe("abc");
  });

  it("getToolsChecksum is undefined when the backend has no entry / no checksum", () => {
    expect(getToolsChecksum(backendWith(() => null))).toBeUndefined();
    expect(getToolsChecksum(backendWith(() => payload()))).toBeUndefined();
  });

  it("getToolsChecksum awaits an async backend", async () => {
    const result = getToolsChecksum(backendWith(async () => payload("async-sum")));
    expect(result).toBeInstanceOf(Promise);
    await expect(result).resolves.toBe("async-sum");
  });

  it("shouldRefreshTools compares against the custom backend's cached checksum (sync)", () => {
    expect(
      shouldRefreshTools(
        "new",
        backendWith(() => payload("old"))
      )
    ).toBe(true);
    expect(
      shouldRefreshTools(
        "same",
        backendWith(() => payload("same"))
      )
    ).toBe(false);
    expect(
      shouldRefreshTools(
        "any",
        backendWith(() => payload())
      )
    ).toBe(true);
    expect(
      shouldRefreshTools(
        undefined,
        backendWith(() => payload("old"))
      )
    ).toBe(false);
  });

  it("shouldRefreshTools resolves against an async backend", async () => {
    const backend = backendWith(async () => payload("cached"));
    const differs = shouldRefreshTools("fresh", backend);
    expect(differs).toBeInstanceOf(Promise);
    await expect(differs).resolves.toBe(true);
    await expect(shouldRefreshTools("cached", backend)).resolves.toBe(false);
  });

  it("clearServerToolsCache invalidates the backend it is handed", () => {
    let cleared = false;
    clearServerToolsCache(
      backendWith(
        () => null,
        () => {
          cleared = true;
        }
      )
    );
    expect(cleared).toBe(true);
  });

  it("clearServerToolsCache is a silent no-op for a backend without clear", () => {
    expect(() => clearServerToolsCache(backendWith(() => null))).not.toThrow();
  });
});

describe("resolveDeferredServerTools — defer keeps the caller's unconditional constraints", () => {
  const st = (name: string): ServerTool => ({
    type: "function",
    name,
    description: `desc ${name}`,
    parameters: { type: "object", properties: {}, required: [] },
  });
  const catalog = [
    st("AnumaJinaMCP-search_web"),
    st("AnumaMediaMCP-anuma_create_image"),
    st("OpenMeteoMCP-weather_forecast"),
    st("AnumaVisionMCP-anuma_analyze_image"),
  ];
  const names = (tools: ServerTool[]) => tools.map((t) => t.name);
  const on = { enabled: true, hotToolNames: [] as string[] };
  const semanticFilter = () => ["AnumaJinaMCP-search_web"];

  it("filter function + no exclusions → the whole catalog (defer's core behavior, unchanged)", () => {
    expect(names(resolveDeferredServerTools(catalog, semanticFilter, on))).toEqual(names(catalog));
  });

  it("filter function + excludeTools → catalog MINUS the exclusions", () => {
    const result = resolveDeferredServerTools(catalog, semanticFilter, {
      ...on,
      excludeTools: ["OpenMeteoMCP-weather_forecast", "AnumaVisionMCP-anuma_analyze_image"],
    });
    expect(names(result)).toEqual(["AnumaJinaMCP-search_web", "AnumaMediaMCP-anuma_create_image"]);
  });

  it("explicit static array → defer stays INSIDE it, never widens to the catalog", () => {
    const result = resolveDeferredServerTools(catalog, ["AnumaMediaMCP-anuma_create_image"], on);
    expect(names(result)).toEqual(["AnumaMediaMCP-anuma_create_image"]);
  });

  it("static array + excludeTools → both constraints apply", () => {
    const result = resolveDeferredServerTools(
      catalog,
      ["AnumaMediaMCP-anuma_create_image", "OpenMeteoMCP-weather_forecast"],
      { ...on, excludeTools: ["OpenMeteoMCP-weather_forecast"] }
    );
    expect(names(result)).toEqual(["AnumaMediaMCP-anuma_create_image"]);
  });

  it("undefined filter → the whole catalog (no constraint to honor)", () => {
    expect(names(resolveDeferredServerTools(catalog, undefined, on))).toEqual(names(catalog));
  });

  it("empty static array → empty, not the catalog", () => {
    expect(resolveDeferredServerTools(catalog, [], on)).toEqual([]);
  });

  it("excludeTools naming a tool that isn't in the catalog is a no-op", () => {
    const result = resolveDeferredServerTools(catalog, semanticFilter, {
      ...on,
      excludeTools: ["NotInCatalog-nope"],
    });
    expect(names(result)).toEqual(names(catalog));
  });

  it("picks up exclusions from a createServerToolsFilter filter without repeating the list", () => {
    const tagged = createServerToolsFilter({ excludeTools: ["OpenMeteoMCP-weather_forecast"] });
    expect(names(resolveDeferredServerTools(catalog, tagged, on))).toEqual([
      "AnumaJinaMCP-search_web",
      "AnumaMediaMCP-anuma_create_image",
      "AnumaVisionMCP-anuma_analyze_image",
    ]);
  });

  it("config excludeTools UNIONS with the filter's tag — it never overrides it", () => {
    const tagged = createServerToolsFilter({ excludeTools: ["OpenMeteoMCP-weather_forecast"] });
    const result = resolveDeferredServerTools(catalog, tagged, {
      ...on,
      excludeTools: ["AnumaJinaMCP-search_web"],
    });
    expect(names(result)).toEqual([
      "AnumaMediaMCP-anuma_create_image",
      "AnumaVisionMCP-anuma_analyze_image",
    ]);
  });

  it("an empty config excludeTools does not disarm the filter's tag", () => {
    const tagged = createServerToolsFilter({ excludeTools: ["OpenMeteoMCP-weather_forecast"] });
    const result = resolveDeferredServerTools(catalog, tagged, { ...on, excludeTools: [] });
    expect(names(result)).not.toContain("OpenMeteoMCP-weather_forecast");
  });

  it("the exclusions tag is non-enumerable so it can't leak into spreads", () => {
    const tagged = createServerToolsFilter({ excludeTools: ["x"] });
    expect(Object.keys(tagged)).not.toContain("excludeTools");
    expect(tagged.excludeTools).toEqual(["x"]);
  });

  it("does not mutate the input catalog", () => {
    const before = names(catalog);
    resolveDeferredServerTools(catalog, ["AnumaJinaMCP-search_web"], {
      ...on,
      excludeTools: ["OpenMeteoMCP-weather_forecast"],
    });
    expect(names(catalog)).toEqual(before);
  });
});

describe("deferFormattingConfig — an explicit static array skips defer formatting (I-3)", () => {
  const st = (name: string): ServerTool => ({
    type: "function",
    name,
    description: `desc ${name}`,
    parameters: { type: "object", properties: {}, required: [] },
  });
  const VIDEO = [st("AnumaMediaMCP-anuma_create_video")];
  const hot = ["AnumaJinaMCP-search_web", "AnumaSearchMCP-anuma_text_search"];
  const on = { enabled: true, hotToolNames: hot };
  const catalog = [
    st("AnumaJinaMCP-search_web"),
    st("AnumaSearchMCP-anuma_text_search"),
    st("AnumaMediaMCP-anuma_create_video"),
    st("ZetaMCP-z_tool"),
  ];

  it("a required-tool creation turn can actually call its generator, not just tool-search", () => {
    const cfg = deferFormattingConfig(["AnumaMediaMCP-anuma_create_video"], on);
    expect(cfg).toBeUndefined();

    const merged = mergeTools(VIDEO, undefined, "responses", cfg) as Array<Record<string, unknown>>;
    expect(merged).toHaveLength(1);
    expect(merged[0].name).toBe("AnumaMediaMCP-anuma_create_video");
    expect(merged[0].defer_loading).toBeUndefined();
    expect(merged.some((t) => String(t.type ?? "").startsWith("tool_search_tool_"))).toBe(false);
  });

  it("is byte-identical to defer-off for that request", () => {
    const off = JSON.stringify(mergeTools(VIDEO, undefined, "responses"));
    const viaHelper = JSON.stringify(
      mergeTools(VIDEO, undefined, "responses", deferFormattingConfig(["x"], on))
    );
    expect(viaHelper).toBe(off);
  });

  it("REGRESSION: a filter function still gets the full defer treatment", () => {
    const cfg = deferFormattingConfig(() => [], on);
    expect(cfg).toBe(on);

    const merged = mergeTools(catalog, undefined, "responses", cfg) as Array<
      Record<string, unknown>
    >;
    expect(merged[0].type).toBe("tool_search_tool_regex_20251119");
    expect(merged.slice(1, 3).map((t) => t.name)).toEqual(hot);
    expect(merged.slice(1, 3).every((t) => t.defer_loading === undefined)).toBe(true);
    expect(merged.slice(3).every((t) => t.defer_loading === true)).toBe(true);
  });

  it("REGRESSION: no filter at all still gets the full defer treatment", () => {
    expect(deferFormattingConfig(undefined, on)).toBe(on);
  });

  it("defer disabled stays disabled regardless of the filter shape", () => {
    const off = { enabled: false, hotToolNames: hot };
    expect(deferFormattingConfig(["x"], off)).toBe(off);
    expect(deferFormattingConfig(undefined, off)).toBe(off);
    expect(deferFormattingConfig(["x"], undefined)).toBeUndefined();
  });

  it("membership scoping and the I-2 exclusion union are untouched", () => {
    const tagged = createServerToolsFilter({ excludeTools: ["ZetaMCP-z_tool"] });
    expect(
      resolveDeferredServerTools(catalog, ["AnumaMediaMCP-anuma_create_video"], on).map(
        (t) => t.name
      )
    ).toEqual(["AnumaMediaMCP-anuma_create_video"]);
    expect(resolveDeferredServerTools(catalog, tagged, on).map((t) => t.name)).not.toContain(
      "ZetaMCP-z_tool"
    );
  });
});

describe("withActiveToolSetServerTools — sticky sets keep their server tools", () => {
  const st = (name: string): ServerTool => ({
    type: "function",
    name,
    description: `desc ${name}`,
    parameters: { type: "object", properties: {}, required: [] },
  });
  const RESTAURANT_TOOLS = [
    "AnumaPaymentsMCP-anuma_find_restaurant",
    "AnumaPaymentsMCP-anuma_check_restaurant_availability",
    "AnumaPaymentsMCP-anuma_book_restaurant",
    "AnumaPaymentsMCP-anuma_list_reservations",
    "AnumaPaymentsMCP-anuma_cancel_reservation",
    "AnumaPaymentsMCP-anuma_discover_restaurants",
  ];
  const catalog = [st("AnumaJinaMCP-search_web"), ...RESTAURANT_TOOLS.map(st)];
  const names = (tools: ServerTool[]) => tools.map((t) => t.name);
  const noMatch = () => [];

  it("defines restaurant-booking with every restaurant server tool, no anchors and no confirm member", () => {
    const set = BUILT_IN_TOOL_SETS.find((s) => s.name === "restaurant-booking");
    expect(set?.members).toEqual(RESTAURANT_TOOLS);
    expect(set?.anchors).toEqual([]);
    expect(set?.members).not.toContain(CONFIRM_TOOL_NAME);
    expect(set?.systemPrompt).toBeUndefined();
  });

  it("adds an active set's catalog members that the semantic filter missed", () => {
    const selected = withActiveToolSetServerTools([], catalog, noMatch, ["restaurant-booking"]);
    expect(names(selected)).toEqual(RESTAURANT_TOOLS);
  });

  it("adds nothing more when restaurant-book is active alongside restaurant-booking", () => {
    const selected = withActiveToolSetServerTools([], catalog, noMatch, [
      "restaurant-booking",
      "restaurant-book",
    ]);
    expect(names(selected)).toEqual(RESTAURANT_TOOLS);
  });

  it("returns the selection unchanged when no set is active", () => {
    const selected = [st("AnumaJinaMCP-search_web")];
    expect(withActiveToolSetServerTools(selected, catalog, noMatch)).toBe(selected);
    expect(withActiveToolSetServerTools(selected, catalog, noMatch, [])).toBe(selected);
    expect(withActiveToolSetServerTools(selected, catalog, noMatch, ["slides"])).toBe(selected);
  });

  it("keeps the semantic picks first and does not duplicate a member already picked", () => {
    const selected = [st("AnumaJinaMCP-search_web"), st("AnumaPaymentsMCP-anuma_book_restaurant")];
    expect(
      names(withActiveToolSetServerTools(selected, catalog, noMatch, ["restaurant-booking"]))
    ).toEqual([
      "AnumaJinaMCP-search_web",
      "AnumaPaymentsMCP-anuma_book_restaurant",
      "AnumaPaymentsMCP-anuma_find_restaurant",
      "AnumaPaymentsMCP-anuma_check_restaurant_availability",
      "AnumaPaymentsMCP-anuma_list_reservations",
      "AnumaPaymentsMCP-anuma_cancel_reservation",
      "AnumaPaymentsMCP-anuma_discover_restaurants",
    ]);
  });

  it("adds only members that are in the catalog", () => {
    const partial = [st("AnumaPaymentsMCP-anuma_find_restaurant")];
    expect(
      names(withActiveToolSetServerTools([], partial, noMatch, ["restaurant-booking"]))
    ).toEqual(["AnumaPaymentsMCP-anuma_find_restaurant"]);
  });

  it("honours the filter's excludeTools tag", () => {
    const filter = createServerToolsFilter({
      excludeTools: ["AnumaPaymentsMCP-anuma_book_restaurant"],
    });
    expect(
      names(withActiveToolSetServerTools([], catalog, filter, ["restaurant-booking"]))
    ).toEqual(RESTAURANT_TOOLS.filter((n) => n !== "AnumaPaymentsMCP-anuma_book_restaurant"));
  });

  it("resolves a set named only in extraToolSets", () => {
    const extra: ToolSet = { name: "research", members: ["AnumaJinaMCP-search_web"], anchors: [] };
    expect(
      names(withActiveToolSetServerTools([], catalog, noMatch, ["research"], [extra]))
    ).toEqual(["AnumaJinaMCP-search_web"]);
  });
});

describe("restaurant cancel — the cancel tool always brings the list tool", () => {
  const LIST = "AnumaPaymentsMCP-anuma_list_reservations";
  const CANCEL = "AnumaPaymentsMCP-anuma_cancel_reservation";
  const st = (name: string, embedding: number[]): ServerTool => ({
    type: "function",
    name,
    description: `desc ${name}`,
    parameters: { type: "object", properties: {}, required: [] },
    embedding,
  });
  const catalog = [st(CANCEL, [1, 0]), st(LIST, [0, 1])];

  it("defines restaurant-cancel as list + cancel, with no anchors", () => {
    const set = BUILT_IN_TOOL_SETS.find((s) => s.name === "restaurant-cancel");
    expect(set?.members).toEqual([LIST, CANCEL]);
    expect(set?.anchors).toEqual([]);
  });

  it("adds the list tool when the default filter selects the cancel tool", () => {
    expect(defaultServerToolsFilter([1, 0], catalog)).toEqual([CANCEL, LIST]);
  });

  it("does not add the cancel tool when only the list tool is selected", () => {
    expect(defaultServerToolsFilter([0, 1], catalog)).toEqual([LIST]);
  });
});

describe("flight booking — searching flights brings the booking tools", () => {
  const [SEARCH, DETAILS, INTENT, BOOKING] = FLIGHT_SERVER_TOOL_NAMES;
  const st = (name: string, embedding: number[]): ServerTool => ({
    type: "function",
    name,
    description: `desc ${name}`,
    parameters: { type: "object", properties: {}, required: [] },
    embedding,
  });
  const catalogWithSearchScore = (score: number) => [
    st(SEARCH, [score, Math.sqrt(1 - score * score)]),
    st(DETAILS, [0, 1]),
    st(INTENT, [0, 1]),
    st(BOOKING, [0, 1]),
  ];

  it("defines flight-book as exactly the four flight server tools, with no anchors", () => {
    const set = BUILT_IN_TOOL_SETS.find((s) => s.name === FLIGHT_BOOK_TOOL_SET);
    expect(set?.members).toEqual([...FLIGHT_SERVER_TOOL_NAMES]);
    expect(set?.anchors).toEqual([]);
  });

  it("adds the booking tools when the search tool scores at least 0.5", () => {
    expect(defaultServerToolsFilter([1, 0], catalogWithSearchScore(0.5))).toEqual([
      SEARCH,
      DETAILS,
      INTENT,
      BOOKING,
    ]);
  });

  it("does not add the booking tools when the search tool scores 0.4", () => {
    const looseFilter = createServerToolsFilter({
      matchOptions: { limit: 5, minSimilarity: 0.3 },
      toolSets: SERVER_TOOL_DEPENDENCY_SETS,
    });
    expect(looseFilter([1, 0], catalogWithSearchScore(0.4))).toEqual([SEARCH]);
  });
});

describe("birdeye — searching Solana tokens brings the mint tools", () => {
  const SEARCH = "AnumaBirdeyeMCP-search_solana_tokens";
  const TRENDING = "AnumaBirdeyeMCP-get_solana_trending_tokens";
  const NEW_LISTINGS = "AnumaBirdeyeMCP-get_solana_new_listings";
  const MINT_TOOLS = [
    "AnumaBirdeyeMCP-get_solana_token_overview",
    "AnumaBirdeyeMCP-get_solana_token_security",
    "AnumaBirdeyeMCP-get_solana_holder_distribution",
    "AnumaBirdeyeMCP-get_solana_exit_liquidity",
    "AnumaBirdeyeMCP-get_solana_token_prices",
    "AnumaBirdeyeMCP-get_solana_price_history",
  ];
  const ANCHORS = [SEARCH, TRENDING, NEW_LISTINGS];
  const st = (name: string, embedding: number[]): ServerTool => ({
    type: "function",
    name,
    description: `desc ${name}`,
    parameters: { type: "object", properties: {}, required: [] },
    embedding,
  });
  const catalogWithAnchorScore = (anchor: string, score: number) => [
    ...ANCHORS.map((name) =>
      st(name, name === anchor ? [score, Math.sqrt(1 - score * score)] : [0, 1])
    ),
    ...MINT_TOOLS.map((name) => st(name, [0, 1])),
  ];

  it("defines birdeye-token-lookup with the mint-returning tools as anchors and the mint tools as members", () => {
    const set = SERVER_TOOL_DEPENDENCY_SETS.find((s) => s.name === "birdeye-token-lookup");
    expect(set?.members).toEqual(MINT_TOOLS);
    expect(set?.anchors).toEqual(ANCHORS);
  });

  it.each(ANCHORS)("adds the mint tools when %s scores at least 0.5", (anchor) => {
    expect(defaultServerToolsFilter([1, 0], catalogWithAnchorScore(anchor, 0.5))).toEqual([
      anchor,
      ...MINT_TOOLS,
    ]);
  });

  it.each(ANCHORS)("does not add the mint tools when %s scores 0.4", (anchor) => {
    const looseFilter = createServerToolsFilter({
      matchOptions: { limit: 5, minSimilarity: 0.3 },
      toolSets: SERVER_TOOL_DEPENDENCY_SETS,
    });
    expect(looseFilter([1, 0], catalogWithAnchorScore(anchor, 0.4))).toEqual([anchor]);
  });
});

describe("withIncludedServerTools — per-send opt-in past the caller's exclusions", () => {
  const st = (name: string): ServerTool => ({
    type: "function",
    name,
    description: `desc ${name}`,
    parameters: { type: "object", properties: {}, required: [] },
  });
  const SCRAPE = "AnumaSearchMCP-anuma_scrape_url";
  const PDF = "AnumaJinaMCP-extract_pdf";
  const catalog = [st("AnumaJinaMCP-search_web"), st(SCRAPE), st(PDF)];
  const names = (tools: ServerTool[]) => tools.map((t) => t.name);

  it("returns the selection unchanged when nothing is included", () => {
    const selected = [catalog[0]];
    expect(withIncludedServerTools(selected, catalog, undefined)).toBe(selected);
    expect(withIncludedServerTools(selected, catalog, [])).toBe(selected);
  });

  it("re-admits a tool that deferLoading.excludeTools dropped", () => {
    const deferred = resolveDeferredServerTools(catalog, undefined, {
      enabled: true,
      hotToolNames: [],
      excludeTools: [SCRAPE, PDF],
    });
    expect(names(withIncludedServerTools(deferred, catalog, [SCRAPE]))).toEqual([
      "AnumaJinaMCP-search_web",
      SCRAPE,
    ]);
  });

  it("adds only catalog tools, once", () => {
    const selected = [catalog[0], catalog[1]];
    expect(names(withIncludedServerTools(selected, catalog, [SCRAPE, "Unknown-tool"]))).toEqual([
      "AnumaJinaMCP-search_web",
      SCRAPE,
    ]);
  });
});

describe("deferFormattingConfig — included tools are sent non-deferred", () => {
  const on = { enabled: true, hotToolNames: ["AnumaJinaMCP-search_web"] };

  it("appends included names to the hot list", () => {
    expect(
      deferFormattingConfig(() => [], on, ["AnumaSearchMCP-anuma_scrape_url"])?.hotToolNames
    ).toEqual(["AnumaJinaMCP-search_web", "AnumaSearchMCP-anuma_scrape_url"]);
  });

  it("returns the same config when every included name is already hot", () => {
    expect(deferFormattingConfig(() => [], on, ["AnumaJinaMCP-search_web"])).toBe(on);
  });

  it("still skips defer formatting for an explicit static array", () => {
    expect(deferFormattingConfig(["x"], on, ["AnumaSearchMCP-anuma_scrape_url"])).toBeUndefined();
  });
});
