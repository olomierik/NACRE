// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Ownable2StepUpgradeable} from "@openzeppelin/contracts-upgradeable/access/Ownable2StepUpgradeable.sol";
import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import {PausableUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";

/**
 * @notice Shared plumbing for the guarantee contracts: UUPS upgrades and configuration by the
 * owner (a governance multisig in version 1), and a pause switch the guardian (a 3-of-5
 * multisig) or the owner can pull when something goes wrong.
 */
abstract contract ProtocolBase is Initializable, UUPSUpgradeable, Ownable2StepUpgradeable, PausableUpgradeable {
    address public guardian;

    event GuardianSet(address guardian);

    error NotGuardian();
    error ZeroAddress();
    error AlreadySet();

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function __ProtocolBase_init(address owner_, address guardian_) internal onlyInitializing {
        if (owner_ == address(0) || guardian_ == address(0)) revert ZeroAddress();
        __Ownable_init(owner_);
        __Ownable2Step_init();
        __Pausable_init();
        guardian = guardian_;
        emit GuardianSet(guardian_);
    }

    function setGuardian(address guardian_) external onlyOwner {
        if (guardian_ == address(0)) revert ZeroAddress();
        guardian = guardian_;
        emit GuardianSet(guardian_);
    }

    /// Stops every money movement in this contract.
    function pause() external {
        if (msg.sender != guardian && msg.sender != owner()) revert NotGuardian();
        _pause();
    }

    function unpause() external {
        if (msg.sender != guardian && msg.sender != owner()) revert NotGuardian();
        _unpause();
    }

    function _authorizeUpgrade(address) internal override onlyOwner {}

    uint256[49] private __gap;
}
