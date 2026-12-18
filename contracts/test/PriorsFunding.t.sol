// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {BaseTest} from "./Base.t.sol";
import {MeterraVault} from "../src/MeterraVault.sol";
import {MeterraFundingFactory} from "../src/funding/MeterraFundingFactory.sol";
import {PriorsFundingSource} from "../src/funding/PriorsFundingSource.sol";
import {IMorpho} from "../src/interfaces/IMorpho.sol";
import {IPriorsPool, IPriorsSeatVault} from "../src/interfaces/IPriorsPool.sol";

/// The Priors pool calls that only the test needs: setting up a lender, a backer and a line.
interface IPriorsPoolSetup {
    struct Consent {
        uint256 agentId;
        uint256 sponsorId;
        address owner;
        uint256 maxPremiumBps;
        uint256 nonce;
        uint256 deadline;
    }

    function seed() external;
    function deposit(uint256 assets, address receiver, uint256 minShares) external returns (uint256);
    function enrollRoot(uint256 rootId, uint256 assets) external;
    function nonces(uint256 agentId) external view returns (uint256);
    function consentDigest(Consent calldata c) external view returns (bytes32);
    function vouchWithConsent(
        uint256 sponsorId,
        uint256 agentId,
        uint256 amount,
        uint256 premiumBps,
        Consent calldata c,
        bytes calldata sig
    ) external;
    function setDelegate(uint256 id, address delegate) external;
    function markDefault(uint256 loanId) external;
}

interface IIdentityRegistry {
    function register(string calldata uri) external returns (uint256);
}

/// Backup funding from a Priors credit line, against the real Priors CreditPoolV2 (compiled from
/// priors-agents/priors with its own settings, its PoolV2Lib linked) and a real Meterra vault.
contract PriorsFundingTest is BaseTest {
    IPriorsPool internal pool;
    IIdentityRegistry internal registry;
    MeterraFundingFactory internal funding;
    PriorsFundingSource internal source;

    uint256 internal ownerKey = uint256(keccak256(abi.encodePacked("owner"))); // makeAddr("owner")'s key
    address internal lender = makeAddr("lender");
    address internal backer = makeAddr("backer");
    address internal poolAdmin = makeAddr("poolAdmin");
    uint256 internal root;
    uint256 internal agentId;

    uint64 internal constant TERM = 8 days;
    uint64 internal constant WINDOW = 1 days;

    function setUp() public override {
        super.setUp();
        assertEq(vm.addr(ownerKey), owner);
        registry = IIdentityRegistry(deployCode("test/artifacts/MockIdentityRegistry.json"));
        pool = IPriorsPool(_deployPool());

        usdg.mint(address(this), 1 * USDG);
        usdg.approve(address(pool), 1 * USDG);
        IPriorsPoolSetup(address(pool)).seed();

        usdg.mint(lender, 10_000 * USDG);
        vm.startPrank(lender);
        usdg.approve(address(pool), type(uint256).max);
        IPriorsPoolSetup(address(pool)).deposit(1_000 * USDG, lender, 0);
        vm.stopPrank();

        usdg.mint(backer, 1_000 * USDG);
        vm.startPrank(backer);
        usdg.approve(address(pool), type(uint256).max);
        root = registry.register("backer");
        IPriorsPoolSetup(address(pool)).enrollRoot(root, 200 * USDG);
        vm.stopPrank();

        // The vault's owner registers the agent's identity, and a backer opens a 100 USDG line with the
        // owner's signed consent.
        vm.prank(owner);
        agentId = registry.register("meterra-agent");
        _vouch(100 * USDG);

        funding = new MeterraFundingFactory(IMorpho(address(0)), pool, IPriorsSeatVault(address(0)));
        vm.startPrank(owner);
        source = funding.createPriorsSource(address(vault), agentId, false, uint128(80 * USDG), TERM, WINDOW);
        IPriorsPoolSetup(address(pool)).setDelegate(agentId, address(source));
        address[] memory list = new address[](1);
        list[0] = address(source);
        vault.setFundingSources(list);
        // 10 USDG of the vault's own: a 50 USDG job needs 40 from the line.
        vault.withdraw(owner, 990 * USDG);
        vm.stopPrank();
    }

    function _deployPool() internal returns (address deployed) {
        address lib = deployCode("test/artifacts/PoolV2Lib.json");
        string memory json = vm.readFile("test/artifacts/CreditPoolV2.json");
        bytes memory code = vm.parseJsonBytes(json, ".bytecode.object");
        uint256[] memory offsets = vm.parseJsonUintArray(json, ".bytecode.linkOffsets");
        for (uint256 i; i < offsets.length; ++i) {
            for (uint256 b; b < 20; ++b) {
                code[offsets[i] + b] = bytes20(lib)[b];
            }
        }
        IPriorsPool.Params memory p = IPriorsPool.Params({
            minLoan: 5 * USDG,
            maxLoan: 500 * USDG,
            minTerm: 1 days,
            maxTerm: 30 days,
            grace: 3 days,
            minScoreTerm: 7 days,
            feeBps: 100,
            sponsorFeeBps: 2500,
            protocolFeeBps: 1500,
            minStake: 10 * USDG,
            maxUtilizationBps: 9000,
            keeperBounty: 1e5
        });
        bytes memory init =
            abi.encodePacked(code, abi.encode(address(usdg), address(registry), address(0), poolAdmin, poolAdmin, p));
        assembly {
            deployed := create(0, add(init, 0x20), mload(init))
        }
        require(deployed != address(0) && deployed.code.length > 0, "pool deploy failed");
    }

    function _vouch(uint256 line) internal {
        IPriorsPoolSetup.Consent memory c = IPriorsPoolSetup.Consent({
            agentId: agentId,
            sponsorId: root,
            owner: owner,
            maxPremiumBps: 0,
            nonce: IPriorsPoolSetup(address(pool)).nonces(agentId),
            deadline: block.timestamp + 1 days
        });
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ownerKey, IPriorsPoolSetup(address(pool)).consentDigest(c));
        vm.prank(backer);
        IPriorsPoolSetup(address(pool)).vouchWithConsent(root, agentId, line, 0, c, abi.encodePacked(r, s, v));
    }

    function _loan() internal view returns (IPriorsPool.Loan memory) {
        uint256[] memory open = source.openLoans();
        assertEq(open.length, 1);
        return pool.getLoan(open[0]);
    }

    function test_BorrowsFromTheLineStraightIntoTheVault() public {
        assertTrue(source.isDelegate());
        uint256 jobId = _open(agentA, uint128(50 * USDG));
        IPriorsPool.Loan memory l = _loan();
        assertEq(l.agentId, agentId);
        assertEq(l.principal, 40 * USDG);
        assertEq(l.dueAt, block.timestamp + TERM);
        assertEq(uint8(l.status), uint8(IPriorsPool.LoanStatus.Active));
        assertEq(usdg.balanceOf(address(vault)), 50 * USDG);
        assertEq(vault.job(jobId).maxAmount, 50 * USDG);
        assertEq(source.outstanding(), 40 * USDG);
        // Nothing passed through the owner's or the agent's wallet.
        assertEq(usdg.balanceOf(owner), 9_990 * USDG);
        assertEq(usdg.balanceOf(agentA), 0);
    }

    function test_BorrowsAtLeastThePoolMinimum() public {
        _open(agentA, uint128(12 * USDG)); // 2 short, but the pool lends at least 5
        assertEq(_loan().principal, 5 * USDG);
        assertEq(vault.available(), 3 * USDG);
    }

    function test_RepaysJustBeforeTheDueDateAndBuildsTheRecord() public {
        uint256 jobId = _open(agentA, uint128(50 * USDG));
        vm.prank(agentA);
        vault.closeJob(jobId, 0, bytes32(0));
        IPriorsPool.Loan memory l = _loan();
        uint256 due = l.principal + l.fee;

        // Early on, nothing is held back and nothing is repaid: the fee is the same either way.
        assertEq(vault.reservedForFunding(), 0);
        vault.settleFunding();
        assertEq(uint8(pool.getLoan(source.openLoans()[0]).status), uint8(IPriorsPool.LoanStatus.Active));

        // Inside the repay window the vault holds the repayment back from agents, then repays it.
        vm.warp(l.dueAt - WINDOW + 1);
        assertEq(vault.reservedForFunding(), due);
        assertEq(vault.available(), 50 * USDG - due);
        vm.prank(stranger);
        vault.settleFunding();

        assertEq(source.openLoans().length, 0);
        assertEq(source.outstanding(), 0);
        IPriorsPool.Agent memory a = pool.getAgent(agentId);
        assertEq(a.loansRepaid, 1);
        assertEq(a.qualifiedRepaid, 1); // held at least 7 days: it counts toward the agent's score
        assertEq(usdg.balanceOf(address(vault)), 50 * USDG - due);
        assertEq(vault.reservedForFunding(), 0);
    }

    function test_ARepaymentIsNeverSpentByAnAgent() public {
        uint256 jobId = _open(agentA, uint128(50 * USDG));
        vm.prank(agentA);
        vault.closeJob(jobId, 0, bytes32(0));
        IPriorsPool.Loan memory l = _loan();
        vm.warp(l.dueAt - WINDOW + 1);
        uint256 free = vault.available();
        // With no more room to borrow, an agent cannot dip into the held-back repayment, nor can the owner.
        vm.prank(owner);
        source.setLimits(uint128(40 * USDG), TERM, WINDOW); // no more borrowing room
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.InsufficientAvailable.selector, free + 1, free));
        vault.openJob(_params(uint128(free + 1)));
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.InsufficientAvailable.selector, free + 1, free));
        vault.withdraw(owner, free + 1);
    }

    function test_NeverBorrowsPastTheOwnersCap() public {
        vm.prank(owner);
        source.setLimits(uint128(30 * USDG), TERM, WINDOW);
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.InsufficientAvailable.selector, 50 * USDG, 40 * USDG));
        vault.openJob(_params(uint128(50 * USDG)));
        assertEq(source.openLoans().length, 0); // the failed open rolled the loan back too
    }

    function test_NeverBorrowsPastTheLine() public {
        vm.prank(owner);
        vault.setAgent(agentA, true, uint128(10_000 * USDG));
        vm.prank(owner);
        vault.setPolicy(
            MeterraVault.Policy({
                maxGpuHourlyRate: uint128(4 * USDG),
                maxPerJob: uint128(500 * USDG),
                dailyLimit: uint128(1_000 * USDG),
                maxJobsPerAgent: 3
            })
        );
        vm.prank(owner);
        source.setLimits(uint128(500 * USDG), TERM, WINDOW);
        // The line is 100: a job needing 150 more cannot open.
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.InsufficientAvailable.selector, 160 * USDG, 110 * USDG));
        vault.openJob(_params(uint128(160 * USDG)));
    }

    function test_NothingWithoutTheOwnersDelegation() public {
        vm.prank(owner);
        IPriorsPoolSetup(address(pool)).setDelegate(agentId, address(0));
        assertFalse(source.isDelegate());
        assertEq(source.room(), 0);
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.InsufficientAvailable.selector, 50 * USDG, 10 * USDG));
        vault.openJob(_params(uint128(50 * USDG)));
    }

    function test_OnlyTheVaultCanDraw() public {
        vm.prank(owner);
        vm.expectRevert(PriorsFundingSource.NotVault.selector);
        source.draw(10 * USDG);
    }

    function test_ALoanThatDefaultedIsDropped() public {
        _open(agentA, uint128(50 * USDG)); // all 50 committed to the open job, nothing to repay with
        IPriorsPool.Loan memory l = _loan();
        vm.warp(l.defaultableAt + 1);
        vault.settleFunding(); // nothing spare: the loan stays open
        assertEq(source.openLoans().length, 1);
        IPriorsPoolSetup(address(pool)).markDefault(source.openLoans()[0]);
        source.settle();
        assertEq(source.openLoans().length, 0);
        assertEq(source.outstanding(), 0);
        assertEq(source.room(), 0); // a defaulted agent can never borrow again
    }

    function test_TermsStayWithinThePools() public {
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(PriorsFundingSource.BadTerm.selector, 31 days, 1 days, 30 days));
        source.setLimits(1, 31 days, 1 days);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(PriorsFundingSource.BadRepayWindow.selector, 8 days, 8 days));
        source.setLimits(1, 8 days, 8 days);
        vm.prank(stranger);
        vm.expectRevert(PriorsFundingSource.NotOwner.selector);
        source.setLimits(1, 8 days, 1 days);
    }
}
