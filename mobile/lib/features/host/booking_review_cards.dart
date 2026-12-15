import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_error.dart';
import '../../core/theme.dart';
import '../../core/widgets/common.dart';
import 'detail_ui.dart';
import 'host_api.dart';
import 'host_reviews_api.dart';
import 'review_rules.dart';

/// Pre-arrival registration card on [BookingDetailScreen].
///
/// Full ID numbers are held by the parent screen's state in memory only, and ID photo bytes live
/// only inside the full-screen viewer route until it is closed.
class ArrivalDetailsCard extends ConsumerStatefulWidget {
  const ArrivalDetailsCard({
    super.key,
    required this.bookingId,
    required this.registration,
    required this.fullRegistration,
    required this.canUpdateGuests,
    required this.onFullRegistrationLoaded,
  });

  final String bookingId;
  final StaffRegistration? registration;
  final StaffRegistration? fullRegistration;
  final bool canUpdateGuests;
  final ValueChanged<StaffRegistration> onFullRegistrationLoaded;

  @override
  ConsumerState<ArrivalDetailsCard> createState() => _ArrivalDetailsCardState();
}

class _ArrivalDetailsCardState extends ConsumerState<ArrivalDetailsCard> {
  bool _loadingFull = false;
  final Set<String> _loadingPhotos = <String>{};

  Future<void> _showFullIds() async {
    setState(() => _loadingFull = true);
    try {
      final loaded = await ref
          .read(hostReviewsApiProvider)
          .fullRegistration(widget.bookingId);
      if (!mounted) return;
      if (loaded != null) {
        widget.onFullRegistrationLoaded(loaded);
      }
    } catch (e) {
      if (mounted) showMessage(context, messageOf(e));
    } finally {
      if (mounted) setState(() => _loadingFull = false);
    }
  }

  Future<void> _viewPhoto(StaffRegistrationPerson person) async {
    if (_loadingPhotos.contains(person.id)) return;
    setState(() => _loadingPhotos.add(person.id));
    try {
      final bytes = await ref
          .read(hostReviewsApiProvider)
          .registrationPhoto(widget.bookingId, person.id);
      if (!mounted) return;
      await Navigator.of(context).push<void>(
        MaterialPageRoute<void>(
          fullscreenDialog: true,
          builder: (_) => _IdPhotoViewerScreen(
            bytes: bytes,
            title: person.name.isEmpty ? 'ID photo' : person.name,
          ),
        ),
      );
    } catch (e) {
      if (mounted) showMessage(context, messageOf(e));
    } finally {
      if (mounted) {
        setState(() => _loadingPhotos.remove(person.id));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final reg = widget.fullRegistration ?? widget.registration;
    final showingFull = widget.fullRegistration != null;

    return DetailCard(
      title: 'Arrival details',
      gap: 10,
      trailing: (reg != null && widget.canUpdateGuests && !showingFull)
          ? OutlinedButton(
              style: OutlinedButton.styleFrom(
                minimumSize: const Size(0, 34),
                padding: const EdgeInsets.symmetric(horizontal: 10),
                visualDensity: VisualDensity.compact,
              ),
              onPressed: _loadingFull ? null : _showFullIds,
              child: Text(_loadingFull ? 'Loading…' : 'Show ID numbers'),
            )
          : null,
      children: [
        if (reg == null)
          const Text(
            'Not yet filled in.',
            style: TextStyle(color: HodiColors.inkMuted),
          )
        else ...[
          Text(
            registrationSummary(
              completedAt: reg.completedAt,
              arrivalTime: reg.arrivalTime,
              carPlate: reg.carPlate,
            ),
            style: const TextStyle(fontSize: 13, color: HodiColors.inkMuted),
          ),
          for (final p in reg.people) _personRow(p),
        ],
      ],
    );
  }

  Widget _personRow(StaffRegistrationPerson person) {
    final loadingPhoto = _loadingPhotos.contains(person.id);
    return Container(
      padding: const EdgeInsets.only(top: 8),
      decoration: BoxDecoration(
        border: Border(
          top: BorderSide(color: Theme.of(context).colorScheme.outlineVariant),
        ),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  person.name,
                  style: const TextStyle(fontWeight: FontWeight.w600),
                ),
                const SizedBox(height: 2),
                Text(
                  personIdLine(
                    document: person.document,
                    nationality: person.nationality,
                    idNumber: person.idNumber,
                  ),
                  style: const TextStyle(
                    fontSize: 13,
                    color: HodiColors.inkMuted,
                  ),
                ),
              ],
            ),
          ),
          if (widget.canUpdateGuests && person.hasPhoto) ...[
            const SizedBox(width: 8),
            OutlinedButton(
              key: Key('view-photo-${person.id}'),
              style: OutlinedButton.styleFrom(
                minimumSize: const Size(0, 34),
                padding: const EdgeInsets.symmetric(horizontal: 10),
                visualDensity: VisualDensity.compact,
              ),
              onPressed: loadingPhoto ? null : () => _viewPhoto(person),
              child: const Text('View photo'),
            ),
          ],
        ],
      ),
    );
  }
}

class _IdPhotoViewerScreen extends StatelessWidget {
  const _IdPhotoViewerScreen({required this.bytes, required this.title});

  final Uint8List bytes;
  final String title;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        title: Text(title),
        leading: IconButton(
          tooltip: 'Close',
          icon: const Icon(Icons.close),
          onPressed: () => Navigator.of(context).pop(),
        ),
      ),
      body: Center(
        child: InteractiveViewer(
          minScale: 0.5,
          maxScale: 4,
          child: Image.memory(
            bytes,
            fit: BoxFit.contain,
            errorBuilder: (_, _, _) => const Text(
              'Could not display photo.',
              style: TextStyle(color: Colors.white),
            ),
          ),
        ),
      ),
    );
  }
}

/// Private host rating of a guest on [BookingDetailScreen].
class RateGuestCard extends ConsumerStatefulWidget {
  const RateGuestCard({
    super.key,
    required this.bookingId,
    required this.guestId,
    required this.guestName,
    required this.canUpdate,
    required this.onReloadBooking,
  });

  final String bookingId;
  final String guestId;
  final String guestName;
  final bool canUpdate;
  final VoidCallback onReloadBooking;

  @override
  ConsumerState<RateGuestCard> createState() => _RateGuestCardState();
}

class _RateGuestCardState extends ConsumerState<RateGuestCard> {
  final _noteCtrl = TextEditingController();
  GuestRatingData? _savedData;
  String? _syncedKey;
  int? _stars;
  bool _saving = false;
  bool _blocking = false;
  bool _showOffer = false;

  @override
  void dispose() {
    _noteCtrl.dispose();
    super.dispose();
  }

  String _ratingKey(GuestRatingData data) =>
      '${data.rating?.updatedAt ?? 'none'}:${data.rating?.stars ?? ''}';

  void _syncFromData(GuestRatingData data) {
    final key = _ratingKey(data);
    if (_syncedKey == key) return;
    _syncedKey = key;
    _stars = data.rating?.stars;
    _noteCtrl.text = data.rating?.note ?? '';
  }

  Future<void> _save() async {
    final stars = _stars;
    if (stars == null) return;
    setState(() => _saving = true);
    try {
      final saved = await ref
          .read(hostReviewsApiProvider)
          .saveGuestRating(
            widget.bookingId,
            stars: stars,
            note: _noteCtrl.text,
          );
      if (!mounted) return;
      setState(() {
        _savedData = saved;
        _showOffer = saved.suggestDoNotAccept;
        _syncedKey = _ratingKey(saved);
        _stars = saved.rating?.stars;
        _noteCtrl.text = saved.rating?.note ?? '';
      });
      showMessage(context, 'Guest rating saved.');
    } catch (e) {
      if (mounted) showMessage(context, messageOf(e));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _markReviewBeforeBooking() async {
    setState(() => _blocking = true);
    try {
      await ref.read(hostApiProvider).updateGuest(widget.guestId, const {
        'doNotAccept': true,
      });
      if (!mounted) return;
      setState(() => _showOffer = false);
      showMessage(context, '${widget.guestName} marked Review before booking.');
      widget.onReloadBooking();
    } catch (e) {
      if (mounted) showMessage(context, messageOf(e));
    } finally {
      if (mounted) setState(() => _blocking = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(hostGuestRatingProvider(widget.bookingId));
    final data = _savedData ?? async.valueOrNull;
    if (data == null || !data.canRate) return const SizedBox.shrink();

    _syncFromData(data);

    final (warnBg, warnFg) = detailTone('warn');

    return DetailCard(
      title: 'Rate this guest',
      gap: 10,
      children: [
        const Text(
          'Only your team sees this. The guest never does.',
          style: TextStyle(fontSize: 13, color: HodiColors.inkMuted),
        ),
        if (data.earlier != null)
          Text(
            earlierRatingsText(data.earlier!.average, data.earlier!.count),
            style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13),
          ),
        if (widget.canUpdate) ...[
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (var n = 1; n <= 5; n++)
                _stars == n
                    ? FilledButton(
                        style: FilledButton.styleFrom(
                          minimumSize: const Size(0, 36),
                          padding: const EdgeInsets.symmetric(horizontal: 12),
                        ),
                        onPressed: _saving
                            ? null
                            : () => setState(() => _stars = n),
                        child: Text('★ $n'),
                      )
                    : OutlinedButton(
                        style: OutlinedButton.styleFrom(
                          minimumSize: const Size(0, 36),
                          padding: const EdgeInsets.symmetric(horizontal: 12),
                        ),
                        onPressed: _saving
                            ? null
                            : () => setState(() => _stars = n),
                        child: Text('★ $n'),
                      ),
            ],
          ),
          TextField(
            key: const Key('guest-rating-note'),
            controller: _noteCtrl,
            enabled: !_saving,
            maxLength: 1000,
            maxLines: 3,
            decoration: const InputDecoration(
              labelText: 'Note (optional)',
              hintText: 'Private note for your team…',
            ),
          ),
          Align(
            alignment: Alignment.centerLeft,
            child: FilledButton(
              onPressed: (_saving || _stars == null) ? null : _save,
              child: Text(_saving ? 'Saving…' : 'Save'),
            ),
          ),
        ] else if (data.rating != null) ...[
          Text(
            '★ ${data.rating!.stars} / 5',
            style: const TextStyle(fontWeight: FontWeight.w700),
          ),
          if (data.rating!.note?.trim().isNotEmpty ?? false)
            Text(data.rating!.note!.trim()),
          if (data.rating!.ratedByName?.trim().isNotEmpty ?? false)
            Text(
              'Rated by ${data.rating!.ratedByName!.trim()}',
              style: const TextStyle(fontSize: 13, color: HodiColors.inkMuted),
            ),
        ] else
          const Text(
            'No rating recorded yet.',
            style: TextStyle(color: HodiColors.inkMuted),
          ),
        if (_showOffer && widget.canUpdate)
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: warnBg,
              borderRadius: BorderRadius.circular(12),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Mark ${widget.guestName} “Review before booking”? '
                  "Staff won't be able to book them, and their bookings on your site will need your approval.",
                  style: TextStyle(color: warnFg, fontSize: 13),
                ),
                const SizedBox(height: 10),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    FilledButton(
                      onPressed: _blocking ? null : _markReviewBeforeBooking,
                      child: Text(
                        _blocking ? 'Updating…' : 'Mark Review before booking',
                      ),
                    ),
                    OutlinedButton(
                      onPressed: _blocking
                          ? null
                          : () => setState(() => _showOffer = false),
                      child: const Text('Not now'),
                    ),
                  ],
                ),
              ],
            ),
          ),
      ],
    );
  }
}
