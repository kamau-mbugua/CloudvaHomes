import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hodi/core/api/api_error.dart';
import 'package:hodi/core/widgets/step_up_prompt.dart';

const _stepUpRequired = ApiError(
  status: 403,
  code: 'STEP_UP_REQUIRED',
  message: 'Confirm it’s you with a one-time code to continue',
);

const _otherError = ApiError(
  status: 409,
  code: 'NAME_TAKEN',
  message: 'Another channel already has this name',
);

Future<BuildContext> _pumpContext(WidgetTester tester) async {
  late BuildContext captured;
  await tester.pumpWidget(
    ProviderScope(
      child: MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (ctx) {
              captured = ctx;
              return const SizedBox.shrink();
            },
          ),
        ),
      ),
    ),
  );
  return captured;
}

void main() {
  testWidgets(
    'runs once without a token, prompts on STEP_UP_REQUIRED, and retries once with the grant',
    (tester) async {
      final ctx = await _pumpContext(tester);
      final tokens = <String?>[];
      var prompts = 0;

      final result = await withStepUp<String>(
        ctx,
        (token) async {
          tokens.add(token);
          if (token == null) throw _stepUpRequired;
          return 'saved:$token';
        },
        prompt: (_) async {
          prompts++;
          return 'grant-123';
        },
      );

      expect(result, 'saved:grant-123');
      expect(tokens, [null, 'grant-123']);
      expect(prompts, 1);

      // And when no step-up is needed, runs once and never prompts:
      tokens.clear();
      final cashResult = await withStepUp<String>(
        ctx,
        (token) async {
          tokens.add(token);
          return 'cash-ok';
        },
        prompt: (_) async {
          prompts++;
          return 'unused';
        },
      );
      expect(cashResult, 'cash-ok');
      expect(tokens, [null]);
      expect(prompts, 1);
    },
  );

  testWidgets(
    'passes through a cancelled prompt, any non-step-up error, and never retries twice',
    (tester) async {
      final ctx = await _pumpContext(tester);

      // 1. Cancelled prompt -> rethrows original STEP_UP_REQUIRED without retrying:
      final cancelledTokens = <String?>[];
      await expectLater(
        () => withStepUp<void>(ctx, (token) async {
          cancelledTokens.add(token);
          throw _stepUpRequired;
        }, prompt: (_) async => null),
        throwsA(same(_stepUpRequired)),
      );
      expect(cancelledTokens, [null]);

      // 2. Non-STEP_UP_REQUIRED error -> passed through unchanged without prompting:
      var prompted = false;
      await expectLater(
        () => withStepUp<void>(
          ctx,
          (_) async => throw _otherError,
          prompt: (_) async {
            prompted = true;
            return 'grant';
          },
        ),
        throwsA(same(_otherError)),
      );
      expect(prompted, isFalse);

      // 3. Never retries twice even if the second run also throws STEP_UP_REQUIRED:
      final retryTokens = <String?>[];
      var retryPrompts = 0;
      const secondStepUp = ApiError(
        status: 403,
        code: 'STEP_UP_REQUIRED',
        message: 'Expired grant',
      );
      await expectLater(
        () => withStepUp<void>(
          ctx,
          (token) async {
            retryTokens.add(token);
            throw token == null ? _stepUpRequired : secondStepUp;
          },
          prompt: (_) async {
            retryPrompts++;
            return 'grant-once';
          },
        ),
        throwsA(same(secondStepUp)),
      );
      expect(retryTokens, [null, 'grant-once']);
      expect(retryPrompts, 1);
    },
  );

  testWidgets(
    'dialog shows the error when requestStepUp fails yet keeps the code input usable for an authenticator code',
    (tester) async {
      var requests = 0;
      String? verifiedCode;
      String? returnedGrant;

      await tester.pumpWidget(
        ProviderScope(
          child: MaterialApp(
            home: Scaffold(
              body: Builder(
                builder: (ctx) => ElevatedButton(
                  onPressed: () async {
                    returnedGrant = await showDialog<String>(
                      context: ctx,
                      builder: (_) => StepUpCodeDialog(
                        requestCode: () async {
                          requests++;
                          throw const ApiError(
                            status: 409,
                            code: 'NO_CONTACT',
                            message:
                                'Add a phone number or email to your account first',
                          );
                        },
                        verifyCode: (code) async {
                          verifiedCode = code;
                          return 'totp-grant';
                        },
                      ),
                    );
                  },
                  child: const Text('Open'),
                ),
              ),
            ),
          ),
        ),
      );

      await tester.tap(find.text('Open'));
      await tester.pumpAndSettle();

      expect(requests, 1);
      expect(
        find.text(
          'Enter the 6-digit code we sent you, or the code from your authenticator app.',
        ),
        findsOneWidget,
      );
      expect(
        find.text('Add a phone number or email to your account first'),
        findsOneWidget,
      );

      // Even though requestStepUp failed, typing a 6-digit authenticator code and confirming works:
      await tester.enterText(
        find.byKey(const Key('step-up-code-input')),
        '654321',
      );
      await tester.tap(find.byKey(const Key('step-up-confirm')));
      await tester.pumpAndSettle();

      expect(verifiedCode, '654321');
      expect(returnedGrant, 'totp-grant');
    },
  );
}
