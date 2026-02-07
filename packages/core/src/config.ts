import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { HttpAgentAdapter } from "./adapters/http";
import { MemoryQueue } from "./queue/memory";
import { SqliteEventStore } from "./store/sqlite";
import type { AgentBusConfig, EventHandler, HandlerContext, HandlerResult, Route } from "./types";

// ---------------------------------------------------------------------------
// Public interfaces
// ---------------------------------------------------------------------------

export interface ConfigFileOptions {
	/** Path to config file. Default: "agentbus.config.yaml" in CWD */
	path?: string;
	/** Override values (merged on top of file config) */
	overrides?: Partial<RawConfig>;
}

export interface RawConfig {
	port?: number;
	routes?: Array<{
		pattern: string;
		handler: string;
		priority?: number;
	}>;
	handlers?: Array<{
		name: string;
		pattern: string;
		type: "http";
		url: string;
		method?: string;
		headers?: Record<string, string>;
		retries?: number;
		timeout?: number;
	}>;
	queue?: {
		type: "memory" | "bullmq";
		redis?: string;
	};
	store?: {
		type: "memory" | "sqlite" | "postgresql";
		url?: string;
	};
}

// ---------------------------------------------------------------------------
// Minimal YAML parser
// ---------------------------------------------------------------------------

/**
 * Interpolate environment variables in a string.
 * Supports `${VAR}` and `${VAR:-default}` syntax.
 */
function interpolateEnv(value: string): string {
	return value.replace(/\$\{([^}]+)\}/g, (_match, expr: string) => {
		const separatorIdx = expr.indexOf(":-");
		if (separatorIdx !== -1) {
			const varName = expr.slice(0, separatorIdx);
			const fallback = expr.slice(separatorIdx + 2);
			return process.env[varName] ?? fallback;
		}
		return process.env[expr] ?? "";
	});
}

/**
 * Strip a trailing inline comment from a line, respecting quoted strings.
 * Returns the content before the comment.
 */
function stripComment(line: string): string {
	let inSingle = false;
	let inDouble = false;

	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (ch === "'" && !inDouble) {
			inSingle = !inSingle;
		} else if (ch === '"' && !inSingle) {
			inDouble = !inDouble;
		} else if (ch === "#" && !inSingle && !inDouble) {
			return line.slice(0, i);
		}
	}
	return line;
}

/** Parse a scalar value string into a JS primitive. */
function parseScalar(raw: string): string | number | boolean | null {
	const trimmed = raw.trim();

	if (trimmed === "" || trimmed === "null" || trimmed === "~") return null;
	if (trimmed === "true") return true;
	if (trimmed === "false") return false;

	// Quoted strings
	if (
		(trimmed.startsWith('"') && trimmed.endsWith('"')) ||
		(trimmed.startsWith("'") && trimmed.endsWith("'"))
	) {
		return trimmed.slice(1, -1);
	}

	// Numbers
	if (/^-?\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
	if (/^-?\d+\.\d+$/.test(trimmed)) return Number.parseFloat(trimmed);

	return trimmed;
}

/** Parse a flow-style array like `[item1, item2, "item 3"]` */
function parseFlowArray(raw: string): unknown[] {
	const inner = raw.slice(1, -1).trim();
	if (inner === "") return [];

	const items: unknown[] = [];
	let current = "";
	let inSingle = false;
	let inDouble = false;

	for (let i = 0; i < inner.length; i++) {
		const ch = inner[i];
		if (ch === "'" && !inDouble) {
			inSingle = !inSingle;
			current += ch;
		} else if (ch === '"' && !inSingle) {
			inDouble = !inDouble;
			current += ch;
		} else if (ch === "," && !inSingle && !inDouble) {
			items.push(parseScalar(current));
			current = "";
		} else {
			current += ch;
		}
	}
	if (current.trim() !== "") {
		items.push(parseScalar(current));
	}
	return items;
}

/** Check whether a raw value string is a flow-style array. */
function isFlowArray(raw: string): boolean {
	return raw.startsWith("[") && raw.endsWith("]");
}

/** Parse a value that might be a flow array or a scalar (with env interpolation). */
function parseValue(rawValue: string): unknown {
	if (isFlowArray(rawValue)) return parseFlowArray(rawValue);
	return parseScalar(interpolateEnv(rawValue));
}

interface ParsedLine {
	indent: number;
	isArrayItem: boolean;
	key: string | null;
	value: unknown;
	/** True when the value portion is empty (signals a nested block follows) */
	hasNestedBlock: boolean;
}

function tokenizeLine(raw: string): ParsedLine | null {
	const line = stripComment(raw);
	if (line.trim() === "") return null;

	const indent = line.length - line.trimStart().length;
	let content = line.trimStart();

	const isArrayItem = content.startsWith("- ");
	if (isArrayItem) {
		content = content.slice(2);
	}

	// Key: value pair
	const colonIdx = findUnquotedColon(content);
	if (colonIdx !== -1) {
		const key = content.slice(0, colonIdx).trim();
		const rawValue = content.slice(colonIdx + 1).trim();

		if (rawValue === "") {
			return { indent, isArrayItem, key, value: null, hasNestedBlock: true };
		}

		return { indent, isArrayItem, key, value: parseValue(rawValue), hasNestedBlock: false };
	}

	// Bare scalar (e.g. array item that is just a value: `- hello`)
	const rawValue = content.trim();
	return {
		indent,
		isArrayItem,
		key: null,
		value: parseValue(rawValue),
		hasNestedBlock: false,
	};
}

/**
 * Find the index of the first colon that acts as a key-value separator.
 * A separator colon MUST be followed by a space, end-of-string, or tab
 * (to distinguish from URLs like http://...).
 */
function findUnquotedColon(s: string): number {
	let inSingle = false;
	let inDouble = false;

	for (let i = 0; i < s.length; i++) {
		const ch = s[i];
		if (ch === "'" && !inDouble) {
			inSingle = !inSingle;
		} else if (ch === '"' && !inSingle) {
			inDouble = !inDouble;
		} else if (ch === ":" && !inSingle && !inDouble) {
			const next = s[i + 1];
			if (next === undefined || next === " " || next === "\t") {
				return i;
			}
		}
	}
	return -1;
}

// ---------------------------------------------------------------------------
// YAML document builder
// ---------------------------------------------------------------------------

interface StackFrame {
	indent: number;
	// biome-ignore lint/suspicious/noExplicitAny: internal parser state
	container: Record<string, any> | any[];
	/** For array-of-objects: the current object being populated */
	// biome-ignore lint/suspicious/noExplicitAny: internal parser state
	currentItem?: Record<string, any>;
}

/** Look ahead past blank/comment lines and return the next content line, or null. */
function peekNextContentLine(lines: string[], currentIdx: number): string | null {
	for (let i = currentIdx + 1; i < lines.length; i++) {
		const stripped = stripComment(lines[i]).trim();
		if (stripped !== "") return lines[i];
	}
	return null;
}

/**
 * Resolve the target object for a key-value assignment inside the parser.
 * Returns null if the token should be skipped.
 */
// biome-ignore lint/suspicious/noExplicitAny: internal parser state
function resolveTarget(frame: StackFrame): Record<string, any> | null {
	if (Array.isArray(frame.container)) {
		return frame.currentItem ?? null;
	}
	return frame.container;
}

/** Handle an array item token inside the YAML parser. */
function handleArrayItem(token: ParsedLine, frame: StackFrame, stack: StackFrame[]): void {
	// biome-ignore lint/suspicious/noExplicitAny: internal parser state
	const arr: any[] = Array.isArray(frame.container) ? frame.container : [];

	if (token.key === null) {
		// Scalar array item (e.g. `- hello`)
		arr.push(token.value);
		return;
	}

	// Array item is a mapping (e.g. `- name: foo`)
	// biome-ignore lint/suspicious/noExplicitAny: internal parser state
	const obj: Record<string, any> = {};
	obj[token.key] = token.hasNestedBlock ? undefined : token.value;
	arr.push(obj);

	// Push a frame for this mapping so subsequent indented keys attach here
	stack.push({
		indent: token.indent + 2,
		container: arr,
		currentItem: obj,
	});

	if (token.hasNestedBlock) {
		// biome-ignore lint/suspicious/noExplicitAny: internal parser state
		const nested: Record<string, any> = {};
		obj[token.key] = nested;
		stack.push({ indent: token.indent + 4, container: nested });
	}
}

/** Handle a key-value token (non-array-item) inside the YAML parser. */
function handleKeyValue(
	token: ParsedLine,
	lines: string[],
	rawLine: string,
	// biome-ignore lint/suspicious/noExplicitAny: internal parser state
	target: Record<string, any>,
	stack: StackFrame[],
): void {
	if (!token.hasNestedBlock) {
		target[token.key as string] = token.value;
		return;
	}

	// Peek at subsequent lines to determine if the nested block is an array or mapping
	const lineIdx = lines.indexOf(rawLine);
	const nextLine = peekNextContentLine(lines, lineIdx);

	if (nextLine?.trimStart().startsWith("- ")) {
		// biome-ignore lint/suspicious/noExplicitAny: internal parser state
		const arr: any[] = [];
		target[token.key as string] = arr;
		stack.push({ indent: token.indent + 2, container: arr });
	} else {
		// biome-ignore lint/suspicious/noExplicitAny: internal parser state
		const nested: Record<string, any> = {};
		target[token.key as string] = nested;
		stack.push({ indent: token.indent + 2, container: nested });
	}
}

/**
 * Parse a YAML string into a plain JS object.
 * Supports the subset required for AgentBus config files.
 */
export function parseYaml(text: string): Record<string, unknown> {
	const lines = text.split("\n");
	// biome-ignore lint/suspicious/noExplicitAny: root container
	const root: Record<string, any> = {};
	const stack: StackFrame[] = [{ indent: -1, container: root }];

	/** Pop frames until we find one whose indent is strictly less than `indent`. */
	function popToParent(indent: number): void {
		while (stack.length > 1 && stack[stack.length - 1].indent >= indent) {
			stack.pop();
		}
	}

	for (const rawLine of lines) {
		const token = tokenizeLine(rawLine);
		if (!token) continue;

		popToParent(token.indent);
		const frame = stack[stack.length - 1];

		if (token.isArrayItem) {
			handleArrayItem(token, frame, stack);
			continue;
		}

		if (token.key !== null) {
			const target = resolveTarget(frame);
			if (!target) continue;
			handleKeyValue(token, lines, rawLine, target, stack);
		}
	}

	return root;
}

// ---------------------------------------------------------------------------
// loadConfig
// ---------------------------------------------------------------------------

/** Load and parse config from a YAML file. */
export function loadConfig(options?: ConfigFileOptions): RawConfig {
	const configPath = options?.path ?? resolve(process.cwd(), "agentbus.config.yaml");

	let raw: RawConfig = {};

	try {
		const content = readFileSync(configPath, "utf-8");
		const parsed = parseYaml(content);
		raw = parsed as unknown as RawConfig;
	} catch (err: unknown) {
		// If the file doesn't exist, return empty config (graceful)
		if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
			return options?.overrides ? { ...raw, ...options.overrides } : raw;
		}
		throw err;
	}

	// Merge overrides on top
	if (options?.overrides) {
		raw = deepMerge(
			raw as unknown as Record<string, unknown>,
			options.overrides as unknown as Record<string, unknown>,
		) as unknown as RawConfig;
	}

	return raw;
}

// ---------------------------------------------------------------------------
// resolveConfig
// ---------------------------------------------------------------------------

/** Convert raw config into AgentBusConfig with real adapter instances. */
export function resolveConfig(raw: RawConfig): AgentBusConfig {
	const config: AgentBusConfig = {};

	if (raw.port !== undefined) {
		config.port = raw.port;
	}

	if (raw.routes) {
		config.routes = raw.routes.map<Route>((r) => ({
			pattern: r.pattern,
			handler: r.handler,
			priority: r.priority,
		}));
	}

	if (raw.handlers) {
		config.handlers = raw.handlers.map<EventHandler>((h) => {
			if (h.type === "http") {
				const adapter = new HttpAgentAdapter({
					name: h.name,
					url: h.url,
					timeout: h.timeout,
					maxRetries: h.retries,
					headers: h.headers,
				});

				return {
					name: h.name,
					pattern: h.pattern,
					handle: async (ctx: HandlerContext): Promise<HandlerResult> => {
						return adapter.dispatch(ctx.event);
					},
				};
			}

			throw new Error(`Unknown handler type: ${h.type}`);
		});

		config.agents = raw.handlers
			.filter((h) => h.type === "http")
			.map((h) => {
				return new HttpAgentAdapter({
					name: h.name,
					url: h.url,
					timeout: h.timeout,
					maxRetries: h.retries,
					headers: h.headers,
				});
			});
	}

	if (raw.queue) {
		switch (raw.queue.type) {
			case "memory":
				config.queue = new MemoryQueue();
				break;
			case "bullmq":
				throw new Error(
					"BullMQ queue adapter is not yet implemented. Use 'memory' or provide a custom adapter.",
				);
			default:
				throw new Error(`Unknown queue type: ${raw.queue.type}`);
		}
	}

	if (raw.store) {
		switch (raw.store.type) {
			case "memory":
			case "sqlite":
				config.store = new SqliteEventStore();
				break;
			case "postgresql":
				throw new Error(
					"PostgreSQL store adapter is not yet implemented. Use 'memory'/'sqlite' or provide a custom adapter.",
				);
			default:
				throw new Error(`Unknown store type: ${raw.store.type}`);
		}
	}

	return config;
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

/** Deep merge b into a (b wins on conflicts). Returns a new object. */
function deepMerge(
	a: Record<string, unknown>,
	b: Record<string, unknown>,
): Record<string, unknown> {
	const result: Record<string, unknown> = { ...a };

	for (const key of Object.keys(b)) {
		const av = a[key];
		const bv = b[key];

		if (
			av !== null &&
			bv !== null &&
			typeof av === "object" &&
			typeof bv === "object" &&
			!Array.isArray(av) &&
			!Array.isArray(bv)
		) {
			result[key] = deepMerge(av as Record<string, unknown>, bv as Record<string, unknown>);
		} else {
			result[key] = bv;
		}
	}

	return result;
}
