// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {BaseTest} from "./Base.t.sol";
import {MeterraVault} from "../src/MeterraVault.sol";
import {MeterraFundingFactory} from "../src/funding/MeterraFundingFactory.sol";
import {MorphoFundingSource} from "../src/funding/MorphoFundingSource.sol";
import {IMorpho, MarketParams} from "../src/interfaces/IMorpho.sol";
import {IPriorsPool, IPriorsSeatVault} from "../src/interfaces/IPriorsPool.sol";
import {MockStockToken, OracleMock, IrmMock, BrokenSource} from "./mocks/FundingMocks.sol";

interface IMorphoAdmin {
    function enableIrm(address irm) external;
    function enableLltv(uint256 lltv) external;
    function createMarket(MarketParams memory marketParams) external;
    function supply(MarketParams memory marketParams, uint256 assets, uint256 shares, address onBehalf, bytes memory data)
        external
        returns (uint256, uint256);
    function liquidate(
        MarketParams memory marketParams,
        address borrower,
        uint256 seizedAssets,
        uint256 repaidShares,
        bytes memory data
    ) external returns (uint256, uint256);
}

/// Backup funding from a Morpho Blue market, against the real Morpho contract (compiled from
/// morpho-org/morpho-blue with its own settings) and a real Meterra vault.
contract MorphoFundingTest is BaseTest {
    uint256 internal constant LLTV = 0.625e18;
    /// $180 per NVDA token: loan units (6 decimals) per collateral unit (18 decimals), scaled by 1e36.
    uint256 internal constant NVDA_PRICE = 180e24;

    IMorpho internal morpho;
    MockStockToken internal nvda;
    OracleMock internal oracle;
    IrmMock internal irm;
    MarketParams internal market;
    MeterraFundingFactory internal funding;

    address internal lender = makeAddr("lender");
    address internal liquidator = makeAddr("liquidator");

    function setUp() public override {
        super.setUp();
        morpho = IMorpho(deployCode("test/artifacts/Morpho.json", abi.encode(address(this))));
        nvda = new MockStockToken("NVDA");
        oracle = new OracleMock(NVDA_PRICE);
        irm = new IrmMock(1585489599); // about 5% a year, per second, in WAD
        market = MarketParams({
            loanToken: address(usdg),
            collateralToken: address(nvda),
            oracle: address(oracle),
            irm: address(irm),
            lltv: LLTV
        });
        IMorphoAdmin(address(morpho)).enableIrm(address(irm));
        IMorphoAdmin(address(morpho)).enableLltv(LLTV);
        IMorphoAdmin(address(morpho)).createMarket(market);

        usdg.mint(lender, 100_000 * USDG);
        vm.startPrank(lender);
        usdg.approve(address(morpho), type(uint256).max);
        IMorphoAdmin(address(morpho)).supply(market, 50_000 * USDG, 0, lender, "");
        vm.stopPrank();

        funding = new MeterraFundingFactory(morpho, IPriorsPool(address(0)), IPriorsSeatVault(address(0)));
        nvda.mint(owner, 100e18);

        // The vault keeps 10 USDG of its own, so a 50 USDG job needs 40 from backup funding.
        vm.prank(owner);
        vault.withdraw(owner, 990 * USDG);
    }

    function _source(uint128 cap, uint16 maxLtvBps, uint256 collateral) internal returns (MorphoFundingSource s) {
        vm.startPrank(owner);
        nvda.approve(address(funding), collateral);
        s = funding.createMorphoSource(address(vault), market, cap, maxLtvBps, collateral);
        address[] memory list = new address[](1);
        list[0] = address(s);
        vault.setFundingSources(list);
        vm.stopPrank();
    }

    function test_BorrowsJustTheShortfallWhenAJobOpens() public {
        MorphoFundingSource s = _source(uint128(500 * USDG), 4_000, 10e18); // $1,800 of NVDA
        uint256 jobId = _open(agentA, uint128(50 * USDG));

        assertEq(vault.job(jobId).maxAmount, 50 * USDG);
        assertEq(usdg.balanceOf(address(vault)), 50 * USDG);
        assertEq(vault.available(), 0);
        assertApproxEqAbs(s.debt(), 40 * USDG, 1);
        assertEq(morpho.position(s.MARKET_ID(), address(s)).collateral, 10e18);
        // The owner's wallet never gave Morpho any authorization: the position is the source's own.
        assertEq(morpho.position(s.MARKET_ID(), owner).borrowShares, 0);
    }

    function test_DoesNotBorrowWhenTheVaultCanPay() public {
        MorphoFundingSource s = _source(uint128(500 * USDG), 4_000, 10e18);
        _open(agentA, uint128(5 * USDG));
        assertEq(s.debt(), 0);
    }

    function test_MoneyComingBackRepaysTheLoan() public {
        MorphoFundingSource s = _source(uint128(500 * USDG), 4_000, 10e18);
        uint256 jobId = _open(agentA, uint128(50 * USDG));
        vm.prank(agentA);
        vault.pay(jobId, uint128(30 * USDG));
        vm.prank(agentA);
        vault.closeJob(jobId, 3600, bytes32(0));
        // 20 USDG came back uncommitted. Anyone can send it to repay.
        vm.prank(stranger);
        vault.settleFunding();
        assertApproxEqAbs(s.debt(), 20 * USDG, 2);
        assertEq(usdg.balanceOf(address(vault)), 0);
    }

    function test_FullRepaymentWithInterestReturnsTheRest() public {
        MorphoFundingSource s = _source(uint128(500 * USDG), 4_000, 10e18);
        uint256 jobId = _open(agentA, uint128(50 * USDG));
        vm.prank(agentA);
        vault.closeJob(jobId, 0, bytes32(0)); // nothing paid: all 50 back
        vm.warp(block.timestamp + 30 days);
        vm.prank(owner);
        vault.deposit(100 * USDG);

        vault.settleFunding();
        assertEq(morpho.position(s.MARKET_ID(), address(s)).borrowShares, 0);
        assertEq(s.debt(), 0);
        // 150 held, about 40.16 repaid (40 plus a month of interest at about 5% a year), the rest back in the vault.
        uint256 left = usdg.balanceOf(address(vault));
        assertGt(left, 109_800_000);
        assertLt(left, 110 * USDG);
        assertEq(usdg.balanceOf(address(s)), 0);
    }

    function test_NeverBorrowsPastTheCap() public {
        MorphoFundingSource s = _source(uint128(20 * USDG), 4_000, 10e18);
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.InsufficientAvailable.selector, 50 * USDG, 30 * USDG));
        vault.openJob(_params(uint128(50 * USDG)));
        // The failed open rolled the borrow back too.
        assertEq(s.debt(), 0);
        // A job the cap covers goes through.
        _open(agentA, uint128(30 * USDG));
        assertApproxEqAbs(s.debt(), 20 * USDG, 1);
    }

    function test_NeverBorrowsPastTheOwnersLtv() public {
        // 0.5 NVDA = $90; 40% of it is $36, short of the $40 needed.
        MorphoFundingSource s = _source(uint128(500 * USDG), 4_000, 0.5e18);
        assertEq(s.room(), 36 * USDG);
        vm.prank(agentA);
        vm.expectRevert();
        vault.openJob(_params(uint128(50 * USDG)));
        _open(agentA, uint128(46 * USDG));
        assertApproxEqAbs(s.debt(), 36 * USDG, 1);
        assertEq(s.room(), 0);
    }

    function test_APriceDropStopsBorrowing() public {
        MorphoFundingSource s = _source(uint128(500 * USDG), 4_000, 1e18); // $180, room $72
        _open(agentA, uint128(50 * USDG)); // borrows $40
        oracle.setPrice(NVDA_PRICE / 2); // $90: 40% is $36, already under the $40 owed
        assertEq(s.room(), 0);
        vm.prank(agentA);
        vm.expectRevert();
        vault.openJob(_params(uint128(5 * USDG)));
    }

    function test_CollateralComesOutOnlyWithinTheOwnersLtv() public {
        MorphoFundingSource s = _source(uint128(500 * USDG), 4_000, 1e18);
        _open(agentA, uint128(50 * USDG)); // owes $40 against $180

        vm.prank(stranger);
        vm.expectRevert(MorphoFundingSource.NotOwner.selector);
        s.withdrawCollateral(0.1e18, stranger);

        vm.prank(owner);
        vm.expectRevert(MorphoFundingSource.WouldExceedLtv.selector);
        s.withdrawCollateral(0.5e18, owner); // $90 left: 44% LTV, over 40%

        vm.prank(owner);
        s.withdrawCollateral(0.4e18, owner); // $108 left: 37%
        assertEq(nvda.balanceOf(owner), 99.4e18);
    }

    function test_EverythingComesBackOnceRepaid() public {
        MorphoFundingSource s = _source(uint128(500 * USDG), 4_000, 2e18);
        uint256 jobId = _open(agentA, uint128(50 * USDG));
        vm.prank(agentA);
        vault.closeJob(jobId, 0, bytes32(0));
        vault.settleFunding();
        vm.prank(owner);
        s.withdrawCollateral(2e18, owner);
        assertEq(nvda.balanceOf(owner), 100e18);
        assertEq(s.collateral(), 0);
    }

    function test_OnlyTheVaultCanDraw() public {
        MorphoFundingSource s = _source(uint128(500 * USDG), 4_000, 10e18);
        vm.prank(owner);
        vm.expectRevert(MorphoFundingSource.NotVault.selector);
        s.draw(10 * USDG);
    }

    function test_OnlyTheVaultOwnerCreatesSources() public {
        vm.prank(stranger);
        vm.expectRevert(MeterraFundingFactory.NotVaultOwner.selector);
        funding.createMorphoSource(address(vault), market, 1, 1_000, 0);
    }

    function test_LimitsStayUnderTheLiquidationLine() public {
        vm.prank(owner);
        // 95% of 62.5% is 59.37%.
        vm.expectRevert(abi.encodeWithSelector(MorphoFundingSource.LtvTooHigh.selector, 5_938, 5_937));
        funding.createMorphoSource(address(vault), market, 1, 5_938, 0);
        MorphoFundingSource s = _source(1, 5_937, 0);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(MorphoFundingSource.LtvTooHigh.selector, 0, 5_937));
        s.setLimits(1, 0);
    }

    function test_AVaultOnlyAcceptsItsOwnSources() public {
        MeterraVault other = factory.createVault(stranger);
        vm.startPrank(stranger);
        MorphoFundingSource foreign = funding.createMorphoSource(address(other), market, 1, 1_000, 0);
        vm.stopPrank();
        address[] memory list = new address[](1);
        list[0] = address(foreign);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.InvalidFundingSource.selector, address(foreign)));
        vault.setFundingSources(list);
        vm.prank(stranger);
        vm.expectRevert(MeterraVault.NotOwner.selector);
        vault.setFundingSources(list);
    }

    function test_RepaymentStillWorksWhileFrozen() public {
        MorphoFundingSource s = _source(uint128(500 * USDG), 4_000, 10e18);
        uint256 jobId = _open(agentA, uint128(50 * USDG));
        vm.startPrank(owner);
        vault.freeze();
        vault.closeJob(jobId, 0, bytes32(0));
        vm.stopPrank();
        vault.settleFunding();
        assertEq(s.debt(), 0);
    }

    function test_ASourceThatLiesIsNotBelieved() public {
        BrokenSource liar = new BrokenSource(address(vault));
        liar.set(false, false, true);
        address[] memory list = new address[](1);
        list[0] = address(liar);
        vm.prank(owner);
        vault.setFundingSources(list);
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.InsufficientAvailable.selector, 50 * USDG, 10 * USDG));
        vault.openJob(_params(uint128(50 * USDG)));
    }

    function test_ARevertingSourceIsSkipped() public {
        BrokenSource broken = new BrokenSource(address(vault));
        broken.set(true, false, false);
        MorphoFundingSource good;
        vm.startPrank(owner);
        nvda.approve(address(funding), 10e18);
        good = funding.createMorphoSource(address(vault), market, uint128(500 * USDG), 4_000, 10e18);
        address[] memory list = new address[](2);
        list[0] = address(broken);
        list[1] = address(good);
        vault.setFundingSources(list);
        vm.stopPrank();
        _open(agentA, uint128(50 * USDG));
        assertApproxEqAbs(good.debt(), 40 * USDG, 1);
    }

    function test_ASourceThatCannotSayWhatItNeedsFreezesSpendingNotTheOwner() public {
        BrokenSource broken = new BrokenSource(address(vault));
        broken.set(false, true, false);
        address[] memory list = new address[](1);
        list[0] = address(broken);
        vm.prank(owner);
        vault.setFundingSources(list);
        assertEq(vault.available(), 0);
        vm.prank(agentA);
        vm.expectRevert();
        vault.openJob(_params(uint128(5 * USDG)));
        // The owner unplugs it and everything works again.
        vm.prank(owner);
        vault.setFundingSources(new address[](0));
        assertEq(vault.available(), 10 * USDG);
    }

    function test_AtMostThreeSources() public {
        address[] memory list = new address[](4);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(MeterraVault.TooManyFundingSources.selector, 4, 3));
        vault.setFundingSources(list);
    }

    function test_LiquidationTakesOnlyTheSourcesCollateral() public {
        MorphoFundingSource s = _source(uint128(500 * USDG), 4_000, 1e18);
        _open(agentA, uint128(50 * USDG)); // owes $40 on $180
        oracle.setPrice(NVDA_PRICE / 5); // $36: 111% LTV, past 62.5%
        usdg.mint(liquidator, 100 * USDG);
        vm.startPrank(liquidator);
        usdg.approve(address(morpho), type(uint256).max);
        IMorphoAdmin(address(morpho)).liquidate(market, address(s), 1e18, 0, "");
        vm.stopPrank();
        assertEq(s.collateral(), 0);
        // The owner's own tokens and the vault are untouched.
        assertEq(nvda.balanceOf(owner), 99e18);
        assertEq(usdg.balanceOf(address(vault)), 50 * USDG);
    }

    /// Whatever the shortfall, a draw stays within the cap, the owner's LTV and the market's liquidity.
    function testFuzz_DrawsStayWithinLimits(uint96 capRaw, uint16 ltvRaw, uint96 collateralRaw, uint96 jobRaw)
        public
    {
        uint128 cap = uint128(bound(capRaw, 1, 1_000 * USDG));
        uint16 ltv = uint16(bound(ltvRaw, 1, 5_937));
        uint256 collateral = bound(collateralRaw, 0, 50e18);
        uint128 job = uint128(bound(jobRaw, 11 * USDG, 50 * USDG));
        MorphoFundingSource s = _source(cap, ltv, collateral);
        uint256 limit = collateral * 180 * USDG / 1e18 * ltv / 10_000;
        vm.prank(agentA);
        try vault.openJob(_params(job)) {
            assertLe(s.debt(), uint256(cap) + 1);
            assertLe(s.debt(), limit + 1);
        } catch {
            assertEq(s.debt(), 0);
        }
    }
}
