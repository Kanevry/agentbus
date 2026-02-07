import type { Event, Route } from "./types";

export class Router {
	private routes: Route[] = [];

	constructor(routes: Route[] = []) {
		this.routes = [...routes];
		this.routes.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
	}

	addRoute(route: Route): void {
		this.routes.push(route);
		this.routes.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
	}

	removeRoute(pattern: string): void {
		this.routes = this.routes.filter((r) => r.pattern !== pattern);
	}

	match(event: Event): string[] {
		const eventKey = `${event.source}:${event.type}`;
		const matched: string[] = [];

		for (const route of this.routes) {
			if (this.matchPattern(route.pattern, eventKey)) {
				matched.push(route.handler);
			}
		}

		return matched;
	}

	private matchPattern(pattern: string, value: string): boolean {
		// Convert glob pattern to regex
		const regexStr = pattern
			.replace(/\./g, "\\.")
			.replace(/\*\*/g, "§DOUBLESTAR§")
			.replace(/\*/g, "[^:]*")
			.replace(/§DOUBLESTAR§/g, ".*");

		const regex = new RegExp(`^${regexStr}$`);
		return regex.test(value);
	}

	getRoutes(): Route[] {
		return [...this.routes];
	}
}
