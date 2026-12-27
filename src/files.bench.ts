import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryClient } from "tevm";
import { expect, it, vi } from "vitest";
import { WriteHelloWorld } from "../contracts/WriteHelloWorld.s.sol";
import { fsPrecompile } from "./fsPrecompile.js";

it("compares local filesystem access through the precompile and Solidity", { timeout: 60_000 }, async ({
	bench,
	onTestFinished,
}) => {
	const dir = mkdtempSync(join(tmpdir(), "tevm-files-bench-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	// Avoid measuring terminal output for every argument logged by the example.
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	onTestFinished(() => log.mockRestore());

	const client = createMemoryClient({ customPrecompiles: [fsPrecompile.precompile()] });
	const text = "A local report 📝\n".repeat(32);
	const direct = join(dir, "direct.txt");
	const script = join(dir, "script.txt");
	const input = join(dir, "source.txt");
	for (const file of [direct, script]) writeFileSync(file, "previous");
	writeFileSync(input, text);

	const readRequest = fsPrecompile.contract.read.readFile(input);
	const writeRequest = fsPrecompile.contract.write.writeFile(direct, text);
	const helloRequest = {
		deployedBytecode: WriteHelloWorld.deployedBytecode,
		...WriteHelloWorld.write.hello(fsPrecompile.contract.address, script, text),
	};

	await bench.compare(
		bench("Direct precompile overwrite", async () => {
			const result = await client.tevmContract(writeRequest);
			expect(result.data).toBe(true);
		}),
		bench("Solidity script overwrite", async () => {
			const result = await client.tevmContract(helloRequest);
			expect(result.errors).toBeUndefined();
		}),
		{ iterations: 10, time: 0, warmup: false },
	);
	expect(readFileSync(direct, "utf8")).toBe(text);
	expect(readFileSync(script, "utf8")).toBe(text);
	writeFileSync(script, "before copy");

	await bench.compare(
		bench("Direct precompile read", async () => {
			const result = await client.tevmContract(readRequest);
			expect(result.data).toBe(text);
		}),
		bench("Read and copy through Solidity", async () => {
			const result = await client.tevmContract(readRequest);
			expect(result.data).toBe(text);
			const copy = await client.tevmContract({
				deployedBytecode: WriteHelloWorld.deployedBytecode,
				...WriteHelloWorld.write.hello(fsPrecompile.contract.address, script, String(result.data)),
			});
			expect(copy.errors).toBeUndefined();
		}),
		{ iterations: 10, time: 0, warmup: false },
	);
	expect(readFileSync(script)).toEqual(readFileSync(input));
});
