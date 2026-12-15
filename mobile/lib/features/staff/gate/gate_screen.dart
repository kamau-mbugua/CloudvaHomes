import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_image_compress/flutter_image_compress.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';

import '../../../core/api/api_error.dart';
import '../../../core/auth/session_controller.dart';
import '../../../core/dates.dart';
import '../../../core/theme.dart';
import '../../../core/widgets/account_sheet.dart';
import '../../../core/widgets/common.dart';
import '../../../core/widgets/phone_field.dart';
import '../more/photo.dart';
import '../staff_api.dart';
import 'gate_api.dart';
import 'gate_rules.dart';
import 'qr_scan_page.dart';

/// Seam for taking a walk-in visitor photo (camera only) so widget tests can supply
/// bytes without a camera.
typedef WalkInCameraFn = Future<Uint8List?> Function(BuildContext context);

final walkInCameraProvider = Provider<WalkInCameraFn>(
  (_) => captureWalkInPhoto,
);

/// Opens the camera (never the gallery), shrinks and re-encodes as JPEG like [pickPhoto],
/// and deletes the picker's temporary file once the bytes are read.
Future<Uint8List?> captureWalkInPhoto(BuildContext context) async {
  XFile? file;
  try {
    file = await ImagePicker().pickImage(
      source: ImageSource.camera,
      maxWidth: maxPhotoSide.toDouble(),
      maxHeight: maxPhotoSide.toDouble(),
    );
    if (file == null) return null;
    final jpeg = await FlutterImageCompress.compressWithFile(
      file.path,
      minWidth: maxPhotoSide,
      minHeight: maxPhotoSide,
      quality: 80,
      format: CompressFormat.jpeg,
    );
    if (jpeg == null && context.mounted) {
      showMessage(context, 'Couldn’t read that photo. Try another.');
    }
    return jpeg;
  } catch (_) {
    if (context.mounted) {
      showMessage(
        context,
        'Couldn’t open the camera. Check the app’s permissions in Settings.',
      );
    }
    return null;
  } finally {
    if (file != null) {
      try {
        await File(file.path).delete();
      } catch (_) {
        // Ignore if the OS already removed the temporary file.
      }
    }
  }
}

enum _GateMode { pass, walkIn }

/// Full-screen gate console for guards and staff with `gate:record`.
/// All data is loaded live (never placed in the offline cache).
class GateScreen extends ConsumerStatefulWidget {
  const GateScreen({super.key});

  @override
  ConsumerState<GateScreen> createState() => _GateScreenState();
}

class _GateScreenState extends ConsumerState<GateScreen> {
  // Properties
  List<GateProperty> _properties = const [];
  bool _loadingProperties = true;
  String? _propertiesError;
  String? _propertyId;

  // Mode
  _GateMode _mode = _GateMode.pass;

  // Pass / QR check
  final _codeCtrl = TextEditingController();
  final _plateCtrl = TextEditingController();
  bool _checking = false;
  bool _recordingEntry = false;
  GateCheckResult? _checkResult;

  // Walk-ins form & list
  List<GateUnitOption> _units = const [];
  bool _unitsLoadedForProperty = false;
  String? _walkInUnitId;
  final _walkInNameCtrl = TextEditingController();
  final _walkInPhoneCtrl = TextEditingController();
  final _walkInPlateCtrl = TextEditingController();
  final _walkInReasonCtrl = TextEditingController();
  Uint8List? _walkInPhoto;
  bool _creatingWalkIn = false;

  List<GateWalkIn> _walkIns = const [];
  bool _visitorPhotosEnabled = false;
  int _visitorPhotoDays = defaultVisitorPhotoDays;
  String? _busyWalkInId;

  // In-memory photos for visible walk-in cards (fetched once per walk-in id).
  final Map<String, Uint8List> _cardPhotos = {};
  final Set<String> _cardPhotosFetching = {};

  // Inside now
  List<GateInsideItem> _inside = const [];
  String? _insideError;
  String? _exitingEntryId;

  // Single 5-second reload timer while any walk-in is PENDING with no entry.
  Timer? _walkInTimer;
  bool _walkInsPolling = false;

  @override
  void initState() {
    super.initState();
    _codeCtrl.addListener(_onFormChanged);
    _walkInNameCtrl.addListener(_onFormChanged);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) unawaited(_loadProperties());
    });
  }

  void _onFormChanged() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    _walkInTimer?.cancel();
    _walkInTimer = null;
    _codeCtrl.removeListener(_onFormChanged);
    _walkInNameCtrl.removeListener(_onFormChanged);
    _codeCtrl.dispose();
    _plateCtrl.dispose();
    _walkInNameCtrl.dispose();
    _walkInPhoneCtrl.dispose();
    _walkInPlateCtrl.dispose();
    _walkInReasonCtrl.dispose();
    super.dispose();
  }

  Future<void> _loadProperties() async {
    setState(() {
      _loadingProperties = true;
      _propertiesError = null;
    });
    try {
      final props = await ref.read(gateApiProvider).enabledProperties();
      if (!mounted) return;
      String? stored;
      final userId = ref.read(sessionProvider).valueOrNull?.user.id;
      if (userId != null && props.length > 1) {
        stored = await ref
            .read(gatePropertyStoreProvider)
            .read(gatePropertyKey(userId));
      }
      if (!mounted) return;
      final chosen = props.isEmpty
          ? null
          : (stored != null && props.any((p) => p.id == stored)
                ? stored
                : props.first.id);
      setState(() {
        _properties = props;
        _propertyId = chosen;
        _loadingProperties = false;
        _propertiesError = null;
      });
      if (chosen != null) {
        await _loadForProperty(chosen);
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loadingProperties = false;
        _propertiesError = messageOf(e);
      });
    }
  }

  Future<void> _selectProperty(String id) async {
    if (id == _propertyId) return;
    _walkInTimer?.cancel();
    _walkInTimer = null;
    setState(() {
      _propertyId = id;
      _checkResult = null;
      _codeCtrl.clear();
      _plateCtrl.clear();
      _walkInUnitId = null;
      _walkInPhoto = null;
      _units = const [];
      _unitsLoadedForProperty = false;
      _walkIns = const [];
      _cardPhotos.clear();
      _cardPhotosFetching.clear();
      _inside = const [];
      _insideError = null;
    });
    final userId = ref.read(sessionProvider).valueOrNull?.user.id;
    if (userId != null) {
      unawaited(
        ref.read(gatePropertyStoreProvider).write(gatePropertyKey(userId), id),
      );
    }
    await _loadForProperty(id);
  }

  Future<void> _loadForProperty(String propertyId) async {
    await Future.wait([
      _loadInside(propertyId),
      _loadWalkIns(propertyId),
      if (_mode == _GateMode.walkIn) _loadUnits(propertyId),
    ]);
  }

  Future<void> _refreshAll() async {
    final pid = _propertyId;
    if (pid == null) {
      await _loadProperties();
      return;
    }
    await _loadForProperty(pid);
  }

  Future<void> _loadInside(String propertyId) async {
    try {
      final rows = await ref.read(gateApiProvider).inside(propertyId);
      if (!mounted || _propertyId != propertyId) return;
      setState(() {
        _inside = rows;
        _insideError = null;
      });
    } catch (e) {
      if (!mounted || _propertyId != propertyId) return;
      setState(() => _insideError = messageOf(e));
    }
  }

  Future<void> _loadUnits(String propertyId) async {
    try {
      final list = await ref.read(gateApiProvider).units(propertyId);
      if (!mounted || _propertyId != propertyId) return;
      setState(() {
        _units = list;
        _unitsLoadedForProperty = true;
        if (_walkInUnitId != null && !list.any((u) => u.id == _walkInUnitId)) {
          _walkInUnitId = null;
        }
      });
    } catch (e) {
      if (!mounted || _propertyId != propertyId) return;
      showMessage(context, messageOf(e));
    }
  }

  Future<void> _loadWalkIns(String propertyId) async {
    try {
      final res = await ref.read(gateApiProvider).walkIns(propertyId);
      if (!mounted || _propertyId != propertyId) return;
      setState(() {
        _walkIns = res.data;
        _visitorPhotosEnabled = res.meta.visitorPhotos;
        _visitorPhotoDays = res.meta.visitorPhotoDays;
      });
      _reconcileCardPhotos(propertyId);
      _syncWalkInTimer();
    } catch (_) {
      // Keep current list on transient poll failure.
    }
  }

  void _syncWalkInTimer() {
    final hasPending =
        _propertyId != null &&
        _walkIns.any((w) => w.status == 'PENDING' && w.entryEventId == null);
    if (hasPending) {
      _walkInTimer ??= Timer.periodic(
        const Duration(seconds: 5),
        (_) => unawaited(_pollWalkIns()),
      );
    } else {
      _walkInTimer?.cancel();
      _walkInTimer = null;
    }
  }

  Future<void> _pollWalkIns() async {
    final pid = _propertyId;
    if (_walkInsPolling || !mounted || pid == null) return;
    _walkInsPolling = true;
    try {
      await _loadWalkIns(pid);
    } finally {
      _walkInsPolling = false;
    }
  }

  void _reconcileCardPhotos(String propertyId) {
    final active = <String, String>{};
    for (final w in _walkIns) {
      if (w.entryEventId == null &&
          w.hasPhoto &&
          w.photoUploadId != null &&
          w.photoUploadId!.isNotEmpty) {
        active[w.id] = w.photoUploadId!;
      }
    }

    final stale = [
      for (final id in _cardPhotos.keys)
        if (!active.containsKey(id)) id,
    ];
    if (stale.isNotEmpty && mounted) {
      setState(() {
        for (final id in stale) {
          _cardPhotos.remove(id);
        }
      });
    }

    for (final entry in active.entries) {
      final walkInId = entry.key;
      final uploadId = entry.value;
      if (_cardPhotos.containsKey(walkInId) ||
          _cardPhotosFetching.contains(walkInId)) {
        continue;
      }
      _cardPhotosFetching.add(walkInId);
      unawaited(_fetchCardPhoto(propertyId, walkInId, uploadId));
    }
  }

  Future<void> _fetchCardPhoto(
    String propertyId,
    String walkInId,
    String uploadId,
  ) async {
    try {
      final bytes = await ref.read(gateApiProvider).uploadPhotoBytes(uploadId);
      if (!mounted || _propertyId != propertyId) return;
      final stillVisible = _walkIns.any(
        (w) =>
            w.id == walkInId &&
            w.entryEventId == null &&
            w.hasPhoto &&
            w.photoUploadId == uploadId,
      );
      if (stillVisible) {
        setState(() => _cardPhotos[walkInId] = bytes);
      }
    } catch (_) {
      // Photo is optional; leave card usable.
    } finally {
      _cardPhotosFetching.remove(walkInId);
    }
  }

  Future<void> _setMode(_GateMode next) async {
    if (_mode == next) return;
    setState(() => _mode = next);
    final pid = _propertyId;
    if (next == _GateMode.walkIn && pid != null && !_unitsLoadedForProperty) {
      await _loadUnits(pid);
    }
  }

  Future<void> _checkPass({String? code, String? qrToken}) async {
    final pid = _propertyId;
    if (pid == null || _checking) return;
    setState(() => _checking = true);
    try {
      final res = await ref
          .read(gateApiProvider)
          .check(propertyId: pid, code: code, qrToken: qrToken);
      if (!mounted) return;
      setState(() {
        _checkResult = res;
        _plateCtrl.clear();
      });
    } catch (e) {
      if (mounted) showMessage(context, messageOf(e));
    } finally {
      if (mounted) setState(() => _checking = false);
    }
  }

  Future<void> _scanQr() async {
    final raw = await ref.read(qrScannerProvider)(context);
    if (!mounted || raw == null) return;
    final token = extractQrToken(raw);
    if (token.isEmpty) return;
    await _checkPass(qrToken: token);
  }

  Future<void> _recordPassEntry(String passId) async {
    final pid = _propertyId;
    if (pid == null || _recordingEntry) return;
    setState(() => _recordingEntry = true);
    try {
      await ref
          .read(gateApiProvider)
          .recordPassEntry(passId, plate: _plateCtrl.text);
      if (!mounted) return;
      showMessage(context, 'Visitor checked in.');
      setState(() {
        _checkResult = null;
        _codeCtrl.clear();
        _plateCtrl.clear();
      });
      await _loadInside(pid);
    } catch (e) {
      if (mounted) showMessage(context, messageOf(e));
    } finally {
      if (mounted) setState(() => _recordingEntry = false);
    }
  }

  Future<void> _takeWalkInPhoto() async {
    final bytes = await ref.read(walkInCameraProvider)(context);
    if (!mounted || bytes == null) return;
    setState(() => _walkInPhoto = bytes);
  }

  Future<void> _submitWalkIn() async {
    final pid = _propertyId;
    final unitId = _walkInUnitId;
    final name = _walkInNameCtrl.text.trim();
    if (pid == null || unitId == null || name.length < 2 || _creatingWalkIn) {
      return;
    }
    setState(() => _creatingWalkIn = true);
    try {
      String? photoUploadId;
      if (_visitorPhotosEnabled && _walkInPhoto != null) {
        photoUploadId = await ref
            .read(staffApiProvider)
            .upload('WALK_IN_PHOTO', _walkInPhoto!);
      }
      final created = await ref
          .read(gateApiProvider)
          .createWalkIn(
            propertyId: pid,
            unitId: unitId,
            visitorName: name,
            visitorPhone: _walkInPhoneCtrl.text,
            plate: _walkInPlateCtrl.text,
            reason: _walkInReasonCtrl.text,
            photoUploadId: photoUploadId,
          );
      if (!mounted) return;
      showMessage(
        context,
        created.noticesSent > 0
            ? 'Resident asked about ${created.visitorName}.'
            : 'Walk-in recorded for empty Unit ${created.unitNumber}. You can decide now.',
      );
      setState(() {
        _walkInNameCtrl.clear();
        _walkInPhoneCtrl.clear();
        _walkInPlateCtrl.clear();
        _walkInReasonCtrl.clear();
        _walkInPhoto = null;
      });
      await _loadWalkIns(pid);
    } catch (e) {
      if (mounted) showMessage(context, messageOf(e));
    } finally {
      if (mounted) setState(() => _creatingWalkIn = false);
    }
  }

  Future<void> _decideWalkIn(GateWalkIn w, {required bool admit}) async {
    final pid = _propertyId;
    if (pid == null || _busyWalkInId != null) return;
    setState(() => _busyWalkInId = w.id);
    try {
      await ref.read(gateApiProvider).decideWalkIn(w.id, admit: admit);
      if (mounted) {
        showMessage(
          context,
          admit ? 'Walk-in admitted by guard.' : 'Walk-in turned away.',
        );
      }
    } catch (e) {
      if (mounted) showMessage(context, messageOf(e));
    } finally {
      if (mounted) {
        setState(() => _busyWalkInId = null);
        await _loadWalkIns(pid);
      }
    }
  }

  Future<void> _recordWalkInEntry(GateWalkIn w) async {
    final pid = _propertyId;
    if (pid == null || _busyWalkInId != null) return;
    setState(() => _busyWalkInId = w.id);
    try {
      await ref.read(gateApiProvider).recordWalkInEntry(w.id);
      if (mounted) showMessage(context, 'Walk-in visitor checked in.');
      await Future.wait([_loadWalkIns(pid), _loadInside(pid)]);
    } catch (e) {
      if (mounted) {
        showMessage(context, messageOf(e));
        await _loadWalkIns(pid);
      }
    } finally {
      if (mounted) setState(() => _busyWalkInId = null);
    }
  }

  Future<void> _markLeft(GateInsideItem item) async {
    final pid = _propertyId;
    if (pid == null || _exitingEntryId != null) return;
    setState(() => _exitingEntryId = item.entryId);
    try {
      await ref.read(gateApiProvider).recordExit(item.entryId);
      if (mounted) showMessage(context, 'Visitor marked out.');
      await _loadInside(pid);
    } catch (e) {
      if (mounted) showMessage(context, messageOf(e));
    } finally {
      if (mounted) setState(() => _exitingEntryId = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final session = ref.watch(sessionProvider).valueOrNull;
    final orgName = session?.activeOrganization?.name ?? '';
    final isGuardOnly = isGuardOnlyPermissions(
      session?.permissions ?? const <String>{},
    );

    return Scaffold(
      appBar: AppBar(
        automaticallyImplyLeading: !isGuardOnly,
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('Gate'),
            if (orgName.isNotEmpty)
              Text(
                orgName,
                style: const TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w400,
                  color: Colors.white70,
                ),
              ),
          ],
        ),
        actions: [if (isGuardOnly) const AccountButton()],
      ),
      body: _buildBody(context),
    );
  }

  Widget _buildBody(BuildContext context) {
    if (_loadingProperties) {
      return const Center(child: CircularProgressIndicator());
    }
    if (_propertiesError != null) {
      return ErrorState(message: _propertiesError!, onRetry: _loadProperties);
    }
    if (_properties.isEmpty) {
      return const EmptyState(
        icon: Icons.badge_outlined,
        title: 'Visitor passes are not switched on',
        body:
            'Ask your manager to switch on visitor passes for your property in Properties.',
      );
    }

    final activeProperty = _properties.firstWhere(
      (p) => p.id == _propertyId,
      orElse: () => _properties.first,
    );

    return RefreshIndicator(
      onRefresh: _refreshAll,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 32),
        children: [
          if (_properties.length > 1) ...[
            Card(
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: DropdownButtonFormField<String>(
                  initialValue: activeProperty.id,
                  decoration: const InputDecoration(labelText: 'Gate property'),
                  items: [
                    for (final p in _properties)
                      DropdownMenuItem(value: p.id, child: Text(p.name)),
                  ],
                  onChanged: (v) {
                    if (v != null) unawaited(_selectProperty(v));
                  },
                ),
              ),
            ),
            const SizedBox(height: 12),
          ] else ...[
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Text(
                'Property: ${activeProperty.name}',
                style: Theme.of(
                  context,
                ).textTheme.bodyMedium?.copyWith(fontWeight: FontWeight.w600),
              ),
            ),
          ],

          // Mode toggle
          Row(
            children: [
              Expanded(
                child: _mode == _GateMode.pass
                    ? FilledButton(
                        onPressed: () => unawaited(_setMode(_GateMode.pass)),
                        child: const Text('Pass / QR'),
                      )
                    : OutlinedButton(
                        onPressed: () => unawaited(_setMode(_GateMode.pass)),
                        child: const Text('Pass / QR'),
                      ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: _mode == _GateMode.walkIn
                    ? FilledButton(
                        onPressed: () => unawaited(_setMode(_GateMode.walkIn)),
                        child: const Text('Walk-in'),
                      )
                    : OutlinedButton(
                        onPressed: () => unawaited(_setMode(_GateMode.walkIn)),
                        child: const Text('Walk-in'),
                      ),
              ),
            ],
          ),
          const SizedBox(height: 14),

          if (_mode == _GateMode.pass)
            _buildPassCheckCard(context)
          else
            _buildWalkInSection(context),

          if (_checkResult != null) ...[
            const SizedBox(height: 14),
            _buildResultCard(context, _checkResult!),
          ],

          const SizedBox(height: 14),
          _buildInsideSection(context),
        ],
      ),
    );
  }

  Widget _buildPassCheckCard(BuildContext context) {
    final canCheck = !_checking && _codeCtrl.text.length == 6;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              '6-digit gate code',
              style: Theme.of(
                context,
              ).textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    key: const Key('gate-code-input'),
                    controller: _codeCtrl,
                    keyboardType: TextInputType.number,
                    textAlign: TextAlign.center,
                    style: const TextStyle(
                      fontSize: 22,
                      fontWeight: FontWeight.w700,
                      letterSpacing: 4,
                    ),
                    inputFormatters: [
                      FilteringTextInputFormatter.digitsOnly,
                      LengthLimitingTextInputFormatter(6),
                    ],
                    decoration: const InputDecoration(hintText: '123456'),
                    onSubmitted: (_) {
                      if (canCheck) unawaited(_checkPass(code: _codeCtrl.text));
                    },
                  ),
                ),
                const SizedBox(width: 8),
                FilledButton(
                  style: FilledButton.styleFrom(
                    minimumSize: const Size(96, 52),
                  ),
                  onPressed: canCheck
                      ? () => unawaited(_checkPass(code: _codeCtrl.text))
                      : null,
                  child: Text(_checking ? 'Checking…' : 'Check'),
                ),
              ],
            ),
            const SizedBox(height: 10),
            OutlinedButton.icon(
              icon: const Icon(Icons.qr_code_scanner),
              label: const Text('Scan QR pass'),
              onPressed: _checking ? null : () => unawaited(_scanQr()),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildResultCard(BuildContext context, GateCheckResult result) {
    final card = gateResultCard(
      result.verdict,
      scheduleLabel: result.pass?.repeat?.label,
    );
    final isValid = card.tone == 'valid';
    final borderColor = isValid ? HodiColors.success : HodiColors.danger;
    final headingColor = isValid ? HodiColors.success : HodiColors.danger;
    final pass = result.pass;

    return Card(
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(14),
        side: BorderSide(color: borderColor, width: 2),
      ),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              card.heading,
              style: TextStyle(
                fontSize: 17,
                fontWeight: FontWeight.w700,
                color: headingColor,
              ),
            ),
            const SizedBox(height: 4),
            Text(card.detail, style: Theme.of(context).textTheme.bodySmall),
            if (pass != null) ...[
              const SizedBox(height: 12),
              _FactLine(
                label: 'Visitor',
                value: '${pass.visitorName} (${pass.visitorPhoneMasked})',
              ),
              _FactLine(
                label: 'Visiting',
                value: 'Unit ${pass.unitNumber} · ${pass.residentFirstName}',
              ),
              () {
                final schedule = gatePassScheduleField(
                  kind: pass.kind,
                  repeatLabel: pass.repeat?.label,
                  validFrom: pass.validFrom,
                  validTo: pass.validTo,
                );
                return _FactLine(label: schedule.label, value: schedule.value);
              }(),
              () {
                final entries = gatePassEntriesField(
                  kind: pass.kind,
                  entriesUsed: pass.entriesUsed,
                  entriesUsedToday: pass.entriesUsedToday,
                  maxEntries: pass.maxEntries,
                );
                return _FactLine(label: entries.label, value: entries.value);
              }(),
            ],
            if (result.verdict == 'VALID' && pass != null) ...[
              const SizedBox(height: 12),
              TextField(
                key: const Key('gate-plate-input'),
                controller: _plateCtrl,
                inputFormatters: [LengthLimitingTextInputFormatter(15)],
                decoration: const InputDecoration(
                  hintText: 'Car plate (optional, e.g. KDA 123A)',
                ),
              ),
              const SizedBox(height: 8),
              FilledButton(
                onPressed: _recordingEntry
                    ? null
                    : () => unawaited(_recordPassEntry(pass.id)),
                child: Text(_recordingEntry ? 'Recording…' : 'Let in'),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _buildWalkInSection(BuildContext context) {
    final canAsk =
        !_creatingWalkIn &&
        _walkInUnitId != null &&
        _walkInNameCtrl.text.trim().length >= 2;
    final visibleWalkIns = _walkIns
        .where((w) => w.entryEventId == null)
        .toList();

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(14),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  'Record walk-in visitor',
                  style: Theme.of(
                    context,
                  ).textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w700),
                ),
                const SizedBox(height: 10),
                DropdownButtonFormField<String>(
                  key: const Key('walkin-unit-select'),
                  initialValue: _walkInUnitId,
                  decoration: const InputDecoration(
                    labelText: 'Unit',
                    hintText: 'Select unit…',
                  ),
                  items: [
                    for (final u in _units)
                      DropdownMenuItem(
                        value: u.id,
                        child: Text(
                          'Unit ${u.number}${u.hasResidents ? '' : ' (vacant)'}',
                        ),
                      ),
                  ],
                  onChanged: _creatingWalkIn
                      ? null
                      : (v) => setState(() => _walkInUnitId = v),
                ),
                const SizedBox(height: 10),
                TextField(
                  key: const Key('walkin-name-input'),
                  controller: _walkInNameCtrl,
                  inputFormatters: [LengthLimitingTextInputFormatter(80)],
                  decoration: const InputDecoration(
                    labelText: 'Visitor full name',
                  ),
                ),
                const SizedBox(height: 10),
                PhoneField(
                  controller: _walkInPhoneCtrl,
                  fieldKey: const Key('walkin-phone-input'),
                  labelText: 'Phone (optional)',
                  enabled: !_creatingWalkIn,
                ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        key: const Key('walkin-plate-input'),
                        controller: _walkInPlateCtrl,
                        inputFormatters: [LengthLimitingTextInputFormatter(15)],
                        decoration: const InputDecoration(
                          labelText: 'Car plate (optional)',
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: TextField(
                        key: const Key('walkin-reason-input'),
                        controller: _walkInReasonCtrl,
                        inputFormatters: [LengthLimitingTextInputFormatter(80)],
                        decoration: const InputDecoration(
                          labelText: 'Reason (e.g. delivery)',
                        ),
                      ),
                    ),
                  ],
                ),
                if (_visitorPhotosEnabled) ...[
                  const SizedBox(height: 12),
                  Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: Theme.of(
                        context,
                      ).colorScheme.surfaceContainerHighest,
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Text(
                      visitorPhotoNoticeText(_visitorPhotoDays),
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                  ),
                  const SizedBox(height: 8),
                  if (_walkInPhoto == null)
                    OutlinedButton.icon(
                      icon: const Icon(Icons.photo_camera_outlined),
                      label: const Text('Take photo (optional)'),
                      onPressed: _creatingWalkIn
                          ? null
                          : () => unawaited(_takeWalkInPhoto()),
                    )
                  else ...[
                    ClipRRect(
                      borderRadius: BorderRadius.circular(8),
                      child: Image.memory(
                        _walkInPhoto!,
                        height: 180,
                        width: double.infinity,
                        fit: BoxFit.cover,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Row(
                      children: [
                        Expanded(
                          child: OutlinedButton(
                            onPressed: _creatingWalkIn
                                ? null
                                : () => unawaited(_takeWalkInPhoto()),
                            child: const Text('Retake'),
                          ),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: OutlinedButton(
                            onPressed: _creatingWalkIn
                                ? null
                                : () => setState(() => _walkInPhoto = null),
                            child: const Text('Remove'),
                          ),
                        ),
                      ],
                    ),
                  ],
                ],
                const SizedBox(height: 12),
                FilledButton(
                  onPressed: canAsk ? () => unawaited(_submitWalkIn()) : null,
                  child: Text(
                    _creatingWalkIn ? 'Asking resident…' : 'Ask resident',
                  ),
                ),
              ],
            ),
          ),
        ),
        for (final w in visibleWalkIns) ...[
          const SizedBox(height: 10),
          _buildWalkInCard(context, w),
        ],
      ],
    );
  }

  Widget _buildWalkInCard(BuildContext context, GateWalkIn w) {
    final presentation = walkInCardState(
      status: w.status,
      decidedBy: w.decidedBy,
      noticesSent: w.noticesSent,
      secondsUntilGuardCanDecide: w.secondsUntilGuardCanDecide,
      entryEventId: w.entryEventId,
    );
    final borderColor = switch (presentation.tone) {
      'approved' => HodiColors.success,
      'rejected' => HodiColors.danger,
      _ => HodiColors.warning,
    };
    final detailText = [
      presentation.detail,
      if (w.reason != null && w.reason!.isNotEmpty) w.reason!,
      if (w.plate != null && w.plate!.isNotEmpty) w.plate!,
    ].join(' · ');
    final photo = _cardPhotos[w.id];
    final busy = _busyWalkInId == w.id;

    return Card(
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(14),
        side: BorderSide(color: borderColor, width: 2),
      ),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: Text(
                    '${w.visitorName} · Unit ${w.unitNumber}',
                    style: const TextStyle(
                      fontSize: 15,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                StatusChip(presentation.heading),
              ],
            ),
            const SizedBox(height: 6),
            Text(detailText, style: Theme.of(context).textTheme.bodySmall),
            if (photo != null) ...[
              const SizedBox(height: 10),
              ClipRRect(
                borderRadius: BorderRadius.circular(8),
                child: Image.memory(
                  photo,
                  height: 180,
                  width: double.infinity,
                  fit: BoxFit.cover,
                ),
              ),
            ],
            if (w.canGuardDecide) ...[
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(
                    child: FilledButton(
                      onPressed: busy
                          ? null
                          : () => unawaited(_decideWalkIn(w, admit: true)),
                      child: const Text('Let in'),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: OutlinedButton(
                      onPressed: busy
                          ? null
                          : () => unawaited(_decideWalkIn(w, admit: false)),
                      child: const Text('Turn away'),
                    ),
                  ),
                ],
              ),
            ],
            if (w.canEnter) ...[
              const SizedBox(height: 10),
              FilledButton(
                onPressed: busy ? null : () => unawaited(_recordWalkInEntry(w)),
                child: Text(busy ? 'Recording…' : 'Let in'),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _buildInsideSection(BuildContext context) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(
                  'Inside now (${_inside.length})',
                  style: Theme.of(
                    context,
                  ).textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w700),
                ),
                OutlinedButton(
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(0, 36),
                  ),
                  onPressed: () {
                    final pid = _propertyId;
                    if (pid != null) unawaited(_loadInside(pid));
                  },
                  child: const Text('Refresh'),
                ),
              ],
            ),
            const SizedBox(height: 8),
            if (_insideError != null)
              ErrorState(
                message: _insideError!,
                onRetry: () {
                  final pid = _propertyId;
                  if (pid != null) unawaited(_loadInside(pid));
                },
              )
            else if (_inside.isEmpty)
              Text(
                'No visitors currently inside.',
                style: Theme.of(context).textTheme.bodySmall,
              )
            else
              for (final (idx, item) in _inside.indexed) ...[
                if (idx > 0) const Divider(height: 16),
                Row(
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Wrap(
                            spacing: 6,
                            crossAxisAlignment: WrapCrossAlignment.center,
                            children: [
                              Text(
                                item.visitorName,
                                style: const TextStyle(
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                              if (item.source == 'WALK_IN')
                                const StatusChip('Walk-in'),
                            ],
                          ),
                          const SizedBox(height: 2),
                          Text(
                            [
                              'Unit ${item.unitNumber}',
                              if (item.residentFirstName != null &&
                                  item.residentFirstName!.isNotEmpty)
                                item.residentFirstName!,
                              if (item.plate != null && item.plate!.isNotEmpty)
                                item.plate!,
                              formatTimestamp(item.enteredAt),
                            ].join(' · '),
                            style: Theme.of(context).textTheme.bodySmall,
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 8),
                    OutlinedButton(
                      style: OutlinedButton.styleFrom(
                        minimumSize: const Size(0, 36),
                      ),
                      onPressed: _exitingEntryId == item.entryId
                          ? null
                          : () => unawaited(_markLeft(item)),
                      child: const Text('Left'),
                    ),
                  ],
                ),
              ],
          ],
        ),
      ),
    );
  }
}

class _FactLine extends StatelessWidget {
  const _FactLine({required this.label, required this.value});
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 4),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 100,
            child: Text(label, style: Theme.of(context).textTheme.bodySmall),
          ),
          Expanded(
            child: Text(
              value,
              style: const TextStyle(fontWeight: FontWeight.w600),
            ),
          ),
        ],
      ),
    );
  }
}
