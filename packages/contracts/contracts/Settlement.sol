// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {EIP712Upgradeable} from "@openzeppelin/contracts-upgradeable/utils/cryptography/EIP712Upgradeable.sol";
import {ProtocolBase} from "./ProtocolBase.sol";
import {IBondVault, IGuaranteeRegistry, IMonitorStaking, ISettlement, Terms} from "./interfaces/IBonded.sol";

/**
 * @title Settlement
 * @notice Epoch results and payout claims.
 *
 * 1. After an epoch ends, the aggregator submits the Merkle root of what each buyer is owed,
 *    signed by at least two thirds of the active monitors. Anyone may submit a signed root.
 * 2. A 24-hour challenge window opens. The provider can dispute it in DisputeCourt, which
 *    holds that guarantee's payouts for the epoch until the arbitrator decides.
 * 3. With no dispute, anyone finalizes the epoch: the total is taken from the bond (never more
 *    than the per-epoch cap, which the root is checked against), and the protocol fee on the
 *    epoch's covered volume goes to the treasury.
 * 4. Buyers, or a relayer for them, claim with a Merkle proof; the USDC always goes to the
 *    buyer. No buyer can claim more than 20% of the cap. Unclaimed payouts return to the bond
 *    after 90 days.
 *
 * If the bond held less than the total, every claim is paid pro rata.
 */
contract Settlement is ProtocolBase, EIP712Upgradeable, ReentrancyGuardTransient, ISettlement {
    using SafeERC20 for IERC20;

    uint64 public constant CHALLENGE_WINDOW = 24 hours;
    uint64 public constant CLAIM_PERIOD = 90 days;
    uint16 public constant MAX_PROTOCOL_FEE_BPS = 200;
    uint16 public constant MAX_BUYER_SHARE_BPS = 2000;
    bytes32 public constant EPOCH_ROOT_TYPEHASH =
        keccak256("EpochRoot(uint256 guaranteeId,uint256 epoch,bytes32 root,uint256 total,uint256 coveredVolume)");

    enum State {
        None,
        Challenge,
        Disputed,
        Finalized,
        Voided
    }

    struct Root {
        bytes32 root;
        uint128 total;
        uint128 coveredVolume;
        uint128 funded;
        uint128 paid;
        uint64 challengeEnds;
        uint64 claimDeadline;
        State state;
        bool swept;
    }

    IERC20 public usdc;
    IGuaranteeRegistry public registry;
    IBondVault public bondVault;
    IMonitorStaking public monitors;
    address public court;
    address public treasury;
    uint16 public protocolFeeBps;

    mapping(uint256 => mapping(uint64 => Root)) public roots;
    mapping(uint256 => mapping(uint64 => mapping(address => bool))) public claimed;
    /// Epochs per guarantee in the challenge window or disputed (bond withdrawals wait for 0).
    mapping(uint256 => uint256) public openClaims;

    event RootSubmitted(
        uint256 indexed id, uint64 indexed epoch, bytes32 root, uint256 total, uint256 coveredVolume, uint64 challengeEnds
    );
    event Challenged(uint256 indexed id, uint64 indexed epoch);
    event DisputeResolved(uint256 indexed id, uint64 indexed epoch, bool upheld);
    event Finalized(uint256 indexed id, uint64 indexed epoch, uint256 funded, uint256 fee);
    event Claimed(uint256 indexed id, uint64 indexed epoch, address indexed buyer, uint256 amount, uint256 paid);
    event Swept(uint256 indexed id, uint64 indexed epoch, uint256 amount);
    event ProtocolFeeSet(uint16 bps);

    error UnknownGuarantee();
    error EpochNotOver();
    error InactiveEpoch();
    error AlreadySubmitted();
    error EmptyRoot();
    error OverCap();
    error NotEnoughSignatures();
    error BadSignatureOrder();
    error WrongState();
    error WindowOpen();
    error WindowClosed();
    error NotCourt();
    error AlreadyClaimed();
    error OverBuyerShare();
    error BadProof();
    error ClaimPeriodOver();
    error FeeTooHigh();

    function initialize(
        address owner_,
        address guardian_,
        address usdc_,
        address registry_,
        address bondVault_,
        address monitors_,
        address treasury_
    ) external initializer {
        __ProtocolBase_init(owner_, guardian_);
        __EIP712_init("BondedSettlement", "1");
        if (usdc_ == address(0) || registry_ == address(0) || bondVault_ == address(0) || monitors_ == address(0)) {
            revert ZeroAddress();
        }
        usdc = IERC20(usdc_);
        registry = IGuaranteeRegistry(registry_);
        bondVault = IBondVault(bondVault_);
        monitors = IMonitorStaking(monitors_);
        treasury = treasury_;
    }

    function setCourt(address c) external onlyOwner {
        if (court != address(0)) revert AlreadySet();
        if (c == address(0)) revert ZeroAddress();
        court = c;
    }

    function setProtocolFeeBps(uint16 bps) external onlyOwner {
        if (bps > MAX_PROTOCOL_FEE_BPS) revert FeeTooHigh();
        protocolFeeBps = bps;
        emit ProtocolFeeSet(bps);
    }

    function setTreasury(address t) external onlyOwner {
        treasury = t;
    }

    modifier onlyCourt() {
        if (msg.sender != court) revert NotCourt();
        _;
    }

    /// EIP-712 digest the monitors sign for an epoch root.
    function epochRootDigest(uint256 id, uint64 epoch, bytes32 root, uint256 total, uint256 coveredVolume)
        public
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(EPOCH_ROOT_TYPEHASH, id, uint256(epoch), root, total, coveredVolume)));
    }

    /// @param sigs Signatures of distinct active monitors, sorted by signer address (ascending).
    function submitEpochRoot(
        uint256 id,
        uint64 epoch,
        bytes32 root,
        uint256 total,
        uint256 coveredVolume,
        bytes[] calldata sigs
    ) external whenNotPaused {
        if (!registry.exists(id)) revert UnknownGuarantee();
        if (!registry.activeAt(id, epoch)) revert InactiveEpoch();
        Terms memory t = registry.termsAt(id, epoch);
        if (uint256(epoch + 1) * t.epochLength > block.timestamp) revert EpochNotOver();
        Root storage r = roots[id][epoch];
        if (r.state != State.None) revert AlreadySubmitted();
        if (root == bytes32(0) || total == 0) revert EmptyRoot();
        if (total > t.epochCap) revert OverCap();

        _checkSignatures(epochRootDigest(id, epoch, root, total, coveredVolume), sigs);

        uint64 ends = uint64(block.timestamp) + CHALLENGE_WINDOW;
        r.root = root;
        r.total = uint128(total);
        r.coveredVolume = uint128(coveredVolume);
        r.challengeEnds = ends;
        r.state = State.Challenge;
        openClaims[id] += 1;
        emit RootSubmitted(id, epoch, root, total, coveredVolume, ends);
    }

    /// At least two thirds of the active monitors, each counted once.
    function _checkSignatures(bytes32 digest, bytes[] calldata sigs) internal view {
        uint256 count;
        address last;
        for (uint256 i = 0; i < sigs.length; i++) {
            address signer = ECDSA.recover(digest, sigs[i]);
            if (signer <= last) revert BadSignatureOrder();
            last = signer;
            if (monitors.isActive(signer)) count++;
        }
        uint256 active = monitors.activeCount();
        if (active == 0 || count * 3 < active * 2) revert NotEnoughSignatures();
    }

    /// DisputeCourt: the provider disputed during the challenge window.
    function openChallenge(uint256 id, uint64 epoch) external onlyCourt {
        Root storage r = roots[id][epoch];
        if (r.state != State.Challenge) revert WrongState();
        if (block.timestamp >= r.challengeEnds) revert WindowClosed();
        r.state = State.Disputed;
        emit Challenged(id, epoch);
    }

    /// DisputeCourt: upheld voids the epoch; rejected lets it finalize at once.
    function resolveDispute(uint256 id, uint64 epoch, bool upheld) external onlyCourt {
        Root storage r = roots[id][epoch];
        if (r.state != State.Disputed) revert WrongState();
        if (upheld) {
            r.state = State.Voided;
            openClaims[id] -= 1;
        } else {
            r.state = State.Challenge;
            r.challengeEnds = uint64(block.timestamp);
        }
        emit DisputeResolved(id, epoch, upheld);
    }

    function finalize(uint256 id, uint64 epoch) external whenNotPaused nonReentrant {
        Root storage r = roots[id][epoch];
        if (r.state != State.Challenge) revert WrongState();
        if (block.timestamp < r.challengeEnds) revert WindowOpen();
        r.state = State.Finalized;
        r.claimDeadline = uint64(block.timestamp) + CLAIM_PERIOD;
        openClaims[id] -= 1;
        uint256 funded = bondVault.slash(id, r.total, address(this));
        r.funded = uint128(funded);
        uint256 fee;
        if (protocolFeeBps != 0 && treasury != address(0)) {
            fee = bondVault.slash(id, (uint256(r.coveredVolume) * protocolFeeBps) / 10_000, treasury);
        }
        emit Finalized(id, epoch, funded, fee);
    }

    /// Pays `buyer` its payout. Anyone may call (the relayer pays the gas); USDC goes to `buyer`.
    function claim(uint256 id, uint64 epoch, address buyer, uint256 amount, bytes32[] calldata proof)
        external
        whenNotPaused
        nonReentrant
        returns (uint256 paid)
    {
        Root storage r = roots[id][epoch];
        if (r.state != State.Finalized) revert WrongState();
        if (block.timestamp > r.claimDeadline) revert ClaimPeriodOver();
        if (claimed[id][epoch][buyer]) revert AlreadyClaimed();
        Terms memory t = registry.termsAt(id, epoch);
        if (amount * 10_000 > uint256(t.epochCap) * MAX_BUYER_SHARE_BPS) revert OverBuyerShare();
        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(id, uint256(epoch), buyer, amount))));
        if (!MerkleProof.verifyCalldata(proof, r.root, leaf)) revert BadProof();
        claimed[id][epoch][buyer] = true;
        paid = r.funded == r.total ? amount : (amount * r.funded) / r.total;
        r.paid += uint128(paid);
        usdc.safeTransfer(buyer, paid);
        emit Claimed(id, epoch, buyer, amount, paid);
    }

    /// After 90 days, what nobody claimed goes back to the provider's bond.
    function sweepExpired(uint256 id, uint64 epoch) external nonReentrant {
        Root storage r = roots[id][epoch];
        if (r.state != State.Finalized || r.swept) revert WrongState();
        if (block.timestamp <= r.claimDeadline) revert WindowOpen();
        r.swept = true;
        uint256 rest = uint256(r.funded) - r.paid;
        if (rest > 0) {
            usdc.forceApprove(address(bondVault), rest);
            bondVault.credit(id, rest);
        }
        emit Swept(id, epoch, rest);
    }

    function stateOf(uint256 id, uint64 epoch) external view returns (State) {
        return roots[id][epoch].state;
    }
}
