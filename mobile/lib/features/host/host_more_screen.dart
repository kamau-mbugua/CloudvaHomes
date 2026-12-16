import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/auth/session_controller.dart';
import '../../core/widgets/common.dart';
import '../../core/widgets/more_menu.dart';
import '../staff/staff_widgets.dart';
import 'host_shell.dart';

class HostMoreScreen extends ConsumerWidget {
  const HostMoreScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final session = ref.watch(sessionProvider).valueOrNull;
    final activeOrg = session?.activeOrganization;
    final user = session?.user;

    final operations = <MoreItem>[
      if (can(ref, 'cleaning:view'))
        MoreItem(
          icon: Icons.cleaning_services_outlined,
          title: 'Cleaning',
          subtitle: 'Turnover cleaning tasks after guest check-out',
          onTap: () => context.push('/host/cleaning'),
        ),
      if (can(ref, 'guests:view'))
        MoreItem(
          icon: Icons.people_outline,
          title: 'Guests',
          subtitle: 'Guest directory, stay history and notes',
          onTap: () => context.push('/host/guests'),
        ),
      if (can(ref, 'stay-payments:view'))
        MoreItem(
          icon: Icons.receipt_long_outlined,
          title: 'Receipts',
          subtitle: 'Every guest receipt: preview, send again, download',
          onTap: () => context.push('/host/receipts'),
        ),
      if (can(ref, 'expenses:view'))
        MoreItem(
          icon: Icons.receipt_outlined,
          title: 'Expenses',
          subtitle: 'Record property and per-unit expenses',
          onTap: () => context.push('/host/expenses'),
        ),
      if (can(ref, 'reports:view'))
        MoreItem(
          icon: Icons.bar_chart_outlined,
          title: 'Reports',
          subtitle: 'Occupancy, ADR, RevPAR and net profit per unit',
          onTap: () => context.push('/host/reports'),
        ),
      if (can(ref, 'maintenance:view'))
        MoreItem(
          icon: Icons.handyman_outlined,
          title: 'Maintenance & repairs',
          subtitle: 'Track unit repairs and issues',
          onTap: () => context.push('/host/maintenance'),
        ),
    ];

    final setup = <MoreItem>[
      if (can(ref, 'site:view'))
        MoreItem(
          icon: Icons.language_outlined,
          title: 'Booking site',
          subtitle: 'Web address, booking rules and contact details',
          onTap: () => context.push('/host/site'),
        ),
      if (can(ref, 'listings:view'))
        MoreItem(
          icon: Icons.local_offer_outlined,
          title: 'Promo codes',
          subtitle: 'Discount codes guests enter on your booking site',
          onTap: () => context.push('/host/promo-codes'),
        ),
      if (can(ref, 'settings:view'))
        MoreItem(
          icon: Icons.workspace_premium_outlined,
          title: 'Plan & billing',
          subtitle: 'Your KodiHQ plan and monthly bill',
          onTap: () => context.push('/host/billing'),
        ),
      if (can(ref, 'sms:view'))
        MoreItem(
          icon: Icons.sms_outlined,
          title: 'SMS',
          subtitle: 'SMS units, usage and how your messages are sent',
          onTap: () => context.push('/host/sms'),
        ),
    ];

    return HostTabScaffold(
      title: 'More',
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 28),
        children: [
          if (user != null) ...[
            MoreAccountCard(
              name: user.fullName,
              detail: activeOrg?.name ?? 'Short-stay host',
            ),
            const SizedBox(height: 16),
          ],
          if (operations.isNotEmpty) ...[
            const Padding(
              padding: EdgeInsets.only(left: 4, bottom: 8),
              child: Kicker('Operations'),
            ),
            MoreGroup(items: operations),
            const SizedBox(height: 16),
          ],
          if (setup.isNotEmpty) ...[
            const Padding(
              padding: EdgeInsets.only(left: 4, bottom: 8),
              child: Kicker('Setup'),
            ),
            MoreGroup(items: setup),
          ],
        ],
      ),
    );
  }
}
