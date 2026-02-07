type MetricType = "counter" | "gauge" | "histogram";

interface MetricDefinition {
	name: string;
	help: string;
	type: MetricType;
	buckets?: number[];
}

interface MetricValue {
	value: number;
	labels: Record<string, string>;
}

interface HistogramValue {
	sum: number;
	count: number;
	buckets: Map<number, number>;
	labels: Record<string, string>;
}

const DEFAULT_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

const METRIC_DEFINITIONS: MetricDefinition[] = [
	{
		name: "agentbus_events_total",
		help: "Total events received",
		type: "counter",
	},
	{
		name: "agentbus_events_processed_total",
		help: "Total events processed by handlers",
		type: "counter",
	},
	{
		name: "agentbus_handler_duration_seconds",
		help: "Handler execution duration in seconds",
		type: "histogram",
		buckets: DEFAULT_BUCKETS,
	},
	{
		name: "agentbus_queue_size",
		help: "Current queue size per handler",
		type: "gauge",
	},
	{
		name: "agentbus_uptime_seconds",
		help: "Process uptime in seconds",
		type: "gauge",
	},
];

function labelsToKey(labels: Record<string, string>): string {
	const sorted = Object.keys(labels).sort();
	return sorted.map((k) => `${k}=${labels[k]}`).join(",");
}

function formatLabels(labels: Record<string, string>): string {
	const entries = Object.entries(labels);
	if (entries.length === 0) return "";
	const parts = entries.map(([k, v]) => `${k}="${escapeLabel(v)}"`);
	return `{${parts.join(",")}}`;
}

function escapeLabel(value: string): string {
	return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

export class MetricsCollector {
	private definitions: Map<string, MetricDefinition> = new Map();
	private counters: Map<string, Map<string, MetricValue>> = new Map();
	private gauges: Map<string, Map<string, MetricValue>> = new Map();
	private histograms: Map<string, Map<string, HistogramValue>> = new Map();
	private startTime: number;

	constructor() {
		this.startTime = Date.now();

		for (const def of METRIC_DEFINITIONS) {
			this.definitions.set(def.name, def);
			switch (def.type) {
				case "counter":
					this.counters.set(def.name, new Map());
					break;
				case "gauge":
					this.gauges.set(def.name, new Map());
					break;
				case "histogram":
					this.histograms.set(def.name, new Map());
					break;
			}
		}
	}

	increment(name: string, labels: Record<string, string> = {}, value = 1): void {
		const def = this.definitions.get(name);
		if (!def || def.type !== "counter") return;

		const metrics = this.counters.get(name);
		if (!metrics) return;

		const key = labelsToKey(labels);
		const existing = metrics.get(key);
		if (existing) {
			existing.value += value;
		} else {
			metrics.set(key, { value, labels: { ...labels } });
		}
	}

	set(name: string, value: number, labels: Record<string, string> = {}): void {
		const def = this.definitions.get(name);
		if (!def || def.type !== "gauge") return;

		const metrics = this.gauges.get(name);
		if (!metrics) return;

		const key = labelsToKey(labels);
		const existing = metrics.get(key);
		if (existing) {
			existing.value = value;
		} else {
			metrics.set(key, { value, labels: { ...labels } });
		}
	}

	observe(name: string, value: number, labels: Record<string, string> = {}): void {
		const def = this.definitions.get(name);
		if (!def || def.type !== "histogram") return;

		const metrics = this.histograms.get(name);
		if (!metrics) return;

		const buckets = def.buckets ?? DEFAULT_BUCKETS;
		const key = labelsToKey(labels);
		let existing = metrics.get(key);

		if (!existing) {
			const bucketMap = new Map<number, number>();
			for (const b of buckets) {
				bucketMap.set(b, 0);
			}
			existing = { sum: 0, count: 0, buckets: bucketMap, labels: { ...labels } };
			metrics.set(key, existing);
		}

		existing.sum += value;
		existing.count += 1;

		for (const b of buckets) {
			if (value <= b) {
				existing.buckets.set(b, (existing.buckets.get(b) ?? 0) + 1);
			}
		}
	}

	serialize(): string {
		const lines: string[] = [];

		// Update uptime gauge before serialization
		this.set("agentbus_uptime_seconds", (Date.now() - this.startTime) / 1000);

		for (const def of METRIC_DEFINITIONS) {
			lines.push(`# HELP ${def.name} ${def.help}`);
			lines.push(`# TYPE ${def.name} ${def.type}`);

			switch (def.type) {
				case "counter":
					this.serializeSimpleMetric(lines, def.name, this.counters.get(def.name));
					break;
				case "gauge":
					this.serializeSimpleMetric(lines, def.name, this.gauges.get(def.name));
					break;
				case "histogram":
					this.serializeHistogram(lines, def, this.histograms.get(def.name));
					break;
			}

			lines.push("");
		}

		return lines.join("\n");
	}

	private serializeSimpleMetric(
		lines: string[],
		name: string,
		metrics: Map<string, MetricValue> | undefined,
	): void {
		if (!metrics) return;
		for (const mv of metrics.values()) {
			lines.push(`${name}${formatLabels(mv.labels)} ${mv.value}`);
		}
	}

	private serializeHistogram(
		lines: string[],
		def: MetricDefinition,
		metrics: Map<string, HistogramValue> | undefined,
	): void {
		if (!metrics) return;
		const buckets = def.buckets ?? DEFAULT_BUCKETS;

		for (const hv of metrics.values()) {
			const lblStr = formatLabels(hv.labels);
			const lblPrefix = this.buildLabelPrefix(hv.labels);
			let cumulative = 0;

			for (const b of buckets) {
				cumulative += hv.buckets.get(b) ?? 0;
				lines.push(`${def.name}_bucket{${lblPrefix}le="${b}"} ${cumulative}`);
			}

			lines.push(`${def.name}_bucket{${lblPrefix}le="+Inf"} ${hv.count}`);
			lines.push(`${def.name}_sum${lblStr} ${hv.sum}`);
			lines.push(`${def.name}_count${lblStr} ${hv.count}`);
		}
	}

	private buildLabelPrefix(labels: Record<string, string>): string {
		if (Object.keys(labels).length === 0) return "";
		return `${Object.entries(labels)
			.map(([k, v]) => `${k}="${escapeLabel(v)}"`)
			.join(",")},`;
	}

	reset(): void {
		for (const metrics of this.counters.values()) {
			metrics.clear();
		}
		for (const metrics of this.gauges.values()) {
			metrics.clear();
		}
		for (const metrics of this.histograms.values()) {
			metrics.clear();
		}
		this.startTime = Date.now();
	}
}
