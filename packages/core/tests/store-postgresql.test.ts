import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Event, EventFilter } from "../src/types";

// ---------------------------------------------------------------------------
// Mock pg module
// ---------------------------------------------------------------------------

const mockQuery = vi.fn();
const mockEnd = vi.fn();

vi.mock("pg", () => ({
	Pool: vi.fn(() => ({
		query: mockQuery,
		end: mockEnd,
	})),
}));

// Import after mock is set up
import { PostgreSQLEventStore } from "../src/store/postgresql";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createTestEvent(overrides: Partial<Event> = {}): Event {
	return {
		id: "evt-001",
		source: "github",
		type: "push",
		payload: { ref: "refs/heads/main" },
		timestamp: new Date("2026-01-15T10:00:00Z"),
		metadata: { actor: "test-user" },
		...overrides,
	};
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("PostgreSQLEventStore", () => {
	let store: PostgreSQLEventStore;

	beforeEach(() => {
		vi.clearAllMocks();
		store = new PostgreSQLEventStore({
			connectionString: "postgresql://localhost:5432/agentbus_test",
		});
	});

	afterEach(async () => {
		await store.close();
	});

	// -----------------------------------------------------------------------
	// initialize
	// -----------------------------------------------------------------------

	describe("initialize", () => {
		it("creates table and indexes", async () => {
			mockQuery.mockResolvedValue({ rows: [] });

			await store.initialize();

			// CREATE TABLE + 3 CREATE INDEX
			expect(mockQuery).toHaveBeenCalledTimes(4);

			const createTableCall = mockQuery.mock.calls[0][0] as string;
			expect(createTableCall).toContain("CREATE TABLE IF NOT EXISTS");
			expect(createTableCall).toContain('"public"."agentbus_events"');
			expect(createTableCall).toContain("id TEXT PRIMARY KEY");
			expect(createTableCall).toContain("payload JSONB");
			expect(createTableCall).toContain("TIMESTAMPTZ");
			expect(createTableCall).toContain("metadata JSONB");

			// Indexes
			const indexCalls = [
				mockQuery.mock.calls[1][0] as string,
				mockQuery.mock.calls[2][0] as string,
				mockQuery.mock.calls[3][0] as string,
			];
			expect(indexCalls.some((c) => c.includes("idx_agentbus_events_source"))).toBe(true);
			expect(indexCalls.some((c) => c.includes("idx_agentbus_events_type"))).toBe(true);
			expect(indexCalls.some((c) => c.includes("idx_agentbus_events_timestamp"))).toBe(true);
		});

		it("uses custom schema and table name", async () => {
			mockQuery.mockResolvedValue({ rows: [] });

			const customStore = new PostgreSQLEventStore({
				schema: "events",
				tableName: "my_events",
			});

			await customStore.initialize();

			const createTableCall = mockQuery.mock.calls[0][0] as string;
			expect(createTableCall).toContain('"events"."my_events"');

			await customStore.close();
		});
	});

	// -----------------------------------------------------------------------
	// store
	// -----------------------------------------------------------------------

	describe("store", () => {
		it("inserts event with parameterized query", async () => {
			mockQuery.mockResolvedValue({ rows: [] });

			const event = createTestEvent();
			await store.store(event);

			expect(mockQuery).toHaveBeenCalledTimes(1);

			const [sql, params] = mockQuery.mock.calls[0];
			expect(sql).toContain("INSERT INTO");
			expect(sql).toContain("$1");
			expect(sql).toContain("$6");
			expect(sql).toContain("ON CONFLICT (id) DO UPDATE");

			expect(params).toHaveLength(6);
			expect(params[0]).toBe("evt-001");
			expect(params[1]).toBe("github");
			expect(params[2]).toBe("push");
			expect(params[3]).toBe(JSON.stringify({ ref: "refs/heads/main" }));
			expect(params[4]).toEqual(new Date("2026-01-15T10:00:00Z"));
			expect(params[5]).toBe(JSON.stringify({ actor: "test-user" }));
		});

		it("stores null metadata when event has no metadata", async () => {
			mockQuery.mockResolvedValue({ rows: [] });

			const event = createTestEvent({ metadata: undefined });
			await store.store(event);

			const params = mockQuery.mock.calls[0][1];
			expect(params[5]).toBeNull();
		});
	});

	// -----------------------------------------------------------------------
	// get
	// -----------------------------------------------------------------------

	describe("get", () => {
		it("retrieves event by id", async () => {
			mockQuery.mockResolvedValue({
				rows: [
					{
						id: "evt-001",
						source: "github",
						type: "push",
						payload: { ref: "refs/heads/main" },
						timestamp: new Date("2026-01-15T10:00:00Z"),
						metadata: { actor: "test-user" },
					},
				],
			});

			const result = await store.get("evt-001");

			expect(mockQuery).toHaveBeenCalledTimes(1);
			const [sql, params] = mockQuery.mock.calls[0];
			expect(sql).toContain("WHERE id = $1");
			expect(params).toEqual(["evt-001"]);

			expect(result).not.toBeNull();
			expect(result!.id).toBe("evt-001");
			expect(result!.source).toBe("github");
			expect(result!.type).toBe("push");
			expect(result!.payload).toEqual({ ref: "refs/heads/main" });
			expect(result!.timestamp).toEqual(new Date("2026-01-15T10:00:00Z"));
			expect(result!.metadata).toEqual({ actor: "test-user" });
		});

		it("returns null when event not found", async () => {
			mockQuery.mockResolvedValue({ rows: [] });

			const result = await store.get("nonexistent");

			expect(result).toBeNull();
		});

		it("handles string payload from database (JSONB returned as string)", async () => {
			mockQuery.mockResolvedValue({
				rows: [
					{
						id: "evt-002",
						source: "stripe",
						type: "payment",
						payload: '{"amount":100}',
						timestamp: "2026-01-15T10:00:00Z",
						metadata: null,
					},
				],
			});

			const result = await store.get("evt-002");

			expect(result).not.toBeNull();
			expect(result!.payload).toEqual({ amount: 100 });
			expect(result!.timestamp).toEqual(new Date("2026-01-15T10:00:00Z"));
			expect(result!.metadata).toBeUndefined();
		});
	});

	// -----------------------------------------------------------------------
	// query
	// -----------------------------------------------------------------------

	describe("query", () => {
		it("queries with source filter", async () => {
			mockQuery.mockResolvedValue({ rows: [] });

			await store.query({ source: "github" });

			const [sql, params] = mockQuery.mock.calls[0];
			expect(sql).toContain("WHERE source = $1");
			expect(sql).toContain("ORDER BY timestamp DESC");
			expect(params).toEqual(["github"]);
		});

		it("queries with type filter", async () => {
			mockQuery.mockResolvedValue({ rows: [] });

			await store.query({ type: "push" });

			const [sql, params] = mockQuery.mock.calls[0];
			expect(sql).toContain("WHERE type = $1");
			expect(params).toEqual(["push"]);
		});

		it("queries with date range filters", async () => {
			mockQuery.mockResolvedValue({ rows: [] });

			const after = new Date("2026-01-01T00:00:00Z");
			const before = new Date("2026-02-01T00:00:00Z");

			await store.query({ after, before });

			const [sql, params] = mockQuery.mock.calls[0];
			expect(sql).toContain("timestamp > $1");
			expect(sql).toContain("timestamp < $2");
			expect(params).toEqual([after, before]);
		});

		it("queries with limit", async () => {
			mockQuery.mockResolvedValue({ rows: [] });

			await store.query({ limit: 10 });

			const [sql, params] = mockQuery.mock.calls[0];
			expect(sql).toContain("LIMIT $1");
			expect(params).toEqual([10]);
		});

		it("queries with all filters combined", async () => {
			mockQuery.mockResolvedValue({ rows: [] });

			const after = new Date("2026-01-01T00:00:00Z");
			const before = new Date("2026-02-01T00:00:00Z");

			const filter: EventFilter = {
				source: "github",
				type: "push",
				after,
				before,
				limit: 25,
			};

			await store.query(filter);

			const [sql, params] = mockQuery.mock.calls[0];
			expect(sql).toContain("source = $1");
			expect(sql).toContain("type = $2");
			expect(sql).toContain("timestamp > $3");
			expect(sql).toContain("timestamp < $4");
			expect(sql).toContain("LIMIT $5");
			expect(params).toEqual(["github", "push", after, before, 25]);
		});

		it("queries without any filters", async () => {
			mockQuery.mockResolvedValue({
				rows: [
					{
						id: "evt-001",
						source: "github",
						type: "push",
						payload: { ref: "main" },
						timestamp: new Date("2026-01-15T10:00:00Z"),
						metadata: null,
					},
				],
			});

			const results = await store.query({});

			const sql = mockQuery.mock.calls[0][0] as string;
			expect(sql).not.toContain("WHERE");
			expect(sql).toContain("ORDER BY timestamp DESC");
			expect(results).toHaveLength(1);
			expect(results[0].id).toBe("evt-001");
		});

		it("maps rows to Event objects correctly", async () => {
			mockQuery.mockResolvedValue({
				rows: [
					{
						id: "evt-a",
						source: "stripe",
						type: "charge.succeeded",
						payload: { amount: 5000 },
						timestamp: new Date("2026-01-20T12:00:00Z"),
						metadata: { customer: "cus_123" },
					},
					{
						id: "evt-b",
						source: "stripe",
						type: "charge.failed",
						payload: { amount: 3000 },
						timestamp: new Date("2026-01-19T12:00:00Z"),
						metadata: null,
					},
				],
			});

			const results = await store.query({ source: "stripe" });

			expect(results).toHaveLength(2);
			expect(results[0].metadata).toEqual({ customer: "cus_123" });
			expect(results[1].metadata).toBeUndefined();
		});
	});

	// -----------------------------------------------------------------------
	// close
	// -----------------------------------------------------------------------

	describe("close", () => {
		it("ends the pool", async () => {
			// Force pool creation by calling a method
			mockQuery.mockResolvedValue({ rows: [] });
			await store.get("test");

			await store.close();

			expect(mockEnd).toHaveBeenCalledTimes(1);
		});

		it("is safe to call multiple times", async () => {
			mockQuery.mockResolvedValue({ rows: [] });
			await store.get("test");

			await store.close();
			await store.close();

			// Only called once because pool is set to null after first close
			expect(mockEnd).toHaveBeenCalledTimes(1);
		});

		it("is safe to call without initializing", async () => {
			await store.close();

			expect(mockEnd).not.toHaveBeenCalled();
		});
	});

	// -----------------------------------------------------------------------
	// constructor defaults
	// -----------------------------------------------------------------------

	describe("defaults", () => {
		it("uses public schema and agentbus_events table by default", async () => {
			mockQuery.mockResolvedValue({ rows: [] });

			const defaultStore = new PostgreSQLEventStore();
			await defaultStore.initialize();

			const sql = mockQuery.mock.calls[0][0] as string;
			expect(sql).toContain('"public"."agentbus_events"');

			await defaultStore.close();
		});
	});
});
