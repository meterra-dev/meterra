// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {BaseTest} from "./Base.t.sol";
import {MeterraVault} from "../src/MeterraVault.sol";
import {MeterraFactory} from "../src/MeterraFactory.sol";
import {MockUSDG} from "./mocks/MockUSDG.sol";

/// @dev Drives the vault with random agent, owner and settler actions, and keeps its own ledger of
///      where every USDG unit went so the invariants can check the vault against it.
contract VaultHandler is Test {
    MeterraVault internal vault;
    MockUSDG internal usdg;
    address internal owner;
    address internal settler;
    address[] internal agents;
    address internal tgPayTo;
    address internal latensPayTo;
    bytes32 internal tg;
    bytes32 internal latens;
    bytes32 internal h100;

    uint256[] public openJobs;
    uint256 public paidOut;
    uint256 public withdrawn;
    uint256 public feesTaken;
    uint256 public deposited;
    uint256 public opened;
    uint256 public closed;
    uint256 public settled;

    constructor(
        MeterraVault vault_,
        MockUSDG usdg_,
        address owner_,
        address settler_,
        address[] memory agents_,
        address tgPayTo_,
        address latensPayTo_,
        bytes32 tg_,
        bytes32 latens_,
        bytes32 h100_
    ) {
        vault = vault_;
        usdg = usdg_;
        owner = owner_;
        settler = settler_;
        agents = agents_;
        tgPayTo = tgPayTo_;
        latensPayTo = latensPayTo_;
        tg = tg_;
        latens = latens_;
        h100 = h100_;
    }

    function openJobsLength() external view returns (uint256) {
        return openJobs.length;
    }

    function open(uint256 agentSeed, uint256 amountSeed, bool useLatens) external {
        address a = agents[agentSeed % agents.length];
        uint128 amount = uint128(bound(amountSeed, 1, 60e6));
        MeterraVault.OpenJobParams memory p = MeterraVault.OpenJobParams({
            marketplace: useLatens ? latens : tg,
            gpu: h100,
            gpuCount: 1,
            destination: useLatens ? latensPayTo : tgPayTo,
            hourlyRate: 1e6,
            maxAmount: amount,
            quoteRef: bytes32(amountSeed)
        });
        vm.prank(a);
        try vault.openJob(p) returns (uint256 id) {
            openJobs.push(id);
            opened++;
        } catch {}
    }

    function pay(uint256 jobSeed, uint256 amountSeed) external {
        if (openJobs.length == 0) return;
        uint256 id = openJobs[jobSeed % openJobs.length];
        MeterraVault.Job memory j = vault.job(id);
        uint128 remaining = j.maxAmount - j.paid;
        if (remaining == 0) return;
        uint128 amount = uint128(bound(amountSeed, 1, remaining));
        vm.prank(j.agent);
        try vault.pay(id, amount) {
            paidOut += amount;
        } catch {}
    }

    function close(uint256 jobSeed, bool byOwner) external {
        if (openJobs.length == 0) return;
        uint256 idx = jobSeed % openJobs.length;
        uint256 id = openJobs[idx];
        vm.prank(byOwner ? owner : vault.job(id).agent);
        vault.closeJob(id, 0, bytes32(0));
        openJobs[idx] = openJobs[openJobs.length - 1];
        openJobs.pop();
        closed++;
    }

    function settle(uint256 jobId, uint256 deliveredSeed) external {
        uint256 count = vault.jobCount();
        if (count == 0) return;
        jobId = bound(jobId, 1, count);
        MeterraVault.Job memory j = vault.job(jobId);
        if (j.status != MeterraVault.JobStatus.Closed) return;
        uint128 delivered = uint128(bound(deliveredSeed, 0, j.paid));
        vm.prank(settler);
        vault.settleJob(jobId, MeterraVault.JobStatus.Settled, delivered, bytes32(0));
        feesTaken += vault.job(jobId).fee;
        settled++;
    }

    function withdraw(uint256 amountSeed) external {
        uint256 free = vault.available();
        if (free == 0) return;
        uint256 amount = bound(amountSeed, 1, free);
        vm.prank(owner);
        vault.withdraw(owner, amount);
        withdrawn += amount;
    }

    function deposit(uint256 amountSeed) external {
        uint256 amount = bound(amountSeed, 1, 500e6);
        usdg.mint(owner, amount);
        vm.prank(owner);
        vault.deposit(amount);
        deposited += amount;
    }

    function toggleFreeze(bool on) external {
        vm.prank(owner);
        if (on) vault.freeze();
        else vault.unfreeze();
    }

    function warp(uint256 secondsSeed) external {
        vm.warp(block.timestamp + bound(secondsSeed, 1, 2 days));
    }

    /// An agent trying every owner-only path. None may succeed.
    function agentAttacks(uint256 agentSeed) external {
        address a = agents[agentSeed % agents.length];
        vm.startPrank(a);
        try vault.withdraw(a, 1) {
            revert("agent withdrew");
        } catch {}
        try vault.proposeDestination(a, tg) {
            revert("agent added destination");
        } catch {}
        try vault.setAgent(a, true, type(uint128).max) {
            revert("agent raised allowance");
        } catch {}
        vm.stopPrank();
    }
}

contract MeterraVaultInvariantTest is BaseTest {
    VaultHandler internal handler;
    uint256 internal startBalance;

    function setUp() public override {
        super.setUp();
        address[] memory agents = new address[](2);
        agents[0] = agentA;
        agents[1] = agentB;
        vm.startPrank(owner);
        vault.setAgent(agentB, true, uint128(150 * USDG));
        vm.stopPrank();
        startBalance = vault.balance();
        handler = new VaultHandler(
            vault, usdg, owner, settler, agents, tgPayTo, latensPayTo, TENSORGRID, LATENS, H100
        );
        targetContract(address(handler));
    }

    /// Every unit of USDG is accounted for: start + deposits = balance + paid + withdrawn + fees.
    function invariant_Conservation() public view {
        assertEq(
            startBalance + handler.deposited(),
            vault.balance() + handler.paidOut() + handler.withdrawn() + handler.feesTaken()
        );
    }

    /// Money only ever leaves to approved destinations, the owner or the fee collector.
    function invariant_PaymentsOnlyToDestinations() public view {
        assertEq(usdg.balanceOf(tgPayTo) + usdg.balanceOf(latensPayTo), handler.paidOut());
        assertEq(usdg.balanceOf(agentA), 0);
        assertEq(usdg.balanceOf(agentB), 0);
        assertEq(usdg.balanceOf(collector), handler.feesTaken());
    }

    /// Commitments are always backed and equal the unpaid part of open jobs.
    function invariant_CommittedMatchesOpenJobs() public view {
        uint256 sum;
        uint256 n = handler.openJobsLength();
        for (uint256 i; i < n; ++i) {
            MeterraVault.Job memory j = vault.job(handler.openJobs(i));
            assertEq(uint8(j.status), uint8(MeterraVault.JobStatus.Open));
            sum += j.maxAmount - j.paid;
        }
        assertEq(vault.committed(), sum);
        assertGe(vault.balance(), vault.committed());
        assertEq(vault.openJobCount(), n);
    }

    uint256 internal totalOpened;
    uint256 internal totalSettled;

    function afterInvariant() public {
        totalOpened += handler.opened();
        totalSettled += handler.settled();
        emit log_named_uint("jobs opened this run", handler.opened());
        emit log_named_uint("jobs settled this run", handler.settled());
        emit log_named_uint("USDG paid this run", handler.paidOut());
    }

    function invariant_LimitsHold() public view {
        MeterraVault.Policy memory p = vault.policy();
        assertLe(vault.spentToday(), p.dailyLimit);
        // Each agent stays within its own limit on open jobs; together they never exceed the sum.
        assertLe(vault.agent(agentA).openJobs, p.maxJobsPerAgent);
        assertLe(vault.agent(agentB).openJobs, p.maxJobsPerAgent);
        assertEq(vault.openJobCount(), vault.agent(agentA).openJobs + vault.agent(agentB).openJobs);
    }
}
