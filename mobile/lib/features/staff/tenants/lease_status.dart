import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/api/api_error.dart';
import '../../../core/dates.dart';
import '../../../core/money.dart';
import '../../../core/theme.dart';
import '../../../core/widgets/common.dart';
import '../staff_api.dart';
import '../staff_widgets.dart';

/// A lease or renewal e-signing request shown to staff on [TenantDetailScreen].
class StaffSigningRequest {
  const StaffSigningRequest({
    required this.id,
    required this.kind,
    required this.status,
    required this.sentAt,
    this.viewedAt,
    this.signedAt,
    this.countersignedAt,
    this.declinedAt,
    this.declineReason,
    this.cancelledAt,
    required this.expiresAt,
    this.sentByName,
    this.countersignedByName,
    this.sentTo,
    this.signedName,
  });

  final String id;
  final String kind;
  final String status;
  final String sentAt;
  final String? viewedAt;
  final String? signedAt;
  final String? countersignedAt;
  final String? declinedAt;
  final String? declineReason;
  final String? cancelledAt;
  final String expiresAt;
  final String? sentByName;
  final String? countersignedByName;
  final String? sentTo;
  final String? signedName;

  static String? _nonEmpty(Object? v) {
    final s = (v as String?)?.trim();
    return (s != null && s.isNotEmpty) ? s : null;
  }

  factory StaffSigningRequest.fromJson(Map<String, dynamic> j) {
    final sentBy = j['sentBy'];
    final countersignedBy = j['countersignedBy'];
    final signature = j['signature'];
    return StaffSigningRequest(
      id: (j['id'] as String?) ?? '',
      kind: (j['kind'] as String?) ?? 'LEASE',
      status: (j['status'] as String?) ?? 'SENT',
      sentAt: (j['sentAt'] as String?) ?? '',
      viewedAt: _nonEmpty(j['viewedAt']),
      signedAt: _nonEmpty(j['signedAt']),
      countersignedAt: _nonEmpty(j['countersignedAt']),
      declinedAt: _nonEmpty(j['declinedAt']),
      declineReason: _nonEmpty(j['declineReason']),
      cancelledAt: _nonEmpty(j['cancelledAt']),
      expiresAt: (j['expiresAt'] as String?) ?? '',
      sentByName: sentBy is Map<String, dynamic>
          ? _nonEmpty(sentBy['name'])
          : null,
      countersignedByName: countersignedBy is Map<String, dynamic>
          ? _nonEmpty(countersignedBy['name'])
          : null,
      sentTo: _nonEmpty(j['sentTo']),
      signedName: signature is Map<String, dynamic>
          ? _nonEmpty(signature['typedName'])
          : null,
    );
  }
}

/// A lease renewal offer shown to staff on [TenantDetailScreen].
class StaffRenewalOffer {
  const StaffRenewalOffer({
    required this.id,
    required this.status,
    required this.sentAt,
    required this.newLeaseEndDate,
    this.newRent,
    this.effectivePeriod,
    this.talkRequestedAt,
    this.talkNote,
    this.declinedAt,
    this.declineReason,
    this.signingStatus,
  });

  final String id;
  final String status;
  final String sentAt;
  final String newLeaseEndDate;
  final int? newRent;
  final String? effectivePeriod;
  final String? talkRequestedAt;
  final String? talkNote;
  final String? declinedAt;
  final String? declineReason;
  final String? signingStatus;

  static String? _nonEmpty(Object? v) {
    final s = (v as String?)?.trim();
    return (s != null && s.isNotEmpty) ? s : null;
  }

  factory StaffRenewalOffer.fromJson(Map<String, dynamic> j) {
    final sigReq = j['signatureRequest'];
    return StaffRenewalOffer(
      id: (j['id'] as String?) ?? '',
      status: (j['status'] as String?) ?? 'SENT',
      sentAt: (j['sentAt'] as String?) ?? '',
      newLeaseEndDate: (j['newLeaseEndDate'] as String?) ?? '',
      newRent: j['newRent'] == null ? null : centsFrom(j['newRent']),
      effectivePeriod: _nonEmpty(j['effectivePeriod']),
      talkRequestedAt: _nonEmpty(j['talkRequestedAt']),
      talkNote: _nonEmpty(j['talkNote']),
      declinedAt: _nonEmpty(j['declinedAt']),
      declineReason: _nonEmpty(j['declineReason']),
      signingStatus: sigReq is Map<String, dynamic>
          ? _nonEmpty(sigReq['status'])
          : null,
    );
  }
}

// ───────────────────────────────────────────── pure status & formatting rules

String signingStatusLabel(String status) => switch (status) {
  'SENT' => 'Sent',
  'VIEWED' => 'Opened',
  'SIGNED' => 'Waiting for counter-signature',
  'COMPLETED' => 'Signed',
  'DECLINED' => 'Declined',
  'EXPIRED' => 'Expired',
  'CANCELLED' => 'Cancelled',
  _ => status,
};

Tone signingStatusTone(String status) => switch (status) {
  'COMPLETED' => Tone.good,
  'SIGNED' => Tone.warn,
  'SENT' || 'VIEWED' => Tone.info,
  'DECLINED' => Tone.bad,
  _ => Tone.neutral,
};

String offerStatusLabel(String status) => switch (status) {
  'SENT' => 'Sent',
  'VIEWED' => 'Opened',
  'SIGNING' => 'Accepted, signing',
  'ACCEPTED' => 'Accepted',
  'DECLINED' => 'Declined',
  'WITHDRAWN' => 'Withdrawn',
  'EXPIRED' => 'Expired',
  _ => status,
};

Tone offerStatusTone(String status) => switch (status) {
  'ACCEPTED' => Tone.good,
  'SIGNING' => Tone.warn,
  'SENT' || 'VIEWED' => Tone.info,
  'DECLINED' => Tone.bad,
  _ => Tone.neutral,
};

String signingKindLabel(String kind) => kind == 'RENEWAL' ? 'Renewal' : 'Lease';

String offerRentLine(int? newRent, String? effectivePeriod) {
  if (newRent != null &&
      effectivePeriod != null &&
      effectivePeriod.trim().isNotEmpty) {
    return 'Rent ${formatKes(newRent)} from ${formatPeriod(effectivePeriod)}';
  }
  return 'Rent unchanged';
}

bool isOpenSigning(String status) => status == 'SENT' || status == 'VIEWED';

// ───────────────────────────────────────────── provider & card

final leaseStatusProvider = FutureProvider.autoDispose
    .family<
      ({List<StaffSigningRequest> requests, List<StaffRenewalOffer> offers}),
      String
    >((ref, tenancyId) async {
      final api = ref.watch(staffApiProvider);
      final res = await Future.wait([
        api.signingRequests(tenancyId),
        api.renewalOffers(tenancyId),
      ]);
      return (
        requests: res[0] as List<StaffSigningRequest>,
        offers: res[1] as List<StaffRenewalOffer>,
      );
    });

/// Signing requests and renewal offers for one current tenancy on [TenantDetailScreen].
class LeaseStatusCard extends ConsumerStatefulWidget {
  const LeaseStatusCard({
    super.key,
    required this.tenancyId,
    required this.unitLabel,
  });

  final String tenancyId;
  final String unitLabel;

  @override
  ConsumerState<LeaseStatusCard> createState() => _LeaseStatusCardState();
}

class _LeaseStatusCardState extends ConsumerState<LeaseStatusCard> {
  String? _resendingId;

  Future<void> _resend(StaffSigningRequest req) async {
    if (_resendingId != null) return;
    final container = ProviderScope.containerOf(context, listen: false);
    final messenger = ScaffoldMessenger.maybeOf(context);
    final api = ref.read(staffApiProvider);

    setState(() => _resendingId = req.id);
    try {
      final smsSent = await api.resendSigning(widget.tenancyId, req.id);
      messenger
        ?..hideCurrentSnackBar()
        ..showSnackBar(
          SnackBar(
            content: Text(
              smsSent
                  ? 'Signing link resent by SMS.'
                  : 'Could not send SMS. Try again later.',
            ),
          ),
        );
      container.invalidate(leaseStatusProvider(widget.tenancyId));
    } catch (e) {
      messenger
        ?..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(messageOf(e))));
      container.invalidate(leaseStatusProvider(widget.tenancyId));
    } finally {
      if (mounted) setState(() => _resendingId = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(leaseStatusProvider(widget.tenancyId));
    final canUpdate = can(ref, 'tenancies:update');
    final data = async.valueOrNull;

    if (data == null) {
      if (async.hasError) {
        return SectionCard(
          title: 'Lease, ${widget.unitLabel}',
          children: [
            Text(
              messageOf(async.error!),
              style: const TextStyle(color: HodiColors.inkMuted),
            ),
            const SizedBox(height: 8),
            Align(
              alignment: Alignment.centerLeft,
              child: OutlinedButton(
                onPressed: () =>
                    ref.invalidate(leaseStatusProvider(widget.tenancyId)),
                child: const Text('Retry'),
              ),
            ),
          ],
        );
      }
      return SectionCard(
        title: 'Lease, ${widget.unitLabel}',
        children: const [
          Center(
            child: Padding(
              padding: EdgeInsets.symmetric(vertical: 12),
              child: CircularProgressIndicator(),
            ),
          ),
        ],
      );
    }

    return SectionCard(
      title: 'Lease, ${widget.unitLabel}',
      children: [
        if (data.requests.isEmpty)
          const Text(
            'No signing requests sent for this tenancy yet.',
            style: TextStyle(color: HodiColors.inkMuted),
          )
        else
          for (var i = 0; i < data.requests.length; i++)
            _signingRow(context, data.requests[i], canUpdate, topBorder: i > 0),
        const SizedBox(height: 12),
        if (data.offers.isEmpty)
          const Text(
            'No renewal offers sent for this tenancy yet.',
            style: TextStyle(color: HodiColors.inkMuted),
          )
        else
          for (var i = 0; i < data.offers.length; i++)
            _offerRow(context, data.offers[i], topBorder: true),
      ],
    );
  }

  Widget _signingRow(
    BuildContext context,
    StaffSigningRequest r,
    bool canUpdate, {
    required bool topBorder,
  }) {
    final open = isOpenSigning(r.status);
    final resending = _resendingId == r.id;
    return Container(
      padding: EdgeInsets.only(top: topBorder ? 10 : 0, bottom: 8),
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
          Wrap(
            spacing: 8,
            runSpacing: 4,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              Text(
                '${signingKindLabel(r.kind)} · Sent ${formatTimestamp(r.sentAt)}',
                style: const TextStyle(fontWeight: FontWeight.w600),
              ),
              StatusChip(
                signingStatusLabel(r.status),
                tone: signingStatusTone(r.status),
              ),
            ],
          ),
          if (r.sentTo != null)
            _metaLine('Sent by ${r.sentByName ?? 'Staff'} to ${r.sentTo}'),
          if (open && r.expiresAt.isNotEmpty)
            _metaLine('Expires ${formatTimestamp(r.expiresAt)}'),
          if (r.viewedAt != null)
            _metaLine('Opened ${formatTimestamp(r.viewedAt)}'),
          if (r.signedAt != null)
            _metaLine(
              'Signed by ${r.signedName ?? 'Tenant'} on ${formatTimestamp(r.signedAt)}',
            ),
          if (r.countersignedAt != null)
            _metaLine(
              'Counter-signed by ${r.countersignedByName ?? 'Staff'} on ${formatTimestamp(r.countersignedAt)}',
            ),
          if (r.declinedAt != null)
            _metaLine(
              'Declined ${formatTimestamp(r.declinedAt)}'
              '${r.declineReason != null ? ' — "${r.declineReason}"' : ''}',
            ),
          if (r.status == 'SIGNED' && canUpdate)
            const Padding(
              padding: EdgeInsets.only(top: 4),
              child: Text(
                'Counter-sign this lease on the web.',
                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w500),
              ),
            ),
          if (open && canUpdate)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: OutlinedButton(
                key: Key('resend-signing-${r.id}'),
                onPressed: _resendingId != null ? null : () => _resend(r),
                child: Text(resending ? 'Resending…' : 'Resend SMS'),
              ),
            ),
        ],
      ),
    );
  }

  Widget _offerRow(
    BuildContext context,
    StaffRenewalOffer o, {
    required bool topBorder,
  }) {
    return Container(
      padding: EdgeInsets.only(top: topBorder ? 10 : 0, bottom: 8),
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
          Wrap(
            spacing: 8,
            runSpacing: 4,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              Text(
                'Renewal offer · Sent ${formatTimestamp(o.sentAt)}',
                style: const TextStyle(fontWeight: FontWeight.w600),
              ),
              StatusChip(
                offerStatusLabel(o.status),
                tone: offerStatusTone(o.status),
              ),
            ],
          ),
          _metaLine(
            'New end ${formatDay(o.newLeaseEndDate)} · '
            '${offerRentLine(o.newRent, o.effectivePeriod)}',
          ),
          if (o.talkRequestedAt != null)
            _metaLine(
              'Talk requested ${formatTimestamp(o.talkRequestedAt)}'
              '${o.talkNote != null ? ' — "${o.talkNote}"' : ''}',
            ),
          if (o.status == 'SIGNING' && o.signingStatus != null)
            _metaLine('Signing: ${signingStatusLabel(o.signingStatus!)}'),
          if (o.declinedAt != null)
            _metaLine(
              'Declined ${formatTimestamp(o.declinedAt)}'
              '${o.declineReason != null ? ' — "${o.declineReason}"' : ''}',
            ),
        ],
      ),
    );
  }

  Widget _metaLine(String text) => Padding(
    padding: const EdgeInsets.only(top: 3),
    child: Text(
      text,
      style: const TextStyle(fontSize: 13, color: HodiColors.inkMuted),
    ),
  );
}
