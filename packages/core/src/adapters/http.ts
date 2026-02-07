import type { AgentAdapter, Event, HandlerResult } from "../types";

export interface HttpAdapterConfig {
	/** Name for this adapter */
	name: string;
	/** Target URL to POST events to */
	url: string;
	/** Request timeout in ms (default: 30000) */
	timeout?: number;
	/** Max retries (default: 3) */
	maxRetries?: number;
	/** Base delay for exponential backoff in ms (default: 1000) */
	retryDelay?: number;
	/** Custom headers to include */
	headers?: Record<string, string>;
	/** Health check path (appended to url, default: /health) */
	healthPath?: string;
}

const DEFAULT_TIMEOUT = 30_000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_DELAY = 1_000;
const DEFAULT_HEALTH_PATH = "/health";

const RETRYABLE_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504]);

export class HttpAgentAdapter implements AgentAdapter {
	public readonly name: string;

	private readonly url: string;
	private readonly timeout: number;
	private readonly maxRetries: number;
	private readonly retryDelay: number;
	private readonly headers: Record<string, string>;
	private readonly healthUrl: string;

	constructor(config: HttpAdapterConfig) {
		this.name = config.name;
		this.url = config.url.replace(/\/+$/, "");
		this.timeout = config.timeout ?? DEFAULT_TIMEOUT;
		this.maxRetries = config.maxRetries ?? DEFAULT_MAX_RETRIES;
		this.retryDelay = config.retryDelay ?? DEFAULT_RETRY_DELAY;
		this.headers = {
			"Content-Type": "application/json",
			...config.headers,
		};

		const healthPath = config.healthPath ?? DEFAULT_HEALTH_PATH;
		const normalizedPath = healthPath.startsWith("/") ? healthPath : `/${healthPath}`;
		this.healthUrl = `${this.url}${normalizedPath}`;
	}

	async dispatch(event: Event): Promise<HandlerResult> {
		const body = JSON.stringify({
			id: event.id,
			source: event.source,
			type: event.type,
			payload: event.payload,
			timestamp: event.timestamp.toISOString(),
			metadata: event.metadata,
		});

		let lastError: string | undefined;

		for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
			if (attempt > 0) {
				const delay = this.calculateBackoff(attempt);
				await this.sleep(delay);
			}

			try {
				const response = await this.fetchWithTimeout(this.url, {
					method: "POST",
					headers: this.headers,
					body,
				});

				if (response.ok) {
					let data: unknown;
					try {
						data = await response.json();
					} catch {
						// Response may not be JSON — that is acceptable
						data = undefined;
					}
					return {
						success: true,
						data,
					};
				}

				const retryable = RETRYABLE_STATUS_CODES.has(response.status);
				lastError = `HTTP ${response.status}: ${response.statusText}`;

				// Try to extract error body for better diagnostics
				try {
					const errorBody = await response.text();
					if (errorBody) {
						lastError = `HTTP ${response.status}: ${errorBody}`;
					}
				} catch {
					// Ignore body read errors
				}

				// Non-retryable status — fail immediately
				if (!retryable) {
					return {
						success: false,
						error: `[${this.name}] ${lastError}`,
						retryable: false,
					};
				}

				// Retryable status but exhausted retries — will fall through
			} catch (error: unknown) {
				if (error instanceof DOMException && error.name === "AbortError") {
					lastError = `Request timed out after ${this.timeout}ms`;
				} else if (error instanceof TypeError) {
					// Network errors (DNS failure, connection refused, etc.)
					lastError = `Network error: ${error.message}`;
				} else if (error instanceof Error) {
					lastError = error.message;
				} else {
					lastError = String(error);
				}

				// Network/timeout errors are retryable — continue loop
			}
		}

		// All retries exhausted
		return {
			success: false,
			error: `[${this.name}] Failed after ${this.maxRetries + 1} attempts: ${lastError}`,
			retryable: true,
		};
	}

	async healthCheck(): Promise<boolean> {
		try {
			const response = await this.fetchWithTimeout(this.healthUrl, {
				method: "GET",
				headers: this.headers,
			});
			return response.ok;
		} catch {
			return false;
		}
	}

	private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
		const controller = new AbortController();
		const timeoutId = setTimeout(() => controller.abort(), this.timeout);

		try {
			return await fetch(url, {
				...init,
				signal: controller.signal,
			});
		} finally {
			clearTimeout(timeoutId);
		}
	}

	/**
	 * Exponential backoff with jitter.
	 * delay = retryDelay * 2^(attempt-1) + random jitter (0-500ms)
	 * Capped at 30 seconds.
	 */
	private calculateBackoff(attempt: number): number {
		const exponential = this.retryDelay * 2 ** (attempt - 1);
		const jitter = Math.random() * 500;
		return Math.min(exponential + jitter, 30_000);
	}

	private sleep(ms: number): Promise<void> {
		return new Promise((resolve) => setTimeout(resolve, ms));
	}
}
