import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/theme_mode.dart';
import '../../core/widgets/more_menu.dart';
import 'tenant_api.dart';

/// The More tab (tenant portal redesign): Statement, Documents, Notices, My profile,
/// theme and sign out.
class TenantMoreScreen extends ConsumerWidget {
  const TenantMoreScreen({super.key});

  static const pages =
      <({String label, String subtitle, String path, IconData icon})>[
        (
          label: 'Statement',
          subtitle: 'Everything billed and paid, line by line',
          path: '/tenant/statement',
          icon: Icons.receipt_outlined,
        ),
        (
          label: 'Documents',
          subtitle: 'Lease, inspections and certificates',
          path: '/tenant/documents',
          icon: Icons.folder_outlined,
        ),
        (
          label: 'Notices',
          subtitle: 'Messages from your landlord or agency',
          path: '/tenant/notices',
          icon: Icons.notifications_none,
        ),
        (
          label: 'My profile',
          subtitle: 'Phone, email, password and your homes',
          path: '/tenant/profile',
          icon: Icons.person_outline,
        ),
      ];

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final dark = ref.watch(themeModeProvider) == ThemeMode.dark;
    final session = ref.watch(sessionProvider).valueOrNull;
    final hasVisitors =
        session?.tenantOf.any(
          (a) => a.units.any((u) => u.visitorPassesEnabled),
        ) ??
        false;
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 28),
      children: [
        MoreGroup(
          items: [
            if (hasVisitors)
              MoreItem(
                icon: Icons.badge_outlined,
                title: 'Visitors',
                subtitle: 'Passes for your guests at the gate',
                onTap: () => context.push('/tenant/visitors'),
              ),
            for (final p in pages)
              MoreItem(
                icon: p.icon,
                title: p.label,
                subtitle: p.subtitle,
                onTap: () => context.push(p.path),
              ),
          ],
        ),
        const SizedBox(height: 16),
        Card(
          child: SwitchListTile(
            secondary: const Icon(Icons.dark_mode_outlined),
            title: const Text('Dark theme'),
            value: dark,
            onChanged: (on) => ref.read(themeModeProvider.notifier).state = on
                ? ThemeMode.dark
                : ThemeMode.light,
          ),
        ),
        const SizedBox(height: 16),
        MoreGroup(
          items: [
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
    );
  }
}
