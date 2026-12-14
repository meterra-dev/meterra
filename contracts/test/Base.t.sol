// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {MeterraFactory} from "../src/MeterraFactory.sol";
import {MeterraVault} from "../src/MeterraVault.sol";
import {MockUSDG} from "./mocks/MockUSDG.sol";

abstract contract BaseTest is Test {
    uint256 internal constant USDG = 1e6;

    bytes32 internal constant TENSORGRID = keccak256("tensorgrid");
    bytes32 internal constant LATENS = keccak256("latens");
    bytes32 internal constant H100 = keccak256("NVIDIA H100");
    bytes32 internal constant A100 = keccak256("NVIDIA A100");
    bytes32 internal constant RTX4090 = keccak256("NVIDIA RTX 4090");

    MockUSDG internal usdg;
    MeterraFactory internal factory;
    MeterraVault internal vault;

    address internal admin = makeAddr("admin");
    address internal settler = makeAddr("settler");
    address internal collector = makeAddr("collector");
    address internal owner = makeAddr("owner");
    address internal agentA = makeAddr("agentA");
    address internal agentB = makeAddr("agentB");
    address internal stranger = makeAddr("stranger");
    address internal tgPayTo = makeAddr("tensorgridPayTo");
    address internal latensPayTo = makeAddr("latensPayTo");

    function setUp() public virtual {
        vm.warp(1_765_000_000);
        usdg = new MockUSDG();
        factory = new MeterraFactory(usdg, admin, settler, collector, 100);
        vault = factory.createVault(owner);

        usdg.mint(owner, 10_000 * USDG);
        vm.startPrank(owner);
        usdg.approve(address(vault), type(uint256).max);
        vault.deposit(1_000 * USDG);
        _configureDefaults();
        vm.stopPrank();
    }

    /// Owner setup used by most tests: two marketplaces, three GPUs, two active destinations, one agent.
    function _configureDefaults() internal {
        vault.setPolicy(
            MeterraVault.Policy({
                maxGpuHourlyRate: uint128(4 * USDG),
                maxPerJob: uint128(50 * USDG),
                dailyLimit: uint128(120 * USDG),
                maxJobsPerAgent: 3
            })
        );
        bytes32[] memory markets = new bytes32[](2);
        markets[0] = TENSORGRID;
        markets[1] = LATENS;
        vault.setMarketplaces(markets, true);
        bytes32[] memory gpus = new bytes32[](2);
        gpus[0] = H100;
        gpus[1] = A100;
        vault.setGpus(gpus, true);
        vault.setDestinationDelay(0);
        vault.proposeDestination(tgPayTo, TENSORGRID);
        vault.proposeDestination(latensPayTo, LATENS);
        vault.setDestinationDelay(1 days);
        vault.setAgent(agentA, true, uint128(200 * USDG));
    }

    function _params(uint128 maxAmount) internal view returns (MeterraVault.OpenJobParams memory) {
        return MeterraVault.OpenJobParams({
            marketplace: TENSORGRID,
            gpu: H100,
            gpuCount: 1,
            destination: tgPayTo,
            hourlyRate: uint128(2 * USDG),
            maxAmount: maxAmount,
            quoteRef: keccak256("quote-1")
        });
    }

    function _open(address who, uint128 maxAmount) internal returns (uint256 jobId) {
        MeterraVault.OpenJobParams memory p = _params(maxAmount);
        vm.prank(who);
        jobId = vault.openJob(p);
    }
}
