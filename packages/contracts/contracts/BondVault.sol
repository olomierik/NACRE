// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {ProtocolBase} from "./ProtocolBase.sol";
import {IGuaranteeRegistry, ISettlement} from "./interfaces/IBonded.sol";

/**
 * @title BondVault
 * @notice Provider bonds in USDC, one balance per guarantee. A bond is the most a provider can
 * ever lose: there is no borrowing against bonds and no reuse across guarantees.
 *
 * - Anyone may top up a bond; only the provider withdraws, after a 14-day delay, and never
 *   while a claim or dispute is open on the guarantee.
 * - Only Settlement can slash a bond, to pay buyers (and the protocol fee).
 * - A yearly bond fee (basis points, set by governance under a hard cap) accrues per second and
 *   is charged on every interaction or by anyone calling chargeFee (monthly by a keeper).
 * - A cap on total value locked limits exposure while the contracts are new.
 */
contract BondVault is ProtocolBase, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    uint64 public constant WITHDRAW_DELAY = 14 days;
    uint16 public constant MAX_BOND_FEE_BPS = 500;
    uint256 internal constant YEAR = 365 days;

    struct Withdrawal {
        uint256 amount;
        uint64 readyAt;
    }

    IERC20 public usdc;
    IGuaranteeRegistry public registry;
    ISettlement public settlement;
    address public treasury;
    uint16 public bondFeeBps;
    /// 0 = no cap.
    uint256 public tvlCap;
    uint256 public totalBonded;
    mapping(uint256 => uint256) public bondOf;
    mapping(uint256 => uint64) public feeChargedAt;
    mapping(uint256 => Withdrawal) public withdrawals;

    event Deposited(uint256 indexed id, address indexed from, uint256 amount, uint256 bond);
    event WithdrawRequested(uint256 indexed id, uint256 amount, uint64 readyAt);
    event WithdrawCanceled(uint256 indexed id);
    event Withdrawn(uint256 indexed id, address indexed to, uint256 amount, uint256 bond);
    event Slashed(uint256 indexed id, address indexed to, uint256 amount, uint256 bond);
    event Credited(uint256 indexed id, uint256 amount, uint256 bond);
    event BondFeeCharged(uint256 indexed id, uint256 fee, uint256 bond);
    event BondFeeSet(uint16 bps);
    event TvlCapSet(uint256 cap);
    event TreasurySet(address treasury);

    error UnknownGuarantee();
    error NotProvider();
    error NotSettlement();
    error ZeroAmount();
    error OverBond();
    error OverTvlCap();
    error NotReady();
    error ClaimsOpen();
    error FeeTooHigh();

    function initialize(address owner_, address guardian_, address usdc_, address registry_, address treasury_)
        external
        initializer
    {
        __ProtocolBase_init(owner_, guardian_);
        if (usdc_ == address(0) || registry_ == address(0)) revert ZeroAddress();
        usdc = IERC20(usdc_);
        registry = IGuaranteeRegistry(registry_);
        treasury = treasury_;
    }

    function setSettlement(address s) external onlyOwner {
        if (address(settlement) != address(0)) revert AlreadySet();
        if (s == address(0)) revert ZeroAddress();
        settlement = ISettlement(s);
    }

    function setBondFeeBps(uint16 bps) external onlyOwner {
        if (bps > MAX_BOND_FEE_BPS) revert FeeTooHigh();
        bondFeeBps = bps;
        emit BondFeeSet(bps);
    }

    function setTvlCap(uint256 cap) external onlyOwner {
        tvlCap = cap;
        emit TvlCapSet(cap);
    }

    function setTreasury(address t) external onlyOwner {
        treasury = t;
        emit TreasurySet(t);
    }

    modifier onlyProvider(uint256 id) {
        if (msg.sender != registry.providerOf(id)) revert NotProvider();
        _;
    }

    modifier onlySettlement() {
        if (msg.sender != address(settlement)) revert NotSettlement();
        _;
    }

    function deposit(uint256 id, uint256 amount) external whenNotPaused nonReentrant {
        if (!registry.exists(id)) revert UnknownGuarantee();
        if (amount == 0) revert ZeroAmount();
        _chargeFee(id);
        bondOf[id] += amount;
        totalBonded += amount;
        if (tvlCap != 0 && totalBonded > tvlCap) revert OverTvlCap();
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        emit Deposited(id, msg.sender, amount, bondOf[id]);
    }

    /// Starts (or restarts) the 14-day clock for a withdrawal.
    function requestWithdraw(uint256 id, uint256 amount) external onlyProvider(id) {
        if (amount == 0) revert ZeroAmount();
        if (amount > bondOf[id]) revert OverBond();
        uint64 readyAt = uint64(block.timestamp) + WITHDRAW_DELAY;
        withdrawals[id] = Withdrawal({amount: amount, readyAt: readyAt});
        emit WithdrawRequested(id, amount, readyAt);
    }

    function cancelWithdraw(uint256 id) external onlyProvider(id) {
        delete withdrawals[id];
        emit WithdrawCanceled(id);
    }

    function withdraw(uint256 id) external whenNotPaused nonReentrant onlyProvider(id) {
        Withdrawal memory w = withdrawals[id];
        if (w.readyAt == 0 || block.timestamp < w.readyAt) revert NotReady();
        if (address(settlement) != address(0) && settlement.openClaims(id) != 0) revert ClaimsOpen();
        _chargeFee(id);
        uint256 amount = w.amount < bondOf[id] ? w.amount : bondOf[id];
        delete withdrawals[id];
        bondOf[id] -= amount;
        totalBonded -= amount;
        usdc.safeTransfer(msg.sender, amount);
        emit Withdrawn(id, msg.sender, amount, bondOf[id]);
    }

    /// Settlement takes up to `amount` from the bond; returns what was actually taken.
    function slash(uint256 id, uint256 amount, address to) external onlySettlement nonReentrant returns (uint256) {
        uint256 bond = bondOf[id];
        uint256 taken = amount < bond ? amount : bond;
        if (taken == 0) return 0;
        bondOf[id] = bond - taken;
        totalBonded -= taken;
        usdc.safeTransfer(to, taken);
        emit Slashed(id, to, taken, bondOf[id]);
        return taken;
    }

    /// Unclaimed payouts come back to the bond (Settlement sends them).
    function credit(uint256 id, uint256 amount) external onlySettlement nonReentrant {
        if (amount == 0) return;
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        bondOf[id] += amount;
        totalBonded += amount;
        emit Credited(id, amount, bondOf[id]);
    }

    function chargeFee(uint256 id) external whenNotPaused nonReentrant {
        _chargeFee(id);
    }

    function pendingFee(uint256 id) public view returns (uint256) {
        uint64 last = feeChargedAt[id];
        if (last == 0 || bondFeeBps == 0) return 0;
        uint256 fee = (bondOf[id] * bondFeeBps * (block.timestamp - last)) / (10_000 * YEAR);
        return fee < bondOf[id] ? fee : bondOf[id];
    }

    function _chargeFee(uint256 id) internal {
        uint256 fee = treasury == address(0) ? 0 : pendingFee(id);
        feeChargedAt[id] = uint64(block.timestamp);
        if (fee == 0) return;
        bondOf[id] -= fee;
        totalBonded -= fee;
        usdc.safeTransfer(treasury, fee);
        emit BondFeeCharged(id, fee, bondOf[id]);
    }
}
