-- Existing demo data belongs to the seeded admin account.
INSERT INTO users (id, username, password_hash, name, role, gender, age)
VALUES ('user-admin', 'admin',
        'c833eff379f23c5fbd1c1bd57b5116e3:69ee6968ef1b08912ab89eb28a8972ddf2fcb33c6a8ed2ca5d5932fe8fd680ff29620e806f16a81ddae42b800ea77d516ad0b1e94276aafb8db983343ce97d93',
        'Administrator Money Tracker', 'admin', 'pria', 28)
ON CONFLICT (id) DO NOTHING;
ALTER TABLE transactions ADD COLUMN user_id VARCHAR(100) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE goals ADD COLUMN user_id VARCHAR(100) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE custom_categories ADD COLUMN user_id VARCHAR(100) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE user_stats ADD COLUMN user_id VARCHAR(100) REFERENCES users(id) ON DELETE CASCADE;

UPDATE transactions SET user_id = 'user-admin' WHERE user_id IS NULL;
UPDATE goals SET user_id = 'user-admin' WHERE user_id IS NULL;
UPDATE custom_categories SET user_id = 'user-admin' WHERE user_id IS NULL;
UPDATE user_stats SET user_id = 'user-admin' WHERE user_id IS NULL;

ALTER TABLE transactions ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE goals ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE custom_categories ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE user_stats ALTER COLUMN user_id SET NOT NULL;
CREATE UNIQUE INDEX idx_user_stats_owner ON user_stats(user_id);
CREATE INDEX idx_transactions_owner ON transactions(user_id);
CREATE INDEX idx_goals_owner ON goals(user_id);
CREATE INDEX idx_categories_owner ON custom_categories(user_id);
