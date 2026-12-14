// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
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

/// A token that keeps 1% of every transfer, to check that bonds count what arrived.
contract MockFeeToken is MockToken {
    constructor() MockToken("FEE", 18) {}

    function _update(address from, address to, uint256 value) internal override {
        uint256 fee = from == address(0) || to == address(0) ? 0 : value / 100;
        super._update(from, to, value - fee);
        if (fee > 0) super._update(from, address(0xdead), fee);
    }
}

/// OpenZeppelin's timelock, so tests get an artifact for it.
contract TestTimelock is TimelockController {
    constructor(uint256 delay, address[] memory proposers, address[] memory executors)
        TimelockController(delay, proposers, executors, address(0))
    {}
}
