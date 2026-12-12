// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// Chainlink AggregatorV3Interface (the subset used here):
/// https://github.com/smartcontractkit/chainlink/blob/develop/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol
interface IAggregatorV3 {
    function decimals() external view returns (uint8);

    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

/// Uniswap SwapRouter02's exactInputSingle (IV3SwapRouter, no deadline field):
/// https://github.com/Uniswap/swap-router-contracts/blob/main/contracts/interfaces/IV3SwapRouter.sol
interface IV3SwapRouter {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

/**
 * @title AetherVault
 * @notice A trading vault the owner deploys and funds with a dollar stablecoin. A separate
 * agent key may only swap between that stablecoin and owner-listed tokens on one Uniswap v3
 * router, with the output always paid back to this contract, at a price no worse than the
 * Chainlink price minus a slippage limit, within a per-buy cap, a total-exposure cap and a
 * daily volume cap. The agent can never withdraw. The owner can withdraw, pause, change the
 * agent and the rules at any time.
 *
 * UNAUDITED. Do not deposit funds you cannot afford to lose until an independent audit.
 *
 * Assumptions: the quote token is worth $1 (USDC/USDG); feeds report USD per whole token;
 * listed tokens are plain ERC-20s (no fee-on-transfer; balances are measured, not assumed).
 */
contract AetherVault is Ownable2Step, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Market {
        address feed;
        uint32 maxOracleAge;
        uint8 tokenDecimals;
        uint8 feedDecimals;
        bool enabled;
    }

    struct Limits {
        /// Largest single agent buy, in quote-token units.
        uint256 maxBuy;
        /// Most the vault may hold in listed tokens (valued at the oracle) after an agent buy.
        uint256 maxExposure;
        /// Agent buys + sells per UTC day, in quote-token units (bounds churn).
        uint256 maxDailyVolume;
        /// Worst fill accepted, below the oracle-implied output, in basis points.
        uint16 maxSlippageBps;
        bool agentMaySell;
    }

    uint16 public constant SLIPPAGE_CAP_BPS = 1_000;
    uint256 public constant MAX_MARKETS = 32;

    address public immutable router;
    IERC20 public immutable quote;
    uint8 public immutable quoteDecimals;

    address public agent;
    Limits public limits;
    mapping(address token => Market) public markets;
    address[] public listed;
    uint256 public volumeDay;
    uint256 public volumeToday;

    event AgentChanged(address indexed agent);
    event LimitsChanged(Limits limits);
    event MarketSet(address indexed token, address feed, uint32 maxOracleAge, bool enabled);
    event Swapped(
        address indexed by, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 oraclePrice
    );
    event Withdrawn(address indexed token, address indexed to, uint256 amount);

    error NotAllowed();
    error Expired();
    error ZeroAmount();
    error NotQuotePair();
    error MarketNotAllowed(address token);
    error AgentMayNotSell();
    error BuyTooLarge(uint256 notional, uint256 maxBuy);
    error DailyVolumeExceeded(uint256 volume, uint256 maxDailyVolume);
    error ExposureTooHigh(uint256 exposure, uint256 maxExposure);
    error BadPrice(address feed);
    error StalePrice(address feed, uint256 updatedAt);
    error FillTooLow(uint256 received, uint256 minimum);
    error BadLimits();
    error BadMarket();
    error TooManyMarkets();

    /// @param agent_ The key allowed to trade (never to withdraw).
    /// @param router_ Uniswap SwapRouter02 on this chain.
    /// @param quote_ The dollar stablecoin the vault is funded with.
    /// @param tokens_ Tokens the agent may trade; feeds_ and maxOracleAges_ line up with it.
    constructor(
        address agent_,
        address router_,
        address quote_,
        Limits memory limits_,
        address[] memory tokens_,
        address[] memory feeds_,
        uint32[] memory maxOracleAges_
    ) Ownable(msg.sender) {
        if (router_ == address(0) || quote_ == address(0)) revert BadMarket();
        if (tokens_.length != feeds_.length || tokens_.length != maxOracleAges_.length) revert BadMarket();
        router = router_;
        quote = IERC20(quote_);
        quoteDecimals = IERC20Metadata(quote_).decimals();
        _setAgent(agent_);
        _setLimits(limits_);
        for (uint256 i = 0; i < tokens_.length; i++) {
            _setMarket(tokens_[i], feeds_[i], maxOracleAges_[i], true);
        }
    }

    // ------------------------------------------------------------------ trading

    /**
     * @notice Swap the quote token for a listed token (buy) or back (sell) on the router.
     * The output goes to this contract. `minOut` can only tighten the oracle floor.
     */
    function swap(address tokenIn, address tokenOut, uint24 fee, uint256 amountIn, uint256 minOut, uint256 deadline)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 received)
    {
        bool byOwner = msg.sender == owner();
        if (!byOwner && msg.sender != agent) revert NotAllowed();
        if (block.timestamp > deadline) revert Expired();
        if (amountIn == 0) revert ZeroAmount();
        bool buy = tokenIn == address(quote);
        if (buy == (tokenOut == address(quote))) revert NotQuotePair();

        (uint256 minimum, uint256 price) = _minimumOut(buy ? tokenOut : tokenIn, buy, byOwner, amountIn, minOut);
        received = _route(tokenIn, tokenOut, fee, amountIn, minimum);

        if (buy && !byOwner) {
            uint256 exposure = exposureValue();
            if (exposure > limits.maxExposure) revert ExposureTooHigh(exposure, limits.maxExposure);
        }
        emit Swapped(msg.sender, tokenIn, tokenOut, amountIn, received, price);
    }

    /// Checks the market and the agent's caps, counts volume, and returns the least output
    /// accepted: the oracle-implied output minus the slippage limit, or `minOut` if higher.
    function _minimumOut(address token, bool buy, bool byOwner, uint256 amountIn, uint256 minOut)
        private
        returns (uint256 minimum, uint256 price)
    {
        Market memory m = markets[token];
        if (!m.enabled) revert MarketNotAllowed(token);
        if (!buy && !byOwner && !limits.agentMaySell) revert AgentMayNotSell();
        price = _price(m, true);
        uint256 notional = buy ? amountIn : _toQuote(amountIn, price, m);
        if (!byOwner) {
            if (buy && notional > limits.maxBuy) revert BuyTooLarge(notional, limits.maxBuy);
            _countVolume(notional);
        }
        uint256 fair = buy ? _toToken(amountIn, price, m) : notional;
        uint256 floor = Math.mulDiv(fair, 10_000 - limits.maxSlippageBps, 10_000);
        minimum = minOut > floor ? minOut : floor;
    }

    /// One exact-input swap on the router, paid to this contract; returns what arrived.
    function _route(address tokenIn, address tokenOut, uint24 fee, uint256 amountIn, uint256 minimum)
        private
        returns (uint256 received)
    {
        uint256 before = IERC20(tokenOut).balanceOf(address(this));
        IERC20(tokenIn).forceApprove(router, amountIn);
        IV3SwapRouter(router).exactInputSingle(
            IV3SwapRouter.ExactInputSingleParams({
                tokenIn: tokenIn,
                tokenOut: tokenOut,
                fee: fee,
                recipient: address(this),
                amountIn: amountIn,
                amountOutMinimum: minimum,
                sqrtPriceLimitX96: 0
            })
        );
        IERC20(tokenIn).forceApprove(router, 0);
        received = IERC20(tokenOut).balanceOf(address(this)) - before;
        if (received < minimum) revert FillTooLow(received, minimum);
    }

    /// @notice Value of every listed token the vault holds, in quote units, at oracle prices
    /// (staleness is not checked here, so a closed market does not block reading it).
    function exposureValue() public view returns (uint256 total) {
        for (uint256 i = 0; i < listed.length; i++) {
            address t = listed[i];
            uint256 bal = IERC20(t).balanceOf(address(this));
            if (bal == 0) continue;
            Market memory m = markets[t];
            total += _toQuote(bal, _price(m, false), m);
        }
    }

    function listedCount() external view returns (uint256) {
        return listed.length;
    }

    // ------------------------------------------------------------------ owner

    function withdraw(address token, uint256 amount, address to) external onlyOwner nonReentrant {
        if (to == address(0)) revert NotAllowed();
        IERC20(token).safeTransfer(to, amount);
        emit Withdrawn(token, to, amount);
    }

    function setAgent(address agent_) external onlyOwner {
        _setAgent(agent_);
    }

    function setLimits(Limits calldata limits_) external onlyOwner {
        _setLimits(limits_);
    }

    function setMarket(address token, address feed, uint32 maxOracleAge, bool enabled) external onlyOwner {
        _setMarket(token, feed, maxOracleAge, enabled);
    }

    /// @notice The owner or the agent can stop trading; only the owner can resume it.
    function pause() external {
        if (msg.sender != owner() && msg.sender != agent) revert NotAllowed();
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    // ------------------------------------------------------------------ internals

    function _setAgent(address agent_) private {
        agent = agent_;
        emit AgentChanged(agent_);
    }

    function _setLimits(Limits memory l) private {
        if (l.maxSlippageBps > SLIPPAGE_CAP_BPS) revert BadLimits();
        limits = l;
        emit LimitsChanged(l);
    }

    function _setMarket(address token, address feed, uint32 maxOracleAge, bool enabled) private {
        if (token == address(0) || token == address(quote) || feed == address(0) || maxOracleAge == 0) {
            revert BadMarket();
        }
        Market storage m = markets[token];
        if (m.feed == address(0)) {
            if (listed.length >= MAX_MARKETS) revert TooManyMarkets();
            listed.push(token);
        }
        uint8 td = IERC20Metadata(token).decimals();
        uint8 fd = IAggregatorV3(feed).decimals();
        if (td > 30 || fd > 30) revert BadMarket();
        markets[token] =
            Market({feed: feed, maxOracleAge: maxOracleAge, tokenDecimals: td, feedDecimals: fd, enabled: enabled});
        emit MarketSet(token, feed, maxOracleAge, enabled);
    }

    function _countVolume(uint256 notional) private {
        uint256 day = block.timestamp / 1 days;
        if (day != volumeDay) {
            volumeDay = day;
            volumeToday = 0;
        }
        uint256 v = volumeToday + notional;
        if (v > limits.maxDailyVolume) revert DailyVolumeExceeded(v, limits.maxDailyVolume);
        volumeToday = v;
    }

    /// USD per whole token, with the feed's decimals.
    function _price(Market memory m, bool fresh) private view returns (uint256) {
        (, int256 answer,, uint256 updatedAt,) = IAggregatorV3(m.feed).latestRoundData();
        if (answer <= 0) revert BadPrice(m.feed);
        if (fresh && (updatedAt > block.timestamp || block.timestamp - updatedAt > m.maxOracleAge)) {
            revert StalePrice(m.feed, updatedAt);
        }
        return uint256(answer);
    }

    /// token units -> quote units: amount * price * 10^qd / 10^(td + fd)
    function _toQuote(uint256 amount, uint256 price, Market memory m) private view returns (uint256) {
        return Math.mulDiv(amount, price * 10 ** quoteDecimals, 10 ** (uint256(m.tokenDecimals) + m.feedDecimals));
    }

    /// quote units -> token units: amount * 10^(td + fd) / (price * 10^qd)
    function _toToken(uint256 amount, uint256 price, Market memory m) private view returns (uint256) {
        return Math.mulDiv(amount, 10 ** (uint256(m.tokenDecimals) + m.feedDecimals), price * 10 ** quoteDecimals);
    }
}
