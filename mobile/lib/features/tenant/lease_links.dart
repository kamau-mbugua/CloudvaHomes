import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/dates.dart';
import '../../core/theme.dart';
import '../../core/web_pages.dart';
import '../../core/widgets/common.dart';
import 'home_scope.dart';
import 'tenant_api.dart';

/// An open lease, renewal, or addendum e-signing request for a tenant account.
class TenantSigningItem {
  const TenantSigningItem({
    required this.id,
    required this.tenancyId,
    required this.kind,
    this.title,
    required this.unitNumber,
    required this.propertyName,
    required this.expiresAt,
    required this.signUrl,
  });

  final String id;
  final String tenancyId;
  final String kind;
  final String? title;
  final String unitNumber;
  final String propertyName;
  final String expiresAt;
  final String signUrl;

  /// Returns null when `id` or `signUrl` is missing/blank so broken items are dropped.
  static TenantSigningItem? tryFromJson(Map<String, dynamic> j) {
    final id = (j['id'] as String?)?.trim() ?? '';
    final signUrl = (j['signUrl'] as String?)?.trim() ?? '';
    if (id.isEmpty || signUrl.isEmpty) return null;
    final rawTitle = (j['title'] as String?)?.trim();
    return TenantSigningItem(
      id: id,
      tenancyId: (j['tenancyId'] as String?) ?? '',
      kind: (j['kind'] as String?) ?? 'LEASE',
      title: (rawTitle != null && rawTitle.isNotEmpty) ? rawTitle : null,
      unitNumber: (j['unitNumber'] as String?) ?? '',
      propertyName: (j['propertyName'] as String?) ?? '',
      expiresAt: (j['expiresAt'] as String?) ?? '',
      signUrl: signUrl,
    );
  }
}

/// An open lease renewal offer for a tenant account.
class TenantRenewalOffer {
  const TenantRenewalOffer({
    required this.id,
    required this.tenancyId,
    required this.status,
    required this.unitNumber,
    required this.propertyName,
    required this.currentLeaseEndDate,
    required this.newLeaseEndDate,
    required this.offerUrl,
  });

  final String id;
  final String tenancyId;
  final String status;
  final String unitNumber;
  final String propertyName;
  final String currentLeaseEndDate;
  final String newLeaseEndDate;
  final String offerUrl;

  /// Returns null when `id` or `offerUrl` is missing/blank so broken items are dropped.
  static TenantRenewalOffer? tryFromJson(Map<String, dynamic> j) {
    final id = (j['id'] as String?)?.trim() ?? '';
    final offerUrl = (j['offerUrl'] as String?)?.trim() ?? '';
    if (id.isEmpty || offerUrl.isEmpty) return null;
    return TenantRenewalOffer(
      id: id,
      tenancyId: (j['tenancyId'] as String?) ?? '',
      status: (j['status'] as String?) ?? 'SENT',
      unitNumber: (j['unitNumber'] as String?) ?? '',
      propertyName: (j['propertyName'] as String?) ?? '',
      currentLeaseEndDate: (j['currentLeaseEndDate'] as String?) ?? '',
      newLeaseEndDate: (j['newLeaseEndDate'] as String?) ?? '',
      offerUrl: offerUrl,
    );
  }
}

/// Open renewal offers and signing requests for the homes currently in scope.
/// Failed requests for any account are treated as empty lists so the home screen stays clean.
final leaseLinksProvider =
    FutureProvider.autoDispose<
      ({List<TenantRenewalOffer> offers, List<TenantSigningItem> signing})
    >((ref) async {
      final all = await ref.watch(allHomesProvider.future);
      final scope = ref.watch(homeScopeProvider);
      final api = ref.watch(tenantApiProvider);

      final homes = [
        for (final h in all.homes)
          if ((h.status == 'ACTIVE' || h.status == 'NOTICE') &&
              (scope is AllHomes ||
                  (scope is OneHome && scope.tenancyId == h.id)))
            h,
      ];
      final accountIds = {for (final h in homes) h.tenantId};
      if (accountIds.isEmpty) {
        return (
          offers: const <TenantRenewalOffer>[],
          signing: const <TenantSigningItem>[],
        );
      }

      final perAccount = await Future.wait([
        for (final id in accountIds)
          Future.wait([
            api
                .renewalOffers(id)
                .catchError((_) => const <TenantRenewalOffer>[]),
            api
                .signatureRequests(id)
                .catchError((_) => const <TenantSigningItem>[]),
          ]),
      ]);

      final offers = <TenantRenewalOffer>[];
      final signing = <TenantSigningItem>[];
      for (final pair in perAccount) {
        for (final o in pair[0] as List<TenantRenewalOffer>) {
          if (scope is AllHomes ||
              (scope is OneHome && o.tenancyId == scope.tenancyId)) {
            offers.add(o);
          }
        }
        for (final s in pair[1] as List<TenantSigningItem>) {
          if (scope is AllHomes ||
              (scope is OneHome && s.tenancyId == scope.tenancyId)) {
            signing.add(s);
          }
        }
      }
      return (offers: offers, signing: signing);
    });

Future<void> _openUrl(BuildContext context, WidgetRef ref, String url) async {
  final messenger = ScaffoldMessenger.maybeOf(context);
  final open = ref.read(openWebPageProvider);
  final ok = await open(Uri.parse(url));
  if (!ok) {
    messenger?.showSnackBar(
      const SnackBar(content: Text('Couldn’t open the page. Try again.')),
    );
  }
}

/// Offer card shown at the top of the tenant dashboard when a renewal offer is open.
class TenantRenewalOfferCard extends ConsumerWidget {
  const TenantRenewalOfferCard({super.key, required this.offer});

  final TenantRenewalOffer offer;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return SectionCard(
      title: 'Your lease renewal offer',
      children: [
        Text(
          'Unit ${offer.unitNumber} · ${offer.propertyName} · '
          'Renew to ${formatDay(offer.newLeaseEndDate)} · '
          'Reply by ${formatDay(offer.currentLeaseEndDate)}',
          style: const TextStyle(color: HodiColors.inkMuted),
        ),
        const SizedBox(height: 10),
        Align(
          alignment: Alignment.centerLeft,
          child: FilledButton(
            onPressed: () => _openUrl(context, ref, offer.offerUrl),
            child: const Text('Review offer'),
          ),
        ),
      ],
    );
  }
}

/// Signing card shown at the top of the tenant dashboard when a lease or addendum needs signing.
class TenantSigningCard extends ConsumerWidget {
  const TenantSigningCard({super.key, required this.item});

  final TenantSigningItem item;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final title = item.kind == 'ADDENDUM'
        ? 'You have a lease addendum to sign: ${item.title ?? 'Lease Addendum'}'
        : 'You have a lease to sign';
    return SectionCard(
      title: title,
      children: [
        Text(
          'Unit ${item.unitNumber} · ${item.propertyName} · '
          'Sign by ${formatNairobiDay(item.expiresAt)}',
          style: const TextStyle(color: HodiColors.inkMuted),
        ),
        const SizedBox(height: 10),
        Align(
          alignment: Alignment.centerLeft,
          child: FilledButton(
            onPressed: () => _openUrl(context, ref, item.signUrl),
            child: const Text('Review & sign'),
          ),
        ),
      ],
    );
  }
}
