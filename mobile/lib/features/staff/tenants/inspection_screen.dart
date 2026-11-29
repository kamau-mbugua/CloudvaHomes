import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/api/api_error.dart';
import '../../../core/dates.dart';
import '../../../core/widgets/common.dart';
import '../inspections.dart';
import '../more/inspection_queue.dart';
import '../more/reading_queue.dart' show currentQueueOwner;
import '../more/photo.dart';
import '../staff_api.dart';
import '../staff_widgets.dart';
import 'inspection_sign_screen.dart';

final _inspectionsProvider = FutureProvider.autoDispose
    .family<List<Inspection>, String>(
      (ref, tenancyId) => ref.watch(staffApiProvider).inspections(tenancyId),
    );

final _inspectionAreasProvider = FutureProvider.autoDispose
    .family<List<String>, String>((ref, tenancyId) async {
      try {
        final areas = await ref
            .watch(staffApiProvider)
            .inspectionAreas(tenancyId, 'MOVE_IN');
        return areas.isEmpty ? defaultAreas : areas;
      } on ApiError {
        return defaultAreas;
      }
    });

/// A move-in or move-out inspection on the phone (phase 13): the same checklist as the web
/// — condition, note and up to 6 camera photos per area. A move-out shows the move-in
/// condition under each area and highlights anything worse.
class InspectionScreen extends ConsumerWidget {
  const InspectionScreen({
    super.key,
    required this.tenancyId,
    required this.kind,
    required this.title,
  });
  final String tenancyId;
  final String kind; // MOVE_IN | MOVE_OUT
  final String title;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final list = ref.watch(_inspectionsProvider(tenancyId));
    final inheritedAreas = kind == 'MOVE_IN'
        ? ref.watch(_inspectionAreasProvider(tenancyId)).valueOrNull
        : null;
    return Scaffold(
      appBar: AppBar(
        title: Text(
          kind == 'MOVE_IN' ? 'Move-in inspection' : 'Move-out inspection',
        ),
      ),
      body: list.when(
        loading: () => const KodiHubSkeletonList(rows: 4),
        error: (e, _) {
          if (e is ApiError && e.isNetworkError) {
            return _InspectionForm(
              key: const ValueKey('offline-new'),
              tenancyId: tenancyId,
              kind: kind,
              title: title,
              offline: true,
            );
          }
          return Center(child: Text(staffErrorMessage(e)));
        },
        data: (all) {
          Inspection? find(String k) {
            for (final i in all) {
              if (i.kind == k) return i;
            }
            return null;
          }

          final saved = find(kind);
          return _InspectionForm(
            key: ValueKey(
              saved?.id ?? 'new-${inheritedAreas?.join(',') ?? ''}',
            ),
            tenancyId: tenancyId,
            kind: kind,
            title: title,
            saved: saved,
            moveIn: kind == 'MOVE_OUT' ? find('MOVE_IN') : null,
            initialAreas: kind == 'MOVE_IN' && saved == null
                ? inheritedAreas
                : null,
          );
        },
      ),
    );
  }
}

class _InspectionForm extends ConsumerStatefulWidget {
  const _InspectionForm({
    super.key,
    required this.tenancyId,
    required this.kind,
    required this.title,
    this.saved,
    this.moveIn,
    this.initialAreas,
    this.offline = false,
  });
  final String tenancyId;
  final String kind;
  final String title;
  final Inspection? saved;
  final Inspection? moveIn;
  final List<String>? initialAreas;

  /// Opened without a connection: any saved inspection couldn't be loaded.
  final bool offline;

  @override
  ConsumerState<_InspectionForm> createState() => _InspectionFormState();
}

class _InspectionFormState extends ConsumerState<_InspectionForm> {
  late List<InspectionItem> _items;
  late final TextEditingController _notes;
  final Map<String, Uint8List> _newPhotos =
      {}; // upload id → bytes, for thumbnails
  final Map<int, List<Uint8List>> _localPhotos =
      {}; // area index → unuploaded photo bytes
  bool _reopen = false;
  bool _saving = false;
  int? _uploading;
  String? _error;

  @override
  void initState() {
    super.initState();
    final saved = widget.saved;
    final areas =
        widget.moveIn?.items.map((i) => i.area).toList() ??
        widget.initialAreas ??
        defaultAreas;
    _items = saved != null
        ? [
            for (final i in saved.items)
              InspectionItem(
                area: i.area,
                condition: i.condition,
                note: i.note,
                photoUploadIds: [...i.photoUploadIds],
              ),
          ]
        : [for (final a in areas) InspectionItem(area: a, condition: 'GOOD')];
    _notes = TextEditingController(text: saved?.notes ?? '');
  }

  @override
  void dispose() {
    _notes.dispose();
    super.dispose();
  }

  bool get _acknowledged => widget.saved?.tenantAcknowledgedAt != null;
  bool get _locked =>
      !can(ref, 'tenancies:update') || (_acknowledged && !_reopen);

  /// The version this edit starts from: a new inspection ("none") or the one loaded. Opened
  /// offline without the saved list, it counts as new, so if one exists after all the server
  /// refuses to overwrite it.
  String? get _baseVersion =>
      widget.saved == null ? 'none' : widget.saved!.updatedAt;

  int _totalPhotosAt(int index) =>
      _items[index].photoUploadIds.length + (_localPhotos[index]?.length ?? 0);

  Future<void> _addPhoto(int index) async {
    final bytes = await pickPhoto(context);
    if (bytes == null) return;
    setState(() => _uploading = index);
    try {
      final id = await ref
          .read(staffApiProvider)
          .upload('INSPECTION_PHOTO', bytes);
      setState(() {
        _items[index].photoUploadIds.add(id);
        _newPhotos[id] = bytes;
      });
    } on ApiError catch (e) {
      if (e.isNetworkError) {
        setState(() {
          (_localPhotos[index] ??= []).add(bytes);
        });
      } else {
        setState(() => _error = staffErrorMessage(e));
      }
    } finally {
      if (mounted) setState(() => _uploading = null);
    }
  }

  Future<void> _saveOffline(String inspectedOn) async {
    final owner = await currentQueueOwner(ref);
    final queueState = ref.read(inspectionQueueProvider);
    final queue = queueState.hasValue
        ? queueState.requireValue
        : await ref.read(inspectionQueueProvider.future);
    final pending = PendingInspection(
      tenancyId: widget.tenancyId,
      kind: widget.kind,
      inspectedOn: inspectedOn,
      items: [
        for (final i in _items)
          PendingInspectionItem(
            area: i.area,
            condition: i.condition,
            note: i.note,
            photoUploadIds: [...i.photoUploadIds],
          ),
      ],
      savedAt: DateTime.now(),
      notes: _notes.text.trim().isEmpty ? null : _notes.text.trim(),
      reopen: _reopen,
      baseVersion: _baseVersion,
      owner: owner,
    );
    await queue.enqueue(pending, localPhotos: _localPhotos);
    ref.invalidate(pendingInspectionsProvider);
    if (!mounted) return;
    showMessage(
      context,
      'No connection — inspection saved on this phone and will upload when you’re back online.',
    );
    Navigator.of(context).pop();
  }

  Future<void> _save() async {
    for (var idx = 0; idx < _items.length; idx++) {
      if (_totalPhotosAt(idx) > maxPhotos) {
        setState(
          () => _error = 'At most $maxPhotos photos for ${_items[idx].area}.',
        );
        return;
      }
    }
    final problem = validateInspection(_items);
    if (problem != null) {
      setState(() => _error = '$problem.');
      return;
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    final today = DateTime.now().toIso8601String().substring(0, 10);
    final inspectedOn = widget.saved?.inspectedOn ?? today;
    try {
      final api = ref.read(staffApiProvider);
      // Photos taken while offline go up one at a time; each moves from the local list to the
      // area's ids as soon as it lands, so a dropped connection never leaves one in both.
      for (final entry in _localPhotos.entries) {
        final idx = entry.key;
        while (entry.value.isNotEmpty) {
          final bytes = entry.value.first;
          final id = await api.upload('INSPECTION_PHOTO', bytes);
          _items[idx].photoUploadIds.add(id);
          _newPhotos[id] = bytes;
          entry.value.removeAt(0);
        }
      }
      _localPhotos.removeWhere((_, photos) => photos.isEmpty);
      await api.saveInspection(widget.tenancyId, widget.kind, {
        'inspectedOn': inspectedOn,
        'items': [for (final i in _items) i.toJson()],
        if (_notes.text.trim().isNotEmpty) 'notes': _notes.text.trim(),
        if (_reopen) 'reopen': true,
        if (_baseVersion != null) 'baseVersion': _baseVersion,
      });
      ref.invalidate(todayProvider);
      ref.invalidate(dashboardProvider);
      if (!mounted) return;
      ref.invalidate(_inspectionsProvider(widget.tenancyId));
      showMessage(context, 'Inspection saved.');
      Navigator.of(context).pop();
    } on ApiError catch (e) {
      if (e.isNetworkError) {
        await _saveOffline(inspectedOn);
        return;
      }
      setState(() => _error = staffErrorMessage(e));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final canUpdate = can(ref, 'tenancies:update');
    final saved = widget.saved;
    final sig = saved?.signature;
    final pendingList =
        ref.watch(pendingInspectionsProvider).valueOrNull ??
        const <PendingInspection>[];
    final waitingInQueue = pendingList.any(
      (p) => p.tenancyId == widget.tenancyId && p.kind == widget.kind,
    );
    final canSignNow =
        canUpdate &&
        saved != null &&
        !widget.offline &&
        !waitingInQueue &&
        sig == null;

    final before = {
      for (final i in widget.moveIn?.items ?? <InspectionItem>[])
        i.area.trim().toLowerCase(): i.condition,
    };
    final worse = {
      for (final r in compareItems(widget.moveIn?.items ?? [], _items))
        if (r.worse) r.area.trim().toLowerCase(),
    };
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                widget.title,
                style: Theme.of(context).textTheme.titleMedium,
              ),
            ),
            if (canSignNow)
              OutlinedButton.icon(
                key: const Key('inspection-sign-button'),
                icon: const Icon(Icons.draw_outlined, size: 18),
                label: const Text('Tenant signs'),
                onPressed: () async {
                  final signed = await Navigator.of(context).push<bool>(
                    MaterialPageRoute<bool>(
                      builder: (_) => InspectionSignScreen(
                        tenancyId: widget.tenancyId,
                        inspection: saved,
                        moveIn: widget.moveIn,
                        title: widget.title,
                      ),
                    ),
                  );
                  if (signed == true && mounted) {
                    ref.invalidate(_inspectionsProvider(widget.tenancyId));
                    ref.invalidate(todayProvider);
                  }
                },
              ),
          ],
        ),
        if (widget.offline) ...[
          const SizedBox(height: 8),
          const Text(
            'No connection, so any inspection already saved for this tenancy couldn’t be '
            'loaded. This one is kept on the phone; if another was saved in the meantime, '
            'it won’t be replaced and you’ll be asked to review it.',
            key: Key('inspection-offline-note'),
          ),
        ],
        if (waitingInQueue) ...[
          const SizedBox(height: 8),
          const Card(
            child: Padding(
              padding: EdgeInsets.all(12),
              child: Text('Upload the inspection before the tenant signs.'),
            ),
          ),
        ],
        if (sig != null) ...[
          const SizedBox(height: 8),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Signed by ${sig.typedName} on ${formatNairobiDay(sig.signedAt)}',
                    key: const Key('inspection-signed'),
                  ),
                  if (canUpdate)
                    CheckboxListTile(
                      contentPadding: EdgeInsets.zero,
                      value: _reopen,
                      onChanged: (v) => setState(() => _reopen = v ?? false),
                      title: const Text('Reopen to make changes'),
                      subtitle: const Text(
                        "Reopening withdraws the tenant's signature.",
                      ),
                    ),
                ],
              ),
            ),
          ),
        ] else if (_acknowledged) ...[
          const SizedBox(height: 8),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('The tenant has acknowledged this inspection.'),
                  if (canUpdate)
                    CheckboxListTile(
                      contentPadding: EdgeInsets.zero,
                      value: _reopen,
                      onChanged: (v) => setState(() => _reopen = v ?? false),
                      title: const Text('Reopen to make changes'),
                    ),
                ],
              ),
            ),
          ),
        ],
        for (var index = 0; index < _items.length; index++)
          Card(
            key: ValueKey('area-$index'),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(12),
              side: BorderSide(
                color: worse.contains(_items[index].area.trim().toLowerCase())
                    ? Colors.orange
                    : scheme.outlineVariant,
              ),
            ),
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    _items[index].area,
                    style: const TextStyle(fontWeight: FontWeight.w600),
                  ),
                  if (before[_items[index].area.trim().toLowerCase()]
                      case final was?)
                    Text(
                      'At move-in: ${conditionLabel[was]}${worse.contains(_items[index].area.trim().toLowerCase()) ? ' — worse now' : ''}',
                      style: TextStyle(
                        color: scheme.onSurfaceVariant,
                        fontSize: 12.5,
                      ),
                    ),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 6,
                    children: [
                      for (final c in conditions)
                        ChoiceChip(
                          label: Text(conditionLabel[c]!),
                          selected: _items[index].condition == c,
                          onSelected: _locked
                              ? null
                              : (_) =>
                                    setState(() => _items[index].condition = c),
                        ),
                    ],
                  ),
                  TextFormField(
                    initialValue: _items[index].note ?? '',
                    enabled: !_locked,
                    maxLength: 500,
                    decoration: const InputDecoration(
                      labelText: 'Note (optional)',
                      counterText: '',
                    ),
                    onChanged: (v) => _items[index].note = v,
                  ),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 6,
                    runSpacing: 6,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      for (final id in _items[index].photoUploadIds)
                        _newPhotos[id] != null
                            ? ClipRRect(
                                borderRadius: BorderRadius.circular(8),
                                child: Image.memory(
                                  _newPhotos[id]!,
                                  width: 56,
                                  height: 56,
                                  fit: BoxFit.cover,
                                ),
                              )
                            : const Chip(
                                avatar: Icon(Icons.photo_outlined, size: 16),
                                label: Text('Saved photo'),
                              ),
                      for (final bytes
                          in _localPhotos[index] ?? const <Uint8List>[])
                        ClipRRect(
                          borderRadius: BorderRadius.circular(8),
                          child: Image.memory(
                            bytes,
                            width: 56,
                            height: 56,
                            fit: BoxFit.cover,
                          ),
                        ),
                      if (!_locked && _totalPhotosAt(index) < maxPhotos)
                        OutlinedButton.icon(
                          icon: const Icon(
                            Icons.add_a_photo_outlined,
                            size: 18,
                          ),
                          label: Text(
                            _uploading == index ? 'Uploading…' : 'Add photo',
                          ),
                          onPressed: _uploading == null
                              ? () => _addPhoto(index)
                              : null,
                        ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        TextField(
          controller: _notes,
          enabled: !_locked,
          maxLines: 3,
          maxLength: 2000,
          decoration: const InputDecoration(
            labelText: 'General notes (optional)',
          ),
        ),
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Text(_error!, style: TextStyle(color: scheme.error)),
          ),
        if (!_locked)
          FilledButton(
            onPressed: _saving || _uploading != null ? null : _save,
            child: Text(_saving ? 'Saving…' : 'Save inspection'),
          ),
      ],
    );
  }
}
