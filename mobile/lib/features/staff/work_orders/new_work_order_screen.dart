import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/api/api_error.dart';
import '../../../core/theme.dart';
import '../../../core/widgets/common.dart';
import '../staff_api.dart';
import '../staff_models.dart';
import '../staff_widgets.dart';
import 'work_order_api.dart';
import 'work_order_rules.dart';

int _hasTrade(Json vendor, String? category) {
  if (category == null || category.isEmpty) return 0;
  final trades = vendor['trades'] as List?;
  return trades != null && trades.contains(category) ? 1 : 0;
}

/// Full-screen form for creating a work order on a maintenance request.
class NewWorkOrderScreen extends ConsumerStatefulWidget {
  const NewWorkOrderScreen({super.key, required this.requestId, this.category});

  final String requestId;
  final String? category;

  @override
  ConsumerState<NewWorkOrderScreen> createState() => _NewWorkOrderScreenState();
}

class _NewWorkOrderScreenState extends ConsumerState<NewWorkOrderScreen> {
  String _vendorId = '';
  final _instructionsCtrl = TextEditingController();
  final _priceCtrl = TextEditingController();
  bool _quoteRequired = true;
  bool _sendNow = true;
  bool _touched = false;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _instructionsCtrl.addListener(_onFieldChanged);
    _priceCtrl.addListener(_onFieldChanged);
  }

  void _onFieldChanged() {
    if (!mounted) return;
    setState(() => _touched = true);
  }

  @override
  void dispose() {
    _instructionsCtrl.removeListener(_onFieldChanged);
    _priceCtrl.removeListener(_onFieldChanged);
    _instructionsCtrl.dispose();
    _priceCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final check = isNewWorkOrderFormValid(
      vendorId: _vendorId,
      quoteRequired: _quoteRequired,
      agreedAmountShillings: _priceCtrl.text,
      instructions: _instructionsCtrl.text,
    );
    if (!check.valid || _saving) {
      setState(() => _touched = true);
      return;
    }
    setState(() => _saving = true);
    try {
      final created = await ref
          .read(workOrderApiProvider)
          .create(
            widget.requestId,
            vendorId: _vendorId,
            quoteRequired: _quoteRequired,
            send: _sendNow,
            instructions: _instructionsCtrl.text,
            agreedAmount: _quoteRequired ? null : check.agreedAmountMinor,
          );
      ref.read(listsVersionProvider.notifier).state++;
      ref.invalidate(todayProvider);
      if (!mounted) return;
      final msg = created.status == 'SENT'
          ? (created.vendorNotified
                ? 'Work order ${created.number} sent to ${created.vendor.name}.'
                : "Work order ${created.number} created. SMS couldn't be sent — share the link directly.")
          : 'Draft work order ${created.number} saved.';
      showMessage(context, msg);
      Navigator.of(context).pop(true);
    } on ApiError catch (e) {
      if (mounted) showMessage(context, staffErrorMessage(e));
    } catch (e) {
      if (mounted) showMessage(context, messageOf(e));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final vendorsAsync = ref.watch(vendorsProvider);
    final check = isNewWorkOrderFormValid(
      vendorId: _vendorId,
      quoteRequired: _quoteRequired,
      agreedAmountShillings: _priceCtrl.text,
      instructions: _instructionsCtrl.text,
    );

    return Scaffold(
      appBar: AppBar(title: const Text('New work order')),
      body: vendorsAsync.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => ErrorState(
          message: messageOf(e),
          onRetry: () => ref.invalidate(vendorsProvider),
        ),
        data: (loaded) {
          final vendors = [...loaded]
            ..sort(
              (a, b) =>
                  _hasTrade(b, widget.category) - _hasTrade(a, widget.category),
            );
          final selectedVendor = vendors.any((v) => v['id'] == _vendorId)
              ? _vendorId
              : null;

          return ListView(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
            children: [
              DropdownButtonFormField<String>(
                key: const Key('new-wo-vendor'),
                isExpanded: true,
                initialValue: selectedVendor,
                decoration: const InputDecoration(labelText: 'Vendor'),
                items: [
                  for (final v in vendors)
                    DropdownMenuItem(
                      value: v['id'] as String,
                      child: Text(
                        '${v['name']} (${v['phone']})',
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                ],
                onChanged: _saving
                    ? null
                    : (v) => setState(() {
                        _vendorId = v ?? '';
                        _touched = true;
                      }),
              ),
              const SizedBox(height: 12),
              TextField(
                key: const Key('new-wo-instructions'),
                controller: _instructionsCtrl,
                enabled: !_saving,
                maxLines: 3,
                decoration: const InputDecoration(
                  labelText: 'Instructions (optional)',
                  hintText: 'Scope of work, access hours or materials…',
                ),
              ),
              const SizedBox(height: 8),
              SwitchListTile(
                key: const Key('new-wo-quote-switch'),
                contentPadding: EdgeInsets.zero,
                title: const Text('Ask for a quote'),
                value: _quoteRequired,
                onChanged: _saving
                    ? null
                    : (v) => setState(() {
                        _quoteRequired = v;
                        _touched = true;
                        if (v) _priceCtrl.clear();
                      }),
              ),
              if (!_quoteRequired) ...[
                const SizedBox(height: 4),
                TextField(
                  key: const Key('new-wo-price'),
                  controller: _priceCtrl,
                  enabled: !_saving,
                  keyboardType: const TextInputType.numberWithOptions(
                    decimal: true,
                  ),
                  decoration: const InputDecoration(
                    labelText: 'Fixed price (KES)',
                    hintText: 'e.g. 2500',
                  ),
                ),
                const SizedBox(height: 8),
              ],
              SwitchListTile(
                key: const Key('new-wo-send-switch'),
                contentPadding: EdgeInsets.zero,
                title: const Text('Send now'),
                value: _sendNow,
                onChanged: _saving ? null : (v) => setState(() => _sendNow = v),
              ),
              if (_touched && !check.valid && check.error != null) ...[
                const SizedBox(height: 8),
                Text(
                  check.error!,
                  style: const TextStyle(
                    color: HodiColors.danger,
                    fontSize: 13,
                  ),
                ),
              ],
              const SizedBox(height: 16),
              FilledButton(
                key: const Key('new-wo-submit'),
                onPressed: _saving || !check.valid ? null : _submit,
                child: Text(
                  _saving
                      ? 'Saving…'
                      : (_sendNow ? 'Send work order' : 'Save draft'),
                ),
              ),
            ],
          );
        },
      ),
    );
  }
}
