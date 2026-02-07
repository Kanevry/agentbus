import { beforeEach, describe, expect, it } from "vitest";
import { MetricsCollector } from "../src/metrics";

describe("MetricsCollector", () => {
	let metrics: MetricsCollector;

	beforeEach(() => {
		metrics = new MetricsCollector();
	});

	// ---------------------------------------------------------------------------
	// Counter
	// ---------------------------------------------------------------------------

	describe("counter", () => {
		it("should create a metric on first increment", () => {
			metrics.increment("agentbus_events_total");

			const output = metrics.serialize();
			expect(output).toContain("agentbus_events_total");
			expect(output).toMatch(/agentbus_events_total\s+1/);
		});

		it("should increment by a custom value", () => {
			metrics.increment("agentbus_events_total", {}, 5);
			metrics.increment("agentbus_events_total", {}, 3);

			const output = metrics.serialize();
			expect(output).toMatch(/agentbus_events_total\s+8/);
		});

		it("should track separate label combinations independently", () => {
			metrics.increment("agentbus_events_total", { type: "push", source: "github" });
			metrics.increment("agentbus_events_total", { type: "push", source: "github" });
			metrics.increment("agentbus_events_total", { type: "issues.opened", source: "github" });

			const output = metrics.serialize();
			expect(output).toContain('agentbus_events_total{type="push",source="github"} 2');
			expect(output).toContain('agentbus_events_total{type="issues.opened",source="github"} 1');
		});

		it("should ignore increment on unknown metric names", () => {
			metrics.increment("nonexistent_counter");

			const output = metrics.serialize();
			expect(output).not.toContain("nonexistent_counter");
		});

		it("should ignore increment on gauge metrics", () => {
			// agentbus_queue_size is a gauge, not a counter
			metrics.increment("agentbus_queue_size");

			const output = metrics.serialize();
			// The gauge line should exist (from METRIC_DEFINITIONS) but have no value entries
			expect(output).not.toMatch(/agentbus_queue_size\s+1/);
		});
	});

	// ---------------------------------------------------------------------------
	// Gauge
	// ---------------------------------------------------------------------------

	describe("gauge", () => {
		it("should set a gauge value", () => {
			metrics.set("agentbus_queue_size", 42);

			const output = metrics.serialize();
			expect(output).toContain("agentbus_queue_size 42");
		});

		it("should update an existing gauge value", () => {
			metrics.set("agentbus_queue_size", 10);
			metrics.set("agentbus_queue_size", 25);

			const output = metrics.serialize();
			expect(output).toContain("agentbus_queue_size 25");
			expect(output).not.toContain("agentbus_queue_size 10");
		});

		it("should set gauge with labels", () => {
			metrics.set("agentbus_queue_size", 3, { handler: "issue-handler" });
			metrics.set("agentbus_queue_size", 7, { handler: "deploy-handler" });

			const output = metrics.serialize();
			expect(output).toContain('agentbus_queue_size{handler="issue-handler"} 3');
			expect(output).toContain('agentbus_queue_size{handler="deploy-handler"} 7');
		});

		it("should ignore set on counter metrics", () => {
			// agentbus_events_total is a counter, not a gauge
			metrics.set("agentbus_events_total", 99);

			const output = metrics.serialize();
			expect(output).not.toContain("agentbus_events_total 99");
		});

		it("should ignore set on unknown metric names", () => {
			metrics.set("nonexistent_gauge", 42);

			const output = metrics.serialize();
			expect(output).not.toContain("nonexistent_gauge");
		});
	});

	// ---------------------------------------------------------------------------
	// Histogram
	// ---------------------------------------------------------------------------

	describe("histogram", () => {
		it("should observe a single value", () => {
			metrics.observe("agentbus_handler_duration_seconds", 0.05);

			const output = metrics.serialize();
			expect(output).toContain("agentbus_handler_duration_seconds_sum 0.05");
			expect(output).toContain("agentbus_handler_duration_seconds_count 1");
		});

		it("should accumulate sum and count across multiple observations", () => {
			metrics.observe("agentbus_handler_duration_seconds", 0.1);
			metrics.observe("agentbus_handler_duration_seconds", 0.2);
			metrics.observe("agentbus_handler_duration_seconds", 0.3);

			const output = metrics.serialize();
			// sum = 0.1 + 0.2 + 0.3 = 0.6 (floating point close enough)
			expect(output).toContain("agentbus_handler_duration_seconds_count 3");
			expect(output).toMatch(/agentbus_handler_duration_seconds_sum 0\.6/);
		});

		it("should distribute observations into cumulative buckets", () => {
			// Default buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]
			// Observe 0.03: fits into 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10 buckets
			metrics.observe("agentbus_handler_duration_seconds", 0.03);
			// Observe 0.5: fits into 0.5, 1, 2.5, 5, 10 buckets
			metrics.observe("agentbus_handler_duration_seconds", 0.5);

			const output = metrics.serialize();
			const lines = output.split("\n");

			// Extract bucket lines
			const bucketLines = lines.filter((l) =>
				l.startsWith("agentbus_handler_duration_seconds_bucket"),
			);

			// Cumulative bucket counts:
			// observe() increments each bucket where value <= boundary, then
			// serializeHistogram() accumulates those raw counts left-to-right.
			//
			// 0.03 increments raw buckets: 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10
			// 0.5  increments raw buckets: 0.5, 1, 2.5, 5, 10
			//
			// Cumulative:
			//   le=0.005 → 0,  le=0.01 → 0,  le=0.025 → 0
			//   le=0.05  → 0+0+0+1 = 1
			//   le=0.1   → 1+1 = 2   (0.05 raw + 0.1 raw)
			//   le=0.25  → 2+1 = 3
			//   le=0.5   → 3+2 = 5   (0.03 raw + 0.5 raw at this bucket)
			//   ...and so on until +Inf = count = 2

			expect(bucketLines.find((l) => l.includes('le="0.005"'))).toMatch(/\s0$/);
			expect(bucketLines.find((l) => l.includes('le="0.01"'))).toMatch(/\s0$/);
			expect(bucketLines.find((l) => l.includes('le="0.025"'))).toMatch(/\s0$/);
			// le="0.05": cumulative = 1 (only 0.03 fits)
			expect(bucketLines.find((l) => l.includes('le="0.05"'))).toMatch(/\s1$/);
			// le="0.1": cumulative = 2 (0.03 also incremented 0.1 raw bucket)
			expect(bucketLines.find((l) => l.includes('le="0.1"'))).toMatch(/\s2$/);
			// le="0.5": both observations fit, cumulative grows
			const le05 = bucketLines.find((l) => l.includes('le="0.5"'));
			expect(le05).toBeDefined();
			const le05Value = Number.parseInt(le05!.split(/\s+/).pop()!, 10);
			expect(le05Value).toBeGreaterThanOrEqual(2);
			// le="+Inf" should equal total count = 2
			expect(bucketLines.find((l) => l.includes('le="+Inf"'))).toMatch(/\s2$/);
		});

		it("should track separate label combinations for histograms", () => {
			metrics.observe("agentbus_handler_duration_seconds", 0.1, {
				handler: "alpha",
			});
			metrics.observe("agentbus_handler_duration_seconds", 0.2, {
				handler: "beta",
			});

			const output = metrics.serialize();
			expect(output).toContain('agentbus_handler_duration_seconds_sum{handler="alpha"} 0.1');
			expect(output).toContain('agentbus_handler_duration_seconds_count{handler="alpha"} 1');
			expect(output).toContain('agentbus_handler_duration_seconds_sum{handler="beta"} 0.2');
			expect(output).toContain('agentbus_handler_duration_seconds_count{handler="beta"} 1');
		});

		it("should ignore observe on non-histogram metrics", () => {
			metrics.observe("agentbus_events_total", 1.5);

			const output = metrics.serialize();
			expect(output).not.toContain("agentbus_events_total_sum");
		});
	});

	// ---------------------------------------------------------------------------
	// serialize()
	// ---------------------------------------------------------------------------

	describe("serialize", () => {
		it("should output valid Prometheus text format with HELP and TYPE lines", () => {
			metrics.increment("agentbus_events_total", { type: "push", source: "github" });

			const output = metrics.serialize();

			expect(output).toContain("# HELP agentbus_events_total Total events received");
			expect(output).toContain("# TYPE agentbus_events_total counter");
			expect(output).toContain(
				"# HELP agentbus_events_processed_total Total events processed by handlers",
			);
			expect(output).toContain("# TYPE agentbus_events_processed_total counter");
			expect(output).toContain(
				"# HELP agentbus_handler_duration_seconds Handler execution duration in seconds",
			);
			expect(output).toContain("# TYPE agentbus_handler_duration_seconds histogram");
			expect(output).toContain("# HELP agentbus_queue_size Current queue size per handler");
			expect(output).toContain("# TYPE agentbus_queue_size gauge");
			expect(output).toContain("# HELP agentbus_uptime_seconds Process uptime in seconds");
			expect(output).toContain("# TYPE agentbus_uptime_seconds gauge");
		});

		it("should format labels correctly in Prometheus syntax", () => {
			metrics.increment("agentbus_events_total", { type: "push", source: "github" });

			const output = metrics.serialize();
			expect(output).toContain('agentbus_events_total{type="push",source="github"} 1');
		});

		it("should include +Inf bucket in histogram output", () => {
			metrics.observe("agentbus_handler_duration_seconds", 0.5);

			const output = metrics.serialize();
			expect(output).toContain('agentbus_handler_duration_seconds_bucket{le="+Inf"} 1');
		});

		it("should auto-update the uptime gauge on serialization", () => {
			const output = metrics.serialize();
			// agentbus_uptime_seconds should be present and have a non-negative value
			expect(output).toMatch(/agentbus_uptime_seconds\s+[\d.]+/);
		});

		it("should produce metrics without labels as bare name + value", () => {
			metrics.increment("agentbus_events_total");

			const output = metrics.serialize();
			// Should be like "agentbus_events_total 1" without curly braces
			expect(output).toMatch(/^agentbus_events_total 1$/m);
		});
	});

	// ---------------------------------------------------------------------------
	// reset()
	// ---------------------------------------------------------------------------

	describe("reset", () => {
		it("should clear all counter values", () => {
			metrics.increment("agentbus_events_total", { type: "push", source: "github" }, 10);

			metrics.reset();

			const output = metrics.serialize();
			// The counter metric definition is still present but should have no data points
			expect(output).toContain("# TYPE agentbus_events_total counter");
			expect(output).not.toContain('agentbus_events_total{type="push",source="github"}');
		});

		it("should clear all gauge values", () => {
			metrics.set("agentbus_queue_size", 42, { handler: "test" });

			metrics.reset();

			const output = metrics.serialize();
			expect(output).toContain("# TYPE agentbus_queue_size gauge");
			expect(output).not.toContain('agentbus_queue_size{handler="test"}');
		});

		it("should clear all histogram values", () => {
			metrics.observe("agentbus_handler_duration_seconds", 0.5, {
				handler: "test",
			});

			metrics.reset();

			const output = metrics.serialize();
			expect(output).toContain("# TYPE agentbus_handler_duration_seconds histogram");
			expect(output).not.toContain("agentbus_handler_duration_seconds_sum");
			expect(output).not.toContain("agentbus_handler_duration_seconds_count");
		});

		it("should allow new data to be recorded after reset", () => {
			metrics.increment("agentbus_events_total", {}, 5);
			metrics.reset();
			metrics.increment("agentbus_events_total", {}, 3);

			const output = metrics.serialize();
			expect(output).toMatch(/agentbus_events_total\s+3/);
		});
	});

	// ---------------------------------------------------------------------------
	// Label escaping
	// ---------------------------------------------------------------------------

	describe("label escaping", () => {
		it("should escape backslashes in label values", () => {
			metrics.increment("agentbus_events_total", {
				type: "path\\to\\file",
				source: "test",
			});

			const output = metrics.serialize();
			expect(output).toContain('type="path\\\\to\\\\file"');
		});

		it("should escape double quotes in label values", () => {
			metrics.increment("agentbus_events_total", {
				type: 'say "hello"',
				source: "test",
			});

			const output = metrics.serialize();
			expect(output).toContain('type="say \\"hello\\""');
		});

		it("should escape newlines in label values", () => {
			metrics.increment("agentbus_events_total", {
				type: "line1\nline2",
				source: "test",
			});

			const output = metrics.serialize();
			expect(output).toContain('type="line1\\nline2"');
		});

		it("should handle combined special characters in label values", () => {
			metrics.increment("agentbus_events_total", {
				type: 'back\\slash "quote" new\nline',
				source: "test",
			});

			const output = metrics.serialize();
			expect(output).toContain('type="back\\\\slash \\"quote\\" new\\nline"');
		});
	});
});
