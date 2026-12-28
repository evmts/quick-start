import { createMemoryClient } from "tevm";
import { optimism } from "tevm/common";
import { SimpleContract } from "tevm/contract";
import { numberToHex } from "viem";
import { expect, test } from "vitest";

test("the demo mines 420 → 10000 and the getter agrees with storage", async () => {
	const client = createMemoryClient({ common: optimism });
	await client.tevmReady();
	const deployment = await client.tevmDeploy(SimpleContract.deploy(420n));
	expect(deployment.errors).toBeUndefined();
	await client.tevmMine();
	const address = deployment.createdAddress!;
	const contract = SimpleContract.withAddress(address);
	const read = async () => {
		const result = await client.tevmContract(contract.read.get());
		expect(result.errors).toBeUndefined();
		return result.data;
	};
	expect(await read()).toBe(420n);
	const update = await client.tevmContract({
		...contract.write.set(10_000n),
		addToMempool: "on-success",
	});
	expect(update.errors).toBeUndefined();
	expect(await read()).toBe(420n);
	await client.tevmMine();
	const receipt = await client.getTransactionReceipt({ hash: update.txHash! });
	expect(receipt.status).toBe("success");
	expect(await read()).toBe(10_000n);
	const stored = await client.getStorageAt({ address, slot: numberToHex(0, { size: 32 }) });
	expect(BigInt(stored!)).toBe(10_000n);
});
