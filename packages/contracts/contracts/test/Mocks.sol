// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {GuaranteeRegistry} from "../GuaranteeRegistry.sol";

/// Test-only token with chosen decimals and free minting (USDC stand-in).
contract MockToken is ERC20 {
    uint8 private immutable _dec;

    constructor(string memory symbol_, uint8 decimals_) ERC20(symbol_, symbol_) {
        _dec = decimals_;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// ERC-1967 proxy, so tests (and deploy scripts) get an artifact for it.
contract BondedProxy is ERC1967Proxy {
    constructor(address implementation, bytes memory data) payable ERC1967Proxy(implementation, data) {}
}

/// An upgrade target for the UUPS test.
contract GuaranteeRegistryV2 is GuaranteeRegistry {
    function version() external pure returns (uint256) {
        return 2;
    }
}
