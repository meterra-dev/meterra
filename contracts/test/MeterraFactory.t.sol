// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {BaseTest} from "./Base.t.sol";
import {MeterraFactory} from "../src/MeterraFactory.sol";
import {MeterraVault} from "../src/MeterraVault.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract MeterraFactoryTest is BaseTest {
    function test_ConstructorValidates() public {
        vm.expectRevert(MeterraFactory.ZeroAddress.selector);
        new MeterraFactory(IERC20(address(0)), admin, settler, collector, 100);
        vm.expectRevert(MeterraFactory.ZeroAddress.selector);
        new MeterraFactory(usdg, address(0), settler, collector, 100);
        vm.expectRevert(MeterraFactory.ZeroAddress.selector);
        new MeterraFactory(usdg, admin, settler, address(0), 100);
        vm.expectRevert(abi.encodeWithSelector(MeterraFactory.FeeTooHigh.selector, uint16(101), uint16(100)));
        new MeterraFactory(usdg, admin, settler, collector, 101);
    }

    function test_CreatesAndIndexesVaults() public {
        MeterraVault second = factory.createVault(owner);
        address[] memory list = factory.vaultsOf(owner);
        assertEq(list.length, 2);
        assertEq(list[0], address(vault));
        assertEq(list[1], address(second));
        assertTrue(factory.isVault(address(second)));
        assertFalse(factory.isVault(stranger));
        assertEq(factory.vaultCount(), 2);
        assertEq(factory.vaultAt(1), address(second));
        assertEq(second.owner(), owner);
        assertEq(address(second.usdg()), address(usdg));
        assertEq(second.destinationDelay(), 1 days);
    }

    function test_CreateVaultRejectsZeroOwner() public {
        vm.expectRevert(MeterraFactory.ZeroAddress.selector);
        factory.createVault(address(0));
    }

    function test_VaultCreatedForSomeoneElseIsTheirs() public {
        vm.prank(stranger);
        MeterraVault v = factory.createVault(owner);
        assertEq(v.owner(), owner);
        vm.prank(stranger);
        vm.expectRevert(MeterraVault.NotOwner.selector);
        v.withdraw(stranger, 0);
    }

    function test_AdminControls() public {
        vm.startPrank(admin);
        factory.setSettler(stranger);
        factory.setFeeCollector(stranger);
        factory.setFeeBps(50);
        vm.expectRevert(abi.encodeWithSelector(MeterraFactory.FeeTooHigh.selector, uint16(101), uint16(100)));
        factory.setFeeBps(101);
        vm.expectRevert(MeterraFactory.ZeroAddress.selector);
        factory.setFeeCollector(address(0));
        vm.stopPrank();
        assertEq(factory.settler(), stranger);
        assertEq(factory.feeCollector(), stranger);
        assertEq(factory.feeBps(), 50);
    }

    function test_NonAdminBlocked() public {
        vm.startPrank(stranger);
        vm.expectRevert(MeterraFactory.NotAdmin.selector);
        factory.setSettler(stranger);
        vm.expectRevert(MeterraFactory.NotAdmin.selector);
        factory.setFeeCollector(stranger);
        vm.expectRevert(MeterraFactory.NotAdmin.selector);
        factory.setFeeBps(1);
        vm.expectRevert(MeterraFactory.NotAdmin.selector);
        factory.transferAdmin(stranger);
        vm.stopPrank();
    }

    function test_TwoStepAdmin() public {
        vm.prank(admin);
        factory.transferAdmin(stranger);
        vm.prank(owner);
        vm.expectRevert(MeterraFactory.NotPendingAdmin.selector);
        factory.acceptAdmin();
        vm.prank(stranger);
        factory.acceptAdmin();
        assertEq(factory.admin(), stranger);
        assertEq(factory.pendingAdmin(), address(0));
    }

    function test_AdminCannotTouchVaultFunds() public {
        vm.startPrank(admin);
        vm.expectRevert(MeterraVault.NotOwner.selector);
        vault.withdraw(admin, 1);
        vm.expectRevert(MeterraVault.NotOwner.selector);
        vault.proposeDestination(admin, TENSORGRID);
        vm.expectRevert(MeterraVault.NotSettler.selector);
        vault.settleJob(1, MeterraVault.JobStatus.Settled, 0, bytes32(0));
        vm.stopPrank();
    }
}
