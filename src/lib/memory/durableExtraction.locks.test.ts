import { Database } from "@nozbe/watermelondb";
import LokiJSAdapter from "@nozbe/watermelondb/adapters/lokijs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Conversation, Message } from "../db/chat/models";
import { ExtractionJob } from "../db/extractionJobs/models";
import { sdkModelClasses, sdkSchema } from "../db/schema";
import { extractAndRetain } from "./autoExtract";
import type { AutoExtractor } from "./autoExtractWorker";
import { createDurableAutoExtractor } from "./durableExtraction";

vi.mock("./autoExtract", () => ({ extractAndRetain: vi.fn() }));

const empty = {
  candidates: [],
  results: [],
  failedCount: 0,
  outcome: "no-facts" as const,
  quarantined: [],
  funnel: {
    rawCandidateCount: 0,
    validCandidateCount: 0,
    afterRedactionCount: 0,
    aboveConfidenceCount: 0,
    quarantinedCount: 0,
    retainedCount: 0,
    failedCount: 0,
  },
  timings: { extractMs: 0, retainMs: 0 },
  model: "test",
  transcriptChars: 0,
};

type LockRequest = (
  name: string,
  options: { signal?: AbortSignal },
  callback: () => Promise<unknown>
) => Promise<unknown>;

function fakeLocks() {
  const held = new Set<string>();
  const queues = new Map<string, (() => void)[]>();
  const request: LockRequest = (name, options, callback) =>
    new Promise((resolve, reject) => {
      const queue = queues.get(name) ?? [];
      queues.set(name, queue);
      const grant = () => {
        held.add(name);
        void Promise.resolve()
          .then(callback)
          .then(resolve, reject)
          .finally(() => {
            held.delete(name);
            queue.shift()?.();
          });
      };
      if (!held.has(name)) return grant();
      queue.push(grant);
      options.signal?.addEventListener("abort", () => {
        const index = queue.indexOf(grant);
        if (index < 0) return;
        queue.splice(index, 1);
        reject(new DOMException("The request was aborted", "AbortError"));
      });
    });
  return {
    request,
    held: () => [...held],
    waiting: () => [...queues.values()].reduce((count, queue) => count + queue.length, 0),
  };
}

const messages = Array.from({ length: 25 }, (_, i) => ({
  id: `m${i}`,
  role: "user" as const,
  content: `content-${i}`,
}));
const idsUpTo = (count: number) => messages.slice(0, count).map((m) => m.id);
const settle = () => new Promise((resolve) => setTimeout(resolve, 40));
const extractedIds = () =>
  vi.mocked(extractAndRetain).mock.calls.map(([batch]) => batch.map((m) => m.id));

describe("durable extraction across tabs", () => {
  let store: LokiJSAdapter;
  let seed: Database;
  let locks: ReturnType<typeof fakeLocks>;
  let extractors: AutoExtractor[];
  let release: () => void;

  function tab(): Database {
    const adapter = new Proxy(store, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (key === "query" || key === "find") target._clearCachedRecords();
          return (value as (...args: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    return new Database({ adapter, modelClasses: sdkModelClasses });
  }

  function extractor(database: Database, owner = "owner"): AutoExtractor {
    const created = createDurableAutoExtractor({
      retainCtx: {
        vaultCtx: {
          database,
          vaultMemoryCollection: database.get("memory_vault"),
          userId: owner,
        },
        embeddingOptions: { apiKey: "k" },
        vaultCache: new Map<string, Float32Array>(),
      },
      extract: { apiKey: "k" },
      debounceMs: 0,
      retryDelayMs: 5,
      windowSize: 25,
    });
    extractors.push(created);
    return created;
  }

  async function queueJob(ids: string[], owner = "owner") {
    await seed.write(() =>
      seed.get<ExtractionJob>(ExtractionJob.table).create((row) => {
        row._setRaw("owner_key", owner);
        row._setRaw("conversation_id", "conversation");
        row._setRaw("scope", "private");
        row._setRaw("folder_id", null);
        row._setRaw("message_ids", JSON.stringify(ids));
      })
    );
  }

  const storedJobs = async () =>
    (await seed.get<ExtractionJob>(ExtractionJob.table).query().unsafeFetchRaw()) as {
      message_ids: string;
      watermark: string | null;
    }[];

  function holdFirstExtraction() {
    vi.mocked(extractAndRetain).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(empty);
        })
    );
  }

  beforeEach(async () => {
    store = new LokiJSAdapter({
      schema: sdkSchema,
      useWebWorker: false,
      useIncrementalIndexedDB: false,
      dbName: `tabs-${Math.random()}`,
    });
    seed = tab();
    locks = fakeLocks();
    extractors = [];
    release = () => undefined;
    vi.stubGlobal("navigator", { locks });
    vi.mocked(extractAndRetain).mockReset().mockResolvedValue(empty);
    await seed.write(async () => {
      await seed.get<Conversation>("conversations").create((row) => {
        row._setRaw("conversation_id", "conversation");
        row._setRaw("is_deleted", false);
      });
      for (const [index, message] of messages.entries())
        await seed.get<Message>("history").create((row) => {
          row._raw.id = message.id;
          row._setRaw("conversation_id", "conversation");
          row._setRaw("message_id", index + 1);
          row._setRaw("role", message.role);
          row._setRaw("content", message.content);
        });
    });
  });

  afterEach(() => {
    for (const created of extractors) created.dispose();
    release();
    vi.unstubAllGlobals();
  });

  it("extracts a queued batch once when two tabs drain it", async () => {
    await queueJob(idsUpTo(3));
    holdFirstExtraction();
    extractor(tab());
    extractor(tab());
    await vi.waitFor(() => expect(extractAndRetain).toHaveBeenCalledTimes(1));
    await settle();
    expect(extractAndRetain).toHaveBeenCalledTimes(1);
    release();
    await vi.waitFor(async () => expect((await storedJobs())[0].message_ids).toBe("[]"));
    await settle();
    expect(extractedIds()).toEqual([idsUpTo(3)]);
  });

  it("drains the stored job rather than a row cached before another tab acknowledged it", async () => {
    await queueJob(idsUpTo(25));
    const second = tab();
    await second.get<ExtractionJob>(ExtractionJob.table).query().fetch();
    holdFirstExtraction();
    extractor(tab());
    await vi.waitFor(() => expect(extractAndRetain).toHaveBeenCalledTimes(1));
    extractor(second);
    await vi.waitFor(() => expect(locks.waiting()).toBe(1));
    release();
    await vi.waitFor(async () => expect((await storedJobs())[0].message_ids).toBe("[]"));
    await settle();
    expect(extractedIds()).toEqual([idsUpTo(20), idsUpTo(25).slice(18)]);
  });

  it("extracts a turn another tab queued while this tab held the drain", async () => {
    holdFirstExtraction();
    const first = extractor(tab());
    first.processTurn(messages.slice(0, 4), "conversation");
    await vi.waitFor(() => expect(extractAndRetain).toHaveBeenCalledTimes(1));
    const second = extractor(tab());
    second.processTurn(messages.slice(0, 6), "conversation");
    await vi.waitFor(async () =>
      expect((await storedJobs())[0].message_ids).toBe(JSON.stringify(idsUpTo(6)))
    );
    await vi.waitFor(() => expect(locks.waiting()).toBe(1));
    release();
    await vi.waitFor(async () =>
      expect(await storedJobs()).toMatchObject([{ message_ids: "[]", watermark: "m5" }])
    );
    await settle();
    expect(extractedIds()).toEqual([idsUpTo(4), idsUpTo(6).slice(2)]);
  });

  it("queues a turn against the stored job rather than a row cached before another tab acknowledged it", async () => {
    await queueJob(idsUpTo(4));
    const second = tab();
    await second.get<ExtractionJob>(ExtractionJob.table).query().fetch();
    extractor(tab());
    await vi.waitFor(async () =>
      expect(await storedJobs()).toMatchObject([{ message_ids: "[]", watermark: "m3" }])
    );
    extractor(second).processTurn(messages.slice(0, 6), "conversation");
    await vi.waitFor(async () =>
      expect(await storedJobs()).toMatchObject([{ message_ids: "[]", watermark: "m5" }])
    );
    expect(extractedIds()).toEqual([idsUpTo(4), idsUpTo(6).slice(2)]);
  });

  it("writes the queue under a lock the owner's tabs share", async () => {
    let free!: () => void;
    void locks.request(
      `anuma-extraction:${store.dbName}:owner:write`,
      {},
      () =>
        new Promise<void>((resolve) => {
          free = resolve;
        })
    );
    extractor(tab()).processTurn(messages.slice(0, 4), "conversation");
    await settle();
    expect(await storedJobs()).toEqual([]);
    free();
    await vi.waitFor(async () =>
      expect(await storedJobs()).toMatchObject([{ message_ids: "[]", watermark: "m3" }])
    );
  });

  it("does not make one owner wait for another owner's drain", async () => {
    await queueJob(idsUpTo(3));
    await queueJob(idsUpTo(3), "other");
    holdFirstExtraction();
    extractor(tab());
    await vi.waitFor(() => expect(extractAndRetain).toHaveBeenCalledTimes(1));
    extractor(tab(), "other");
    await vi.waitFor(() => expect(extractAndRetain).toHaveBeenCalledTimes(2));
  });

  it("stops waiting for the drain when disposed", async () => {
    await queueJob(idsUpTo(3));
    holdFirstExtraction();
    extractor(tab());
    await vi.waitFor(() => expect(extractAndRetain).toHaveBeenCalledTimes(1));
    const waiter = extractor(tab());
    await vi.waitFor(() => expect(locks.waiting()).toBe(1));
    waiter.dispose();
    expect(locks.waiting()).toBe(0);
    release();
    await vi.waitFor(async () => expect((await storedJobs())[0].message_ids).toBe("[]"));
    await settle();
    expect(extractAndRetain).toHaveBeenCalledTimes(1);
    expect(locks.held()).toEqual([]);
  });

  it("keeps the drain until a disposed holder's batch settles, then hands it over", async () => {
    await queueJob(idsUpTo(3));
    holdFirstExtraction();
    const holder = extractor(tab());
    await vi.waitFor(() => expect(extractAndRetain).toHaveBeenCalledTimes(1));
    extractor(tab());
    await vi.waitFor(() => expect(locks.waiting()).toBe(1));
    holder.dispose();
    await settle();
    expect(extractAndRetain).toHaveBeenCalledTimes(1);
    release();
    await vi.waitFor(async () => expect((await storedJobs())[0].message_ids).toBe("[]"));
    expect(extractedIds()).toEqual([idsUpTo(3), idsUpTo(3)]);
  });

  it("drains unlocked where Web Locks do not exist", async () => {
    vi.stubGlobal("navigator", {});
    await queueJob(idsUpTo(3));
    extractor(tab());
    await vi.waitFor(async () => expect((await storedJobs())[0].message_ids).toBe("[]"));
    expect(extractedIds()).toEqual([idsUpTo(3)]);
  });

  it("drains unlocked when the lock request is refused", async () => {
    vi.stubGlobal("navigator", {
      locks: { request: () => Promise.reject(new DOMException("Refused", "SecurityError")) },
    });
    await queueJob(idsUpTo(3));
    extractor(tab());
    await vi.waitFor(async () => expect((await storedJobs())[0].message_ids).toBe("[]"));
    expect(extractedIds()).toEqual([idsUpTo(3)]);
  });
});
