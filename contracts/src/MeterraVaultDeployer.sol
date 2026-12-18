// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IMeterraFactory} from "./interfaces/IMeterraFactory.sol";
import {MeterraVault} from "./MeterraVault.sol";

/// @title MeterraVaultDeployer
/// @notice Holds the vault's code so the factory stays under the contract size limit. Only the factory that
///         created it can use it, and every vault it makes names that factory.
contract MeterraVaultDeployer {
    address public immutable factory;

    error NotFactory();

    constructor() {
        factory = msg.sender;
    }

    function deploy(IERC20 usdg, address owner, MeterraVault.Setup memory setup) external returns (MeterraVault) {
        if (msg.sender != factory) revert NotFactory();
        return new MeterraVault(usdg, IMeterraFactory(factory), owner, setup);
    }
}
