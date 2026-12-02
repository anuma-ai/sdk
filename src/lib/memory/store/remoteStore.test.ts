import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { describe, expect, it, vi } from "vitest";

vi.mock("../../memoryEngine/embeddings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../memoryEngine/embeddings")>();
  const DIM = 1536;
  const embed = (text: string): number[] => {
    const v: number[] = new Array<number>(DIM).fill(0);
    for (const token of text.toLowerCase().match(/[a-z0-9']+/g) ?? []) {
      let hash = 0;
      for (let i = 0; i < token.length; i++) hash = (hash * 31 + token.charCodeAt(i)) >>> 0;
      v[hash % DIM] += 1;
    }
    const norm = Math.sqrt(v.reduce((sum, x) => sum + x * x, 0)) || 1;
    return v.map((x) => x / norm);
  };
  return {
    generateEmbedding: vi.fn((text: string) => Promise.resolve(embed(text))),
    generateEmbeddings: vi.fn((texts: string[]) => Promise.resolve(texts.map(embed))),
    EmbeddingHttpError: actual.EmbeddingHttpError,
    isFatalEmbeddingError: actual.isFatalEmbeddingError,
  };
});

import { parseTopics } from "../../db/entities/types";
import { TOPICS_EXTRACTION_VERSION } from "../../db/memoryVault/operations";
import { getLogger } from "../../logger";
import { DEFAULT_API_EMBEDDING_MODEL } from "../../memoryEngine/constants";
import {
  EmbeddingHttpError,
  generateEmbedding,
  generateEmbeddings,
} from "../../memoryEngine/embeddings";
import type { EmbeddingOptions } from "../../memoryEngine/types";
import { parseQueryTimeWindow, scoreEventTimeOverlap } from "../queryTemporal";
import { type ProfileDoc, type ProfileFacet, synthesizeProfile } from "../synthesizeProfile";
import type { RecallDiagnostics } from "../types";
import { fakeTopicLlm, runMemoryStoreContract, supersedeOptions } from "./contract";
import { deriveMemoryKeyRing, memoryCipher, type MemoryKeyRing } from "./memoryKeys";
import { createRemoteMemoryPersistence, type RemoteMemoryRecord } from "./remotePersistence";
import {
  createRemoteMemoryStore,
  RemoteMemoryPartialCreateError,
  type RemoteMemoryStoreOptions,
} from "./remoteStore";
import { createTopicCodec } from "./topicCodec";
import type { MemoryRecallOptions } from "./types";

type Row = Record<string, unknown> & { memory_id: string; content: string };
interface Stored {
  memory: Row;
  version: number;
  server_updated_at: string;
  seq?: number;
  enabled?: boolean;
  recall_count?: number;
}

function requestUrl(input: RequestInfo | URL): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

function parseBody<T = Record<string, unknown>>(body: RequestInit["body"]): T {
  if (typeof body !== "string") throw new TypeError("The request body must be a string.");
  return JSON.parse(body) as T;
}

const topicCodec = (keys: MemoryKeyRing) => createTopicCodec(memoryCipher(keys));

async function catalogEntry(
  keys: MemoryKeyRing,
  name: string,
  fields: { version: number; is_deleted: boolean; server_updated_at: string }
) {
  return { ...fields, ...(await topicCodec(keys).encodeCatalog({ name }))! };
}

const orderColumns = { created: "created_at", updated: "updated_at", archived: "archived_at" };

function topicEntries(memory: Row): { name?: unknown; name_hash?: unknown }[] {
  try {
    const parsed: unknown = JSON.parse(String(memory.topics));
    return Array.isArray(parsed) ? (parsed as { name?: unknown; name_hash?: unknown }[]) : [];
  } catch {
    return [];
  }
}

function assertSealed(topics: { name?: unknown; name_hash?: unknown }[]): void {
  for (const topic of topics)
    if (
      typeof topic?.name_hash !== "string" ||
      !/^[0-9a-f]{64}$/.test(topic.name_hash) ||
      !/^enc:v3:[0-9a-f]+$/.test(String(topic.name))
    )
      throw new Error("A request carried a plaintext topic name");
}

function topicHashes(memory: Row): string[] {
  return topicEntries(memory).flatMap((t) =>
    typeof t?.name_hash === "string" ? [t.name_hash] : []
  );
}

const DIM = 1536;
const axis = (i: number) =>
  JSON.stringify(Array.from({ length: DIM }, (_, j) => (j === i ? 1 : 0)));

function normalized(vector: number[]): number[] {
  const out = vector.slice(0, DIM);
  const norm = Math.sqrt(out.reduce((sum, v) => sum + v * v, 0));
  return out.map((v) => v / norm);
}

const TOMBSTONE_FIELDS = [
  "memory_id",
  "scope",
  "created_at",
  "updated_at",
  "is_deleted",
  "embedding",
  "embedding_model",
  "topics_updated_at",
  "last_observed_at",
];

function fakeNearby(
  keyId: string,
  { scrubTombstones = false, candidateLanes = false, switchRoutes = true, memoryDecay = false } = {}
) {
  const rows = new Map<string, Stored>();
  const laneForces: string[][] = [];
  const catalog = new Map<
    string,
    {
      name: string;
      name_hash: string;
      kind?: string;
      version: number;
      is_deleted: boolean;
      server_updated_at: string;
    }
  >();
  let writes = 0;
  const leases = new Map<
    string,
    { kind: string; token: string; processor_version: string; expires_at: string }
  >();
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const problem = (status: number, code: string) => json(status, { code, detail: code });
  const shown = (row: Row, flags: Record<string, unknown>) =>
    (flags.include_deleted || !row.is_deleted) &&
    (flags.include_archived || row.archived_at === undefined) &&
    (flags.include_quarantined || row.trust_tier !== "quarantined") &&
    (flags.include_superseded || row.superseded_by === undefined);
  const out = (stored: Stored, withEmbedding = true): Stored => {
    const memory = structuredClone(stored.memory);
    if (!withEmbedding) delete memory.embedding;
    const { seq: _seq, ...wire } = stored;
    return { ...wire, memory };
  };
  const conflicting = (writes: { expected_version: number; memory: Row }[]) =>
    writes.some((w) => (rows.get(w.memory.memory_id)?.version ?? 0) !== w.expected_version);
  const apply = ({ memory }: { expected_version: number; memory: Row }): Stored => {
    assertSealed(topicEntries(memory));
    const current = rows.get(memory.memory_id);
    const next: Row = Object.fromEntries(
      Object.entries(memory).filter(([, v]) => v !== undefined && v !== null)
    ) as Row;
    if (Array.isArray(next.embedding)) {
      if ((next.embedding as number[]).length === 0) {
        delete next.embedding;
        delete next.embedding_model;
      } else next.embedding = normalized(next.embedding as number[]);
    } else if (
      current?.memory.embedding &&
      (current.memory.content === next.content || (scrubTombstones && next.is_deleted))
    ) {
      next.embedding = current.memory.embedding;
      next.embedding_model = current.memory.embedding_model;
    } else delete next.embedding_model;
    const saved = {
      memory:
        scrubTombstones && next.is_deleted
          ? ({
              ...Object.fromEntries(
                Object.entries(next).filter(([key]) => TOMBSTONE_FIELDS.includes(key))
              ),
              content: "",
            } as Row)
          : next,
      version: (current?.version ?? 0) + 1,
      server_updated_at: new Date().toISOString(),
      seq: ++writes,
      ...(switchRoutes && {
        enabled: current?.enabled ?? true,
        recall_count: current?.recall_count ?? 0,
      }),
    };
    rows.set(memory.memory_id, saved);
    return saved;
  };
  const carriesItemFields = (writes: { memory: Row }[]) =>
    writes.some((w) => "enabled" in w.memory || "recall_count" in w.memory);
  const cosine = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * b[i], 0);

  const read = async (path: string, payload: Record<string, unknown>) =>
    (await (
      await handle(`https://nearby.test/api/private-memories${path}`, {
        method: "POST",
        body: JSON.stringify(payload),
      })
    ).json()) as { items: (Stored & { memory_id: string })[] };
  const rankLanes = async (
    body: Record<string, unknown>,
    lanes: {
      topic?: { topic_hashes: string[]; rows: number; limit: number };
      event_time?: { start: number; end: number; limit: number };
    }
  ) => {
    const topic = lanes.topic
      ? (
          await read("/memories/query", {
            topic_hashes: lanes.topic.topic_hashes,
            limit: lanes.topic.rows,
            ...(body.scopes !== undefined && { scopes: body.scopes }),
            ...(body.fact_types !== undefined && { fact_types: body.fact_types }),
            ...(body.memory_ids !== undefined && { memory_ids: body.memory_ids }),
          })
        ).items
          .map(({ memory }) => ({
            id: memory.memory_id,
            matched: new Set(
              topicHashes(memory).filter((h) => lanes.topic!.topic_hashes.includes(h))
            ).size,
          }))
          .sort((a, b) => b.matched - a.matched)
          .slice(0, lanes.topic.limit)
          .map((row) => row.id)
      : [];
    const eventTime = lanes.event_time
      ? (await read("/temporal", lanes.event_time)).items.map((item) => item.memory_id)
      : [];
    const forced = new Set(body.force_ids as string[]);
    for (let i = 0; i < Math.max(topic.length, eventTime.length) && forced.size < 100; i++) {
      if (topic[i] !== undefined) forced.add(topic[i]);
      if (forced.size < 100 && eventTime[i] !== undefined) forced.add(eventTime[i]);
    }
    laneForces.push([...forced]);
    return { topic, event_time: eventTime, forced: [...forced] };
  };
  const handle = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(requestUrl(input));
    const path = url.pathname.replace(/^.*\/api\/private-memories/, "");
    const method = init.method ?? "GET";
    const body = init.body ? parseBody(init.body) : {};
    if (path === "/account")
      return json(200, {
        state: "active",
        key_id: keyId,
        realtime_changes: true,
        ...(candidateLanes && { candidate_lanes: true }),
        ...(memoryDecay && { memory_decay: true }),
      });
    if (path === "/work/claim") {
      const kind = String(body.kind);
      const current = leases.get(kind);
      if (body.token) {
        if (
          !current ||
          current.token !== body.token ||
          Date.parse(current.expires_at) <= Date.now()
        )
          return json(200, {});
        current.expires_at = new Date(Date.now() + 120_000).toISOString();
        return json(200, { lease: current });
      }
      if (current && Date.parse(current.expires_at) > Date.now()) return json(200, {});
      const lease = {
        kind,
        token: crypto.randomUUID(),
        processor_version: String(body.processor_version),
        expires_at: new Date(Date.now() + 120_000).toISOString(),
      };
      leases.set(kind, lease);
      return json(200, { lease });
    }
    if (path === "/work/release") {
      if (leases.get(String(body.kind))?.token === body.token) leases.delete(String(body.kind));
      return json(200, {});
    }

    if (path === "/topics") {
      if (method === "GET")
        return json(200, {
          items: [...catalog.values()].sort((a, b) => a.name_hash.localeCompare(b.name_hash)),
        });
      const value = body.topic as {
        name: string;
        name_hash: string;
        kind?: string;
        is_deleted: boolean;
      };
      assertSealed([value]);
      const current = catalog.get(value.name_hash);
      if ((current?.version ?? 0) !== body.expected_version)
        return problem(409, "version_conflict");
      const saved = {
        ...value,
        version: (current?.version ?? 0) + 1,
        server_updated_at: new Date().toISOString(),
      };
      catalog.set(value.name_hash, saved);
      return json(200, saved);
    }
    if (path === "/topics/import") {
      assertSealed(body.topics as { name: string; name_hash: string }[]);
      for (const value of body.topics as { name: string; name_hash: string; kind?: string }[])
        if (!catalog.has(value.name_hash))
          catalog.set(value.name_hash, {
            ...value,
            version: 1,
            is_deleted: false,
            server_updated_at: new Date().toISOString(),
          });
      return json(200, {});
    }

    if (path === "/counts") {
      const memories = [...rows.values()].map((r) => r.memory);
      return json(200, {
        live: memories.filter((m) => shown(m, {})).length,
        archived: memories.filter(
          (m) => shown(m, { include_archived: true }) && m.archived_at !== undefined
        ).length,
        quarantined: memories.filter(
          (m) => shown(m, { include_quarantined: true }) && m.trust_tier === "quarantined"
        ).length,
      });
    }
    if (path === "/temporal") {
      const window = { start: Number(body.start), end: Number(body.end), matchedPhrase: "" };
      return json(200, {
        items: [...rows.values()]
          .filter((r) => shown(r.memory, {}))
          .map(({ memory: m }) => ({
            memory_id: m.memory_id,
            score: scoreEventTimeOverlap(
              (m.event_time_start as number) ?? null,
              (m.event_time_end as number) ?? null,
              (m.event_time_kind as string) ?? null,
              window
            ),
          }))
          .filter((r) => r.score > 0)
          .sort((a, b) => b.score - a.score || a.memory_id.localeCompare(b.memory_id))
          .slice(0, Number(body.limit ?? 100)),
      });
    }
    if (path === "/memories" && method === "GET") {
      const flags = Object.fromEntries(
        [...url.searchParams].map(([k, v]) => [k, v === "true" ? true : v])
      );
      const limit = Number(url.searchParams.get("limit") ?? 50);
      const cursor = url.searchParams.get("cursor");
      const ordered = [...rows.values()]
        .filter((s) => shown(s.memory, flags))
        .sort((a, b) => a.memory.memory_id.localeCompare(b.memory.memory_id))
        .filter((s) => !cursor || s.memory.memory_id > cursor);
      const page = ordered.slice(0, limit);
      return json(200, {
        items: page.map((s) => out(s, !!flags.include_embeddings)),
        ...(ordered.length > limit && { next_cursor: page[page.length - 1].memory.memory_id }),
      });
    }
    if (path === "/memories/query") {
      const order = (body.order as keyof typeof orderColumns | "changed" | undefined) ?? "created";
      const limit = (body.limit as number | undefined) ?? 100;
      const list = (key: string) => body[key] as string[] | undefined;
      if ("topics" in body) throw new Error("A query carried plaintext topic names");
      const wantedTopics = list("topic_hashes");
      const archivedOnly = !!body.archived_only;
      const key = (s: Stored) =>
        order === "changed" ? (s.seq ?? 0) : Number(s.memory[orderColumns[order]]);
      const compare = (a: [number, string], b: [number, string]) =>
        a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
      const sign = order === "changed" ? 1 : -1;
      let after: [number, string] | undefined;
      if (typeof body.cursor === "string") {
        const cursor = JSON.parse(body.cursor) as { order: string; at: [number, string] };
        if (cursor.order !== order) return problem(400, "bad_cursor");
        after = cursor.at;
      }
      const ordered = [...rows.values()]
        .filter(
          ({ memory: m }) =>
            shown(m, { ...body, include_archived: body.include_archived || archivedOnly }) &&
            (!archivedOnly || m.archived_at !== undefined) &&
            (!list("scopes")?.length || list("scopes")!.includes(m.scope as string)) &&
            (!list("fact_types")?.length || list("fact_types")!.includes(m.fact_type as string)) &&
            (!list("visibility")?.length ||
              list("visibility")!.includes((m.visibility as string | undefined) ?? "private")) &&
            (!list("memory_ids") || list("memory_ids")!.includes(m.memory_id)) &&
            (!wantedTopics?.length || topicHashes(m).some((t) => wantedTopics.includes(t))) &&
            (body.topics_legacy !== true ||
              topicEntries(m).some(
                (t) => typeof t?.name === "string" && t.name_hash === undefined
              )) &&
            (body.updated_after === undefined ||
              (m.updated_at as number) > (body.updated_after as number)) &&
            (body.topics_due === undefined ||
              (m.topics_user_managed !== true &&
                (m.topics_extracted_at === undefined ||
                  m.topics_extracted_at === null ||
                  (m.updated_at as number) > (m.topics_extracted_at as number) ||
                  ((m.topics_extracted_version as number | undefined) ?? 0) <
                    (body.topics_due as number)))) &&
            (body.topics_extracted === undefined ||
              (m.topics_extracted_at !== undefined && m.topics_extracted_at !== null) ===
                body.topics_extracted) &&
            (!body.event_time_overlaps ||
              inEventWindow(m, body.event_time_overlaps as { start: number; end: number }))
        )
        .map((s) => ({ s, at: [key(s), s.memory.memory_id] as [number, string] }))
        .filter(({ at }) => !after || sign * compare(at, after) > 0)
        .sort((a, b) => sign * compare(a.at, b.at));
      const page = ordered.slice(0, limit);
      const last = page.length ? page[page.length - 1].at : after;
      const cursorAt = (at: [number, string]) => JSON.stringify({ order, at });
      return json(200, {
        items: page.map(({ s }) => out(s, !!body.include_embeddings)),
        ...(page.length === limit && { next_cursor: cursorAt(last!) }),
        ...(order === "changed" && last && { changes_cursor: cursorAt(last) }),
      });
    }
    if (path === "/memories/batch") {
      if (
        body.lease_token &&
        ![...leases.values()].some(
          (lease) => lease.token === body.lease_token && Date.parse(lease.expires_at) > Date.now()
        )
      )
        return problem(409, "work_lease_expired");

      const writes = body.writes as { expected_version: number; memory: Row }[];
      if (carriesItemFields(writes)) return problem(422, "unknown_field");
      if (body.key_id !== keyId) return problem(409, "key_mismatch");
      if (conflicting(writes)) return problem(409, "version_conflict");
      return json(200, { items: writes.map(apply).map((s) => out(s)) });
    }
    const enabledRoute = path.match(/^\/memories\/(.+)\/enabled$/);
    if (switchRoutes && enabledRoute && method === "PUT") {
      const id = decodeURIComponent(enabledRoute[1]);
      const current = rows.get(id);
      if (!current || current.memory.is_deleted) return problem(404, "not_found");
      if (current.version !== body.expected_version) return problem(409, "version_conflict");
      const saved: Stored = {
        ...current,
        memory: { ...current.memory, updated_at: body.updated_at as number },
        enabled: body.enabled as boolean,
        version: current.version + 1,
        server_updated_at: new Date().toISOString(),
        seq: ++writes,
      };
      rows.set(id, saved);
      return json(200, out(saved));
    }
    if (switchRoutes && path === "/memories/recalled" && method === "POST") {
      const ids = body.memory_ids as string[];
      if (ids.length < 1 || ids.length > 100 || new Set(ids).size !== ids.length)
        return problem(422, "invalid_memory_ids");
      let updated = 0;
      for (const id of ids) {
        const current = rows.get(id);
        if (!current || current.memory.is_deleted) continue;
        rows.set(id, { ...current, recall_count: (current.recall_count ?? 0) + 1 });
        updated++;
      }
      return json(200, { updated });
    }
    const single = path.match(/^\/memories\/(.+)$/);
    if (single) {
      const id = decodeURIComponent(single[1]);
      if (method === "GET") {
        const stored = rows.get(id);
        return stored ? json(200, out(stored)) : problem(404, "not_found");
      }
      const write = body as unknown as { expected_version: number; memory: Row; key_id: string };
      if (!write.memory) return problem(404, "no_route");
      if (carriesItemFields([write])) return problem(422, "unknown_field");
      if (write.key_id !== keyId) return problem(409, "key_mismatch");
      if (conflicting([write])) return problem(409, "version_conflict");
      return json(200, out(apply(write)));
    }
    if (path === "/candidates") {
      const lanes = body.lanes
        ? await rankLanes(body, body.lanes as Parameters<typeof rankLanes>[1])
        : undefined;
      const forceIds = lanes ? lanes.forced : (body.force_ids as string[]);
      const query = body.embedding as number[];
      const scopes = body.scopes as string[] | undefined;
      const ids = body.memory_ids as string[] | undefined;
      const factTypes = body.fact_types as string[] | undefined;
      const model = body.embedding_model as string | undefined;
      const eligible = [...rows.values()].filter(
        ({ memory: m }) =>
          shown(m, body) &&
          (!body.deleted_only || m.is_deleted) &&
          (!scopes?.length || scopes.includes(m.scope as string)) &&
          (!ids || ids.includes(m.memory_id)) &&
          (!factTypes?.length || factTypes.includes(m.fact_type as string))
      );
      const compatible = eligible.filter(
        ({ memory: m }) =>
          m.embedding && (!model || !m.embedding_model || m.embedding_model === model)
      );
      const ranked = compatible
        .map((s) => ({ ...out(s), score: cosine(query, s.memory.embedding as number[]) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, (body.limit as number) ?? 100);
      const forced = eligible
        .filter(
          (s) =>
            forceIds.includes(s.memory.memory_id) &&
            !ranked.some((r) => r.memory.memory_id === s.memory.memory_id)
        )
        .map((s) => out(s));
      return json(200, {
        items: [...ranked, ...forced],
        ...(lanes && { lanes: { topic: lanes.topic, event_time: lanes.event_time } }),
        ...(body.with_counts === true && {
          total_count: eligible.length,
          unavailable_count: eligible.length - compatible.length,
        }),
      });
    }
    return problem(404, "no_route");
  };
  const fetch = vi.fn(
    (...args: Parameters<typeof handle>) =>
      new Promise<Response>((resolve) => resolve(handle(...args)))
  );
  const touch = (id: string, patch: Partial<Row>) => {
    const current = rows.get(id)!;
    rows.set(id, {
      ...current,
      memory: { ...current.memory, ...patch },
      version: current.version + 1,
      seq: ++writes,
    });
  };
  return { rows, catalog, leases, fetch, touch, laneForces };
}

function rowWriteBodies(server: ReturnType<typeof fakeNearby>): string[] {
  return server.fetch.mock.calls.flatMap(([input, init]) => {
    const path = new URL(requestUrl(input)).pathname;
    const rowWrite =
      path.endsWith("/memories/batch") ||
      (init?.method === "PUT" && /\/memories\/[^/]+$/.test(path));
    return rowWrite && typeof init?.body === "string" ? [init.body] : [];
  });
}

async function remoteStore(
  nearby?: ReturnType<typeof fakeNearby>,
  ring?: MemoryKeyRing,
  pollIntervalMs = 60_000,
  embeddingOverrides: Pick<EmbeddingOptions, "maskInput"> = {},
  activity?: RemoteMemoryStoreOptions["activity"],
  subscribeChanges?: RemoteMemoryStoreOptions["subscribeChanges"]
) {
  const keys = ring ?? (await deriveMemoryKeyRing(`0x${"c3".repeat(65)}`));
  const server = nearby ?? fakeNearby(keys.keyId);
  const persistence = await createRemoteMemoryPersistence({
    baseUrl: "https://nearby.test",
    getToken: () => Promise.resolve("token"),
    keyId: keys.keyId,
    ...memoryCipher(keys),
    fetch: server.fetch as unknown as typeof globalThis.fetch,
  });
  const store = createRemoteMemoryStore({
    persistence,
    embeddingOptions: { apiKey: "test-key", ...embeddingOverrides },
    graphRanking: () => Promise.resolve([]),
    temporalRanking: () => Promise.resolve([]),
    pollIntervalMs,
    activity,
    subscribeChanges,
  });
  return { store, server, keys, persistence };
}

runMemoryStoreContract(
  async (overrides) => (await remoteStore(undefined, undefined, 60_000, overrides)).store,
  { vectors: [axis(0), axis(1)] }
);

runMemoryStoreContract(
  async (overrides) => {
    const keys = await deriveMemoryKeyRing(`0x${"c3".repeat(65)}`);
    const server = fakeNearby(keys.keyId, { scrubTombstones: true });
    return (await remoteStore(server, keys, 60_000, overrides)).store;
  },
  { vectors: [axis(0), axis(1)] }
);

describe("remote MemoryStore", () => {
  it("leaves a server item switched off out of recall and keeps it for list and retain", async () => {
    const { store, server } = await remoteStore();
    const saved = await store.retain("Dog is named Mochi");
    await store.retain("Works at Anuma as an engineer");
    const row = server.rows.get(saved.memoryId)!;
    server.rows.set(saved.memoryId, { ...row, enabled: false, recall_count: 3 } as typeof row);

    const recalled = await store.recall("what is my dog named");
    expect(recalled.memories.map((m) => m.id)).not.toContain(saved.memoryId);
    const facts = await store.factSource.search("what is my dog named", { limit: 3 });
    expect(facts.results.map((r) => r.uniqueId)).not.toContain(saved.memoryId);
    expect(
      (await store.list()).filter((m) => m.uniqueId === saved.memoryId).map((m) => m.enabled)
    ).toEqual([false]);
    expect(await store.get(saved.memoryId)).toMatchObject({ enabled: false, recallCount: 3 });
    expect((await store.list({ excludeDisabled: true })).map((m) => m.uniqueId)).not.toContain(
      saved.memoryId
    );

    const again = await store.retain("Dog is named Mochi");
    expect(again).toMatchObject({ action: "merge", targetId: saved.memoryId });
    expect(await store.list()).toHaveLength(2);

    expect(rowWriteBodies(server).some((body) => /"enabled"|"recall_count"/.test(body))).toBe(
      false
    );
  });

  it("keeps a switch across a whole-row edit and a fresh store, and never puts it in the row", async () => {
    const { store, server, keys } = await remoteStore();
    const m = await store.create({ content: "Likes green tea", embedding: axis(0) });
    const onChange = vi.fn();
    const unsubscribe = store.subscribe(onChange);
    try {
      expect(await store.setEnabled!(m.uniqueId, false)).toMatchObject({ enabled: false });
      expect(onChange).toHaveBeenCalled();
    } finally {
      unsubscribe();
    }

    expect(await store.update(m.uniqueId, { content: "Likes oolong tea" })).toMatchObject({
      content: "Likes oolong tea",
      enabled: false,
    });
    const fresh = (await remoteStore(server, keys)).store;
    expect(await fresh.get(m.uniqueId)).toMatchObject({ enabled: false });
    expect(rowWriteBodies(server).length).toBeGreaterThan(0);
    expect(rowWriteBodies(server).some((body) => /"enabled"|"recall_count"/.test(body))).toBe(
      false
    );
  });

  it("stores the source and turn ids an edit carries", async () => {
    const { store, server, keys } = await remoteStore();
    const m = await store.create({ content: "Trusts Acme", embedding: axis(0) });

    await store.update(m.uniqueId, {
      content: "Trusts Initech",
      source: "assistant-web",
      sourceChunkIds: ["msg_user", "msg_reply"],
    });

    const fresh = (await remoteStore(server, keys)).store;
    expect(await fresh.get(m.uniqueId)).toMatchObject({
      content: "Trusts Initech",
      source: "assistant-web",
      sourceChunkIds: ["msg_user", "msg_reply"],
    });
  });

  it("sends the switch with the read version and retries a stale one once", async () => {
    const { store, server } = await remoteStore();
    const m = await store.create({ content: "Likes green tea", embedding: axis(0) });
    const switchCalls = () =>
      server.fetch.mock.calls.filter(([input]) => requestUrl(input).endsWith("/enabled"));
    const original = server.fetch.getMockImplementation()!;

    const before = Date.now();
    await store.setEnabled!(m.uniqueId, false);
    const [[, init]] = switchCalls();
    const body = JSON.parse(init!.body as string) as Record<string, number | boolean>;
    expect(init!.method).toBe("PUT");
    expect(body).toMatchObject({ expected_version: 1, enabled: false });
    expect(body.updated_at).toBeGreaterThanOrEqual(before);
    expect(Object.keys(body).sort()).toEqual(["enabled", "expected_version", "updated_at"]);

    server.fetch.mockClear();
    server.fetch.mockImplementation((input, init) => {
      if (requestUrl(input).endsWith("/enabled") && switchCalls().length === 1)
        return Promise.resolve(
          new Response(JSON.stringify({ code: "version_conflict" }), { status: 409 })
        );
      return original(input, init);
    });
    expect(await store.setEnabled!(m.uniqueId, true)).toMatchObject({ enabled: true });
    expect(switchCalls()).toHaveLength(2);

    server.fetch.mockImplementation((input, init) =>
      requestUrl(input).endsWith("/enabled")
        ? Promise.resolve(
            new Response(JSON.stringify({ code: "version_conflict" }), { status: 409 })
          )
        : original(input, init)
    );
    await expect(store.setEnabled!(m.uniqueId, false)).rejects.toMatchObject({
      code: "version_conflict",
    });
    server.fetch.mockImplementation(original);
  });

  it("rejects a switch and a recall count on a vault without the routes", async () => {
    const keys = await deriveMemoryKeyRing(`0x${"c3".repeat(65)}`);
    const { store } = await remoteStore(fakeNearby(keys.keyId, { switchRoutes: false }), keys);
    const m = await store.create({ content: "Likes green tea", embedding: axis(0) });

    expect(await store.get(m.uniqueId)).toMatchObject({ enabled: true, recallCount: 0 });
    await expect(store.setEnabled!(m.uniqueId, false)).rejects.toMatchObject({ status: 404 });
    await expect(store.recordRecalls!([m.uniqueId])).rejects.toMatchObject({ status: 404 });
  });

  it("posts recall counts deduplicated in requests of at most 100 ids", async () => {
    const { store, server } = await remoteStore();
    const ids = Array.from({ length: 150 }, (_, i) => `memory-${i}`);
    const recalled = () =>
      server.fetch.mock.calls.filter(([input]) => requestUrl(input).endsWith("/memories/recalled"));

    await store.recordRecalls!([]);
    expect(recalled()).toEqual([]);

    await store.recordRecalls!([...ids, ...ids.slice(0, 20)]);
    const bodies = recalled().map(([, init]) => {
      expect(init!.method).toBe("POST");
      return (JSON.parse(init!.body as string) as { memory_ids: string[] }).memory_ids;
    });
    expect(bodies.map((b) => b.length)).toEqual([100, 50]);
    expect(bodies.flat()).toEqual(ids);
  });

  it("re-reads the server count after a recall another device also counted", async () => {
    const { store, server } = await remoteStore();
    const used = await store.create({ content: "Likes green tea", embedding: axis(0) });
    const stop = store.subscribe(vi.fn());
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const warm = () =>
        Promise.all([
          store.list({ withEmbeddings: false }),
          store.listProjections({ withEmbeddings: false }),
        ]);
      expect((await warm()).map(([row]) => row.recallCount)).toEqual([0, 0]);
      const row = server.rows.get(used.uniqueId)!;
      server.rows.set(used.uniqueId, { ...row, recall_count: 1 });

      await store.recordRecalls!([used.uniqueId]);
      expect((await warm()).map(([row]) => row.recallCount)).toEqual([2, 2]);
    } finally {
      stop();
    }
  });

  it("keeps warm the reads that hold none of the recalled memories", async () => {
    const { store, server } = await remoteStore();
    const used = await store.create({ content: "Likes green tea", embedding: axis(0) });
    const other = await store.create({ content: "Has a dog", embedding: axis(1) });
    const stop = store.subscribe(vi.fn(), { topics: true });
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const warm = () =>
        Promise.all([
          store.list({ withEmbeddings: false, memoryIds: [used.uniqueId] }),
          store.list({ withEmbeddings: false, memoryIds: [other.uniqueId] }),
          store.listTopics(),
        ]);
      await warm();
      server.fetch.mockClear();

      await store.recordRecalls!([used.uniqueId]);
      const [[usedRow], [otherRow]] = await warm();
      expect([usedRow.recallCount, otherRow.recallCount]).toEqual([1, 0]);
      expect(
        server.fetch.mock.calls.map(([input, init]) => [
          new URL(requestUrl(input)).pathname.split("/").slice(-2).join("/"),
          init?.body ? parseBody<{ memory_ids?: string[] }>(init.body).memory_ids : undefined,
        ])
      ).toEqual([
        ["memories/recalled", [used.uniqueId]],
        ["memories/query", [used.uniqueId]],
      ]);
    } finally {
      stop();
    }
  });

  it("re-reads a page that was in flight while a recall was counted", async () => {
    const { store, server } = await remoteStore();
    const used = await store.create({ content: "Likes green tea", embedding: axis(0) });
    const stop = store.subscribe(vi.fn());
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const original = server.fetch.getMockImplementation()!;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      server.fetch.mockImplementation(async (input, init) => {
        if (requestUrl(input).endsWith("/memories/query")) await gate;
        return original(input, init);
      });
      const called = (pathname: string) =>
        vi.waitFor(() =>
          expect(
            server.fetch.mock.calls.some(([input]) => requestUrl(input).endsWith(pathname))
          ).toBe(true)
        );
      server.fetch.mockClear();
      const inflight = store.list({ withEmbeddings: false });
      await called("/memories/query");
      const recorded = store.recordRecalls!([used.uniqueId]);
      await called("/memories/recalled");
      server.fetch.mockImplementation(original);
      release();
      await Promise.all([inflight, recorded]);
      expect((await inflight)[0].recallCount).toBe(1);
      expect((await store.list({ withEmbeddings: false }))[0].recallCount).toBe(1);
    } finally {
      stop();
    }
  });

  it("switches the replacement off after a supersede, retrying once and then rejecting", async () => {
    const { store, server } = await remoteStore();
    const original = server.fetch.getMockImplementation()!;
    const failSwitches = (times: number) => {
      let left = times;
      server.fetch.mockImplementation((input, init) => {
        if (requestUrl(input).endsWith("/enabled") && left > 0) {
          left--;
          return Promise.resolve(new Response(JSON.stringify({ code: "boom" }), { status: 500 }));
        }
        return original(input, init);
      });
    };
    const keep = async (content: string) =>
      (await store.retain(content, { enableAutoMerge: false })).memoryId;
    const supersede = (content: string, target: string) =>
      store.retain(content, {
        consolidateThreshold: 0,
        consolidateOptions: supersedeOptions([target], content),
      });
    const city = await keep("Lives in Portland");
    const pet = await keep("Has a dog named Rex");
    await store.setEnabled!(city, false);
    await store.setEnabled!(pet, false);

    failSwitches(1);
    const moved = await supersede("Lives in Seattle", city);
    expect(await store.get(moved.memoryId)).toMatchObject({ enabled: false });

    failSwitches(2);
    await expect(supersede("Has a dog named Max", pet)).rejects.toMatchObject({ status: 500 });
    server.fetch.mockImplementation(original);
  });

  it("rebuilds a profile section without a memory switched off on the vault", async () => {
    const { store } = await remoteStore();
    const answer = JSON.stringify({ summary: "Works in software", hasEvidence: true });
    const fetchFn = vi.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({ output_text: answer, choices: [{ message: { content: answer } }] }),
      })
    ) as unknown as typeof fetch;
    const facets: ProfileFacet[] = [
      { key: "work_role", label: "Work & Role", query: "where does the user work", guidance: "g" },
    ];
    const job = await store.retain("The user does work at Anuma as an engineer");
    await store.retain("The user does work on weekends at a bakery");
    const synthesize = (previous?: ProfileDoc) =>
      synthesizeProfile(
        { embeddingOptions: { apiKey: "test-key" } },
        { apiKey: "k", facets, store, fetchFn, ...(previous && { previous }) }
      );

    const first = await synthesize();
    expect(first.sections[0].sourceMemoryIds).toContain(job.memoryId);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
    try {
      await store.setEnabled!(job.memoryId, false);
    } finally {
      clock.mockRestore();
    }
    vi.mocked(fetchFn).mockClear();
    const second = await synthesize(first);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(second.sections[0].sourceMemoryIds).not.toContain(job.memoryId);
    expect(second.sections[0].sourceMemoryIds.length).toBeGreaterThan(0);
  });

  it("shares concurrent memory pages without sharing different filters", async () => {
    const { store, server } = await remoteStore();
    await store.createMany(
      Array.from({ length: 205 }, (_, i) => ({ content: `Fact ${i}`, embedding: axis(0) }))
    );
    server.fetch.mockClear();
    const lists = await Promise.all([store.list(), store.list(), store.list()]);
    expect(lists.map((rows) => rows.length)).toEqual([205, 205, 205]);
    expect(server.fetch).toHaveBeenCalledTimes(2);
    server.fetch.mockClear();
    const projections = await Promise.all([store.listProjections(), store.listProjections()]);
    expect(projections.map((rows) => rows.length)).toEqual([205, 205]);
    expect(server.fetch).toHaveBeenCalledTimes(2);
    server.fetch.mockClear();
    const [privateRows, sharedRows] = await Promise.all([
      store.list({ scopes: ["private"] }),
      store.list({ scopes: ["shared"] }),
    ]);
    expect(privateRows).toHaveLength(205);
    expect(sharedRows).toHaveLength(0);
    expect(server.fetch).toHaveBeenCalledTimes(3);
  });

  it("does not join a pre-write read after a committed mutation", async () => {
    const { store, server } = await remoteStore();
    await store.create({ content: "Before", embedding: axis(0) });
    const original = server.fetch.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let captured!: () => void;
    const started = new Promise<void>((resolve) => {
      captured = resolve;
    });
    server.fetch.mockImplementationOnce(async (...args) => {
      const response = await original(...args);
      captured();
      await gate;
      return response;
    });
    const old = store.list();
    try {
      await started;
      await store.create({ content: "After", embedding: axis(0) });
      expect(await store.list()).toHaveLength(2);
    } finally {
      release();
    }
    expect(await old).toHaveLength(1);
  });

  it("retries a failed shared read on the next call", async () => {
    const { store, server } = await remoteStore();
    server.fetch.mockResolvedValueOnce(Response.json({ detail: "Unavailable" }, { status: 503 }));
    const failed = await Promise.allSettled([store.list(), store.list()]);
    expect(failed.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(await store.list()).toEqual([]);
  });

  it("supports native-like globals with window but no document", async () => {
    const { store } = await remoteStore();
    let stop = () => {};
    vi.stubGlobal("window", {});
    vi.stubGlobal("document", undefined);
    try {
      expect(() => {
        stop = store.subscribe(vi.fn());
      }).not.toThrow();
    } finally {
      stop();
      vi.unstubAllGlobals();
    }
  });

  it("keeps normal polling until the realtime source reports connected", async () => {
    const ring = await deriveMemoryKeyRing(`0x${"e5".repeat(65)}`);
    const server = fakeNearby(ring.keyId);
    server.fetch.mockResolvedValueOnce(Response.json({ state: "active", key_id: ring.keyId }));
    const subscribeChanges = vi.fn((listener: (connected: boolean) => void) => {
      listener(false);
      return () => {};
    });
    const { store } = await remoteStore(server, ring, 60_000, {}, undefined, subscribeChanges);
    server.fetch.mockClear();
    vi.useFakeTimers();
    const stop = store.subscribe(vi.fn());
    try {
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(server.fetch).toHaveBeenCalledTimes(2);
      expect(subscribeChanges).toHaveBeenCalledTimes(1);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it("pauses inactive polling and resumes from the last cursor across subscription gaps", async () => {
    let active = false;
    const listeners = new Set<() => void>();
    const { store, server } = await remoteStore(
      undefined,
      undefined,
      20,
      {},
      {
        isActive: () => active,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
      }
    );
    await store.create({ content: "Existing", embedding: axis(0) });
    server.fetch.mockClear();
    vi.useFakeTimers();
    let stop = store.subscribe(vi.fn());
    try {
      await vi.advanceTimersByTimeAsync(200);
      expect(server.fetch).not.toHaveBeenCalled();
      active = true;
      listeners.forEach((listener) => listener());
      await vi.waitFor(() =>
        expect(server.fetch.mock.calls.some(([, init]) => parseBody(init?.body).cursor)).toBe(true)
      );
      await vi.advanceTimersByTimeAsync(0);
      stop();
      expect(listeners.size).toBe(0);
      server.fetch.mockClear();
      stop = store.subscribe(vi.fn());
      await vi.waitFor(() => expect(server.fetch).toHaveBeenCalled());
      const resumed = parseBody(server.fetch.mock.calls[0][1]?.body);
      expect(resumed.order).toBe("changed");
      expect(resumed.cursor).toEqual(expect.any(String));
      active = false;
      listeners.forEach((listener) => listener());
      await vi.advanceTimersByTimeAsync(0);
      server.fetch.mockClear();
      await vi.advanceTimersByTimeAsync(200);
      expect(server.fetch).not.toHaveBeenCalled();
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it("coalesces realtime changes and retains slower recovery polling while connected", async () => {
    let changed = (_connected: boolean) => {};
    const release = vi.fn();
    const { store, server } = await remoteStore(
      undefined,
      undefined,
      60_000,
      {},
      undefined,
      (listener) => {
        changed = listener;
        return release;
      }
    );
    server.fetch.mockClear();
    vi.useFakeTimers();
    const stop = store.subscribe(vi.fn());
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(server.fetch).toHaveBeenCalledTimes(1);
      changed(true);
      await vi.advanceTimersByTimeAsync(200);
      expect(server.fetch).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(server.fetch).toHaveBeenCalledTimes(2);
      for (let i = 0; i < 10; i++) changed(true);
      await vi.advanceTimersByTimeAsync(200);
      expect(server.fetch).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(server.fetch).toHaveBeenCalledTimes(4);
      changed(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(server.fetch).toHaveBeenCalledTimes(5);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(server.fetch).toHaveBeenCalledTimes(6);
    } finally {
      stop();
      vi.useRealTimers();
    }
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("keeps the refresh gap when a realtime marker arrives during an in-flight poll", async () => {
    let changed = (_connected: boolean) => {};
    const { store, server } = await remoteStore(
      undefined,
      undefined,
      60_000,
      {},
      undefined,
      (listener) => {
        changed = listener;
        return () => {};
      }
    );
    const original = server.fetch.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.fetch.mockImplementationOnce(async (...args) => {
      await gate;
      return original(...args);
    });
    server.fetch.mockClear();
    vi.useFakeTimers();
    const stop = store.subscribe(vi.fn());
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(server.fetch).toHaveBeenCalledTimes(1);
      changed(true);
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(server.fetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(199);
      expect(server.fetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(server.fetch).toHaveBeenCalledTimes(2);
    } finally {
      release();
      stop();
      vi.useRealTimers();
    }
  });

  it("does not postpone refresh indefinitely during continuous realtime changes", async () => {
    let changed = (_connected: boolean) => {};
    const { store, server } = await remoteStore(
      undefined,
      undefined,
      60_000,
      {},
      undefined,
      (listener) => {
        changed = listener;
        return () => {};
      }
    );
    server.fetch.mockClear();
    vi.useFakeTimers();
    const stop = store.subscribe(vi.fn());
    try {
      await vi.advanceTimersByTimeAsync(0);
      for (let i = 0; i < 10; i++) {
        changed(true);
        await vi.advanceTimersByTimeAsync(100);
      }
      expect(server.fetch.mock.calls.length).toBeGreaterThanOrEqual(5);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it("honors Retry-After even when activity resumes before the cooldown expires", async () => {
    let refresh = () => {};
    const { store, server } = await remoteStore(
      undefined,
      undefined,
      20,
      {},
      {
        isActive: () => true,
        subscribe: (listener) => {
          refresh = listener;
          return () => {};
        },
      }
    );
    server.fetch.mockClear();
    server.fetch.mockResolvedValueOnce(
      Response.json(
        { code: "rate_limited" },
        {
          status: 429,
          headers: { "Retry-After": "2" },
        }
      )
    );
    vi.useFakeTimers();
    const stop = store.subscribe(vi.fn());
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(server.fetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1_000);
      refresh();
      await vi.advanceTimersByTimeAsync(500);
      expect(server.fetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(500);
      expect(server.fetch).toHaveBeenCalledTimes(2);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });
  it("dual-writes level with scope on create and update", async () => {
    const { store, server } = await remoteStore();
    const m = await store.create({ content: "Likes jazz", scope: "shared" });
    expect(server.rows.get(m.uniqueId)!.memory).toMatchObject({
      scope: "shared",
      level: "matching",
    });
    await store.update(m.uniqueId, { content: "Likes jazz", scope: "private" });
    expect(server.rows.get(m.uniqueId)!.memory).toMatchObject({
      scope: "private",
      level: "private",
    });
  });

  it("stores only ciphertext on nearby", async () => {
    const { store, server } = await remoteStore();
    const m = await store.create({ content: "Allergic to shellfish" });
    expect(String(server.rows.get(m.uniqueId)!.memory.content)).toMatch(/^enc:v3:/);
    expect((await store.get(m.uniqueId))?.content).toBe("Allergic to shellfish");
  });

  it("commits createMany above 50 in batches of 50, in input order", async () => {
    const { store, server } = await remoteStore();
    const inputs = Array.from({ length: 120 }, (_, i) => ({
      content: `Fact ${i}`,
      embedding: axis(0),
    }));
    const created = await store.createMany(inputs);
    expect(created.map((m) => m.content)).toEqual(inputs.map((input) => input.content));
    expect(server.rows.size).toBe(120);
    const batches = server.fetch.mock.calls.filter(([input]) =>
      requestUrl(input).endsWith("/memories/batch")
    );
    expect(
      batches.map(([, init]) => parseBody<{ writes: unknown[] }>(init!.body).writes.length)
    ).toEqual([50, 50, 20]);
  });

  it("bounds background embeddings across concurrent creates and batches their writes", async () => {
    const { store, server, persistence } = await remoteStore();
    const single = vi.mocked(generateEmbedding);
    const batch = vi.mocked(generateEmbeddings);
    const originalSingle = single.getMockImplementation()!;
    const originalBatch = batch.getMockImplementation()!;
    const get = vi.spyOn(persistence, "get");
    const put = vi.spyOn(persistence, "put");
    const putMany = vi.spyOn(persistence, "putMany");
    const query = vi.spyOn(persistence, "query");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let active = 0;
    let maximum = 0;
    const wait = async () => {
      maximum = Math.max(maximum, ++active);
      await gate;
      active--;
    };
    single.mockClear().mockImplementation(async (...args) => {
      await wait();
      return originalSingle(...args);
    });
    batch.mockClear().mockImplementation(async (...args) => {
      await wait();
      return originalBatch(...args);
    });
    const inputs = Array.from({ length: 180 }, (_, i) => ({ content: `Queued fact ${i}` }));
    try {
      await store.createMany([
        ...inputs.slice(0, 120),
        { content: "Supplied", embedding: axis(1) },
      ]);
      await Promise.all([
        store.createMany(inputs.slice(120)),
        store.create({ content: "Single fact" }),
      ]);
      expect(server.rows.size).toBe(182);
      expect(maximum).toBe(1);
      expect(batch).toHaveBeenCalledTimes(1);
      expect(single).not.toHaveBeenCalled();
      release();
      await vi.waitFor(() => {
        expect([...server.rows.values()].every(({ memory }) => !!memory.embedding)).toBe(true);
      });
      expect(maximum).toBe(1);
      expect(batch.mock.calls.flatMap(([texts]) => texts).sort()).toEqual(
        [...inputs.map(({ content }) => content), "Single fact"].sort()
      );
      expect(batch.mock.calls.every(([texts]) => texts.length <= 50)).toBe(true);
      expect(get).not.toHaveBeenCalled();
      expect(put).toHaveBeenCalledTimes(1);
      expect(query).toHaveBeenCalledTimes(4);
      expect(query.mock.calls.every(([options]) => options?.include_embeddings)).toBe(true);
      const writes = putMany.mock.calls
        .map(([writes]) => writes)
        .filter((writes) => writes.every(({ expectedVersion }) => expectedVersion !== 0));
      expect(writes.map((writes) => writes.length)).toEqual([50, 50, 50, 31]);
      expect(
        writes
          .flat()
          .every(
            ({ expectedVersion }) =>
              typeof expectedVersion === "object" && expectedVersion.version === 1
          )
      ).toBe(true);
    } finally {
      release();
      await vi.waitFor(() => expect(active).toBe(0));
      single.mockImplementation(originalSingle);
      batch.mockImplementation(originalBatch);
    }
  });

  it("preserves edits, deletions, and supplied vectors after a background batch conflict", async () => {
    const { store, server, persistence } = await remoteStore();
    const batch = vi.mocked(generateEmbeddings);
    const original = batch.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    batch.mockImplementationOnce(async (...args) => {
      await gate;
      return original(...args);
    });
    const memories = await store.createMany(
      ["Edited", "Deleted", "Supplied", "Metadata", "Safe"].map((content) => ({ content }))
    );
    const [edited, deleted, supplied, metadata, safe] = memories;
    try {
      await store.update(edited.uniqueId, { content: "New content", embedding: axis(1) });
      await store.delete(deleted.uniqueId);
      await store.update(supplied.uniqueId, { content: supplied.content, embedding: axis(2) });
      const putMany = persistence.putMany.bind(persistence);
      const write = vi.spyOn(persistence, "putMany").mockImplementationOnce((...args) => {
        server.touch(metadata.uniqueId, { folder_id: "concurrent-folder" });
        return putMany(...args);
      });
      release();
      await vi.waitFor(() => {
        expect(server.rows.get(metadata.uniqueId)!.memory.embedding).toBeDefined();
        expect(server.rows.get(safe.uniqueId)!.memory.embedding).toBeDefined();
      });
      expect(server.rows.get(edited.uniqueId)!.memory.embedding).toEqual(JSON.parse(axis(1)));
      expect(server.rows.get(deleted.uniqueId)!.memory).toMatchObject({ is_deleted: true });
      expect(server.rows.get(deleted.uniqueId)!.memory.embedding).toBeUndefined();
      expect(server.rows.get(supplied.uniqueId)!.memory.embedding).toEqual(JSON.parse(axis(2)));
      expect(server.rows.get(metadata.uniqueId)!.memory.folder_id).toBe("concurrent-folder");
      expect(write.mock.calls[0][0].map(({ memory }) => memory.memory_id)).toEqual([
        metadata.uniqueId,
        safe.uniqueId,
      ]);
      expect(
        write.mock.calls[0][0].map(({ expectedVersion }) =>
          typeof expectedVersion === "object" ? expectedVersion.version : expectedVersion
        )
      ).toEqual([1, 1]);
    } finally {
      release();
    }
  });

  it("continues the background queue after an embedding batch fails", async () => {
    const { store, server } = await remoteStore();
    const batch = vi.mocked(generateEmbeddings);
    const warn = vi.spyOn(getLogger(), "warn").mockImplementation(() => {});
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    batch.mockImplementationOnce(async () => {
      await gate;
      throw new Error("The embedding request failed.");
    });
    try {
      const memories = await store.createMany(
        Array.from({ length: 51 }, (_, i) => ({ content: `Fact ${i}` }))
      );
      release();
      await vi.waitFor(() => {
        expect(server.rows.get(memories[50].uniqueId)!.memory.embedding).toBeDefined();
      });
      expect(server.rows.get(memories[0].uniqueId)!.memory.embedding).toBeUndefined();
      expect(warn).toHaveBeenCalledWith(
        "[memory/remote-store] Failed to embed memories:",
        expect.any(Error)
      );
      const later = await store.create({ content: "Later fact" });
      await vi.waitFor(() => {
        expect(server.rows.get(later.uniqueId)!.memory.embedding).toBeDefined();
      });
    } finally {
      release();
      warn.mockRestore();
    }
  });

  it("embeds the valid rows of a background batch that has an invalid vector", async () => {
    const { store, server } = await remoteStore();
    const batch = vi.mocked(generateEmbeddings);
    const original = batch.getMockImplementation()!;
    const warn = vi.spyOn(getLogger(), "warn").mockImplementation(() => {});
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    batch.mockImplementationOnce(async (...args) => {
      await gate;
      const vectors = await original(...args);
      return vectors.map((vector, i) => (i === 1 ? [] : vector));
    });
    try {
      const memories = await store.createMany(
        ["Good", "Empty", "Also good"].map((content) => ({ content }))
      );
      release();
      await vi.waitFor(() => {
        expect(server.rows.get(memories[0].uniqueId)!.memory.embedding).toBeDefined();
        expect(server.rows.get(memories[2].uniqueId)!.memory.embedding).toBeDefined();
      });
      expect(server.rows.get(memories[1].uniqueId)!.memory.embedding).toBeUndefined();
      expect(warn).toHaveBeenCalledWith(
        "[memory/remote-store] Failed to embed memory:",
        expect.any(Error)
      );
    } finally {
      release();
      warn.mockRestore();
    }
  });

  it("reports the committed memories when a later createMany batch fails", async () => {
    const { store, server } = await remoteStore();
    const original = server.fetch.getMockImplementation()!;
    let batches = 0;
    server.fetch.mockImplementation(async (input, init) => {
      if (requestUrl(input).endsWith("/memories/batch") && ++batches === 3)
        return new Response(JSON.stringify({ code: "boom", detail: "boom" }), { status: 500 });
      return original(input, init);
    });
    const inputs = Array.from({ length: 120 }, (_, i) => ({
      content: `Fact ${i}`,
      embedding: axis(0),
    }));
    const error = await store.createMany(inputs).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RemoteMemoryPartialCreateError);
    const partial = error as RemoteMemoryPartialCreateError;
    expect(partial.created.map((m) => m.content)).toEqual(
      inputs.slice(0, 100).map((i) => i.content)
    );
    expect(partial.cause).toMatchObject({ status: 500 });
    expect(server.rows.size).toBe(100);
  });

  it("lists projections without vectors when asked, and with them by default", async () => {
    const { store, server } = await remoteStore();
    const m = await store.create({ content: "Likes jazz", embedding: axis(1) });
    server.fetch.mockClear();

    const lean = await store.listProjections({ withEmbeddings: false });
    const full = await store.listProjections();

    expect(lean.map((p) => [p.uniqueId, p.embedding])).toEqual([[m.uniqueId, null]]);
    expect(full[0].embedding).not.toBeNull();
    const queries = server.fetch.mock.calls
      .filter(([input]) => requestUrl(input).endsWith("/memories/query"))
      .map(([, init]) => parseBody(init!.body));
    expect(queries.map((q) => q.include_embeddings)).toEqual([false, true]);
  });

  it("filters list, archive and topic reads on nearby instead of reading the vault", async () => {
    const { store, server, keys } = await remoteStore();
    const work = await store.create({
      content: "Ships the release",
      scope: "work",
      embedding: axis(0),
    });
    await store.create({ content: "Likes jazz", embedding: axis(1) });
    await store.setTopics(work.uniqueId, ["  Mt HOOD "]);
    for (let i = 0; i < 5; i++) await store.create({ content: `Filler ${i}`, embedding: axis(2) });
    server.fetch.mockClear();

    expect((await store.list({ scopes: ["work"] })).map((m) => m.uniqueId)).toEqual([
      work.uniqueId,
    ]);
    expect((await store.list({ limit: 2 })).length).toBe(2);
    expect(await store.memoriesByTopics(["mt hood"])).toEqual(
      new Map([[work.uniqueId, new Set(["mt hood"])]])
    );
    await store.archive(work.uniqueId);
    expect((await store.listArchived()).map((m) => m.uniqueId)).toEqual([work.uniqueId]);

    const queries = server.fetch.mock.calls
      .filter(([input]) => requestUrl(input).endsWith("/memories/query"))
      .map(([, init]) => parseBody(init!.body));
    expect(queries).toEqual([
      expect.objectContaining({ scopes: ["work"], order: "created" }),
      expect.objectContaining({ limit: 2 }),
      expect.objectContaining({ topic_hashes: [await memoryCipher(keys).hashTopic("mt hood")] }),
      expect.objectContaining({ archived_only: true, order: "archived" }),
    ]);
    expect(server.fetch.mock.calls.some(([input]) => /\/memories\?/.test(requestUrl(input)))).toBe(
      false
    );
  });

  it("polls only rows written since the last poll and ignores another device's re-embed", async () => {
    const ring = await deriveMemoryKeyRing(`0x${"f6".repeat(65)}`);
    const shared = fakeNearby(ring.keyId);
    const { store: laptop } = await remoteStore(shared, ring);
    const seeded = await laptop.create({ content: "Lives in Porto", embedding: axis(0) });
    const { store: phone } = await remoteStore(shared, ring, 20);
    const onChange = vi.fn();
    const onEmbedding = vi.fn();
    const stopChange = phone.subscribe(onChange);
    const stopEmbedding = phone.subscribe(onEmbedding, { embeddings: true });
    try {
      await new Promise((resolve) => setTimeout(resolve, 60));
      shared.touch(seeded.uniqueId, { embedding: JSON.parse(axis(1)) as number[] });
      await vi.waitFor(() => expect(onEmbedding).toHaveBeenCalled());
      expect(onChange).not.toHaveBeenCalled();

      shared.fetch.mockClear();
      await laptop.update(seeded.uniqueId, { content: "Lives in Lisbon", embedding: axis(2) });
      await vi.waitFor(() => expect(onChange).toHaveBeenCalled());
      const polls = shared.fetch.mock.calls
        .filter(([input]) => requestUrl(input).endsWith("/memories/query"))
        .map(([, init]) => parseBody(init!.body));
      expect(polls.length).toBeGreaterThan(0);
      expect(
        polls.every((body) => body.order === "changed" && typeof body.cursor === "string")
      ).toBe(true);
    } finally {
      stopChange();
      stopEmbedding();
    }
  });

  it("reads only due rows for the topic backlog, edited rows first", async () => {
    const { store, server } = await remoteStore();
    const done = await store.create({ content: "Hikes Mt Hood", embedding: axis(0) });
    const fresh = await store.create({ content: "Likes jazz", embedding: axis(1) });
    const edited = await store.create({ content: "Lives in Lisbon", embedding: axis(2) });
    const curated = await store.create({ content: "Plays chess", embedding: axis(3) });
    await store.topicMaintenance.stampTopicsExtracted([done.uniqueId], Date.now());
    await store.topicMaintenance.stampTopicsExtracted([edited.uniqueId], Date.now() - 1000);
    await store.update(edited.uniqueId, { content: "Lives in Porto", embedding: axis(2) });
    await store.setTopics(curated.uniqueId, ["Chess"]);
    const outdated = await store.create({ content: "Drinks tea", embedding: axis(4) });
    await store.topicMaintenance.stampTopicsExtracted([outdated.uniqueId], Date.now() + 1000, 2);
    server.fetch.mockClear();

    expect((await store.topicMaintenance.getTopicBacklog()).pending.map((p) => p.uniqueId)).toEqual(
      [outdated.uniqueId, edited.uniqueId, fresh.uniqueId]
    );
    const queries = server.fetch.mock.calls
      .filter(([input]) => requestUrl(input).endsWith("/memories/query"))
      .map(([, init]) => parseBody(init!.body));
    expect(queries).toEqual([
      expect.objectContaining({ topics_due: TOPICS_EXTRACTION_VERSION, topics_extracted: true }),
      expect.objectContaining({ topics_due: TOPICS_EXTRACTION_VERSION, topics_extracted: false }),
    ]);
  });

  it("reads at most the backlog limit, skipping never-extracted rows when edited ones fill it", async () => {
    const { store, server } = await remoteStore();
    const edited: string[] = [];
    for (const content of ["Lives in Lisbon", "Likes jazz", "Plays chess"]) {
      const m = await store.create({ content, embedding: axis(0) });
      await store.topicMaintenance.stampTopicsExtracted([m.uniqueId], Date.now() - 1000);
      await store.update(m.uniqueId, { content: `${content}!`, embedding: axis(0) });
      edited.push(m.uniqueId);
    }
    await store.create({ content: "Hikes Mt Hood", embedding: axis(1) });
    server.fetch.mockClear();

    const pending = (await store.topicMaintenance.getTopicBacklog({ limit: 2 })).pending;
    expect(pending.map((p) => p.uniqueId)).toEqual([edited[2], edited[1]]);
    const queries = server.fetch.mock.calls
      .filter(([input]) => requestUrl(input).endsWith("/memories/query"))
      .map(([, init]) => parseBody(init!.body));
    expect(queries).toEqual([expect.objectContaining({ topics_extracted: true, limit: 2 })]);
  });

  it("fills the rest of the backlog limit with never-extracted rows", async () => {
    const { store, server } = await remoteStore();
    const edited = await store.create({ content: "Lives in Lisbon", embedding: axis(0) });
    await store.topicMaintenance.stampTopicsExtracted([edited.uniqueId], Date.now() - 1000);
    await store.update(edited.uniqueId, { content: "Lives in Porto", embedding: axis(0) });
    const fresh: string[] = [];
    for (const content of ["Likes jazz", "Plays chess", "Hikes Mt Hood"]) {
      fresh.push((await store.create({ content, embedding: axis(1) })).uniqueId);
    }
    server.fetch.mockClear();

    const pending = (await store.topicMaintenance.getTopicBacklog({ limit: 3 })).pending;
    expect(pending.map((p) => p.uniqueId)).toEqual([edited.uniqueId, fresh[2], fresh[1]]);
    const queries = server.fetch.mock.calls
      .filter(([input]) => requestUrl(input).endsWith("/memories/query"))
      .map(([, init]) => parseBody(init!.body));
    expect(queries).toEqual([
      expect.objectContaining({ topics_extracted: true, limit: 3 }),
      expect.objectContaining({ topics_extracted: false, limit: 2 }),
    ]);
  });

  const nearbyCalls = (server: ReturnType<typeof fakeNearby>) =>
    server.fetch.mock.calls.map(([input, init]) => {
      const path = new URL(requestUrl(input)).pathname.replace(/^.*\/api\/private-memories/, "");
      return `${init?.method ?? "GET"} ${path.replace(/^\/memories\/(?!query$|batch$).+/, "/memories/:id")}`;
    });
  const hikes = {
    "Hikes Mt Hood": [{ name: "Mt Hood", kind: "place" }],
    "Likes jazz": [{ name: "Jazz" }],
    "Plays chess": [{ name: "Chess" }],
  };

  it("writes a chunk's extracted topics and stamps with one read and one batch", async () => {
    const { store, server, keys } = await remoteStore();
    const ids: string[] = [];
    for (const content of Object.keys(hikes))
      ids.push((await store.create({ content, embedding: axis(0) })).uniqueId);
    server.fetch.mockClear();

    const result = await store.topicMaintenance.extractTopics(ids, {
      apiKey: "k",
      fetchFn: fakeTopicLlm(hikes),
    });
    expect(result.stampedIds).toEqual(ids);
    const wire = server.rows.get(ids[2])!.memory.topics as string;
    expect(wire).not.toContain("Chess");
    expect(parseTopics(await topicCodec(keys).decodeTopics(wire))).toEqual([
      expect.objectContaining({ name: "Chess", source: "auto" }),
    ]);
    expect(nearbyCalls(server)).toEqual([
      "POST /work/claim",
      "POST /memories/query",
      "POST /memories/query",
      "POST /memories/query",
      "POST /memories/batch",
      "POST /work/release",
    ]);

    server.fetch.mockClear();
    expect(await store.topicMaintenance.stampTopicsExtracted(ids, Date.now())).toEqual(ids);
    expect(nearbyCalls(server)).toEqual(["POST /memories/query", "POST /memories/batch"]);
  });

  it("retries each memory on its own when another device wrote during the batch", async () => {
    const { store, server } = await remoteStore();
    const ids: string[] = [];
    for (const content of Object.keys(hikes))
      ids.push((await store.create({ content, embedding: axis(0) })).uniqueId);
    const handle = server.fetch.getMockImplementation()!;
    let raced = false;
    server.fetch.mockImplementation(async (input, init) => {
      if (!raced && requestUrl(input).endsWith("/memories/batch")) {
        raced = true;
        const other = server.rows.get(ids[1])!;
        other.memory.topics_user_managed = true;
        other.version += 1;
      }
      return handle(input, init);
    });

    const result = await store.topicMaintenance.extractTopics(ids, {
      apiKey: "k",
      fetchFn: fakeTopicLlm(hikes),
    });
    expect(result.stampedIds).toEqual([ids[0], ids[2]]);
    expect(Object.fromEntries(result.skippedReasons)).toEqual({ [ids[1]]: "link-declined" });
    expect(server.rows.get(ids[1])!.memory.topics_extracted_at).toBeUndefined();
    expect(server.rows.get(ids[2])!.memory.topics_extracted_at).toBeDefined();
  });

  it("finishes overlapping batches that list the same memories in opposite orders", async () => {
    const { store } = await remoteStore();
    const ids: string[] = [];
    for (const content of Object.keys(hikes))
      ids.push((await store.create({ content, embedding: axis(0) })).uniqueId);

    const [forward, backward] = await Promise.all([
      store.topicMaintenance.stampTopicsExtracted(ids, Date.now()),
      store.topicMaintenance.stampTopicsExtracted([...ids].reverse(), Date.now()),
    ]);
    expect(forward).toEqual(ids);
    expect(backward).toEqual([...ids].reverse());
  });

  it("does not stamp a memory deleted during the LLM call", async () => {
    const { store, server } = await remoteStore();
    const ids: string[] = [];
    for (const content of Object.keys(hikes))
      ids.push((await store.create({ content, embedding: axis(0) })).uniqueId);
    const llm = fakeTopicLlm(hikes);
    const fetchFn = vi.fn(async (url: unknown, init?: RequestInit) => {
      await store.delete(ids[0]);
      return llm(url as string, init);
    }) as unknown as typeof fetch;

    const result = await store.topicMaintenance.extractTopics(ids, { apiKey: "k", fetchFn });
    expect(result.stampedIds).toEqual([ids[1], ids[2]]);
    expect(result.skippedReasons.get(ids[0])).toBe("link-declined");
    expect(server.rows.get(ids[0])!.memory.topics_extracted_at).toBeUndefined();
    expect(await store.topicMaintenance.stampTopicsExtracted([ids[0]], Date.now())).toEqual([]);
    expect(server.rows.get(ids[0])!.memory.topics_extracted_at).toBeUndefined();
  });

  it("reports a memory that became unreadable during the LLM call as link-failed", async () => {
    const { store, server } = await remoteStore();
    const ids: string[] = [];
    for (const content of Object.keys(hikes))
      ids.push((await store.create({ content, embedding: axis(0) })).uniqueId);
    const foreign = memoryCipher(await deriveMemoryKeyRing(`0x${"d4".repeat(65)}`));
    const llm = fakeTopicLlm(hikes);
    const fetchFn = vi.fn(async (url: unknown, init?: RequestInit) => {
      server.rows.get(ids[0])!.memory.content = await foreign.encrypt("Hikes Mt Hood");
      return llm(url as string, init);
    }) as unknown as typeof fetch;

    const result = await store.topicMaintenance.extractTopics(ids, { apiKey: "k", fetchFn });
    expect(result.stampedIds).toEqual([ids[1], ids[2]]);
    expect(result.skippedReasons.get(ids[0])).toBe("link-failed");
    expect(await store.topicMaintenance.stampTopicsExtracted(ids, Date.now())).toEqual([
      ids[1],
      ids[2],
    ]);
  });

  it("reports a memory that vanished during the LLM call as link-failed", async () => {
    const { store, server } = await remoteStore();
    const ids: string[] = [];
    for (const content of Object.keys(hikes))
      ids.push((await store.create({ content, embedding: axis(0) })).uniqueId);
    const llm = fakeTopicLlm(hikes);
    const fetchFn = vi.fn(async (url: unknown, init?: RequestInit) => {
      server.rows.delete(ids[0]);
      return llm(url as string, init);
    }) as unknown as typeof fetch;

    const result = await store.topicMaintenance.extractTopics(ids, { apiKey: "k", fetchFn });
    expect(result.stampedIds).toEqual([ids[1], ids[2]]);
    expect(result.skippedReasons.get(ids[0])).toBe("link-failed");
  });

  it("keeps the batches that committed when a later one fails", async () => {
    const { store, server } = await remoteStore();
    const notes = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`Note ${i}`, []]));
    const ids: string[] = [];
    for (const content of Object.keys(notes))
      ids.push((await store.create({ content, embedding: axis(0) })).uniqueId);
    const handle = server.fetch.getMockImplementation()!;
    let batches = 0;
    server.fetch.mockImplementation(async (input, init) =>
      requestUrl(input).endsWith("/memories/batch") && ++batches === 2
        ? new Response(JSON.stringify({ detail: "boom" }), { status: 500 })
        : handle(input, init)
    );

    const result = await store.topicMaintenance.extractTopics(ids, {
      apiKey: "k",
      fetchFn: fakeTopicLlm(notes),
    });
    const last = [...ids].sort().at(-1)!;
    expect(result.stampedIds).toHaveLength(50);
    expect(Object.fromEntries(result.skippedReasons)).toEqual({ [last]: "link-failed" });
    expect(server.rows.get(last)!.memory.topics_extracted_at).toBeUndefined();
  });

  it("leaves lease-guarded work pending on rate limits and resumes on the next run", async () => {
    const { store, server } = await remoteStore();
    const ids: string[] = [];
    for (const content of Object.keys(hikes))
      ids.push((await store.create({ content, embedding: axis(0) })).uniqueId);
    const handle = server.fetch.getMockImplementation()!;
    server.fetch.mockImplementation(async (input, init) =>
      requestUrl(input).endsWith("/memories/batch")
        ? new Response(JSON.stringify({ detail: "slow down" }), { status: 429 })
        : handle(input, init)
    );

    const result = await store.topicMaintenance.extractTopics(ids, {
      apiKey: "k",
      fetchFn: fakeTopicLlm(hikes),
    });
    expect(result.stampedIds).toEqual([]);
    expect([...result.skippedReasons.values()]).toEqual(ids.map(() => "link-failed"));
    server.fetch.mockImplementation(handle);
    const retried = await store.topicMaintenance.extractTopics(ids, {
      apiKey: "k",
      fetchFn: fakeTopicLlm(hikes),
    });
    expect(retried.stampedIds).toEqual(ids);
  });

  it("reports every memory in a failed batch as link-failed", async () => {
    const { store, server } = await remoteStore();
    const ids: string[] = [];
    for (const content of Object.keys(hikes))
      ids.push((await store.create({ content, embedding: axis(0) })).uniqueId);
    const handle = server.fetch.getMockImplementation()!;
    server.fetch.mockImplementation(async (input, init) =>
      requestUrl(input).endsWith("/memories/batch")
        ? new Response(JSON.stringify({ detail: "boom" }), { status: 500 })
        : handle(input, init)
    );

    const result = await store.topicMaintenance.extractTopics(ids, {
      apiKey: "k",
      fetchFn: fakeTopicLlm(hikes),
    });
    expect(result.stampedIds).toEqual([]);
    expect([...result.skippedReasons.values()]).toEqual(ids.map(() => "link-failed"));
    expect(result.entitiesByMemory.size).toBe(0);
    expect(await store.topicMaintenance.stampTopicsExtracted(ids, Date.now())).toEqual([]);
  });

  it("keeps each extraction's token when a second run reclaims an expired lease", async () => {
    const { store, server } = await remoteStore();
    const memory = await store.create({ content: "Hikes Mt Hood", embedding: axis(0) });
    const llm = fakeTopicLlm(hikes);
    let finishFirst!: () => void;
    let finishSecond!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    const secondGate = new Promise<void>((resolve) => {
      finishSecond = resolve;
    });
    const firstLlm = vi.fn(async (url: unknown, init?: RequestInit) => {
      await firstGate;
      return llm(url as string, init);
    });
    const secondLlm = vi.fn(async (url: unknown, init?: RequestInit) => {
      await secondGate;
      return llm(url as string, init);
    });
    const first = store.topicMaintenance.extractTopics([memory.uniqueId], {
      apiKey: "k",
      fetchFn: firstLlm as unknown as typeof fetch,
    });
    await vi.waitFor(() => expect(firstLlm).toHaveBeenCalled());
    server.leases.get("topics")!.expires_at = new Date(0).toISOString();
    const second = store.topicMaintenance.extractTopics([memory.uniqueId], {
      apiKey: "k",
      fetchFn: secondLlm as unknown as typeof fetch,
    });
    await vi.waitFor(() => expect(secondLlm).toHaveBeenCalled());
    finishFirst();
    const deferred = await first;
    expect(deferred.deferred).toBe(true);
    expect(deferred.stampedIds).toEqual([]);
    expect(deferred.skippedReasons.size).toBe(0);
    expect(server.leases.has("topics")).toBe(true);
    finishSecond();
    expect((await second).stampedIds).toEqual([memory.uniqueId]);
  });

  it("defers a lost topic renewal and never writes a late inference result", async () => {
    const { store, server } = await remoteStore(undefined, undefined, 0);
    const memory = await store.create({ content: "Hikes Mt Hood", embedding: axis(0) });
    const llm = fakeTopicLlm(hikes);
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const fetchFn = vi.fn(async (...args: Parameters<typeof fetch>) => {
      await gate;
      return llm(...args);
    });
    server.fetch.mockClear();
    vi.useFakeTimers();
    try {
      const running = store.topicMaintenance.extractTopics([memory.uniqueId], {
        apiKey: "k",
        fetchFn: fetchFn as typeof fetch,
      });
      await vi.waitFor(() => expect(fetchFn).toHaveBeenCalled());
      server.leases.delete("topics");
      await vi.advanceTimersByTimeAsync(30_000);
      const result = await running;
      expect(result.deferred).toBe(true);
      expect(result.skippedReasons.size).toBe(0);
      finish();
      await vi.advanceTimersByTimeAsync(0);
      expect(server.rows.get(memory.uniqueId)!.memory.topics_extracted_at).toBeUndefined();
      expect(
        server.fetch.mock.calls.some(([url]) => requestUrl(url).endsWith("/memories/batch"))
      ).toBe(false);
    } finally {
      finish();
      vi.useRealTimers();
    }
    const retried = await store.topicMaintenance.extractTopics([memory.uniqueId], {
      apiKey: "k",
      fetchFn: llm,
    });
    expect(retried.stampedIds).toEqual([memory.uniqueId]);
  });

  it("does not write topics extracted from content that changed during the LLM call", async () => {
    const { store, server } = await remoteStore();
    const m = await store.create({ content: "Hikes Mt Hood", embedding: axis(0) });
    const llm = fakeTopicLlm({ "Hikes Mt Hood": [{ name: "Mt Hood", kind: "place" }] });
    const fetchFn = vi.fn(async (url: unknown, init?: RequestInit) => {
      await store.update(m.uniqueId, { content: "Hikes Mt Rainier", embedding: axis(0) });
      return llm(url as string, init);
    }) as unknown as typeof fetch;

    const result = await store.topicMaintenance.extractTopics([m.uniqueId], {
      apiKey: "k",
      fetchFn,
    });
    expect(result.skippedReasons.get(m.uniqueId)).toBe("link-declined");
    expect(server.rows.get(m.uniqueId)!.memory.topics).toBeUndefined();
    expect(server.rows.get(m.uniqueId)!.memory.topics_extracted_at).toBeUndefined();
    expect((await store.topicMaintenance.getTopicBacklog()).pending.map((p) => p.uniqueId)).toEqual(
      [m.uniqueId]
    );
  });

  it("reports a row it cannot decrypt as unreadable", async () => {
    const { store, server } = await remoteStore();
    const foreign = await deriveMemoryKeyRing(`0x${"d4".repeat(65)}`);
    server.rows.set("foreign", {
      memory: {
        memory_id: "foreign",
        content: await memoryCipher(foreign).encrypt("Unreadable"),
        scope: "private",
        created_at: 1,
        updated_at: 1,
        is_deleted: false,
      },
      version: 1,
      server_updated_at: new Date().toISOString(),
    });
    const fetchFn = vi.fn() as unknown as typeof fetch;

    expect((await store.topicMaintenance.getTopicBacklog()).pending.map((p) => p.uniqueId)).toEqual(
      ["foreign"]
    );
    const result = await store.topicMaintenance.extractTopics(["foreign", "missing"], {
      apiKey: "k",
      fetchFn,
    });
    expect(Object.fromEntries(result.skippedReasons)).toEqual({
      foreign: "unreadable",
      missing: "not-found",
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("notifies subscribers for extracted topics but not for a bare stamp", async () => {
    const { store } = await remoteStore();
    const hike = await store.create({ content: "Hikes Mt Hood", embedding: axis(0) });
    const onChange = vi.fn();
    const unsubscribe = store.subscribe(onChange, { topics: true });
    try {
      await store.topicMaintenance.stampTopicsExtracted([hike.uniqueId], Date.now());
      expect(onChange).not.toHaveBeenCalled();

      await store.topicMaintenance.extractTopics([hike.uniqueId], {
        apiKey: "k",
        fetchFn: fakeTopicLlm({ "Hikes Mt Hood": [{ name: "Mt Hood", kind: "place" }] }),
      });
      expect(onChange).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });
  it("guards automatic topic links against manual curation and cancelled extraction", async () => {
    const { store } = await remoteStore();
    const memory = await store.create({ content: "Hikes Mt Hood", embedding: axis(0) });
    await store.setTopics(memory.uniqueId, ["Chosen topic"]);
    expect(
      await store.addTopics(memory.uniqueId, ["Mt Hood"], {
        unlessUserManaged: true,
      })
    ).toEqual([]);
    expect((await store.get(memory.uniqueId))?.topics?.map((topic) => topic.name)).toEqual([
      "Chosen topic",
    ]);
    await expect(
      store.addTopics(memory.uniqueId, ["Late topic"], {
        canWrite: () => Promise.resolve(false),
      })
    ).rejects.toThrow("no longer eligible");
    const controller = new AbortController();
    controller.abort();
    await expect(
      store.addTopics(memory.uniqueId, ["Cancelled topic"], {
        signal: controller.signal,
      })
    ).rejects.toThrow();
    expect((await store.get(memory.uniqueId))?.topics?.map((topic) => topic.name)).toEqual([
      "Chosen topic",
    ]);
  });

  it("notifies when extraction drops a topic added during the LLM call", async () => {
    const { store } = await remoteStore();
    const hike = await store.create({ content: "Hikes Mt Hood", embedding: axis(0) });
    await store.addTopics(hike.uniqueId, [{ name: "Mt Hood", kind: "place" }]);
    const onChange = vi.fn();
    const unsubscribe = store.subscribe(onChange, { topics: true });
    const llm = fakeTopicLlm({ "Hikes Mt Hood": [{ name: "Mt Hood", kind: "place" }] });
    const fetchFn = vi.fn(async (url: unknown, init?: RequestInit) => {
      await store.addTopics(hike.uniqueId, ["Oregon"]);
      onChange.mockClear();
      return llm(url as string, init);
    }) as unknown as typeof fetch;
    try {
      await store.topicMaintenance.extractTopics([hike.uniqueId], { apiKey: "k", fetchFn });

      expect(await store.topicsByMemories([hike.uniqueId])).toEqual(
        new Map([[hike.uniqueId, new Set(["mt hood"])]])
      );
      expect(onChange).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });

  it("sees an edit made after extracting with a clock behind the row's", async () => {
    const { store, server } = await remoteStore();
    const hike = await store.create({ content: "Hikes Mt Hood", embedding: axis(0) });
    server.rows.get(hike.uniqueId)!.memory.updated_at = Date.now() + 60_000;
    await store.topicMaintenance.extractTopics([hike.uniqueId], {
      apiKey: "k",
      fetchFn: fakeTopicLlm({ "Hikes Mt Hood": [{ name: "Mt Hood", kind: "place" }] }),
    });
    expect((await store.topicMaintenance.getTopicBacklog()).pending).toEqual([]);
    await store.update(hike.uniqueId, { content: "Hikes Mt Rainier", embedding: axis(0) });
    expect((await store.topicMaintenance.getTopicBacklog()).pending).toEqual([
      { uniqueId: hike.uniqueId },
    ]);
  });

  it("keeps earlier slices' writes when a later slice cannot be re-read", async () => {
    const { store, server } = await remoteStore();
    const notes = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`Note ${i}`, []]));
    const ids: string[] = [];
    for (const content of Object.keys(notes))
      ids.push((await store.create({ content, embedding: axis(0) })).uniqueId);
    const last = [...ids].sort().at(-1)!;
    const handle = server.fetch.getMockImplementation()!;
    server.fetch.mockImplementation(async (input, init) => {
      const body = init?.body ? parseBody<{ memory_ids?: string[] }>(init.body) : {};
      return requestUrl(input).endsWith("/memories/query") &&
        body.memory_ids?.length === 1 &&
        body.memory_ids[0] === last
        ? new Response(JSON.stringify({ detail: "boom" }), { status: 500 })
        : handle(input, init);
    });
    const warn = vi.spyOn(getLogger(), "warn");
    try {
      const result = await store.topicMaintenance.extractTopics(ids, {
        apiKey: "k",
        fetchFn: fakeTopicLlm(notes),
      });
      expect(result.stampedIds).toHaveLength(50);
      expect(Object.fromEntries(result.skippedReasons)).toEqual({ [last]: "link-failed" });
      expect(await store.topicMaintenance.stampTopicsExtracted(ids, Date.now())).toHaveLength(50);
    } finally {
      warn.mockRestore();
    }
  });

  it("does not notify when a memory with no topics extracts none", async () => {
    const { store } = await remoteStore();
    const tea = await store.create({ content: "Drinks tea", embedding: axis(0) });
    const onChange = vi.fn();
    const unsubscribe = store.subscribe(onChange, { topics: true });
    try {
      const result = await store.topicMaintenance.extractTopics([tea.uniqueId], {
        apiKey: "k",
        fetchFn: fakeTopicLlm({ "Drinks tea": [] }),
      });
      expect(result.stampedIds).toEqual([tea.uniqueId]);
      expect(onChange).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it("stamps no earlier than the row's update time when this clock runs behind", async () => {
    const { store } = await remoteStore();
    const hike = await store.create({ content: "Hikes Mt Hood", embedding: axis(0) });
    await store.topicMaintenance.extractTopics([hike.uniqueId], {
      apiKey: "k",
      fetchFn: fakeTopicLlm({ "Hikes Mt Hood": [{ name: "Mt Hood", kind: "place" }] }),
      now: Date.now() - 60_000,
    });
    expect((await store.topicMaintenance.getTopicBacklog()).pending).toEqual([]);
  });

  it("declines when the user curates topics during the LLM call", async () => {
    const { store } = await remoteStore();
    const hike = await store.create({ content: "Hikes Mt Hood", embedding: axis(0) });
    const llm = fakeTopicLlm({ "Hikes Mt Hood": [{ name: "Mt Hood", kind: "place" }] });
    const fetchFn = vi.fn(async (url: unknown, init?: RequestInit) => {
      await store.setTopics(hike.uniqueId, ["Oregon"]);
      return llm(url as string, init);
    }) as unknown as typeof fetch;
    const result = await store.topicMaintenance.extractTopics([hike.uniqueId], {
      apiKey: "k",
      fetchFn,
    });
    expect(result.skippedReasons.get(hike.uniqueId)).toBe("link-declined");
    expect(await store.topicsByMemories([hike.uniqueId])).toEqual(
      new Map([[hike.uniqueId, new Set(["oregon"])]])
    );
  });

  it("declines when the memory is deleted during the LLM call", async () => {
    const { store, server } = await remoteStore();
    const hike = await store.create({ content: "Hikes Mt Hood", embedding: axis(0) });
    const llm = fakeTopicLlm({ "Hikes Mt Hood": [{ name: "Mt Hood", kind: "place" }] });
    const fetchFn = vi.fn(async (url: unknown, init?: RequestInit) => {
      await store.delete(hike.uniqueId);
      return llm(url as string, init);
    }) as unknown as typeof fetch;
    const result = await store.topicMaintenance.extractTopics([hike.uniqueId], {
      apiKey: "k",
      fetchFn,
    });
    expect(result.skippedReasons.get(hike.uniqueId)).toBe("link-declined");
    expect(server.rows.get(hike.uniqueId)!.memory.topics_extracted_at).toBeUndefined();
  });

  it("stamps the rest when one memory cannot be decrypted", async () => {
    const { store, server } = await remoteStore();
    const readable = await store.create({ content: "Readable" });
    const foreign = await deriveMemoryKeyRing(`0x${"d4".repeat(65)}`);
    server.rows.set("foreign", {
      memory: {
        memory_id: "foreign",
        content: await memoryCipher(foreign).encrypt("Unreadable"),
        scope: "private",
        created_at: 1,
        updated_at: 1,
        is_deleted: false,
      },
      version: 1,
      server_updated_at: new Date().toISOString(),
    });
    const warn = vi.spyOn(getLogger(), "warn");
    try {
      expect(
        await store.topicMaintenance.stampTopicsExtracted(
          ["foreign", readable.uniqueId],
          Date.now()
        )
      ).toEqual([readable.uniqueId]);
    } finally {
      warn.mockRestore();
    }
  });

  it("refuses to supersede a profile memory", async () => {
    const { store, server } = await remoteStore();
    const profile = await store.create({ content: "Works as a nurse" });
    server.rows.get(profile.uniqueId)!.memory.kind = "occupation";
    const next = await store.create({ content: "Works as a doctor" });
    expect(await store.supersede(profile.uniqueId, next.uniqueId)).toBe(false);
  });

  it("skips rows it cannot decrypt instead of failing the whole list", async () => {
    const { store, server, keys } = await remoteStore();
    const readable = await store.create({ content: "Readable" });
    const foreign = await deriveMemoryKeyRing(`0x${"d4".repeat(65)}`);
    server.rows.set("foreign", {
      memory: {
        memory_id: "foreign",
        content: await memoryCipher(foreign).encrypt("Unreadable"),
        scope: "private",
        created_at: 1,
        updated_at: 1,
        is_deleted: false,
      },
      version: 1,
      server_updated_at: new Date().toISOString(),
    });
    const warn = vi.spyOn(getLogger(), "warn");
    try {
      expect((await store.list()).map((m) => m.uniqueId)).toEqual([readable.uniqueId]);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
    expect(keys.keyId).not.toBe(foreign.keyId);
  });

  it("splits scope and fact type filters above nearby's limit of 20", async () => {
    const { store, server } = await remoteStore();
    const scopes = Array.from({ length: 21 }, (_, i) => `scope-${i}`);
    const factTypes = ["identity", ...Array.from({ length: 19 }, (_, i) => `type-${i}`), "plan"];
    const last = await store.create({
      content: "Last",
      scope: "scope-20",
      factType: "plan",
      embedding: axis(0),
    });
    const first = await store.create({
      content: "First",
      scope: "scope-0",
      factType: "identity",
      embedding: axis(0),
    });
    await store.create({
      content: "Elsewhere",
      scope: "other",
      factType: "identity",
      embedding: axis(0),
    });
    server.fetch.mockClear();

    expect((await store.list({ scopes, factTypes })).map((m) => m.uniqueId)).toEqual([
      first.uniqueId,
      last.uniqueId,
    ]);
    const bodies = server.fetch.mock.calls
      .filter(([input]) => requestUrl(input).endsWith("/memories/query"))
      .map(([, init]) => parseBody<Record<string, string[]>>(init!.body));
    expect(bodies).toHaveLength(4);
    expect(bodies.every((b) => b.scopes.length <= 20 && b.fact_types.length <= 20)).toBe(true);
  });

  it("retries a changed row it could not decrypt on the next poll", async () => {
    const ring = await deriveMemoryKeyRing(`0x${"f6".repeat(65)}`);
    const shared = fakeNearby(ring.keyId);
    const { store: laptop } = await remoteStore(shared, ring);
    const seeded = await laptop.create({ content: "Lives in Porto", embedding: axis(0) });
    const cipher = memoryCipher(ring);
    let unreadable = false;
    const persistence = await createRemoteMemoryPersistence({
      baseUrl: "https://nearby.test",
      getToken: () => Promise.resolve("token"),
      keyId: ring.keyId,
      encrypt: cipher.encrypt,
      decrypt: async (value) => (unreadable ? value : cipher.decrypt(value)),
      hashTopic: cipher.hashTopic,
      fetch: shared.fetch as unknown as typeof globalThis.fetch,
    });
    const phone = createRemoteMemoryStore({
      persistence,
      embeddingOptions: { apiKey: "test-key" },
      graphRanking: () => Promise.resolve([]),
      temporalRanking: () => Promise.resolve([]),
      pollIntervalMs: 20,
    });
    const onChange = vi.fn();
    const warn = vi.spyOn(getLogger(), "warn");
    const unsubscribe = phone.subscribe(onChange);
    try {
      await new Promise((resolve) => setTimeout(resolve, 40));
      unreadable = true;
      await laptop.update(seeded.uniqueId, { content: "Lives in Lisbon", embedding: axis(1) });
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(onChange).not.toHaveBeenCalled();
      unreadable = false;
      await vi.waitFor(() => expect(onChange).toHaveBeenCalled());
    } finally {
      unsubscribe();
      warn.mockRestore();
    }
  });

  it("keeps a committed write and later subscribers when one subscriber throws", async () => {
    const { store } = await remoteStore(undefined, undefined, 0);
    const after = vi.fn();
    const warn = vi.spyOn(getLogger(), "warn");
    const stopThrowing = store.subscribe(() => {
      throw new Error("render failed");
    });
    const stopAfter = store.subscribe(after);
    try {
      const m = await store.create({ content: "Drinks tea", embedding: axis(0) });
      expect(after).toHaveBeenCalledTimes(1);
      expect(await store.get(m.uniqueId)).not.toBeNull();
    } finally {
      stopThrowing();
      stopAfter();
      warn.mockRestore();
    }
  });

  it("notifies only for retain results that wrote a row", async () => {
    const { store } = await remoteStore(undefined, undefined, 0);
    const created = await store.retain("Dog is named Mochi");
    await store.delete(created.memoryId);
    const onChange = vi.fn();
    const onMembership = vi.fn();
    const stop = store.subscribe(onChange);
    const stopMembership = store.subscribe(onMembership, { includeDeleted: true });
    try {
      const suppressed = await store.retain("Dog is named Mochi", { respectTombstones: true });
      expect(suppressed.action).toBe("suppressed");
      expect(onChange).not.toHaveBeenCalled();
      await store.retain("Works at Anuma as an engineer");
      expect(onMembership).toHaveBeenCalledTimes(1);
    } finally {
      stop();
      stopMembership();
    }
  });

  it("lists and announces deleted memories that nearby stores without content", async () => {
    const keys = await deriveMemoryKeyRing(`0x${"c3".repeat(65)}`);
    const server = fakeNearby(keys.keyId, { scrubTombstones: true });
    const { store } = await remoteStore(server, keys, 20);
    const [deleted, removed, kept] = await store.createMany([
      { content: "Lives in Porto", embedding: axis(0) },
      { content: "Plays cello", embedding: axis(1) },
      { content: "Likes tea", embedding: axis(2) },
    ]);
    await store.setTopics(deleted.uniqueId, [{ name: "Porto" }]);
    expect(await store.delete(deleted.uniqueId)).toBe(true);
    expect(server.rows.get(deleted.uniqueId)!.memory).toMatchObject({
      content: "",
      is_deleted: true,
      embedding: expect.any(Array) as unknown[],
    });
    expect(server.rows.get(deleted.uniqueId)!.memory).not.toHaveProperty("topics");

    const onMembership = vi.fn();
    const stop = store.subscribe(onMembership, { includeDeleted: true });
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      onMembership.mockClear();
      server.touch(removed.uniqueId, { content: "", is_deleted: true });
      await vi.waitFor(() => expect(onMembership).toHaveBeenCalled());
    } finally {
      stop();
    }

    expect((await store.list()).map((m) => m.uniqueId)).toEqual([kept.uniqueId]);
    expect(await store.get(deleted.uniqueId)).toBeNull();
    const all = await store.list({ includeDeleted: true });
    expect(
      all
        .filter((m) => m.isDeleted)
        .map(({ uniqueId, content, topics }) => ({ uniqueId, content, topics }))
        .sort((a, b) => a.uniqueId.localeCompare(b.uniqueId))
    ).toEqual(
      [deleted.uniqueId, removed.uniqueId]
        .sort()
        .map((uniqueId) => ({ uniqueId, content: "", topics: null }))
    );
  });

  it("releases subscription records and memory rows while subscribers remain active", async () => {
    setFlagsFromString("--expose-gc");
    const collect = runInNewContext("gc") as () => void;
    setFlagsFromString("--no-expose-gc");
    const { store, server, persistence } = await remoteStore(undefined, undefined, 20);
    const memories = await store.createMany(
      Array.from({ length: 205 }, (_, i) => ({
        content: `Fact ${i}: ${"private content ".repeat(1000)}`,
        embedding: axis(0),
      }))
    );
    server.touch(memories[0].uniqueId, { is_deleted: true });
    server.touch(memories[1].uniqueId, { archived_at: Date.now() });
    server.touch(memories[2].uniqueId, { trust_tier: "quarantined" });
    server.touch(memories[3].uniqueId, { superseded_by: memories[4].uniqueId });
    const records: WeakRef<RemoteMemoryRecord>[] = [];
    const rows: WeakRef<RemoteMemoryRecord["memory"]>[] = [];
    const observe = (record: RemoteMemoryRecord) => {
      records.push(new WeakRef(record));
      rows.push(new WeakRef(record.memory));
    };
    const query = persistence.query.bind(persistence);
    persistence.query = async (options) => {
      const page = await query(options);
      page.items.forEach(observe);
      return page;
    };
    const put = persistence.put.bind(persistence);
    persistence.put = async (...args) => {
      const saved = await put(...args);
      observe(saved);
      return saved;
    };
    const stop = store.subscribe(vi.fn());
    const stopMembership = store.subscribe(vi.fn(), { includeDeleted: true });
    try {
      await vi.waitFor(() => expect(records).toHaveLength(205));
      await store.update(memories[4].uniqueId, { content: "Updated fact", embedding: axis(1) });
      await store.delete(memories[5].uniqueId);
      server.touch(memories[6].uniqueId, { is_deleted: true });
      await vi.waitFor(() => expect(records.length).toBeGreaterThanOrEqual(210));
      await new Promise((resolve) => setTimeout(resolve, 40));
      collect();
      expect(records.filter((record) => record.deref() !== undefined)).toHaveLength(0);
      expect(rows.filter((row) => row.deref() !== undefined)).toHaveLength(0);
    } finally {
      stop();
      stopMembership();
    }
  });

  it("shares one poll across subscribers and does not re-announce its own writes", async () => {
    const { store, server } = await remoteStore(undefined, undefined, 20);
    await store.create({ content: "Seed", embedding: axis(0) });
    server.fetch.mockClear();
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = store.subscribe(first);
    const stopSecond = store.subscribe(second, { embeddings: true });
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const baselines = server.fetch.mock.calls.filter(([input, init]) => {
        if (!requestUrl(input).endsWith("/memories/query")) return false;
        const body = parseBody(init!.body);
        return body.order === "changed" && body.cursor === undefined;
      });
      expect(baselines).toHaveLength(1);
      await store.create({ content: "Mine", embedding: axis(1) });
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledTimes(1);
    } finally {
      stopFirst();
      stopSecond();
    }
  });

  it("delivers memory changes and advances the cursor while the topic catalog fails", async () => {
    const ring = await deriveMemoryKeyRing(`0x${"e5".repeat(65)}`);
    const shared = fakeNearby(ring.keyId);
    const { store: laptop } = await remoteStore(shared, ring);
    const seeded = await laptop.create({ content: "Lives in Porto", embedding: axis(0) });
    await laptop.createTopic!("coffee");
    const { store: phone } = await remoteStore(shared, ring, 20);
    let failCatalog = false;
    const original = shared.fetch.getMockImplementation()!;
    shared.fetch.mockImplementation(async (input, init) => {
      if (failCatalog && requestUrl(input).includes("/topics?"))
        return new Response(JSON.stringify({ detail: "unavailable" }), { status: 500 });
      return original(input, init);
    });
    const polls = () =>
      shared.fetch.mock.calls
        .filter(([input]) => requestUrl(input).endsWith("/memories/query"))
        .map(([, init]) => parseBody(init!.body));
    const onChange = vi.fn();
    const onTopics = vi.fn();
    const stopChange = phone.subscribe(onChange);
    const stopTopics = phone.subscribe(onTopics, { topics: true });
    const warn = vi.spyOn(getLogger(), "warn");
    try {
      await vi.waitFor(() => expect(polls().some((p) => p.cursor !== undefined)).toBe(true));
      failCatalog = true;
      await laptop.update(seeded.uniqueId, { content: "Lives in Lisbon", embedding: axis(1) });
      const gardening = await catalogEntry(ring, "gardening", {
        version: 1,
        is_deleted: false,
        server_updated_at: new Date().toISOString(),
      });
      shared.catalog.set(gardening.name_hash, gardening);
      await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
      expect(onTopics).toHaveBeenCalledTimes(1);
      const updated = shared.rows.get(seeded.uniqueId)!;
      const cursor = JSON.stringify({ order: "changed", at: [updated.seq, seeded.uniqueId] });
      await vi.waitFor(() => expect(polls().some((p) => p.cursor === cursor)).toBe(true));

      failCatalog = false;
      await vi.waitFor(() => expect(onTopics).toHaveBeenCalledTimes(2));
      expect(onChange).toHaveBeenCalledTimes(1);
    } finally {
      stopChange();
      stopTopics();
      warn.mockRestore();
    }
  });

  it("surfaces a concurrent edit as a version conflict", async () => {
    const { store, server } = await remoteStore();
    const m = await store.create({ content: "Drinks coffee", embedding: axis(0) });
    const original = server.fetch.getMockImplementation()!;
    server.fetch.mockImplementationOnce(async (input, init) => {
      const response = await original(input, init);
      server.rows.get(m.uniqueId)!.version++;
      return response;
    });
    await expect(
      store.update(m.uniqueId, { content: "Drinks tea", embedding: axis(1) })
    ).rejects.toMatchObject({ code: "version_conflict" });
  });

  it.each([true, false])(
    "notifies subscribers when only twin opt-in changes to %s on another device",
    async (twinOptIn) => {
      const { store: laptop, server, keys } = await remoteStore();
      const memory = await laptop.create({ content: "Plays chess", embedding: axis(0) });
      const published = await laptop.setVisibility(memory.uniqueId, "public", {
        twinOptIn: !twinOptIn,
      });
      const { store: phone } = await remoteStore(server, keys, 20);
      const onChange = vi.fn();
      const unsubscribe = phone.subscribe(onChange);
      try {
        await vi.waitFor(() =>
          expect(
            server.fetch.mock.calls.some(
              ([input, init]) =>
                requestUrl(input).endsWith("/memories/query") &&
                parseBody(init!.body).cursor !== undefined
            )
          ).toBe(true)
        );
        expect(onChange).not.toHaveBeenCalled();
        const expected = {
          visibility: "public",
          twinOptIn,
          updatedAt: memory.updatedAt,
          publishedAt: published?.publishedAt,
        };
        expect(await laptop.setVisibility(memory.uniqueId, "public", { twinOptIn })).toMatchObject(
          expected
        );
        await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
        expect(await phone.get(memory.uniqueId)).toMatchObject(expected);
      } finally {
        unsubscribe();
      }
    }
  );

  it("polls nearby so a subscriber sees another device's write", async () => {
    const ring = await deriveMemoryKeyRing(`0x${"e5".repeat(65)}`);
    const shared = fakeNearby(ring.keyId);
    const { store: phone } = await remoteStore(shared, ring, 20);
    const { store: laptop } = await remoteStore(shared, ring);
    const onChange = vi.fn();
    const unsubscribe = phone.subscribe(onChange);
    try {
      await new Promise((resolve) => setTimeout(resolve, 40));
      await laptop.create({ content: "Moved to Lisbon", embedding: axis(2) });
      await vi.waitFor(() => expect(onChange).toHaveBeenCalled());
    } finally {
      unsubscribe();
    }
  });

  it("still reports another device's new memory after this device stamps it", async () => {
    const ring = await deriveMemoryKeyRing(`0x${"e5".repeat(65)}`);
    const shared = fakeNearby(ring.keyId);
    const { store: phone } = await remoteStore(shared, ring, 300);
    const { store: laptop } = await remoteStore(shared, ring);
    const onChange = vi.fn();
    const unsubscribe = phone.subscribe(onChange);
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const hike = await laptop.create({ content: "Hikes Mt Hood", embedding: axis(0) });
      await phone.topicMaintenance.stampTopicsExtracted([hike.uniqueId], Date.now());
      expect(onChange).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(onChange).toHaveBeenCalled(), { timeout: 1000 });
    } finally {
      unsubscribe();
    }
  });

  it("still reports another device's change after this device stamps the same memory", async () => {
    const ring = await deriveMemoryKeyRing(`0x${"e5".repeat(65)}`);
    const shared = fakeNearby(ring.keyId);
    const { store: phone } = await remoteStore(shared, ring, 300);
    const { store: laptop } = await remoteStore(shared, ring);
    const hike = await phone.create({ content: "Hikes Mt Hood", embedding: axis(0) });
    const onChange = vi.fn();
    const unsubscribe = phone.subscribe(onChange);
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      await laptop.archive(hike.uniqueId);
      await phone.topicMaintenance.stampTopicsExtracted([hike.uniqueId], Date.now());
      expect(onChange).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(onChange).toHaveBeenCalled(), { timeout: 1000 });
    } finally {
      unsubscribe();
    }
  });
});

function inEventWindow(m: Record<string, unknown>, window: { start: number; end: number }) {
  const start = m.event_time_start as number | null | undefined;
  const end = m.event_time_end as number | null | undefined;
  if (start === undefined || start === null || start >= window.end) return false;
  if (m.event_time_kind === "ongoing")
    return end === undefined || end === null || end >= window.start;
  if (m.event_time_kind === "range") return (end ?? start) >= window.start;
  return start >= window.start;
}

describe("default recall lanes", () => {
  async function lanes() {
    const keys = await deriveMemoryKeyRing(`0x${"c3".repeat(65)}`);
    const server = fakeNearby(keys.keyId);
    const cipher = memoryCipher(keys);
    const decrypt = vi.fn(cipher.decrypt);
    const queried: Record<string, unknown>[] = [];
    const fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (requestUrl(url).endsWith("/memories/query") || requestUrl(url).endsWith("/temporal"))
        queried.push(parseBody(init?.body));
      return server.fetch(url as never, init as never);
    });
    const persistence = await createRemoteMemoryPersistence({
      baseUrl: "https://nearby.test",
      getToken: () => Promise.resolve("token"),
      keyId: keys.keyId,
      encrypt: cipher.encrypt,
      decrypt,
      hashTopic: cipher.hashTopic,
      fetch: fetch as unknown as typeof globalThis.fetch,
    });
    const store = createRemoteMemoryStore({
      persistence,
      embeddingOptions: { apiKey: "test-key" },
    });
    return { store, server, decrypt, queried, keys };
  }
  async function laneStore() {
    return (await lanes()).store;
  }

  it("reads topics as metadata, without decrypting any memory", async () => {
    const { store, decrypt } = await lanes();
    const m = await store.create({ content: "Ships the Acme app" });
    await store.addTopics(m.uniqueId, ["Acme"]);
    decrypt.mockClear();

    expect(await store.factSource.graphRanking("How is Acme going?", false, {})).toEqual([
      m.uniqueId,
    ]);
    expect(decrypt).not.toHaveBeenCalled();
  });

  it("reads a bounded number of rows for a common topic", async () => {
    const { store, server, queried, keys } = await lanes();
    const topics = await topicCodec(keys).encodeTopics(
      JSON.stringify([{ name: "Acme", source: "auto" }])
    );
    for (let i = 0; i < 300; i++)
      server.rows.set(`acme-${i}`, {
        memory: {
          memory_id: `acme-${i}`,
          content: "enc:v3:00",
          scope: "private",
          created_at: 1000 + i,
          updated_at: 1000 + i,
          is_deleted: false,
          topics,
        },
        version: 1,
        server_updated_at: "2026-01-01T00:00:00Z",
        seq: i,
      });

    const ranked = await store.factSource.graphRanking("How is Acme going?", false, {});

    expect(ranked).toHaveLength(64);
    const requested = queried.reduce((sum, body) => sum + (body.limit as number), 0);
    expect(requested).toBeLessThanOrEqual(256);
  });

  it("ranks only memories inside the recall's scope", async () => {
    const store = await laneStore();
    const mine = await store.create({ content: "Acme standup", scope: "private" });
    const shared = await store.create({ content: "Acme launch", scope: "shared" });
    await store.addTopics(mine.uniqueId, ["Acme"]);
    await store.addTopics(shared.uniqueId, ["Acme"]);

    expect(
      await store.factSource.graphRanking("How is Acme going?", false, { scopes: ["private"] })
    ).toEqual([mine.uniqueId]);
  });

  it("ranks topic matches across large memory-id filters without duplicate ids", async () => {
    const { store, queried, decrypt } = await lanes();
    const first = await store.create({ content: "Acme standup", factType: "preference" });
    const last = await store.create({ content: "Acme and Priya", factType: "preference" });
    const shared = await store.create({
      content: "Shared Acme fact",
      scope: "shared",
      factType: "preference",
    });
    const otherType = await store.create({ content: "Other Acme fact", factType: "identity" });
    const unreviewed = await store.create({ content: "Unreviewed Acme fact" });
    for (const memory of [first, shared, otherType, unreviewed])
      await store.addTopics(memory.uniqueId, ["Acme"]);
    await store.addTopics(last.uniqueId, ["Acme", "Priya"]);
    const ids = Array.from({ length: 2001 }, (_, i) => `memory-${i}`);
    ids[0] = first.uniqueId;
    ids[1000] = shared.uniqueId;
    ids[1001] = otherType.uniqueId;
    ids[2000] = last.uniqueId;
    queried.length = 0;
    decrypt.mockClear();

    expect(
      await store.factSource.graphRanking("What did Priya say about Acme?", false, {
        memoryIds: [...ids, first.uniqueId],
        scopes: ["private"],
        factTypes: ["preference"],
      })
    ).toEqual([last.uniqueId, first.uniqueId]);

    expect(queried).toHaveLength(3);
    expect(queried.flatMap((body) => body.memory_ids as string[])).toEqual(ids);
    for (const body of queried) {
      expect((body.memory_ids as string[]).length).toBeLessThanOrEqual(1000);
      expect(body).toMatchObject({ scopes: ["private"], fact_types: ["preference"] });
    }
    expect(decrypt).not.toHaveBeenCalled();
    queried.length = 0;
    expect(
      await store.factSource.graphRanking("How is Acme going?", false, { memoryIds: [] })
    ).toEqual([]);
    expect(queried).toHaveLength(0);
  });

  it("ranks memories by how many query entities their topics name", async () => {
    const store = await laneStore();
    const both = await store.create({ content: "Ships the Acme app with Priya" });
    const one = await store.create({ content: "Acme standup is at nine" });
    const none = await store.create({ content: "Likes green tea" });
    await store.addTopics(both.uniqueId, ["Acme", "Priya"]);
    await store.addTopics(one.uniqueId, ["Acme"]);
    await store.addTopics(none.uniqueId, ["Tea"]);

    expect(
      await store.factSource.graphRanking("What did Priya say about Acme?", false, {})
    ).toEqual([both.uniqueId, one.uniqueId]);
    expect(await store.factSource.graphRanking("what did she say", false, {})).toEqual([]);
  });

  const NOW = Date.UTC(2026, 9, 15, 12);
  const day = 24 * 60 * 60 * 1000;
  function eventRow(id: string, event: Record<string, unknown>, i = 0) {
    return {
      memory: {
        memory_id: id,
        content: "enc:v3:00",
        scope: "private",
        created_at: 1000 + i,
        updated_at: 1000 + i,
        is_deleted: false,
        ...event,
      },
      version: 1,
      server_updated_at: "2026-01-01T00:00:00Z",
      seq: i,
    };
  }

  it("ranks memories by how much of the query's time window their event covers", async () => {
    const { store, server, queried, decrypt } = await lanes();
    const window = parseQueryTimeWindow("What did I do yesterday?", NOW)!;
    const rows: Array<[string, Record<string, unknown>]> = [
      ["dinner", { event_time_start: window.start + 3_600_000, event_time_kind: "point" }],
      [
        "trip",
        {
          event_time_start: window.start - day,
          event_time_end: window.start + day / 2,
          event_time_kind: "range",
        },
      ],
      ["job", { event_time_start: window.start - 30 * day, event_time_kind: "ongoing" }],
      ["older", { event_time_start: window.start - 3 * day, event_time_kind: "point" }],
      ["undated", {}],
    ];
    rows.forEach(([id, event], i) => server.rows.set(id, eventRow(id, event, i)));
    decrypt.mockClear();

    const ranked = await store.factSource.temporalRanking("What did I do yesterday?", NOW);
    expect(ranked).toHaveLength(3);
    expect(ranked.slice(0, 2).sort()).toEqual(["dinner", "job"]);
    expect(ranked[2]).toBe("trip");
    expect(queried.at(-1)).toMatchObject({
      start: window.start,
      end: window.end,
      limit: 100,
    });
    expect(decrypt).not.toHaveBeenCalled();
  });

  it("asks nearby nothing for a query with no time phrase", async () => {
    const { store, queried } = await lanes();
    expect(await store.factSource.temporalRanking("What does Priya like?", NOW)).toEqual([]);
    expect(queried).toEqual([]);
  });

  it("finds an older best match beyond 256 rows without downloading the window", async () => {
    const { store, server, queried } = await lanes();
    const window = parseQueryTimeWindow("What did I do yesterday?", NOW)!;
    for (let i = 0; i < 300; i++)
      server.rows.set(
        `e-${i}`,
        eventRow(
          `e-${i}`,
          {
            event_time_start: window.start - day,
            event_time_end: window.start + day / 2,
            event_time_kind: "range",
          },
          i
        )
      );

    server.rows.set(
      "old-best",
      eventRow("old-best", { event_time_start: window.start + 1, event_time_kind: "point" }, -1)
    );
    const ranked = await store.factSource.temporalRanking("What did I do yesterday?", NOW);

    expect(ranked).toHaveLength(100);
    expect(ranked[0]).toBe("old-best");
    expect(queried).toEqual([{ start: window.start, end: window.end, limit: 100 }]);
  });
});

describe("one-request fact lane", () => {
  const NOW = Date.UTC(2026, 9, 15, 12);
  const day = 24 * 60 * 60 * 1000;

  let fixture: ReturnType<typeof seed> | undefined;
  const seeded = () => (fixture ??= seed());
  async function seed() {
    const keys = await deriveMemoryKeyRing(`0x${"e5".repeat(65)}`);
    const cipher = memoryCipher(keys);
    const codec = topicCodec(keys);
    const yesterday = parseQueryTimeWindow("yesterday", NOW)!;
    const rows: Stored[] = [];
    const add = async (
      id: string,
      text: string,
      i: number,
      topics: string[],
      extra: Record<string, unknown> = {}
    ) =>
      rows.push({
        memory: {
          memory_id: id,
          content: await cipher.encrypt(text),
          scope: "private",
          created_at: 1000 + i,
          updated_at: 1000 + i,
          is_deleted: false,
          embedding: await generateEmbedding(text, { apiKey: "test-key" }),
          ...(topics.length && {
            topics: await codec.encodeTopics(
              JSON.stringify(topics.map((name) => ({ name, source: "auto" })))
            ),
          }),
          ...extra,
        },
        version: 1,
        server_updated_at: "2026-01-01T00:00:00Z",
        seq: i,
      });
    for (let i = 0; i < 260; i++)
      await add(
        `acme-${i}`,
        `Acme weekly note ${i} about the launch`,
        i,
        i % 10 === 0 ? ["Acme", "Priya"] : ["Acme"],
        i % 7 === 0 ? { scope: "shared" } : {}
      );
    await add("old-acme-priya", "Priya reviewed the Acme launch plan", -900, ["Acme", "Priya"]);
    await add("dinner", "Had dinner with Priya", 300, ["Priya"], {
      event_time_start: yesterday.start + 3_600_000,
      event_time_kind: "point",
    });
    await add("trip", "Trip to the Acme office", 301, ["Acme"], {
      event_time_start: yesterday.start - day,
      event_time_end: yesterday.start + day / 2,
      event_time_kind: "range",
    });
    await add("job", "Works at Acme", 302, [], {
      event_time_start: yesterday.start - 30 * day,
      event_time_kind: "ongoing",
    });
    await add("tea", "Likes green tea", 303, ["Tea"]);
    const connect = async (candidateLanes: boolean) => {
      const server = fakeNearby(keys.keyId, { candidateLanes });
      for (const row of rows) server.rows.set(row.memory.memory_id, structuredClone(row));
      const paths: string[] = [];
      const fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
        paths.push(requestUrl(url).replace(/^.*\/api\/private-memories/, ""));
        return server.fetch(url as never, init as never);
      });
      const persistence = await createRemoteMemoryPersistence({
        baseUrl: "https://nearby.test",
        getToken: () => Promise.resolve("token"),
        keyId: keys.keyId,
        ...cipher,
        fetch: fetch as unknown as typeof globalThis.fetch,
      });
      const store = createRemoteMemoryStore({
        persistence,
        embeddingOptions: { apiKey: "test-key" },
      });
      return { store, server, paths, persistence };
    };
    return { connect, rows };
  }

  async function recallWith(
    side: Awaited<ReturnType<Awaited<ReturnType<typeof seeded>>["connect"]>>,
    query: string,
    options: MemoryRecallOptions
  ) {
    side.paths.length = 0;
    let diagnostics: RecallDiagnostics | undefined;
    const result = await side.store.recall(query, {
      limit: 12,
      minScore: 0,
      now: NOW,
      ...options,
      onDiagnostics: (d) => (diagnostics = d),
    });
    return {
      ranked: result.memories.map((m) => [m.id, m.score]),
      graph: diagnostics!.graphLaneCount,
      temporal: diagnostics!.temporalLaneCount,
      degraded: diagnostics!.degraded,
      paths: [...side.paths].sort(),
    };
  }

  it("ranks exactly as the three-request flow with one candidates request", async () => {
    const { connect, rows } = await seeded();
    const before = await connect(false);
    const after = await connect(true);
    expect(before.persistence.supportsCandidateLanes!()).toBe(false);
    expect(after.persistence.supportsCandidateLanes!()).toBe(true);
    const someIds = rows.filter((_, i) => i % 3 === 0).map((row) => row.memory.memory_id);
    const cases: [string, MemoryRecallOptions][] = [
      ["What did Priya say about Acme yesterday?", {}],
      ["How is the Acme launch going?", {}],
      ["What did I do yesterday?", {}],
      ["What did Priya say about Acme yesterday?", { scopes: ["private"] }],
      ["What did Priya say about Acme yesterday?", { memoryIds: someIds }],
      ["What did Priya say about Acme yesterday?", { memoryIds: [] }],
      ["What did Priya say about Acme yesterday?", { subQueries: ["Priya on Acme", "yesterday"] }],
      ["likes green tea", {}],
    ];
    let lanesSeen = 0;
    for (const [query, options] of cases) {
      const old = await recallWith(before, query, options);
      const forcedBefore = before.server.laneForces.length;
      const next = await recallWith(after, query, options);
      expect(next.ranked, `${query} ${JSON.stringify(options)}`).toEqual(old.ranked);
      expect([next.graph, next.temporal]).toEqual([old.graph, old.temporal]);
      expect(next.degraded).toEqual(old.degraded);
      expect(next.paths.filter((path) => path !== "/candidates")).toEqual([]);
      expect(old.paths.filter((path) => path === "/candidates")).toHaveLength(next.paths.length);
      expect(before.server.laneForces).toHaveLength(forcedBefore);
      if (old.graph + old.temporal > 0) {
        lanesSeen++;
        expect(old.paths.length).toBeGreaterThan(next.paths.length);
      }
    }
    expect(lanesSeen).toBeGreaterThanOrEqual(5);
    const old = await recallWith(before, "What did Priya say about Acme yesterday?", {});
    expect(old.paths).toEqual(["/candidates", "/memories/query", "/memories/query", "/temporal"]);
    expect(old.graph).toBe(64);
    expect(old.temporal).toBeGreaterThan(0);
    const next = await recallWith(after, "What did Priya say about Acme yesterday?", {});
    expect(next.paths).toEqual(["/candidates"]);
  }, 30_000);

  it("forces the same ids the device forced", async () => {
    const { connect } = await seeded();
    const before = await connect(false);
    const after = await connect(true);
    const forced: string[][] = [];
    const sent = (side: typeof before) =>
      side.server.fetch.mock.calls
        .filter(([url]) => requestUrl(url).endsWith("/candidates"))
        .map(([, init]) => parseBody(init?.body));
    for (const query of [
      "What did Priya say about Acme yesterday?",
      "How is the Acme launch going?",
      "What did I do yesterday?",
    ]) {
      await recallWith(before, query, {});
      await recallWith(after, query, {});
      forced.push((sent(before).at(-1)!.force_ids as string[]) ?? []);
    }
    expect(after.server.laneForces).toEqual(forced);
    expect(forced.every((ids) => ids.length > 0)).toBe(true);
    for (const body of sent(after)) {
      expect(body.force_ids).toEqual([]);
      expect(JSON.stringify(body.lanes)).not.toMatch(/acme|priya/i);
    }
  });

  it("falls back to the separate lanes when vault stops ranking them", async () => {
    const { connect } = await seeded();
    const before = await connect(false);
    const after = await connect(true);
    const serve = after.server.fetch.getMockImplementation()!;
    after.server.fetch.mockImplementation(async (url, init) =>
      typeof init?.body === "string" && "lanes" in parseBody(init.body)
        ? Response.json({ detail: "unexpected property lanes" }, { status: 422 })
        : serve(url, init)
    );
    const query = "What did Priya say about Acme yesterday?";
    const old = await recallWith(before, query, {});
    const first = await recallWith(after, query, {});
    expect(first.ranked).toEqual(old.ranked);
    expect([first.graph, first.temporal]).toEqual([old.graph, old.temporal]);
    expect(first.paths).toEqual([...old.paths, "/candidates"].sort());
    const second = await recallWith(after, query, {});
    expect(second).toEqual(old);
    expect(after.persistence.supportsCandidateLanes!()).toBe(false);
  });

  it("reports a separate lane that fails after vault stops ranking lanes", async () => {
    const { connect } = await seeded();
    const after = await connect(true);
    const serve = after.server.fetch.getMockImplementation()!;
    after.server.fetch.mockImplementation(async (url, init) => {
      if (typeof init?.body === "string" && "lanes" in parseBody(init.body))
        return Response.json({ detail: "unexpected property lanes" }, { status: 422 });
      if (requestUrl(url).endsWith("/memories/query") || requestUrl(url).endsWith("/temporal"))
        return Response.json({ detail: "unavailable" }, { status: 503 });
      return serve(url, init);
    });
    const result = await recallWith(after, "What did Priya say about Acme yesterday?", {});
    expect(result.degraded).toEqual(
      expect.arrayContaining(["graph-lane-failed", "temporal-lane-failed"])
    );
    expect([result.graph, result.temporal]).toEqual([0, 0]);
  });

  it("keeps the separate lanes where the server cannot rank them", async () => {
    const { connect, rows } = await seeded();
    const after = await connect(true);
    const manyIds = [
      ...rows.map((row) => row.memory.memory_id),
      ...Array.from({ length: 1001 - rows.length }, (_, i) => `missing-${i}`),
    ];
    const letter = (n: number) => String.fromCharCode(97 + n);
    const manyTopics = Array.from(
      { length: 101 },
      (_, i) => `Topic${letter(Math.floor(i / 26))}${letter(i % 26)}`
    ).join(", ");
    for (const [query, options] of [
      ["What did Priya say about Acme yesterday?", { memoryIds: manyIds }],
      [manyTopics, {}],
    ] as [string, MemoryRecallOptions][]) {
      expect(after.store.factSource.searchWithLanes!(query, options)).toBeUndefined();
      const result = await recallWith(after, query, options);
      expect(result.paths).toContain("/memories/query");
    }
    const custom = createRemoteMemoryStore({
      persistence: after.persistence,
      embeddingOptions: { apiKey: "test-key" },
      graphRanking: () => Promise.resolve([]),
    });
    expect(custom.factSource.searchWithLanes).toBeUndefined();
  });
});

describe("repairEmbeddings", () => {
  async function repairStore(shared?: ReturnType<typeof fakeNearby>) {
    const keys = await deriveMemoryKeyRing(`0x${"d4".repeat(65)}`);
    const server = shared ?? fakeNearby(keys.keyId);
    const cipher = memoryCipher(keys);
    const decrypt = vi.fn(cipher.decrypt);
    const persistence = await createRemoteMemoryPersistence({
      baseUrl: "https://nearby.test",
      getToken: () => Promise.resolve("token"),
      keyId: keys.keyId,
      encrypt: cipher.encrypt,
      decrypt,
      hashTopic: cipher.hashTopic,
      fetch: server.fetch as unknown as typeof globalThis.fetch,
    });
    const store = createRemoteMemoryStore({
      persistence,
      embeddingOptions: { apiKey: "test-key" },
      graphRanking: () => Promise.resolve([]),
      temporalRanking: () => Promise.resolve([]),
    });
    let seq = server.rows.size;
    const seed = async (id: string, text: string, extra: Record<string, unknown> = {}) => {
      seq++;
      server.rows.set(id, {
        memory: {
          memory_id: id,
          content: await cipher.encrypt(text),
          scope: "private",
          created_at: 1000 + seq,
          updated_at: 1000 + seq,
          is_deleted: false,
          ...extra,
        },
        version: 1,
        server_updated_at: "2026-01-01T00:00:00Z",
        seq,
      } as unknown as Stored);
    };
    const current = { embedding: axis(3), embedding_model: DEFAULT_API_EMBEDDING_MODEL };
    return { store, server, decrypt, seed, current };
  }

  it("re-embeds rows nearby cannot rank and decrypts only those", async () => {
    const { store, server, decrypt, seed, current } = await repairStore();
    await seed("missing", "Moved to Lisbon");
    await seed("old-model", "Plays cello", { embedding: axis(4), embedding_model: "openai/old" });
    await seed("fine", "Likes tea", current);
    decrypt.mockClear();
    vi.mocked(generateEmbeddings).mockClear();

    await expect(store.repairEmbeddings!()).resolves.toEqual({
      scanned: 3,
      reembedded: 2,
      failed: 0,
      skippedConflict: 0,
    });
    for (const id of ["missing", "old-model"]) {
      const row = server.rows.get(id)!;
      expect(row.memory.embedding_model).toBe(DEFAULT_API_EMBEDDING_MODEL);
      expect((row.memory.embedding as number[]).length).toBe(1536);
      expect(row.memory.updated_at).toBe(id === "missing" ? 1001 : 1002);
    }
    expect(server.rows.get("fine")!.version).toBe(1);
    expect(decrypt).toHaveBeenCalledTimes(2);
    expect(generateEmbeddings).toHaveBeenCalledTimes(1);
    expect([...vi.mocked(generateEmbeddings).mock.calls[0][0]].sort()).toEqual([
      "Moved to Lisbon",
      "Plays cello",
    ]);
  });

  it("repairs healthy rows when the embedder omits another row's vector", async () => {
    const { store, server, seed } = await repairStore();
    await seed("good", "Good");
    await seed("bad", "Bad");
    vi.mocked(generateEmbeddings).mockImplementationOnce((texts) =>
      Promise.resolve(
        texts.map((text) => (text === "Bad" ? [] : (JSON.parse(axis(0)) as number[])))
      )
    );
    await expect(store.repairEmbeddings!()).resolves.toMatchObject({
      reembedded: 1,
      failed: 1,
      skippedConflict: 0,
    });
    expect(server.rows.get("good")!.memory.embedding_model).toBe(DEFAULT_API_EMBEDDING_MODEL);
    expect(server.rows.get("bad")!.memory.embedding).toBeUndefined();
  });

  it("writes more than one repair batch at the server's 50-row limit", async () => {
    const { store, server, seed } = await repairStore();
    for (let i = 0; i < 51; i++) await seed(`row-${i}`, `Fact ${i}`);
    await expect(store.repairEmbeddings!({ maxRows: 51 })).resolves.toMatchObject({
      reembedded: 51,
      failed: 0,
      skippedConflict: 0,
    });
    const writes = server.fetch.mock.calls.filter(([url]) =>
      requestUrl(url).endsWith("/memories/batch")
    );
    expect(
      writes.map(([, init]) => parseBody<{ writes: unknown[] }>(init?.body).writes.length)
    ).toEqual([50, 1]);
    expect([...server.rows.values()].every((row) => row.version === 2)).toBe(true);
  });

  it("repairs unaffected rows after a batch conflict without overwriting the changed row", async () => {
    const { store, server, seed } = await repairStore();
    await seed("raced", "Original");
    await seed("safe", "Unaffected");
    const original = server.fetch.getMockImplementation()!;
    let raced = false;
    server.fetch.mockImplementation(async (...args) => {
      if (requestUrl(args[0]).endsWith("/memories/batch") && !raced) {
        raced = true;
        server.touch("raced", { topics: JSON.stringify([{ name: "edited" }]) });
      }
      return original(...args);
    });
    await expect(store.repairEmbeddings!()).resolves.toMatchObject({
      reembedded: 1,
      failed: 0,
      skippedConflict: 1,
    });
    expect(server.rows.get("raced")!.memory.embedding).toBeUndefined();
    expect(server.rows.get("raced")!.memory.topics).toContain("edited");
    expect(server.rows.get("safe")!.memory.embedding_model).toBe(DEFAULT_API_EMBEDDING_MODEL);
  });

  it.each(["unknown_field", "server-400", "server-422"])(
    "isolates %s validation failures and moves past the rejected row on later runs",
    async (failure) => {
      const { store, server, seed } = await repairStore();
      await seed("older", "Older memory");
      for (let i = 0; i < 49; i++) await seed(`healthy-${i}`, `Healthy memory ${i}`);
      await seed(
        "bad",
        "Rejected memory",
        failure === "unknown_field" ? { future_field: true } : {}
      );
      const original = server.fetch.getMockImplementation()!;
      server.fetch.mockImplementation(async (...args) => {
        if (failure !== "unknown_field" && requestUrl(args[0]).endsWith("/memories/batch")) {
          const body = parseBody<{ writes: { memory: Row }[] }>(args[1]?.body);
          if (body.writes.some(({ memory }) => memory.memory_id === "bad"))
            return Response.json(
              { detail: "Invalid memory" },
              { status: failure === "server-400" ? 400 : 422 }
            );
        }
        return original(...args);
      });
      const first = await store.repairEmbeddings!({ maxScan: 50 });
      expect(first).toMatchObject({ reembedded: 49, failed: 1, skippedConflict: 0 });
      expect(first.cursor).toBeDefined();
      expect(server.rows.get("bad")!.memory.embedding).toBeUndefined();
      for (let i = 0; i < 49; i++)
        expect(server.rows.get(`healthy-${i}`)!.memory.embedding_model).toBe(
          DEFAULT_API_EMBEDDING_MODEL
        );
      expect(server.rows.get("older")!.memory.embedding).toBeUndefined();
      vi.mocked(generateEmbeddings).mockClear();
      const second = await store.repairEmbeddings!({ maxScan: 50 });
      expect(second).toMatchObject({ reembedded: 1, failed: 0 });
      expect(second.cursor).toBeUndefined();
      expect(server.rows.get("older")!.memory.embedding_model).toBe(DEFAULT_API_EMBEDDING_MODEL);
      vi.mocked(generateEmbeddings).mockClear();
      server.fetch.mockClear();
      await expect(store.repairEmbeddings!({ maxScan: 50 })).resolves.toMatchObject({
        reembedded: 0,
        failed: 0,
      });
      expect(generateEmbeddings).not.toHaveBeenCalled();
      expect(
        server.fetch.mock.calls.some(([url]) => requestUrl(url).endsWith("/memories/batch"))
      ).toBe(false);
    }
  );

  it("parks a singleton rejected before upload and continues to older memories", async () => {
    const { store, server, seed } = await repairStore();
    await seed("healthy", "Healthy memory");
    await seed("bad", "Rejected memory", { future_field: true });
    const first = await store.repairEmbeddings!({ maxScan: 1 });
    expect(first).toMatchObject({ reembedded: 0, failed: 1 });
    expect(first.cursor).toBeDefined();
    expect(
      server.fetch.mock.calls.some(([url]) => requestUrl(url).endsWith("/memories/batch"))
    ).toBe(false);
    await expect(store.repairEmbeddings!({ maxScan: 1 })).resolves.toMatchObject({
      reembedded: 1,
      failed: 0,
    });
    expect(server.rows.get("healthy")!.memory.embedding_model).toBe(DEFAULT_API_EMBEDDING_MODEL);
  });

  it.each([
    [401, "unauthorized"],
    [402, "insufficient_credits"],
    [403, "forbidden"],
    [408, "timeout"],
    [429, "rate_limited"],
    [500, undefined],
    [503, undefined],
    [400, "invalid_token"],
    [422, "invalid_token"],
    [409, "key_mismatch"],
    [409, "work_lease_expired"],
  ] as const)(
    "does not fan out or park rows after a global %i/%s write error",
    async (status, code) => {
      const { store, server, seed } = await repairStore();
      for (let i = 0; i < 3; i++) await seed(`row-${i}`, `Memory ${i}`);
      const original = server.fetch.getMockImplementation()!;
      let reject = true;
      server.fetch.mockImplementation(async (...args) => {
        if (reject && requestUrl(args[0]).endsWith("/memories/batch"))
          return Response.json({ code }, { status });
        return original(...args);
      });
      await expect(store.repairEmbeddings!()).resolves.toMatchObject(
        code === "work_lease_expired" ? { deferred: true } : { reembedded: 0, failed: 3 }
      );
      expect(
        server.fetch.mock.calls.filter(([url]) => requestUrl(url).endsWith("/memories/batch"))
      ).toHaveLength(1);
      expect([...server.rows.values()].every((row) => row.version === 1)).toBe(true);
      expect(server.leases.size).toBe(0);
      reject = false;
      await expect(store.repairEmbeddings!()).resolves.toMatchObject({ reembedded: 3, failed: 0 });
    }
  );

  it.each([
    [401, "unauthorized"],
    [429, "rate_limited"],
    [503, undefined],
    [409, "work_lease_expired"],
  ] as const)(
    "stops isolating rows when validation fallback encounters %i/%s",
    async (status, code) => {
      const { store, server, seed } = await repairStore();
      for (let i = 0; i < 3; i++) await seed(`row-${i}`, `Memory ${i}`);
      const original = server.fetch.getMockImplementation()!;
      let reject = true;
      server.fetch.mockImplementation(async (...args) => {
        if (reject && requestUrl(args[0]).endsWith("/memories/batch")) {
          const body = parseBody<{ writes: unknown[] }>(args[1]?.body);
          return body.writes.length > 1
            ? Response.json({ detail: "Invalid memory" }, { status: 422 })
            : Response.json({ code }, { status });
        }
        return original(...args);
      });
      await expect(store.repairEmbeddings!()).resolves.toMatchObject(
        code === "work_lease_expired" ? { deferred: true } : { reembedded: 0, failed: 3 }
      );
      expect(
        server.fetch.mock.calls.filter(([url]) => requestUrl(url).endsWith("/memories/batch"))
      ).toHaveLength(2);
      expect(server.leases.size).toBe(0);
      reject = false;
      await expect(store.repairEmbeddings!()).resolves.toMatchObject({ reembedded: 3, failed: 0 });
    }
  );

  it("does nothing beyond a metadata scan when every row is current", async () => {
    const { store, decrypt, seed, current } = await repairStore();
    await seed("a", "Likes tea", current);
    await seed("b", "Hikes", current);
    decrypt.mockClear();
    vi.mocked(generateEmbeddings).mockClear();

    await expect(store.repairEmbeddings!()).resolves.toMatchObject({ scanned: 2, reembedded: 0 });
    expect(decrypt).not.toHaveBeenCalled();
    expect(generateEmbeddings).not.toHaveBeenCalled();
  });

  it("repairs tombstones that keep their text and skips placeholders on later runs", async () => {
    const { store, server, decrypt, seed } = await repairStore();
    await seed("deleted", "Used to live in Porto", { is_deleted: true });
    await seed("placeholder", "", { is_deleted: true });

    await expect(store.repairEmbeddings!()).resolves.toMatchObject({ reembedded: 1, failed: 0 });
    expect(server.rows.get("deleted")!.memory).toMatchObject({
      is_deleted: true,
      embedding_model: DEFAULT_API_EMBEDDING_MODEL,
    });
    decrypt.mockClear();
    await expect(store.repairEmbeddings!()).resolves.toMatchObject({ reembedded: 0 });
    expect(decrypt).not.toHaveBeenCalled();
  });

  it("skips tombstones stored without content without counting them as failures", async () => {
    const { store, decrypt, seed } = await repairStore();
    await seed("old-model", "", {
      content: "",
      is_deleted: true,
      embedding: axis(4),
      embedding_model: "openai/old",
    });
    await seed("unembedded", "", { content: "", is_deleted: true });
    decrypt.mockClear();
    vi.mocked(generateEmbeddings).mockClear();

    await expect(store.repairEmbeddings!()).resolves.toMatchObject({ reembedded: 0, failed: 0 });
    expect(decrypt).not.toHaveBeenCalled();
    expect(generateEmbeddings).not.toHaveBeenCalled();
  });

  it("allows only one device to re-embed and fences results after lease loss", async () => {
    const first = await repairStore();
    await first.seed("work", "A memory needing a vector");
    const second = await repairStore(first.server);
    const embedding = vi.mocked(generateEmbeddings);
    const original = embedding.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    embedding.mockImplementationOnce(async (...args) => {
      await gate;
      return original(...args);
    });
    const running = first.store.repairEmbeddings!();
    await vi.waitFor(() => expect(first.server.leases.has("embeddings")).toBe(true));
    await expect(second.store.repairEmbeddings!()).resolves.toEqual({
      deferred: true,
      scanned: 0,
      reembedded: 0,
      failed: 0,
      skippedConflict: 0,
    });
    first.server.leases.delete("embeddings");
    release();
    await expect(running).resolves.toMatchObject({ deferred: true, reembedded: 0, failed: 0 });
    expect(first.server.rows.get("work")!.memory.embedding).toBeUndefined();
    await expect(second.store.repairEmbeddings!()).resolves.toMatchObject({ reembedded: 1 });
    expect(first.server.leases.size).toBe(0);
  });

  it("defers on a lost renewal and discards a late embedding result", async () => {
    const { store, server, seed } = await repairStore();
    await seed("work", "A memory needing a vector");
    const embedding = vi.mocked(generateEmbeddings);
    const original = embedding.getMockImplementation()!;
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    embedding.mockImplementationOnce(async (...args) => {
      await gate;
      return original(...args);
    });
    embedding.mockClear();
    vi.useFakeTimers();
    try {
      const running = store.repairEmbeddings!();
      await vi.waitFor(() => expect(embedding).toHaveBeenCalled());
      server.leases.delete("embeddings");
      await vi.advanceTimersByTimeAsync(30_000);
      await expect(running).resolves.toMatchObject({ deferred: true, failed: 0, reembedded: 0 });
      const workSignal = embedding.mock.calls[0][2]!;
      expect(workSignal.aborted).toBe(true);
      finish();
      await vi.advanceTimersByTimeAsync(0);
      expect(server.rows.get("work")!.memory.embedding).toBeUndefined();
      expect(
        server.fetch.mock.calls.some(([url]) => requestUrl(url).endsWith("/memories/batch"))
      ).toBe(false);
    } finally {
      finish();
      embedding.mockImplementation(original);
      vi.useRealTimers();
    }
    await expect(store.repairEmbeddings!()).resolves.toMatchObject({ reembedded: 1, failed: 0 });
  });

  it("skips a row another writer changed after it was read", async () => {
    const { store, server, seed } = await repairStore();
    await seed("raced", "Moved to Lisbon");
    const original = server.fetch.getMockImplementation()!;
    server.fetch.mockImplementation(async (input, init) => {
      if (requestUrl(input).endsWith("/memories/batch")) server.rows.get("raced")!.version++;
      return original(input, init);
    });

    await expect(store.repairEmbeddings!()).resolves.toMatchObject({
      reembedded: 0,
      skippedConflict: 1,
    });
    expect(server.rows.get("raced")!.memory.embedding).toBeUndefined();
  });

  it("reaches stale rows older than one run's scan on later runs", async () => {
    const { store, server, seed, current } = await repairStore();
    await seed("old", "Grew up in Seoul");
    for (let i = 0; i < 4; i++) await seed(`new${i}`, `Recent memory ${i}`, current);

    const first = await store.repairEmbeddings!({ maxScan: 2 });
    expect(first).toMatchObject({ scanned: 2, reembedded: 0 });
    expect(first.cursor).toBeDefined();
    await expect(store.repairEmbeddings!({ maxScan: 2 })).resolves.toMatchObject({
      reembedded: 0,
    });
    const third = await store.repairEmbeddings!({ maxScan: 2 });
    expect(third).toMatchObject({ scanned: 1, reembedded: 1 });
    expect(third.cursor).toBeUndefined();
    expect(server.rows.get("old")!.memory.embedding_model).toBe(DEFAULT_API_EMBEDDING_MODEL);
  });

  it("resumes from a returned cursor on a new store instance", async () => {
    const first = await repairStore();
    await first.seed("old", "Grew up in Seoul");
    for (let i = 0; i < 2; i++) await first.seed(`new${i}`, `Recent memory ${i}`, first.current);
    const { cursor } = await first.store.repairEmbeddings!({ maxScan: 2 });

    const second = await repairStore(first.server);
    await expect(second.store.repairEmbeddings!({ maxScan: 2, cursor })).resolves.toMatchObject({
      scanned: 1,
      reembedded: 1,
    });
  });

  it("rescans a window that held more stale rows than one run repairs", async () => {
    const { store, server, seed } = await repairStore();
    for (let i = 0; i < 3; i++) await seed(`m${i}`, `Memory number ${i}`);
    for (let i = 0; i < 2; i++) await seed(`n${i}`, `Newer memory ${i}`);

    const first = await store.repairEmbeddings!({ maxScan: 2, maxRows: 1 });
    expect(first).toMatchObject({ reembedded: 1 });
    expect(first.cursor).toBeUndefined();
    const second = await store.repairEmbeddings!({ maxScan: 2, maxRows: 1 });
    expect(second).toMatchObject({ reembedded: 1 });
    expect(second.cursor).toBeDefined();
    expect(server.rows.get("n0")!.memory.embedding_model).toBe(DEFAULT_API_EMBEDDING_MODEL);
    expect(server.rows.get("n1")!.memory.embedding_model).toBe(DEFAULT_API_EMBEDDING_MODEL);
  });

  it("repairs the rest of a batch the embedder rejects one row of, and moves past it", async () => {
    const { store, server, seed } = await repairStore();
    await seed("o1", "Older memory one");
    await seed("o2", "Older memory two");
    await seed("poison", "Rejected by the embedder");
    await seed("a", "Newer memory a");
    await seed("b", "Newer memory b");
    const embed = vi.mocked(generateEmbeddings);
    const original = embed.getMockImplementation()!;
    embed.mockClear();
    embed.mockImplementation(async (texts, options) => {
      if (texts.includes("Rejected by the embedder"))
        throw new EmbeddingHttpError("input too long", 400);
      return original(texts, options);
    });
    try {
      const first = await store.repairEmbeddings!({ maxScan: 3, maxRows: 3 });
      expect(first).toMatchObject({ scanned: 3, reembedded: 2, failed: 1 });
      expect(first.cursor).toBeDefined();
      expect(server.rows.get("a")!.memory.embedding_model).toBe(DEFAULT_API_EMBEDDING_MODEL);
      expect(server.rows.get("b")!.memory.embedding_model).toBe(DEFAULT_API_EMBEDDING_MODEL);

      embed.mockClear();
      const second = await store.repairEmbeddings!({ maxScan: 3, maxRows: 3 });
      expect(second).toMatchObject({ reembedded: 2, failed: 0 });
      expect(embed.mock.calls.flatMap(([texts]) => texts)).not.toContain(
        "Rejected by the embedder"
      );
      expect(server.rows.get("o1")!.memory.embedding_model).toBe(DEFAULT_API_EMBEDDING_MODEL);
    } finally {
      embed.mockImplementation(original);
    }
  });

  it("stops a run on a fatal embedding error without giving up on any row", async () => {
    const { store, server, seed } = await repairStore();
    await seed("old", "Older memory");
    await seed("a", "Newer memory a");
    await seed("b", "Newer memory b");
    const embed = vi.mocked(generateEmbeddings);
    const original = embed.getMockImplementation()!;
    embed.mockClear();
    embed.mockImplementation(() => Promise.reject(new EmbeddingHttpError("payment required", 402)));
    try {
      const first = await store.repairEmbeddings!({ maxScan: 2 });
      expect(first).toMatchObject({ reembedded: 0, failed: 2 });
      expect(first.cursor).toBeUndefined();
      expect(embed).toHaveBeenCalledTimes(1);
    } finally {
      embed.mockImplementation(original);
    }
    await expect(store.repairEmbeddings!({ maxScan: 2 })).resolves.toMatchObject({
      reembedded: 2,
      failed: 0,
    });
    expect(server.rows.get("a")!.memory.embedding_model).toBe(DEFAULT_API_EMBEDDING_MODEL);
    expect(server.rows.get("b")!.memory.embedding_model).toBe(DEFAULT_API_EMBEDDING_MODEL);
  });

  it("stops falling back row by row once a single-row embed hits a fatal error", async () => {
    const { store, seed } = await repairStore();
    await seed("a", "Newer memory a");
    await seed("b", "Newer memory b");
    const embed = vi.mocked(generateEmbeddings);
    const original = embed.getMockImplementation()!;
    embed.mockImplementation((texts) =>
      Promise.reject(
        new EmbeddingHttpError(
          texts.length > 1 ? "bad batch" : "payment required",
          texts.length > 1 ? 400 : 402
        )
      )
    );
    try {
      await expect(store.repairEmbeddings!()).resolves.toMatchObject({
        reembedded: 0,
        failed: 2,
      });
    } finally {
      embed.mockImplementation(original);
    }
    await expect(store.repairEmbeddings!()).resolves.toMatchObject({ reembedded: 2, failed: 0 });
  });

  it.each([
    ["a 503 that outlasted retries", () => new EmbeddingHttpError("unavailable", 503)],
    ["a non-HTTP failure", () => new Error("No token available for embedding generation")],
  ])("treats %s as transient: marks nothing and rescans the window", async (_label, failure) => {
    const { store, server, seed } = await repairStore();
    await seed("old", "Older memory");
    await seed("a", "Newer memory a");
    await seed("b", "Newer memory b");
    const embed = vi.mocked(generateEmbeddings);
    const original = embed.getMockImplementation()!;
    embed.mockClear();
    embed.mockImplementation(() => Promise.reject(failure()));
    try {
      const first = await store.repairEmbeddings!({ maxScan: 2 });
      expect(first).toMatchObject({ reembedded: 0, failed: 2 });
      expect(first.cursor).toBeUndefined();
      expect(embed).toHaveBeenCalledTimes(1);
    } finally {
      embed.mockImplementation(original);
    }
    await expect(store.repairEmbeddings!({ maxScan: 2 })).resolves.toMatchObject({
      reembedded: 2,
      failed: 0,
    });
    expect(server.rows.get("a")!.memory.embedding_model).toBe(DEFAULT_API_EMBEDDING_MODEL);
    expect(server.rows.get("b")!.memory.embedding_model).toBe(DEFAULT_API_EMBEDDING_MODEL);
  });

  it("treats a transient single-row failure as ending the run, not as a rejected row", async () => {
    const { store, seed } = await repairStore();
    await seed("a", "Newer memory a");
    await seed("b", "Newer memory b");
    const embed = vi.mocked(generateEmbeddings);
    const original = embed.getMockImplementation()!;
    embed.mockImplementation((texts) =>
      Promise.reject(
        new EmbeddingHttpError(
          texts.length > 1 ? "bad batch" : "unavailable",
          texts.length > 1 ? 400 : 503
        )
      )
    );
    try {
      await expect(store.repairEmbeddings!()).resolves.toMatchObject({
        reembedded: 0,
        failed: 2,
      });
    } finally {
      embed.mockImplementation(original);
    }
    await expect(store.repairEmbeddings!()).resolves.toMatchObject({ reembedded: 2, failed: 0 });
  });

  it("bounds how many rows one run inspects and re-embeds", async () => {
    const { store, seed } = await repairStore();
    for (let i = 0; i < 5; i++) await seed(`m${i}`, `Memory number ${i}`);
    vi.mocked(generateEmbeddings).mockClear();

    await expect(store.repairEmbeddings!({ maxRows: 2 })).resolves.toMatchObject({
      scanned: 5,
      reembedded: 2,
    });
    expect(vi.mocked(generateEmbeddings).mock.calls[0][0]).toHaveLength(2);
    await expect(store.repairEmbeddings!({ maxScan: 3 })).resolves.toMatchObject({
      scanned: 3,
    });
  });
});

describe("remote decay", () => {
  const DAY = 24 * 60 * 60 * 1000;
  async function decayStore(serverOptions: { memoryDecay?: boolean } = {}) {
    const keys = await deriveMemoryKeyRing(`0x${"d4".repeat(65)}`);
    const server = fakeNearby(keys.keyId, serverOptions);
    const cipher = memoryCipher(keys);
    const decrypt = vi.fn(cipher.decrypt);
    let afterScan: (() => void) | undefined;
    const fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const response = await server.fetch(url as never, init as never);
      if (requestUrl(url).endsWith("/memories/query") && afterScan) {
        const run = afterScan;
        afterScan = undefined;
        run();
      }
      return response;
    });
    const persistence = await createRemoteMemoryPersistence({
      baseUrl: "https://nearby.test",
      getToken: () => Promise.resolve("token"),
      keyId: keys.keyId,
      encrypt: cipher.encrypt,
      decrypt,
      hashTopic: cipher.hashTopic,
      fetch: fetch as unknown as typeof globalThis.fetch,
    });
    const store = createRemoteMemoryStore({
      persistence,
      embeddingOptions: { apiKey: "test-key" },
      graphRanking: () => Promise.resolve([]),
      temporalRanking: () => Promise.resolve([]),
      pollIntervalMs: 0,
    });
    const onAfterScan = (run: () => void) => {
      afterScan = run;
    };
    return { store, server, decrypt, onAfterScan, fetch };
  }
  const aged = (server: ReturnType<typeof fakeNearby>, id: string, fields = {}) =>
    Object.assign(server.rows.get(id)!.memory, {
      source: "auto-extracted",
      fact_type: "other",
      updated_at: 1000,
      ...fields,
    });

  it("archives an aged extracted memory after a metadata-only scan", async () => {
    const { store, server, decrypt } = await decayStore();
    const stale = await store.create({ content: "Was into crosswords", embedding: axis(0) });
    const durable = await store.create({ content: "Name is Ana", embedding: axis(1) });
    const manual = await store.create({ content: "Likes green tea", embedding: axis(2) });
    aged(server, stale.uniqueId);
    aged(server, durable.uniqueId, { fact_type: "identity" });
    const untouched = new Set(
      [durable.uniqueId, manual.uniqueId].map((id) => server.rows.get(id)!.memory.content)
    );
    decrypt.mockClear();

    const result = await store.decay!.createDecaySweeper().runSweep();

    expect(result).toMatchObject({ archived: 1, deleted: 0, scanned: 3 });
    expect(server.rows.get(stale.uniqueId)!.memory.archived_at).toEqual(expect.any(Number));
    expect(server.rows.get(durable.uniqueId)!.memory.archived_at).toBeUndefined();
    expect(server.rows.get(manual.uniqueId)!.memory.archived_at).toBeUndefined();
    expect(decrypt.mock.calls.some(([value]) => untouched.has(value))).toBe(false);
  });

  it("leaves decay to a server that runs it, without scanning", async () => {
    const { store, server, fetch } = await decayStore({ memoryDecay: true });
    const stale = await store.create({ content: "Was into crosswords", embedding: axis(0) });
    aged(server, stale.uniqueId);
    fetch.mockClear();

    const result = await store.decay!.createDecaySweeper().runSweep();

    expect(result).toMatchObject({ archived: 0, deleted: 0, scanned: 0 });
    expect(server.rows.get(stale.uniqueId)!.memory.archived_at).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("advances a restored memory past its topic extraction timestamp", async () => {
    const { store, server } = await decayStore();
    const memory = await store.create({ content: "Was into crosswords", embedding: axis(0) });
    const extractedAt = Date.now() + 60_000;
    aged(server, memory.uniqueId, { topics_extracted_at: extractedAt });
    expect(await store.archive(memory.uniqueId)).toBe(true);

    expect(await store.restore(memory.uniqueId)).toBe(true);

    expect((await store.get(memory.uniqueId))?.updatedAt.getTime()).toBe(extractedAt + 1);
    expect((await store.topicMaintenance.getTopicBacklog()).pending.map((m) => m.uniqueId)).toEqual(
      [memory.uniqueId]
    );
  });

  it("keeps a memory re-observed between the scan and the write", async () => {
    const { store, server, onAfterScan } = await decayStore();
    const m = await store.create({ content: "Was into crosswords", embedding: axis(0) });
    aged(server, m.uniqueId);
    onAfterScan(() => {
      const row = server.rows.get(m.uniqueId)!;
      row.memory.last_observed_at = Date.now();
      row.version++;
    });

    const result = await store.decay!.createDecaySweeper().runSweep();

    expect(result.archived).toBe(0);
    expect(server.rows.get(m.uniqueId)!.memory.archived_at).toBeUndefined();
  });

  it("never decays a profile memory", async () => {
    const { store, server } = await decayStore();
    const m = await store.create({ content: "Was into crosswords", embedding: axis(0) });
    aged(server, m.uniqueId, { kind: "interest" });

    const result = await store.decay!.createDecaySweeper().runSweep();

    expect(result).toMatchObject({ archived: 0, scanned: 0 });
  });

  it("tombstones an archived memory once its window passes", async () => {
    const { store, server } = await decayStore();
    const m = await store.create({ content: "Was into crosswords", embedding: axis(0) });
    aged(server, m.uniqueId, { archived_at: Date.now() - 31 * DAY });

    const result = await store.decay!.createDecaySweeper().runSweep();

    expect(result.deleted).toBe(1);
    expect(server.rows.get(m.uniqueId)!.memory.is_deleted).toBe(true);
  });

  it("lets a restore between the scan and the write win over the delete", async () => {
    const { store, server, onAfterScan } = await decayStore();
    const m = await store.create({ content: "Was into crosswords", embedding: axis(0) });
    aged(server, m.uniqueId, { archived_at: Date.now() - 31 * DAY });
    onAfterScan(() => {
      const row = server.rows.get(m.uniqueId)!;
      delete row.memory.archived_at;
      row.version++;
    });

    const result = await store.decay!.createDecaySweeper().runSweep();

    expect(result.deleted).toBe(0);
    expect(server.rows.get(m.uniqueId)!.memory.is_deleted).toBe(false);
  });

  it("keeps a memory re-archived between the scan and the write", async () => {
    const { store, server, onAfterScan } = await decayStore();
    const m = await store.create({ content: "Was into crosswords", embedding: axis(0) });
    aged(server, m.uniqueId, { archived_at: Date.now() - 31 * DAY });
    onAfterScan(() => {
      const row = server.rows.get(m.uniqueId)!;
      row.memory.archived_at = Date.now();
      row.version++;
    });

    const result = await store.decay!.createDecaySweeper().runSweep();

    expect(result.deleted).toBe(0);
    expect(server.rows.get(m.uniqueId)!.memory.is_deleted).toBe(false);
  });

  it("keeps an archived memory inside its restore window", async () => {
    const { store, server } = await decayStore();
    const m = await store.create({ content: "Was into crosswords", embedding: axis(0) });
    aged(server, m.uniqueId, { archived_at: Date.now() - 5 * DAY });

    const result = await store.decay!.createDecaySweeper().runSweep();

    expect(result.deleted).toBe(0);
    expect(server.rows.get(m.uniqueId)!.memory.is_deleted).toBe(false);
  });

  it("deletes a due memory even when more than 200 archive candidates cannot be read", async () => {
    const { store, server } = await decayStore();
    const due = await store.create({ content: "Was into crosswords", embedding: axis(0) });
    aged(server, due.uniqueId, { archived_at: Date.now() - 31 * DAY });
    for (let i = 0; i < 201; i++)
      server.rows.set(`unreadable-${i}`, {
        memory: {
          memory_id: `unreadable-${i}`,
          content: "enc:v3:00",
          scope: "private",
          created_at: 1000 + i,
          updated_at: 1000,
          is_deleted: false,
          source: "auto-extracted",
          fact_type: "other",
        },
        version: 1,
        server_updated_at: "2026-01-01T00:00:00Z",
        seq: 1000 + i,
      });

    const result = await store.decay!.createDecaySweeper().runSweep();

    expect(result).toMatchObject({ archived: 0, deleted: 1 });
    expect(server.rows.get(due.uniqueId)!.memory.is_deleted).toBe(true);
  });

  it("moves at most 200 memories per sweep and finishes on the next", async () => {
    const { store, server } = await decayStore();
    const created = await store.createMany(
      Array.from({ length: 230 }, (_, i) => ({ content: `Fact ${i}`, embedding: axis(0) }))
    );
    for (const m of created) aged(server, m.uniqueId);
    const sweeper = store.decay!.createDecaySweeper();

    expect((await sweeper.runSweep()).archived).toBe(200);
    expect((await sweeper.runSweep()).archived).toBe(30);
  });
});

describe("account topic catalog", () => {
  it("refreshes topic counts when another device edits an unreadable memory", async () => {
    const { store, server } = await remoteStore(undefined, undefined, 20);
    await store.createTopic!("coffee");
    await store.createTopic!("hiking");
    const memory = await store.create({ content: "Likes coffee", embedding: axis(0) });
    await store.addTopics(memory.uniqueId, [{ name: "coffee" }]);
    server.touch(memory.uniqueId, { content: "enc:v3:00" });
    const onChange = vi.fn();
    const stop = store.subscribe(onChange, { topics: true });
    const warn = vi.spyOn(getLogger(), "warn").mockImplementation(() => {});
    try {
      expect((await store.listTopics()).map((topic) => topic.memoryCount)).toEqual([1, 0]);
      await vi.waitFor(() =>
        expect(
          server.fetch.mock.calls.some(([, init]) => {
            if (!init?.body) return false;
            const query = JSON.parse(init.body as string) as { order?: string; cursor?: string };
            return query.order === "changed" && query.cursor !== undefined;
          })
        ).toBe(true)
      );
      onChange.mockClear();
      server.touch(memory.uniqueId, {
        topics: JSON.stringify([{ name: "hiking", source: "user" }]),
      });
      await vi.waitFor(() => expect(onChange).toHaveBeenCalled());
      expect((await store.listTopics()).map((topic) => topic.memoryCount)).toEqual([0, 1]);
      onChange.mockClear();
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(onChange).not.toHaveBeenCalled();
    } finally {
      stop();
      warn.mockRestore();
    }
  });

  it("refreshes catalog-only changes when no topic subscription can invalidate its cache", async () => {
    const first = await remoteStore();
    const second = await remoteStore(first.server, first.keys);
    const stopMemory = first.store.subscribe(vi.fn());
    const stopTopics = first.store.subscribe(vi.fn(), { topics: true });
    try {
      await first.store.listTopics();
      stopTopics();
      await second.store.createTopic!("coffee");
      expect(await first.store.listTopics()).toEqual([
        { name: "coffee", kind: null, memoryCount: 0 },
      ]);
      await second.store.createTopic!("hiking");
      expect((await first.store.listTopics()).map((topic) => topic.name)).toEqual([
        "coffee",
        "hiking",
      ]);
    } finally {
      stopTopics();
      stopMemory();
    }
  });

  it("shares topic scans and refreshes membership after a local write", async () => {
    const { store, server } = await remoteStore(
      undefined,
      undefined,
      60_000,
      {},
      {
        isActive: () => false,
        subscribe: () => () => {},
      }
    );
    const stop = store.subscribe(vi.fn(), { topics: true });
    try {
      const firstMemory = await store.create({ content: "Likes coffee", embedding: axis(0) });
      await store.addTopics(firstMemory.uniqueId, [{ name: "coffee" }]);
      server.fetch.mockClear();
      const [first, second] = await Promise.all([store.listTopics(), store.listTopics()]);
      expect(first).toEqual([{ name: "coffee", kind: null, memoryCount: 1 }]);
      first[0].memoryCount = 999;
      expect(second[0].memoryCount).toBe(1);
      expect(await store.listTopics()).toEqual(second);
      expect(server.fetch).toHaveBeenCalledTimes(2);
      const secondMemory = await store.create({ content: "Coffee daily", embedding: axis(0) });
      await store.addTopics(secondMemory.uniqueId, [{ name: "coffee" }]);
      expect(await store.listTopics()).toEqual([{ name: "coffee", kind: null, memoryCount: 2 }]);
    } finally {
      stop();
    }
  });
  it("shares empty topics across devices and never creates a memory", async () => {
    const first = await remoteStore();
    await first.store.createTopic!(" Coffee ");
    const second = await remoteStore(first.server, first.keys);
    expect(await second.store.listTopics()).toEqual([
      { name: "coffee", kind: null, memoryCount: 0 },
    ]);
    expect(first.server.rows.size).toBe(0);
    await second.store.createTopic!("coffee");
    expect(first.server.catalog.size).toBe(1);
  });

  it("notifies topic imports without polling and makes repeated reads idempotent", async () => {
    const { store, server, keys } = await remoteStore(undefined, undefined, 0);
    const coffee = await catalogEntry(keys, "coffee", {
      version: 2,
      is_deleted: true,
      server_updated_at: new Date().toISOString(),
    });
    server.catalog.set(coffee.name_hash, coffee);
    const topics = [
      { name: " Gardening ", kind: "hobby" },
      { name: "gardening" },
      { name: "Coffee" },
    ];
    let refresh: Promise<unknown> | undefined;
    const onTopics = vi.fn(() => {
      refresh = store.importTopics!(topics).then(() => store.listTopics());
    });
    const stop = store.subscribe(onTopics, { topics: true });
    try {
      await store.importTopics!(topics);
      await refresh;
      await store.importTopics!(topics);
      expect(onTopics).toHaveBeenCalledTimes(1);
      expect(await store.listTopics()).toEqual([
        { name: "gardening", kind: "hobby", memoryCount: 0 },
      ]);
      expect(server.catalog.get(coffee.name_hash)!.is_deleted).toBe(true);
      const imports = server.fetch.mock.calls.filter(([input]) =>
        requestUrl(input).endsWith("/topics/import")
      );
      expect(imports).toHaveLength(1);
      const sent = parseBody<{ topics: Record<string, unknown>[] }>(imports[0][1]!.body).topics;
      expect(sent).toHaveLength(1);
      const [{ name, ...fields }] = sent;
      expect(name).toMatch(/^enc:v3:/);
      expect(fields).toEqual({
        kind: "hobby",
        name_hash: await memoryCipher(keys).hashTopic("gardening"),
      });
    } finally {
      stop();
    }
  });
});

describe("retained reads", () => {
  const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
  const bare = { withEmbeddings: false } as const;
  const tracked = async (...args: Parameters<typeof remoteStore>) => {
    const context = await remoteStore(...args);
    const stop = context.store.subscribe(vi.fn());
    await settle();
    context.server.fetch.mockClear();
    return { ...context, stop };
  };
  const listReads = (fetch: ReturnType<typeof fakeNearby>["fetch"]) =>
    fetch.mock.calls.filter(([, init]) => parseBody(init?.body).order === "created").length;

  it("serves a repeated embedding-free read from memory while a subscription tracks changes", async () => {
    const { store, server, stop } = await tracked();
    try {
      await store.create({ content: "Lives in Lisbon", embedding: axis(0) });
      server.fetch.mockClear();
      expect(await store.list(bare)).toHaveLength(1);
      expect(await store.list(bare)).toHaveLength(1);
      expect(server.fetch).toHaveBeenCalledTimes(1);
    } finally {
      stop();
    }
  });

  it("re-reads every read that carries embeddings", async () => {
    const { store, server, stop } = await tracked();
    try {
      await store.list();
      await store.list();
      expect(server.fetch).toHaveBeenCalledTimes(2);
    } finally {
      stop();
    }
  });

  it("re-reads when nothing subscribes", async () => {
    const { store, server } = await remoteStore();
    server.fetch.mockClear();
    await store.list(bare);
    await store.list(bare);
    expect(server.fetch).toHaveBeenCalledTimes(2);
  });

  it("re-reads after a local write", async () => {
    const { store, stop } = await tracked();
    try {
      expect(await store.list(bare)).toEqual([]);
      await store.create({ content: "Lives in Lisbon", embedding: axis(0) });
      expect(await store.list(bare)).toHaveLength(1);
    } finally {
      stop();
    }
  });

  it("re-reads once a poll sees another device's write", async () => {
    const ring = await deriveMemoryKeyRing(`0x${"e5".repeat(65)}`);
    const shared = fakeNearby(ring.keyId);
    const { store: phone, stop } = await tracked(shared, ring, 20);
    const { store: laptop } = await remoteStore(shared, ring);
    try {
      expect(await phone.list(bare)).toEqual([]);
      await laptop.create({ content: "Moved to Lisbon", embedding: axis(2) });
      await vi.waitFor(async () => expect(await phone.list(bare)).toHaveLength(1));
    } finally {
      stop();
    }
  });

  it("drops retained reads when the page goes inactive", async () => {
    let active = true;
    const listeners = new Set<() => void>();
    const { store, server, stop } = await tracked(
      undefined,
      undefined,
      60_000,
      {},
      {
        isActive: () => active,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
      }
    );
    try {
      await store.list(bare);
      active = false;
      listeners.forEach((listener) => listener());
      server.fetch.mockClear();
      await store.list(bare);
      expect(server.fetch).toHaveBeenCalledTimes(1);
    } finally {
      stop();
    }
  });

  it("drops retained reads when a poll fails", async () => {
    const { store, server, stop } = await tracked(undefined, undefined, 20);
    try {
      await store.list(bare);
      let failed = false;
      server.fetch.mockImplementationOnce(() => {
        failed = true;
        return Promise.resolve(Response.json({ detail: "Unavailable" }, { status: 503 }));
      });
      await vi.waitFor(() => expect(failed).toBe(true));
      await settle(5);
      server.fetch.mockClear();
      await store.list(bare);
      expect(listReads(server.fetch)).toBe(1);
    } finally {
      stop();
    }
  });

  it("evicts the oldest shared read past the cap", async () => {
    const { store, server, stop } = await tracked();
    try {
      for (let limit = 1; limit <= 65; limit++) await store.list({ ...bare, limit });
      server.fetch.mockClear();
      await store.list({ ...bare, limit: 65 });
      expect(server.fetch).not.toHaveBeenCalled();
      await store.list({ ...bare, limit: 1 });
      expect(server.fetch).toHaveBeenCalledTimes(1);
    } finally {
      stop();
    }
  });
});
