import { useQuery } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import type { PermissionGroup, Role } from '../../lib/auth/types';

/**
 * Query keys and shared reads for the settings screens. Keys start with the resource, so
 * `invalidateQueries({ queryKey: ['users'] })` refreshes every page and filter of it.
 */
export const keys = {
  organization: ['organization'] as const,
  users: ['users'] as const,
  roles: ['roles'] as const,
  role: (id: string) => ['roles', id] as const,
  permissions: ['permissions'] as const,
  audit: ['audit-logs'] as const,
  apiKeys: ['api-keys'] as const,
  apiKeyScopes: ['api-keys', 'scopes'] as const,
  webhooks: ['webhook-endpoints'] as const,
  webhookEvents: ['webhook-endpoints', 'events'] as const,
  webhookDeliveries: (endpointId: string, status?: string, page?: number) =>
    ['webhook-endpoints', endpointId, 'deliveries', status ?? 'ALL', page ?? 1] as const,
};

export function useRoles(enabled = true) {
  return useQuery({
    queryKey: keys.roles,
    queryFn: () => api.get<DataEnvelope<Role[]>>('/roles').then((r) => r.data),
    enabled,
  });
}

export function usePermissionCatalogue() {
  return useQuery({
    queryKey: keys.permissions,
    queryFn: () => api.get<DataEnvelope<PermissionGroup[]>>('/permissions').then((r) => r.data),
    staleTime: Infinity,
  });
}

/**
 * Messages for the identity error codes a settings screen can meet. The server's own
 * message is the fallback, so a new code still reads sensibly.
 */
export function settingsErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'LAST_OWNER':
        return 'Every organisation needs at least one active Owner. Make someone else an Owner first.';
      case 'ALREADY_MEMBER':
        return 'That person is already a member of this organisation.';
      case 'ROLE_IN_USE':
        return 'People still have this role. Move them to another role first, then delete it.';
      case 'PERMISSION_DENIED':
        return 'Your role does not allow this change.';
      case 'OWNER_ONLY':
        return 'Only an organisation owner can manage API keys.';
      case 'API_KEY_LIMIT':
        return 'You already have 10 active API keys. Revoke an unused key before creating another.';
      case 'API_KEY_REVOKED':
        return 'This API key has already been revoked and can no longer be changed.';
      case 'WEBHOOK_LIMIT':
        return 'You already have 10 webhook endpoints. Delete an unused endpoint before adding another.';
      case 'WEBHOOK_DISABLED':
        return 'Enable this webhook endpoint before resending a delivery.';
      case 'STEP_UP_REQUIRED':
        return 'The change was not made: it needs the confirmation code.';
      default:
        return error.requestId && error.status >= 500 ? `${error.message} (ref ${error.requestId})` : error.message;
    }
  }
  return 'Something went wrong. Try again.';
}
