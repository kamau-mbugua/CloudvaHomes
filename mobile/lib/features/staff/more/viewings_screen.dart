import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../../core/api/api_error.dart';
import '../../../core/auth/session_controller.dart';
import '../../../core/dates.dart';
import '../../../core/theme.dart';
import '../../../core/widgets/common.dart';
import '../staff_api.dart';
import '../staff_models.dart';
import '../staff_widgets.dart';

class StaffViewingsScreen extends ConsumerStatefulWidget {
  const StaffViewingsScreen({super.key, this.clock});

  /// Injectable clock for deterministic tests of before/after `startsAt`.
  final DateTime Function()? clock;

  @override
  ConsumerState<StaffViewingsScreen> createState() =>
      _StaffViewingsScreenState();
}

class _StaffViewingsScreenState extends ConsumerState<StaffViewingsScreen> {
  List<Json>? _rows;
  Object? _error;
  bool _loading = true;
  String? _busyId;

  DateTime _now() => (widget.clock ?? DateTime.now)();

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final now = _now();
      final from = todayIso(now);
      final to = todayIso(now.add(const Duration(days: 7)));
      final activePropertyId = ref
          .read(sessionProvider)
          .valueOrNull
          ?.activePropertyId;
      final rows = await ref
          .read(staffApiProvider)
          .viewings(from: from, to: to, propertyId: activePropertyId);
      if (!mounted) return;
      setState(() {
        _rows = rows;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e;
        _loading = false;
      });
    }
  }

  Future<void> _recordOutcome(String id, bool attended) async {
    setState(() => _busyId = id);
    try {
      final api = ref.read(staffApiProvider);
      if (attended) {
        await api.markViewingAttended(id);
      } else {
        await api.markViewingNoShow(id);
      }
      if (!mounted) return;
      showMessage(context, attended ? 'Marked attended.' : 'Marked no-show.');
      await _load();
    } catch (e) {
      if (!mounted) return;
      showMessage(context, messageOf(e));
    } finally {
      if (mounted) setState(() => _busyId = null);
    }
  }

  static String _nairobiTime(DateTime instant) {
    final shifted = instant.toUtc().add(const Duration(hours: 3));
    final hh = shifted.hour.toString().padLeft(2, '0');
    final mm = shifted.minute.toString().padLeft(2, '0');
    return '$hh:$mm';
  }

  static String _dayHeading(String dayIso, String today) {
    final parsed = parseDay(dayIso);
    final formatted = parsed == null
        ? dayIso
        : DateFormat('EEE d MMM').format(parsed);
    return dayIso == today ? 'Today · $formatted' : formatted;
  }

  static (String, Color, Color) _statusBadge(String status) => switch (status) {
    'ATTENDED' => (
      'Attended',
      const Color(0xFFE7F6EC),
      const Color(0xFF1E7E3E),
    ),
    'NO_SHOW' => ('No-show', const Color(0xFFFEF3C7), const Color(0xFF92400E)),
    'CANCELLED' => ('Cancelled', HodiColors.stone, HodiColors.navy),
    _ => ('Booked', HodiColors.limeSoft, HodiColors.limeText),
  };

  @override
  Widget build(BuildContext context) {
    if (!can(ref, 'applicants:view')) {
      return const Scaffold(
        appBar: KodiHubAppBar(title: Text('Viewings')),
        body: NoPermission('unit viewings'),
      );
    }

    final now = _now();
    final today = todayIso(now);
    final canUpdate = can(ref, 'applicants:update');

    Widget body;
    if (_loading && _rows == null) {
      body = const Center(child: CircularProgressIndicator());
    } else if (_error != null && _rows == null) {
      body = ErrorState(message: messageOf(_error!), onRetry: _load);
    } else {
      final rows = _rows ?? const [];
      if (rows.isEmpty) {
        body = RefreshIndicator(
          onRefresh: _load,
          child: ListView(
            children: const [
              SizedBox(height: 80),
              EmptyState(
                icon: Icons.event_available_outlined,
                title: 'No viewings in the next 7 days',
                body:
                    'Booked viewings for your properties appear here as soon as someone picks a time.',
              ),
            ],
          ),
        );
      } else {
        final byDay = <String, List<Json>>{};
        for (final r in rows) {
          final startsAtRaw = r['startsAt'] as String? ?? '';
          final dt = DateTime.tryParse(startsAtRaw);
          final day = dt == null ? today : todayIso(dt);
          (byDay[day] ??= []).add(r);
        }
        final days = byDay.keys.toList()..sort();

        body = RefreshIndicator(
          onRefresh: _load,
          child: ListView(
            padding: const EdgeInsets.fromLTRB(16, 14, 16, 28),
            children: [
              for (final day in days) ...[
                Padding(
                  padding: const EdgeInsets.only(left: 4, bottom: 8, top: 6),
                  child: Kicker(_dayHeading(day, today)),
                ),
                for (final r in byDay[day]!)
                  _buildCard(context, r, now: now, canUpdate: canUpdate),
                const SizedBox(height: 8),
              ],
            ],
          ),
        );
      }
    }

    return Scaffold(
      appBar: const KodiHubAppBar(title: Text('Viewings')),
      body: body,
    );
  }

  Widget _buildCard(
    BuildContext context,
    Json r, {
    required DateTime now,
    required bool canUpdate,
  }) {
    final id = r['id'] as String? ?? '';
    final status = r['status'] as String? ?? 'BOOKED';
    final startsAtRaw = r['startsAt'] as String? ?? '';
    final startsAt = DateTime.tryParse(startsAtRaw);
    final timeLabel = startsAt == null ? '—' : _nairobiTime(startsAt);
    final started = startsAt != null && !startsAt.isAfter(now);

    final applicant = (r['applicant'] as Map?) ?? const {};
    final applicantName = applicant['name'] as String? ?? 'Applicant';
    final applicantPhone = applicant['phone'] as String? ?? '';
    final waDigits = applicantPhone.replaceAll(RegExp(r'\D+'), '');

    final unit = (r['unit'] as Map?)?['number'] as String? ?? '';
    final prop = (r['property'] as Map?)?['name'] as String? ?? '';
    final (badgeLabel, badgeBg, badgeFg) = _statusBadge(status);
    final isBusy = _busyId == id;

    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Card(
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 9,
                      vertical: 4,
                    ),
                    decoration: BoxDecoration(
                      color: HodiColors.stone,
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Text(
                      timeLabel,
                      style: const TextStyle(
                        fontFamily: 'JetBrainsMono',
                        fontWeight: FontWeight.w700,
                        fontSize: 12.5,
                        color: HodiColors.navy,
                      ),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      applicantName,
                      style: const TextStyle(
                        fontWeight: FontWeight.w700,
                        fontSize: 14.5,
                      ),
                    ),
                  ),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 8,
                      vertical: 3,
                    ),
                    decoration: BoxDecoration(
                      color: badgeBg,
                      borderRadius: BorderRadius.circular(999),
                    ),
                    child: Text(
                      badgeLabel,
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w700,
                        color: badgeFg,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 6),
              Text(
                [
                  if (unit.isNotEmpty) 'Unit $unit',
                  if (prop.isNotEmpty) prop,
                ].join(' · '),
                style: TextStyle(
                  fontSize: 12.5,
                  color: Theme.of(context).colorScheme.onSurfaceVariant,
                ),
              ),
              const SizedBox(height: 10),
              Wrap(
                spacing: 8,
                runSpacing: 6,
                children: [
                  if (applicantPhone.isNotEmpty)
                    OutlinedButton.icon(
                      onPressed: () => launchOrSay(
                        context,
                        Uri(scheme: 'tel', path: applicantPhone),
                      ),
                      icon: const Icon(Icons.call_outlined, size: 16),
                      label: const Text('Call'),
                    ),
                  if (waDigits.isNotEmpty)
                    OutlinedButton.icon(
                      onPressed: () => launchOrSay(
                        context,
                        Uri.parse('https://wa.me/$waDigits'),
                      ),
                      icon: const Icon(Icons.chat_bubble_outline, size: 16),
                      label: const Text('WhatsApp'),
                    ),
                  if (canUpdate && status == 'BOOKED' && started) ...[
                    FilledButton(
                      onPressed: isBusy ? null : () => _recordOutcome(id, true),
                      child: const Text('Attended'),
                    ),
                    OutlinedButton(
                      onPressed: isBusy
                          ? null
                          : () => _recordOutcome(id, false),
                      child: const Text('No-show'),
                    ),
                  ],
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
