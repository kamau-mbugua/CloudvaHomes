import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_client.dart';
import '../../core/api/api_error.dart';
import '../../core/providers.dart';
import '../../core/theme.dart';
import '../../core/widgets/common.dart';
import 'detail_ui.dart' show DetailCard;
import 'host_models.dart' show SeasonRule, SpecialPrice, hostMinorToInt;
import 'setup_rules.dart';

String? _nonEmpty(Object? v) {
  final s = (v as String?)?.trim();
  return (s != null && s.isNotEmpty) ? s : null;
}

/// An external calendar feed imported into a listing (`GET /host/listings/:id/calendar-feeds`).
class CalendarFeed {
  const CalendarFeed({
    required this.id,
    required this.channel,
    this.label,
    required this.urlHost,
    this.lastSyncAt,
    this.lastError,
    this.failingSince,
    this.pausedAt,
    this.eventCount = 0,
  });

  final String id;
  final String channel;
  final String? label;
  final String urlHost;
  final String? lastSyncAt;
  final String? lastError;
  final String? failingSince;
  final String? pausedAt;
  final int eventCount;

  factory CalendarFeed.fromJson(Map<String, dynamic> j) => CalendarFeed(
    id: (j['id'] as String?) ?? '',
    channel: (j['channel'] as String?) ?? '',
    label: _nonEmpty(j['label']),
    urlHost: (j['urlHost'] as String?) ?? '',
    lastSyncAt: _nonEmpty(j['lastSyncAt']),
    lastError: _nonEmpty(j['lastError']),
    failingSince: _nonEmpty(j['failingSince']),
    pausedAt: _nonEmpty(j['pausedAt']),
    eventCount: (j['eventCount'] as num?)?.toInt() ?? 0,
  );
}

/// A host promo code (`GET /host/promo-codes`).
class PromoCode {
  const PromoCode({
    required this.id,
    required this.code,
    required this.kind,
    this.percentBps,
    this.amountOff,
    this.listingTitle,
    this.validFrom,
    this.validTo,
    this.minNights,
    this.maxUses,
    this.active = true,
    this.usesInHand = 0,
  });

  final String id;
  final String code;
  final String kind;
  final int? percentBps;
  final int? amountOff;
  final String? listingTitle;
  final String? validFrom;
  final String? validTo;
  final int? minNights;
  final int? maxUses;
  final bool active;
  final int usesInHand;

  factory PromoCode.fromJson(Map<String, dynamic> j) => PromoCode(
    id: (j['id'] as String?) ?? '',
    code: (j['code'] as String?) ?? '',
    kind: (j['kind'] as String?) ?? '',
    percentBps: (j['percentBps'] as num?)?.toInt(),
    amountOff: j['amountOff'] == null ? null : hostMinorToInt(j['amountOff']),
    listingTitle: _nonEmpty(j['listingTitle']),
    validFrom: _nonEmpty(j['validFrom']),
    validTo: _nonEmpty(j['validTo']),
    minNights: (j['minNights'] as num?)?.toInt(),
    maxUses: (j['maxUses'] as num?)?.toInt(),
    active: j['active'] is bool ? j['active'] as bool : true,
    usesInHand: (j['usesInHand'] as num?)?.toInt() ?? 0,
  );
}

/// Live-only client for listing calendar links, imported calendar feeds, and promo codes.
class HostSetupApi {
  HostSetupApi(this._api);
  final ApiClient _api;

  Future<String> calendarLink(String listingId) async {
    final res = await _api.get('/host/listings/$listingId/ical');
    final data = res['data'] as Map<String, dynamic>? ?? const {};
    return (data['url'] as String?) ?? '';
  }

  Future<List<CalendarFeed>> calendarFeeds(String listingId) async {
    final res = await _api.get('/host/listings/$listingId/calendar-feeds');
    return [
      for (final raw in (res['data'] as List? ?? const []))
        if (raw is Map<String, dynamic>) CalendarFeed.fromJson(raw),
    ];
  }

  /// Triggers an immediate sync. The server answers 200 with `{ feed, sync: { ok, error } }`
  /// even when fetching the remote calendar failed.
  Future<({bool ok, String? error})> syncFeed(String feedId) async {
    final res = await _api.post(
      '/host/calendar-feeds/$feedId/sync',
      body: const <String, Object?>{},
    );
    final data = res['data'] as Map<String, dynamic>? ?? const {};
    final sync = data['sync'] as Map<String, dynamic>?;
    if (sync == null) return (ok: true, error: null);
    return (ok: sync['ok'] == true, error: _nonEmpty(sync['error']));
  }

  Future<List<PromoCode>> promoCodes() async {
    final res = await _api.get('/host/promo-codes');
    return [
      for (final raw in (res['data'] as List? ?? const []))
        if (raw is Map<String, dynamic>) PromoCode.fromJson(raw),
    ];
  }
}

final hostSetupApiProvider = Provider<HostSetupApi>(
  (ref) => HostSetupApi(ref.watch(apiClientProvider)),
);

final calendarLinkProvider = FutureProvider.autoDispose.family<String, String>(
  (ref, listingId) => ref.watch(hostSetupApiProvider).calendarLink(listingId),
);

final calendarFeedsProvider = FutureProvider.autoDispose
    .family<List<CalendarFeed>, String>(
      (ref, listingId) =>
          ref.watch(hostSetupApiProvider).calendarFeeds(listingId),
    );

final promoCodesProvider = FutureProvider.autoDispose<List<PromoCode>>(
  (ref) => ref.watch(hostSetupApiProvider).promoCodes(),
);

// ───────────────────────────────────────────── listing cards

/// Export iCal link card on [ListingEditorScreen] (shown with `listings:update`).
class CalendarLinkCard extends ConsumerWidget {
  const CalendarLinkCard({super.key, required this.listingId});

  final String listingId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final linkAsync = ref.watch(calendarLinkProvider(listingId));
    final url = linkAsync.valueOrNull;

    return DetailCard(
      title: 'Calendar link (Airbnb, Booking.com)',
      gap: 10,
      children: [
        const Text(
          'Paste this link where those sites ask to import a calendar. Nights booked or '
          'blocked here are then blocked there too. It shares dates only, never guest details.',
          style: TextStyle(fontSize: 13, color: HodiColors.inkMuted),
        ),
        if (url == null && linkAsync.hasError) ...[
          Text(
            messageOf(linkAsync.error!),
            style: const TextStyle(color: HodiColors.inkMuted),
          ),
          Align(
            alignment: Alignment.centerLeft,
            child: OutlinedButton(
              onPressed: () => ref.invalidate(calendarLinkProvider(listingId)),
              child: const Text('Retry'),
            ),
          ),
        ] else ...[
          if (url != null)
            SelectableText(
              url,
              style: const TextStyle(fontFamily: 'monospace', fontSize: 12.5),
            )
          else
            const Text(
              'Loading…',
              style: TextStyle(color: HodiColors.inkMuted),
            ),
          Align(
            alignment: Alignment.centerLeft,
            child: OutlinedButton(
              onPressed: url == null
                  ? null
                  : () async {
                      await Clipboard.setData(ClipboardData(text: url));
                      if (context.mounted) {
                        showMessage(context, 'Calendar link copied.');
                      }
                    },
              child: const Text('Copy link'),
            ),
          ),
        ],
        const Text(
          'To make a new link, use KodiHQ on the web.',
          style: TextStyle(fontSize: 12, color: HodiColors.inkMuted),
        ),
      ],
    );
  }
}

/// Imported external calendars card on [ListingEditorScreen] (shown with `listings:view`).
class CalendarFeedsCard extends ConsumerStatefulWidget {
  const CalendarFeedsCard({
    super.key,
    required this.listingId,
    required this.canUpdate,
  });

  final String listingId;
  final bool canUpdate;

  @override
  ConsumerState<CalendarFeedsCard> createState() => _CalendarFeedsCardState();
}

class _CalendarFeedsCardState extends ConsumerState<CalendarFeedsCard> {
  String? _syncingFeedId;

  Future<void> _syncNow(CalendarFeed feed) async {
    if (_syncingFeedId != null) return;
    // Capture before sending so reload and message still run if the user leaves the screen.
    final container = ProviderScope.containerOf(context, listen: false);
    final messenger = ScaffoldMessenger.maybeOf(context);
    final api = ref.read(hostSetupApiProvider);

    setState(() => _syncingFeedId = feed.id);
    try {
      final outcome = await api.syncFeed(feed.id);
      final msg = outcome.ok
          ? 'Calendar synced.'
          : outcome.error != null
          ? "Couldn't sync: ${outcome.error}"
          : "Couldn't sync this calendar.";
      messenger
        ?..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(msg)));
      container.invalidate(calendarFeedsProvider(widget.listingId));
    } catch (e) {
      messenger
        ?..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(messageOf(e))));
      container.invalidate(calendarFeedsProvider(widget.listingId));
    } finally {
      if (mounted) setState(() => _syncingFeedId = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final feedsAsync = ref.watch(calendarFeedsProvider(widget.listingId));
    final feeds = feedsAsync.valueOrNull;
    // Only read the export link when the user has listings:update (the server requires it).
    final exportLink = widget.canUpdate
        ? ref.watch(calendarLinkProvider(widget.listingId)).valueOrNull
        : null;

    return DetailCard(
      title: 'Calendars from other sites',
      gap: 10,
      children: [
        const Text(
          'KodiHQ checks these every 15 minutes and blocks their dates here.',
          style: TextStyle(fontSize: 13, color: HodiColors.inkMuted),
        ),
        if (feeds == null)
          if (feedsAsync.hasError) ...[
            Text(
              messageOf(feedsAsync.error!),
              style: const TextStyle(color: HodiColors.inkMuted),
            ),
            Align(
              alignment: Alignment.centerLeft,
              child: OutlinedButton(
                onPressed: () =>
                    ref.invalidate(calendarFeedsProvider(widget.listingId)),
                child: const Text('Retry'),
              ),
            ),
          ] else
            const Center(
              child: Padding(
                padding: EdgeInsets.symmetric(vertical: 12),
                child: CircularProgressIndicator(),
              ),
            )
        else if (feeds.isEmpty)
          const Text(
            'No calendars from other sites yet.',
            style: TextStyle(color: HodiColors.inkMuted),
          )
        else
          for (var i = 0; i < feeds.length; i++)
            _feedRow(
              context,
              feeds[i],
              exportLink: exportLink,
              topBorder: i > 0,
            ),
        const Text(
          'Add, change or remove calendars on KodiHQ on the web.',
          style: TextStyle(fontSize: 12, color: HodiColors.inkMuted),
        ),
      ],
    );
  }

  Widget _feedRow(
    BuildContext context,
    CalendarFeed feed, {
    required String? exportLink,
    required bool topBorder,
  }) {
    final channelLabel = calendarChannelLabel(feed.channel);
    final errLine = feedErrorLine(feed);
    final errColor = Theme.of(context).colorScheme.error;
    final isSyncingThis = _syncingFeedId == feed.id;

    return Container(
      padding: EdgeInsets.only(top: topBorder ? 10 : 0, bottom: 6),
      decoration: topBorder
          ? BoxDecoration(
              border: Border(
                top: BorderSide(
                  color: Theme.of(context).colorScheme.outlineVariant,
                ),
              ),
            )
          : null,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text.rich(
            TextSpan(
              children: [
                TextSpan(
                  text: feed.label != null
                      ? '$channelLabel — ${feed.label}'
                      : channelLabel,
                  style: const TextStyle(fontWeight: FontWeight.w600),
                ),
                if (feed.urlHost.isNotEmpty)
                  TextSpan(
                    text: ' (${feed.urlHost})',
                    style: const TextStyle(color: HodiColors.inkMuted),
                  ),
              ],
            ),
          ),
          const SizedBox(height: 3),
          Text(
            feedSyncLine(feed),
            style: const TextStyle(fontSize: 13, color: HodiColors.inkMuted),
          ),
          if (errLine != null) ...[
            const SizedBox(height: 4),
            Text(errLine, style: TextStyle(fontSize: 13, color: errColor)),
          ],
          if (feed.pausedAt != null) ...[
            const SizedBox(height: 4),
            Text(
              'KodiHQ stopped checking this calendar after 7 days of errors. '
              'Fix the link on the web, or tap Sync now to try again.',
              style: TextStyle(fontSize: 13, color: errColor),
            ),
          ],
          if (widget.canUpdate) ...[
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                OutlinedButton(
                  key: Key('feed-sync-${feed.id}'),
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(0, 36),
                    padding: const EdgeInsets.symmetric(horizontal: 12),
                    visualDensity: VisualDensity.compact,
                  ),
                  onPressed: _syncingFeedId != null
                      ? null
                      : () => _syncNow(feed),
                  child: Text(isSyncingThis ? 'Syncing…' : 'Sync now'),
                ),
                if (exportLink != null && exportLink.isNotEmpty)
                  OutlinedButton(
                    style: OutlinedButton.styleFrom(
                      minimumSize: const Size(0, 36),
                      padding: const EdgeInsets.symmetric(horizontal: 12),
                      visualDensity: VisualDensity.compact,
                    ),
                    onPressed: () async {
                      final skipUrl = channelExportUrl(exportLink, feed.id);
                      await Clipboard.setData(ClipboardData(text: skipUrl));
                      if (context.mounted) {
                        showMessage(
                          context,
                          'Calendar link for $channelLabel copied.',
                        );
                      }
                    },
                    child: Text('Copy link for $channelLabel'),
                  ),
              ],
            ),
            if (exportLink != null && exportLink.isNotEmpty) ...[
              const SizedBox(height: 4),
              Text(
                'Paste this into $channelLabel instead of the plain link, so '
                "$channelLabel doesn't get its own bookings back.",
                style: const TextStyle(
                  fontSize: 12,
                  color: HodiColors.inkMuted,
                ),
              ),
            ],
          ],
        ],
      ),
    );
  }
}

/// Read-only special date prices card on [ListingEditorScreen].
class SpecialPricesCard extends StatelessWidget {
  const SpecialPricesCard({super.key, required this.specialPrices});

  final List<SpecialPrice> specialPrices;

  @override
  Widget build(BuildContext context) {
    return DetailCard(
      title: 'Special date prices (${specialPrices.length})',
      gap: 8,
      children: [
        if (specialPrices.isEmpty)
          const Text(
            'No special date prices set.',
            style: TextStyle(color: HodiColors.inkMuted),
          )
        else
          for (final p in specialPrices) Text(specialPriceLine(p)),
        const Text(
          'Change special date prices on KodiHQ on the web.',
          style: TextStyle(fontSize: 12, color: HodiColors.inkMuted),
        ),
      ],
    );
  }
}

/// Read-only yearly seasons card on [ListingEditorScreen].
class SeasonsCard extends StatelessWidget {
  const SeasonsCard({super.key, required this.seasons});

  final List<SeasonRule> seasons;

  @override
  Widget build(BuildContext context) {
    return DetailCard(
      title: 'Seasons (${seasons.length})',
      gap: 8,
      children: [
        if (seasons.isEmpty)
          const Text(
            'No yearly seasons set.',
            style: TextStyle(color: HodiColors.inkMuted),
          )
        else
          for (final s in seasons) Text(formatSeasonSummary(s)),
        const Text(
          'Change seasons on KodiHQ on the web.',
          style: TextStyle(fontSize: 12, color: HodiColors.inkMuted),
        ),
      ],
    );
  }
}

// ───────────────────────────────────────────── promo codes screen

/// Read-only list of host promo codes (`/host/promo-codes`).
class PromoCodesScreen extends ConsumerWidget {
  const PromoCodesScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final promosAsync = ref.watch(promoCodesProvider);

    return Scaffold(
      appBar: const KodiHubAppBar(title: Text('Promo codes')),
      body: RefreshIndicator(
        onRefresh: () async {
          ref.invalidate(promoCodesProvider);
          try {
            await ref.read(promoCodesProvider.future);
          } catch (_) {
            // AsyncBody displays the error with Retry.
          }
        },
        child: AsyncBody(
          value: promosAsync,
          onRetry: () => ref.invalidate(promoCodesProvider),
          data: (codes) => ListView(
            padding: const EdgeInsets.all(16),
            children: [
              if (codes.isEmpty)
                const Padding(
                  padding: EdgeInsets.only(bottom: 12),
                  child: Text(
                    'No promo codes yet. Create a code like KARIBU10 for guests to enter on '
                    'your booking site.',
                    style: TextStyle(color: HodiColors.inkMuted),
                  ),
                )
              else
                for (final p in codes) _promoCard(p),
              const Padding(
                padding: EdgeInsets.only(top: 4),
                child: Text(
                  'Add or change promo codes on KodiHQ on the web.',
                  style: TextStyle(fontSize: 12, color: HodiColors.inkMuted),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _promoCard(PromoCode p) {
    final discountLine = p.minNights != null
        ? '${formatPromoDiscount(p)} · ${p.minNights}+ nights'
        : formatPromoDiscount(p);
    return SectionCard(
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                p.code,
                style: const TextStyle(
                  fontFamily: 'monospace',
                  fontSize: 16,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
            if (!p.active) const StatusChip('Paused', tone: Tone.neutral),
          ],
        ),
        const SizedBox(height: 6),
        Text(discountLine, style: const TextStyle(fontWeight: FontWeight.w600)),
        const SizedBox(height: 4),
        Text(
          p.listingTitle ?? 'All listings',
          style: const TextStyle(fontSize: 13, color: HodiColors.inkMuted),
        ),
        const SizedBox(height: 2),
        Text(
          promoDatesLine(p),
          style: const TextStyle(fontSize: 13, color: HodiColors.inkMuted),
        ),
        const SizedBox(height: 2),
        Text(
          formatPromoUses(p),
          style: const TextStyle(fontSize: 13, color: HodiColors.inkMuted),
        ),
      ],
    );
  }
}
