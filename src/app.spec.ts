import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, expect, test, vi } from "vitest";

const address = "0x" + "ba".repeat(20);
const txHash = "0x" + "71".repeat(32);
const slot = "0x" + "00".repeat(32);
const value = "0x" + "00".repeat(30) + "2710";

const steps = [
	"ready",
	"block",
	"deploy",
	"mineDeployment",
	"read",
	"write",
	"mineUpdate",
	"receipt",
	"confirm",
	"account",
	"storage",
] as const;
type Step = (typeof steps)[number];
type Storage = Record<string, string | bigint>;
type Scenario = {
	factoryError?: Error;
	responses?: Partial<Record<Step, unknown>>;
	reject?: Step;
	hold?: Step;
};

function gate() {
	let open!: () => void;
	const promise = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { open, promise };
}

class ElementStub {
	readonly attributes = new Map<string, string>();
	readonly children: ElementStub[] = [];
	readonly history: string[] = [];

	constructor(
		readonly tag: string,
		readonly changed: (event: string) => void,
	) {}

	set textContent(text: string) {
		this.history.push(text);
		this.changed(this.tag + ":text");
	}

	get textContent() {
		return this.history[this.history.length - 1] ?? "";
	}

	getAttribute(name: string) {
		return this.attributes.get(name) ?? null;
	}

	setAttribute(name: string, value: string) {
		this.attributes.set(name, value);
		this.changed(this.tag + ":" + name + "=" + value);
	}

	removeAttribute(name: string) {
		this.attributes.delete(name);
		this.changed(this.tag + ":remove-" + name);
	}

	append(...elements: ElementStub[]) {
		this.children.push(...elements);
		this.changed(this.tag + ":append");
	}
}

// Run the inline fallback even when the browser can't load main.ts.
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const startupScript = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];

function loadPage(status: ElementStub, retry: ElementStub) {
	if (!startupScript) throw new Error("Missing startup script");
	status.attributes.set("data-state", "loading");
	retry.attributes.set("hidden", "");
	const page = new EventTarget();
	runInNewContext(startupScript, {
		document: {
			querySelector: (selector: "#status" | "#retry") => ({ "#status": status, "#retry": retry })[selector],
			addEventListener: page.addEventListener.bind(page),
		},
	});
	return () => page.dispatchEvent(new Event("DOMContentLoaded"));
}

test("offers a retry when the entry module never starts", () => {
	const status = new ElementStub("status", () => {});
	const retry = new ElementStub("retry", () => {});
	const loaded = loadPage(status, retry);
	expect(status.textContent).toBe("Loading the demo…");
	expect(retry.attributes.has("hidden")).toBe(true);
	loaded();
	expect(status.getAttribute("data-state")).toBe("error");
	expect(status.textContent).toContain("Couldn’t load the demo");
	expect(retry.attributes.has("hidden")).toBe(false);
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.doUnmock("tevm");
	vi.doUnmock("tevm/common");
	vi.doUnmock("tevm/contract");
	vi.doUnmock("../contracts/Counter.s.sol");
	vi.resetModules();
});

// main.ts starts its async simulation on import. Observe completion through the
// final DOM write, so assertions do not depend on timers or a microtask count.
async function start(scenario: Scenario = {}) {
	vi.resetModules();
	const finished = gate();
	const entered = gate();
	const resume = gate();
	const events: string[] = [];
	const calls: Step[] = [];
	const failures: unknown[] = [];
	const changed = (event: string) => {
		events.push(event);
		if (
			event === "retry:remove-hidden" ||
			(event === "status:text" && status.attributes.get("data-state") === "success")
		) {
			finished.open();
		}
	};
	const node = (tag: string) => new ElementStub(tag, changed);
	const status = node("status");
	const retry = node("retry");
	const info = node("contractInfo");
	const loaded = loadPage(status, retry);
	info.attributes.set("hidden", "");
	const dom = {
		status,
		retry,
		contractInfo: info,
		storage: node("storage"),
		bytecode: node("bytecode"),
		address: node("address"),
		blocknumber: node("blocknumber"),
		nonce: node("nonce"),
		balance: node("balance"),
	};
	vi.stubGlobal("document", {
		querySelector: (selector: string) =>
			selector.startsWith("#") ? dom[selector.slice(1) as keyof typeof dom] : null,
		createElement: node,
	});
	const network = vi.fn(() => {
		throw new Error("unexpected fetch");
	});
	vi.stubGlobal("fetch", network);
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation((error) => failures.push(error));

	const responses: Record<Step, unknown> = {
		ready: undefined,
		block: 81n,
		deploy: { createdAddress: address },
		mineDeployment: {},
		read: { data: 420n, rawData: "0x01a4", executionGasUsed: 100n },
		write: { txHash },
		mineUpdate: {},
		receipt: { status: "success", blockNumber: 83n },
		confirm: { data: 10_000n },
		account: { nonce: 1n, balance: 25n },
		storage: { deployedBytecode: "0x6000", storage: { [slot]: value } },
		...scenario.responses,
	};
	const rejection = new Error("offline client failed at " + scenario.reject);
	async function perform(step: Step) {
		calls.push(step);
		events.push(step);
		if (scenario.hold === step) {
			entered.open();
			await resume.promise;
		}
		if (scenario.reject === step) throw rejection;
		return responses[step];
	}

	const client = {
		tevmReady: vi.fn(() => perform("ready")),
		getBlockNumber: vi.fn(() => perform("block")),
		tevmDeploy: vi.fn((_request: unknown) => perform("deploy")),
		tevmMine: vi.fn(() => perform(calls.includes("mineDeployment") ? "mineUpdate" : "mineDeployment")),
		tevmContract: vi.fn((request: { functionName: string }) =>
			perform(request.functionName === "set" ? "write" : calls.includes("read") ? "confirm" : "read"),
		),
		getTransactionReceipt: vi.fn((_request: unknown) => perform("receipt")),
		tevmGetAccount: vi.fn((request: { returnStorage?: boolean }) =>
			perform(request.returnStorage ? "storage" : "account"),
		),
	};
	const chain = { id: 10 };
	const transport = { kind: "offline" };
	const connect = vi.fn((_options: unknown) => transport);
	const http = vi.fn((_url: string) => connect);
	const createMemoryClient = vi.fn((_config: unknown) => {
		if (scenario.factoryError) throw scenario.factoryError;
		return client;
	});
	const deploy = vi.fn((initial: bigint) => ({ bytecode: "0x60", args: [initial] }));
	const withAddress = vi.fn((target: string) => ({
		read: { get: () => ({ address: target, functionName: "get" }) },
		write: {
			set: (next: bigint) => ({ address: target, functionName: "set", args: [next] }),
		},
	}));
	vi.doMock("tevm", () => ({ createMemoryClient, http, prefundedAccounts: [] }));
	vi.doMock("tevm/common", () => ({ optimism: chain }));
	vi.doMock("tevm/contract", () => ({ SimpleContract: { deploy, withAddress } }));
	vi.doMock("../contracts/Counter.s.sol", () => ({ Counter: {} }));

	await import("./main.ts");
	loaded();
	if (scenario.hold) await entered.promise;
	else await finished.promise;
	return {
		dom, calls, events, failures, rejection, client, network,
		chain, transport, connect, http, createMemoryClient, deploy, withAddress,
		async release() {
			resume.open();
			await finished.promise;
		},
	};
}

type App = Awaited<ReturnType<typeof start>>;

function expectFailure(app: App, last: Step, message = "The simulation could not finish.") {
	expect(app.calls).toEqual(steps.slice(0, steps.indexOf(last) + 1));
	expect(app.failures).toHaveLength(1);
	expect(app.dom.status.attributes.get("data-state")).toBe("error");
	expect(app.dom.status.textContent).toBe(message);
	expect(app.dom.retry.attributes.has("hidden")).toBe(false);
	expect(app.dom.contractInfo.attributes.has("hidden")).toBe(true);
	expect(app.network).not.toHaveBeenCalled();
}

test("initializes an Optimism fork with the configured transport and no network request", async () => {
	const app = await start();
	expect(app.http.mock.calls).toEqual([["https://mainnet.optimism.io"]]);
	expect(app.connect.mock.calls).toEqual([[{}]]);
	expect(app.createMemoryClient.mock.calls).toEqual([[
		{ common: app.chain, fork: { transport: app.transport } },
	]]);
	expect(app.network).not.toHaveBeenCalled();
});

test("routes the constructor and all contract calls through the created address", async () => {
	const target = "0x" + "94".repeat(20);
	const app = await start({ responses: { deploy: { createdAddress: target } } });
	expect(app.deploy.mock.calls).toEqual([[420n]]);
	expect(app.client.tevmDeploy.mock.calls).toEqual([[{ bytecode: "0x60", args: [420n] }]]);
	expect(app.withAddress.mock.calls).toEqual([[target]]);
	expect(app.client.tevmContract.mock.calls).toEqual([
		[{ address: target, functionName: "get" }],
		[{ address: target, functionName: "set", args: [10_000n], addToMempool: "on-success" }],
		[{ address: target, functionName: "get" }],
	]);
	expect(app.dom.address.textContent).toBe(target);
});

test("mines each transaction before consuming its result and requests storage only on refresh", async () => {
	const app = await start();
	expect(app.calls).toEqual(steps);
	expect(app.client.tevmMine.mock.calls).toEqual([[], []]);
	expect(app.client.getTransactionReceipt.mock.calls).toEqual([[{ hash: txHash }]]);
	expect(app.client.tevmGetAccount.mock.calls).toEqual([
		[{ address, throwOnFail: false }],
		[{ address, throwOnFail: false, returnStorage: true }],
	]);
});

test("progress uses the decoded getter value and final receipt block, not the startup block", async () => {
	const { dom, failures } = await start({ responses: { read: { data: 19n, rawData: "0x13" } } });
	expect(dom.status.history).toEqual([
		"Loading the demo…",
		"Initializing memory client…",
		"Fetching block number…",
		"Deploying contract…",
		"Mining deployment transaction…",
		"Reading the contract value…",
		"Current value 19. Changing value to 10000",
		"Mining transaction " + txHash + "…",
		"Reading updated storage…",
		"Value updated from 19 to 10000 in block 83.",
	]);
	expect(dom.blocknumber.textContent).toBe("81");
	expect(dom.status.attributes.get("data-state")).toBe("success");
	expect(dom.retry.attributes.has("hidden")).toBe(true);
	expect(failures).toEqual([]);
});

test("a slow fork stays in initialization without a spurious load error or block lookup", async () => {
	const app = await start({ hold: "ready" });
	expect(app.calls).toEqual(["ready"]);
	expect(app.dom.status.textContent).toBe("Initializing memory client…");
	expect(app.dom.status.getAttribute("data-state")).toBeNull();
	expect(app.dom.retry.attributes.has("hidden")).toBe(true);
	await app.release();
	expect(app.calls).toEqual(steps);
});

test("keeps a pending receipt from revealing unconfirmed account data", async () => {
	const app = await start({ hold: "receipt" });
	expect(app.dom.status.textContent).toBe("Mining transaction " + txHash + "…");
	expect(app.dom.status.attributes.has("data-state")).toBe(false);
	expect(app.client.tevmGetAccount).not.toHaveBeenCalled();
	await app.release();
	expect(app.dom.status.attributes.get("data-state")).toBe("success");
});

test("publishes the account summary first and reveals the contract only after appending its rows", async () => {
	const app = await start({ hold: "storage" });
	expect(app.dom.nonce.textContent).toBe("1");
	expect(app.dom.balance.textContent).toBe("25");
	expect(app.dom.contractInfo.attributes.has("hidden")).toBe(true);
	expect(app.dom.status.attributes.has("data-state")).toBe(false);
	await app.release();
	expect(app.events.slice(app.events.indexOf("storage"))).toEqual([
		"storage", "bytecode:text", "dt:text", "dd:text", "div:append", "storage:append",
		"contractInfo:remove-hidden", "status:data-state=success", "status:text",
	]);
});

test("absent bytecode and absent storage still reveal an empty contract summary", async () => {
	const { dom } = await start({ responses: { storage: {} } });
	expect(dom.bytecode.textContent).toBe("—");
	expect(dom.storage.children).toEqual([]);
	expect(dom.contractInfo.attributes.has("hidden")).toBe(false);
});

test("an explicit empty bytecode marker is distinct from missing bytecode", async () => {
	const { dom } = await start({ responses: { storage: { deployedBytecode: "0x", storage: {} } } });
	expect(dom.bytecode.textContent).toBe("0x");
	expect(dom.status.attributes.get("data-state")).toBe("success");
});

test("a reverted receipt reports the domain error and never starts the refresh", async () => {
	const app = await start({ responses: { receipt: { status: "reverted", blockNumber: 84n } } });
	expectFailure(app, "receipt");
	expect(app.failures[0]).toEqual(new Error("The update reverted."));
	expect(app.dom.address.history).toEqual([]);
});

test("deployment errors take precedence over a partial address", async () => {
	const errors = [new Error("constructor failed")];
	const app = await start({ responses: { deploy: { createdAddress: address, errors } } });
	expectFailure(app, "deploy");
	expect(app.failures[0]).toBe(errors);
	expect(app.withAddress).not.toHaveBeenCalled();
});

test("a failed getter never turns a partial decoded value into a setter request", async () => {
	const errors = [new Error("read failed")];
	const app = await start({ responses: { read: { errors, data: 22n } } });
	expectFailure(app, "read");
	expect(app.failures[0]).toBe(errors);
	expect(app.client.tevmContract).toHaveBeenCalledTimes(1);
});

test("a write error suppresses mining even if a transaction hash was returned", async () => {
	const errors = [new Error("write failed")];
	const app = await start({ responses: { write: { errors, txHash } } });
	expectFailure(app, "write");
	expect(app.failures[0]).toBe(errors);
	expect(app.client.tevmMine).toHaveBeenCalledTimes(1);
});

test("account errors suppress all summary fields but keep the startup block visible", async () => {
	const errors = [new Error("account failed")];
	const app = await start({ responses: { account: { errors, balance: 1n, nonce: 7n } } });
	expectFailure(app, "account");
	expect(app.failures[0]).toBe(errors);
	expect(app.dom.blocknumber.textContent).toBe("81");
	for (const field of [app.dom.address, app.dom.nonce, app.dom.balance]) expect(field.history).toEqual([]);
});

test("storage errors keep the verified account summary without rendering partial rows", async () => {
	const errors = [new Error("storage failed")];
	const app = await start({ responses: { storage: { errors, deployedBytecode: "0x60", storage: { [slot]: value } } } });
	expectFailure(app, "storage");
	expect(app.failures[0]).toBe(errors);
	expect(app.dom.address.textContent).toBe(address);
	expect(app.dom.bytecode.history).toEqual([]);
	expect(app.dom.storage.children).toEqual([]);
});

test("a fresh page load after a failed simulation starts with a new client and completes", async () => {
	const first = await start({ reject: "mineUpdate" });
	expectFailure(first, "mineUpdate");
	const next = await start();
	expect(next.calls).toEqual(steps);
	expect(next.dom.status.attributes.get("data-state")).toBe("success");
	expect(next.dom.retry.attributes.has("hidden")).toBe(true);
	expect(first.dom.status.attributes.get("data-state")).toBe("error");
});

test("offers RPC guidance if readiness or the first block lookup fails", async () => {
	for (const step of ["ready", "block"] as const) {
		const app = await start({ reject: step });
		expectFailure(
			app,
			step,
			"Couldn’t start the Optimism fork. Check your connection and retry when the public RPC is available.",
		);
		expect(app.failures[0]).toBe(app.rejection);
		expect(app.dom.blocknumber.history).toEqual([]);
	}
});

test("later rejections preserve the cause without blaming the RPC", async () => {
	for (const step of steps.slice(steps.indexOf("deploy"))) {
		const app = await start({ reject: step });
		expectFailure(app, step);
		expect(app.failures[0]).toBe(app.rejection);
		expect(app.dom.status.history.includes("Reading updated storage…")).toBe(
			step === "confirm" || step === "account" || step === "storage",
		);
	}
});

test("large integer fields keep exact decimal precision across all display surfaces", async () => {
	for (const bits of [0n, 53n, 64n, 128n, 255n]) {
		const n = (1n << bits) - 1n;
		const { dom } = await start({ responses: {
			block: n, confirm: { data: 10_000n },
		account: { nonce: n, balance: n + 1n }, read: { data: n },
			receipt: { status: "success", blockNumber: n + 2n },
		} });
		expect(dom.blocknumber.textContent).toBe(n.toString());
		expect(dom.nonce.textContent).toBe(n.toString());
		expect(dom.balance.textContent).toBe((n + 1n).toString());
		expect(dom.status.textContent).toBe(`Value updated from ${n} to 10000 in block ${n + 2n}.`);
	}
});

test("each generated slot retains its exact label, value and position in an independent row", async () => {
	for (const count of [1, 2, 7, 31]) {
		const storage: Storage = {};
		for (let i = count; i > 0; i--) {
			const key = "0x" + i.toString(16).padStart(64, "0");
			storage[key] = i % 2 === 0 ? BigInt(i - 2) : "0x" + (i * 7).toString(16).padStart(64, "0");
		}
		const { dom } = await start({ responses: { storage: { deployedBytecode: "0x6001", storage } } });
		expect(dom.bytecode.textContent).toBe("0x6001");
		const rows = dom.storage.children;
		expect(new Set(rows).size).toBe(count);
		expect(rows.map((row) => [row.tag, ...row.children.map((child) => [child.tag, child.textContent])]))
			.toEqual(Object.entries(storage).map(([key, item]) => ["div", ["dt", "Slot " + key], ["dd", String(item)]]));
	}
});

test("synchronous fork setup failures offer the same retry as failed readiness", async () => {
	const factoryError = new Error("failed to create client");
	const app = await start({ factoryError });
	expect(app.calls).toEqual([]);
	expect(app.failures).toEqual([factoryError]);
	expect(app.dom.retry.attributes.has("hidden")).toBe(false);
	expect(app.dom.status.textContent).toContain("Optimism fork");
});

test.each([
	["deploy", {}],
	["deploy", { createdAddress: "0x1234" }],
	["read", {}],
	["write", {}],
	["write", { txHash: "0x1234" }],
	["receipt", { blockNumber: 83n }],
	["receipt", { status: "success" }],
	["confirm", { data: 420n }],
	["confirm", { errors: [new Error("confirmation failed")] }],
] as const)("stops at %s for an unusable result %#", async (step, response) => {
	const app = await start({ responses: { [step]: response } });
	expectFailure(app, step);
});
