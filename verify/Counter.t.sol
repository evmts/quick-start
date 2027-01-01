// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

import {Counter} from "../contracts/Counter.s.sol";

// Run from the repository root with Foundry and a local solc (0.8.30 tested).
// FOUNDRY_TEST=verify forge test --root . -C verify --offline --use "$(command -v solc)" -j 1 --no-cache --out "$(mktemp -d)"
// Only use cheatcodes to seed large initial counts and inspect slot zero.
interface Vm {
    function store(address target, bytes32 slot, bytes32 value) external;
    function load(address target, bytes32 slot) external view returns (bytes32);
}

contract CounterBoundaryTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant MAX = type(uint256).max;

    function checkValue(Counter counter, uint256 expected) private view {
        require(counter.count() == expected, "getter disagrees with model");
        require(uint256(vm.load(address(counter), 0)) == expected, "unexpected slot zero");
    }

    function checkOverflow(bool ok, bytes memory result) private pure {
        require(!ok, "overflow succeeded");
        require(keccak256(result) == keccak256(abi.encodeWithSignature("Panic(uint256)", 0x11)), "wrong panic");
    }

    function attempt(Counter counter, bool shouldPanic) private {
        (bool ok, bytes memory result) = address(counter).call(abi.encodeCall(Counter.increment, ()));
        if (shouldPanic) {
            checkOverflow(ok, result);
        } else {
            require(ok && result.length == 0, "valid increment failed");
        }
    }

    // Every four-call trace over two addresses, for every pair of initial
    // capacities in [0, 4]. Compute each prefix from attempted calls alone.
    function testCheckedHistory() external {
        Counter[2] memory counters = [new Counter(), new Counter()];
        for (uint256 left = 0; left <= 4; ++left) {
            for (uint256 right = 0; right <= 4; ++right) {
                for (uint256 trace = 0; trace < 16; ++trace) {
                    checkTrace(counters, [left, right], trace);
                }
            }
        }
    }

    function checkTrace(Counter[2] memory counters, uint256[2] memory capacity, uint256 trace) private {
        uint256[2] memory calls;
        for (uint256 id = 0; id < 2; ++id) {
            vm.store(address(counters[id]), 0, bytes32(MAX - capacity[id]));
            checkValue(counters[id], MAX - capacity[id]);
        }

        for (uint256 i = 0; i < 4; ++i) {
            uint256 target = (trace >> i) & 1;
            ++calls[target];
            attempt(counters[target], calls[target] > capacity[target]);
            for (uint256 id = 0; id < 2; ++id) {
                uint256 remaining = capacity[id] > calls[id] ? capacity[id] - calls[id] : 0;
                checkValue(counters[id], MAX - remaining);
            }
        }
    }

    function incrementTwice(Counter counter) external {
        counter.increment();
        counter.increment();
    }

    // Both calls share a reverting frame here. The first increment must also
    // roll back when the second panic propagates through incrementTwice.
    function testPropagatedOverflowRollsBackBothCalls() external {
        Counter counter = new Counter();
        vm.store(address(counter), 0, bytes32(MAX - 1));
        (bool ok, bytes memory result) = address(this).call(abi.encodeCall(this.incrementTwice, (counter)));
        checkOverflow(ok, result);
        checkValue(counter, MAX - 1);
        attempt(counter, false);
        checkValue(counter, MAX);
    }

    function testCarryAcrossEveryBit() external {
        Counter counter = new Counter();
        for (uint256 bit = 1; bit < 256; ++bit) {
            uint256 next = 1 << bit;
            vm.store(address(counter), 0, bytes32(next - 1));
            attempt(counter, false);
            checkValue(counter, next);
        }
    }
}
