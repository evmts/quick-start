# Tevm quick start

Deploy and update `SimpleContract` in your browser using Tevm’s in-memory EVM. The demo reads from the public Optimism RPC, then runs transactions on a local fork.

## Run the demo

Use Node.js 24 and pnpm 12.30.1. From the repository root, run both commands.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open the local URL printed by Vite. After the transaction succeeds and the storage request completes, the page shows the value changing from `420` to `10000` and displays the updated contract storage. Select **Deployed bytecode** to inspect the contract.

The demo needs JavaScript and internet access. If the page can’t load the demo, check that Vite is still running. If the Optimism fork can’t start, check your connection to the public RPC. Select **Try again** to reload the page and start a fresh simulation.

You can also [open the demo in StackBlitz](https://stackblitz.com/~/github.com/evmts/quick-start?file=src/main.ts). If the editor underlines the Solidity import in [src/main.ts](./src/main.ts), open the command palette, choose **TypeScript: Select TypeScript Version**, then **Use Workspace Version**.

## Explore the examples

Run the local tests once with `pnpm test run`. They include the [check that the frontend size budget rejects a missing counter entry](./bench/frontend.test.mjs).

- [src/main.ts](./src/main.ts) deploys the contract, mines the update and checks the transaction receipt.
- [src/counting.spec.ts](./src/counting.spec.ts) shows how to queue and mine increments for two independent counters.
- [src/counter.spec.ts](./src/counter.spec.ts) calls a JavaScript precompile from Solidity to write and read a temporary file.
- [src/treeShakableExample.spec.ts](./src/treeShakableExample.spec.ts) uses tree-shakable Tevm and viem actions to write and read a local contract.

The [waterfall benchmark](./src/waterfall.bench.ts) compares two sequential reads with one Solidity script at the same Optimism block. It uses the public RPC and requires internet access. Run it separately with `pnpm exec vitest bench --run src/waterfall.bench.ts`.

## Follow the original tutorial commits

Each link opens the change that introduced that step. For current setup instructions, see the [Tevm quickstart](https://www.tevm.sh/start/quickstart/).

1. [Create an in-memory EVM with `createMemoryClient`](https://github.com/evmts/quick-start/commit/14cc9ae57fdec784f9d779010b91df9b6935055a).
2. Use viem actions to [get the block number](https://github.com/evmts/quick-start/commit/3ce876cb27022befebc22f64562afacc125da078) and [look up a transaction receipt](https://github.com/evmts/quick-start/commit/d3371fbec7e3ed5e8da7b6447c0845127a4bb064).
3. [Read an account with `memoryClient.tevmGetAccount`](https://github.com/evmts/quick-start/commit/6cf495c4ca5bfceeb1c21a0cf31f206458241791), [update it with `memoryClient.tevmSetAccount`](https://github.com/evmts/quick-start/commit/8079d4afcbb8f6494bab4100bf0d17109f3cf923) and [use prefunded accounts](https://github.com/evmts/quick-start/commit/b00e2c3489c3dc2d38b7d31dc5d4d4fd25c0f622).
4. [Create a transaction with `memoryClient.tevmCall`](https://github.com/evmts/quick-start/commit/831ad06fa7c7143a351edda0b02741048bd623d7) and [mine a block with `memoryClient.tevmMine`](https://github.com/evmts/quick-start/commit/7418a4afc503335804bdc66834f4bda75d21631a).
5. [Deploy a contract with `memoryClient.tevmDeploy`](https://github.com/evmts/quick-start/commit/dbbeb75ec1006d1639169b227858a819b37ffd53) and [call it with `memoryClient.tevmContract`](https://github.com/evmts/quick-start/commit/9ca7d45a3004b5c4f362edab91b245b8955af4ee).
6. [Simplify calls with Tevm contract helpers](https://github.com/evmts/quick-start/commit/aed4d8a4bcdbcda526da159402f138d44f628ad8).
7. [Import Solidity scripts into tests](https://github.com/evmts/quick-start/commit/de0b4ace7cb192dc86e6d4fe7a36d847b7944853) and [call JavaScript from Solidity](https://github.com/evmts/quick-start/commit/2551ecb01eb5a01863b4b9a58592c7ebb256491b).

## Next.js example

The [Next.js example](https://github.com/evmts/tevm-examples/tree/main/apps/next) uses a Tevm memory client to inspect contracts and simulate calls on a forked chain. [0xpolarzero](https://github.com/0xpolarzero) built the original simulator. [View the original screenshot](https://github.com/evmts/quick-start/assets/35039927/b7fca77e-9542-42ad-894a-3fe5eb838fed).

## Community

[Star Tevm on GitHub](https://github.com/evmts/tevm) or [join the discussion on Telegram](https://t.me/+ANThR9bHDLAwMjUx).

## Tested behavior

The [deployment test](src/deployment.spec.ts) runs the demo’s contract on an in-memory EVM with the Optimism chain settings. It checks that the value remains `420` while the write is pending, then verifies a successful receipt, a getter result of `10000` and the same value in storage slot zero. This test runs offline.

The [browser flow tests](src/app.spec.ts) check that a missing module offers a retry while a slow fork stays in progress. They use a simulated Optimism connection to check the order of deployment, mining, and receipt handling. The [counter tests](src/counting.spec.ts) mine writes in a real in-memory client. The [file session tests](src/fileSessions.spec.ts) exercise the precompile in temporary directories.

The app reads the getter again after mining and reports success only when the value matches the request. The [history tests](src/counterHistory.spec.ts) replay seeded operations and check each address at earlier blocks. The [Lean model](verify/Counter.lean) proves that every increment counts exactly once, for any sequence of queued writes and mined blocks, and that earlier blocks keep their values.

Run `pnpm test run --maxWorkers=1` after setup. When changing these tests, update this guide in the same change. [How the check works](https://github.com/smithersai/action/blob/2c1ef951d3fdb397325333f7c3a26429e5a315af/docs/impact.md)
