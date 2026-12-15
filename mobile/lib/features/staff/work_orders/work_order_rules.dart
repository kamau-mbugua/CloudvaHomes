import '../../../core/money.dart';

/// Pure work-order rules mirrored from `frontend/src/features/maintenance/workOrderRules.ts`
/// and `workOrderLimitRules.ts`. No Flutter imports.

const workOrderMaxNoteLength = 2000;
const workOrderMaxCancelReasonLength = 500;
const workOrderMaxRatingNoteLength = 500;

const _finalStatuses = {'VERIFIED', 'PAID', 'CANCELLED'};

/// Label, tone (`ok`, `warn`, `bad`, `neutral`) and summary for a work order status.
({String label, String tone, String summary}) workOrderStatusMeta(
  String status,
) => switch (status) {
  'DRAFT' => (
    label: 'Draft',
    tone: 'neutral',
    summary: 'Not sent to the vendor yet.',
  ),
  'SENT' => (
    label: 'Sent',
    tone: 'warn',
    summary: 'Waiting for your response.',
  ),
  'QUOTED' => (
    label: 'Quoted',
    tone: 'warn',
    summary: 'Quote sent — waiting for approval.',
  ),
  'APPROVED' => (
    label: 'Approved',
    tone: 'ok',
    summary: 'Quote approved — ready to start work.',
  ),
  'IN_PROGRESS' => (
    label: 'In progress',
    tone: 'warn',
    summary: 'Work is underway.',
  ),
  'DONE' => (
    label: 'Done',
    tone: 'ok',
    summary: 'Marked done — waiting for the property manager to verify.',
  ),
  'VERIFIED' => (
    label: 'Verified',
    tone: 'ok',
    summary: 'Work verified complete.',
  ),
  'PAID' => (label: 'Paid', tone: 'ok', summary: 'Paid.'),
  'CANCELLED' => (
    label: 'Cancelled',
    tone: 'neutral',
    summary: 'This work order has been cancelled.',
  ),
  _ => (label: status, tone: 'neutral', summary: ''),
};

/// Amount shown on a work order row: approved, else quoted, else agreed.
int? workOrderDisplayAmount({
  int? approvedAmount,
  int? quoteTotal,
  int? agreedAmount,
}) => approvedAmount ?? quoteTotal ?? agreedAmount;

/// Validates the new work order form (mirroring `isNewWorkOrderFormValid`).
({bool valid, int? agreedAmountMinor, String? error}) isNewWorkOrderFormValid({
  required String vendorId,
  required bool quoteRequired,
  required String agreedAmountShillings,
  required String instructions,
}) {
  if (vendorId.trim().isEmpty) {
    return (valid: false, agreedAmountMinor: null, error: 'Choose a vendor.');
  }
  if (instructions.trim().length > workOrderMaxNoteLength) {
    return (
      valid: false,
      agreedAmountMinor: null,
      error: 'Keep instructions to 2,000 characters or fewer.',
    );
  }
  if (quoteRequired) {
    return (valid: true, agreedAmountMinor: null, error: null);
  }
  if (agreedAmountShillings.trim().isEmpty) {
    return (valid: false, agreedAmountMinor: null, error: 'Enter an amount.');
  }
  final minor = parseKes(agreedAmountShillings);
  if (minor == null) {
    return (
      valid: false,
      agreedAmountMinor: null,
      error: 'Enter a valid amount in KES.',
    );
  }
  return (valid: true, agreedAmountMinor: minor, error: null);
}

enum WorkOrderPrimaryAction {
  send,
  askLandlord,
  approveQuote,
  needsManager,
  none,
}

enum WorkOrderLandlordBadgeKind { waiting, declined, approved }

class WorkOrderLandlordBadge {
  const WorkOrderLandlordBadge({
    required this.kind,
    this.requestedAt,
    this.decidedAt,
    this.note,
  });

  final WorkOrderLandlordBadgeKind kind;
  final String? requestedAt;
  final String? decidedAt;
  final String? note;
}

class WorkOrderLimitUiState {
  const WorkOrderLimitUiState({
    required this.primaryAction,
    required this.landlordBadge,
    required this.showRecordLandlordAnswer,
  });

  final WorkOrderPrimaryAction primaryAction;
  final WorkOrderLandlordBadge? landlordBadge;
  final bool showRecordLandlordAnswer;
}

/// Pure UI decision helper for work-order approval limits (mirrors `workOrderLimitUi`).
WorkOrderLimitUiState workOrderLimitUi({
  required String status,
  required bool quoteRequired,
  int? quoteTotal,
  required bool canSend,
  required bool canApproveQuote,
  bool needsApprover = false,
  bool needsLandlordApproval = false,
  bool canRecordLandlordApproval = false,
  String? landlordApprovalStatus,
  String? landlordRequestedAt,
  String? landlordDecidedAt,
  String? landlordDecisionNote,
}) {
  WorkOrderLandlordBadge? badge;
  if (landlordApprovalStatus == 'PENDING') {
    badge = WorkOrderLandlordBadge(
      kind: WorkOrderLandlordBadgeKind.waiting,
      requestedAt: landlordRequestedAt,
    );
  } else if (landlordApprovalStatus == 'DECLINED') {
    badge = WorkOrderLandlordBadge(
      kind: WorkOrderLandlordBadgeKind.declined,
      note: landlordDecisionNote,
    );
  } else if (landlordApprovalStatus == 'APPROVED') {
    badge = WorkOrderLandlordBadge(
      kind: WorkOrderLandlordBadgeKind.approved,
      decidedAt: landlordDecidedAt,
    );
  }

  var primaryAction = WorkOrderPrimaryAction.none;
  if (status == 'DRAFT' && canSend) {
    if (needsApprover) {
      primaryAction = WorkOrderPrimaryAction.needsManager;
    } else if (needsLandlordApproval) {
      primaryAction = landlordApprovalStatus == 'PENDING'
          ? WorkOrderPrimaryAction.none
          : WorkOrderPrimaryAction.askLandlord;
    } else {
      primaryAction = WorkOrderPrimaryAction.send;
    }
  } else if (status == 'QUOTED' && quoteTotal != null) {
    if (landlordApprovalStatus == 'PENDING') {
      primaryAction = WorkOrderPrimaryAction.none;
    } else if (needsApprover) {
      primaryAction = WorkOrderPrimaryAction.needsManager;
    } else if (canApproveQuote) {
      primaryAction = WorkOrderPrimaryAction.approveQuote;
    }
  }

  return WorkOrderLimitUiState(
    primaryAction: primaryAction,
    landlordBadge: badge,
    showRecordLandlordAnswer: canRecordLandlordApproval,
  );
}

/// True when a work order status is not final (`VERIFIED`, `PAID`, `CANCELLED`).
bool isWorkOrderOpenStatus(String status) => !_finalStatuses.contains(status);

/// True when the job has at least one open work order. Uses [loadedStatuses] once the
/// job's work orders have loaded; until then falls back to [rowOpenCount].
bool hasOpenWorkOrder({Iterable<String>? loadedStatuses, int? rowOpenCount}) {
  if (loadedStatuses != null) {
    return loadedStatuses.any(isWorkOrderOpenStatus);
  }
  return (rowOpenCount ?? 0) > 0;
}

/// The "who pays" line on the verify form. Shows "The owner pays {amount}…" only when
/// `approvedAmount` or `agreedAmount` is set; never shows "KES 0.00" when neither is.
String verifyOwnerPaysLine({int? approvedAmount, int? agreedAmount}) {
  final amount = approvedAmount ?? agreedAmount;
  if (amount != null) {
    return 'The owner pays ${formatKes(amount)}. To bill the tenant or an estate fund, or to change the amount, verify on the web.';
  }
  return 'To bill the tenant or an estate fund, or to change the amount, verify on the web.';
}
