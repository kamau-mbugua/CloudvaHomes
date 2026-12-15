import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/api/api_error.dart';
import '../../../core/dates.dart';
import '../../../core/money.dart';
import '../../../core/theme.dart';
import '../../../core/widgets/common.dart';
import '../staff_api.dart';
import '../staff_widgets.dart';
import 'work_order_api.dart';
import 'work_order_rules.dart';

Tone _toneFrom(String tone) => switch (tone) {
  'ok' => Tone.good,
  'warn' => Tone.warn,
  'bad' => Tone.bad,
  _ => Tone.neutral,
};

/// Full-screen work order view for staff. All data and photos are loaded live in memory.
class WorkOrderScreen extends ConsumerStatefulWidget {
  const WorkOrderScreen({super.key, required this.workOrderId});

  final String workOrderId;

  @override
  ConsumerState<WorkOrderScreen> createState() => _WorkOrderScreenState();
}

class _WorkOrderScreenState extends ConsumerState<WorkOrderScreen> {
  WorkOrder? _wo;
  bool _loading = true;
  String? _error;

  String? _activeAction;
  bool get _busy => _activeAction != null;

  // In-memory photos keyed by uploadId; each is fetched once while this page is open.
  final Map<String, Uint8List> _photos = {};
  final Set<String> _photosFetching = {};

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) unawaited(_load());
    });
  }

  Future<void> _load({bool showLoader = true}) async {
    if (showLoader && mounted) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }
    try {
      final wo = await ref.read(workOrderApiProvider).get(widget.workOrderId);
      if (!mounted) return;
      setState(() {
        _wo = wo;
        _loading = false;
        _error = null;
      });
      _reconcilePhotos(wo);
    } on ApiError catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = staffErrorMessage(e);
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = messageOf(e);
      });
    }
  }

  void _reconcilePhotos(WorkOrder wo) {
    final ids = <String>{
      ...wo.quotePhotoUploadIds,
      for (final u in wo.updates) ...u.photoUploadIds,
    };
    for (final id in ids) {
      if (_photos.containsKey(id) || _photosFetching.contains(id)) continue;
      _photosFetching.add(id);
      unawaited(_fetchPhoto(wo.id, id));
    }
  }

  Future<void> _fetchPhoto(String workOrderId, String uploadId) async {
    try {
      final bytes = await ref
          .read(workOrderApiProvider)
          .photoBytes(workOrderId, uploadId);
      if (!mounted) return;
      setState(() => _photos[uploadId] = bytes);
    } catch (_) {
      // Photo is optional; leave section usable.
    } finally {
      _photosFetching.remove(uploadId);
    }
  }

  void _notifyStaffChanged() {
    ref.read(listsVersionProvider.notifier).state++;
    ref.invalidate(todayProvider);
  }

  Future<void> _runAction(
    String actionKey,
    Future<String> Function(WorkOrder wo) run,
  ) async {
    final wo = _wo;
    if (wo == null || _busy) return;
    setState(() => _activeAction = actionKey);
    try {
      final msg = await run(wo);
      _notifyStaffChanged();
      await _load(showLoader: false);
      if (mounted) showMessage(context, msg);
    } on ApiError catch (e) {
      if (mounted) showMessage(context, staffErrorMessage(e));
    } catch (e) {
      if (mounted) showMessage(context, messageOf(e));
    } finally {
      if (mounted) setState(() => _activeAction = null);
    }
  }

  Future<void> _approveQuote(WorkOrder wo) async {
    final total = wo.quoteTotal;
    if (total == null || _busy) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Approve quote?'),
        content: Text(
          'Approve the quote of ${formatKes(total)} from ${wo.vendor.name}?',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            style: FilledButton.styleFrom(minimumSize: const Size(0, 40)),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Approve quote'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    await _runAction('approve', (cur) async {
      final res = await ref
          .read(workOrderApiProvider)
          .approveQuote(cur.id, quoteTotal: total);
      return res.landlordApproval?.status == 'PENDING'
          ? 'Sent ${cur.number} to the landlord for approval.'
          : 'Approved quote on ${cur.number}.';
    });
  }

  Future<void> _openLandlordAnswerSheet(WorkOrder wo) async {
    if (_busy) return;
    final result = await showModalBottomSheet<({String decision, String note})>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (_) => const _LandlordAnswerSheet(),
    );
    if (result == null || !mounted) return;
    await _runAction('landlord_answer', (cur) async {
      await ref
          .read(workOrderApiProvider)
          .recordLandlordApproval(
            cur.id,
            decision: result.decision,
            note: result.note,
          );
      return result.decision == 'APPROVED'
          ? 'Recorded landlord approval on ${cur.number}.'
          : 'Recorded landlord decline on ${cur.number}.';
    });
  }

  Future<void> _openTextActionSheet({
    required String actionKey,
    required String title,
    required String hintText,
    required int maxLength,
    required Future<void> Function(WorkOrder wo, String text) submit,
    required String successMessage,
  }) async {
    if (_busy) return;
    final text = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (_) => _TextPromptSheet(
        title: title,
        hintText: hintText,
        maxLength: maxLength,
      ),
    );
    if (text == null || !mounted) return;
    await _runAction(actionKey, (cur) async {
      await submit(cur, text);
      return successMessage;
    });
  }

  Future<void> _openVerifySheet(WorkOrder wo) async {
    if (_busy) return;
    final verified = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (_) => _VerifyWorkSheet(workOrder: wo),
    );
    if (verified == true && mounted) {
      _notifyStaffChanged();
      await _load(showLoader: false);
    }
  }

  Future<void> _copyLink(WorkOrder wo) async {
    if (_busy) return;
    setState(() => _activeAction = 'copy_link');
    try {
      final url = await ref.read(workOrderApiProvider).getLink(wo.id);
      await Clipboard.setData(ClipboardData(text: url));
      if (mounted) showMessage(context, 'Work order link copied.');
    } on ApiError catch (e) {
      if (mounted) showMessage(context, staffErrorMessage(e));
    } catch (e) {
      if (mounted) showMessage(context, messageOf(e));
    } finally {
      if (mounted) setState(() => _activeAction = null);
    }
  }

  Future<void> _rotateLink(WorkOrder wo) async {
    if (_busy) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('New link?'),
        content: const Text('The old link will stop working.'),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            style: FilledButton.styleFrom(minimumSize: const Size(0, 40)),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('New link'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    setState(() => _activeAction = 'rotate_link');
    try {
      final url = await ref.read(workOrderApiProvider).rotateLink(wo.id);
      await Clipboard.setData(ClipboardData(text: url));
      if (mounted) {
        showMessage(
          context,
          'New work order link copied. The old one no longer works.',
        );
      }
    } on ApiError catch (e) {
      if (mounted) showMessage(context, staffErrorMessage(e));
    } catch (e) {
      if (mounted) showMessage(context, messageOf(e));
    } finally {
      if (mounted) setState(() => _activeAction = null);
    }
  }

  Future<void> _openRatingSheet(WorkOrder wo) async {
    if (_busy) return;
    final result = await showModalBottomSheet<({int stars, String note})>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (_) => _RateVendorSheet(
        initialStars: wo.vendorRating ?? 5,
        initialNote: wo.vendorRatingNote ?? '',
      ),
    );
    if (result == null || !mounted) return;
    await _runAction('rate', (cur) async {
      await ref
          .read(workOrderApiProvider)
          .rateVendor(cur.id, stars: result.stars, note: result.note);
      return 'Saved vendor rating on ${cur.number}.';
    });
  }

  void _openFullPhoto(Uint8List bytes) {
    showDialog<void>(
      context: context,
      builder: (ctx) => Dialog(
        insetPadding: const EdgeInsets.all(12),
        backgroundColor: Colors.black,
        child: Stack(
          children: [
            InteractiveViewer(
              child: Center(child: Image.memory(bytes, fit: BoxFit.contain)),
            ),
            Positioned(
              top: 8,
              right: 8,
              child: IconButton(
                icon: const Icon(Icons.close, color: Colors.white),
                onPressed: () => Navigator.of(ctx).pop(),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildPhotoGrid(List<String> uploadIds) {
    final loaded = [
      for (final id in uploadIds)
        if (_photos[id] != null) (id: id, bytes: _photos[id]!),
    ];
    if (loaded.isEmpty) return const SizedBox.shrink();
    return Wrap(
      spacing: 8,
      runSpacing: 8,
      children: [
        for (final p in loaded)
          GestureDetector(
            onTap: () => _openFullPhoto(p.bytes),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(8),
              child: Image.memory(
                p.bytes,
                width: 84,
                height: 84,
                fit: BoxFit.cover,
              ),
            ),
          ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final wo = _wo;
    return Scaffold(
      appBar: AppBar(title: Text(wo?.number ?? 'Work order')),
      body: _buildBody(context),
    );
  }

  Widget _buildBody(BuildContext context) {
    if (_loading) return const Center(child: CircularProgressIndicator());
    if (_error != null) {
      return ErrorState(message: _error!, onRetry: _load);
    }
    final wo = _wo;
    if (wo == null) return const SizedBox.shrink();

    final statusMeta = workOrderStatusMeta(wo.status);
    final limitUi = workOrderLimitUi(
      status: wo.status,
      quoteRequired: wo.quoteRequired,
      quoteTotal: wo.quoteTotal,
      canSend: wo.canSend,
      canApproveQuote: wo.canApproveQuote,
      needsApprover: wo.needsApprover,
      needsLandlordApproval: wo.needsLandlordApproval,
      canRecordLandlordApproval: wo.canRecordLandlordApproval,
      landlordApprovalStatus: wo.landlordApproval?.status,
      landlordRequestedAt: wo.landlordApproval?.requestedAt,
      landlordDecidedAt: wo.landlordApproval?.decidedAt,
      landlordDecisionNote: wo.landlordApproval?.decisionNote,
    );
    final updates = [...wo.updates]
      ..sort((a, b) => b.createdAt.compareTo(a.createdAt));

    final hasMoney =
        (!wo.quoteRequired && wo.agreedAmount != null) ||
        wo.quoteTotal != null ||
        wo.approvedAmount != null;

    final hasActions =
        limitUi.primaryAction != WorkOrderPrimaryAction.none ||
        limitUi.showRecordLandlordAnswer ||
        wo.canRejectQuote ||
        wo.canVerify ||
        wo.canSendBack ||
        wo.canCancel ||
        wo.canManageLink;

    final showRatingCard = wo.status == 'VERIFIED' || wo.status == 'PAID';

    return RefreshIndicator(
      onRefresh: () => _load(showLoader: false),
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 32),
        children: [
          SectionCard(
            title: wo.number,
            trailing: StatusChip(
              statusMeta.label,
              tone: _toneFrom(statusMeta.tone),
            ),
            children: [
              if (statusMeta.summary.isNotEmpty)
                Text(
                  statusMeta.summary,
                  style: Theme.of(context).textTheme.bodySmall,
                ),
            ],
          ),
          const SizedBox(height: 12),

          SectionCard(
            title: 'Vendor',
            trailing: wo.vendor.phone.isNotEmpty
                ? IconButton(
                    tooltip: 'Call vendor',
                    icon: const Icon(Icons.call_outlined),
                    onPressed: () => launchOrSay(
                      context,
                      Uri.parse('tel:${wo.vendor.phone}'),
                    ),
                  )
                : null,
            children: [
              Text(
                '${wo.vendor.name} · ${wo.vendor.phone}',
                style: const TextStyle(fontWeight: FontWeight.w600),
              ),
            ],
          ),

          if (wo.instructions != null && wo.instructions!.isNotEmpty) ...[
            const SizedBox(height: 12),
            SectionCard(
              title: 'Instructions',
              children: [Text(wo.instructions!)],
            ),
          ],

          if (hasMoney) ...[
            const SizedBox(height: 12),
            SectionCard(
              title: 'Amount',
              children: [
                if (!wo.quoteRequired && wo.agreedAmount != null)
                  Text(
                    'Fixed price: ${formatKes(wo.agreedAmount!)}',
                    style: const TextStyle(fontWeight: FontWeight.w600),
                  ),
                if (wo.quoteRequired && wo.quoteTotal != null) ...[
                  Text(
                    'Quote: ${formatKes(wo.quoteTotal!)}',
                    style: const TextStyle(fontWeight: FontWeight.w600),
                  ),
                  for (final line in wo.quoteLines) ...[
                    const SizedBox(height: 4),
                    Text(
                      '${line.description} · ${line.quantity} × ${formatKes(line.unitAmount)} = ${formatKes(line.amount)}',
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                  ],
                  if (wo.quoteNote != null && wo.quoteNote!.isNotEmpty) ...[
                    const SizedBox(height: 6),
                    Text(wo.quoteNote!),
                  ],
                  if (wo.quotePhotoUploadIds.isNotEmpty) ...[
                    const SizedBox(height: 8),
                    _buildPhotoGrid(wo.quotePhotoUploadIds),
                  ],
                ],
                if (wo.approvedAmount != null) ...[
                  const SizedBox(height: 6),
                  Text(
                    'Approved: ${formatKes(wo.approvedAmount!)}',
                    style: const TextStyle(fontWeight: FontWeight.w600),
                  ),
                ],
              ],
            ),
          ],

          if (limitUi.landlordBadge != null) ...[
            const SizedBox(height: 12),
            _buildLandlordBadgeCard(context, limitUi.landlordBadge!),
          ],

          if (hasActions) ...[
            const SizedBox(height: 12),
            SectionCard(
              title: 'Actions',
              children: [
                if (limitUi.primaryAction ==
                    WorkOrderPrimaryAction.needsManager) ...[
                  Text(
                    'Needs a manager to approve',
                    style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(height: 8),
                ],
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    if (limitUi.primaryAction == WorkOrderPrimaryAction.send)
                      FilledButton(
                        style: FilledButton.styleFrom(
                          minimumSize: const Size(0, 40),
                        ),
                        onPressed: _busy
                            ? null
                            : () => _runAction('send', (cur) async {
                                await ref
                                    .read(workOrderApiProvider)
                                    .send(cur.id);
                                return 'Sent ${cur.number} to ${cur.vendor.name}.';
                              }),
                        child: Text(
                          _activeAction == 'send' ? 'Saving…' : 'Send',
                        ),
                      ),
                    if (limitUi.primaryAction ==
                        WorkOrderPrimaryAction.askLandlord)
                      FilledButton(
                        style: FilledButton.styleFrom(
                          minimumSize: const Size(0, 40),
                        ),
                        onPressed: _busy
                            ? null
                            : () => _runAction('ask_landlord', (cur) async {
                                await ref
                                    .read(workOrderApiProvider)
                                    .requestLandlordApproval(cur.id);
                                return 'Sent ${cur.number} to the landlord for approval.';
                              }),
                        child: Text(
                          _activeAction == 'ask_landlord'
                              ? 'Saving…'
                              : 'Ask the landlord',
                        ),
                      ),
                    if (limitUi.primaryAction ==
                        WorkOrderPrimaryAction.approveQuote)
                      FilledButton(
                        style: FilledButton.styleFrom(
                          minimumSize: const Size(0, 40),
                        ),
                        onPressed: _busy ? null : () => _approveQuote(wo),
                        child: Text(
                          _activeAction == 'approve'
                              ? 'Saving…'
                              : 'Approve quote',
                        ),
                      ),
                    if (limitUi.showRecordLandlordAnswer)
                      OutlinedButton(
                        style: OutlinedButton.styleFrom(
                          minimumSize: const Size(0, 40),
                        ),
                        onPressed: _busy
                            ? null
                            : () => _openLandlordAnswerSheet(wo),
                        child: Text(
                          _activeAction == 'landlord_answer'
                              ? 'Saving…'
                              : "Record the landlord's answer",
                        ),
                      ),
                    if (wo.canVerify)
                      FilledButton(
                        style: FilledButton.styleFrom(
                          minimumSize: const Size(0, 40),
                        ),
                        onPressed: _busy ? null : () => _openVerifySheet(wo),
                        child: const Text('Verify work'),
                      ),
                    if (wo.canRejectQuote)
                      OutlinedButton(
                        style: OutlinedButton.styleFrom(
                          minimumSize: const Size(0, 40),
                        ),
                        onPressed: _busy
                            ? null
                            : () => _openTextActionSheet(
                                actionKey: 'reject',
                                title: 'Reject quote',
                                hintText:
                                    'Explain what should change on the quote…',
                                maxLength: workOrderMaxNoteLength,
                                submit: (cur, text) => ref
                                    .read(workOrderApiProvider)
                                    .rejectQuote(cur.id, note: text),
                                successMessage: 'Quote rejected.',
                              ),
                        child: Text(
                          _activeAction == 'reject'
                              ? 'Saving…'
                              : 'Reject quote',
                        ),
                      ),
                    if (wo.canSendBack)
                      OutlinedButton(
                        style: OutlinedButton.styleFrom(
                          minimumSize: const Size(0, 40),
                        ),
                        onPressed: _busy
                            ? null
                            : () => _openTextActionSheet(
                                actionKey: 'send_back',
                                title: 'Send back',
                                hintText: 'Explain what still needs finishing…',
                                maxLength: workOrderMaxNoteLength,
                                submit: (cur, text) => ref
                                    .read(workOrderApiProvider)
                                    .sendBack(cur.id, note: text),
                                successMessage: 'Sent back to vendor.',
                              ),
                        child: Text(
                          _activeAction == 'send_back'
                              ? 'Saving…'
                              : 'Send back',
                        ),
                      ),
                    if (wo.canCancel)
                      OutlinedButton(
                        style: OutlinedButton.styleFrom(
                          minimumSize: const Size(0, 40),
                        ),
                        onPressed: _busy
                            ? null
                            : () => _openTextActionSheet(
                                actionKey: 'cancel',
                                title: 'Cancel work order',
                                hintText: 'Reason for cancelling…',
                                maxLength: workOrderMaxCancelReasonLength,
                                submit: (cur, text) => ref
                                    .read(workOrderApiProvider)
                                    .cancel(cur.id, reason: text),
                                successMessage: 'Work order cancelled.',
                              ),
                        child: Text(
                          _activeAction == 'cancel'
                              ? 'Saving…'
                              : 'Cancel work order',
                        ),
                      ),
                    if (wo.canManageLink) ...[
                      OutlinedButton.icon(
                        style: OutlinedButton.styleFrom(
                          minimumSize: const Size(0, 40),
                        ),
                        icon: const Icon(Icons.link, size: 18),
                        label: Text(
                          _activeAction == 'copy_link'
                              ? 'Saving…'
                              : 'Copy link',
                        ),
                        onPressed: _busy ? null : () => _copyLink(wo),
                      ),
                      OutlinedButton.icon(
                        style: OutlinedButton.styleFrom(
                          minimumSize: const Size(0, 40),
                        ),
                        icon: const Icon(Icons.refresh, size: 18),
                        label: Text(
                          _activeAction == 'rotate_link'
                              ? 'Saving…'
                              : 'New link',
                        ),
                        onPressed: _busy ? null : () => _rotateLink(wo),
                      ),
                    ],
                  ],
                ),
              ],
            ),
          ],

          if (showRatingCard &&
              (wo.vendorRating != null || wo.canRateVendor)) ...[
            const SizedBox(height: 12),
            SectionCard(
              title: 'Vendor rating',
              trailing: wo.canRateVendor
                  ? OutlinedButton(
                      style: OutlinedButton.styleFrom(
                        minimumSize: const Size(0, 36),
                      ),
                      onPressed: _busy ? null : () => _openRatingSheet(wo),
                      child: Text(
                        _activeAction == 'rate'
                            ? 'Saving…'
                            : (wo.vendorRating == null
                                  ? 'Rate'
                                  : 'Change rating'),
                      ),
                    )
                  : null,
              children: [
                if (wo.vendorRating != null) ...[
                  Text(
                    'Staff rating of vendor: ${wo.vendorRating}/5',
                    style: const TextStyle(fontWeight: FontWeight.w600),
                  ),
                  if (wo.vendorRatingNote != null &&
                      wo.vendorRatingNote!.isNotEmpty) ...[
                    const SizedBox(height: 4),
                    Text(wo.vendorRatingNote!),
                  ],
                ] else
                  Text(
                    'Not rated yet.',
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
              ],
            ),
          ],

          const SizedBox(height: 12),
          SectionCard(
            title: 'Updates',
            children: [
              if (updates.isEmpty)
                Text(
                  'No updates yet.',
                  style: Theme.of(context).textTheme.bodySmall,
                )
              else
                for (final (idx, u) in updates.indexed) ...[
                  if (idx > 0) const Divider(height: 16),
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          u.actor == 'VENDOR'
                              ? wo.vendor.name
                              : (u.userName ?? 'Staff'),
                          style: const TextStyle(fontWeight: FontWeight.w600),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Text(
                        formatTimestamp(u.createdAt),
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ],
                  ),
                  if (u.fromStatus != null && u.toStatus != null) ...[
                    const SizedBox(height: 2),
                    Text(
                      '${workOrderStatusMeta(u.fromStatus!).label} → ${workOrderStatusMeta(u.toStatus!).label}',
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                  ],
                  if (u.note != null && u.note!.isNotEmpty) ...[
                    const SizedBox(height: 4),
                    Text(u.note!),
                  ],
                  if (u.photoUploadIds.isNotEmpty) ...[
                    const SizedBox(height: 8),
                    _buildPhotoGrid(u.photoUploadIds),
                  ],
                ],
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildLandlordBadgeCard(
    BuildContext context,
    WorkOrderLandlordBadge badge,
  ) {
    final (label, tone) = switch (badge.kind) {
      WorkOrderLandlordBadgeKind.waiting => (
        'Waiting for the landlord',
        Tone.warn,
      ),
      WorkOrderLandlordBadgeKind.declined => (
        'The landlord declined',
        Tone.bad,
      ),
      WorkOrderLandlordBadgeKind.approved => (
        'The landlord approved',
        Tone.good,
      ),
    };
    return SectionCard(
      title: 'Landlord approval',
      trailing: StatusChip(label, tone: tone),
      children: [
        if (badge.kind == WorkOrderLandlordBadgeKind.waiting &&
            badge.requestedAt != null &&
            badge.requestedAt!.isNotEmpty)
          Text(
            'Asked ${formatTimestamp(badge.requestedAt!)}',
            style: Theme.of(context).textTheme.bodySmall,
          ),
        if (badge.kind == WorkOrderLandlordBadgeKind.declined &&
            badge.note != null &&
            badge.note!.isNotEmpty)
          Text(badge.note!),
      ],
    );
  }
}

class _LandlordAnswerSheet extends StatefulWidget {
  const _LandlordAnswerSheet();

  @override
  State<_LandlordAnswerSheet> createState() => _LandlordAnswerSheetState();
}

class _LandlordAnswerSheetState extends State<_LandlordAnswerSheet> {
  String _decision = 'APPROVED';
  final _noteCtrl = TextEditingController();

  @override
  void initState() {
    super.initState();
    _noteCtrl.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _noteCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final trimmed = _noteCtrl.text.trim();
    final valid =
        trimmed.isNotEmpty && trimmed.length <= workOrderMaxNoteLength;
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
            "Record the landlord's answer",
            style: Theme.of(context).textTheme.titleMedium,
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              Expanded(
                child: _decision == 'APPROVED'
                    ? FilledButton(
                        onPressed: () => setState(() => _decision = 'APPROVED'),
                        child: const Text('Approved'),
                      )
                    : OutlinedButton(
                        onPressed: () => setState(() => _decision = 'APPROVED'),
                        child: const Text('Approved'),
                      ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: _decision == 'DECLINED'
                    ? FilledButton(
                        onPressed: () => setState(() => _decision = 'DECLINED'),
                        child: const Text('Declined'),
                      )
                    : OutlinedButton(
                        onPressed: () => setState(() => _decision = 'DECLINED'),
                        child: const Text('Declined'),
                      ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          TextField(
            key: const Key('landlord-answer-note'),
            controller: _noteCtrl,
            maxLines: 3,
            decoration: const InputDecoration(
              labelText: 'Note',
              hintText: 'e.g. Approved by phone with J. Kamau, 4 Dec',
            ),
          ),
          const SizedBox(height: 14),
          FilledButton(
            onPressed: valid
                ? () => Navigator.of(
                    context,
                  ).pop((decision: _decision, note: trimmed))
                : null,
            child: const Text('Save answer'),
          ),
        ],
      ),
    );
  }
}

class _TextPromptSheet extends StatefulWidget {
  const _TextPromptSheet({
    required this.title,
    required this.hintText,
    required this.maxLength,
  });

  final String title;
  final String hintText;
  final int maxLength;

  @override
  State<_TextPromptSheet> createState() => _TextPromptSheetState();
}

class _TextPromptSheetState extends State<_TextPromptSheet> {
  final _ctrl = TextEditingController();

  @override
  void initState() {
    super.initState();
    _ctrl.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final trimmed = _ctrl.text.trim();
    final valid = trimmed.isNotEmpty && trimmed.length <= widget.maxLength;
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
          Text(widget.title, style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 12),
          TextField(
            key: const Key('wo-prompt-input'),
            controller: _ctrl,
            maxLines: 3,
            decoration: InputDecoration(hintText: widget.hintText),
          ),
          const SizedBox(height: 14),
          FilledButton(
            onPressed: valid ? () => Navigator.of(context).pop(trimmed) : null,
            child: const Text('Confirm'),
          ),
        ],
      ),
    );
  }
}

class _VerifyWorkSheet extends ConsumerStatefulWidget {
  const _VerifyWorkSheet({required this.workOrder});

  final WorkOrder workOrder;

  @override
  ConsumerState<_VerifyWorkSheet> createState() => _VerifyWorkSheetState();
}

class _VerifyWorkSheetState extends ConsumerState<_VerifyWorkSheet> {
  final _noteCtrl = TextEditingController();
  final _ratingNoteCtrl = TextEditingController();
  int? _stars;
  bool _saving = false;
  String? _error;

  @override
  void dispose() {
    _noteCtrl.dispose();
    _ratingNoteCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_saving) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await ref
          .read(workOrderApiProvider)
          .verify(
            widget.workOrder.id,
            note: _noteCtrl.text,
            vendorRating: _stars,
            vendorRatingNote: _stars == null ? null : _ratingNoteCtrl.text,
          );
      if (!mounted) return;
      showMessage(context, 'Verified ${widget.workOrder.number}.');
      Navigator.of(context).pop(true);
    } on ApiError catch (e) {
      if (mounted) setState(() => _error = staffErrorMessage(e));
    } catch (e) {
      if (mounted) setState(() => _error = messageOf(e));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final wo = widget.workOrder;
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
            Text('Verify work', style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 12),
            TextField(
              key: const Key('verify-note'),
              controller: _noteCtrl,
              enabled: !_saving,
              maxLines: 3,
              maxLength: workOrderMaxNoteLength,
              decoration: const InputDecoration(
                labelText: 'Verification note (optional)',
              ),
            ),
            const SizedBox(height: 8),
            Text(
              'Rate vendor (optional, internal only)',
              style: Theme.of(context).textTheme.bodyMedium,
            ),
            const SizedBox(height: 4),
            Row(
              children: [
                for (var i = 1; i <= 5; i++)
                  IconButton(
                    key: Key('verify-star-$i'),
                    onPressed: _saving
                        ? null
                        : () => setState(() {
                            _stars = _stars == i ? null : i;
                          }),
                    icon: Icon(
                      _stars != null && i <= _stars!
                          ? Icons.star
                          : Icons.star_border,
                      color: HodiColors.warning,
                    ),
                  ),
              ],
            ),
            if (_stars != null) ...[
              const SizedBox(height: 4),
              TextField(
                key: const Key('verify-rating-note'),
                controller: _ratingNoteCtrl,
                enabled: !_saving,
                maxLines: 2,
                maxLength: workOrderMaxRatingNoteLength,
                decoration: const InputDecoration(
                  labelText: 'Vendor rating note (optional)',
                  hintText: 'Never shown to the vendor',
                ),
              ),
            ],
            const SizedBox(height: 8),
            Text(
              verifyOwnerPaysLine(
                approvedAmount: wo.approvedAmount,
                agreedAmount: wo.agreedAmount,
              ),
              style: Theme.of(context).textTheme.bodySmall,
            ),
            if (_error != null) ...[
              const SizedBox(height: 10),
              ErrorBox(_error!),
            ],
            const SizedBox(height: 14),
            FilledButton(
              key: const Key('verify-submit'),
              onPressed: _saving ? null : _submit,
              child: Text(_saving ? 'Saving…' : 'Verify'),
            ),
          ],
        ),
      ),
    );
  }
}

class _RateVendorSheet extends StatefulWidget {
  const _RateVendorSheet({
    required this.initialStars,
    required this.initialNote,
  });

  final int initialStars;
  final String initialNote;

  @override
  State<_RateVendorSheet> createState() => _RateVendorSheetState();
}

class _RateVendorSheetState extends State<_RateVendorSheet> {
  late int _stars = widget.initialStars;
  late final _noteCtrl = TextEditingController(text: widget.initialNote);

  @override
  void dispose() {
    _noteCtrl.dispose();
    super.dispose();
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
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text('Rate vendor', style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 8),
          Row(
            children: [
              for (var i = 1; i <= 5; i++)
                IconButton(
                  key: Key('rate-star-$i'),
                  onPressed: () => setState(() => _stars = i),
                  icon: Icon(
                    i <= _stars ? Icons.star : Icons.star_border,
                    color: HodiColors.warning,
                  ),
                ),
            ],
          ),
          const SizedBox(height: 8),
          TextField(
            key: const Key('rate-note'),
            controller: _noteCtrl,
            maxLines: 2,
            maxLength: workOrderMaxRatingNoteLength,
            decoration: const InputDecoration(
              hintText:
                  "Internal note about vendor's work (optional, never shown to vendor)",
            ),
          ),
          const SizedBox(height: 14),
          FilledButton(
            onPressed: () => Navigator.of(
              context,
            ).pop((stars: _stars, note: _noteCtrl.text)),
            child: const Text('Save rating'),
          ),
        ],
      ),
    );
  }
}
