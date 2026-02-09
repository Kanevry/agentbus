import type { Event, EventFilter, EventStoreAdapter } from "../types";

export interface PostgreSQLStoreConfig {
	connectionString?: string;
	host?: string;
	port?: number;
	database?: string;
	user?: string;
	password?: string;
	schema?: string;
	tableName?: string;
}

export class PostgreSQLEventStore implements EventStoreAdapter {
	private pool: import("pg").Pool | null = null;
	private config: PostgreSQLStoreConfig;
	private schema: string;
	private tableName: string;

	constructor(config: PostgreSQLStoreConfig = {}) {
		this.config = config;
		this.schema = config.schema ?? "public";
		this.tableName = config.tableName ?? "agentbus_events";
	}

	private get qualifiedTable(): string {
		return `"${this.schema}"."${this.tableName}"`;
	}

	private async getPool(): Promise<import("pg").Pool> {
		if (this.pool) return this.pool;

		// Dynamic import so pg is only required when actually used
		const { Pool } = await import("pg");

		const poolConfig: import("pg").PoolConfig = {};

		if (this.config.connectionString) {
			poolConfig.connectionString = this.config.connectionString;
		} else {
			if (this.config.host) poolConfig.host = this.config.host;
			if (this.config.port) poolConfig.port = this.config.port;
			if (this.config.database) poolConfig.database = this.config.database;
			if (this.config.user) poolConfig.user = this.config.user;
			if (this.config.password) poolConfig.password = this.config.password;
		}

		this.pool = new Pool(poolConfig);
		return this.pool;
	}

	async initialize(): Promise<void> {
		const pool = await this.getPool();

		await pool.query(`
			CREATE TABLE IF NOT EXISTS ${this.qualifiedTable} (
				id TEXT PRIMARY KEY,
				source TEXT NOT NULL,
				type TEXT NOT NULL,
				payload JSONB NOT NULL DEFAULT '{}',
				timestamp TIMESTAMPTZ NOT NULL,
				metadata JSONB
			)
		`);

		await pool.query(`
			CREATE INDEX IF NOT EXISTS idx_${this.tableName}_source
			ON ${this.qualifiedTable} (source)
		`);

		await pool.query(`
			CREATE INDEX IF NOT EXISTS idx_${this.tableName}_type
			ON ${this.qualifiedTable} (type)
		`);

		await pool.query(`
			CREATE INDEX IF NOT EXISTS idx_${this.tableName}_timestamp
			ON ${this.qualifiedTable} (timestamp DESC)
		`);
	}

	async store(event: Event): Promise<void> {
		const pool = await this.getPool();

		await pool.query(
			`INSERT INTO ${this.qualifiedTable} (id, source, type, payload, timestamp, metadata)
			 VALUES ($1, $2, $3, $4, $5, $6)
			 ON CONFLICT (id) DO UPDATE SET
				source = EXCLUDED.source,
				type = EXCLUDED.type,
				payload = EXCLUDED.payload,
				timestamp = EXCLUDED.timestamp,
				metadata = EXCLUDED.metadata`,
			[
				event.id,
				event.source,
				event.type,
				JSON.stringify(event.payload),
				event.timestamp,
				event.metadata ? JSON.stringify(event.metadata) : null,
			],
		);
	}

	async get(id: string): Promise<Event | null> {
		const pool = await this.getPool();

		const result = await pool.query(
			`SELECT id, source, type, payload, timestamp, metadata
			 FROM ${this.qualifiedTable}
			 WHERE id = $1`,
			[id],
		);

		if (result.rows.length === 0) return null;

		return this.rowToEvent(result.rows[0]);
	}

	async query(filter: EventFilter): Promise<Event[]> {
		const conditions: string[] = [];
		const params: unknown[] = [];
		let paramIndex = 1;

		if (filter.source) {
			conditions.push(`source = $${paramIndex++}`);
			params.push(filter.source);
		}

		if (filter.type) {
			conditions.push(`type = $${paramIndex++}`);
			params.push(filter.type);
		}

		if (filter.after) {
			conditions.push(`timestamp > $${paramIndex++}`);
			params.push(filter.after);
		}

		if (filter.before) {
			conditions.push(`timestamp < $${paramIndex++}`);
			params.push(filter.before);
		}

		const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
		const limitClause = filter.limit ? `LIMIT $${paramIndex++}` : "";

		if (filter.limit) {
			params.push(filter.limit);
		}

		const result = await (await this.getPool()).query(
			`SELECT id, source, type, payload, timestamp, metadata
			 FROM ${this.qualifiedTable}
			 ${whereClause}
			 ORDER BY timestamp DESC
			 ${limitClause}`,
			params,
		);

		return result.rows.map((row: Record<string, unknown>) => this.rowToEvent(row));
	}

	async close(): Promise<void> {
		if (this.pool) {
			await this.pool.end();
			this.pool = null;
		}
	}

	private rowToEvent(row: Record<string, unknown>): Event {
		return {
			id: row.id as string,
			source: row.source as string,
			type: row.type as string,
			payload: (typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload) as Record<
				string,
				unknown
			>,
			timestamp: new Date(row.timestamp as string | number | Date),
			...(row.metadata != null
				? {
						metadata: (typeof row.metadata === "string"
							? JSON.parse(row.metadata)
							: row.metadata) as Record<string, unknown>,
					}
				: {}),
		};
	}
}
