import { Pool } from 'pg';
import crypto from 'crypto';
import { Transaction, Goal, UserStats, CustomCategory, AuthUser, UserRole, UserGender } from '@/types';
import { INITIAL_USER_STATS } from './storage';

// Initialize PostgreSQL pool
const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ||
    'postgres://postgres:postgres@localhost:5432/money_tracker',
  max: 10,
  idleTimeoutMillis: 30000,
});

let isInitialized = false;

export async function initDb() {
  if (isInitialized) return;

  try {
    const client = await pool.connect();
    try {
      // 1. Transactions Table
      await client.query(`
        CREATE TABLE IF NOT EXISTS transactions (
          id VARCHAR(100) PRIMARY KEY,
          title VARCHAR(255) NOT NULL,
          amount BIGINT NOT NULL,
          type VARCHAR(20) NOT NULL,
          category VARCHAR(100) NOT NULL,
          date VARCHAR(50) NOT NULL,
          xp_earned INT DEFAULT 25,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);

      // 2. Goals Table
      await client.query(`
        CREATE TABLE IF NOT EXISTS goals (
          id VARCHAR(100) PRIMARY KEY,
          title VARCHAR(255) NOT NULL,
          target_amount BIGINT NOT NULL,
          current_amount BIGINT DEFAULT 0,
          category VARCHAR(100) NOT NULL,
          is_main BOOLEAN DEFAULT FALSE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);
      // Ensure column is_main exists if table was created earlier
      await client.query(`ALTER TABLE goals ADD COLUMN IF NOT EXISTS is_main BOOLEAN DEFAULT FALSE;`);

      // 3. User Stats Table
      await client.query(`
        CREATE TABLE IF NOT EXISTS user_stats (
          id VARCHAR(50) PRIMARY KEY,
          name VARCHAR(100) NOT NULL,
          title VARCHAR(100) NOT NULL,
          level INT DEFAULT 12,
          current_xp INT DEFAULT 750,
          xp_to_next_level INT DEFAULT 1000,
          streak_days INT DEFAULT 12,
          last_active_date VARCHAR(50) NOT NULL,
          monthly_budget BIGINT DEFAULT 7000000,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);

      // 4. Custom Categories Table
      await client.query(`
        CREATE TABLE IF NOT EXISTS custom_categories (
          id VARCHAR(100) PRIMARY KEY,
          name VARCHAR(100) NOT NULL,
          type VARCHAR(20) NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);

      // 5. Daily Quests Table
      await client.query(`
        CREATE TABLE IF NOT EXISTS daily_quests (
          id VARCHAR(100) PRIMARY KEY,
          title VARCHAR(255) NOT NULL,
          description TEXT NOT NULL,
          xp_reward INT DEFAULT 25,
          completed BOOLEAN DEFAULT FALSE,
          claimed BOOLEAN DEFAULT FALSE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);

      // Soft delete column and index
      await client.query(`
        ALTER TABLE transactions 
        ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP WITH TIME ZONE NULL;
      `);
      await client.query(`
        CREATE INDEX IF NOT EXISTS idx_transactions_deleted_at ON transactions(deleted_at);
      `);

      // Auto-purge trash items older than 30 days
      await client.query(`
        DELETE FROM transactions 
        WHERE deleted_at IS NOT NULL AND deleted_at < NOW() - INTERVAL '30 days';
      `);

      // Add total_cash and base_cash columns to user_stats if not exists
      await client.query(`
        ALTER TABLE user_stats 
        ADD COLUMN IF NOT EXISTS total_cash BIGINT DEFAULT 0,
        ADD COLUMN IF NOT EXISTS base_cash BIGINT DEFAULT 0;
      `);

      // Goal topups history table
      await client.query(`
        CREATE TABLE IF NOT EXISTS goal_topups (
          id VARCHAR(100) PRIMARY KEY,
          goal_id VARCHAR(100) NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
          amount BIGINT NOT NULL,
          date VARCHAR(50) NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);

      isInitialized = true;
    } finally {
      client.release();
    }
  } catch (error) {
    throw error;
  }
}

// Data access operations
export const db = {
  async addTransactionWithXp(userId: string, tx: Transaction): Promise<UserStats> {
    await this.getStats(userId);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO transactions (id, title, amount, type, category, date, xp_earned, user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [tx.id, tx.title, tx.amount, tx.type, tx.category, tx.date, tx.xpEarned, userId]
      );
      await client.query(
        `UPDATE user_stats SET current_xp = MOD(current_xp + $1, xp_to_next_level),
         level = level + (current_xp + $1) / xp_to_next_level,
         title = 'Pengatur Bijak (Level ' || (level + (current_xp + $1) / xp_to_next_level) || ')',
         updated_at = CURRENT_TIMESTAMP WHERE user_id = $2`,
        [tx.xpEarned, userId]
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return this.getStats(userId);
  },

  async addGoalWithXp(userId: string, goal: Goal): Promise<UserStats> {
    await this.getStats(userId);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO goals (id, title, target_amount, current_amount, category, is_main, user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [goal.id, goal.title, goal.targetAmount, goal.currentAmount, goal.category, Boolean(goal.isMain), userId]
      );
      await client.query(`UPDATE user_stats SET current_xp = MOD(current_xp + 30, xp_to_next_level),
        level = level + (current_xp + 30) / xp_to_next_level,
        title = 'Pengatur Bijak (Level ' || (level + (current_xp + 30) / xp_to_next_level) || ')'
        WHERE user_id = $1`, [userId]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return this.getStats(userId);
  },

  async topUpGoalWithXp(userId: string, id: string, amount: number, date: string): Promise<UserStats> {
    await this.getStats(userId);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const updated = await client.query(
        'UPDATE goals SET current_amount = LEAST(target_amount, current_amount + $1) WHERE id = $2 AND user_id = $3',
        [amount, id, userId]
      );
      if (!updated.rowCount) throw new Error('Target tidak ditemukan');
      await client.query('INSERT INTO goal_topups (id, goal_id, amount, date) VALUES ($1, $2, $3, $4)',
        [`topup-${crypto.randomUUID()}`, id, amount, date]);
      await client.query(`UPDATE user_stats SET current_xp = MOD(current_xp + 25, xp_to_next_level),
        level = level + (current_xp + 25) / xp_to_next_level,
        title = 'Pengatur Bijak (Level ' || (level + (current_xp + 25) / xp_to_next_level) || ')'
        WHERE user_id = $1`, [userId]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return this.getStats(userId);
  },
  // TRANSACTIONS (Active Only)
  async getTransactions(userId: string): Promise<Transaction[]> {
    await initDb();
    try {
      const res = await pool.query(
        'SELECT id, title, amount::bigint, type, category, date, xp_earned as "xpEarned", deleted_at as "deletedAt" FROM transactions WHERE user_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC', [userId]
      );
      return res.rows.map(r => ({
        ...r,
        amount: Number(r.amount),
        xpEarned: Number(r.xpEarned),
        deletedAt: r.deletedAt ? new Date(r.deletedAt).toISOString() : null,
      }));
    } catch (e) {
      throw e;
    }
  },

  // TRASH TRANSACTIONS (Soft Deleted, auto purges > 30 days)
  async getTrashTransactions(userId: string): Promise<Transaction[]> {
    await initDb();
    try {
      // 30-day auto retention purge
      await pool.query(
        "DELETE FROM transactions WHERE deleted_at IS NOT NULL AND deleted_at < NOW() - INTERVAL '30 days'"
      );

      const res = await pool.query(
        'SELECT id, title, amount::bigint, type, category, date, xp_earned as "xpEarned", deleted_at as "deletedAt" FROM transactions WHERE user_id = $1 AND deleted_at IS NOT NULL ORDER BY deleted_at DESC', [userId]
      );
      return res.rows.map(r => ({
        ...r,
        amount: Number(r.amount),
        xpEarned: Number(r.xpEarned),
        deletedAt: r.deletedAt ? new Date(r.deletedAt).toISOString() : null,
      }));
    } catch (e) {
      throw e;
    }
  },

  async addTransaction(userId: string, tx: Omit<Transaction, 'id' | 'xpEarned'> & { id: string; xpEarned: number }): Promise<Transaction> {
    await initDb();
    try {
      await pool.query(
        `INSERT INTO transactions (id, title, amount, type, category, date, xp_earned, user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [tx.id, tx.title, tx.amount, tx.type, tx.category, tx.date, tx.xpEarned, userId]
      );
      return tx;
    } catch (e) {
      throw e;
    }
  },

  // Soft delete: sets deleted_at to NOW()
  async deleteTransaction(userId: string, id: string): Promise<boolean> {
    await initDb();
    try {
      await pool.query('UPDATE transactions SET deleted_at = CURRENT_TIMESTAMP WHERE id = $1 AND user_id = $2', [id, userId]);
      return true;
    } catch (e) {
      throw e;
    }
  },

  // Restore transaction from trash
  async restoreTransaction(userId: string, id: string): Promise<boolean> {
    await initDb();
    try {
      await pool.query('UPDATE transactions SET deleted_at = NULL WHERE id = $1 AND user_id = $2', [id, userId]);
      return true;
    } catch (e) {
      throw e;
    }
  },

  // Permanent delete
  async permanentDeleteTransaction(userId: string, id: string): Promise<boolean> {
    await initDb();
    try {
      await pool.query('DELETE FROM transactions WHERE id = $1 AND user_id = $2', [id, userId]);
      return true;
    } catch (e) {
      throw e;
    }
  },

  // Empty trash
  async emptyTrash(userId: string): Promise<boolean> {
    await initDb();
    try {
      await pool.query('DELETE FROM transactions WHERE deleted_at IS NOT NULL AND user_id = $1', [userId]);
      return true;
    } catch (e) {
      throw e;
    }
  },

  async updateTransaction(userId: string, tx: Transaction): Promise<Transaction> {
    await initDb();
    try {
      await pool.query(
        `UPDATE transactions 
         SET title = $1, amount = $2, type = $3, category = $4, date = $5
         WHERE id = $6 AND user_id = $7`,
        [tx.title, tx.amount, tx.type, tx.category, tx.date, tx.id, userId]
      );
      return tx;
    } catch (e) {
      throw e;
    }
  },

  // GOALS
  async getGoals(userId: string): Promise<Goal[]> {
    await initDb();
    try {
      const res = await pool.query(
        'SELECT id, title, target_amount as "targetAmount", current_amount as "currentAmount", category, COALESCE(is_main, FALSE) as "isMain" FROM goals WHERE user_id = $1 ORDER BY is_main DESC, created_at ASC', [userId]
      );
      return res.rows.map(r => ({
        ...r,
        targetAmount: Number(r.targetAmount),
        currentAmount: Number(r.currentAmount),
        isMain: Boolean(r.isMain),
      }));
    } catch (e) {
      throw e;
    }
  },

  async addGoal(userId: string, goal: Goal): Promise<Goal> {
    await initDb();
    try {
      await pool.query(
        `INSERT INTO goals (id, title, target_amount, current_amount, category, is_main, user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [goal.id, goal.title, goal.targetAmount, goal.currentAmount, goal.category, Boolean(goal.isMain), userId]
      );
      return goal;
    } catch (e) {
      throw e;
    }
  },

  async updateGoal(userId: string, goal: Goal): Promise<Goal> {
    await initDb();
    try {
      await pool.query(
        `UPDATE goals 
         SET title = $1, target_amount = $2, current_amount = $3, category = $4
         WHERE id = $5 AND user_id = $6`,
        [goal.title, goal.targetAmount, goal.currentAmount, goal.category, goal.id, userId]
      );
      return goal;
    } catch (e) {
      throw e;
    }
  },

  async deleteGoal(userId: string, id: string): Promise<boolean> {
    await initDb();
    try {
      await pool.query('DELETE FROM goals WHERE id = $1 AND user_id = $2', [id, userId]);
      return true;
    } catch (e) {
      throw e;
    }
  },

  async toggleLockInGoal(userId: string, id: string): Promise<boolean> {
    await initDb();
    try {
      // Cek apakah target ini sedang terkunci
      const res = await pool.query('SELECT is_main FROM goals WHERE id = $1 AND user_id = $2', [id, userId]);
      const currentIsMain = Boolean(res.rows[0]?.is_main);

      // Selalu reset semua target lainnya menjadi FALSE
      await pool.query('UPDATE goals SET is_main = FALSE WHERE user_id = $1', [userId]);

      // Jika sebelumnya belum terkunci, jadikan TRUE (Lock In)
      // Jika sebelumnya sudah terkunci, biarkan tetap FALSE (Unlock)
      if (!currentIsMain) {
        await pool.query('UPDATE goals SET is_main = TRUE WHERE id = $1 AND user_id = $2', [id, userId]);
      }

      return true;
    } catch (e) {
      throw e;
    }
  },

  async topUpGoal(userId: string, id: string, amount: number, dateStr?: string): Promise<boolean> {
    await initDb();
    try {
      await pool.query(
        `UPDATE goals 
         SET current_amount = LEAST(target_amount, current_amount + $1) 
         WHERE id = $2 AND user_id = $3`,
        [amount, id, userId]
      );

      // Record topup history
      const nowStr = dateStr || new Date().toISOString().split('T')[0];
      await pool.query(
        `INSERT INTO goal_topups (id, goal_id, amount, date)
         VALUES ($1, $2, $3, $4)`,
        [`topup-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`, id, amount, nowStr]
      );

      return true;
    } catch (e) {
      throw e;
    }
  },

  async getGoalTopups(userId: string): Promise<{ id: string; goalId: string; amount: number; date: string }[]> {
    await initDb();
    try {
      const res = await pool.query(
        'SELECT id, goal_id as "goalId", amount::bigint, date FROM goal_topups WHERE goal_id IN (SELECT id FROM goals WHERE user_id = $1) ORDER BY created_at ASC', [userId]
      );
      return res.rows.map((r) => ({
        ...r,
        amount: Number(r.amount),
      }));
    } catch (e) {
      throw e;
    }
  },

  // USER STATS
  async getStats(userId: string): Promise<UserStats> {
    await initDb();
    try {
      await pool.query(
        `INSERT INTO user_stats (id, user_id, name, title, level, current_xp, xp_to_next_level, streak_days, last_active_date, monthly_budget)
         SELECT $1, id, name, 'Pengatur Pemula', 1, 0, 1000, 0, CURRENT_DATE::text, 0 FROM users WHERE id = $2
         ON CONFLICT (user_id) DO NOTHING`,
        [`stats-${userId}`, userId]
      );
      const res = await pool.query(
        `SELECT name, title, level, current_xp as "currentXp", xp_to_next_level as "xpToNextLevel", 
                streak_days as "streakDays", last_active_date as "lastActiveDate", monthly_budget as "monthlyBudget",
                COALESCE(total_cash, 0) as "totalCash",
                COALESCE(base_cash, 0) as "baseCash"
         FROM user_stats WHERE user_id = $1`, [userId]
      );
      if (res.rowCount && res.rowCount > 0) {
        const r = res.rows[0];
        return {
          ...r,
          level: Number(r.level),
          currentXp: Number(r.currentXp),
          xpToNextLevel: Number(r.xpToNextLevel),
          streakDays: Number(r.streakDays),
          monthlyBudget: Number(r.monthlyBudget),
          totalCash: Number(r.totalCash || 0),
          baseCash: Number(r.baseCash || 0),
        };
      }
      throw new Error('Statistik pengguna tidak ditemukan');
    } catch (e) {
      throw e;
    }
  },

  async updateStats(userId: string, stats: UserStats): Promise<UserStats> {
    await initDb();
    try {
      await pool.query(
        `UPDATE user_stats 
         SET name = $1, title = $2, level = $3, current_xp = $4, xp_to_next_level = $5, 
             streak_days = $6, last_active_date = $7, monthly_budget = $8, total_cash = $9, 
             base_cash = $10, updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $11`,
        [
          stats.name,
          stats.title,
          stats.level,
          stats.currentXp,
          stats.xpToNextLevel,
          stats.streakDays,
          stats.lastActiveDate,
          stats.monthlyBudget,
          stats.totalCash || 0,
          stats.baseCash || 0,
          userId,
        ]
      );
      return stats;
    } catch (e) {
      throw e;
    }
  },

  // CATEGORIES
  async getCategories(userId: string): Promise<CustomCategory[]> {
    await initDb();
    try {
      const res = await pool.query(
        'SELECT id, name, type FROM custom_categories WHERE user_id = $1 ORDER BY created_at ASC', [userId]
      );
      return res.rows;
    } catch (e) {
      throw e;
    }
  },

  async addCategory(userId: string, cat: CustomCategory): Promise<CustomCategory> {
    await initDb();
    try {
      await pool.query(
        'INSERT INTO custom_categories (id, name, type, user_id) VALUES ($1, $2, $3, $4)',
        [cat.id, cat.name, cat.type, userId]
      );
      return cat;
    } catch (e) {
      throw e;
    }
  },

  async deleteCategory(userId: string, id: string): Promise<boolean> {
    await initDb();
    try {
      await pool.query('DELETE FROM custom_categories WHERE id = $1 AND user_id = $2', [id, userId]);
      return true;
    } catch (e) {
      throw e;
    }
  },

  async updateCategory(userId: string, id: string, name: string): Promise<CustomCategory | null> {
    await initDb();
    try {
      const oldRes = await pool.query('SELECT * FROM custom_categories WHERE id = $1 AND user_id = $2', [id, userId]);
      if (oldRes.rowCount === 0) return null;
      const oldCat = oldRes.rows[0];

      await pool.query('UPDATE custom_categories SET name = $1 WHERE id = $2 AND user_id = $3', [name, id, userId]);
      await pool.query('UPDATE transactions SET category = $1 WHERE category = $2 AND user_id = $3', [name, oldCat.name, userId]);

      return { id, name, type: oldCat.type };
    } catch (e) {
      throw e;
    }
  },

  // USERS & AUTHENTICATION
  async getUserByUsername(username: string): Promise<(AuthUser & { passwordHash: string }) | null> {
    await initDb();
    try {
      const res = await pool.query(
        'SELECT id, username, password_hash as "passwordHash", name, role, gender, age, created_at as "createdAt" FROM users WHERE LOWER(username) = LOWER($1)',
        [username]
      );
      if (res.rowCount === 0) return null;
      const r = res.rows[0];
      return {
        id: r.id,
        username: r.username,
        passwordHash: r.passwordHash,
        name: r.name,
        role: r.role as UserRole,
        gender: r.gender as UserGender,
        age: Number(r.age),
        createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : undefined,
      };
    } catch (e) {
      console.error('Error getUserByUsername:', e);
      return null;
    }
  },

  async getUserById(id: string): Promise<AuthUser | null> {
    await initDb();
    try {
      const res = await pool.query(
        'SELECT id, username, name, role, gender, age, created_at as "createdAt" FROM users WHERE id = $1',
        [id]
      );
      if (res.rowCount === 0) return null;
      const r = res.rows[0];
      return {
        id: r.id,
        username: r.username,
        name: r.name,
        role: r.role as UserRole,
        gender: r.gender as UserGender,
        age: Number(r.age),
        createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : undefined,
      };
    } catch (e) {
      console.error('Error getUserById:', e);
      return null;
    }
  },

  async createUser(user: {
    id: string;
    username: string;
    passwordHash: string;
    name: string;
    role?: UserRole;
    gender: UserGender;
    age: number;
  }): Promise<AuthUser | null> {
    await initDb();
    try {
      const res = await pool.query(
        `INSERT INTO users (id, username, password_hash, name, role, gender, age)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, username, name, role, gender, age, created_at as "createdAt"`,
        [
          user.id,
          user.username.toLowerCase(),
          user.passwordHash,
          user.name,
          user.role || 'user',
          user.gender,
          user.age,
        ]
      );
      const r = res.rows[0];
      return {
        id: r.id,
        username: r.username,
        name: r.name,
        role: r.role as UserRole,
        gender: r.gender as UserGender,
        age: Number(r.age),
        createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : undefined,
      };
    } catch (e) {
      console.error('Error createUser:', e);
      return null;
    }
  },

  async getAllUsers(): Promise<AuthUser[]> {
    await initDb();
    try {
      const res = await pool.query(
        'SELECT id, username, name, role, gender, age, created_at as "createdAt" FROM users ORDER BY created_at DESC'
      );
      return res.rows.map(r => ({
        id: r.id,
        username: r.username,
        name: r.name,
        role: r.role as UserRole,
        gender: r.gender as UserGender,
        age: Number(r.age),
        createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : undefined,
      }));
    } catch (e) {
      console.error('Error getAllUsers:', e);
      return [];
    }
  },

  async updateUser(user: {
    id: string;
    username?: string;
    name: string;
    role: UserRole;
    gender: UserGender;
    age: number;
    passwordHash?: string;
  }): Promise<AuthUser | null> {
    await initDb();
    try {
      if (user.username) {
        if (user.passwordHash) {
          await pool.query(
            `UPDATE users
             SET username = $1, name = $2, role = $3, gender = $4, age = $5, password_hash = $6, updated_at = CURRENT_TIMESTAMP
             WHERE id = $7`,
            [user.username.toLowerCase(), user.name, user.role, user.gender, user.age, user.passwordHash, user.id]
          );
        } else {
          await pool.query(
            `UPDATE users
             SET username = $1, name = $2, role = $3, gender = $4, age = $5, updated_at = CURRENT_TIMESTAMP
             WHERE id = $6`,
            [user.username.toLowerCase(), user.name, user.role, user.gender, user.age, user.id]
          );
        }
      } else {
        if (user.passwordHash) {
          await pool.query(
            `UPDATE users
             SET name = $1, role = $2, gender = $3, age = $4, password_hash = $5, updated_at = CURRENT_TIMESTAMP
             WHERE id = $6`,
            [user.name, user.role, user.gender, user.age, user.passwordHash, user.id]
          );
        } else {
          await pool.query(
            `UPDATE users
             SET name = $1, role = $2, gender = $3, age = $4, updated_at = CURRENT_TIMESTAMP
             WHERE id = $5`,
            [user.name, user.role, user.gender, user.age, user.id]
          );
        }
      }
      return this.getUserById(user.id);
    } catch (e) {
      console.error('Error updateUser:', e);
      return null;
    }
  },

  async deleteUser(id: string): Promise<boolean> {
    await initDb();
    try {
      await pool.query('DELETE FROM users WHERE id = $1', [id]);
      return true;
    } catch (e) {
      console.error('Error deleteUser:', e);
      return false;
    }
  },

  // SESSIONS
  async createSession(token: string, userId: string, expiresAt: Date): Promise<boolean> {
    await initDb();
    try {
      await pool.query(
        'INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, $3)',
        [token, userId, expiresAt]
      );
      return true;
    } catch (e) {
      console.error('Error createSession:', e);
      return false;
    }
  },

  async getSessionUser(token: string): Promise<AuthUser | null> {
    await initDb();
    try {
      // Auto-delete expired sessions
      await pool.query('DELETE FROM sessions WHERE expires_at < CURRENT_TIMESTAMP');

      const res = await pool.query(
        `SELECT u.id, u.username, u.name, u.role, u.gender, u.age, u.created_at as "createdAt"
         FROM sessions s
         JOIN users u ON s.user_id = u.id
         WHERE s.id = $1 AND s.expires_at >= CURRENT_TIMESTAMP`,
        [token]
      );
      if (res.rowCount === 0) return null;
      const r = res.rows[0];
      return {
        id: r.id,
        username: r.username,
        name: r.name,
        role: r.role as UserRole,
        gender: r.gender as UserGender,
        age: Number(r.age),
        createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : undefined,
      };
    } catch (e) {
      console.error('Error getSessionUser:', e);
      return null;
    }
  },

  async deleteSession(token: string): Promise<boolean> {
    await initDb();
    try {
      await pool.query('DELETE FROM sessions WHERE id = $1', [token]);
      return true;
    } catch (e) {
      console.error('Error deleteSession:', e);
      return false;
    }
  },
};

