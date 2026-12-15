import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_error.dart';
import '../../core/dates.dart';
import '../../core/theme.dart';
import '../../core/widgets/common.dart';
import '../../core/widgets/paged_list.dart';
import '../staff/more/photo.dart';
import '../staff/staff_widgets.dart';
import 'home_scope.dart';
import 'home_scope_widgets.dart';
import 'repair_rules.dart';
import 'tenant_api.dart';

final _tenantRequestsVersionProvider = StateProvider<int>((ref) => 0);

class TenantRequestsScreen extends ConsumerWidget {
  const TenantRequestsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tenantId = ref.watch(currentTenantIdProvider);
    final api = ref.watch(tenantApiProvider);
    final version = ref.watch(_tenantRequestsVersionProvider);
    final scope = ref.watch(homeScopeProvider);
    final home = scope is OneHome
        ? ref
              .watch(allHomesProvider)
              .valueOrNull
              ?.homes
              .where((h) => h.id == scope.tenancyId)
              .firstOrNull
        : null;
    if (tenantId == null) {
      return ref.watch(sessionProvider).isLoading
          ? const KodiHubPageLoader()
          : const SizedBox.shrink();
    }

    return Scaffold(
      floatingActionButton: FloatingActionButton.extended(
        heroTag: 'fab-tenant-requests',
        icon: const Icon(Icons.build_outlined),
        label: const Text('Report issue'),
        onPressed: () => _CreateTenantRequestSheet.show(context, tenantId),
      ),
      body: PagedList<TenantMaintenanceRequest>(
        resetKey: (tenantId, version, home?.id),
        padding: const EdgeInsets.only(bottom: 88),
        header: Column(
          children: [
            const LedgerScopeHeader(),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
              child: InkWell(
                borderRadius: BorderRadius.circular(20),
                onTap: () => _CreateTenantRequestSheet.show(context, tenantId),
                child: Container(
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: HodiColors.limeSoft,
                    borderRadius: BorderRadius.circular(20),
                    border: Border.all(
                      color: HodiColors.limeText.withValues(alpha: 0.25),
                    ),
                  ),
                  child: Row(
                    children: [
                      Container(
                        width: 44,
                        height: 44,
                        decoration: const BoxDecoration(
                          color: HodiColors.navy,
                          shape: BoxShape.circle,
                        ),
                        child: const Icon(Icons.add, color: Colors.white),
                      ),
                      const SizedBox(width: 12),
                      const Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              'Report a problem',
                              style: TextStyle(
                                fontSize: 15,
                                fontWeight: FontWeight.w600,
                                color: HodiColors.navy,
                              ),
                            ),
                            SizedBox(height: 2),
                            Text(
                              'Add a photo and we’ll tell the caretaker',
                              style: TextStyle(
                                fontSize: 12.5,
                                color: HodiColors.limeHover,
                              ),
                            ),
                          ],
                        ),
                      ),
                      const Icon(
                        Icons.chevron_right,
                        color: HodiColors.limeHover,
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ],
        ),
        load: (page) async {
          final p = await api.requests(tenantId, page: page);
          final rows = home == null
              ? p.rows
              : [
                  for (final r in p.rows)
                    if (r.unitNumber == home.unit) r,
                ];
          return (rows: rows, hasMore: p.hasMore);
        },
        empty: const EmptyState(
          icon: Icons.handyman_outlined,
          title: 'No maintenance requests',
          body: 'Report a plumbing, electrical or repair issue with a photo.',
        ),
        itemBuilder: (context, r) {
          final stage = tenantStageDisplay(r.stage);
          final stageTone = switch (tenantStageTone(r.stage)) {
            'good' => Tone.good,
            'warn' => Tone.warn,
            'bad' => Tone.bad,
            _ => Tone.neutral,
          };
          final ratingUi = tenantRatingDisplay(
            canRate: r.canRate,
            hasRating: r.rating != null,
          );
          final showTarget = showRepairTarget(
            stage: r.stage,
            targetAt: r.targetAt,
          );
          final muted = Theme.of(context).colorScheme.onSurfaceVariant;

          return Card(
            margin: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Expanded(
                        child: Text(
                          r.title,
                          style: const TextStyle(
                            fontWeight: FontWeight.w600,
                            fontSize: 15.5,
                          ),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Wrap(
                        spacing: 6,
                        runSpacing: 4,
                        children: [
                          StatusChip(stage.label, tone: stageTone),
                          if (r.late) const StatusChip('Late', tone: Tone.bad),
                        ],
                      ),
                    ],
                  ),
                  if (!stage.isCancelled) ...[
                    const SizedBox(height: 6),
                    Text.rich(
                      TextSpan(
                        children: [
                          for (final (idx, step)
                              in tenantProgressSteps.indexed) ...[
                            if (idx > 0)
                              TextSpan(
                                text: ' → ',
                                style: TextStyle(
                                  fontSize: 12,
                                  color: muted.withValues(alpha: 0.7),
                                ),
                              ),
                            TextSpan(
                              text: step.label,
                              style: TextStyle(
                                fontSize: 12,
                                fontWeight: idx == stage.activeIndex
                                    ? FontWeight.w700
                                    : FontWeight.w400,
                                color:
                                    stage.activeIndex >= 0 &&
                                        idx > stage.activeIndex
                                    ? muted.withValues(alpha: 0.5)
                                    : (idx == stage.activeIndex
                                          ? Theme.of(
                                              context,
                                            ).colorScheme.onSurface
                                          : muted),
                              ),
                            ),
                          ],
                        ],
                      ),
                    ),
                  ],
                  if (r.vendorName != null && r.vendorName!.isNotEmpty) ...[
                    const SizedBox(height: 6),
                    Text(
                      'Repairer: ${r.vendorName}',
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w500,
                        color: muted,
                      ),
                    ),
                  ],
                  if (showTarget) ...[
                    const SizedBox(height: 4),
                    Text(
                      'We aim to fix this by ${formatNairobiDay(r.targetAt)}',
                      style: TextStyle(fontSize: 12.5, color: muted),
                    ),
                  ],
                  const SizedBox(height: 6),
                  Text(
                    r.description,
                    style: TextStyle(
                      fontSize: 13.5,
                      height: 1.45,
                      color: muted,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    [
                      r.number,
                      expenseCategoryLabel[r.category] ?? r.category,
                      r.priority,
                      if (r.unitNumber != null) 'Unit ${r.unitNumber}',
                      if (r.createdAt.isNotEmpty) formatDay(r.createdAt),
                    ].join(' · '),
                    style: TextStyle(
                      fontFamily: 'JetBrainsMono',
                      fontSize: 11.5,
                      color: muted,
                    ),
                  ),
                  if (r.resolutionNote != null &&
                      r.resolutionNote!.isNotEmpty) ...[
                    const SizedBox(height: 10),
                    Container(
                      padding: const EdgeInsets.all(10),
                      decoration: BoxDecoration(
                        color: HodiColors.paper2,
                        borderRadius: BorderRadius.circular(10),
                      ),
                      child: Text(
                        'Update: ${r.resolutionNote}',
                        style: const TextStyle(
                          fontSize: 12.5,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                  ],
                  if (ratingUi.showSavedRating && r.rating != null) ...[
                    const SizedBox(height: 10),
                    Text(
                      r.rating!.comment != null && r.rating!.comment!.isNotEmpty
                          ? 'Your rating: ${r.rating!.stars}/5 — ${r.rating!.comment}'
                          : 'Your rating: ${r.rating!.stars}/5',
                      style: const TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ],
                  if (ratingUi.showRateButton) ...[
                    const SizedBox(height: 10),
                    OutlinedButton(
                      style: OutlinedButton.styleFrom(
                        minimumSize: const Size(0, 40),
                      ),
                      onPressed: () => _RateRepairSheet.show(
                        context,
                        tenantId: tenantId,
                        request: r,
                      ),
                      child: const Text('Rate this repair'),
                    ),
                  ],
                ],
              ),
            ),
          );
        },
      ),
    );
  }
}

class _CreateTenantRequestSheet extends ConsumerStatefulWidget {
  const _CreateTenantRequestSheet({required this.tenantId});
  final String tenantId;

  static Future<void> show(BuildContext context, String tenantId) =>
      showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        useSafeArea: true,
        showDragHandle: true,
        builder: (_) => _CreateTenantRequestSheet(tenantId: tenantId),
      );

  @override
  ConsumerState<_CreateTenantRequestSheet> createState() =>
      _CreateTenantRequestSheetState();
}

class _CreateTenantRequestSheetState
    extends ConsumerState<_CreateTenantRequestSheet> {
  final _title = TextEditingController();
  final _description = TextEditingController();
  String _category = 'REPAIRS';
  String _priority = 'MEDIUM';
  Uint8List? _photo;
  bool _saving = false;
  String? _error;

  @override
  void dispose() {
    _title.dispose();
    _description.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_title.text.trim().isEmpty || _description.text.trim().isEmpty) {
      setState(() => _error = 'Enter a short title and description.');
      return;
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    final api = ref.read(tenantApiProvider);
    try {
      final photoIds = <String>[];
      if (_photo != null) {
        photoIds.add(await api.uploadPhoto(widget.tenantId, _photo!));
      }
      await api.createRequest(widget.tenantId, {
        'title': _title.text.trim(),
        'description': _description.text.trim(),
        'category': _category,
        'priority': _priority,
        if (photoIds.isNotEmpty) 'photoUploadIds': photoIds,
      });
      if (!mounted) return;
      ref.read(_tenantRequestsVersionProvider.notifier).state++;
      showMessage(context, 'Maintenance request submitted.');
      Navigator.of(context).pop();
    } on ApiError catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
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
              'Report a maintenance issue',
              style: Theme.of(context).textTheme.titleLarge,
            ),
            const SizedBox(height: 14),
            TextField(
              controller: _title,
              decoration: const InputDecoration(
                labelText: 'What needs fixing?',
                hintText: 'e.g. Leaking kitchen tap',
              ),
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: DropdownButtonFormField<String>(
                    initialValue: _category,
                    isExpanded: true,
                    decoration: const InputDecoration(labelText: 'Category'),
                    items: [
                      for (final e in expenseCategoryLabel.entries)
                        DropdownMenuItem(value: e.key, child: Text(e.value)),
                    ],
                    onChanged: (v) {
                      if (v != null) setState(() => _category = v);
                    },
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: DropdownButtonFormField<String>(
                    initialValue: _priority,
                    isExpanded: true,
                    decoration: const InputDecoration(labelText: 'Priority'),
                    items: const [
                      DropdownMenuItem(value: 'LOW', child: Text('Low')),
                      DropdownMenuItem(value: 'MEDIUM', child: Text('Medium')),
                      DropdownMenuItem(value: 'HIGH', child: Text('High')),
                      DropdownMenuItem(value: 'URGENT', child: Text('Urgent')),
                    ],
                    onChanged: (v) {
                      if (v != null) setState(() => _priority = v);
                    },
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _description,
              maxLines: 3,
              decoration: const InputDecoration(
                labelText: 'Details',
                hintText: 'Describe the issue and best time to visit.',
              ),
            ),
            const SizedBox(height: 12),
            PhotoField(
              label: 'Attach a photo (optional)',
              photo: _photo,
              onPick: () async {
                final p = await pickPhoto(context);
                if (p != null) setState(() => _photo = p);
              },
              onRemove: () => setState(() => _photo = null),
            ),
            if (_error != null) ...[
              const SizedBox(height: 12),
              ErrorBox(_error!),
            ],
            const SizedBox(height: 16),
            FilledButton(
              onPressed: _saving ? null : _submit,
              child: KodiHubButtonChild(
                loading: _saving,
                label: 'Submit request',
                loadingLabel: 'Submitting…',
                tone: SpinnerTone.navy,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _RateRepairSheet extends ConsumerStatefulWidget {
  const _RateRepairSheet({required this.tenantId, required this.request});

  final String tenantId;
  final TenantMaintenanceRequest request;

  static Future<void> show(
    BuildContext context, {
    required String tenantId,
    required TenantMaintenanceRequest request,
  }) => showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    showDragHandle: true,
    builder: (_) => _RateRepairSheet(tenantId: tenantId, request: request),
  );

  @override
  ConsumerState<_RateRepairSheet> createState() => _RateRepairSheetState();
}

class _RateRepairSheetState extends ConsumerState<_RateRepairSheet> {
  int _stars = 5;
  final _comment = TextEditingController();
  bool _saving = false;
  String? _error;

  @override
  void dispose() {
    _comment.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_saving) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    // Taken before the request: the sheet can be swiped away while it runs.
    final messenger = ScaffoldMessenger.maybeOf(context);
    final versions = ref.read(_tenantRequestsVersionProvider.notifier);
    try {
      await ref
          .read(tenantApiProvider)
          .rateRequest(
            widget.tenantId,
            widget.request.id,
            stars: _stars,
            comment: _comment.text,
          );
      versions.state++;
      if (mounted) Navigator.of(context).pop();
      messenger?.hideCurrentSnackBar();
      messenger?.showSnackBar(
        const SnackBar(content: Text('Thank you for rating this repair.')),
      );
    } on ApiError catch (e) {
      if (e.status == 409) versions.state++;
      if (mounted) setState(() => _error = messageOf(e));
    } catch (e) {
      if (mounted) setState(() => _error = messageOf(e));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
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
              'Rate repair — ${widget.request.number}',
              style: Theme.of(context).textTheme.titleLarge,
            ),
            const SizedBox(height: 12),
            Text(
              'How was the repair?',
              style: Theme.of(context).textTheme.titleSmall,
            ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (var n = 1; n <= 5; n++)
                  ChoiceChip(
                    key: Key('rate-repair-star-$n'),
                    label: Text(n == 1 ? '1 star' : '$n stars'),
                    selected: _stars == n,
                    onSelected: _saving
                        ? null
                        : (_) => setState(() => _stars = n),
                  ),
              ],
            ),
            const SizedBox(height: 14),
            TextField(
              key: const Key('rate-repair-comment'),
              controller: _comment,
              enabled: !_saving,
              maxLines: 3,
              maxLength: 500,
              decoration: const InputDecoration(
                labelText: 'Comment (optional)',
                hintText: 'Share anything that went well or could be better…',
              ),
            ),
            if (_error != null) ...[
              const SizedBox(height: 10),
              ErrorBox(_error!),
            ],
            const SizedBox(height: 14),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    onPressed: _saving
                        ? null
                        : () => Navigator.of(context).pop(),
                    child: const Text('Cancel'),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: FilledButton(
                    onPressed: _saving ? null : _submit,
                    child: Text(_saving ? 'Saving…' : 'Submit rating'),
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
