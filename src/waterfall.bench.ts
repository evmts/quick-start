import { expect, it } from "vitest";
import { createPublicClient, http } from "viem";
import { TestERC721 } from "@tevm/test-utils";
import { optimism } from "viem/chains";
import { AvoidWaterfall } from "../contracts/AvoidWaterfall.s.sol";

const TOKEN_ID = 90n;
const tokenContract = TestERC721.withAddress(
	"0x52782699900df91b58ecd618e77847c5774dcd2e",
);
const publicClient = createPublicClient({
	chain: optimism,
	transport: http("https://mainnet.optimism.io"),
});

it("compares two reads with one Solidity script", { timeout: 60_000 }, async ({ bench }) => {
	// Take one snapshot so a transfer during the benchmark cannot change the result.
	const blockNumber = await publicClient.getBlockNumber();
	const readBalance = async () => {
		const owner = await publicClient.readContract({
			...tokenContract.read.ownerOf(TOKEN_ID),
			blockNumber,
		});
		return publicClient.readContract({
			...tokenContract.read.balanceOf(owner),
			blockNumber,
		});
	};
	const expected = await readBalance();
	expect(expected).toBeGreaterThan(0n);

	await bench.compare(
		bench("Sequential calls", async () => {
			expect(await readBalance()).toBe(expected);
		}),
		bench("Solidity script", async () => {
			const balance = await publicClient.readContract({
				...AvoidWaterfall.read.balanceOfOwnerOf(tokenContract.address, TOKEN_ID),
				code: AvoidWaterfall.deployedBytecode,
				blockNumber,
			});
			expect(balance).toBe(expected);
		}),
		{ iterations: 5, time: 0, warmup: false },
	);
});
