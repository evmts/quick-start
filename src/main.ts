import { type Address, createMemoryClient, http, prefundedAccounts } from "tevm";
import { optimism } from "tevm/common";
import { SimpleContract } from "tevm/contract";
// In VS Code, select the workspace TypeScript version for Solidity imports.
import { Counter } from "../contracts/Counter.s.sol";

// Inspect the imported Counter in the console. The demo deploys Tevm's SimpleContract.
console.log("Solidity import", Counter);
console.log("Prefunded accounts", prefundedAccounts);

const status = document.querySelector("#status")!;
status.removeAttribute("data-state");
status.textContent = "Initializing memory client…";

// The fork reads state from the public Optimism RPC. Transactions stay in memory.
function createClient() {
	return createMemoryClient({
		common: optimism,
		fork: { transport: http("https://mainnet.optimism.io")({}) },
	});
}

type Client = ReturnType<typeof createClient>;

async function showAccount(memoryClient: Client, address: Address) {
	const account = await memoryClient.tevmGetAccount({
		address,
		throwOnFail: false,
	});
	if (account.errors) throw account.errors;
	console.log(account);
	document.querySelector("#address")!.textContent = address;
	document.querySelector("#nonce")!.textContent = String(account.nonce);
	document.querySelector("#balance")!.textContent = String(account.balance);

	// Request storage separately so the account summary can appear first.
	const contractAccount = await memoryClient.tevmGetAccount({
		address,
		throwOnFail: false,
		returnStorage: true,
	});
	if (contractAccount.errors) throw contractAccount.errors;

	document.querySelector("#bytecode")!.textContent = contractAccount.deployedBytecode ?? "—";

	// Keep each slot next to its value, even when long hex strings wrap.
	const storage = document.querySelector("#storage")!;
	for (const [slot, value] of Object.entries(contractAccount.storage ?? {})) {
		const row = document.createElement("div");
		const label = document.createElement("dt");
		const data = document.createElement("dd");
		label.textContent = `Slot ${slot}`;
		data.textContent = String(value);
		row.append(label, data);
		storage.append(row);
	}
	document.querySelector("#contractInfo")!.removeAttribute("hidden");
}

async function runApp() {
	let memoryClient: Client;
	let blockNumber: bigint;
	try {
		memoryClient = createClient();
		await memoryClient.tevmReady();
		status.textContent = "Fetching block number…";
		blockNumber = await memoryClient.getBlockNumber();
	} catch (error) {
		showError(
			error,
			"Couldn’t start the Optimism fork. Check your connection and retry when the public RPC is available.",
		);
		return;
	}
	document.querySelector("#blocknumber")!.textContent = String(blockNumber);

	status.textContent = "Deploying contract…";

	const initialValue = 420n;
	// Pass the initial value to the constructor.
	const deployResult = await memoryClient.tevmDeploy(
		SimpleContract.deploy(initialValue),
	);
	if (deployResult.errors) throw deployResult.errors;
	const address = deployResult.createdAddress;
	if (!address || !/^0x[0-9a-f]{40}$/i.test(address)) throw new Error("Missing deployment address.");

	status.textContent = "Mining deployment transaction…";

	// Mine the deployment before calling the contract.
	await memoryClient.tevmMine();

	// Bind the typed read and write helpers to this deployment.
	const deployedContract = SimpleContract.withAddress(address);

	status.textContent = "Reading the contract value…";

	const contractResult = await memoryClient.tevmContract(
		deployedContract.read.get(),
	);
	if (contractResult.errors) throw contractResult.errors;
	if (typeof contractResult.data !== "bigint") throw new Error("Missing initial value.");
	// Compare the EVM output with the value decoded using the contract ABI.
	console.log("Raw output", contractResult.rawData);
	console.log("Decoded value", contractResult.data);
	console.log("Execution gas", contractResult.executionGasUsed);

	const newValue = 10_000n;
	status.textContent = `Current value ${contractResult.data}. Changing value to ${newValue}`;

	// Queue a transaction only if the simulated setter succeeds.
	const writeResult = await memoryClient.tevmContract({
		addToMempool: "on-success",
		...deployedContract.write.set(newValue),
	});
	if (writeResult.errors) throw writeResult.errors;
	const hash = writeResult.txHash;
	if (!hash || !/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error("Missing update hash.");

	status.textContent = `Mining transaction ${writeResult.txHash}…`;

	await memoryClient.tevmMine();

	const receipt = await memoryClient.getTransactionReceipt({ hash });
	console.log(receipt);
	if (receipt.status === "reverted") throw new Error("The update reverted.");
	if (receipt.status !== "success" || typeof receipt.blockNumber !== "bigint") {
		throw new Error("Incomplete update receipt.");
	}

	status.textContent = "Reading updated storage…";

	const updated = await memoryClient.tevmContract(deployedContract.read.get());
	if (updated.errors) throw updated.errors;
	if (updated.data !== newValue) throw new Error("The mined value differs from the requested update.");
	await showAccount(memoryClient, address);
	status.setAttribute("data-state", "success");
	status.textContent = `Value updated from ${contractResult.data} to ${updated.data} in block ${receipt.blockNumber}.`;
}

function showError(error: unknown, message: string) {
	console.error(error);
	status.setAttribute("data-state", "error");
	status.textContent = message;
	document.querySelector("#retry")!.removeAttribute("hidden");
}

runApp().catch((error) => showError(error, "The simulation could not finish."));
