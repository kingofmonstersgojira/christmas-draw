import fs from "fs";
import path from "path";
import { DatabaseSync } from "node:sqlite";

export function databasePath(root) {
  const dir = process.env.VERCEL ? path.join("/tmp", "christmas-draw") : path.join(root, "data");
  return path.join(dir, "santa.db");
}

export function openDatabase(root) {
  const file = databasePath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      pin_hash TEXT NOT NULL,
      real_name TEXT NOT NULL,
      wish_text TEXT NOT NULL,
      wish_price REAL NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS theme_suggestions (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      label TEXT NOT NULL UNIQUE COLLATE NOCASE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS theme_votes (
      user_id INTEGER PRIMARY KEY REFERENCES users(id),
      choice_key TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS draw_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      published INTEGER NOT NULL DEFAULT 0,
      published_at TEXT
    );

    CREATE TABLE IF NOT EXISTS assignments (
      giver_id INTEGER PRIMARY KEY REFERENCES users(id),
      receiver_id INTEGER NOT NULL UNIQUE REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS aunt_requests (
      user_id INTEGER PRIMARY KEY REFERENCES users(id),
      real_name TEXT NOT NULL,
      justification TEXT NOT NULL,
      product_url TEXT NOT NULL,
      store TEXT NOT NULL,
      price REAL NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS celebration_ideas (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      real_name TEXT NOT NULL,
      kind TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  const addColumn = (table, name, definition) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some((column) => column.name === name)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
    }
  };
  addColumn("users", "lookahead", "TEXT NOT NULL DEFAULT ''");
  addColumn("draw_state", "registration_closed", "INTEGER NOT NULL DEFAULT 0");
  addColumn("draw_state", "theme_finalized", "INTEGER NOT NULL DEFAULT 0");
  db.exec(`
    CREATE TABLE IF NOT EXISTS event_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      group_name TEXT NOT NULL DEFAULT 'Secret Santa',
      budget_min REAL NOT NULL DEFAULT 12,
      budget_max REAL NOT NULL DEFAULT 15,
      party_location TEXT NOT NULL DEFAULT '',
      party_time TEXT NOT NULL DEFAULT '',
      party_theme TEXT NOT NULL DEFAULT '',
      welcome_note TEXT NOT NULL DEFAULT '',
      starter_themes TEXT NOT NULL DEFAULT ''
    );
  `);
  db.prepare("INSERT OR IGNORE INTO draw_state (id, published) VALUES (1, 0)").run();
  db.prepare("INSERT OR IGNORE INTO event_settings (id) VALUES (1)").run();
  migrateGroups(db);
  return db;
}

function migrateGroups(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS wall_notes (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      message TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS groups (
      id INTEGER PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      admin_code TEXT NOT NULL,
      group_name TEXT NOT NULL,
      budget_min REAL NOT NULL,
      budget_max REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT '$',
      party_location TEXT NOT NULL DEFAULT '',
      party_time TEXT NOT NULL DEFAULT '',
      party_theme TEXT NOT NULL DEFAULT '',
      welcome_note TEXT NOT NULL DEFAULT '',
      starter_themes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS group_draw (
      group_id INTEGER PRIMARY KEY REFERENCES groups(id),
      published INTEGER NOT NULL DEFAULT 0,
      published_at TEXT,
      registration_closed INTEGER NOT NULL DEFAULT 0,
      theme_finalized INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS group_suggestions (
      id INTEGER PRIMARY KEY,
      group_id INTEGER NOT NULL REFERENCES groups(id),
      user_id INTEGER NOT NULL,
      label TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (group_id, label)
    );
  `);
  const groupColumns = db.prepare("PRAGMA table_info(groups)").all();
  if (!groupColumns.some((column) => column.name === "setup_token")) {
    db.exec("ALTER TABLE groups ADD COLUMN setup_token TEXT NOT NULL DEFAULT ''");
  }
  const columns = db.prepare("PRAGMA table_info(users)").all();
  if (columns.some((column) => column.name === "group_id")) return;
  const people = db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
  if (people > 0) {
    const settings = db.prepare("SELECT * FROM event_settings WHERE id = 1").get();
    const info = db.prepare(`
      INSERT INTO groups (
        slug, admin_code, group_name, budget_min, budget_max, currency,
        party_location, party_time, party_theme, welcome_note, starter_themes
      ) VALUES ('family', 'holly-jolly-2026', ?, ?, ?, '$', ?, ?, ?, ?, ?)
    `).run(
      settings?.group_name || "Secret Santa",
      settings?.budget_min ?? 12,
      settings?.budget_max ?? 15,
      settings?.party_location || "",
      settings?.party_time || "",
      settings?.party_theme || "",
      settings?.welcome_note || "",
      settings?.starter_themes || "",
    );
    db.prepare("INSERT INTO group_draw (group_id) VALUES (?)").run(info.lastInsertRowid);
    db.exec("ALTER TABLE users ADD COLUMN group_id INTEGER");
    db.prepare("UPDATE users SET group_id = ?").run(info.lastInsertRowid);
    return;
  }
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec(`
    DROP TABLE IF EXISTS celebration_ideas;
    DROP TABLE IF EXISTS aunt_requests;
    DROP TABLE IF EXISTS assignments;
    DROP TABLE IF EXISTS theme_votes;
    DROP TABLE IF EXISTS theme_suggestions;
    DROP TABLE IF EXISTS sessions;
    DROP TABLE IF EXISTS users;
  `);
  db.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      group_id INTEGER NOT NULL REFERENCES groups(id),
      username TEXT NOT NULL COLLATE NOCASE,
      pin_hash TEXT NOT NULL,
      real_name TEXT NOT NULL,
      wish_text TEXT NOT NULL DEFAULT '',
      wish_price REAL NOT NULL DEFAULT 0,
      message TEXT NOT NULL DEFAULT '',
      lookahead TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (group_id, username)
    );

    CREATE TABLE sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE theme_votes (
      user_id INTEGER PRIMARY KEY REFERENCES users(id),
      choice_key TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE assignments (
      giver_id INTEGER PRIMARY KEY REFERENCES users(id),
      receiver_id INTEGER NOT NULL UNIQUE REFERENCES users(id)
    );

    CREATE TABLE celebration_ideas (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      real_name TEXT NOT NULL,
      kind TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  db.exec("PRAGMA foreign_keys = ON");
}

export function isPublished(db, groupId) {
  const row = db.prepare("SELECT published FROM group_draw WHERE group_id = ?").get(groupId);
  return Boolean(row?.published);
}
