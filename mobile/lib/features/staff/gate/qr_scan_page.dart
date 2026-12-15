import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../../../core/widgets/common.dart';

/// Seam for opening the QR scanner so widget tests can supply a scanned string (or null)
/// without a camera.
typedef QrScannerFn = Future<String?> Function(BuildContext context);

final qrScannerProvider = Provider<QrScannerFn>((_) => _openQrScanPage);

const _cameraErrorMessage =
    'Could not access the camera. Type the 6-digit code instead.';

Future<String?> _openQrScanPage(BuildContext context) async {
  final result = await Navigator.of(context, rootNavigator: true).push<Object?>(
    MaterialPageRoute<Object?>(
      fullscreenDialog: true,
      builder: (_) => const QrScanPage(),
    ),
  );
  if (result == _qrCameraFailed) {
    if (context.mounted) showMessage(context, _cameraErrorMessage);
    return null;
  }
  return result is String ? result : null;
}

const _qrCameraFailed = Object();

/// Full-screen QR code scanner for visitor passes. Closes on the first non-empty QR
/// detection so one scan sends one check.
class QrScanPage extends StatefulWidget {
  const QrScanPage({super.key});

  @override
  State<QrScanPage> createState() => _QrScanPageState();
}

class _QrScanPageState extends State<QrScanPage> {
  final _controller = MobileScannerController(
    facing: CameraFacing.back,
    formats: const [BarcodeFormat.qrCode],
  );
  bool _handled = false;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _finish(Object? result) {
    if (_handled || !mounted) return;
    _handled = true;
    Navigator.of(context).pop(result);
  }

  void _onDetect(BarcodeCapture capture) {
    if (_handled) return;
    for (final barcode in capture.barcodes) {
      final value = barcode.rawValue;
      if (value != null && value.trim().isNotEmpty) {
        _finish(value);
        return;
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        title: const Text('Scan QR pass'),
        leading: IconButton(
          tooltip: 'Cancel',
          icon: const Icon(Icons.close),
          onPressed: () => _finish(null),
        ),
        actions: [
          TextButton(
            onPressed: () => _finish(null),
            child: const Text('Cancel', style: TextStyle(color: Colors.white)),
          ),
        ],
      ),
      body: MobileScanner(
        controller: _controller,
        onDetect: _onDetect,
        errorBuilder: (context, error) {
          WidgetsBinding.instance.addPostFrameCallback((_) {
            _finish(_qrCameraFailed);
          });
          return const Center(
            child: Padding(
              padding: EdgeInsets.all(24),
              child: Text(
                _cameraErrorMessage,
                style: TextStyle(color: Colors.white),
                textAlign: TextAlign.center,
              ),
            ),
          );
        },
      ),
    );
  }
}
