// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// A provider's promise, as registered. USDC amounts use 6 decimals.
struct Terms {
    /// keccak256("METHOD https://host/path") of the covered endpoint.
    bytes32 endpointHash;
    /// Promised uptime in basis points (9990 = 99.9%).
    uint32 uptimeTargetBps;
    /// Promised 95th-percentile response time per epoch.
    uint32 p95LatencyMs;
    /// Largest share of failed calls (5xx or timeout), basis points.
    uint32 maxErrorRateBps;
    /// Largest share of responses failing the declared format, basis points.
    uint32 maxSchemaFailBps;
    /// k: buyers receive k times what they spent in breached minutes.
    uint32 payoutMultiple;
    /// Epoch length in seconds, fixed for the life of the guarantee.
    uint32 epochLength;
    /// Most one epoch can pay out.
    uint128 epochCap;
    /// Bond floor: below it the guarantee is under-bonded.
    uint128 minBond;
}

interface IGuaranteeRegistry {
    function exists(uint256 id) external view returns (bool);
    function providerOf(uint256 id) external view returns (address);
    function termsAt(uint256 id, uint64 epoch) external view returns (Terms memory);
    function activeAt(uint256 id, uint64 epoch) external view returns (bool);
}

interface IBondVault {
    function bondOf(uint256 id) external view returns (uint256);
    function slash(uint256 id, uint256 amount, address to) external returns (uint256 slashed);
    function credit(uint256 id, uint256 amount) external;
}

interface ISettlement {
    function openClaims(uint256 id) external view returns (uint256);
    function openChallenge(uint256 id, uint64 epoch) external;
    function resolveDispute(uint256 id, uint64 epoch, bool upheld) external;
}

interface IMonitorStaking {
    function isActive(address monitor) external view returns (bool);
    function activeCount() external view returns (uint256);
    function slashMonitor(address monitor, uint256 amount) external returns (uint256 slashed);
}
