import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import 'config.dart';

/// Opens a web page in the in-app browser, falling back to the external browser app.
/// Returns false on failure or any exception; never throws.
Future<bool> launchInAppBrowser(Uri uri) async {
  try {
    final inApp = await launchUrl(uri, mode: LaunchMode.inAppBrowserView);
    if (inApp) return true;
    return await launchUrl(uri, mode: LaunchMode.externalApplication);
  } catch (_) {
    return false;
  }
}

/// Overridable web-page opener used by lease signing/renewal links and notification taps.
final openWebPageProvider = Provider<Future<bool> Function(Uri)>(
  (_) => launchInAppBrowser,
);

/// Builds a full web app URL for a path (e.g. `/l/{token}` or `/o/{token}`).
String webPageUrl(String path) => '${AppConfig.webUrl}$path';
