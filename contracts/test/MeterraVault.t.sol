// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {BaseTest} from "./Base.t.sol";
import {MeterraVault} from "../src/MeterraVault.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

contract MeterraVaultTest is BaseTest {
    // ------------------------------------------------------------------------------------------------
    // Funding
    // ------------------------------------------------------------------------------------------------

    function test_DepositAndBalances() public view {
        assertEq(vault.balance(), 1_000 * USDG);
        assertEq(vault.available(), 1_000 * USDG);
        assertEq(vault.committed(), 0);
        assertEq(vault.owner(), owner);
        assertEq(address(vault.factory()), address(factory));
    }

    function test_PlainTransferCountsAsAvailable() public {
        usdg.mint(stranger, 5 * USDG);
        vm.prank(stranger);
        usdg.transfer(address(vault), 5 * USDG);
        assertEq(vault.available(), 1_005 * USDG);
    }

    function test_NewVaultPaysNewAddressesInstantly() public {
        vm.startPrank(owner);
        MeterraVault fresh = factory.createVault(owner);
        assertEq(fresh.destinationDelay(), 0);
        usdg.approve(address(fresh), type(uint256).max);
        fresh.deposit(100 * USDG);
        fresh.setPolicy(MeterraVault.Policy(uint128(4 * USDG), uint128(50 * USDG), uint128(120 * USDG), 3));
        bytes32[] memory markets = new bytes32[](1);
        markets[0] = TENSORGRID;
        fresh.setMarketplaces(markets, true);
        bytes32[] memory gpus = new bytes32[](1);
        gpus[0] = H100;
        fresh.setGpus(gpus, true);
        fresh.setAgent(agentA, true, uint128(50 * USDG));
        address payTo = makeAddr("instant");
        fresh.proposeDestination(payTo, TENSORGRID);
        vm.stopPrank();

        // Same block: the address can be paid at once.
        assertTrue(fresh.isDestinationActive(payTo, TENSORGRID));
        MeterraVault.OpenJobParams memory p = _params(uint128(10 * USDG));
        p.destination = payTo;
        vm.startPrank(agentA);
        uint256 jobId = fresh.openJob(p);
        fresh.pay(jobId, uint128(2 * USDG));
        vm.stopPrank();
        assertEq(usdg.balanceOf(payTo), 2 * USDG);
    }

    function test_VaultWithSetupIsReadyOnceFunded() public {
        bytes32[] memory markets = new bytes32[](2);
        markets[0] = TENSORGRID;
        markets[1] = LATENS;
        bytes32[] memory gpus = new bytes32[](2);
        gpus[0] = H100;
        gpus[1] = A100;
        MeterraVault.Setup memory setup = MeterraVault.Setup({
            policy: MeterraVault.Policy(uint128(4 * USDG), uint128(50 * USDG), uint128(100 * USDG), 3),
            marketplaces: markets,
            gpus: gpus,
            dayOffset: 1 hours
        });
        vm.startPrank(owner);
        MeterraVault ready = factory.createVaultWithSetup(setup);
        assertEq(ready.owner(), owner);
        assertEq(ready.policy().maxGpuHourlyRate, 4 * USDG);
        assertEq(ready.policy().maxJobsPerAgent, 3);
        assertTrue(ready.marketplaceApproved(LATENS));
        assertTrue(ready.gpuApproved(A100));
        assertFalse(ready.gpuApproved(RTX4090));
        assertEq(ready.dayOffset(), 1 hours);
        usdg.approve(address(ready), type(uint256).max);
        ready.deposit(100 * USDG);
        ready.setAgent(agentA, true, uint128(50 * USDG));
        ready.proposeDestination(tgPayTo, TENSORGRID);
        vm.stopPrank();
        vm.prank(agentA);
        ready.openJob(_params(uint128(10 * USDG)));
        assertEq(ready.openJobCount(), 1);
    }

    function test_SetupRejectsAnOffsetBeyondFourteenHours() public {
        MeterraVault.Setup memory setup;
        setup.dayOffset = 15 hours;
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.DayOffsetOutOfRange.selector, int32(15 hours)));
        factory.createVaultWithSetup(setup);
    }

    function test_PriceLimitIsPerGpu() public {
        // 8 GPUs at 2.19 each is 17.52 an hour: within a 4.00 per-GPU limit.
        MeterraVault.OpenJobParams memory p = _params(uint128(40 * USDG));
        p.gpuCount = 8;
        p.hourlyRate = uint128(17_520_000);
        vm.prank(agentA);
        vault.openJob(p);

        // One GPU at 4.01 is over it.
        p = _params(uint128(10 * USDG));
        p.hourlyRate = uint128(4_010_000);
        vm.prank(agentA);
        vm.expectRevert(
            abi.encodeWithSelector(MeterraVault.HourlyRateTooHigh.selector, uint128(4_010_000), 4 * USDG)
        );
        vault.openJob(p);

        // A job must say how many GPUs it has.
        p = _params(uint128(10 * USDG));
        p.gpuCount = 0;
        vm.prank(agentA);
        vm.expectRevert(MeterraVault.ZeroAmount.selector);
        vault.openJob(p);
    }

    function test_JobsAtOnceIsPerAgent() public {
        vm.prank(owner);
        vault.setAgent(agentB, true, uint128(100 * USDG));
        for (uint256 i; i < 3; ++i) {
            vm.prank(agentA);
            vault.openJob(_params(uint128(5 * USDG)));
        }
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.TooManyOpenJobs.selector, uint32(3)));
        vault.openJob(_params(uint128(5 * USDG)));
        // Another agent has its own three.
        vm.prank(agentB);
        vault.openJob(_params(uint128(5 * USDG)));
        assertEq(vault.openJobCount(), 4);
    }

    function test_DailyLimitResetsAtOwnersMidnight() public {
        // UTC+1: the owner's day ends at 23:00 UTC.
        uint256 day = (block.timestamp / 1 days + 2) * 1 days;
        vm.warp(day + 22 hours);
        vm.prank(owner);
        vault.setDayOffset(1 hours);
        vm.prank(agentA);
        vault.openJob(_params(uint128(50 * USDG)));
        assertEq(vault.remainingToday(), 70 * USDG);
        vm.warp(day + 23 hours);
        assertEq(vault.remainingToday(), 120 * USDG);
    }

    function test_ChangingTheDayDoesNotFreeRoom() public {
        vm.warp((block.timestamp / 1 days + 2) * 1 days + 22 hours);
        vm.prank(agentA);
        vault.openJob(_params(uint128(50 * USDG)));
        // Moving to UTC+2 puts the owner past midnight, but what was spent stays counted.
        vm.prank(owner);
        vault.setDayOffset(2 hours);
        assertEq(vault.spentToday(), 50 * USDG);
        assertEq(vault.remainingToday(), 70 * USDG);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.DayOffsetOutOfRange.selector, int32(-15 hours)));
        vault.setDayOffset(-15 hours);
    }

    function test_DepositZeroReverts() public {
        vm.prank(owner);
        vm.expectRevert(MeterraVault.ZeroAmount.selector);
        vault.deposit(0);
    }

    function test_OwnerWithdraws() public {
        vm.prank(owner);
        vault.withdraw(owner, 400 * USDG);
        assertEq(vault.balance(), 600 * USDG);
        assertEq(usdg.balanceOf(owner), 9_400 * USDG);
    }

    function test_WithdrawCannotTouchCommittedFunds() public {
        _open(agentA, uint128(50 * USDG));
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(MeterraVault.InsufficientAvailable.selector, 951 * USDG, 950 * USDG)
        );
        vault.withdraw(owner, 951 * USDG);
        vm.prank(owner);
        vault.withdraw(owner, 950 * USDG);
        assertEq(vault.balance(), 50 * USDG);
    }

    function test_WithdrawWorksWhileFrozen() public {
        vm.startPrank(owner);
        vault.freeze();
        vault.withdraw(owner, 1 * USDG);
        vm.stopPrank();
    }

    // ------------------------------------------------------------------------------------------------
    // Agents can never change controls or reach owner funds
    // ------------------------------------------------------------------------------------------------

    function test_AgentCannotWithdraw() public {
        vm.prank(agentA);
        vm.expectRevert(MeterraVault.NotOwner.selector);
        vault.withdraw(agentA, 1);
    }

    function test_AgentCannotRaiseOwnAllowance() public {
        vm.prank(agentA);
        vm.expectRevert(MeterraVault.NotOwner.selector);
        vault.setAgent(agentA, true, type(uint128).max);
    }

    function test_AgentCannotChangePolicy() public {
        MeterraVault.Policy memory p = vault.policy();
        p.maxPerJob = type(uint128).max;
        vm.prank(agentA);
        vm.expectRevert(MeterraVault.NotOwner.selector);
        vault.setPolicy(p);
    }

    function test_AgentCannotAddDestinationOrMarketplaceOrGpu() public {
        bytes32[] memory ids = new bytes32[](1);
        ids[0] = keccak256("evil");
        vm.startPrank(agentA);
        vm.expectRevert(MeterraVault.NotOwner.selector);
        vault.proposeDestination(agentA, TENSORGRID);
        vm.expectRevert(MeterraVault.NotOwner.selector);
        vault.setMarketplaces(ids, true);
        vm.expectRevert(MeterraVault.NotOwner.selector);
        vault.setGpus(ids, true);
        vm.expectRevert(MeterraVault.NotOwner.selector);
        vault.setDestinationDelay(0);
        vm.stopPrank();
    }

    function test_AgentCannotUnfreezeOrTakeOwnership() public {
        vm.prank(owner);
        vault.freeze();
        vm.startPrank(agentA);
        vm.expectRevert(MeterraVault.NotOwner.selector);
        vault.unfreeze();
        vm.expectRevert(MeterraVault.NotOwner.selector);
        vault.transferOwnership(agentA);
        vm.expectRevert(MeterraVault.NotPendingOwner.selector);
        vault.acceptOwnership();
        vm.stopPrank();
    }

    function test_AgentCannotSweepOrMulticall() public {
        bytes[] memory calls = new bytes[](1);
        calls[0] = abi.encodeCall(MeterraVault.withdraw, (agentA, 1));
        vm.startPrank(agentA);
        vm.expectRevert(MeterraVault.NotOwner.selector);
        vault.multicall(calls);
        vm.expectRevert(MeterraVault.NotOwner.selector);
        vault.sweep(address(0), agentA, 0);
        vm.stopPrank();
    }

    function test_AgentCannotApproveRawHash() public {
        vm.prank(agentA);
        vm.expectRevert(MeterraVault.NotOwner.selector);
        vault.approveHash(keccak256("permit digest"));
    }

    // ------------------------------------------------------------------------------------------------
    // Destinations
    // ------------------------------------------------------------------------------------------------

    function test_NewDestinationWaitsForDelay() public {
        address fresh = makeAddr("fresh");
        vm.prank(owner);
        vault.proposeDestination(fresh, TENSORGRID);
        assertFalse(vault.isDestinationActive(fresh, TENSORGRID));

        MeterraVault.OpenJobParams memory p = _params(uint128(10 * USDG));
        p.destination = fresh;
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.DestinationNotActive.selector, fresh));
        vault.openJob(p);

        vm.warp(block.timestamp + 1 days - 1);
        assertFalse(vault.isDestinationActive(fresh, TENSORGRID));
        vm.warp(block.timestamp + 1);
        assertTrue(vault.isDestinationActive(fresh, TENSORGRID));
        vm.prank(agentA);
        vault.openJob(p);
    }

    function test_DestinationBoundToItsMarketplace() public {
        MeterraVault.OpenJobParams memory p = _params(uint128(10 * USDG));
        p.destination = latensPayTo; // a Latens address used for a TensorGrid job
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.DestinationNotActive.selector, latensPayTo));
        vault.openJob(p);
    }

    function test_InvalidDestinationsRejected() public {
        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.InvalidDestination.selector, address(0)));
        vault.proposeDestination(address(0), TENSORGRID);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.InvalidDestination.selector, address(vault)));
        vault.proposeDestination(address(vault), TENSORGRID);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.InvalidDestination.selector, address(usdg)));
        vault.proposeDestination(address(usdg), TENSORGRID);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.InvalidDestination.selector, owner));
        vault.proposeDestination(owner, TENSORGRID);
        vm.stopPrank();
    }

    function test_DelayCapped() public {
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.DelayTooLong.selector, 31 days, 30 days));
        vault.setDestinationDelay(31 days);
    }

    function test_RemovedDestinationBlocksFurtherPayments() public {
        uint256 id = _open(agentA, uint128(20 * USDG));
        vm.prank(agentA);
        vault.pay(id, uint128(5 * USDG));
        vm.prank(owner);
        vault.removeDestination(tgPayTo);
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.DestinationNotActive.selector, tgPayTo));
        vault.pay(id, uint128(5 * USDG));
        // The job can still be closed and the rest comes back.
        vm.prank(agentA);
        vault.closeJob(id, 600, bytes32(0));
        assertEq(vault.available(), 995 * USDG);
    }

    function test_DestinationView() public view {
        MeterraVault.Destination memory d = vault.destination(tgPayTo);
        assertTrue(d.listed);
        assertEq(d.marketplace, TENSORGRID);
        assertLe(d.activeAt, block.timestamp);
        assertFalse(vault.destination(stranger).listed);
    }

    function test_ListsConfiguration() public {
        bytes32[] memory markets = vault.marketplaceList();
        assertEq(markets.length, 2);
        assertEq(markets[0], TENSORGRID);
        assertEq(vault.gpuList().length, 2);
        assertEq(vault.destinationList().length, 2);
        assertEq(vault.agentList().length, 1);

        bytes32[] memory ids = new bytes32[](1);
        ids[0] = A100;
        vm.startPrank(owner);
        vault.setGpus(ids, false);
        vault.removeDestination(latensPayTo);
        vault.setAgent(agentA, false, 0);
        vault.setAgent(agentB, true, 1);
        vm.stopPrank();
        assertEq(vault.gpuList().length, 1);
        assertEq(vault.gpuList()[0], H100);
        assertEq(vault.destinationList().length, 1);
        assertEq(vault.destinationList()[0], tgPayTo);
        assertEq(vault.agentList().length, 2);
    }

    function test_AcceptsEth() public {
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        (bool ok,) = address(vault).call{value: 1 ether}("");
        assertTrue(ok);
        assertEq(address(vault).balance, 1 ether);
    }

    function test_ReproposingRestartsWaitingPeriod() public {
        vm.prank(owner);
        vault.proposeDestination(tgPayTo, TENSORGRID);
        assertFalse(vault.isDestinationActive(tgPayTo, TENSORGRID));
    }

    // ------------------------------------------------------------------------------------------------
    // Opening jobs: every policy is enforced
    // ------------------------------------------------------------------------------------------------

    function test_OpenJobCommitsFunds() public {
        uint256 id = _open(agentA, uint128(40 * USDG));
        assertEq(id, 1);
        assertEq(vault.committed(), 40 * USDG);
        assertEq(vault.available(), 960 * USDG);
        assertEq(vault.agent(agentA).allowance, 160 * USDG);
        assertEq(vault.agent(agentA).openJobs, 1);
        assertEq(vault.openJobCount(), 1);
        assertEq(vault.spentToday(), 40 * USDG);
        MeterraVault.Job memory j = vault.job(id);
        assertEq(j.agent, agentA);
        assertEq(uint8(j.status), uint8(MeterraVault.JobStatus.Open));
        assertEq(j.maxAmount, 40 * USDG);
        assertEq(j.quoteRef, keccak256("quote-1"));
    }

    function test_UnknownAgentCannotOpen() public {
        MeterraVault.OpenJobParams memory p = _params(uint128(10 * USDG));
        vm.prank(stranger);
        vm.expectRevert(MeterraVault.NotAgent.selector);
        vault.openJob(p);
    }

    function test_DeactivatedAgentCannotOpenOrPay() public {
        uint256 id = _open(agentA, uint128(10 * USDG));
        vm.prank(owner);
        vault.setAgent(agentA, false, 0);
        MeterraVault.OpenJobParams memory p = _params(uint128(10 * USDG));
        vm.startPrank(agentA);
        vm.expectRevert(MeterraVault.NotAgent.selector);
        vault.openJob(p);
        vm.expectRevert(MeterraVault.NotAgent.selector);
        vault.pay(id, 1);
        vm.stopPrank();
    }

    function test_MarketplaceMustBeApproved() public {
        MeterraVault.OpenJobParams memory p = _params(uint128(10 * USDG));
        p.marketplace = keccak256("idlex");
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.MarketplaceNotApproved.selector, p.marketplace));
        vault.openJob(p);
    }

    function test_GpuMustBeApproved() public {
        MeterraVault.OpenJobParams memory p = _params(uint128(10 * USDG));
        p.gpu = RTX4090;
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.GpuNotApproved.selector, RTX4090));
        vault.openJob(p);
    }

    function test_HourlyRateCapped() public {
        MeterraVault.OpenJobParams memory p = _params(uint128(10 * USDG));
        p.hourlyRate = uint128(4 * USDG + 1);
        vm.prank(agentA);
        vm.expectRevert(
            abi.encodeWithSelector(MeterraVault.HourlyRateTooHigh.selector, p.hourlyRate, uint128(4 * USDG))
        );
        vault.openJob(p);
    }

    function test_PerJobCapped() public {
        MeterraVault.OpenJobParams memory p = _params(uint128(50 * USDG + 1));
        vm.prank(agentA);
        vm.expectRevert(
            abi.encodeWithSelector(MeterraVault.PerJobLimitExceeded.selector, p.maxAmount, uint128(50 * USDG))
        );
        vault.openJob(p);
    }

    function test_ConcurrencyCapped() public {
        _open(agentA, uint128(10 * USDG));
        _open(agentA, uint128(10 * USDG));
        _open(agentA, uint128(10 * USDG));
        MeterraVault.OpenJobParams memory p = _params(uint128(10 * USDG));
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.TooManyOpenJobs.selector, uint32(3)));
        vault.openJob(p);
    }

    function test_DailyLimitEnforcedAndResets() public {
        vm.prank(owner);
        vault.setAgent(agentA, true, uint128(1_000 * USDG));
        uint256 a = _open(agentA, uint128(50 * USDG));
        uint256 b = _open(agentA, uint128(50 * USDG));
        // Pay both in full so closing them releases nothing back to today's budget.
        vm.startPrank(agentA);
        vault.pay(a, uint128(50 * USDG));
        vault.pay(b, uint128(50 * USDG));
        vault.closeJob(a, 3600, bytes32(0));
        vault.closeJob(b, 3600, bytes32(0));
        vm.stopPrank();

        MeterraVault.OpenJobParams memory p = _params(uint128(21 * USDG));
        vm.prank(agentA);
        vm.expectRevert(
            abi.encodeWithSelector(
                MeterraVault.DailyLimitExceeded.selector, uint128(121 * USDG), uint128(120 * USDG)
            )
        );
        vault.openJob(p);
        assertEq(vault.remainingToday(), 20 * USDG);

        vm.warp(block.timestamp + 1 days);
        assertEq(vault.remainingToday(), 120 * USDG);
        vm.prank(agentA);
        vault.openJob(p);
        assertEq(vault.spentToday(), 21 * USDG);
    }

    function test_AllowanceEnforced() public {
        vm.prank(owner);
        vault.setAgent(agentA, true, uint128(15 * USDG));
        MeterraVault.OpenJobParams memory p = _params(uint128(16 * USDG));
        vm.prank(agentA);
        vm.expectRevert(
            abi.encodeWithSelector(
                MeterraVault.AllowanceExceeded.selector, uint128(16 * USDG), uint128(15 * USDG)
            )
        );
        vault.openJob(p);
    }

    function test_CannotCommitMoreThanAvailable() public {
        vm.prank(owner);
        vault.withdraw(owner, 990 * USDG);
        MeterraVault.OpenJobParams memory p = _params(uint128(11 * USDG));
        vm.prank(agentA);
        vm.expectRevert(
            abi.encodeWithSelector(MeterraVault.InsufficientAvailable.selector, 11 * USDG, 10 * USDG)
        );
        vault.openJob(p);
    }

    function test_ZeroAmountJobRejected() public {
        MeterraVault.OpenJobParams memory p = _params(0);
        vm.prank(agentA);
        vm.expectRevert(MeterraVault.ZeroAmount.selector);
        vault.openJob(p);
    }

    // ------------------------------------------------------------------------------------------------
    // Paying
    // ------------------------------------------------------------------------------------------------

    function test_IncrementalPaymentsGoOnlyToDestination() public {
        uint256 id = _open(agentA, uint128(30 * USDG));
        vm.startPrank(agentA);
        vault.pay(id, uint128(10 * USDG));
        vault.pay(id, uint128(10 * USDG));
        vm.stopPrank();
        assertEq(usdg.balanceOf(tgPayTo), 20 * USDG);
        assertEq(usdg.balanceOf(agentA), 0);
        assertEq(vault.committed(), 10 * USDG);
        assertEq(vault.job(id).paid, 20 * USDG);
        assertEq(vault.balance(), 980 * USDG);
    }

    function test_CannotPayMoreThanCommitted() public {
        uint256 id = _open(agentA, uint128(30 * USDG));
        vm.startPrank(agentA);
        vault.pay(id, uint128(25 * USDG));
        vm.expectRevert(
            abi.encodeWithSelector(
                MeterraVault.PaymentExceedsCommitted.selector, uint128(6 * USDG), uint128(5 * USDG)
            )
        );
        vault.pay(id, uint128(6 * USDG));
        vm.stopPrank();
    }

    function test_OtherAgentCannotPayYourJob() public {
        vm.prank(owner);
        vault.setAgent(agentB, true, uint128(100 * USDG));
        uint256 id = _open(agentA, uint128(30 * USDG));
        vm.prank(agentB);
        vm.expectRevert(MeterraVault.NotAgent.selector);
        vault.pay(id, 1);
        vm.prank(owner);
        vm.expectRevert(MeterraVault.NotAgent.selector);
        vault.pay(id, 1);
    }

    function test_FreezeStopsOpeningAndPaying() public {
        uint256 id = _open(agentA, uint128(30 * USDG));
        vm.prank(owner);
        vault.freeze();
        MeterraVault.OpenJobParams memory p = _params(uint128(10 * USDG));
        vm.startPrank(agentA);
        vm.expectRevert(MeterraVault.IsFrozen.selector);
        vault.openJob(p);
        vm.expectRevert(MeterraVault.IsFrozen.selector);
        vault.pay(id, 1);
        // Closing still works, so funds come back during an emergency.
        vault.closeJob(id, 0, bytes32(0));
        vm.stopPrank();
        assertEq(vault.committed(), 0);
        vm.prank(owner);
        vault.unfreeze();
        vm.prank(agentA);
        vault.openJob(p);
    }

    function test_PayUnknownOrClosedJobReverts() public {
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.JobNotFound.selector, 99));
        vault.pay(99, 1);
        uint256 id = _open(agentA, uint128(10 * USDG));
        vm.startPrank(agentA);
        vault.closeJob(id, 0, bytes32(0));
        vm.expectRevert(
            abi.encodeWithSelector(MeterraVault.WrongJobStatus.selector, id, MeterraVault.JobStatus.Closed)
        );
        vault.pay(id, 1);
        vm.stopPrank();
    }

    // ------------------------------------------------------------------------------------------------
    // Closing
    // ------------------------------------------------------------------------------------------------

    function test_CloseReleasesUnusedFunds() public {
        uint256 id = _open(agentA, uint128(40 * USDG));
        vm.startPrank(agentA);
        vault.pay(id, uint128(15 * USDG));
        vault.closeJob(id, 1800, keccak256("evidence"));
        vm.stopPrank();
        assertEq(vault.committed(), 0);
        assertEq(vault.available(), 985 * USDG);
        assertEq(vault.agent(agentA).allowance, 185 * USDG);
        assertEq(vault.agent(agentA).openJobs, 0);
        assertEq(vault.openJobCount(), 0);
        assertEq(vault.spentToday(), 15 * USDG);
        MeterraVault.Job memory j = vault.job(id);
        assertEq(uint8(j.status), uint8(MeterraVault.JobStatus.Closed));
        assertEq(j.deliveredSeconds, 1800);
        assertEq(j.evidence, keccak256("evidence"));
        assertGt(j.closedAt, 0);
    }

    function test_CloseNextDayDoesNotTouchNewDay() public {
        uint256 id = _open(agentA, uint128(40 * USDG));
        vm.warp(block.timestamp + 1 days);
        _open(agentA, uint128(10 * USDG));
        vm.prank(agentA);
        vault.closeJob(id, 0, bytes32(0));
        assertEq(vault.spentToday(), 10 * USDG);
    }

    function test_OwnerCanCloseForDisconnectedAgent() public {
        uint256 id = _open(agentA, uint128(40 * USDG));
        vm.prank(owner);
        vault.closeJob(id, 0, bytes32(0));
        assertEq(vault.available(), 1_000 * USDG);
    }

    function test_StrangerCannotClose() public {
        uint256 id = _open(agentA, uint128(40 * USDG));
        vm.prank(stranger);
        vm.expectRevert(MeterraVault.NotJobAgentOrOwner.selector);
        vault.closeJob(id, 0, bytes32(0));
    }

    function test_CloseNeverBlockedByHugeAllowance() public {
        uint256 id = _open(agentA, uint128(40 * USDG));
        vm.prank(owner);
        vault.setAgent(agentA, true, type(uint128).max);
        vm.prank(agentA);
        vault.closeJob(id, 0, bytes32(0));
        assertEq(vault.agent(agentA).allowance, type(uint128).max);
        assertEq(vault.committed(), 0);
    }

    function test_RecordRefund() public {
        uint256 id = _open(agentA, uint128(40 * USDG));
        vm.startPrank(agentA);
        vault.pay(id, uint128(40 * USDG));
        vault.closeJob(id, 0, bytes32(0));
        vm.stopPrank();
        usdg.mint(tgPayTo, 40 * USDG);
        vm.prank(tgPayTo);
        usdg.transfer(address(vault), 40 * USDG);
        vm.prank(agentA);
        vault.recordRefund(id, uint128(40 * USDG), keccak256("refund-tx"));
        assertEq(vault.job(id).refunded, 40 * USDG);
        assertEq(vault.available(), 1_000 * USDG);
        vm.prank(stranger);
        vm.expectRevert(MeterraVault.NotJobAgentOrOwner.selector);
        vault.recordRefund(id, 1, bytes32(0));
    }

    // ------------------------------------------------------------------------------------------------
    // Settlement and fees
    // ------------------------------------------------------------------------------------------------

    function _paidAndClosed(uint128 paid) internal returns (uint256 id) {
        id = _open(agentA, uint128(50 * USDG));
        vm.startPrank(agentA);
        vault.pay(id, paid);
        vault.closeJob(id, 3600, bytes32(0));
        vm.stopPrank();
    }

    function test_SettleTakesOnePercentOfDelivered() public {
        uint256 id = _paidAndClosed(uint128(40 * USDG));
        vm.prank(settler);
        vault.settleJob(id, MeterraVault.JobStatus.Settled, uint128(30 * USDG), keccak256("reconciled"));
        assertEq(usdg.balanceOf(collector), 300_000); // 0.30 USDG
        MeterraVault.Job memory j = vault.job(id);
        assertEq(uint8(j.status), uint8(MeterraVault.JobStatus.Settled));
        assertEq(j.fee, 300_000);
        assertEq(j.deliveredValue, 30 * USDG);
    }

    function test_DisputedSettlementTakesNoFee() public {
        uint256 id = _paidAndClosed(uint128(40 * USDG));
        vm.prank(settler);
        vault.settleJob(id, MeterraVault.JobStatus.Disputed, uint128(10 * USDG), bytes32(0));
        assertEq(usdg.balanceOf(collector), 0);
        assertEq(uint8(vault.job(id).status), uint8(MeterraVault.JobStatus.Disputed));
    }

    function test_OnlySettlerSettles() public {
        uint256 id = _paidAndClosed(uint128(40 * USDG));
        vm.prank(owner);
        vm.expectRevert(MeterraVault.NotSettler.selector);
        vault.settleJob(id, MeterraVault.JobStatus.Settled, 0, bytes32(0));
    }

    function test_SettleRules() public {
        uint256 open = _open(agentA, uint128(10 * USDG));
        vm.startPrank(settler);
        vm.expectRevert(
            abi.encodeWithSelector(MeterraVault.WrongJobStatus.selector, open, MeterraVault.JobStatus.Open)
        );
        vault.settleJob(open, MeterraVault.JobStatus.Settled, 0, bytes32(0));
        vm.stopPrank();

        uint256 id = _paidAndClosed(uint128(20 * USDG));
        vm.startPrank(settler);
        vm.expectRevert(MeterraVault.InvalidSettlementStatus.selector);
        vault.settleJob(id, MeterraVault.JobStatus.Closed, 0, bytes32(0));
        vm.expectRevert(
            abi.encodeWithSelector(
                MeterraVault.DeliveredExceedsPaid.selector, uint128(20 * USDG + 1), uint128(20 * USDG)
            )
        );
        vault.settleJob(id, MeterraVault.JobStatus.Settled, uint128(20 * USDG + 1), bytes32(0));
        vault.settleJob(id, MeterraVault.JobStatus.Settled, uint128(20 * USDG), bytes32(0));
        vm.expectRevert(
            abi.encodeWithSelector(MeterraVault.WrongJobStatus.selector, id, MeterraVault.JobStatus.Settled)
        );
        vault.settleJob(id, MeterraVault.JobStatus.Settled, uint128(20 * USDG), bytes32(0));
        vm.stopPrank();
    }

    function test_FeeNeverTouchesCommittedFunds() public {
        uint256 id = _paidAndClosed(uint128(50 * USDG));
        // Owner commits everything that is left to another job, then the settler settles.
        uint256 leaveTen = vault.available() - 10 * USDG;
        vm.prank(owner);
        vault.withdraw(owner, leaveTen);
        _open(agentA, uint128(10 * USDG));
        assertEq(vault.available(), 0);
        vm.prank(settler);
        vault.settleJob(id, MeterraVault.JobStatus.Settled, uint128(50 * USDG), bytes32(0));
        assertEq(vault.job(id).fee, 0);
        assertEq(vault.committed(), 10 * USDG);
        assertEq(vault.balance(), 10 * USDG);
    }

    function test_OwnerCanDisputeThenSettlerResolves() public {
        uint256 id = _paidAndClosed(uint128(20 * USDG));
        vm.prank(owner);
        vault.disputeJob(id, keccak256("billed 1h, ran 20m"));
        assertEq(uint8(vault.job(id).status), uint8(MeterraVault.JobStatus.Disputed));
        vm.prank(settler);
        vault.settleJob(id, MeterraVault.JobStatus.Settled, uint128(7 * USDG), bytes32(0));
        assertEq(vault.job(id).fee, 70_000);
    }

    function test_ZeroFeeWhenFactoryFeeIsZero() public {
        vm.prank(admin);
        factory.setFeeBps(0);
        uint256 id = _paidAndClosed(uint128(20 * USDG));
        vm.prank(settler);
        vault.settleJob(id, MeterraVault.JobStatus.Settled, uint128(20 * USDG), bytes32(0));
        assertEq(vault.job(id).fee, 0);
        assertEq(usdg.balanceOf(collector), 0);
    }

    // ------------------------------------------------------------------------------------------------
    // ERC-1271
    // ------------------------------------------------------------------------------------------------

    function test_AgentApprovesPersonalMessageForSignIn() public {
        bytes memory message = bytes("tensorgrid.run wants you to sign in with your account");
        bytes32 expected = MessageHashUtils.toEthSignedMessageHash(message);
        assertEq(vault.isValidSignature(expected, ""), bytes4(0xffffffff));
        vm.prank(agentA);
        bytes32 hash = vault.approveMessage(message);
        assertEq(hash, expected);
        assertEq(vault.isValidSignature(expected, ""), bytes4(0x1626ba7e));

        vm.prank(owner);
        vault.freeze();
        assertEq(vault.isValidSignature(expected, ""), bytes4(0xffffffff));
        vm.prank(owner);
        vault.unfreeze();

        vm.prank(agentA);
        vault.revokeHash(expected);
        assertEq(vault.isValidSignature(expected, ""), bytes4(0xffffffff));
    }

    function test_StrangerCannotApproveMessages() public {
        vm.prank(stranger);
        vm.expectRevert(MeterraVault.NotAgent.selector);
        vault.approveMessage("hello");
        vm.prank(stranger);
        vm.expectRevert(MeterraVault.NotAgent.selector);
        vault.revokeHash(bytes32(0));
    }

    function test_OwnerApprovesRawHash() public {
        bytes32 h = keccak256("x");
        vm.prank(owner);
        vault.approveHash(h);
        assertEq(vault.isValidSignature(h, ""), bytes4(0x1626ba7e));
    }

    // ------------------------------------------------------------------------------------------------
    // Ownership, multicall and recovery
    // ------------------------------------------------------------------------------------------------

    function test_TwoStepOwnership() public {
        address next = makeAddr("next");
        vm.prank(owner);
        vault.transferOwnership(next);
        assertEq(vault.owner(), owner);
        vm.prank(next);
        vault.acceptOwnership();
        assertEq(vault.owner(), next);
        assertEq(vault.pendingOwner(), address(0));
        vm.prank(owner);
        vm.expectRevert(MeterraVault.NotOwner.selector);
        vault.withdraw(owner, 1);
    }

    function test_OwnerSetupInOneMulticall() public {
        MeterraVault fresh = factory.createVault(owner);
        bytes32[] memory markets = new bytes32[](1);
        markets[0] = TENSORGRID;
        bytes32[] memory gpus = new bytes32[](1);
        gpus[0] = H100;
        bytes[] memory calls = new bytes[](7);
        calls[0] = abi.encodeCall(
            MeterraVault.setPolicy,
            (MeterraVault.Policy(uint128(3 * USDG), uint128(20 * USDG), uint128(40 * USDG), 2))
        );
        calls[1] = abi.encodeCall(MeterraVault.setMarketplaces, (markets, true));
        calls[2] = abi.encodeCall(MeterraVault.setGpus, (gpus, true));
        calls[3] = abi.encodeCall(MeterraVault.setDestinationDelay, (0));
        calls[4] = abi.encodeCall(MeterraVault.proposeDestination, (tgPayTo, TENSORGRID));
        calls[5] = abi.encodeCall(MeterraVault.setDestinationDelay, (1 days));
        calls[6] = abi.encodeCall(MeterraVault.setAgent, (agentB, true, uint128(40 * USDG)));
        vm.prank(owner);
        fresh.multicall(calls);
        assertTrue(fresh.isDestinationActive(tgPayTo, TENSORGRID));
        assertEq(fresh.destinationDelay(), 1 days);
        assertTrue(fresh.agent(agentB).active);
        assertEq(fresh.policy().maxJobsPerAgent, 2);
    }

    function test_SweepOtherTokensAndEth() public {
        MockUSDGLike other = new MockUSDGLike();
        other.mint(address(vault), 7);
        vm.deal(address(vault), 1 ether);
        vm.startPrank(owner);
        vault.sweep(address(other), owner, 7);
        vault.sweep(address(0), owner, 1 ether);
        vm.expectRevert(MeterraVault.CannotSweepUsdg.selector);
        vault.sweep(address(usdg), owner, 1);
        vm.stopPrank();
        assertEq(other.balanceOf(owner), 7);
        assertEq(owner.balance, 1 ether);
    }

    // ------------------------------------------------------------------------------------------------
    // Fuzz
    // ------------------------------------------------------------------------------------------------

    function testFuzz_OpenPayCloseConservesFunds(uint128 maxAmount, uint128 pay1, uint128 pay2) public {
        maxAmount = uint128(bound(maxAmount, 1, 50 * USDG));
        pay1 = uint128(bound(pay1, 0, maxAmount));
        pay2 = uint128(bound(pay2, 0, maxAmount - pay1));
        uint256 id = _open(agentA, maxAmount);
        vm.startPrank(agentA);
        if (pay1 > 0) vault.pay(id, pay1);
        if (pay2 > 0) vault.pay(id, pay2);
        vault.closeJob(id, 0, bytes32(0));
        vm.stopPrank();
        uint256 paid = uint256(pay1) + pay2;
        assertEq(usdg.balanceOf(tgPayTo), paid);
        assertEq(vault.balance(), 1_000 * USDG - paid);
        assertEq(vault.available(), 1_000 * USDG - paid);
        assertEq(vault.committed(), 0);
        assertEq(vault.agent(agentA).allowance, 200 * USDG - paid);
        assertEq(vault.spentToday(), paid);
    }

    function testFuzz_SettleFeeBounded(uint128 paid, uint128 delivered, uint16 bps) public {
        bps = uint16(bound(bps, 0, 100));
        vm.prank(admin);
        factory.setFeeBps(bps);
        paid = uint128(bound(paid, 1, 50 * USDG));
        delivered = uint128(bound(delivered, 0, paid));
        uint256 id = _paidAndClosed(paid);
        vm.prank(settler);
        vault.settleJob(id, MeterraVault.JobStatus.Settled, delivered, bytes32(0));
        uint256 fee = usdg.balanceOf(collector);
        assertEq(fee, (uint256(delivered) * bps) / 10_000);
        assertLe(fee, uint256(paid) / 100);
    }
}

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

contract MockUSDGLike is ERC20 {
    constructor() ERC20("Other", "OTH") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
