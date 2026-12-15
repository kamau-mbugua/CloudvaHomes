import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_error.dart';
import '../../core/auth/session_controller.dart';
import '../../core/dates.dart';
import '../../core/money.dart';
import '../../core/providers.dart';
import '../../core/widgets/common.dart';
import 'owner_repair_rules.dart';
import 'owner_screens.dart' show selectedOwnerPropertyIdProvider;

String? _s(Object? v) => v is String ? v : null;
int? _centsOrNull(Object? v) => v == null ? null : centsFrom(v);

class OwnerRepairQuoteLine {
  const OwnerRepairQuoteLine({
    required this.description,
    required this.quantity,
    required this.unitAmount,
    required this.amount,
  });

  final String description;
  final String quantity;
  final int unitAmount;
  final int amount;

  factory OwnerRepairQuoteLine.fromJson(Map<String, dynamic> j) =>
      OwnerRepairQuoteLine(
        description: _s(j['description']) ?? '',
        quantity: j['quantity']?.toString() ?? '',
        unitAmount: centsFrom(j['unitAmount']),
        amount: centsFrom(j['amount']),
      );
}

class OwnerRepair {
  const OwnerRepair({
    required this.landlordId,
    required this.landlordName,
    required this.id,
    required this.number,
    required this.jobTitle,
    this.jobDescription,
    required this.propertyId,
    required this.propertyName,
    this.unitId,
    this.unitNumber,
    required this.vendorName,
    required this.agencyName,
    required this.quoteLines,
    this.amount,
    this.decision,
    this.requestedAt,
    this.decidedAt,
    this.decisionNote,
  });

  final String landlordId;
  final String landlordName;
  final String id;
  final String number;
  final String jobTitle;
  final String? jobDescription;
  final String propertyId;
  final String propertyName;
  final String? unitId;
  final String? unitNumber;
  final String vendorName;
  final String agencyName;
  final List<OwnerRepairQuoteLine> quoteLines;
  final int? amount;
  final String? decision;
  final String? requestedAt;
  final String? decidedAt;
  final String? decisionNote;

  factory OwnerRepair.fromJson(
    Map<String, dynamic> j, {
    required String landlordId,
    required String landlordName,
  }) {
    final prop = j['property'] is Map<String, dynamic>
        ? j['property'] as Map<String, dynamic>
        : const <String, dynamic>{};
    final unit = j['unit'] is Map<String, dynamic>
        ? j['unit'] as Map<String, dynamic>
        : null;
    final vendor = j['vendor'] is Map<String, dynamic>
        ? j['vendor'] as Map<String, dynamic>
        : const <String, dynamic>{};
    final agency = j['agency'] is Map<String, dynamic>
        ? j['agency'] as Map<String, dynamic>
        : const <String, dynamic>{};
    return OwnerRepair(
      landlordId: landlordId,
      landlordName: landlordName,
      id: _s(j['id']) ?? '',
      number: _s(j['number']) ?? '',
      jobTitle: _s(j['jobTitle']) ?? '',
      jobDescription: _s(j['jobDescription']),
      propertyId: _s(prop['id']) ?? '',
      propertyName: _s(prop['name']) ?? '',
      unitId: _s(unit?['id']),
      unitNumber: _s(unit?['number']),
      vendorName: _s(vendor['name']) ?? '',
      agencyName: _s(agency['name']) ?? '',
      quoteLines: [
        for (final l in j['quoteLines'] as List? ?? const [])
          if (l is Map<String, dynamic>) OwnerRepairQuoteLine.fromJson(l),
      ],
      amount: _centsOrNull(j['amount']),
      decision: _s(j['decision']),
      requestedAt: _s(j['requestedAt']),
      decidedAt: _s(j['decidedAt']),
      decisionNote: _s(j['decisionNote']),
    );
  }
}

typedef OwnerRepairsData = ({
  List<OwnerRepair> pending,
  List<OwnerRepair> decided,
});

/// Loads PENDING and DECIDED work orders across every landlord in `session.ownerOf`.
final ownerRepairsProvider = FutureProvider.autoDispose<OwnerRepairsData>((
  ref,
) async {
  final owners = ref.watch(
    sessionProvider.select((s) => s.valueOrNull?.ownerOf ?? const []),
  );
  if (owners.isEmpty) {
    return (pending: const <OwnerRepair>[], decided: const <OwnerRepair>[]);
  }
  final api = ref.watch(apiClientProvider);

  Future<List<OwnerRepair>> fetch(
    ({String landlordId, String name, String orgName}) owner,
    String status,
  ) async {
    final res = await api.get(
      '/owner/landlords/${Uri.encodeComponent(owner.landlordId)}/work-orders',
      query: {'status': status},
    );
    return [
      for (final r in res['data'] as List? ?? const [])
        if (r is Map<String, dynamic>)
          OwnerRepair.fromJson(
            r,
            landlordId: owner.landlordId,
            landlordName: owner.name,
          ),
    ];
  }

  final pendingLists = await Future.wait([
    for (final o in owners) fetch(o, 'PENDING'),
  ]);
  final decidedLists = await Future.wait([
    for (final o in owners) fetch(o, 'DECIDED'),
  ]);

  return (
    pending: [for (final list in pendingLists) ...list],
    decided: [for (final list in decidedLists) ...list],
  );
});

/// "Repairs to approve" card on `OwnerOverviewScreen`.
/// Builds from `valueOrNull` so it never vanishes while reloading after an approval or refresh.
class OwnerRepairsCard extends ConsumerWidget {
  const OwnerRepairsCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(ownerRepairsProvider);
    final selectedPropId = ref.watch(selectedOwnerPropertyIdProvider);
    final ownerCount = ref.watch(
      sessionProvider.select((s) => s.valueOrNull?.ownerOf.length ?? 0),
    );
    final multipleLandlords = ownerCount > 1;
    final data = async.valueOrNull;

    if (data == null) {
      if (async.hasError) {
        return Padding(
          padding: const EdgeInsets.only(top: 12),
          child: SectionCard(
            title: 'Repairs to approve',
            children: [
              const Text("Couldn't load repairs to approve."),
              const SizedBox(height: 8),
              OutlinedButton(
                style: OutlinedButton.styleFrom(minimumSize: const Size(0, 36)),
                onPressed: () => ref.invalidate(ownerRepairsProvider),
                child: const Text('Try again'),
              ),
            ],
          ),
        );
      }
      return const SizedBox.shrink();
    }

    final merged = mergeOwnerRepairs<OwnerRepair>(
      pending: data.pending,
      decided: data.decided,
      propertyIdOf: (r) => r.propertyId,
      requestedAtOf: (r) => r.requestedAt,
      decidedAtOf: (r) => r.decidedAt,
      selectedPropertyId: selectedPropId,
    );

    if (merged.waiting.isEmpty && merged.decided.isEmpty) {
      return const SizedBox.shrink();
    }

    final agencyHint = ownerAgencyHint([
      for (final r in merged.waiting) r.agencyName,
      for (final r in merged.decided) r.agencyName,
    ]);
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: SectionCard(
        title: 'Repairs to approve (${merged.waiting.length})',
        children: [
          Text(agencyHint, style: TextStyle(fontSize: 12.5, color: muted)),
          const SizedBox(height: 8),
          if (merged.waiting.isEmpty)
            Text(
              'No repairs waiting for your approval.',
              style: TextStyle(fontSize: 13, color: muted),
            )
          else
            for (final (idx, item) in merged.waiting.indexed) ...[
              if (idx > 0) const Divider(height: 12),
              InkWell(
                borderRadius: BorderRadius.circular(8),
                onTap: () => _OwnerRepairSheet.show(context, item: item),
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 6),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Expanded(
                            child: Text(
                              '${item.number} · ${item.jobTitle}',
                              style: const TextStyle(
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                          if (item.amount != null) ...[
                            const SizedBox(width: 8),
                            Text(
                              formatKes(item.amount!),
                              style: const TextStyle(
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ],
                        ],
                      ),
                      const SizedBox(height: 2),
                      Text(
                        [
                          ownerRepairLocation(
                            propertyName: item.propertyName,
                            unitNumber: item.unitNumber,
                          ),
                          'Vendor: ${item.vendorName}',
                          if (item.requestedAt != null &&
                              item.requestedAt!.isNotEmpty)
                            'Asked ${formatTimestamp(item.requestedAt)}',
                        ].join(' · '),
                        style: TextStyle(fontSize: 12, color: muted),
                      ),
                      if (multipleLandlords &&
                          item.landlordName.isNotEmpty) ...[
                        const SizedBox(height: 2),
                        Text(
                          'For ${item.landlordName}',
                          style: TextStyle(fontSize: 12, color: muted),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
            ],
          if (merged.decided.isNotEmpty) ...[
            const SizedBox(height: 14),
            Text(
              'Recent decisions',
              style: Theme.of(
                context,
              ).textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 6),
            for (final (idx, item) in merged.decided.indexed) ...[
              if (idx > 0) const Divider(height: 12),
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(
                          child: Text(
                            '${item.number} · ${item.jobTitle}',
                            style: const TextStyle(fontWeight: FontWeight.w600),
                          ),
                        ),
                        const SizedBox(width: 8),
                        StatusChip(
                          item.decision == 'APPROVED' ? 'Approved' : 'Declined',
                          tone: item.decision == 'APPROVED'
                              ? Tone.good
                              : Tone.bad,
                        ),
                      ],
                    ),
                    const SizedBox(height: 2),
                    Text(
                      [
                        ownerRepairLocation(
                          propertyName: item.propertyName,
                          unitNumber: item.unitNumber,
                        ),
                        item.vendorName,
                        if (item.amount != null) formatKes(item.amount!),
                        if (item.decidedAt != null &&
                            item.decidedAt!.isNotEmpty)
                          formatTimestamp(item.decidedAt),
                      ].join(' · '),
                      style: TextStyle(fontSize: 12, color: muted),
                    ),
                    if (multipleLandlords && item.landlordName.isNotEmpty) ...[
                      const SizedBox(height: 2),
                      Text(
                        'For ${item.landlordName}',
                        style: TextStyle(fontSize: 12, color: muted),
                      ),
                    ],
                    if (item.decisionNote != null &&
                        item.decisionNote!.isNotEmpty) ...[
                      const SizedBox(height: 4),
                      Text(
                        item.decisionNote!,
                        style: const TextStyle(fontSize: 12.5),
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ],
        ],
      ),
    );
  }
}

class _OwnerRepairSheet extends ConsumerStatefulWidget {
  const _OwnerRepairSheet({required this.item});

  final OwnerRepair item;

  static Future<void> show(BuildContext context, {required OwnerRepair item}) =>
      showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        useSafeArea: true,
        showDragHandle: true,
        builder: (_) => _OwnerRepairSheet(item: item),
      );

  @override
  ConsumerState<_OwnerRepairSheet> createState() => _OwnerRepairSheetState();
}

class _OwnerRepairSheetState extends ConsumerState<_OwnerRepairSheet> {
  final _note = TextEditingController();
  bool _decliningMode = false;
  String? _busyAction; // 'approve' | 'decline'
  String? _error;

  bool get _busy => _busyAction != null;

  @override
  void initState() {
    super.initState();
    _note.addListener(() {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _note.dispose();
    super.dispose();
  }

  Future<void> _submit({required bool approve}) async {
    if (_busy) return;
    if (!approve && _note.text.trim().isEmpty) return;
    setState(() {
      _busyAction = approve ? 'approve' : 'decline';
      _error = null;
    });
    // Taken before the request: the sheet can be swiped away while it runs.
    final messenger = ScaffoldMessenger.maybeOf(context);
    final container = ProviderScope.containerOf(context, listen: false);
    final item = widget.item;
    final path =
        '/owner/landlords/${Uri.encodeComponent(item.landlordId)}/work-orders/${Uri.encodeComponent(item.id)}/${approve ? 'approve' : 'decline'}';
    try {
      await ref
          .read(apiClientProvider)
          .post(path, body: ownerDecisionBody(_note.text));
      container.invalidate(ownerRepairsProvider);
      if (mounted) Navigator.of(context).pop();
      final msg = approve
          ? 'Approved ${item.number}. ${item.agencyName} will tell the vendor.'
          : 'Declined ${item.number}. ${item.agencyName} has been notified.';
      messenger?.hideCurrentSnackBar();
      messenger?.showSnackBar(SnackBar(content: Text(msg)));
    } on ApiError catch (e) {
      if (e.status == 404 || e.status == 409) {
        container.invalidate(ownerRepairsProvider);
      }
      if (mounted) setState(() => _error = messageOf(e));
    } catch (e) {
      if (mounted) setState(() => _error = messageOf(e));
    } finally {
      if (mounted) setState(() => _busyAction = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final item = widget.item;
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final canConfirmDecline = !_busy && _note.text.trim().isNotEmpty;

    return Padding(
      padding: EdgeInsets.fromLTRB(
        20,
        4,
        20,
        MediaQuery.viewInsetsOf(context).bottom + 24,
      ),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              '${item.number} · ${item.jobTitle}',
              style: Theme.of(context).textTheme.titleLarge,
            ),
            if (item.amount != null) ...[
              const SizedBox(height: 6),
              Text(
                formatKes(item.amount!),
                style: Theme.of(
                  context,
                ).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
              ),
            ],
            const SizedBox(height: 6),
            Text(
              '${ownerRepairLocation(propertyName: item.propertyName, unitNumber: item.unitNumber)} · Vendor: ${item.vendorName}',
              style: TextStyle(fontSize: 13, color: muted),
            ),
            if (item.jobDescription != null &&
                item.jobDescription!.isNotEmpty) ...[
              const SizedBox(height: 10),
              Text(item.jobDescription!),
            ],
            if (item.quoteLines.isNotEmpty) ...[
              const SizedBox(height: 12),
              for (final line in item.quoteLines) ...[
                Padding(
                  padding: const EdgeInsets.only(bottom: 4),
                  child: Text(
                    '${line.description} · ${line.quantity} × ${formatKes(line.unitAmount)} = ${formatKes(line.amount)}',
                    style: const TextStyle(fontSize: 13),
                  ),
                ),
              ],
            ],
            const SizedBox(height: 14),
            TextField(
              key: const Key('owner-repair-note'),
              controller: _note,
              enabled: !_busy,
              maxLines: 3,
              maxLength: ownerMaxNoteLength,
              decoration: InputDecoration(
                labelText: _decliningMode
                    ? 'Reason for declining (required)'
                    : 'Note (optional)',
                hintText: _decliningMode
                    ? 'Tell the agency why you are declining…'
                    : 'Optional note for the agency…',
              ),
            ),
            if (_error != null) ...[
              const SizedBox(height: 10),
              ErrorBox(_error!),
            ],
            const SizedBox(height: 14),
            if (!_decliningMode)
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton(
                      onPressed: _busy
                          ? null
                          : () => setState(() {
                              _decliningMode = true;
                              _error = null;
                            }),
                      child: const Text('Decline'),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: FilledButton(
                      onPressed: _busy ? null : () => _submit(approve: true),
                      child: Text(
                        _busyAction == 'approve' ? 'Approving…' : 'Approve',
                      ),
                    ),
                  ),
                ],
              )
            else
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton(
                      onPressed: _busy
                          ? null
                          : () => setState(() {
                              _decliningMode = false;
                              _error = null;
                            }),
                      child: const Text('Cancel'),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: FilledButton(
                      onPressed: canConfirmDecline
                          ? () => _submit(approve: false)
                          : null,
                      child: Text(
                        _busyAction == 'decline'
                            ? 'Declining…'
                            : 'Confirm decline',
                      ),
                    ),
                  ),
                ],
              ),
          ],
        ),
      ),
    );
  }
}
