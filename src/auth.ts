export type PortalRole = "admin" | "agent";

export interface PortalUser {
  username: string;
  displayName: string;
  role: PortalRole;
  mustChangePassword: boolean;
  disabled: boolean;
  createdAt: string;
  createdBy: string | null;
}

export interface AuthApi {
  current(): Promise<PortalUser | null>;
  signIn(username: string, password: string): Promise<PortalUser>;
  signOut(): Promise<void>;
  changePassword(currentPassword: string, newPassword: string): Promise<PortalUser>;
}

export interface UsersApi {
  list(): Promise<PortalUser[]>;
  create(user: { username: string; displayName: string; role: PortalRole; password?: string }): Promise<{ user: PortalUser; temporaryPassword: string | null }>;
  resetPassword(username: string): Promise<{ user: PortalUser; temporaryPassword: string }>;
  setDisabled(username: string, disabled: boolean): Promise<PortalUser>;
  setRole(username: string, role: PortalRole): Promise<PortalUser>;
}
