import { createMemoryClient } from "tevm";
import { numberToHex } from "viem";
import { expect, test } from "vitest";
import { Counter } from "../contracts/Counter.s.sol";

const slot = numberToHex(0, { size: 32 });
const counterCount = 3;

// Each entry is one block, listing the counter that each queued write targets.
// The fixed prefix guarantees an interleaved batch, an empty block and a repeat.
function generateBlocks(seed: number) {
	let state = seed;
	const next = (bound: number) => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return Math.floor((state / 2 ** 32) * bound);
	};
	const blocks: number[][] = [[0, 1, 0], [], [2, 2]];
	for (let i = 0; i < 6; i++) {
		blocks.push(Array.from({ length: next(5) }, () => next(counterCount)));
	}
	return blocks;
}

async function deployCounters() {
	const client = createMemoryClient();
	await client.tevmReady();
	const counters: ReturnType<typeof Counter.withAddress>[] = [];
	for (let i = 0; i < counterCount; i++) {
		const deployment = await client.tevmDeploy(Counter.deploy());
		expect(deployment.errors).toBeUndefined();
		await client.tevmMine();
		counters.push(Counter.withAddress(deployment.createdAddress!));
	}
	expect(new Set(counters.map(({ address }) => address.toLowerCase())).size).toBe(counterCount);

	const head = () => client.getBlockNumber({ cacheTime: 0 });
	const readAll = async (blockTag: bigint | "latest" = "latest") => {
		const values: unknown[] = [];
		for (const counter of counters) {
			const result = await client.tevmContract({ ...counter.read.count(), blockTag });
			expect(result.errors).toBeUndefined();
			values.push(result.data);
		}
		return values;
	};
	const queue = async (target: number) => {
		const result = await client.tevmContract({
			...counters[target].write.increment(),
			addToMempool: "on-success",
		});
		expect(result.errors).toBeUndefined();
		expect(result.txHash).toBeDefined();
		return result.txHash!;
	};
	return { client, counters, head, readAll, queue };
}

test.each([3, 58, 9001])(
	"batched writes to deployed counters leave an exact history at every block (seed %i)",
	{ timeout: 60_000 },
	async (seed) => {
		const { client, counters, head, readAll, queue } = await deployCounters();
		const blocks = generateBlocks(seed);
		const context = `seed ${seed}, blocks ${JSON.stringify(blocks)}`;
		const base = await head();

		// The reference derives every value from the plan, never from an EVM read.
		const expectedAfter = (mined: number) =>
			counters.map((_, id) =>
				BigInt(blocks.slice(0, mined).flat().filter((target) => target === id).length),
			);
		expect(await readAll(), context).toEqual(expectedAfter(0));

		for (const [index, targets] of blocks.entries()) {
			const at = `${context}, block index ${index}`;
			const hashes: Awaited<ReturnType<typeof queue>>[] = [];
			for (const target of targets) hashes.push(await queue(target));
			expect(new Set(hashes).size, at).toBe(targets.length);
			expect(await readAll(), `${at}, before mining`).toEqual(expectedAfter(index));

			await client.tevmMine();
			const minedBlock = base + BigInt(index + 1);
			expect(await head(), at).toBe(minedBlock);
			expect(await readAll(), `${at}, after mining`).toEqual(expectedAfter(index + 1));
			for (const [position, hash] of hashes.entries()) {
				const receipt = await client.getTransactionReceipt({ hash });
				expect(receipt.status, at).toBe("success");
				expect(receipt.blockNumber, at).toBe(minedBlock);
				expect(receipt.to?.toLowerCase(), at).toBe(
					counters[targets[position]].address.toLowerCase(),
				);
			}
		}

		// Walk backwards with a write pending: neither may leak into past or latest state.
		await queue(0);
		for (let mined = blocks.length; mined >= 0; mined--) {
			expect(await readAll(base + BigInt(mined)), `${context}, history ${mined}`).toEqual(
				expectedAfter(mined),
			);
		}
		const final = expectedAfter(blocks.length);
		expect(await head(), context).toBe(base + BigInt(blocks.length));
		expect(await readAll(), context).toEqual(final);
		for (const [id, { address }] of counters.entries()) {
			const stored = await client.getStorageAt({ address, slot });
			expect(BigInt(stored!), `${context}, storage ${id}`).toBe(final[id]);
		}
	},
);
