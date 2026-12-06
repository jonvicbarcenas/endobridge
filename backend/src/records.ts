export interface UserRecord {
  userId: string
  email: string
  passwordHash: string
  /** scrypt hash of the one-time account recovery code ("forgot password"). */
  recoveryCodeHash?: string
  createdAt: string
}

export interface SessionRecord {
  tokenHash: string
  userId: string
  createdAt: string
  expiresAt: string | Date
}

export interface RateLimitRecord {
  key: string
  count: number
  expiresAt: string
}

export interface TermsAcceptanceRecord {
  acceptanceId: string
  userId: string
  acceptedTerms: boolean
  acceptedPrivacy: boolean
  confirmedAge: boolean
  acceptedDisclaimer: boolean
  acceptedAt: string
}

export interface AccountScopedRecord {
  id: string
  userId: string
  createdAt: string
  data: unknown
}

export type MonitoringCollection =
  | 'labSessions'
  | 'questionnaireResponses'
  | 'symptoms'
  | 'medications'
  | 'medicationReminders'
  | 'medicationAdherence'
  | 'dailyLogs'
  | 'cycleLogs'
  | 'reports'
  | 'labDocuments'
  | 'notificationSettings'
  | 'pushSubscriptions'
  | 'reminderDeliveries'

export interface DataDeletionRecord {
  deletionId: string
  userId: string
  deletedDataType: MonitoringCollection | 'all'
  requestedAt: string
  completedAt: string
}

export interface AuthenticatedUser {
  userId: string
  email: string
}
