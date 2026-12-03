import { sql } from "drizzle-orm";
import { bigint, boolean, char, check, double, foreignKey, index, int, mediumtext, mysqlEnum, mysqlTable, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

/** Core user table backing the existing Manus OAuth flow. */
export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

// Only a SHA-256 digest is stored. expiresAt is the JWT's actual expiry in
// Unix seconds (rounded up), including for legacy and host-issued sessions.
export const revokedSessions = mysqlTable("revoked_sessions", {
  tokenHash: char("tokenHash", { length: 64 }).primaryKey(),
  expiresAt: bigint("expiresAt", { mode: "number", unsigned: true }).notNull(),
}, table => [index("revoked_sessions_expiry_idx").on(table.expiresAt)]);

export const profiles = mysqlTable("network_profiles", {
  userId: int("userId").primaryKey().references(() => users.id),
  displayName: varchar("displayName", { length: 80 }).notNull(),
  profession: varchar("profession", { length: 100 }).notNull(),
  location: varchar("location", { length: 150 }),
  bio: text("bio"),
  openToWork: boolean("openToWork").notNull().default(false),
  isPublic: boolean("isPublic").notNull().default(true),
  moderationHidden: boolean("moderationHidden").notNull().default(false),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

// Resumes are intentionally stored in the database, never public object storage.
export const resumes = mysqlTable("network_resumes", {
  userId: int("userId").primaryKey().references(() => users.id),
  filename: varchar("filename", { length: 180 }).notNull(),
  contentBase64: mediumtext("contentBase64").notNull(),
  byteLength: int("byteLength").notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

// Each row permanently reserves byteLength, including failed or interrupted uploads.
// Legacy rows were inserted only after storage succeeded and migrate as completed.
export const uploads = mysqlTable("network_uploads", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull().references(() => users.id),
  // Public clients receive only this opaque UUID, never the storage key.
  uploadId: varchar("uploadId", { length: 36 }),
  storageKey: varchar("storageKey", { length: 180 }).notNull(),
  mimeType: varchar("mimeType", { length: 80 }).notNull(),
  byteLength: int("byteLength").notNull(),
  status: mysqlEnum("status", ["reserved", "completed", "deleting", "deleted"]).notNull().default("reserved"),
  // Provider session URLs are server-only capabilities and must not be returned
  // from any query or mutation response.
  tusSessionUrl: text("tusSessionUrl"),
  tusSignatureVerified: boolean("tusSignatureVerified").notNull().default(false),
  tusFirstChunkSha256: char("tusFirstChunkSha256", { length: 64 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => [uniqueIndex("network_upload_storage_key_uq").on(table.storageKey), uniqueIndex("network_upload_upload_id_uq").on(table.uploadId), index("network_upload_user_idx").on(table.userId)]);

// Rows are inserted transactionally when an upload becomes unreachable from all
// public stories. The worker leases each row, deletes outside the DB transaction,
// then marks the upload deleted; failures remain durable and retry with backoff.
export const mediaDeletionQueue = mysqlTable("network_media_deletion_queue", {
  storageKey: varchar("storageKey", { length: 180 }).primaryKey(),
  attempts: int("attempts").notNull().default(0),
  nextAttemptAt: timestamp("nextAttemptAt").notNull().defaultNow(),
  leaseUntil: timestamp("leaseUntil"),
  lastError: varchar("lastError", { length: 80 }),
  createdAt: timestamp("createdAt").notNull().defaultNow(),
}, table => [
  index("network_media_deletion_due_idx").on(table.nextAttemptAt),
  foreignKey({ columns: [table.storageKey], foreignColumns: [uploads.storageKey], name: "network_media_delete_upload_fk" }),
]);

export const socialProvider = ["instagram", "facebook", "tiktok", "youtube"] as const;

// OAuth access and refresh tokens are envelope-encrypted by application code.
// Never select credentialCiphertext into browser-facing responses.
export const socialConnections = mysqlTable("network_social_connections", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull().references(() => users.id),
  provider: mysqlEnum("provider", socialProvider).notNull(),
  providerAccountId: varchar("providerAccountId", { length: 255 }).notNull(),
  displayName: varchar("displayName", { length: 255 }).notNull(),
  scopes: varchar("scopes", { length: 1000 }).notNull(),
  credentialCiphertext: mediumtext("credentialCiphertext").notNull(),
  accessTokenExpiresAt: timestamp("accessTokenExpiresAt"),
  refreshTokenExpiresAt: timestamp("refreshTokenExpiresAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => [
  uniqueIndex("network_social_user_provider_uq").on(table.userId, table.provider),
  uniqueIndex("network_social_provider_account_uq").on(table.provider, table.providerAccountId),
]);

// Only the one-way hash of random OAuth state is persisted. It is bound to one
// member/provider, short-lived, and consumed atomically by the callback.
export const socialOAuthStates = mysqlTable("network_social_oauth_states", {
  stateHash: char("stateHash", { length: 64 }).primaryKey(),
  userId: int("userId").notNull().references(() => users.id),
  sessionHash: char("sessionHash", { length: 64 }).notNull(),
  provider: mysqlEnum("provider", socialProvider).notNull(),
  pkceVerifierCiphertext: mediumtext("pkceVerifierCiphertext"),
  expiresAt: timestamp("expiresAt").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => [
  index("network_social_oauth_expiry_idx").on(table.expiresAt),
]);

// Singleton row 1 is seeded by migration and locked for every quota reservation.
// Missing row/table must fail closed, never be recreated by request handlers.
export const uploadBudgetLock = mysqlTable("network_upload_budget_lock", {
  id: int("id").primaryKey(),
});

export const challenges = mysqlTable("network_challenges", {
  id: int("id").autoincrement().primaryKey(),
  creatorId: int("creatorId").notNull().references(() => users.id),
  title: varchar("title", { length: 160 }).notNull(),
  profession: varchar("profession", { length: 100 }).notNull(),
  description: text("description").notNull(),
  isExample: boolean("isExample").notNull().default(false),
  visibility: mysqlEnum("visibility", ["public", "hidden"]).notNull().default("public"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => [index("network_challenge_visibility_idx").on(table.visibility, table.id)]);

export const projects = mysqlTable("network_projects", {
  id: int("id").autoincrement().primaryKey(),
  userId: int("userId").notNull().references(() => users.id),
  title: varchar("title", { length: 160 }).notNull(),
  description: text("description").notNull(),
  profession: varchar("profession", { length: 100 }).notNull(),
  workType: mysqlEnum("workType", ["client", "practice"]).notNull(),
  challengeId: int("challengeId").references(() => challenges.id),
  visibility: mysqlEnum("visibility", ["public", "hidden"]).notNull().default("public"),
  rightsAttestedAt: timestamp("rightsAttestedAt").notNull(),
  truthfulAttestedAt: timestamp("truthfulAttestedAt").notNull(),
  // Null for projects created before the separate authenticity pledge existed.
  authenticityAttestedAt: timestamp("authenticityAttestedAt"),
  // Nullable for legacy projects. New publish requests store a random client key
  // and the SHA-256 digest of the canonical, validated request atomically.
  publishKey: char("publishKey", { length: 32 }),
  publishFingerprint: char("publishFingerprint", { length: 64 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => [index("network_project_feed_idx").on(table.visibility, table.id), index("network_project_challenge_idx").on(table.challengeId, table.visibility), index("network_project_user_idx").on(table.userId), uniqueIndex("network_project_user_publish_key_uq").on(table.userId, table.publishKey)]);

export const projectClips = mysqlTable("network_project_clips", {
  id: int("id").autoincrement().primaryKey(),
  projectId: int("projectId").notNull().references(() => projects.id),
  storageKey: varchar("storageKey", { length: 180 }).notNull().references(() => uploads.storageKey),
  stage: mysqlEnum("stage", ["before", "process", "after"]).notNull(),
  start: double("start").notNull(),
  end: double("end").notNull(),
  caption: varchar("caption", { length: 500 }).notNull().default(""),
  position: int("position").notNull(),
}, table => [index("network_clip_project_idx").on(table.projectId, table.position)]);

export const challengeVotes = mysqlTable("network_challenge_votes", {
  id: int("id").autoincrement().primaryKey(),
  challengeId: int("challengeId").notNull().references(() => challenges.id),
  projectId: int("projectId").notNull().references(() => projects.id),
  userId: int("userId").notNull().references(() => users.id),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => [uniqueIndex("network_vote_challenge_user_uq").on(table.challengeId, table.userId), index("network_vote_project_idx").on(table.projectId)]);

export const reports = mysqlTable("network_reports", {
  id: int("id").autoincrement().primaryKey(),
  reporterId: int("reporterId").notNull().references(() => users.id),
  projectId: int("projectId").references(() => projects.id),
  profileUserId: int("profileUserId").references(() => profiles.userId),
  challengeId: int("challengeId").references(() => challenges.id),
  reason: varchar("reason", { length: 200 }).notNull(),
  details: text("details"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  archivedAt: timestamp("archivedAt"),
}, table => [
  index("network_report_archive_idx").on(table.archivedAt, table.id),
  index("network_report_project_idx").on(table.projectId),
  index("network_report_profile_idx").on(table.profileUserId),
  index("network_report_challenge_idx").on(table.challengeId),
  check("network_report_one_target", sql`(${table.projectId} IS NOT NULL) + (${table.profileUserId} IS NOT NULL) + (${table.challengeId} IS NOT NULL) = 1`),
]);
