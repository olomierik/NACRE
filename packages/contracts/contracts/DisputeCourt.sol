// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {ProtocolBase} from "./ProtocolBase.sol";
import {IGuaranteeRegistry, IMonitorStaking, ISettlement} from "./interfaces/IBonded.sol";

/**
 * @title DisputeCourt
 * @notice A provider disputes an epoch result during its 24-hour challenge window, with the
 * hash of its evidence (logs, proof of maintenance) and the dispute fee. That guarantee's
 * payouts for the epoch wait until the arbitrator (a multisig in version 1) decides, within
 * 72 hours. The losing side pays the fee: upheld refunds the provider and voids the epoch;
 * rejected sends the fee to the treasury and lets the payouts go ahead. If the arbitrator
 * misses the deadline, the results stand and the fee is refunded.
 *
 * Version 2: an upheld dispute can also slash the monitors whose reports were proven wrong.
 */
contract DisputeCourt is ProtocolBase, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    uint64 public constant DECISION_WINDOW = 72 hours;
    uint128 public constant MAX_DISPUTE_FEE = 1_000e6;

    enum Outcome {
        Pending,
        Upheld,
        Rejected,
        Expired
    }

    struct Dispute {
        uint256 guaranteeId;
        uint64 epoch;
        uint64 decideBy;
        address raiser;
        uint128 fee;
        Outcome outcome;
        bytes32 evidenceHash;
    }

    IERC20 public usdc;
    IGuaranteeRegistry public registry;
    ISettlement public settlement;
    IMonitorStaking public monitors;
    address public arbitrator;
    address public treasury;
    uint128 public disputeFee;
    uint256 public nextId;
    mapping(uint256 => Dispute) public disputes;

    event Raised(uint256 indexed disputeId, uint256 indexed guaranteeId, uint64 indexed epoch, bytes32 evidenceHash);
    event Resolved(uint256 indexed disputeId, Outcome outcome);
    event MonitorsPenalized(uint256 indexed disputeId, address[] monitors, uint256 each);

    error NotProvider();
    error NotArbitrator();
    error NotPending();
    error TooEarly();
    error FeeTooHigh();
    error NotUpheld();

    function initialize(
        address owner_,
        address guardian_,
        address usdc_,
        address registry_,
        address settlement_,
        address monitors_,
        address arbitrator_,
        address treasury_
    ) external initializer {
        __ProtocolBase_init(owner_, guardian_);
        if (usdc_ == address(0) || registry_ == address(0) || settlement_ == address(0) || arbitrator_ == address(0)) {
            revert ZeroAddress();
        }
        usdc = IERC20(usdc_);
        registry = IGuaranteeRegistry(registry_);
        settlement = ISettlement(settlement_);
        monitors = IMonitorStaking(monitors_);
        arbitrator = arbitrator_;
        treasury = treasury_;
        disputeFee = 25e6;
        nextId = 1;
    }

    function setArbitrator(address a) external onlyOwner {
        if (a == address(0)) revert ZeroAddress();
        arbitrator = a;
    }

    function setDisputeFee(uint128 fee) external onlyOwner {
        if (fee > MAX_DISPUTE_FEE) revert FeeTooHigh();
        disputeFee = fee;
    }

    function setTreasury(address t) external onlyOwner {
        treasury = t;
    }

    function raise(uint256 guaranteeId, uint64 epoch, bytes32 evidenceHash)
        external
        whenNotPaused
        nonReentrant
        returns (uint256 disputeId)
    {
        if (msg.sender != registry.providerOf(guaranteeId)) revert NotProvider();
        uint128 fee = disputeFee;
        if (fee != 0) usdc.safeTransferFrom(msg.sender, address(this), fee);
        settlement.openChallenge(guaranteeId, epoch);
        disputeId = nextId++;
        disputes[disputeId] = Dispute({
            guaranteeId: guaranteeId,
            epoch: epoch,
            decideBy: uint64(block.timestamp) + DECISION_WINDOW,
            raiser: msg.sender,
            fee: fee,
            outcome: Outcome.Pending,
            evidenceHash: evidenceHash
        });
        emit Raised(disputeId, guaranteeId, epoch, evidenceHash);
    }

    function resolve(uint256 disputeId, bool upheld) external nonReentrant {
        if (msg.sender != arbitrator) revert NotArbitrator();
        Dispute storage d = disputes[disputeId];
        if (d.outcome != Outcome.Pending) revert NotPending();
        d.outcome = upheld ? Outcome.Upheld : Outcome.Rejected;
        settlement.resolveDispute(d.guaranteeId, d.epoch, upheld);
        if (d.fee != 0) {
            address to = upheld ? d.raiser : (treasury == address(0) ? owner() : treasury);
            usdc.safeTransfer(to, d.fee);
        }
        emit Resolved(disputeId, d.outcome);
    }

    /// The arbitrator missed the 72-hour deadline: results stand, the fee is refunded.
    function expire(uint256 disputeId) external nonReentrant {
        Dispute storage d = disputes[disputeId];
        if (d.outcome != Outcome.Pending) revert NotPending();
        if (block.timestamp <= d.decideBy) revert TooEarly();
        d.outcome = Outcome.Expired;
        settlement.resolveDispute(d.guaranteeId, d.epoch, false);
        if (d.fee != 0) usdc.safeTransfer(d.raiser, d.fee);
        emit Resolved(disputeId, Outcome.Expired);
    }

    /// Version 2: slash monitors whose reports an upheld dispute proved wrong.
    function penalizeMonitors(uint256 disputeId, address[] calldata wrong, uint256 each) external nonReentrant {
        if (msg.sender != arbitrator) revert NotArbitrator();
        if (disputes[disputeId].outcome != Outcome.Upheld) revert NotUpheld();
        for (uint256 i = 0; i < wrong.length; i++) monitors.slashMonitor(wrong[i], each);
        emit MonitorsPenalized(disputeId, wrong, each);
    }
}
