// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

/**
 * @title SkillBond (UNAUDITED)
 * @notice Sellers lock USDC, and optionally PIX, behind a skill. When a run fails through the
 * seller's fault, the buyer is paid from that bond.
 *
 * - A bond belongs to one skill and one seller wallet, so nobody can bond in a seller's name.
 * - Unbonding takes a cooldown, during which the money can still be slashed.
 * - The attestor (an off-chain key) signs which run failed. Anyone may submit that signature,
 *   once per run. The amount is capped, set aside at once, and paid only after a dispute window.
 * - The seller may dispute inside the window. The arbiter then decides; if it does not decide in
 *   time, the seller gets the money back.
 *
 * Roles: the owner (a timelock) changes settings within fixed limits. The arbiter (a multisig)
 * settles disputes, voids claims and pauses. Neither can withdraw or redirect a bond, but the
 * arbiter can hold withdrawals up by pausing. The contract cannot be upgraded.
 */
contract SkillBond is EIP712, Ownable2Step, Pausable, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;
    using SafeCast for uint256;

    enum Outcome {
        Succeeded,
        Failed,
        SlaBreached
    }

    enum ClaimState {
        None,
        Open,
        Disputed,
        Paid,
        Returned
    }

    struct Bond {
        uint128 active;
        uint128 unbonding;
        uint64 readyAt;
    }

    struct Claim {
        bytes32 skillId;
        address seller;
        address buyer;
        uint128 usdcAmount;
        uint128 pixAmount;
        /// Open: when disputing ends. Disputed: when the arbiter's time to decide ends.
        uint64 deadline;
        ClaimState state;
    }

    struct Attestation {
        bytes32 runId;
        bytes32 skillId;
        address seller;
        address buyer;
        Outcome outcome;
        uint256 usdcAmount;
        uint256 pixAmount;
        uint256 deadline;
    }

    struct Settings {
        uint64 cooldown;
        uint64 disputeWindow;
        uint128 defaultMinBond;
        uint128 maxSlashUsdc;
        uint128 maxSlashPix;
    }

    bytes32 public constant ATTESTATION_TYPEHASH = keccak256(
        "Attestation(bytes32 runId,bytes32 skillId,address seller,address buyer,uint8 outcome,uint256 usdcAmount,uint256 pixAmount,uint256 deadline)"
    );
    uint64 public constant MAX_COOLDOWN = 30 days;
    uint64 public constant MIN_DISPUTE_WINDOW = 1 days;
    /// How long the arbiter has to decide a dispute.
    uint64 public constant DECISION_WINDOW = 14 days;

    IERC20 public immutable usdc;
    IERC20 public immutable pix;

    Settings public settings;
    /// Signs run outcomes. Zero = no new claims.
    address public attestor;
    address public arbiter;
    /// Smallest USDC bond for a skill; 0 = the default.
    mapping(bytes32 skillId => uint128) public minBondOf;
    mapping(bytes32 runId => Claim) public claims;
    /// Paid claims a buyer has not collected yet.
    mapping(address buyer => mapping(IERC20 token => uint256)) public owed;
    mapping(bytes32 skillId => mapping(address seller => mapping(IERC20 token => Bond))) public bonds;

    event Bonded(bytes32 indexed skillId, address indexed seller, address indexed token, uint256 amount);
    event UnbondRequested(
        bytes32 indexed skillId, address indexed seller, address indexed token, uint256 amount, uint64 readyAt
    );
    event UnbondCanceled(bytes32 indexed skillId, address indexed seller, address indexed token, uint256 amount);
    event Withdrawn(bytes32 indexed skillId, address indexed seller, address indexed token, uint256 amount);
    event SlashOpened(
        bytes32 indexed runId,
        bytes32 indexed skillId,
        address indexed seller,
        address buyer,
        Outcome outcome,
        uint256 usdcAmount,
        uint256 pixAmount,
        uint64 disputeUntil
    );
    event SlashDisputed(bytes32 indexed runId, bytes32 evidenceHash, uint64 decideBy);
    event SlashPaid(bytes32 indexed runId, address indexed buyer, uint256 usdcAmount, uint256 pixAmount);
    event SlashReturned(bytes32 indexed runId, address indexed seller, uint256 usdcAmount, uint256 pixAmount);
    event Collected(address indexed buyer, address indexed token, uint256 amount);
    event SettingsChanged(Settings settings);
    event MinBondSet(bytes32 indexed skillId, uint128 minBond);
    event AttestorSet(address attestor);
    event ArbiterSet(address arbiter);

    error ZeroAddress();
    error ZeroAmount();
    error UnknownToken();
    error BadSettings();
    error BelowMinimum(uint256 bond, uint256 minimum);
    error NotEnoughBond();
    error NotReady(uint64 readyAt);
    error NotArbiter();
    error NotSeller();
    error NotAFailure();
    error SignatureExpired();
    error BadSignature();
    error RunAlreadyClaimed();
    error AboveCap();
    error WrongState();
    error WindowOpen();
    error WindowClosed();

    modifier onlyArbiter() {
        if (msg.sender != arbiter) revert NotArbiter();
        _;
    }

    modifier knownToken(IERC20 token) {
        if (token != usdc && token != pix) revert UnknownToken();
        _;
    }

    constructor(IERC20 usdc_, IERC20 pix_, address owner_, address arbiter_, address attestor_, Settings memory s)
        EIP712("PrivexSkillBond", "1")
        Ownable(owner_)
    {
        if (address(usdc_) == address(0) || address(pix_) == address(0)) revert ZeroAddress();
        if (usdc_ == pix_) revert UnknownToken();
        usdc = usdc_;
        pix = pix_;
        _setArbiter(arbiter_);
        attestor = attestor_;
        emit AttestorSet(attestor_);
        _setSettings(s);
    }

    // ---- sellers ----

    /// Adds to the caller's bond. The USDC bond must reach the skill's minimum.
    function bond(bytes32 skillId, IERC20 token, uint256 amount) external whenNotPaused nonReentrant knownToken(token) {
        if (amount == 0) revert ZeroAmount();
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = token.balanceOf(address(this)) - before;

        Bond storage b = bonds[skillId][msg.sender][token];
        b.active = (b.active + received).toUint128();
        if (token == usdc && b.active < minBond(skillId)) revert BelowMinimum(b.active, minBond(skillId));
        emit Bonded(skillId, msg.sender, address(token), received);
    }

    /// Starts the cooldown. Asking again adds to the amount and restarts the cooldown for all of it.
    function requestUnbond(bytes32 skillId, IERC20 token, uint256 amount) external knownToken(token) {
        if (amount == 0) revert ZeroAmount();
        Bond storage b = bonds[skillId][msg.sender][token];
        if (amount > b.active) revert NotEnoughBond();
        b.active -= uint128(amount);
        b.unbonding += uint128(amount);
        b.readyAt = uint64(block.timestamp) + settings.cooldown;
        emit UnbondRequested(skillId, msg.sender, address(token), amount, b.readyAt);
    }

    function cancelUnbond(bytes32 skillId, IERC20 token) external knownToken(token) {
        Bond storage b = bonds[skillId][msg.sender][token];
        uint128 amount = b.unbonding;
        if (amount == 0) revert ZeroAmount();
        b.unbonding = 0;
        b.active += amount;
        emit UnbondCanceled(skillId, msg.sender, address(token), amount);
    }

    function withdraw(bytes32 skillId, IERC20 token) external whenNotPaused nonReentrant knownToken(token) {
        Bond storage b = bonds[skillId][msg.sender][token];
        uint256 amount = b.unbonding;
        if (amount == 0) revert ZeroAmount();
        if (block.timestamp < b.readyAt) revert NotReady(b.readyAt);
        b.unbonding = 0;
        token.safeTransfer(msg.sender, amount);
        emit Withdrawn(skillId, msg.sender, address(token), amount);
    }

    /// The seller contests a claim. Works while paused, because the window keeps running.
    function dispute(bytes32 runId, bytes32 evidenceHash) external {
        Claim storage c = claims[runId];
        if (c.state != ClaimState.Open) revert WrongState();
        if (msg.sender != c.seller) revert NotSeller();
        if (block.timestamp > c.deadline) revert WindowClosed();
        c.state = ClaimState.Disputed;
        c.deadline = uint64(block.timestamp) + DECISION_WINDOW;
        emit SlashDisputed(runId, evidenceHash, c.deadline);
    }

    // ---- slashing ----

    /**
     * @notice Opens a claim for a failed run from the attestor's signature. Takes what the bond
     * has, up to the signed amounts: the active part first, then what is unbonding.
     */
    function slash(Attestation calldata a, bytes calldata signature) external whenNotPaused {
        if (a.outcome == Outcome.Succeeded) revert NotAFailure();
        if (block.timestamp > a.deadline) revert SignatureExpired();
        if (a.buyer == address(0)) revert ZeroAddress();
        if (claims[a.runId].state != ClaimState.None) revert RunAlreadyClaimed();
        if (a.usdcAmount > settings.maxSlashUsdc || a.pixAmount > settings.maxSlashPix) revert AboveCap();
        if (attestor == address(0) || ECDSA.recover(attestationHash(a), signature) != attestor) revert BadSignature();

        uint128 usdcTaken = _take(bonds[a.skillId][a.seller][usdc], a.usdcAmount);
        uint128 pixTaken = _take(bonds[a.skillId][a.seller][pix], a.pixAmount);
        if (usdcTaken == 0 && pixTaken == 0) revert NotEnoughBond();

        uint64 until = uint64(block.timestamp) + settings.disputeWindow;
        claims[a.runId] = Claim(a.skillId, a.seller, a.buyer, usdcTaken, pixTaken, until, ClaimState.Open);
        emit SlashOpened(a.runId, a.skillId, a.seller, a.buyer, a.outcome, usdcTaken, pixTaken, until);
    }

    /// Anyone: settles a claim nobody disputed in time (paid), or nobody decided in time (returned).
    function finalize(bytes32 runId) external whenNotPaused {
        Claim storage c = claims[runId];
        if (c.state != ClaimState.Open && c.state != ClaimState.Disputed) revert WrongState();
        if (block.timestamp <= c.deadline) revert WindowOpen();
        if (c.state == ClaimState.Open) _pay(runId, c);
        else _return(runId, c);
    }

    /// The arbiter decides a disputed claim.
    function resolve(bytes32 runId, bool payBuyer) external onlyArbiter {
        Claim storage c = claims[runId];
        if (c.state != ClaimState.Disputed) revert WrongState();
        if (block.timestamp > c.deadline) revert WindowClosed();
        if (payBuyer) _pay(runId, c);
        else _return(runId, c);
    }

    /// The arbiter gives unpaid claims back to the sellers, for example after a leaked attestor key.
    function voidClaims(bytes32[] calldata runIds) external onlyArbiter {
        for (uint256 i = 0; i < runIds.length; i++) {
            Claim storage c = claims[runIds[i]];
            if (c.state != ClaimState.Open && c.state != ClaimState.Disputed) revert WrongState();
            _return(runIds[i], c);
        }
    }

    /// Sends a buyer what it is owed. Anyone may call it; the money only goes to the buyer.
    function collect(address buyer, IERC20 token) external whenNotPaused nonReentrant {
        uint256 amount = owed[buyer][token];
        if (amount == 0) revert ZeroAmount();
        owed[buyer][token] = 0;
        token.safeTransfer(buyer, amount);
        emit Collected(buyer, address(token), amount);
    }

    // ---- views ----

    function minBond(bytes32 skillId) public view returns (uint256) {
        uint128 own = minBondOf[skillId];
        return own == 0 ? settings.defaultMinBond : own;
    }

    /// Whether the skill is backed: the USDC bond, without what is unbonding, meets the minimum.
    function isBonded(bytes32 skillId, address seller) external view returns (bool) {
        uint128 active = bonds[skillId][seller][usdc].active;
        return active > 0 && active >= minBond(skillId);
    }

    function attestationHash(Attestation calldata a) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    ATTESTATION_TYPEHASH,
                    a.runId,
                    a.skillId,
                    a.seller,
                    a.buyer,
                    a.outcome,
                    a.usdcAmount,
                    a.pixAmount,
                    a.deadline
                )
            )
        );
    }

    // ---- settings ----

    /// Applies to new requests and claims; running cooldowns and windows keep their dates.
    function setSettings(Settings calldata s) external onlyOwner {
        _setSettings(s);
    }

    function setMinBond(bytes32 skillId, uint128 min) external onlyOwner {
        minBondOf[skillId] = min;
        emit MinBondSet(skillId, min);
    }

    function setAttestor(address attestor_) external onlyOwner {
        attestor = attestor_;
        emit AttestorSet(attestor_);
    }

    function setArbiter(address arbiter_) external onlyOwner {
        _setArbiter(arbiter_);
    }

    /// The arbiter can switch a leaked attestor key off at once, without the owner's timelock.
    function revokeAttestor() external onlyArbiter {
        attestor = address(0);
        emit AttestorSet(address(0));
    }

    function pause() external onlyArbiter {
        _pause();
    }

    /// The owner can also lift a pause, so an arbiter that disappears cannot freeze bonds.
    function unpause() external {
        if (msg.sender != arbiter && msg.sender != owner()) revert NotArbiter();
        _unpause();
    }

    // ---- internal ----

    function _take(Bond storage b, uint256 want) internal returns (uint128) {
        uint256 fromActive = Math.min(b.active, want);
        uint256 fromUnbonding = Math.min(b.unbonding, want - fromActive);
        b.active -= uint128(fromActive);
        b.unbonding -= uint128(fromUnbonding);
        return uint128(fromActive + fromUnbonding);
    }

    function _pay(bytes32 runId, Claim storage c) internal {
        c.state = ClaimState.Paid;
        owed[c.buyer][usdc] += c.usdcAmount;
        owed[c.buyer][pix] += c.pixAmount;
        emit SlashPaid(runId, c.buyer, c.usdcAmount, c.pixAmount);
    }

    /// Returned money goes back to the active bond, also when it was unbonding before.
    function _return(bytes32 runId, Claim storage c) internal {
        c.state = ClaimState.Returned;
        bonds[c.skillId][c.seller][usdc].active += c.usdcAmount;
        bonds[c.skillId][c.seller][pix].active += c.pixAmount;
        emit SlashReturned(runId, c.seller, c.usdcAmount, c.pixAmount);
    }

    function _setArbiter(address arbiter_) internal {
        if (arbiter_ == address(0)) revert ZeroAddress();
        arbiter = arbiter_;
        emit ArbiterSet(arbiter_);
    }

    /// The dispute window must end inside the cooldown.
    function _setSettings(Settings memory s) internal {
        if (s.disputeWindow < MIN_DISPUTE_WINDOW || s.cooldown <= s.disputeWindow || s.cooldown > MAX_COOLDOWN) {
            revert BadSettings();
        }
        settings = s;
        emit SettingsChanged(s);
    }
}
