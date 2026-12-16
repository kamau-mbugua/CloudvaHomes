import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_error.dart';
import '../../core/dates.dart';
import '../../core/widgets/common.dart';
import 'host_api.dart';
import 'host_models.dart';
import '../../core/widgets/phone_field.dart';

class BookingFormScreen extends ConsumerStatefulWidget {
  const BookingFormScreen({
    super.key,
    this.initialListingId,
    this.initialCheckIn,
    this.initialCheckOut,
  });

  final String? initialListingId;
  final String? initialCheckIn;
  final String? initialCheckOut;

  @override
  ConsumerState<BookingFormScreen> createState() => _BookingFormScreenState();
}

class _BookingFormScreenState extends ConsumerState<BookingFormScreen> {
  String? _listingId;
  late DateTime _checkIn;
  late DateTime _checkOut;
  final _guestsCtrl = TextEditingController(text: '1');
  final _nameCtrl = TextEditingController();
  final _phoneCtrl = TextEditingController();
  final _emailCtrl = TextEditingController();
  final _noteCtrl = TextEditingController();
  String _source = 'DIRECT';
  bool _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _listingId = widget.initialListingId;
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    _checkIn = parseDay(widget.initialCheckIn) ?? today;
    _checkOut =
        parseDay(widget.initialCheckOut) ??
        _checkIn.add(const Duration(days: 2));
  }

  Future<void> _pickCheckIn() async {
    final d = await showDatePicker(
      context: context,
      initialDate: _checkIn,
      firstDate: DateTime(2000),
      lastDate: DateTime(2100),
      helpText: 'Check-in',
    );
    if (d == null) return;
    setState(() {
      _checkIn = d;
      if (!_checkOut.isAfter(d)) _checkOut = d.add(const Duration(days: 1));
    });
  }

  Future<void> _pickCheckOut() async {
    final first = _checkIn.add(const Duration(days: 1));
    final d = await showDatePicker(
      context: context,
      initialDate: _checkOut.isBefore(first) ? first : _checkOut,
      firstDate: first,
      lastDate: DateTime(2100),
      helpText: 'Check-out',
    );
    if (d != null) setState(() => _checkOut = d);
  }

  Widget _dateField(String label, DateTime value, VoidCallback onTap) =>
      InkWell(
        onTap: onTap,
        child: InputDecorator(
          decoration: InputDecoration(
            labelText: label,
            suffixIcon: const Icon(Icons.calendar_today_outlined),
          ),
          child: Text(formatDay(toDay(value))),
        ),
      );

  @override
  void dispose() {
    _guestsCtrl.dispose();
    _nameCtrl.dispose();
    _phoneCtrl.dispose();
    _emailCtrl.dispose();
    _noteCtrl.dispose();
    super.dispose();
  }

  Future<void> _save(List<HostListing> listings) async {
    final lid = _listingId ?? (listings.isNotEmpty ? listings.first.id : null);
    if (lid == null) {
      setState(() => _error = 'Create a listing first.');
      return;
    }
    if (_nameCtrl.text.trim().isEmpty || _phoneCtrl.text.trim().isEmpty) {
      setState(() => _error = 'Enter the guest name and phone number.');
      return;
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await ref.read(hostApiProvider).createBooking({
        'listingId': lid,
        'checkIn': toDay(_checkIn),
        'checkOut': toDay(_checkOut),
        'guests': int.tryParse(_guestsCtrl.text.trim()) ?? 1,
        'source': _source,
        'guest': {
          'name': _nameCtrl.text.trim(),
          'phone': _phoneCtrl.text.trim(),
          if (_emailCtrl.text.trim().isNotEmpty)
            'email': _emailCtrl.text.trim(),
        },
        if (_noteCtrl.text.trim().isNotEmpty) 'note': _noteCtrl.text.trim(),
      });
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) setState(() => _error = messageOf(e));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final listingsAsync = ref.watch(hostListingsProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('New booking')),
      body: listingsAsync.when(
        loading: () => const Center(child: KodiHubSpinner()),
        error: (e, _) => ErrorState(
          message: messageOf(e),
          onRetry: () => ref.invalidate(hostListingsProvider),
        ),
        data: (listings) {
          final selectedId =
              _listingId ?? (listings.isNotEmpty ? listings.first.id : null);
          return ListView(
            padding: const EdgeInsets.all(16),
            children: [
              if (listings.isNotEmpty)
                DropdownButtonFormField<String>(
                  initialValue: selectedId,
                  decoration: const InputDecoration(labelText: 'Listing'),
                  items: [
                    for (final l in listings)
                      DropdownMenuItem(
                        value: l.id,
                        child: Text('${l.title} (${l.unitNumber})'),
                      ),
                  ],
                  onChanged: (v) => setState(() => _listingId = v),
                ),
              const SizedBox(height: 12),
              _dateField('Check-in', _checkIn, _pickCheckIn),
              const SizedBox(height: 12),
              _dateField('Check-out', _checkOut, _pickCheckOut),
              const SizedBox(height: 12),
              TextField(
                controller: _guestsCtrl,
                keyboardType: TextInputType.number,
                decoration: const InputDecoration(labelText: 'Guests'),
              ),
              const SizedBox(height: 12),
              DropdownButtonFormField<String>(
                initialValue: _source,
                decoration: const InputDecoration(labelText: 'Source'),
                items: const [
                  DropdownMenuItem(
                    value: 'DIRECT',
                    child: Text('Direct / Walk-in'),
                  ),
                  DropdownMenuItem(value: 'PHONE', child: Text('Phone')),
                  DropdownMenuItem(value: 'WHATSAPP', child: Text('WhatsApp')),
                ],
                onChanged: (v) {
                  if (v != null) setState(() => _source = v);
                },
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _nameCtrl,
                decoration: const InputDecoration(labelText: 'Guest name'),
              ),
              const SizedBox(height: 12),
              PhoneField(controller: _phoneCtrl, labelText: 'Guest phone'),
              const SizedBox(height: 12),
              TextField(
                controller: _emailCtrl,
                keyboardType: TextInputType.emailAddress,
                decoration: const InputDecoration(
                  labelText: 'Guest email (optional)',
                ),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _noteCtrl,
                decoration: const InputDecoration(labelText: 'Note (optional)'),
              ),
              const SizedBox(height: 20),
              if (_error != null) ...[
                ErrorBox(_error!),
                const SizedBox(height: 12),
              ],
              FilledButton(
                onPressed: _saving ? null : () => _save(listings),
                child: KodiHubButtonChild(
                  loading: _saving,
                  label: 'Create booking',
                  loadingLabel: 'Creating booking…',
                  tone: SpinnerTone.navy,
                ),
              ),
            ],
          );
        },
      ),
    );
  }
}
