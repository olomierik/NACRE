// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IV3SwapRouter} from "../AetherVault.sol";

/// Test-only token with chosen decimals and free minting.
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

/// Test-only Chainlink feed.
contract MockFeed {
    uint8 public immutable decimals;
    int256 public answer;
    uint256 public updatedAt;

    constructor(uint8 decimals_, int256 answer_) {
        decimals = decimals_;
        answer = answer_;
        updatedAt = block.timestamp;
    }

    function set(int256 answer_, uint256 updatedAt_) external {
        answer = answer_;
        updatedAt = updatedAt_;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, answer, updatedAt, updatedAt, 1);
    }
}

/// Test-only router: pays `out = amountIn * num / den` of tokenOut from its own balance.
contract MockRouter {
    mapping(address => mapping(address => uint256[2])) public rate;
    address public lastRecipient;

    function setRate(address tokenIn, address tokenOut, uint256 num, uint256 den) external {
        rate[tokenIn][tokenOut] = [num, den];
    }

    function exactInputSingle(IV3SwapRouter.ExactInputSingleParams calldata p) external returns (uint256 out) {
        uint256[2] memory r = rate[p.tokenIn][p.tokenOut];
        out = (p.amountIn * r[0]) / r[1];
        require(out >= p.amountOutMinimum, "Too little received");
        lastRecipient = p.recipient;
        IERC20(p.tokenIn).transferFrom(msg.sender, address(this), p.amountIn);
        IERC20(p.tokenOut).transfer(p.recipient, out);
    }
}
