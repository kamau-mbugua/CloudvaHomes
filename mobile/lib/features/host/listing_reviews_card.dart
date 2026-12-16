import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/api/api_error.dart';
import '../../core/auth/session_controller.dart';
import '../../core/dates.dart';
import '../../core/theme.dart';
import '../../core/widgets/common.dart';
import 'detail_ui.dart';
import 'host_reviews_api.dart';
import 'review_rules.dart';

/// Guest reviews card shown at the bottom of [ListingEditorScreen] for existing listings.
class ListingReviewsCard extends ConsumerWidget {
  const ListingReviewsCard({super.key, required this.listingId});

  final String listingId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final session = ref.watch(sessionProvider).valueOrNull;
    final canUpdate = session?.can('listings:update') ?? false;
    final reviewsAsync = ref.watch(hostListingReviewsProvider(listingId));
    final data = reviewsAsync.valueOrNull;

    if (data == null) {
      if (reviewsAsync.hasError) {
        return DetailCard(
          title: 'Reviews',
          gap: 10,
          children: [
            const Text(
              "Couldn't load reviews.",
              style: TextStyle(color: HodiColors.inkMuted),
            ),
            Align(
              alignment: Alignment.centerLeft,
              child: OutlinedButton(
                onPressed: () =>
                    ref.invalidate(hostListingReviewsProvider(listingId)),
                child: const Text('Try again'),
              ),
            ),
          ],
        );
      }
      return const DetailCard(
        title: 'Reviews',
        gap: 10,
        children: [
          Center(
            child: Padding(
              padding: EdgeInsets.symmetric(vertical: 12),
              child: KodiHubSpinner(),
            ),
          ),
        ],
      );
    }

    return DetailCard(
      title: 'Reviews',
      gap: 12,
      children: [
        Text(
          reviewSummary(data.count, data.average),
          style: const TextStyle(
            fontSize: 13,
            fontWeight: FontWeight.w600,
            color: HodiColors.inkMuted,
          ),
        ),
        for (final review in data.items)
          _ReviewItem(
            listingId: listingId,
            review: review,
            canUpdate: canUpdate,
          ),
      ],
    );
  }
}

class _ReviewItem extends StatelessWidget {
  const _ReviewItem({
    required this.listingId,
    required this.review,
    required this.canUpdate,
  });

  final String listingId;
  final HostListingReview review;
  final bool canUpdate;

  @override
  Widget build(BuildContext context) {
    final removed = review.moderationState == 'REMOVED';
    final hasReply = review.hostReply?.trim().isNotEmpty ?? false;
    final modLine = reviewModerationLine(
      state: review.moderationState,
      reportedAt: review.reportedAt,
      reportReason: review.reportReason,
      decisionNote: review.decisionNote,
    );
    final monthLabel = formatPeriod(review.month);

    final content = Container(
      padding: const EdgeInsets.only(top: 12),
      decoration: BoxDecoration(
        border: Border(
          top: BorderSide(color: Theme.of(context).colorScheme.outlineVariant),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Wrap(
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: 4,
            children: [
              Text(
                '${review.guestFirstName} · $monthLabel ·',
                style: const TextStyle(fontWeight: FontWeight.w600),
              ),
              InkWell(
                onTap: () => context.push('/host/bookings/${review.bookingId}'),
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 2),
                  child: Text(
                    review.bookingCode,
                    style: const TextStyle(
                      fontFamily: 'monospace',
                      fontWeight: FontWeight.w600,
                      color: HodiColors.navy,
                      decoration: TextDecoration.underline,
                    ),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 4),
          Text(
            '★ ${review.overall.toStringAsFixed(1)}',
            style: const TextStyle(fontWeight: FontWeight.w700),
          ),
          const SizedBox(height: 2),
          Text(
            'Cleanliness ${review.cleanliness}/5 · '
            'Accuracy ${review.accuracy}/5 · '
            'Location ${review.location}/5 · '
            'Value ${review.value}/5',
            style: const TextStyle(fontSize: 12.5, color: HodiColors.inkMuted),
          ),
          if (review.comment?.trim().isNotEmpty ?? false) ...[
            const SizedBox(height: 6),
            Text(review.comment!.trim()),
          ],
          if (modLine != null) ...[
            const SizedBox(height: 6),
            Text(
              modLine,
              style: const TextStyle(
                fontSize: 12.5,
                fontStyle: FontStyle.italic,
                color: HodiColors.inkMuted,
              ),
            ),
          ],
          if (hasReply) ...[
            const SizedBox(height: 8),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: HodiColors.paper2,
                borderRadius: BorderRadius.circular(10),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'Your reply',
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w600,
                      color: HodiColors.inkMuted,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(review.hostReply!.trim()),
                ],
              ),
            ),
          ],
          if (canUpdate && !removed) ...[
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                OutlinedButton(
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(0, 36),
                    padding: const EdgeInsets.symmetric(horizontal: 12),
                    visualDensity: VisualDensity.compact,
                  ),
                  onPressed: () => _openReplySheet(context),
                  child: Text(hasReply ? 'Edit reply' : 'Reply'),
                ),
                if (review.moderationState == 'NONE')
                  OutlinedButton(
                    style: OutlinedButton.styleFrom(
                      minimumSize: const Size(0, 36),
                      padding: const EdgeInsets.symmetric(horizontal: 12),
                      visualDensity: VisualDensity.compact,
                    ),
                    onPressed: () => _openReportSheet(context),
                    child: const Text('Report to KodiHQ'),
                  ),
              ],
            ),
          ],
        ],
      ),
    );

    return removed ? Opacity(opacity: 0.55, child: content) : content;
  }

  Future<void> _openReplySheet(BuildContext context) =>
      showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        showDragHandle: true,
        builder: (_) => _ReplyReviewSheet(
          listingId: listingId,
          reviewId: review.id,
          initialText: review.hostReply ?? '',
        ),
      );

  Future<void> _openReportSheet(BuildContext context) =>
      showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        showDragHandle: true,
        builder: (_) =>
            _ReportReviewSheet(listingId: listingId, reviewId: review.id),
      );
}

class _ReplyReviewSheet extends ConsumerStatefulWidget {
  const _ReplyReviewSheet({
    required this.listingId,
    required this.reviewId,
    required this.initialText,
  });

  final String listingId;
  final String reviewId;
  final String initialText;

  @override
  ConsumerState<_ReplyReviewSheet> createState() => _ReplyReviewSheetState();
}

class _ReplyReviewSheetState extends ConsumerState<_ReplyReviewSheet> {
  late final _ctrl = TextEditingController(text: widget.initialText);
  bool _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _ctrl.addListener(() {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final text = _ctrl.text;
    if (text.trim().isEmpty) return;

    // Capture before the request so reload + SnackBar still run if the sheet is swiped away.
    final container = ProviderScope.containerOf(context, listen: false);
    final messenger = ScaffoldMessenger.maybeOf(context);
    final api = ref.read(hostReviewsApiProvider);

    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await api.replyToReview(widget.reviewId, text);
      container.invalidate(hostListingReviewsProvider(widget.listingId));
      messenger?.showSnackBar(const SnackBar(content: Text('Reply saved.')));
      if (mounted) Navigator.of(context).pop();
    } catch (e) {
      if (e is ApiError && (e.status == 404 || e.status == 409)) {
        container.invalidate(hostListingReviewsProvider(widget.listingId));
      }
      if (mounted) {
        setState(() {
          _saving = false;
          _error = messageOf(e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final canSave = !_saving && _ctrl.text.trim().isNotEmpty;
    return Padding(
      padding: EdgeInsets.fromLTRB(
        20,
        4,
        20,
        MediaQuery.viewInsetsOf(context).bottom + 24,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            widget.initialText.trim().isEmpty ? 'Reply' : 'Edit reply',
            style: Theme.of(context).textTheme.titleMedium,
          ),
          const SizedBox(height: 12),
          TextField(
            key: const Key('review-reply-input'),
            controller: _ctrl,
            enabled: !_saving,
            maxLength: 1000,
            maxLines: 4,
            decoration: const InputDecoration(
              hintText: 'Write a public reply to this review…',
            ),
          ),
          if (_error != null) ...[
            const SizedBox(height: 8),
            Text(
              _error!,
              style: TextStyle(
                color: Theme.of(context).colorScheme.error,
                fontSize: 13,
              ),
            ),
          ],
          const SizedBox(height: 12),
          Row(
            children: [
              Expanded(
                child: OutlinedButton(
                  onPressed: _saving ? null : () => Navigator.of(context).pop(),
                  child: const Text('Cancel'),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: FilledButton(
                  onPressed: canSave ? _save : null,
                  child: Text(_saving ? 'Saving…' : 'Save reply'),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _ReportReviewSheet extends ConsumerStatefulWidget {
  const _ReportReviewSheet({required this.listingId, required this.reviewId});

  final String listingId;
  final String reviewId;

  @override
  ConsumerState<_ReportReviewSheet> createState() => _ReportReviewSheetState();
}

class _ReportReviewSheetState extends ConsumerState<_ReportReviewSheet> {
  String _reason = reviewReportReasons.first.value;
  final _noteCtrl = TextEditingController();
  bool _sending = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _noteCtrl.addListener(() {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _noteCtrl.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    if (reportNoteRequired(_reason) && _noteCtrl.text.trim().isEmpty) return;

    // Capture before the request so reload + SnackBar still run if the sheet is swiped away.
    final container = ProviderScope.containerOf(context, listen: false);
    final messenger = ScaffoldMessenger.maybeOf(context);
    final api = ref.read(hostReviewsApiProvider);

    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      await api.reportReview(
        widget.reviewId,
        reason: _reason,
        note: _noteCtrl.text,
      );
      container.invalidate(hostListingReviewsProvider(widget.listingId));
      messenger?.showSnackBar(
        const SnackBar(content: Text('Reported to KodiHQ.')),
      );
      if (mounted) Navigator.of(context).pop();
    } catch (e) {
      if (e is ApiError && (e.status == 404 || e.status == 409)) {
        container.invalidate(hostListingReviewsProvider(widget.listingId));
      }
      if (mounted) {
        setState(() {
          _sending = false;
          _error = messageOf(e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final noteNeeded = reportNoteRequired(_reason);
    final canSend =
        !_sending && (!noteNeeded || _noteCtrl.text.trim().isNotEmpty);
    return SingleChildScrollView(
      padding: EdgeInsets.fromLTRB(
        20,
        4,
        20,
        MediaQuery.viewInsetsOf(context).bottom + 24,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            'Report to KodiHQ',
            style: Theme.of(context).textTheme.titleMedium,
          ),
          const SizedBox(height: 6),
          const Text(
            'KodiHQ will check it against the booking site rules. '
            'Reviews are only removed when they break them.',
            style: TextStyle(fontSize: 13, color: HodiColors.inkMuted),
          ),
          const SizedBox(height: 8),
          RadioGroup<String>(
            groupValue: _reason,
            onChanged: (v) {
              if (_sending || v == null) return;
              setState(() => _reason = v);
            },
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                for (final r in reviewReportReasons)
                  RadioListTile<String>(
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    value: r.value,
                    enabled: !_sending,
                    title: Text(r.label),
                  ),
              ],
            ),
          ),
          const SizedBox(height: 8),
          TextField(
            key: const Key('review-report-note'),
            controller: _noteCtrl,
            enabled: !_sending,
            maxLength: 500,
            maxLines: 3,
            decoration: InputDecoration(
              hintText: noteNeeded
                  ? 'Explain why you are reporting this review (required)…'
                  : 'Optional note for KodiHQ…',
            ),
          ),
          if (_error != null) ...[
            const SizedBox(height: 8),
            Text(
              _error!,
              style: TextStyle(
                color: Theme.of(context).colorScheme.error,
                fontSize: 13,
              ),
            ),
          ],
          const SizedBox(height: 12),
          Row(
            children: [
              Expanded(
                child: OutlinedButton(
                  onPressed: _sending
                      ? null
                      : () => Navigator.of(context).pop(),
                  child: const Text('Cancel'),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: FilledButton(
                  onPressed: canSend ? _send : null,
                  child: Text(_sending ? 'Sending…' : 'Send report'),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
