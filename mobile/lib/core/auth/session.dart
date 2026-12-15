/// The signed-in session as the API returns it (`POST /auth/login`, `/auth/refresh`, `GET /me`).
class Session {
  Session({
    required this.accessToken,
    required this.user,
    required this.organizations,
    this.invitations = const [],
    required this.activeOrganization,
    this.activePropertyId,
    this.properties = const [],
    this.activeTenantId,
    this.activeLandlordId,
    required this.permissions,
    required this.tenantOf,
    required this.ownerOf,
    this.hasArchivedTenancies = false,
    this.offline = false,
  });

  final String accessToken;
  final SessionUser user;
  final List<OrgMembership> organizations;
  final List<OrgInvitation> invitations;
  final ActiveOrg? activeOrganization;
  final String? activePropertyId;
  final List<SessionProperty> properties;
  final String? activeTenantId;
  final String? activeLandlordId;
  final Set<String> permissions;
  final List<TenantAccountRef> tenantOf;
  final List<({String landlordId, String name, String orgName})> ownerOf;
  final bool hasArchivedTenancies;

  /// True when opened from a stored snapshot at launch without signal; cleared once
  /// `/auth/refresh` succeeds.
  final bool offline;

  bool can(String permission) => permissions.contains(permission);
  bool get isStaff => activeOrganization != null;
  bool get isHost => activeOrganization?.kind == 'HOST';
  bool get isTenant => tenantOf.isNotEmpty;
  bool get isOwner => ownerOf.isNotEmpty;
  bool get isPlatformAdmin => user.isPlatformAdmin;

  /// Any KodiHQ operator — a superadmin or a salesperson. They can open the platform
  /// workspace, even when they also own or work in an organisation of their own.
  bool get isPlatformOperator =>
      user.isPlatformAdmin || user.platformRole != null;

  /// A superadmin: may change organisations and manage operators (salespeople may not).
  bool get isSuperAdmin =>
      user.isPlatformAdmin || user.platformRole == 'SUPERADMIN';

  Session copyWith({
    String? accessToken,
    Object? activePropertyId = _keep,
    Object? activeTenantId = _keep,
    Object? activeLandlordId = _keep,
    List<SessionProperty>? properties,
    bool? offline,
  }) => Session(
    accessToken: accessToken ?? this.accessToken,
    user: user,
    organizations: organizations,
    invitations: invitations,
    activeOrganization: activeOrganization,
    activePropertyId: identical(activePropertyId, _keep)
        ? this.activePropertyId
        : activePropertyId as String?,
    properties: properties ?? this.properties,
    activeTenantId: identical(activeTenantId, _keep)
        ? this.activeTenantId
        : activeTenantId as String?,
    activeLandlordId: identical(activeLandlordId, _keep)
        ? this.activeLandlordId
        : activeLandlordId as String?,
    permissions: permissions,
    tenantOf: tenantOf,
    ownerOf: ownerOf,
    hasArchivedTenancies: hasArchivedTenancies,
    offline: offline ?? this.offline,
  );

  factory Session.fromJson(Map<String, dynamic> j, {bool offline = false}) {
    final active = j['activeOrganization'];
    return Session(
      accessToken: offline ? '' : ((j['accessToken'] as String?) ?? ''),
      offline: offline,
      user: SessionUser.fromJson(j['user'] as Map<String, dynamic>),
      organizations: [
        for (final o in (j['organizations'] as List? ?? const []))
          OrgMembership.fromJson(o as Map<String, dynamic>),
      ],
      invitations: [
        for (final i in (j['invitations'] as List? ?? const []))
          if (i is Map<String, dynamic>) OrgInvitation.fromJson(i),
      ],
      activeOrganization: active is Map<String, dynamic>
          ? ActiveOrg.fromJson(active)
          : null,
      activePropertyId: j['activePropertyId'] as String?,
      properties: [
        for (final p in (j['properties'] as List? ?? const []))
          if (p is Map<String, dynamic>) SessionProperty.fromJson(p),
      ],
      activeTenantId: j['activeTenantId'] as String?,
      activeLandlordId: j['activeLandlordId'] as String?,
      permissions: {
        for (final p in (j['permissions'] as List? ?? const [])) p as String,
      },
      tenantOf: [
        for (final t in (j['tenantOf'] as List? ?? const []))
          TenantAccountRef.fromJson(t as Map<String, dynamic>),
      ],
      ownerOf: [
        for (final o in (j['ownerOf'] as List? ?? const []))
          (
            landlordId: (o as Map)['landlordId'] as String,
            name: o['name'] as String,
            orgName: (o['organization'] as Map)['name'] as String,
          ),
      ],
      hasArchivedTenancies: j['hasArchivedTenancies'] == true,
    );
  }
}

const Object _keep = Object();

class SessionProperty {
  SessionProperty({
    required this.id,
    required this.code,
    required this.name,
    this.unitCount = 0,
    this.occupiedCount = 0,
  });
  final String id;
  final String code;
  final String name;
  final int unitCount;
  final int occupiedCount;

  factory SessionProperty.fromJson(Map<String, dynamic> j) => SessionProperty(
    id: j['id'] as String,
    code: j['code'] as String? ?? '',
    name: j['name'] as String? ?? '',
    unitCount: (j['unitCount'] as num?)?.toInt() ?? 0,
    occupiedCount: (j['occupiedCount'] as num?)?.toInt() ?? 0,
  );
}

class SessionUser {
  SessionUser({
    required this.id,
    required this.firstName,
    required this.lastName,
    this.email,
    this.phone,
    this.isPlatformAdmin = false,
    this.platformRole,
    this.mustChangePassword = false,
    this.hasPassword = true,
    this.defaultPlace,
    this.defaultHomeId,
  });
  final String id;
  final String firstName;
  final String lastName;
  final String? email;
  final String? phone;
  final bool isPlatformAdmin;
  final String? platformRole;
  final bool mustChangePassword;

  /// False for people who only ever sign in with a one-time code: they can set a first one.
  final bool hasPassword;
  final String? defaultPlace;
  final String? defaultHomeId;

  String get fullName => '$firstName $lastName';
  String get initials =>
      '${firstName.isEmpty ? '' : firstName[0]}${lastName.isEmpty ? '' : lastName[0]}'
          .toUpperCase();

  factory SessionUser.fromJson(Map<String, dynamic> j) => SessionUser(
    id: j['id'] as String,
    firstName: j['firstName'] as String? ?? '',
    lastName: j['lastName'] as String? ?? '',
    email: j['email'] as String?,
    phone: j['phone'] as String?,
    isPlatformAdmin: j['isPlatformAdmin'] == true,
    platformRole: j['platformRole'] as String?,
    mustChangePassword: j['mustChangePassword'] == true,
    hasPassword: j['hasPassword'] != false,
    defaultPlace: j['defaultPlace'] as String?,
    defaultHomeId: j['defaultHomeId'] as String?,
  );
}

class OrgMembership {
  OrgMembership({
    required this.id,
    required this.name,
    required this.roleName,
    this.kind = 'LANDLORD',
  });
  final String id;
  final String name;
  final String roleName;
  final String kind;
  factory OrgMembership.fromJson(Map<String, dynamic> j) => OrgMembership(
    id: j['id'] as String,
    name: j['name'] as String,
    roleName: j['roleName'] as String? ?? '',
    kind: j['kind'] as String? ?? 'LANDLORD',
  );
}

class OrgInvitation {
  OrgInvitation({
    required this.membershipId,
    required this.orgId,
    required this.orgName,
    required this.orgKind,
    required this.roleName,
  });
  final String membershipId;
  final String orgId;
  final String orgName;
  final String orgKind;
  final String roleName;

  factory OrgInvitation.fromJson(Map<String, dynamic> j) {
    final org = j['organization'] as Map;
    return OrgInvitation(
      membershipId: j['membershipId'] as String,
      orgId: org['id'] as String,
      orgName: org['name'] as String,
      orgKind: org['kind'] as String? ?? 'LANDLORD',
      roleName: j['roleName'] as String? ?? '',
    );
  }
}

/// `status` drives the Hodi bill banner: TRIAL, ACTIVE, GRACE, SUSPENDED, CLOSED.
class ActiveOrg {
  ActiveOrg({
    required this.id,
    required this.name,
    required this.kind,
    required this.status,
  });
  final String id;
  final String name;
  final String kind;
  final String status;
  factory ActiveOrg.fromJson(Map<String, dynamic> j) => ActiveOrg(
    id: j['id'] as String,
    name: j['name'] as String,
    kind: j['kind'] as String? ?? 'LANDLORD',
    status: j['status'] as String? ?? 'ACTIVE',
  );
}

class TenantUnitRef {
  TenantUnitRef({
    required this.tenancyId,
    required this.unitNumber,
    required this.propertyName,
    this.unitId,
    this.propertyId,
    this.kind,
    this.visitorPassesEnabled = false,
  });
  final String tenancyId;
  final String unitNumber;
  final String propertyName;
  final String? unitId;
  final String? propertyId;
  final String? kind;
  final bool visitorPassesEnabled;

  String get label =>
      [unitNumber, propertyName].where((s) => s.isNotEmpty).join(', ');

  factory TenantUnitRef.fromJson(Map<String, dynamic> j) => TenantUnitRef(
    tenancyId: j['tenancyId'] as String,
    unitNumber: j['unitNumber'] as String? ?? '',
    propertyName: j['propertyName'] as String? ?? '',
    unitId: j['unitId'] as String?,
    propertyId: j['propertyId'] as String?,
    kind: j['kind'] as String?,
    visitorPassesEnabled: j['visitorPassesEnabled'] == true,
  );
}

class TenantAccountRef {
  TenantAccountRef({
    required this.tenantId,
    required this.name,
    required this.orgName,
    this.units = const [],
  });
  final String tenantId;
  final String name;
  final String orgName;
  final List<TenantUnitRef> units;
  factory TenantAccountRef.fromJson(Map<String, dynamic> j) => TenantAccountRef(
    tenantId: j['tenantId'] as String,
    name: j['name'] as String,
    orgName: (j['organization'] as Map)['name'] as String,
    units: [
      for (final u in (j['units'] as List? ?? const []))
        if (u is Map<String, dynamic>) TenantUnitRef.fromJson(u),
    ],
  );
}

/// Maps `LANDLORD | AGENCY | HOST` to the user-facing kind label.
String orgKindLabel(String kind) => switch (kind) {
  'LANDLORD' => 'Landlord',
  'AGENCY' => 'Agency',
  'HOST' => 'Short stays',
  _ => kind,
};

/// The operator's platform role in words ("Superadmin", "Salesperson"), or null.
String? platformRoleLabel(SessionUser user) => switch (user.platformRole) {
  'SALESPERSON' => 'Salesperson',
  'SUPERADMIN' => 'Superadmin',
  _ => user.isPlatformAdmin ? 'Superadmin' : null,
};
