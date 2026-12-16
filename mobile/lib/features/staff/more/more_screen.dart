import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/auth/session_controller.dart';
import '../../../core/widgets/account_sheet.dart';
import '../../../core/widgets/common.dart';
import '../../../core/widgets/more_menu.dart';
import '../staff_widgets.dart';

class MoreScreen extends ConsumerWidget {
  const MoreScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final session = ref.watch(sessionProvider).valueOrNull;
    final activeOrg = session?.activeOrganization;
    final activeMembership = session?.organizations
        .where((o) => o.id == activeOrg?.id)
        .firstOrNull;
    final user = session?.user;

    final dayToDay = <MoreItem>[
      if (can(ref, 'gate:record'))
        MoreItem(
          icon: Icons.qr_code_scanner,
          title: 'Gate',
          subtitle: 'Check visitor passes, scan QR codes and record walk-ins',
          onTap: () => context.push('/staff/gate'),
          limeIcon: true,
        ),
      if (can(ref, 'applicants:view'))
        MoreItem(
          icon: Icons.event_available_outlined,
          title: 'Viewings',
          subtitle: 'Upcoming unit viewings for today and the next 7 days',
          onTap: () => context.push('/staff/more/viewings'),
          limeIcon: true,
        ),
      if (can(ref, 'maintenance:view'))
        MoreItem(
          icon: Icons.handyman_outlined,
          title: 'Maintenance & repairs',
          subtitle: 'Track tenant repair requests and convert to expenses',
          onTap: () => context.push('/staff/more/maintenance'),
          limeIcon: true,
        ),
      if (can(ref, 'meters:view'))
        MoreItem(
          icon: Icons.speed_outlined,
          title: 'Meter readings',
          subtitle: 'Read water and power meters, with a photo',
          onTap: () => context.push('/staff/more/meters'),
          limeIcon: true,
        ),
      if (can(ref, 'expenses:view'))
        MoreItem(
          icon: Icons.receipt_outlined,
          title: 'Expenses',
          subtitle: 'See and add expenses, with receipt photos',
          onTap: () => context.push('/staff/more/expenses'),
          limeIcon: true,
        ),
      if (can(ref, 'reports:view'))
        MoreItem(
          icon: Icons.bar_chart_outlined,
          title: 'Reports',
          subtitle: 'Property P&L, arrears and occupancy',
          onTap: () => context.push('/staff/more/reports'),
          limeIcon: true,
        ),
    ];

    final setup = <MoreItem>[
      if (can(ref, 'properties:view'))
        MoreItem(
          icon: Icons.apartment_outlined,
          title: 'Properties',
          subtitle: 'Buildings and estates in your portfolio',
          onTap: () => context.push('/staff/more/properties'),
        ),
      if (can(ref, 'channels:view'))
        MoreItem(
          icon: Icons.account_balance_outlined,
          title: 'Payment channels',
          subtitle: 'M-Pesa paybills, tills, bank and cash',
          onTap: () => context.push('/staff/more/channels'),
        ),
      if (can(ref, 'charges:view'))
        MoreItem(
          icon: Icons.bolt_outlined,
          title: 'Charges catalogue',
          subtitle: 'Water, garbage, service charge and rates',
          onTap: () => context.push('/staff/more/charges'),
        ),
      if (activeOrg?.kind == 'AGENCY' && can(ref, 'landlords:view'))
        MoreItem(
          icon: Icons.domain_outlined,
          title: 'Landlords & payouts',
          subtitle: 'Agency landlords and monthly remittances',
          onTap: () => context.push('/staff/more/agency'),
        ),
      if (can(ref, 'users:view'))
        MoreItem(
          icon: Icons.badge_outlined,
          title: 'Team & roles',
          subtitle: 'Staff members and permissions',
          onTap: () => context.push('/staff/more/users'),
        ),
      if (can(ref, 'settings:view'))
        MoreItem(
          icon: Icons.workspace_premium_outlined,
          title: 'Plan & billing',
          subtitle: 'Your KodiHQ plan and bill',
          onTap: () => context.push('/staff/billing'),
        ),
      if (can(ref, 'sms:view'))
        MoreItem(
          icon: Icons.sms_outlined,
          title: 'SMS',
          subtitle: 'SMS units, usage and how your messages are sent',
          onTap: () => context.push('/staff/sms'),
        ),
    ];

    return StaffTabScaffold(
      title: 'More',
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 28),
        children: [
          if (user != null) ...[
            MoreAccountCard(
              name: user.fullName,
              detail: [
                if (activeMembership != null &&
                    activeMembership.roleName.isNotEmpty)
                  activeMembership.roleName,
                if (activeOrg?.name != null) activeOrg!.name,
              ].join(' · '),
            ),
            const SizedBox(height: 16),
          ],
          if (dayToDay.isNotEmpty) ...[
            const Padding(
              padding: EdgeInsets.only(left: 4, bottom: 8),
              child: Kicker('Day to day'),
            ),
            MoreGroup(items: dayToDay),
            const SizedBox(height: 16),
          ],
          if (setup.isNotEmpty) ...[
            const Padding(
              padding: EdgeInsets.only(left: 4, bottom: 8),
              child: Kicker('Setup'),
            ),
            MoreGroup(items: setup),
            const SizedBox(height: 16),
          ],
          const Padding(
            padding: EdgeInsets.only(left: 4, bottom: 8),
            child: Kicker('Account'),
          ),
          MoreGroup(
            items: [
              MoreItem(
                icon: Icons.manage_accounts_outlined,
                title: 'Account & preferences',
                subtitle: 'Password, 2FA, theme and workspace switcher',
                onTap: () => AccountSheet.show(context),
              ),
              MoreItem(
                icon: Icons.logout,
                title: 'Sign out',
                subtitle: 'End session on this device',
                danger: true,
                onTap: () => ref.read(sessionProvider.notifier).signOut(),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
