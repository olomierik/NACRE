// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ProtocolBase} from "./ProtocolBase.sol";
import {IBondVault, IGuaranteeRegistry, Terms} from "./interfaces/IBonded.sol";

/**
 * @title GuaranteeRegistry
 * @notice Each provider's promise: the endpoint, uptime, response-time, error-rate and format
 * targets, the payout multiple and cap, the bond floor and the epoch length.
 *
 * Terms lock: a change applies from the next epoch only, so a provider cannot weaken a promise
 * during an outage. Every version is kept, so an epoch is always settled on the terms that
 * were in force during it. Pausing a guarantee also takes effect from the next epoch.
 *
 * Receipts are signed by a dedicated signing key, separate from the bond owner's key, which the
 * provider can rotate. Announced maintenance (24 hours ahead, at most 4 hours per 30 days) is
 * published here and does not count against the guarantee.
 */
contract GuaranteeRegistry is ProtocolBase, IGuaranteeRegistry {
    uint32 public constant MIN_EPOCH = 1 hours;
    uint32 public constant MAX_EPOCH = 1 days;
    uint32 public constant MAX_MULTIPLE = 100;
    uint64 public constant MONTH = 30 days;
    uint64 public constant MAINTENANCE_NOTICE = 24 hours;
    uint64 public constant MAINTENANCE_PER_MONTH = 4 hours;

    struct Versioned {
        uint64 fromEpoch;
        Terms terms;
    }

    struct Guarantee {
        address provider;
        address signer;
        /// Epoch from which the guarantee is paused (0 = not paused).
        uint64 pausedFrom;
    }

    struct Window {
        uint64 start;
        uint64 end;
    }

    uint256 public nextId;
    IBondVault public bondVault;
    mapping(uint256 => Guarantee) internal _g;
    mapping(uint256 => Versioned[]) internal _terms;
    mapping(uint256 => Window[]) internal _maintenance;
    /// Seconds of maintenance announced per guarantee and 30-day period.
    mapping(uint256 => mapping(uint64 => uint64)) public maintenanceUsed;

    event Registered(uint256 indexed id, address indexed provider, address signer, Terms terms);
    event TermsUpdated(uint256 indexed id, uint64 fromEpoch, Terms terms);
    event SignerSet(uint256 indexed id, address signer);
    event GuaranteePaused(uint256 indexed id, uint64 fromEpoch);
    event GuaranteeUnpaused(uint256 indexed id);
    event MaintenanceAnnounced(uint256 indexed id, uint64 start, uint64 end);

    error UnknownGuarantee();
    error NotProvider();
    error BadTerms(string reason);
    error BadWindow(string reason);

    function initialize(address owner_, address guardian_) external initializer {
        __ProtocolBase_init(owner_, guardian_);
        nextId = 1;
    }

    function setBondVault(address vault) external onlyOwner {
        if (address(bondVault) != address(0)) revert AlreadySet();
        if (vault == address(0)) revert ZeroAddress();
        bondVault = IBondVault(vault);
    }

    modifier onlyProvider(uint256 id) {
        if (_g[id].provider == address(0)) revert UnknownGuarantee();
        if (msg.sender != _g[id].provider) revert NotProvider();
        _;
    }

    // --- Provider actions --------------------------------------------------------------

    function register(Terms calldata t, address signer) external whenNotPaused returns (uint256 id) {
        _check(t);
        if (signer == address(0)) revert ZeroAddress();
        id = nextId++;
        _g[id] = Guarantee({provider: msg.sender, signer: signer, pausedFrom: 0});
        _terms[id].push(Versioned({fromEpoch: 0, terms: t}));
        emit Registered(id, msg.sender, signer, t);
    }

    /// New terms apply from the next epoch. Calling again before then replaces them.
    function updateTerms(uint256 id, Terms calldata t) external whenNotPaused onlyProvider(id) {
        _check(t);
        Versioned[] storage v = _terms[id];
        if (t.epochLength != v[0].terms.epochLength) revert BadTerms("epoch length is fixed");
        uint64 from = currentEpoch(id) + 1;
        if (v[v.length - 1].fromEpoch == from) v[v.length - 1].terms = t;
        else v.push(Versioned({fromEpoch: from, terms: t}));
        emit TermsUpdated(id, from, t);
    }

    function setSigner(uint256 id, address signer) external onlyProvider(id) {
        if (signer == address(0)) revert ZeroAddress();
        _g[id].signer = signer;
        emit SignerSet(id, signer);
    }

    /// Pauses the guarantee from the next epoch (the provider or the protocol owner).
    function pause(uint256 id) external {
        Guarantee storage g = _g[id];
        if (g.provider == address(0)) revert UnknownGuarantee();
        if (msg.sender != g.provider && msg.sender != owner()) revert NotProvider();
        if (g.pausedFrom != 0) return;
        g.pausedFrom = currentEpoch(id) + 1;
        emit GuaranteePaused(id, g.pausedFrom);
    }

    function unpause(uint256 id) external {
        Guarantee storage g = _g[id];
        if (g.provider == address(0)) revert UnknownGuarantee();
        if (msg.sender != g.provider && msg.sender != owner()) revert NotProvider();
        g.pausedFrom = 0;
        emit GuaranteeUnpaused(id);
    }

    function announceMaintenance(uint256 id, uint64 start, uint64 end) external onlyProvider(id) {
        if (end <= start) revert BadWindow("ends before it starts");
        if (start < block.timestamp + MAINTENANCE_NOTICE) revert BadWindow("less than 24 hours notice");
        uint64 month = start / MONTH;
        if ((end - 1) / MONTH != month) revert BadWindow("spans two periods");
        uint64 used = maintenanceUsed[id][month] + (end - start);
        if (used > MAINTENANCE_PER_MONTH) revert BadWindow("over 4 hours this period");
        Window[] storage ws = _maintenance[id];
        for (uint256 i = ws.length; i > 0; i--) {
            Window storage w = ws[i - 1];
            if (w.end <= start) break;
            if (start < w.end && w.start < end) revert BadWindow("overlaps a window");
        }
        maintenanceUsed[id][month] = used;
        ws.push(Window({start: start, end: end}));
        emit MaintenanceAnnounced(id, start, end);
    }

    // --- Views -------------------------------------------------------------------------

    function exists(uint256 id) public view returns (bool) {
        return _g[id].provider != address(0);
    }

    function providerOf(uint256 id) external view returns (address) {
        return _g[id].provider;
    }

    function signerOf(uint256 id) external view returns (address) {
        return _g[id].signer;
    }

    function currentEpoch(uint256 id) public view returns (uint64) {
        Versioned[] storage v = _terms[id];
        if (v.length == 0) revert UnknownGuarantee();
        return uint64(block.timestamp / v[0].terms.epochLength);
    }

    /// Terms in force during `epoch`.
    function termsAt(uint256 id, uint64 epoch) public view returns (Terms memory) {
        Versioned[] storage v = _terms[id];
        if (v.length == 0) revert UnknownGuarantee();
        for (uint256 i = v.length; i > 0; i--) {
            if (v[i - 1].fromEpoch <= epoch) return v[i - 1].terms;
        }
        return v[0].terms;
    }

    /// Terms in force now.
    function getTerms(uint256 id) external view returns (Terms memory) {
        return termsAt(id, currentEpoch(id));
    }

    /// Terms that will apply from a later epoch, if any.
    function pendingTerms(uint256 id) external view returns (bool pending, uint64 fromEpoch, Terms memory t) {
        Versioned[] storage v = _terms[id];
        if (v.length == 0) revert UnknownGuarantee();
        Versioned storage last = v[v.length - 1];
        if (last.fromEpoch > currentEpoch(id)) return (true, last.fromEpoch, last.terms);
        return (false, 0, t);
    }

    /// False for epochs from the one the guarantee was paused in.
    function activeAt(uint256 id, uint64 epoch) external view returns (bool) {
        uint64 p = _g[id].pausedFrom;
        return _g[id].provider != address(0) && (p == 0 || epoch < p);
    }

    function isPaused(uint256 id) external view returns (bool) {
        uint64 p = _g[id].pausedFrom;
        return p != 0 && currentEpoch(id) >= p;
    }

    /// Bond below the registered minimum: listings drop the badge.
    function underBonded(uint256 id) external view returns (bool) {
        Terms memory t = termsAt(id, currentEpoch(id));
        return bondVault.bondOf(id) < t.minBond;
    }

    function maintenanceCount(uint256 id) external view returns (uint256) {
        return _maintenance[id].length;
    }

    function maintenanceAt(uint256 id, uint256 i) external view returns (uint64 start, uint64 end) {
        Window storage w = _maintenance[id][i];
        return (w.start, w.end);
    }

    function _check(Terms calldata t) internal pure {
        if (t.endpointHash == bytes32(0)) revert BadTerms("endpoint");
        if (t.uptimeTargetBps < 9000 || t.uptimeTargetBps >= 10_000) revert BadTerms("uptime");
        if (t.p95LatencyMs == 0) revert BadTerms("latency");
        if (t.maxErrorRateBps > 5000 || t.maxSchemaFailBps > 5000) revert BadTerms("rates");
        if (t.payoutMultiple == 0 || t.payoutMultiple > MAX_MULTIPLE) revert BadTerms("multiple");
        if (t.epochLength < MIN_EPOCH || t.epochLength > MAX_EPOCH || 1 days % t.epochLength != 0) {
            revert BadTerms("epoch length");
        }
        if (t.epochCap == 0) revert BadTerms("cap");
        if (t.minBond < t.epochCap) revert BadTerms("bond floor below one epoch cap");
    }
}
