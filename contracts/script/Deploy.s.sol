// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MeterraFactory} from "../src/MeterraFactory.sol";

/// @notice Deploys the Meterra factory.
/// Environment:
///   USDG_ADDRESS     USDG token (defaults to Robinhood Chain mainnet USDG)
///   ADMIN            factory admin (defaults to the deployer)
///   SETTLER          settlement address (defaults to the deployer)
///   FEE_COLLECTOR    receives protocol fees (defaults to the deployer)
///   FEE_BPS          protocol fee in basis points, at most 100 (defaults to 100)
contract Deploy is Script {
    address internal constant USDG_MAINNET = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;

    function run() external returns (MeterraFactory factory) {
        address deployer = msg.sender;
        address usdg = vm.envOr("USDG_ADDRESS", USDG_MAINNET);
        address admin = vm.envOr("ADMIN", deployer);
        address settler = vm.envOr("SETTLER", deployer);
        address collector = vm.envOr("FEE_COLLECTOR", deployer);
        uint16 feeBps = uint16(vm.envOr("FEE_BPS", uint256(100)));

        vm.startBroadcast();
        factory = new MeterraFactory(IERC20(usdg), admin, settler, collector, feeBps);
        vm.stopBroadcast();

        console2.log("MeterraFactory", address(factory));
        console2.log("USDG", usdg);
        console2.log("admin", admin);
        console2.log("settler", settler);
        console2.log("feeCollector", collector);
        console2.log("feeBps", feeBps);
    }
}
