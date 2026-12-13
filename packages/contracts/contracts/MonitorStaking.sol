// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {ProtocolBase} from "./ProtocolBase.sol";
import {IMonitorStaking} from "./interfaces/IBonded.sol";

/**
 * @title MonitorStaking
 * @notice Monitor stakes in USDC and the active monitor set whose signatures Settlement counts.
 *
 * Version 1: the team runs a fixed set (added and removed by the owner); stakes are optional.
 * Version 2: with `openSet` on, anyone who stakes at least `minStake` can join, and the dispute
 * court slashes a monitor whose report contradicted the two-thirds majority.
 * Unstaking waits a delay, during which the stake can still be slashed.
 */
contract MonitorStaking is ProtocolBase, ReentrancyGuardTransient, IMonitorStaking {
    using SafeERC20 for IERC20;

    uint64 public constant UNSTAKE_DELAY = 7 days;

    struct Unstake {
        uint256 amount;
        uint64 readyAt;
    }

    IERC20 public usdc;
    address public treasury;
    /// DisputeCourt, which may slash.
    address public slasher;
    bool public openSet;
    uint256 public minStake;
    mapping(address => uint256) public stakeOf;
    mapping(address => Unstake) public unstaking;
    address[] internal _active;
    mapping(address => uint256) internal _index; // 1-based

    event Staked(address indexed monitor, uint256 amount, uint256 stake);
    event UnstakeRequested(address indexed monitor, uint256 amount, uint64 readyAt);
    event Unstaked(address indexed monitor, uint256 amount);
    event MonitorAdded(address indexed monitor);
    event MonitorRemoved(address indexed monitor);
    event MonitorSlashed(address indexed monitor, uint256 amount);

    error NotAllowed();
    error ZeroAmount();
    error OverStake();
    error NotReady();
    error BelowMinStake();

    function initialize(address owner_, address guardian_, address usdc_, address treasury_) external initializer {
        __ProtocolBase_init(owner_, guardian_);
        if (usdc_ == address(0)) revert ZeroAddress();
        usdc = IERC20(usdc_);
        treasury = treasury_;
    }

    function setSlasher(address s) external onlyOwner {
        if (slasher != address(0)) revert AlreadySet();
        slasher = s;
    }

    /// Version 2 switch: open the set to anyone staking at least `minStake_`.
    function setOpenSet(bool open, uint256 minStake_) external onlyOwner {
        openSet = open;
        minStake = minStake_;
    }

    function setTreasury(address t) external onlyOwner {
        treasury = t;
    }

    // --- Set management ----------------------------------------------------------------

    function addMonitor(address m) external onlyOwner {
        _add(m);
    }

    /// Version 1 penalty for bad reports: removal by the team.
    function removeMonitor(address m) external onlyOwner {
        _remove(m);
    }

    function join() external whenNotPaused {
        if (!openSet) revert NotAllowed();
        if (stakeOf[msg.sender] < minStake || minStake == 0) revert BelowMinStake();
        _add(msg.sender);
    }

    function leave() external {
        _remove(msg.sender);
    }

    // --- Stakes ------------------------------------------------------------------------

    function stake(uint256 amount) external whenNotPaused nonReentrant {
        if (amount == 0) revert ZeroAmount();
        stakeOf[msg.sender] += amount;
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        emit Staked(msg.sender, amount, stakeOf[msg.sender]);
    }

    function unstake(uint256 amount) external whenNotPaused {
        if (amount == 0) revert ZeroAmount();
        if (amount > stakeOf[msg.sender]) revert OverStake();
        stakeOf[msg.sender] -= amount;
        Unstake storage u = unstaking[msg.sender];
        u.amount += amount;
        u.readyAt = uint64(block.timestamp) + UNSTAKE_DELAY;
        if (openSet && stakeOf[msg.sender] < minStake) _remove(msg.sender);
        emit UnstakeRequested(msg.sender, amount, u.readyAt);
    }

    function withdrawStake() external whenNotPaused nonReentrant {
        Unstake memory u = unstaking[msg.sender];
        if (u.amount == 0 || block.timestamp < u.readyAt) revert NotReady();
        delete unstaking[msg.sender];
        usdc.safeTransfer(msg.sender, u.amount);
        emit Unstaked(msg.sender, u.amount);
    }

    /// Takes up to `amount` from the monitor's stake (then from what it is unstaking).
    function slashMonitor(address m, uint256 amount) external nonReentrant returns (uint256 taken) {
        if (msg.sender != slasher && msg.sender != owner()) revert NotAllowed();
        uint256 s = stakeOf[m];
        taken = amount < s ? amount : s;
        stakeOf[m] = s - taken;
        uint256 rest = amount - taken;
        if (rest > 0) {
            uint256 p = unstaking[m].amount;
            uint256 more = rest < p ? rest : p;
            unstaking[m].amount = p - more;
            taken += more;
        }
        if (openSet && stakeOf[m] < minStake) _remove(m);
        if (taken > 0) usdc.safeTransfer(treasury == address(0) ? owner() : treasury, taken);
        emit MonitorSlashed(m, taken);
    }

    // --- Views -------------------------------------------------------------------------

    function isActive(address m) external view returns (bool) {
        return _index[m] != 0;
    }

    function activeCount() external view returns (uint256) {
        return _active.length;
    }

    /// The monitors whose signatures count. Version 1 uses one set for every epoch; version 2
    /// will draw a random subset per provider and epoch.
    function activeSet(uint64) external view returns (address[] memory) {
        return _active;
    }

    function _add(address m) internal {
        if (m == address(0)) revert ZeroAddress();
        if (_index[m] != 0) return;
        _active.push(m);
        _index[m] = _active.length;
        emit MonitorAdded(m);
    }

    function _remove(address m) internal {
        uint256 i = _index[m];
        if (i == 0) return;
        address last = _active[_active.length - 1];
        _active[i - 1] = last;
        _index[last] = i;
        _active.pop();
        delete _index[m];
        emit MonitorRemoved(m);
    }
}
