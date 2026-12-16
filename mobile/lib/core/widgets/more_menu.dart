import 'package:flutter/material.dart';

import '../theme.dart';
import 'account_sheet.dart';
import 'common.dart';

/// The signed-in person at the top of a More tab, with a Switch button for the account sheet.
class MoreAccountCard extends StatelessWidget {
  const MoreAccountCard({super.key, required this.name, required this.detail});
  final String name;
  final String detail;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final dark = Theme.of(context).brightness == Brightness.dark;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Row(
          children: [
            InitialsBadge(
              name: name,
              size: 48,
              radius: 16,
              backgroundColor: HodiColors.lime,
              foregroundColor: HodiColors.navy,
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    name,
                    style: TextStyle(
                      fontSize: 15,
                      fontWeight: FontWeight.w700,
                      color: dark ? Colors.white : HodiColors.navy,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    detail,
                    style: TextStyle(
                      fontSize: 12,
                      color: scheme.onSurfaceVariant,
                    ),
                  ),
                ],
              ),
            ),
            TextButton(
              onPressed: () => AccountSheet.show(context),
              style: TextButton.styleFrom(
                backgroundColor: dark
                    ? HodiColors.surfaceDark
                    : HodiColors.stone,
                foregroundColor: dark ? Colors.white : HodiColors.navy,
                padding: const EdgeInsets.symmetric(
                  horizontal: 12,
                  vertical: 8,
                ),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(10),
                ),
              ),
              child: const Text(
                'Switch',
                style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class MoreItem {
  const MoreItem({
    required this.icon,
    required this.title,
    required this.subtitle,
    required this.onTap,
    this.limeIcon = false,
    this.danger = false,
  });

  final IconData icon;
  final String title;
  final String subtitle;
  final VoidCallback onTap;
  final bool limeIcon;
  final bool danger;
}

/// One card of More rows: icon tile, bold title, one-line explanation, chevron.
class MoreGroup extends StatelessWidget {
  const MoreGroup({super.key, required this.items});
  final List<MoreItem> items;

  @override
  Widget build(BuildContext context) {
    final dark = Theme.of(context).brightness == Brightness.dark;
    return Card(
      child: Column(
        children: [
          for (final (idx, item) in items.indexed) ...[
            if (idx > 0) const Divider(height: 1),
            ListTile(
              leading: Container(
                width: 34,
                height: 34,
                decoration: BoxDecoration(
                  color: item.danger
                      ? HodiColors.dangerSoft
                      : item.limeIcon
                      ? (dark ? HodiColors.limeSoftDark : HodiColors.limeSoft)
                      : (dark ? HodiColors.surfaceDark : HodiColors.stone),
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Icon(
                  item.icon,
                  size: 18,
                  color: item.danger
                      ? HodiColors.danger
                      : item.limeIcon
                      ? (dark ? HodiColors.lime : HodiColors.limeText)
                      : (dark ? Colors.white : HodiColors.navy),
                ),
              ),
              title: Text(
                item.title,
                style: TextStyle(
                  fontWeight: FontWeight.w700,
                  fontSize: 13.5,
                  color: item.danger
                      ? HodiColors.danger
                      : (dark ? Colors.white : HodiColors.navy),
                ),
              ),
              subtitle: Text(
                item.subtitle,
                style: const TextStyle(fontSize: 11.5),
              ),
              trailing: item.danger
                  ? null
                  : const Icon(Icons.chevron_right, size: 20),
              onTap: item.onTap,
            ),
          ],
        ],
      ),
    );
  }
}
