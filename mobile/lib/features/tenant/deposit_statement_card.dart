import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_error.dart';
import '../../core/dates.dart';
import '../../core/files.dart';
import '../../core/money.dart';
import '../../core/providers.dart';
import '../../core/widgets/common.dart';
import 'home_scope.dart';
import 'tenant_api.dart';

/// Phase 14: the deposit statement after move-out. The tenant sees what is kept from their
/// deposit and why, then agrees or raises a concern. Mirrors
/// frontend/src/features/tenant/TenantDepositStatement.tsx.

typedef HomeStatement = ({Home home, DepositStatement statement});

/// Sent statements for the homes in scope that are on notice or ended.
final depositStatementsProvider =
    FutureProvider.autoDispose<List<HomeStatement>>((ref) async {
      final all = await ref.watch(allHomesProvider.future);
      final scope = ref.watch(homeScopeProvider);
      final api = ref.watch(tenantApiProvider);
      final homes = [
        for (final h in all.homes)
          if ((h.status == 'NOTICE' || h.status == 'ENDED') &&
              (scope is AllHomes ||
                  (scope is OneHome && scope.tenancyId == h.id)))
            h,
      ];
      final found = await Future.wait([
        for (final h in homes)
          api
              .depositStatement(h.tenantId, h.id)
              .then<HomeStatement?>(
                (s) => s == null ? null : (home: h, statement: s),
              )
              .catchError((_) => null),
      ]);
      return [for (final f in found) ?f];
    });

const deductionKindLabel = <String, String>{
  'DAMAGE': 'Damage',
  'CLEANING': 'Cleaning',
  'UNPAID_INVOICE': 'Unpaid invoice',
  'OTHER': 'Other',
};

/// "Refund due: KES …" or, when deductions exceed the deposit, "Still owed: KES …".
String statementOutcome(DepositStatement s) => s.stillOwed > 0
    ? 'Still owed: ${formatKes(s.stillOwed)}'
    : 'Refund due: ${formatKes(s.refundDue)}';

/// Null while the tenant still needs to answer.
String? statementStatusText(DepositStatement s, String orgName) {
  final on = formatNairobiDay(s.respondedAt);
  return switch (s.status) {
    'AGREED' => 'You agreed on $on.',
    'DISPUTED' => 'You raised a concern on $on. $orgName will be in touch.',
    'APPROVED' =>
      on.isNotEmpty
          ? 'You agreed on $on. Your refund is being prepared.'
          : 'Your deposit settlement is approved. Your refund is being prepared.',
    'PAID' =>
      s.refundDue > 0 &&
              s.refundPaidAt != null &&
              s.refundPaidAt!.isNotEmpty &&
              s.refundReference != null &&
              s.refundReference!.isNotEmpty
          ? 'Your refund of ${formatKes(s.refundDue)} was paid on '
                '${formatNairobiDay(s.refundPaidAt)} (${s.refundReference}).'
          : s.refundDue == 0
          ? 'Your deposit settlement is complete.'
          : 'Your refund has been paid.',
    _ => null,
  };
}

/// The same check as the server: 10 to 1000 characters.
String? checkConcern(String text) {
  final n = text.trim().length;
  return n < 10 || n > 1000
      ? 'Tell us what you disagree with (10 to 1000 characters).'
      : null;
}

class DepositStatementCard extends ConsumerStatefulWidget {
  const DepositStatementCard({
    super.key,
    required this.home,
    required this.statement,
  });
  final Home home;
  final DepositStatement statement;

  @override
  ConsumerState<DepositStatementCard> createState() =>
      _DepositStatementCardState();
}

class _DepositStatementCardState extends ConsumerState<DepositStatementCard> {
  final _concern = TextEditingController();
  bool _raising = false;
  bool _busy = false;
  String? _fieldError;
  String? _message;

  @override
  void dispose() {
    _concern.dispose();
    super.dispose();
  }

  Future<void> _answer({String? reason}) async {
    final h = widget.home;
    final s = widget.statement;
    setState(() {
      _busy = true;
      _message = null;
    });
    try {
      final api = ref.read(tenantApiProvider);
      if (reason == null) {
        await api.agreeDepositStatement(h.tenantId, h.id, s.sentAt);
      } else {
        await api.disputeDepositStatement(h.tenantId, h.id, s.sentAt, reason);
      }
      if (!mounted) return;
      setState(() => _raising = false);
      ref.invalidate(depositStatementsProvider);
    } on ApiError catch (e) {
      if (!mounted) return;
      if (e.code == 'DEPOSIT_SETTLEMENT_CHANGED') {
        setState(() {
          _raising = false;
          _message = 'The statement was updated. Please review it again.';
        });
        ref.invalidate(depositStatementsProvider);
        return;
      }
      setState(() {
        final field = e.fieldErrors['reason'];
        if (field != null) {
          _fieldError = field;
        } else {
          _message = e.message;
        }
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _sendConcern() {
    final problem = checkConcern(_concern.text);
    setState(() => _fieldError = problem);
    if (problem == null) _answer(reason: _concern.text.trim());
  }

  @override
  Widget build(BuildContext context) {
    final h = widget.home;
    final s = widget.statement;
    final status = statementStatusText(s, h.orgName);
    final theme = Theme.of(context);
    return SectionCard(
      key: Key('deposit-statement-${h.id}'),
      title: 'Deposit statement',
      children: [
        Text('${h.unit} · ${h.orgName}', style: theme.textTheme.bodySmall),
        if (_message != null) ...[
          const SizedBox(height: 8),
          Text(
            _message!,
            key: const Key('deposit-statement-message'),
            style: TextStyle(color: theme.colorScheme.error),
          ),
        ],
        const SizedBox(height: 8),
        if (s.lines.isEmpty) const Text('Nothing is kept from your deposit.'),
        for (final l in s.lines)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 6),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(l.reason, style: theme.textTheme.bodyLarge),
                      Text(
                        [
                          deductionKindLabel[l.kind] ?? l.kind,
                          ?l.invoiceNumber,
                          ?l.inspectionArea,
                        ].join(' · '),
                        style: theme.textTheme.bodySmall,
                      ),
                      if (l.photoUploadId != null)
                        _StatementPhoto(
                          path:
                              '${ref.read(tenantApiProvider).inspectionsPath(h.tenantId, h.id)}'
                              '/MOVE_OUT/photos/${Uri.encodeComponent(l.photoUploadId!)}',
                        ),
                    ],
                  ),
                ),
                const SizedBox(width: 8),
                Text(formatKes(l.amount)),
              ],
            ),
          ),
        const Divider(),
        _Fact('Deposit held', formatKes(s.held)),
        _Fact('Kept', formatKes(s.deductionsTotal)),
        const SizedBox(height: 6),
        Text(
          statementOutcome(s),
          key: const Key('deposit-statement-outcome'),
          style: theme.textTheme.titleMedium,
        ),
        if (s.note != null && s.note!.isNotEmpty) ...[
          const SizedBox(height: 6),
          Text(s.note!),
        ],
        const SizedBox(height: 10),
        if (status != null) ...[
          Text(status, key: const Key('deposit-statement-status')),
          if (s.status == 'APPROVED' || s.status == 'PAID') ...[
            const SizedBox(height: 8),
            OutlinedButton.icon(
              key: const Key('deposit-statement-pdf'),
              onPressed: () {
                final api = ref.read(tenantApiProvider);
                openApiPdf(
                  ref.read(apiClientProvider),
                  '${api.depositStatementPath(h.tenantId, h.id)}/pdf',
                  'Move-out-statement-${h.unit}.pdf',
                ).catchError((Object _) {
                  if (context.mounted) {
                    showMessage(
                      context,
                      'Couldn’t open the move-out statement.',
                    );
                  }
                });
              },
              icon: const Icon(Icons.picture_as_pdf_outlined, size: 18),
              label: const Text('Download move-out statement'),
            ),
          ],
        ] else if (!_raising)
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              FilledButton(
                key: const Key('deposit-statement-agree'),
                onPressed: _busy ? null : () => _answer(),
                child: const Text('I agree'),
              ),
              OutlinedButton(
                key: const Key('deposit-statement-raise'),
                onPressed: _busy
                    ? null
                    : () => setState(() {
                        _raising = true;
                        _fieldError = null;
                      }),
                child: const Text('Raise a concern'),
              ),
            ],
          )
        else ...[
          TextField(
            key: const Key('deposit-statement-concern'),
            controller: _concern,
            maxLines: 3,
            maxLength: 1000,
            decoration: InputDecoration(
              labelText: 'What do you disagree with?',
              errorText: _fieldError,
            ),
          ),
          Wrap(
            spacing: 8,
            children: [
              FilledButton(
                key: const Key('deposit-statement-send-concern'),
                onPressed: _busy ? null : _sendConcern,
                child: const Text('Send'),
              ),
              TextButton(
                onPressed: _busy
                    ? null
                    : () => setState(() => _raising = false),
                child: const Text('Cancel'),
              ),
            ],
          ),
        ],
      ],
    );
  }
}

class _Fact extends StatelessWidget {
  const _Fact(this.label, this.value);
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 2),
    child: Row(
      children: [
        Expanded(child: Text(label)),
        Text(value),
      ],
    ),
  );
}

final _statementPhotoProvider = FutureProvider.autoDispose
    .family<Uint8List, String>(
      (ref, path) => ref.watch(apiClientProvider).bytes(path),
    );

/// The move-out inspection photo behind a damage line (loaded with the tenant's session);
/// nothing is shown if it can't be loaded.
class _StatementPhoto extends ConsumerWidget {
  const _StatementPhoto({required this.path});
  final String path;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final data = ref.watch(_statementPhotoProvider(path)).valueOrNull;
    if (data == null) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(top: 6),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(8),
        child: Image.memory(data, height: 96, fit: BoxFit.cover),
      ),
    );
  }
}
