// ---------------------------------------------------------------------------
// GitHub Handler Configuration
// ---------------------------------------------------------------------------

export interface GitHubHandlerConfig {
	/**
	 * Optional webhook secret for signature verification.
	 * When set, the handler will validate HMAC-SHA256 signatures
	 * before processing events.
	 */
	webhookSecret?: string;

	/**
	 * List of GitHub event types to handle.
	 * If not provided, all event types are handled.
	 *
	 * @example ["push", "pull_request", "issues"]
	 */
	events?: string[];
}

// ---------------------------------------------------------------------------
// Common GitHub payload fields
// ---------------------------------------------------------------------------

export interface GitHubRepository {
	id: number;
	name: string;
	full_name: string;
	owner: GitHubUser;
	html_url: string;
	default_branch: string;
	private: boolean;
}

export interface GitHubUser {
	login: string;
	id: number;
	avatar_url: string;
	html_url: string;
	type: string;
}

export interface GitHubCommit {
	id: string;
	message: string;
	timestamp: string;
	url: string;
	author: {
		name: string;
		email: string;
		username?: string;
	};
	added: string[];
	removed: string[];
	modified: string[];
}

export interface GitHubLabel {
	id: number;
	name: string;
	color: string;
	description?: string;
}

// ---------------------------------------------------------------------------
// Push event
// ---------------------------------------------------------------------------

export interface GitHubPushPayload {
	ref: string;
	before: string;
	after: string;
	created: boolean;
	deleted: boolean;
	forced: boolean;
	compare: string;
	commits: GitHubCommit[];
	head_commit: GitHubCommit | null;
	repository: GitHubRepository;
	sender: GitHubUser;
	pusher: {
		name: string;
		email: string;
	};
}

// ---------------------------------------------------------------------------
// Pull request event
// ---------------------------------------------------------------------------

export interface GitHubPullRequest {
	id: number;
	number: number;
	title: string;
	body: string | null;
	state: string;
	html_url: string;
	user: GitHubUser;
	head: {
		ref: string;
		sha: string;
		repo: GitHubRepository;
	};
	base: {
		ref: string;
		sha: string;
		repo: GitHubRepository;
	};
	merged: boolean;
	merged_by: GitHubUser | null;
	draft: boolean;
	labels: GitHubLabel[];
}

export interface GitHubPRPayload {
	action: string;
	number: number;
	pull_request: GitHubPullRequest;
	repository: GitHubRepository;
	sender: GitHubUser;
}

// ---------------------------------------------------------------------------
// Issue event
// ---------------------------------------------------------------------------

export interface GitHubIssue {
	id: number;
	number: number;
	title: string;
	body: string | null;
	state: string;
	html_url: string;
	user: GitHubUser;
	labels: GitHubLabel[];
	assignees: GitHubUser[];
}

export interface GitHubIssuePayload {
	action: string;
	issue: GitHubIssue;
	repository: GitHubRepository;
	sender: GitHubUser;
}

// ---------------------------------------------------------------------------
// Check run event
// ---------------------------------------------------------------------------

export interface GitHubCheckRun {
	id: number;
	name: string;
	status: string;
	conclusion: string | null;
	html_url: string;
	head_sha: string;
	started_at: string;
	completed_at: string | null;
}

export interface GitHubCheckRunPayload {
	action: string;
	check_run: GitHubCheckRun;
	repository: GitHubRepository;
	sender: GitHubUser;
}

// ---------------------------------------------------------------------------
// Workflow run event
// ---------------------------------------------------------------------------

export interface GitHubWorkflowRun {
	id: number;
	name: string;
	head_branch: string;
	head_sha: string;
	status: string;
	conclusion: string | null;
	html_url: string;
	workflow_id: number;
	run_number: number;
	run_attempt: number;
	event: string;
	created_at: string;
	updated_at: string;
}

export interface GitHubWorkflowRunPayload {
	action: string;
	workflow_run: GitHubWorkflowRun;
	repository: GitHubRepository;
	sender: GitHubUser;
}

// ---------------------------------------------------------------------------
// Union type for all supported payloads
// ---------------------------------------------------------------------------

export type GitHubPayload =
	| GitHubPushPayload
	| GitHubPRPayload
	| GitHubIssuePayload
	| GitHubCheckRunPayload
	| GitHubWorkflowRunPayload;
