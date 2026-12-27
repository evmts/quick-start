import { createMemoryClient } from "tevm";
import { expect, test } from "vitest";
import { decodeFunctionData, encodeFunctionData, numberToHex } from "viem";
import { Counter } from "../contracts/Counter.s.sol";

const first = "0x0000000000000000000000000000000000001234";
const second = "0x0000000000000000000000000000000000004321";
const counter = Counter.withAddress(first);
const slot = numberToHex(0, { size: 32 });

async function setup() {
	const client = createMemoryClient();
	await client.tevmReady();
	const install = async (address: typeof first | typeof second) => {
		await client.tevmSetAccount({ address, deployedBytecode: Counter.deployedBytecode });
	};
	await install(first);
	const count = async (instance: ReturnType<typeof Counter.withAddress> = counter) => {
		const result = await client.tevmContract(instance.read.count());
		expect(result.errors).toBeUndefined();
		return result.data;
	};
	const queue = async (instance: ReturnType<typeof Counter.withAddress> = counter) => {
		const result = await client.tevmContract({
			...instance.write.increment(),
			createTransaction: "on-success",
		});
		expect(result.errors).toBeUndefined();
		expect(result.txHash).toBeDefined();
		return result.txHash!;
	};
	return { client, install, count, queue };
}

test("a Solidity constructor and injected runtime start in the same state", async () => {
	const { client, count } = await setup();
	const result = await client.tevmDeploy(Counter.deploy());
	expect(result.errors).toBeUndefined();
	await client.tevmMine();
	const deployed = Counter.withAddress(result.createdAddress!);
	expect(await count(deployed)).toBe(0n);
	expect(await count()).toBe(0n);
});

test("simulating an increment does not enqueue a write for the next block", async () => {
	const { client, count } = await setup();
	const simulated = await client.tevmContract(counter.write.increment());
	expect(simulated.errors).toBeUndefined();
	expect(simulated.txHash).toBeUndefined();
	await client.tevmMine();
	expect(await count()).toBe(0n);
});

test("pending increments become visible exactly once when mined", async () => {
	const { client, count, queue } = await setup();
	await queue();
	expect(await count()).toBe(0n);
	await client.tevmMine();
	expect(await count()).toBe(1n);
	await client.tevmMine();
	expect(await count()).toBe(1n);
});

test("a mined write receipt refers to the transaction, destination and containing block", async () => {
	const { client, queue } = await setup();
	const hash = await queue();
	await client.tevmMine();
	const receipt = await client.getTransactionReceipt({ hash });
	expect(receipt.transactionHash).toBe(hash);
	expect(receipt.to?.toLowerCase()).toBe(first);
	expect(receipt.status).toBe("success");
	expect(receipt.blockNumber).toBe(await client.getBlockNumber({ cacheTime: 0 }));
});

test("two identical deployments in one client keep independent slots", async () => {
	const { client, install, queue, count } = await setup();
	await install(second);
	const other = Counter.withAddress(second);
	await queue(other);
	await client.tevmMine();
	expect([await count(), await count(other)]).toEqual([0n, 1n]);
	await queue();
	await client.tevmMine();
	expect([await count(), await count(other)]).toEqual([1n, 1n]);
});

test("a fresh client cannot observe another client's writes at the same address", async () => {
	const left = await setup();
	const right = await setup();
	await left.queue();
	await left.client.tevmMine();
	expect(await right.count()).toBe(0n);
	expect(await left.count()).toBe(1n);
});

test("the public getter, raw return word and storage slot agree after mining", async () => {
	const { client, queue, count } = await setup();
	await queue();
	await client.tevmMine();
	const raw = await client.tevmCall({
		to: first,
		data: encodeFunctionData({ abi: Counter.abi, functionName: "count" }),
	});
	const stored = await client.getStorageAt({ address: first, slot });
	expect(raw.rawData).toBe(numberToHex(1, { size: 32 }));
	expect(BigInt(stored!)).toBe(await count());
});

test("an unknown operation reverts without changing a prior write", async () => {
	const { client, queue, count } = await setup();
	await queue();
	await client.tevmMine();
	const rejected = await client.tevmCall({ to: first, data: "0xffffffff", throwOnFail: false });
	expect(rejected.errors?.length).toBeGreaterThan(0);
	expect(await count()).toBe(1n);
});

test("generated command sequences only advance on committed increments", { timeout: 30_000 }, async () => {
	const { client, count, queue } = await setup();
	let expected = 0n;
	let seed = 45;
	const seen = new Set<number>();
	for (let i = 0; i < 40; i++) {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		const operation = seed >>> 30;
		seen.add(operation);
		if (operation === 0) {
			await queue();
			expect(await count()).toBe(expected);
			await client.tevmMine();
			expected++;
		} else if (operation === 1) {
			await client.tevmMine();
		} else if (operation === 2) {
			await client.tevmContract(counter.write.increment());
		}
		expect(await count()).toBe(expected);
	}
	expect(seen.size).toBe(4);
});

test("generated address bindings preserve both selectors and the unbound contract", () => {
	const before = Counter.address;
	for (let i = 1; i <= 128; i++) {
		const address = numberToHex(i, { size: 20 });
		const bound = Counter.withAddress(address);
		for (const request of [bound.read.count(), bound.write.increment()]) {
			expect(request.to.toLowerCase()).toBe(address);
			const data = encodeFunctionData({ abi: request.abi, functionName: request.functionName });
			expect(decodeFunctionData({ abi: Counter.abi, data }).functionName).toBe(request.functionName);
		}
		expect(Counter.address).toBe(before);
	}
});
