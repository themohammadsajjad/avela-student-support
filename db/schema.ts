import { sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
export const profiles = sqliteTable('profiles', {
  userId: text('user_id').primaryKey(), name: text('name').notNull(), email: text('email').notNull(),
  institution: text('institution').notNull(), avatar: text('avatar').notNull().default(''), createdAt: text('created_at').notNull(),
});
export const assessments = sqliteTable('assessments', {
  id: text('id').primaryKey(), ownerId: text('owner_id').notNull().references(() => profiles.userId),
  studentKey: text('student_key').notNull(), payload: text('payload').notNull(), createdAt: text('created_at').notNull(),
}, t => [uniqueIndex('owner_student').on(t.ownerId, t.studentKey)]);
