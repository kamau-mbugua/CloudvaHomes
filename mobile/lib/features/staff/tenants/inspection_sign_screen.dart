import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/api/api_error.dart';
import '../../../core/dates.dart';
import '../../../core/widgets/common.dart';
import '../inspections.dart';
import '../staff_api.dart';
import '../staff_widgets.dart';

/// Tenant signing screen on the caretaker's phone (phase 19, slice 7):
/// read-only summary of the saved inspection, consent checkbox, typed name,
/// optional drawn signature pad (memory-only, exported as PNG <= 800 px wide),
/// and 6-digit SMS code sent to the tenant's phone.
class InspectionSignScreen extends ConsumerStatefulWidget {
  const InspectionSignScreen({
    super.key,
    required this.tenancyId,
    required this.inspection,
    this.moveIn,
    required this.title,
  });

  final String tenancyId;
  final Inspection inspection;
  final Inspection? moveIn;
  final String title;

  @override
  ConsumerState<InspectionSignScreen> createState() =>
      _InspectionSignScreenState();
}

class _InspectionSignScreenState extends ConsumerState<InspectionSignScreen> {
  final _typedName = TextEditingController();
  final _code = TextEditingController();
  final List<List<Offset>> _strokes = [];

  Size _padSize = const Size(320, 140);
  bool _consent = false;
  String? _sentTo;
  int _cooldown = 0;
  Timer? _cooldownTimer;
  bool _sendingCode = false;
  bool _signing = false;
  Map<String, String> _fieldErrors = {};
  String? _generalError;

  bool get _hasDrawing => _strokes.any((s) => s.isNotEmpty);

  @override
  void dispose() {
    _cooldownTimer?.cancel();
    _strokes.clear();
    _typedName.dispose();
    _code.dispose();
    super.dispose();
  }

  void _startCooldown() {
    _cooldownTimer?.cancel();
    setState(() => _cooldown = 60);
    _cooldownTimer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) {
        t.cancel();
        return;
      }
      if (_cooldown <= 1) {
        t.cancel();
        setState(() => _cooldown = 0);
      } else {
        setState(() => _cooldown -= 1);
      }
    });
  }

  Future<void> _sendCode() async {
    if (_sendingCode || _cooldown > 0) return;
    setState(() {
      _sendingCode = true;
      _generalError = null;
    });
    try {
      final res = await ref
          .read(staffApiProvider)
          .sendInspectionSignCode(widget.tenancyId, widget.inspection.kind);
      if (!mounted) return;
      setState(() => _sentTo = res.sentTo);
      _startCooldown();
    } on ApiError catch (e) {
      if (!mounted) return;
      setState(() => _generalError = _mapError(e));
    } finally {
      if (mounted) setState(() => _sendingCode = false);
    }
  }

  String _mapError(ApiError e) {
    if (e.isNetworkError) return 'Signing needs a connection.';
    if (e.code == 'INSPECTION_CHANGED') {
      return 'The inspection changed. Go back and open it again.';
    }
    if (e.status == 429) return e.message;
    return staffErrorMessage(e);
  }

  Future<String?> _exportSignaturePngBase64() async {
    if (!_hasDrawing) return null;
    final srcW = _padSize.width > 0 ? _padSize.width : 320.0;
    final srcH = _padSize.height > 0 ? _padSize.height : 140.0;
    final outW = math.min(800, srcW.round());
    final scale = outW / srcW;
    final outH = math.max(1, (srcH * scale).round());

    final recorder = ui.PictureRecorder();
    final canvas = Canvas(recorder);
    canvas.drawRect(
      Rect.fromLTWH(0, 0, outW.toDouble(), outH.toDouble()),
      Paint()..color = Colors.white,
    );
    canvas.scale(scale);
    _paintStrokes(canvas, _strokes);
    final picture = recorder.endRecording();
    final image = await picture.toImage(outW, outH);
    try {
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      if (bytes == null) return null;
      return base64Encode(bytes.buffer.asUint8List());
    } finally {
      image.dispose();
      picture.dispose();
    }
  }

  Future<void> _submit() async {
    final errors = <String, String>{};
    if (!_consent) {
      errors['consent'] = 'Confirm the inspection before signing.';
    }
    if (_typedName.text.trim().length < 2) {
      errors['typedName'] = 'Enter your full name.';
    }
    if (_code.text.trim().isEmpty) {
      errors['code'] = 'Enter the 6-digit code sent by SMS.';
    }
    setState(() {
      _fieldErrors = errors;
      _generalError = null;
    });
    if (errors.isNotEmpty) return;

    setState(() => _signing = true);
    try {
      final drawnSignature = await _exportSignaturePngBase64();
      await ref
          .read(staffApiProvider)
          .signInspection(widget.tenancyId, widget.inspection.kind, {
            'code': _code.text.trim(),
            'typedName': _typedName.text.trim(),
            'consent': true,
            'baseVersion': widget.inspection.updatedAt ?? '',
            'drawnSignature': ?drawnSignature,
          });
      if (!mounted) return;
      _strokes.clear();
      Navigator.of(context).pop(true);
    } on ApiError catch (e) {
      if (!mounted) return;
      if (e.isNetworkError ||
          e.code == 'INSPECTION_CHANGED' ||
          e.status == 429) {
        setState(() => _generalError = _mapError(e));
        return;
      }
      final fe = e.fieldErrors;
      if (fe.isNotEmpty) {
        setState(() {
          _fieldErrors = fe;
          _generalError = null;
        });
      } else {
        setState(() => _generalError = _mapError(e));
      }
    } finally {
      if (mounted) setState(() => _signing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final insp = widget.inspection;
    final dateLabel = formatDay(insp.inspectedOn);
    final before = {
      for (final m in widget.moveIn?.items ?? const <InspectionItem>[])
        m.area.trim().toLowerCase(): m.condition,
    };
    final worse = {
      for (final r in compareItems(
        widget.moveIn?.items ?? const [],
        insp.items,
      ))
        if (r.worse) r.area.trim().toLowerCase(),
    };

    final sendButtonLabel = _sendingCode
        ? 'Sending…'
        : _cooldown > 0
        ? 'Resend code in ${_cooldown}s'
        : (_sentTo != null ? 'Send code to $_sentTo' : 'Send code');

    return Scaffold(
      appBar: KodiHubAppBar(
        title: Text(
          insp.kind == 'MOVE_OUT'
              ? 'Sign move-out inspection'
              : 'Sign move-in inspection',
        ),
        subtitle: widget.title.isEmpty ? null : widget.title,
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          SectionCard(
            title: 'Inspection checklist · $dateLabel',
            children: [
              for (final (idx, item) in insp.items.indexed) ...[
                if (idx > 0) const Divider(height: 12),
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            item.area,
                            style: const TextStyle(fontWeight: FontWeight.w700),
                          ),
                          if (before[item.area.trim().toLowerCase()]
                              case final was?)
                            Text(
                              'At move-in: ${conditionLabel[was] ?? was}'
                              '${worse.contains(item.area.trim().toLowerCase()) ? ' — worse now' : ''}',
                              style: TextStyle(
                                fontSize: 12.5,
                                color:
                                    worse.contains(
                                      item.area.trim().toLowerCase(),
                                    )
                                    ? scheme.error
                                    : scheme.onSurfaceVariant,
                              ),
                            ),
                          if (item.note != null && item.note!.trim().isNotEmpty)
                            Text(
                              item.note!.trim(),
                              style: TextStyle(
                                fontSize: 13,
                                color: scheme.onSurfaceVariant,
                              ),
                            ),
                        ],
                      ),
                    ),
                    StatusChip(
                      conditionLabel[item.condition] ?? item.condition,
                    ),
                  ],
                ),
              ],
              if (insp.notes != null && insp.notes!.trim().isNotEmpty) ...[
                const Divider(height: 16),
                Text(
                  insp.notes!.trim(),
                  style: TextStyle(color: scheme.onSurfaceVariant),
                ),
              ],
            ],
          ),
          const SizedBox(height: 12),
          CheckboxListTile(
            key: const Key('sign-consent'),
            contentPadding: EdgeInsets.zero,
            controlAffinity: ListTileControlAffinity.leading,
            value: _consent,
            onChanged: (v) => setState(() {
              _consent = v ?? false;
              _fieldErrors.remove('consent');
            }),
            title: Text(
              'I confirm this is the condition of the unit on $dateLabel.',
            ),
            subtitle: _fieldErrors['consent'] != null
                ? Text(
                    _fieldErrors['consent']!,
                    style: TextStyle(color: scheme.error),
                  )
                : null,
          ),
          const SizedBox(height: 8),
          TextField(
            key: const Key('sign-typed-name'),
            controller: _typedName,
            textCapitalization: TextCapitalization.words,
            decoration: InputDecoration(
              labelText: 'Your full name',
              errorText: _fieldErrors['typedName'],
            ),
            onChanged: (_) {
              if (_fieldErrors['typedName'] != null) {
                setState(() => _fieldErrors.remove('typedName'));
              }
            },
          ),
          const SizedBox(height: 16),
          Row(
            children: [
              const Expanded(
                child: Text(
                  'Signature (optional)',
                  style: TextStyle(fontWeight: FontWeight.w600),
                ),
              ),
              TextButton(
                onPressed: _hasDrawing
                    ? () => setState(() {
                        _strokes.clear();
                        _fieldErrors.remove('drawnSignature');
                      })
                    : null,
                child: const Text('Clear'),
              ),
            ],
          ),
          LayoutBuilder(
            builder: (context, constraints) {
              final width = constraints.maxWidth.isFinite
                  ? constraints.maxWidth
                  : 320.0;
              _padSize = Size(width, 140);
              return Container(
                height: 140,
                decoration: BoxDecoration(
                  color: Colors.white,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: scheme.outlineVariant),
                ),
                clipBehavior: Clip.hardEdge,
                child: GestureDetector(
                  key: const Key('signature-pad'),
                  behavior: HitTestBehavior.opaque,
                  onPanStart: (d) => setState(() {
                    _strokes.add([d.localPosition]);
                  }),
                  onPanUpdate: (d) => setState(() {
                    if (_strokes.isEmpty) {
                      _strokes.add([d.localPosition]);
                    } else {
                      _strokes.last.add(d.localPosition);
                    }
                  }),
                  child: CustomPaint(
                    size: Size(width, 140),
                    painter: _SignaturePadPainter(_strokes),
                  ),
                ),
              );
            },
          ),
          if (_fieldErrors['drawnSignature'] != null) ...[
            const SizedBox(height: 4),
            Text(
              _fieldErrors['drawnSignature']!,
              style: TextStyle(color: scheme.error, fontSize: 12),
            ),
          ],
          const SizedBox(height: 16),
          OutlinedButton.icon(
            key: const Key('sign-send-code'),
            icon: const Icon(Icons.sms_outlined, size: 18),
            label: Text(sendButtonLabel),
            onPressed: _sendingCode || _cooldown > 0 ? null : _sendCode,
          ),
          if (_sentTo != null) ...[
            const SizedBox(height: 6),
            Text(
              'Code sent to $_sentTo',
              style: TextStyle(fontSize: 13, color: scheme.onSurfaceVariant),
            ),
          ],
          const SizedBox(height: 12),
          TextField(
            key: const Key('sign-code'),
            controller: _code,
            keyboardType: TextInputType.number,
            maxLength: 6,
            decoration: InputDecoration(
              labelText: '6-digit code',
              counterText: '',
              errorText: _fieldErrors['code'],
            ),
            onChanged: (_) {
              if (_fieldErrors['code'] != null) {
                setState(() => _fieldErrors.remove('code'));
              }
            },
          ),
          if (_generalError != null) ...[
            const SizedBox(height: 12),
            ErrorBox(_generalError!),
          ],
          const SizedBox(height: 16),
          FilledButton(
            key: const Key('sign-submit'),
            onPressed: _signing ? null : _submit,
            child: Text(_signing ? 'Signing…' : 'Sign'),
          ),
        ],
      ),
    );
  }
}

void _paintStrokes(Canvas canvas, List<List<Offset>> strokes) {
  final paint = Paint()
    ..color = const Color(0xFF0A2540)
    ..strokeWidth = 2.5
    ..strokeCap = StrokeCap.round
    ..strokeJoin = StrokeJoin.round
    ..style = PaintingStyle.stroke;

  for (final stroke in strokes) {
    if (stroke.isEmpty) continue;
    if (stroke.length == 1) {
      canvas.drawCircle(
        stroke.first,
        1.5,
        Paint()..color = const Color(0xFF0A2540),
      );
      continue;
    }
    final path = Path()..moveTo(stroke.first.dx, stroke.first.dy);
    for (var i = 1; i < stroke.length; i++) {
      path.lineTo(stroke[i].dx, stroke[i].dy);
    }
    canvas.drawPath(path, paint);
  }
}

class _SignaturePadPainter extends CustomPainter {
  _SignaturePadPainter(this.strokes);
  final List<List<Offset>> strokes;

  @override
  void paint(Canvas canvas, Size size) => _paintStrokes(canvas, strokes);

  @override
  bool shouldRepaint(covariant _SignaturePadPainter oldDelegate) => true;
}
