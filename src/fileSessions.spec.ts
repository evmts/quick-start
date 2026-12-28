import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryClient, defineCall, definePrecompile } from "tevm";
import { encodeAbiParameters, encodeFunctionData, parseAbi } from "viem";
import { expect, onTestFinished, test } from "vitest";
import { WriteHelloWorld } from "../contracts/WriteHelloWorld.s.sol";
import { fsPrecompile } from "./fsPrecompile.js";

function localClient() {
	return createMemoryClient({ customPrecompiles: [fsPrecompile.precompile()] });
}

function session() {
	const dir = mkdtempSync(join(tmpdir(), "tevm-files-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const client = localClient();
	const file = join(dir, "result.txt");

	async function hello(path: string, text: string) {
		const result = await client.tevmContract({
			deployedBytecode: WriteHelloWorld.deployedBytecode,
			...WriteHelloWorld.write.hello(fsPrecompile.contract.address, path, text),
			throwOnFail: false,
		});
		expect(result.errors).toBeUndefined();
		return result;
	}

	async function write(path: string, text: string) {
		const result = await client.tevmContract({
			...fsPrecompile.contract.write.writeFile(path, text),
			throwOnFail: false,
		});
		expect(result.errors).toBeUndefined();
		expect(result.data).toBe(true);
		return result;
	}

	async function read(path: string) {
		const result = await client.tevmContract({
			...fsPrecompile.contract.read.readFile(path),
			throwOnFail: false,
		});
		expect(result.errors).toBeUndefined();
		return result.data;
	}

	return { dir, file, client, hello, write, read };
}

test("the direct writer acknowledges a completed host write with an ABI boolean", async () => {
	const { file, write } = session();
	const result = await write(file, "ready");
	expect(result.rawData).toBe(encodeAbiParameters([{ type: "bool" }], [true]));
	expect(readFileSync(file, "utf8")).toBe("ready");
});

test("a Solidity script can create a zero-byte file that the reader decodes as an empty string", async () => {
	const { file, hello, read } = session();
	await hello(file, "");
	expect(readFileSync(file)).toHaveLength(0);
	expect(await read(file)).toBe("");
});

test("a shorter second script write truncates the previous file instead of leaving a suffix", async () => {
	const { file, hello, read } = session();
	await hello(file, "previous output".repeat(8));
	await hello(file, "ok");
	expect(readFileSync(file).equals(new TextEncoder().encode("ok"))).toBe(true);
	expect(await read(file)).toBe("ok");
});

test("a direct write can clear a file previously created by Solidity", async () => {
	const { file, hello, write, read } = session();
	await hello(file, "temporary");
	await write(file, "");
	expect(await read(file)).toBe("");
	expect(readFileSync(file)).toHaveLength(0);
});

test("the generated script passes the entire nested path including spaces and non-ASCII names", async () => {
	const { dir, hello, read } = session();
	const folder = join(dir, "build output");
	mkdirSync(folder);
	const path = join(folder, "報告 1.txt");
	await hello(path, "completed");
	expect(readdirSync(folder)).toEqual(["報告 1.txt"]);
	expect(await read(path)).toBe("completed");
});

test("alternating host, precompile and Solidity writes are visible to the next reader", async () => {
	const { file, read, write, hello } = session();
	writeFileSync(file, "host");
	expect(await read(file)).toBe("host");
	await write(file, "precompile");
	expect(await read(file)).toBe("precompile");
	await hello(file, "script");
	expect(readFileSync(file, "utf8")).toBe("script");
});

test("one script can copy the exact text read through a different precompile call", async () => {
	const { dir, file, read, hello } = session();
	const source = join(dir, "source.txt");
	const text = "first\r\nsecond\n\tthird  ";
	writeFileSync(source, text);
	const content = await read(source);
	expect(typeof content).toBe("string");
	await hello(file, String(content));
	expect(readFileSync(file).equals(new TextEncoder().encode(text))).toBe(true);
	expect(readFileSync(source, "utf8")).toBe(text);
});

test("a second memory client can consume a file created by the first client's script", async () => {
	const { file, hello } = session();
	await hello(file, "shared output");
	const result = await localClient().tevmContract({
		...fsPrecompile.contract.read.readFile(file),
		throwOnFail: false,
	});
	expect(result.errors).toBeUndefined();
	expect(result.data).toBe("shared output");
});

test("independent clients writing equal basenames keep their own directory contents", async () => {
	const left = session();
	const right = session();
	await Promise.all([left.hello(left.file, "left"), right.hello(right.file, "right")]);
	expect(await left.read(left.file)).toBe("left");
	expect(await right.read(right.file)).toBe("right");
});

test("an interior zero byte in Solidity string data does not terminate the file", async () => {
	const { file, hello, read } = session();
	const text = "before\u0000after";
	await hello(file, text);
	expect(readFileSync(file).equals(new TextEncoder().encode(text))).toBe(true);
	expect(await read(file)).toBe(text);
});

test("the reader decodes a host file using Node's replacement characters for incomplete UTF-8", async () => {
	const { file, read } = session();
	writeFileSync(file, Uint8Array.of(0x61, 0xe2, 0x82));
	expect(await read(file)).toBe("a\ufffd");
});

test("independently encoded viem calldata reaches the registered filesystem interface", async () => {
	const { file, client, read } = session();
	const abi = parseAbi(["function writeFile(string path, string data) returns (bool)"]);
	const data = encodeFunctionData({ abi, functionName: "writeFile", args: [file, "viem"] });
	const result = await client.tevmCall({ to: fsPrecompile.contract.address, data, throwOnFail: false });
	expect(result.errors).toBeUndefined();
	expect(result.rawData).toBe(encodeAbiParameters([{ type: "bool" }], [true]));
	expect(await read(file)).toBe("viem");
});

test("generated payloads on both sides of ABI word boundaries round-trip byte for byte", { timeout: 30_000 }, async () => {
	const { file, hello, read } = session();
	for (let words = 1; words <= 4; words++) {
		for (const offset of [-1, 0, 1]) {
			const text = "📝".repeat(words) + "x".repeat(28 * words + offset);
			await hello(file, text);
			expect(readFileSync(file).equals(new TextEncoder().encode(text))).toBe(true);
			expect(await read(file)).toBe(text);
		}
	}
});

test("generated file names and payloads retain independent dynamic ABI offsets", async () => {
	const { dir, hello, read } = session();
	const expected = new Map<string, string>();
	for (let i = 0; i < 8; i++) {
		const path = join(dir, "a".repeat(1 + i * 11) + ".txt");
		const text = "v".repeat(101 - i * 13);
		await hello(path, text);
		expected.set(path, text);
	}
	for (const [path, text] of expected) expect(await read(path)).toBe(text);
});

test("generated host strings match viem's complete ABI return encoding", async () => {
	const { file, client } = session();
	for (let i = 0; i < 10; i++) {
		const text = ("line " + i + " Δ\n").repeat(i);
		writeFileSync(file, text);
		const result = await client.tevmContract({
			...fsPrecompile.contract.read.readFile(file),
			throwOnFail: false,
		});
		expect(result.errors).toBeUndefined();
		expect(result.rawData).toBe(encodeAbiParameters([{ type: "string" }], [text]));
	}
});

test("a generated sequence of mixed writes agrees with a last-write-per-file model", async () => {
	const { dir, read, hello, write } = session();
	const expected = new Map<string, string>();
	for (let i = 0; i < 15; i++) {
		const path = join(dir, "slot-" + ((i * 7) % 4));
		const text = String(i).repeat(16 - i);
		if (i % 3 === 0) writeFileSync(path, text);
		else if (i % 3 === 1) await write(path, text);
		else await hello(path, text);
		expected.set(path, text);
		expect(await read(path)).toBe(text);
	}
	for (const [path, value] of expected) expect(readFileSync(path, "utf8")).toBe(value);
});

test("the Solidity script rejects a filesystem that declines the write", async () => {
	const rejecting = definePrecompile({
		contract: fsPrecompile.contract,
		call: defineCall(fsPrecompile.contract.abi, {
			writeFile: async () => ({ returnValue: false, executionGasUsed: 0n }),
			readFile: async () => ({ returnValue: "", executionGasUsed: 0n }),
		}),
	});
	const client = createMemoryClient({ customPrecompiles: [rejecting.precompile()] });
	const result = await client.tevmContract({
		deployedBytecode: WriteHelloWorld.deployedBytecode,
		...WriteHelloWorld.write.hello(rejecting.contract.address, "ignored", "text"),
		throwOnFail: false,
	});
	expect(result.errors?.[0]?.message).toContain("File write failed");
});
