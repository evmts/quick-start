import { expect, test } from "vitest";
import { createMemoryClient } from "tevm";

import { mkdtempSync, rmSync } from "node:fs";
import { fsPrecompile } from "./fsPrecompile.js";
import { join } from "node:path";

// To get rid of the red underline for this import you must use the local typescript version
// https://code.visualstudio.com/docs/typescript/typescript-compiling#_using-the-workspace-version-of-typescript
// > Typescript: Select Typescript version: Use Workspace Version
import { WriteHelloWorld } from "../contracts/WriteHelloWorld.s.sol";

test("Call precompile from solidity script", async ({ onTestFinished }) => {
	// The calldata gas cost depends on the path length. Keep it independent of the checkout.
	const dir = mkdtempSync("tevm-");
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const filePath = join(dir, "test.txt");
	const message = "Hello, World!";
	const client = createMemoryClient({
		/**
		 * THis precompile allows our solidity script to use `fs.writeFile` to write to the filesystem
		 */
		customPrecompiles: [fsPrecompile.precompile()],
	});

	expect(
		/**
		 * `tevmScript` runs arbitrary solidity scripts on the memory client
		 */
		await client.tevmContract({
			deployedBytecode: WriteHelloWorld.deployedBytecode,
			/**
			 * Tevm scripts when imported with the tevm compiler provide a stramlined dev experience where contract building happens directly via a
			 * javascript import.
			 */
			...WriteHelloWorld.write.hello(
				fsPrecompile.contract.address,
				filePath,
				message,
			),
			throwOnFail: false,
		}),
	).toMatchInlineSnapshot(`
		{
		  "amountSpent": 173299n,
		  "createdAddresses": Set {},
		  "data": undefined,
		  "executionGasUsed": 2113n,
		  "gas": 29975243n,
		  "logs": [],
		  "rawData": "0x",
		  "selfdestruct": Set {},
		  "totalGasSpent": 24757n,
		}
	`);

	// test the solidity script wrote to the filesystem
	expect(
		await client.tevmContract({
			/**
			 * Tevm scripts when imported with the tevm compiler provide a stramlined dev experience where contract building happens directly via a
			 * javascript import.
			 */
			...fsPrecompile.contract.read.readFile(filePath),
			throwOnFail: false,
		}),
	).toMatchInlineSnapshot(`
		{
		  "amountSpent": 151984n,
		  "data": "Hello, World!",
		  "executionGasUsed": 0n,
		  "rawData": "0x0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000d48656c6c6f2c20576f726c642100000000000000000000000000000000000000",
		  "totalGasSpent": 21712n,
		}
	`);
});
