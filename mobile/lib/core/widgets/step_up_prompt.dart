import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/api_error.dart';
import '../auth/session_controller.dart';

/// Prompts the signed-in person for a fresh 6-digit step-up code and resolves with the
/// `X-Step-Up` grant, or `null` if they cancel.
typedef StepUpPrompt = Future<String?> Function(BuildContext context);

/// Runs [run] with `null` first; if the server answers `STEP_UP_REQUIRED`, asks once via
/// [prompt] (defaulting to [promptForStepUp]) and repeats [run] once with the grant.
/// Any other error, or a cancelled dialog, is passed through unchanged; never retries twice.
Future<T> withStepUp<T>(
  BuildContext context,
  Future<T> Function(String? stepUpToken) run, {
  StepUpPrompt? prompt,
}) async {
  String? token;
  try {
    return await run(null);
  } on ApiError catch (e) {
    if (e.code != 'STEP_UP_REQUIRED') rethrow;
    if (!context.mounted) rethrow;
    token = await (prompt ?? promptForStepUp)(context);
    if (token == null) rethrow;
  }
  return run(token);
}

/// Opens the step-up verification dialog and returns the `X-Step-Up` grant, or `null` on cancel.
Future<String?> promptForStepUp(BuildContext context) {
  return showDialog<String>(
    context: context,
    barrierDismissible: false,
    builder: (_) => const StepUpCodeDialog(),
  );
}

/// Dialog used by [promptForStepUp]. Requests a sent code on open, while keeping the 6-digit
/// input usable even if sending fails (so an authenticator app code still works).
class StepUpCodeDialog extends ConsumerStatefulWidget {
  const StepUpCodeDialog({super.key, this.requestCode, this.verifyCode});

  final Future<void> Function()? requestCode;
  final Future<String> Function(String code)? verifyCode;

  @override
  ConsumerState<StepUpCodeDialog> createState() => _StepUpCodeDialogState();
}

class _StepUpCodeDialogState extends ConsumerState<StepUpCodeDialog> {
  final _code = TextEditingController();
  bool _sending = false;
  bool _verifying = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    unawaited(_sendCode());
  }

  @override
  void dispose() {
    _code.dispose();
    super.dispose();
  }

  Future<void> _sendCode() async {
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      final req =
          widget.requestCode ??
          () => ref.read(sessionProvider.notifier).requestStepUp();
      await req();
    } on Object catch (e) {
      if (mounted) setState(() => _error = messageOf(e));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _confirm() async {
    final digits = _code.text.trim();
    if (!RegExp(r'^\d{6}$').hasMatch(digits)) {
      setState(() => _error = 'Enter the 6-digit code.');
      return;
    }
    setState(() {
      _verifying = true;
      _error = null;
    });
    try {
      final verify =
          widget.verifyCode ??
          (c) => ref.read(sessionProvider.notifier).verifyStepUp(c);
      final grant = await verify(digits);
      if (mounted) Navigator.of(context).pop(grant);
    } on Object catch (e) {
      if (mounted) {
        setState(() {
          _error = e is ApiError
              ? (e.fieldErrors['code'] ?? e.message)
              : messageOf(e);
          _verifying = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return AlertDialog(
      title: const Text('Confirm it’s you'),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text(
              'Enter the 6-digit code we sent you, or the code from your authenticator app.',
            ),
            const SizedBox(height: 12),
            TextField(
              key: const Key('step-up-code-input'),
              controller: _code,
              autofocus: true,
              enabled: !_verifying,
              keyboardType: TextInputType.number,
              maxLength: 6,
              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
              decoration: const InputDecoration(
                labelText: '6-digit code',
                counterText: '',
              ),
              onSubmitted: (_) {
                if (!_verifying) unawaited(_confirm());
              },
            ),
            if (_error != null) ...[
              const SizedBox(height: 8),
              Text(
                _error!,
                key: const Key('step-up-error'),
                style: TextStyle(color: theme.colorScheme.error, fontSize: 13),
              ),
            ],
            const SizedBox(height: 4),
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton(
                key: const Key('step-up-resend'),
                onPressed: _sending || _verifying ? null : _sendCode,
                child: Text(_sending ? 'Sending…' : 'Send a new code'),
              ),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          key: const Key('step-up-cancel'),
          onPressed: _verifying ? null : () => Navigator.of(context).pop(),
          child: const Text('Cancel'),
        ),
        FilledButton(
          key: const Key('step-up-confirm'),
          onPressed: _verifying ? null : _confirm,
          child: Text(_verifying ? 'Checking…' : 'Confirm'),
        ),
      ],
    );
  }
}
