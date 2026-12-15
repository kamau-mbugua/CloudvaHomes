import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_error.dart';
import '../../core/auth/session.dart';
import '../../core/dates.dart';
import '../../core/widgets/common.dart';
import '../../core/widgets/phone_field.dart';
import 'home_scope.dart';
import 'tenant_api.dart';
import 'visitor_rules.dart';

Tone _toneFromName(String name) => switch (name) {
  'good' => Tone.good,
  'warn' => Tone.warn,
  'bad' => Tone.bad,
  'info' => Tone.info,
  _ => Tone.neutral,
};

class _AccountData {
  _AccountData({
    this.passes = const [],
    this.passesLoading = true,
    this.passesError,
    this.walkIns = const [],
    this.walkInsLoading = true,
    this.walkInsError,
  });

  List<ResidentVisitorPass> passes;
  bool passesLoading;
  String? passesError;
  List<ResidentWalkIn> walkIns;
  bool walkInsLoading;
  String? walkInsError;
}

class TenantVisitorsScreen extends ConsumerStatefulWidget {
  const TenantVisitorsScreen({super.key});

  @override
  ConsumerState<TenantVisitorsScreen> createState() =>
      _TenantVisitorsScreenState();
}

class _TenantVisitorsScreenState extends ConsumerState<TenantVisitorsScreen> {
  final Map<String, _AccountData> _dataByAccount = {};
  final Map<String, Uint8List> _photoBytes = {};
  final Set<String> _photoFetching = {};

  String _loadedKey = '';
  List<String> _currentAccountIds = const [];
  Timer? _walkInTimer;
  bool _walkInsTickRunning = false;

  String? _answeringWalkInId;
  String? _busyPassId;

  @override
  void initState() {
    super.initState();
    _walkInTimer = Timer.periodic(
      const Duration(seconds: 10),
      (_) => _tickWalkIns(),
    );
  }

  @override
  void dispose() {
    _walkInTimer?.cancel();
    _photoBytes.clear();
    _photoFetching.clear();
    super.dispose();
  }

  List<TenantAccountRef> _accountsInView(Session? session, HomeScope scope) {
    final accounts = session?.tenantOf ?? const <TenantAccountRef>[];
    return switch (scope) {
      AllHomes() => [
        for (final a in accounts)
          if (a.units.any((u) => u.visitorPassesEnabled)) a,
      ],
      OneHome(:final tenantId) => [
        for (final a in accounts)
          if (a.tenantId == tenantId &&
              a.units.any((u) => u.visitorPassesEnabled))
            a,
      ],
    };
  }

  void _syncAccounts(List<TenantAccountRef> accounts) {
    final ids = [for (final a in accounts) a.tenantId];
    final key = ids.join(',');
    _currentAccountIds = ids;
    if (key == _loadedKey) return;
    _loadedKey = key;
    for (final id in ids) {
      _dataByAccount.putIfAbsent(id, _AccountData.new);
    }
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      for (final id in ids) {
        unawaited(_loadAccount(id));
      }
      if (ids.isEmpty) {
        _reconcilePhotos();
      }
    });
  }

  Future<void> _loadAccount(String tenantId) async {
    await Future.wait([_loadPasses(tenantId), _loadWalkIns(tenantId)]);
  }

  Future<void> _loadPasses(String tenantId, {bool showLoader = true}) async {
    final data = _dataByAccount.putIfAbsent(tenantId, _AccountData.new);
    if (showLoader && mounted) {
      setState(() {
        data.passesLoading = true;
        data.passesError = null;
      });
    }
    try {
      final page = await ref
          .read(tenantApiProvider)
          .visitorPasses(tenantId, pageSize: 50);
      if (!mounted) return;
      setState(() {
        data.passes = page.rows;
        data.passesLoading = false;
        data.passesError = null;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        data.passesLoading = false;
        data.passesError = messageOf(e);
      });
    }
  }

  Future<void> _loadWalkIns(String tenantId, {bool showLoader = true}) async {
    final data = _dataByAccount.putIfAbsent(tenantId, _AccountData.new);
    if (showLoader && mounted) {
      setState(() {
        data.walkInsLoading = true;
        data.walkInsError = null;
      });
    }
    try {
      final page = await ref
          .read(tenantApiProvider)
          .walkIns(tenantId, pageSize: 20);
      if (!mounted) return;
      setState(() {
        data.walkIns = page.rows;
        data.walkInsLoading = false;
        data.walkInsError = null;
      });
      _reconcilePhotos();
    } catch (e) {
      if (!mounted) return;
      setState(() {
        data.walkInsLoading = false;
        data.walkInsError = messageOf(e);
      });
    }
  }

  Future<void> _tickWalkIns() async {
    if (!mounted || _walkInsTickRunning || _currentAccountIds.isEmpty) return;
    _walkInsTickRunning = true;
    try {
      final ids = List<String>.of(_currentAccountIds);
      await Future.wait([
        for (final id in ids) _loadWalkIns(id, showLoader: false),
      ]);
    } finally {
      _walkInsTickRunning = false;
    }
  }

  /// Fetches each answerable walk-in's photo once into memory, and drops bytes as soon
  /// as the walk-in can no longer be answered or leaves the visible list.
  void _reconcilePhotos() {
    final today = todayIso();
    final activePhotoOwners = <String, String>{};
    for (final tenantId in _currentAccountIds) {
      final walkIns = _dataByAccount[tenantId]?.walkIns ?? const [];
      for (final w in walkIns) {
        if (!isAtGateNow(
          canAnswer: w.canAnswer,
          askedAt: w.askedAt,
          today: today,
        )) {
          continue;
        }
        final wording = walkInAnswerWording(
          status: w.status,
          closed: w.closed,
          statusLabel: w.statusLabel,
        );
        if (wording.canAnswer && w.hasPhoto) {
          activePhotoOwners[w.id] = tenantId;
        }
      }
    }

    final staleIds = [
      for (final id in _photoBytes.keys)
        if (!activePhotoOwners.containsKey(id)) id,
    ];
    if (staleIds.isNotEmpty && mounted) {
      setState(() {
        for (final id in staleIds) {
          _photoBytes.remove(id);
        }
      });
    }

    for (final entry in activePhotoOwners.entries) {
      final walkInId = entry.key;
      final tenantId = entry.value;
      if (_photoBytes.containsKey(walkInId) ||
          _photoFetching.contains(walkInId)) {
        continue;
      }
      _photoFetching.add(walkInId);
      unawaited(_fetchPhoto(tenantId, walkInId));
    }
  }

  Future<void> _fetchPhoto(String tenantId, String walkInId) async {
    try {
      final bytes = await ref
          .read(tenantApiProvider)
          .walkInPhoto(tenantId, walkInId);
      if (!mounted) return;
      // Only store if this walk-in is still active and answerable.
      final stillActive =
          _currentAccountIds.contains(tenantId) &&
          (_dataByAccount[tenantId]?.walkIns.any((w) {
                if (w.id != walkInId || !w.hasPhoto) return false;
                final wording = walkInAnswerWording(
                  status: w.status,
                  closed: w.closed,
                  statusLabel: w.statusLabel,
                );
                return wording.canAnswer;
              }) ??
              false);
      if (stillActive) {
        setState(() => _photoBytes[walkInId] = bytes);
      }
    } catch (_) {
      // Photo is optional; leave card usable without it.
    } finally {
      _photoFetching.remove(walkInId);
    }
  }

  Future<void> _refreshAll() async {
    final ids = List<String>.of(_currentAccountIds);
    await Future.wait([
      for (final id in ids) ...[
        _loadPasses(id, showLoader: false),
        _loadWalkIns(id, showLoader: false),
      ],
    ]);
  }

  Future<void> _answerWalkIn(
    String tenantId,
    ResidentWalkIn w, {
    required bool approve,
  }) async {
    setState(() => _answeringWalkInId = w.id);
    try {
      final api = ref.read(tenantApiProvider);
      if (approve) {
        await api.approveWalkIn(tenantId, w.id);
      } else {
        await api.rejectWalkIn(tenantId, w.id);
      }
      if (mounted) {
        showMessage(
          context,
          approve
              ? 'Approved — the guard has been notified.'
              : 'Turned away — the guard has been notified.',
        );
      }
    } catch (e) {
      if (mounted) showMessage(context, messageOf(e));
    } finally {
      if (mounted) {
        setState(() => _answeringWalkInId = null);
        await _loadWalkIns(tenantId, showLoader: false);
      }
    }
  }

  Future<void> _copy(String label, String value) async {
    await Clipboard.setData(ClipboardData(text: value));
    if (mounted) showMessage(context, '$label copied.');
  }

  Future<void> _resendPass(String tenantId, ResidentVisitorPass p) async {
    setState(() => _busyPassId = p.id);
    try {
      final res = await ref
          .read(tenantApiProvider)
          .resendVisitorPass(tenantId, p.id);
      if (mounted) {
        showMessage(
          context,
          res.smsSent == true
              ? 'SMS resent to your visitor.'
              : 'Could not send SMS; copy the code instead.',
        );
      }
      await _loadPasses(tenantId, showLoader: false);
    } catch (e) {
      if (mounted) showMessage(context, messageOf(e));
    } finally {
      if (mounted) setState(() => _busyPassId = null);
    }
  }

  Future<void> _cancelPass(String tenantId, ResidentVisitorPass p) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Cancel this pass?'),
        content: Text("${p.visitorName} won't be able to use code ${p.code}."),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Keep'),
          ),
          FilledButton(
            style: FilledButton.styleFrom(minimumSize: const Size(0, 40)),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Cancel pass'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    setState(() => _busyPassId = p.id);
    try {
      await ref.read(tenantApiProvider).cancelVisitorPass(tenantId, p.id);
      if (mounted) showMessage(context, 'Visitor pass cancelled.');
      await _loadPasses(tenantId, showLoader: false);
    } catch (e) {
      if (mounted) showMessage(context, messageOf(e));
    } finally {
      if (mounted) setState(() => _busyPassId = null);
    }
  }

  Future<void> _openInviteSheet(List<TenantAccountRef> accounts) async {
    final result =
        await showModalBottomSheet<
          ({String tenantId, ResidentVisitorPass pass})
        >(
          context: context,
          isScrollControlled: true,
          showDragHandle: true,
          builder: (ctx) => _InviteVisitorSheet(accounts: accounts),
        );
    if (result != null && mounted) {
      final p = result.pass;
      showMessage(
        context,
        p.smsSent == true
            ? 'Pass created (code ${p.code}) and texted to ${p.visitorName}.'
            : 'Pass created (code ${p.code}). SMS could not be sent — share the code or link.',
      );
      await _loadPasses(result.tenantId, showLoader: false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final sessionAsync = ref.watch(sessionProvider);
    final session = sessionAsync.valueOrNull;
    final scope = ref.watch(homeScopeProvider);
    final accounts = _accountsInView(session, scope);
    _syncAccounts(accounts);

    if (session == null && sessionAsync.isLoading) {
      return const Scaffold(
        appBar: KodiHubAppBar(title: Text('Visitors')),
        body: Center(child: CircularProgressIndicator()),
      );
    }

    if (accounts.isEmpty) {
      return const Scaffold(
        appBar: KodiHubAppBar(title: Text('Visitors')),
        body: EmptyState(
          icon: Icons.badge_outlined,
          title: 'Visitor passes are not enabled',
          body: 'Your property does not currently use gate visitor passes.',
        ),
      );
    }

    final showOrgHeadings = accounts.length > 1;
    final today = todayIso();

    return Scaffold(
      appBar: const KodiHubAppBar(title: Text('Visitors')),
      floatingActionButton: FloatingActionButton.extended(
        heroTag: 'fab-tenant-visitors',
        icon: const Icon(Icons.person_add_alt_1_outlined),
        label: const Text('Invite visitor'),
        onPressed: () => _openInviteSheet(accounts),
      ),
      body: RefreshIndicator(
        onRefresh: _refreshAll,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 96),
          children: [
            for (final account in accounts) ...[
              if (showOrgHeadings)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10, top: 6),
                  child: Text(
                    account.orgName,
                    style: Theme.of(context).textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ..._buildAccountSection(context, account, today),
              const SizedBox(height: 16),
            ],
          ],
        ),
      ),
    );
  }

  List<Widget> _buildAccountSection(
    BuildContext context,
    TenantAccountRef account,
    String today,
  ) {
    final data = _dataByAccount[account.tenantId] ?? _AccountData();
    final visibleWalkIns = [
      for (final w in data.walkIns)
        if (isAtGateNow(
          canAnswer: w.canAnswer,
          askedAt: w.askedAt,
          today: today,
        ))
          w,
    ];

    final out = <Widget>[];

    if (data.walkInsError != null && visibleWalkIns.isEmpty) {
      out.add(
        Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: ErrorState(
            message: data.walkInsError!,
            onRetry: () => _loadWalkIns(account.tenantId),
          ),
        ),
      );
    } else if (visibleWalkIns.isNotEmpty) {
      out.add(
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Text(
            'At the gate now',
            style: Theme.of(
              context,
            ).textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w700),
          ),
        ),
      );
      for (final w in visibleWalkIns) {
        out.add(_buildWalkInCard(context, account.tenantId, w));
      }
      out.add(const SizedBox(height: 8));
    }

    if (data.passesLoading && data.passes.isEmpty) {
      out.add(
        const Padding(
          padding: EdgeInsets.symmetric(vertical: 24),
          child: Center(child: CircularProgressIndicator()),
        ),
      );
    } else if (data.passesError != null) {
      out.add(
        ErrorState(
          message: data.passesError!,
          onRetry: () => _loadPasses(account.tenantId),
        ),
      );
    } else if (data.passes.isEmpty) {
      out.add(
        const EmptyState(
          icon: Icons.badge_outlined,
          title: 'No visitor passes yet',
          body:
              'Create a pass to send your visitor a 6-digit gate code and QR pass by SMS.',
        ),
      );
    } else {
      for (final p in data.passes) {
        out.add(_buildPassCard(context, account.tenantId, p));
      }
    }

    return out;
  }

  Widget _buildWalkInCard(
    BuildContext context,
    String tenantId,
    ResidentWalkIn w,
  ) {
    final wording = walkInAnswerWording(
      status: w.status,
      closed: w.closed,
      statusLabel: w.statusLabel,
    );
    final photo = wording.canAnswer && w.hasPhoto ? _photoBytes[w.id] : null;
    final busy = _answeringWalkInId == w.id;
    final subParts = [
      '${w.propertyName} · Unit ${w.unitNumber}',
      if (w.plate != null && w.plate!.isNotEmpty) w.plate!,
      if (w.reason != null && w.reason!.isNotEmpty) w.reason!,
    ].join(' · ');

    return Card(
      margin: const EdgeInsets.only(bottom: 10),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    w.visitorName,
                    style: const TextStyle(
                      fontSize: 15,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
                Text(
                  formatTimestamp(w.askedAt),
                  style: Theme.of(context).textTheme.bodySmall,
                ),
              ],
            ),
            const SizedBox(height: 4),
            Text(subParts, style: Theme.of(context).textTheme.bodySmall),
            const SizedBox(height: 8),
            Text(
              wording.message,
              style: const TextStyle(fontWeight: FontWeight.w600),
            ),
            if (photo != null) ...[
              const SizedBox(height: 10),
              ClipRRect(
                borderRadius: BorderRadius.circular(10),
                child: Image.memory(
                  photo,
                  height: 180,
                  width: double.infinity,
                  fit: BoxFit.cover,
                ),
              ),
            ],
            if (wording.canAnswer) ...[
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(
                    child: FilledButton(
                      onPressed: busy
                          ? null
                          : () => _answerWalkIn(tenantId, w, approve: true),
                      child: const Text('Let in'),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: OutlinedButton(
                      onPressed: busy
                          ? null
                          : () => _answerWalkIn(tenantId, w, approve: false),
                      child: const Text('Turn away'),
                    ),
                  ),
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _buildPassCard(
    BuildContext context,
    String tenantId,
    ResidentVisitorPass p,
  ) {
    final meta = passStateMeta(p.state);
    final line = formatPassLine(
      kind: p.kind,
      validFrom: p.validFrom,
      validTo: p.validTo,
      maxEntries: p.maxEntries,
      entriesUsed: p.entriesUsed,
      entriesUsedToday: p.entriesUsedToday,
      repeatLabel: p.repeat?.label,
      code: p.code,
    );
    final busy = _busyPassId == p.id;

    return Card(
      margin: const EdgeInsets.only(bottom: 10),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        p.visitorName,
                        style: const TextStyle(
                          fontSize: 15,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        '${p.propertyName} · Unit ${p.unitNumber} · ${p.visitorPhone}',
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ],
                  ),
                ),
                const SizedBox(width: 8),
                StatusChip(meta.label, tone: _toneFromName(meta.tone)),
              ],
            ),
            const SizedBox(height: 8),
            Text(line, style: Theme.of(context).textTheme.bodySmall),
            const SizedBox(height: 10),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                OutlinedButton(
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(0, 40),
                  ),
                  onPressed: busy ? null : () => _copy('Gate code', p.code),
                  child: const Text('Copy code'),
                ),
                OutlinedButton(
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(0, 40),
                  ),
                  onPressed: busy ? null : () => _copy('Pass link', p.passUrl),
                  child: const Text('Copy link'),
                ),
                if (p.canResend)
                  OutlinedButton(
                    style: OutlinedButton.styleFrom(
                      minimumSize: const Size(0, 40),
                    ),
                    onPressed: busy ? null : () => _resendPass(tenantId, p),
                    child: const Text('Resend SMS'),
                  ),
                if (p.canCancel)
                  OutlinedButton(
                    style: OutlinedButton.styleFrom(
                      minimumSize: const Size(0, 40),
                    ),
                    onPressed: busy ? null : () => _cancelPass(tenantId, p),
                    child: const Text('Cancel'),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _InviteVisitorSheet extends ConsumerStatefulWidget {
  const _InviteVisitorSheet({required this.accounts});

  final List<TenantAccountRef> accounts;

  @override
  ConsumerState<_InviteVisitorSheet> createState() =>
      _InviteVisitorSheetState();
}

class _InviteVisitorSheetState extends ConsumerState<_InviteVisitorSheet> {
  String? _selectedTenantId;
  String? _selectedUnitId;
  final _nameCtrl = TextEditingController();
  final _phoneCtrl = TextEditingController();
  late String _validFrom;
  late String _validTo;
  final _entriesCtrl = TextEditingController(text: '1');

  bool _repeating = false;
  final Set<int> _days = {1, 2, 3, 4, 5};
  final _fromTimeCtrl = TextEditingController(text: '07:00');
  final _toTimeCtrl = TextEditingController(text: '18:00');
  bool _midnightEnd = false;

  bool _submitting = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    final today = todayIso();
    _validFrom = today;
    _validTo = today;
    if (widget.accounts.length == 1) {
      _selectedTenantId = widget.accounts.first.tenantId;
      _autoPickUnit(widget.accounts.first);
    }
  }

  @override
  void dispose() {
    _nameCtrl.dispose();
    _phoneCtrl.dispose();
    _entriesCtrl.dispose();
    _fromTimeCtrl.dispose();
    _toTimeCtrl.dispose();
    super.dispose();
  }

  TenantAccountRef? get _chosenAccount {
    if (_selectedTenantId == null) return null;
    for (final a in widget.accounts) {
      if (a.tenantId == _selectedTenantId) return a;
    }
    return null;
  }

  List<TenantUnitRef> _eligibleUnits(TenantAccountRef? account) {
    if (account == null) return const [];
    return [
      for (final u in account.units)
        if (u.visitorPassesEnabled && u.unitId != null && u.unitId!.isNotEmpty)
          u,
    ];
  }

  void _autoPickUnit(TenantAccountRef? account) {
    final eligible = _eligibleUnits(account);
    _selectedUnitId = eligible.length == 1 ? eligible.first.unitId : null;
  }

  Future<void> _pickDate({required bool isFrom}) async {
    final current =
        DateTime.tryParse(isFrom ? _validFrom : _validTo) ?? DateTime.now();
    final picked = await showDatePicker(
      context: context,
      initialDate: current,
      firstDate: DateTime(2024),
      lastDate: DateTime(2035),
    );
    if (picked == null || !mounted) return;
    final iso = toDay(picked);
    setState(() {
      if (isFrom) {
        _validFrom = iso;
        if (_validTo.compareTo(_validFrom) < 0) {
          _validTo = _validFrom;
        }
      } else {
        _validTo = iso;
      }
    });
  }

  Future<void> _submit() async {
    final account = _chosenAccount;
    if (account == null) {
      setState(() => _error = 'Choose which home this visitor is for.');
      return;
    }

    final eligible = _eligibleUnits(account);
    final requiresUnit = eligible.length > 1;
    final unitId = requiresUnit
        ? (_selectedUnitId ?? '')
        : (eligible.length == 1 ? eligible.first.unitId! : '');

    final maxEntries = int.tryParse(_entriesCtrl.text.trim()) ?? 0;
    final sortedDays = _days.toList()..sort();
    final toTime = _midnightEnd ? '24:00' : _toTimeCtrl.text.trim();

    final err = validateResidentPassForm(
      ResidentPassFormInput(
        visitorName: _nameCtrl.text,
        visitorPhone: _phoneCtrl.text,
        validFrom: _validFrom,
        validTo: _validTo,
        maxEntries: maxEntries,
        unitId: unitId,
        requiresUnitSelection: requiresUnit,
        repeat: _repeating
            ? RepeatFormInput(
                days: sortedDays,
                from: _fromTimeCtrl.text.trim(),
                to: toTime,
              )
            : null,
      ),
      todayIso(),
    );
    if (err != null) {
      setState(() => _error = err);
      return;
    }

    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      final body = <String, Object?>{
        if (unitId.isNotEmpty) 'unitId': unitId,
        'visitorName': _nameCtrl.text.trim(),
        'visitorPhone': _phoneCtrl.text.trim(),
        'validFrom': _validFrom,
        'validTo': _validTo,
        'maxEntries': maxEntries,
        if (_repeating)
          'repeat': {
            'days': sortedDays,
            'from': _fromTimeCtrl.text.trim(),
            'to': toTime,
          },
      };
      final created = await ref
          .read(tenantApiProvider)
          .createVisitorPass(account.tenantId, body);
      if (mounted) {
        Navigator.of(context).pop((tenantId: account.tenantId, pass: created));
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _submitting = false;
          _error = messageOf(e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final account = _chosenAccount;
    final eligible = _eligibleUnits(account);
    final bottom = MediaQuery.of(context).viewInsets.bottom;

    return Padding(
      padding: EdgeInsets.fromLTRB(16, 4, 16, bottom + 16),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              'Invite a visitor',
              style: Theme.of(
                context,
              ).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 12),
            if (_error != null) ...[
              ErrorBox(_error!),
              const SizedBox(height: 12),
            ],
            if (widget.accounts.length > 1) ...[
              DropdownButtonFormField<String>(
                key: const Key('invite-home-field'),
                initialValue: _selectedTenantId,
                decoration: const InputDecoration(labelText: 'Home'),
                items: [
                  for (final a in widget.accounts)
                    DropdownMenuItem(value: a.tenantId, child: Text(a.orgName)),
                ],
                onChanged: _submitting
                    ? null
                    : (v) => setState(() {
                        _selectedTenantId = v;
                        _autoPickUnit(_chosenAccount);
                      }),
              ),
              const SizedBox(height: 12),
            ],
            if (eligible.length > 1) ...[
              DropdownButtonFormField<String>(
                key: const Key('invite-unit-field'),
                initialValue: _selectedUnitId,
                decoration: const InputDecoration(labelText: 'Unit'),
                items: [
                  for (final u in eligible)
                    DropdownMenuItem(
                      value: u.unitId,
                      child: Text('${u.propertyName} · Unit ${u.unitNumber}'),
                    ),
                ],
                onChanged: _submitting
                    ? null
                    : (v) => setState(() => _selectedUnitId = v),
              ),
              const SizedBox(height: 12),
            ],
            TextField(
              key: const Key('invite-name-field'),
              controller: _nameCtrl,
              enabled: !_submitting,
              decoration: const InputDecoration(labelText: 'Visitor name'),
            ),
            const SizedBox(height: 12),
            PhoneField(
              fieldKey: const Key('invite-phone-field'),
              controller: _phoneCtrl,
              labelText: 'Visitor phone',
              enabled: !_submitting,
            ),
            const SizedBox(height: 6),
            Text(
              "Your visitor's name and phone are shared with the gate and the estate office.",
              style: Theme.of(context).textTheme.bodySmall,
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    onPressed: _submitting
                        ? null
                        : () => _pickDate(isFrom: true),
                    child: Text('Valid from: ${formatDay(_validFrom)}'),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: OutlinedButton(
                    onPressed: _submitting
                        ? null
                        : () => _pickDate(isFrom: false),
                    child: Text(
                      '${_repeating ? 'End date (up to 90 days)' : 'Valid to'}: ${formatDay(_validTo)}',
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            TextField(
              key: const Key('invite-entries-field'),
              controller: _entriesCtrl,
              enabled: !_submitting,
              keyboardType: TextInputType.number,
              decoration: InputDecoration(
                labelText: _repeating
                    ? 'Entries per day (1–10)'
                    : 'Allowed entries (1–10)',
              ),
            ),
            const SizedBox(height: 8),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text('Repeats on certain days'),
              value: _repeating,
              onChanged: _submitting
                  ? null
                  : (v) => setState(() => _repeating = v),
            ),
            if (_repeating) ...[
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (final opt in visitorWeekdayOptions)
                    FilterChip(
                      label: Text(opt.short),
                      selected: _days.contains(opt.day),
                      onSelected: _submitting
                          ? null
                          : (sel) => setState(() {
                              if (sel) {
                                _days.add(opt.day);
                              } else {
                                _days.remove(opt.day);
                              }
                            }),
                    ),
                ],
              ),
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      key: const Key('invite-from-time-field'),
                      controller: _fromTimeCtrl,
                      enabled: !_submitting,
                      decoration: const InputDecoration(
                        labelText: 'From time',
                        hintText: '07:00',
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: TextField(
                      key: const Key('invite-to-time-field'),
                      controller: _toTimeCtrl,
                      enabled: !_submitting && !_midnightEnd,
                      decoration: const InputDecoration(
                        labelText: 'To time',
                        hintText: '18:00',
                      ),
                    ),
                  ),
                ],
              ),
              CheckboxListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('Midnight (24:00)'),
                value: _midnightEnd,
                onChanged: _submitting
                    ? null
                    : (v) => setState(() {
                        _midnightEnd = v == true;
                        if (_midnightEnd) {
                          _toTimeCtrl.text = '24:00';
                        } else if (_toTimeCtrl.text == '24:00') {
                          _toTimeCtrl.text = '18:00';
                        }
                      }),
              ),
            ],
            const SizedBox(height: 16),
            FilledButton(
              onPressed: _submitting ? null : _submit,
              child: Text(_submitting ? 'Creating…' : 'Create & send SMS'),
            ),
          ],
        ),
      ),
    );
  }
}
