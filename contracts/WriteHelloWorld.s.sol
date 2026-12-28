// SPDX-License-Identifier: MIT
pragma solidity >0.8.0;

import {Fs} from "./Fs.sol";

/// @title WriteHelloWorld Contract
/// @notice Writes a caller-supplied message to a file.
/// @dev This contract depends on the Fs contract to write files.
contract WriteHelloWorld {
    
    /// @notice Writes the given data to the requested file.
    /// @dev Uses the Fs contract to write the file.
    /// @param fs An instance of the Fs contract.
    /// @param path Destination file path.
    /// @param data Text to write.
    function hello(Fs fs, string calldata path, string calldata data) public {
        require(fs.writeFile(path, data), "File write failed");
    }
}
