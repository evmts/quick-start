import { expect, it } from "vitest";
import { PREFUNDED_ACCOUNTS, type Address } from "tevm";
import { optimism } from "tevm/common";
import { SimpleContract } from "tevm/contract";
import {
	createTevmTransport,
	tevmContract,
	tevmMine,
	tevmSetAccount,
} from "tevm/memory-client";
import { createClient, parseEther } from "viem";
import { getTransactionReceipt, sendTransaction } from "viem/actions";

it("uses tree-shakable actions on a plain viem client", async () => {
	// Use Optimism's chain configuration with a local EVM. No fork or RPC is needed.
	const client = createClient({
		transport: createTevmTransport({ common: optimism }),
		chain: optimism,
	});

	// Fund an arbitrary local address to impersonate for the contract write.
	const sender: Address = `0x${"5678".repeat(10)}`;
	await tevmSetAccount(client, {
		address: sender,
		balance: parseEther("1"),
	});

	const contract = SimpleContract.withAddress(`0x${"1234".repeat(10)}`);
	await tevmSetAccount(client, {
		address: contract.address,
		deployedBytecode: SimpleContract.deployedBytecode,
	});

	const result = await tevmContract(client, {
		...contract.write.set(42n),
		from: sender,
		addToMempool: true,
	});
	expect(result.errors).toBeUndefined();

	// Viem wallet actions can use the same transport.
	const hash = await sendTransaction(client, {
		account: PREFUNDED_ACCOUNTS[9],
		to: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
		value: parseEther("1"),
	});

	await tevmMine(client);

	const receipt = await getTransactionReceipt(client, { hash });
	expect(receipt.status).toBe("success");
	const { data } = await tevmContract(client, contract.read.get());
	expect(data).toBe(42n);

	// A pending write must not change reads of the latest mined state.
	const next = await tevmContract(client, {
		...contract.write.set(99n),
		from: sender,
		addToMempool: true,
	});
	expect(next.errors).toBeUndefined();
	const beforeMining = await tevmContract(client, contract.read.get());
	expect(beforeMining.data).toBe(42n);

	await tevmMine(client);
	const afterMining = await tevmContract(client, contract.read.get());
	expect(afterMining.data).toBe(99n);
});
